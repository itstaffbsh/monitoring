import crypto from 'node:crypto'
import { env } from '../config.js'
import type { DbClient } from '../db/index.js'
import { sha256 } from './crypto.js'
import { lookupMacByIp, macVariants, normalizeIp } from './mikrotik.js'
import { getRuntimeSettings } from './settings.js'

export interface AdGuardSyncState {
  lastSyncAt: string | null
  lastError: string | null
  lastFetched: number
  lastSynced: number
  lastMapped: number
  lastUnmapped: number
}

const adguardSyncState: AdGuardSyncState = {
  lastSyncAt: null,
  lastError: null,
  lastFetched: 0,
  lastSynced: 0,
  lastMapped: 0,
  lastUnmapped: 0,
}

export function getAdGuardSyncState(): AdGuardSyncState {
  return { ...adguardSyncState }
}

interface AdGuardQueryLogItem {
  time: string
  client: string
  question?: {
    name?: string
    type?: string
  }
  reason?: string
  rule?: string
  rules?: Array<{ text?: string }>
  elapsedMs?: string | number
  status?: string
}

export interface AdGuardStatusResult {
  connected: boolean
  url: string
  version?: string
  protectionEnabled?: boolean
  running?: boolean
  error?: string
}

function buildAuthHeader(username: string, password: string): Record<string, string> {
  if (!username && !password) return {}
  const token = Buffer.from(`${username}:${password}`).toString('base64')
  return { Authorization: `Basic ${token}` }
}

function normalizeBaseUrl(url: string): string {
  return url.replace(/\/+$/, '')
}

function isBlockedReason(reason?: string): boolean {
  if (!reason) return false
  return /^Filtered/i.test(reason) || /SafeBrowsing|Parental|SafeSearch/i.test(reason)
}

export async function getAdGuardStatus(db: DbClient, override?: {
  url?: string
  username?: string
  password?: string
}): Promise<AdGuardStatusResult> {
  const settings = await getRuntimeSettings(db)
  const url = normalizeBaseUrl(override?.url || settings.adguardUrl)
  const username = override?.username ?? settings.adguardUsername
  const password = override?.password ?? settings.adguardPassword

  try {
    const res = await fetch(`${url}/control/status`, {
      headers: buildAuthHeader(username, password),
      signal: AbortSignal.timeout(5000),
    })
    if (!res.ok) {
      return {
        connected: false,
        url,
        error: `HTTP ${res.status} ${res.statusText}`,
      }
    }
    const data = (await res.json()) as {
      version?: string
      protection_enabled?: boolean
      running?: boolean
    }
    return {
      connected: true,
      url,
      version: data.version,
      protectionEnabled: data.protection_enabled,
      running: data.running,
    }
  } catch (err) {
    return {
      connected: false,
      url,
      error: err instanceof Error ? err.message : 'Gagal menghubungi AdGuard Home',
    }
  }
}

export async function getAdGuardStats(db: DbClient): Promise<Record<string, unknown> | null> {
  const settings = await getRuntimeSettings(db)
  const url = normalizeBaseUrl(settings.adguardUrl)
  try {
    const res = await fetch(`${url}/control/stats`, {
      headers: buildAuthHeader(settings.adguardUsername, settings.adguardPassword),
      signal: AbortSignal.timeout(5000),
    })
    if (!res.ok) return null
    return (await res.json()) as Record<string, unknown>
  } catch {
    return null
  }
}

interface MatchedUser {
  user_id: number
  username: string
  role_id: number
  vlan_id: number
}

export async function correlateIpToUser(
  db: DbClient,
  rawClientIp: string,
  queriedAtIso: string,
): Promise<MatchedUser | null> {
  const clientIp = normalizeIp(rawClientIp)
  if (!clientIp) return null

  const clientIpCidr = `${clientIp}/32`
  const queriedMs = new Date(queriedAtIso).getTime()
  const baseMs = Number.isFinite(queriedMs) ? queriedMs : Date.now()
  const skewMs = 5 * 60 * 1000
  const skewBeforeIso = new Date(baseMs - skewMs).toISOString()
  const skewAfterIso = new Date(baseMs + skewMs).toISOString()

  const findUserByEmail = async (email: string): Promise<MatchedUser | null> => {
    const user = await db.queryOne<MatchedUser>(
      `SELECT u.id AS user_id, u.email AS username, u.role_id, r.vlan_id
       FROM nm_users u
       JOIN nm_roles r ON r.id = u.role_id
       WHERE LOWER(u.email) = LOWER($1)
       LIMIT 1`,
      [email],
    )
    return user ?? null
  }

  // Prioritas 1: korelasi historis ke sesi radacct berdasarkan framedipaddress (support CIDR /32 & toleransi ±5 menit)
  const acctMatch = await db.queryOne<{ username: string }>(
    `SELECT username
     FROM radacct
     WHERE (framedipaddress = $1 OR framedipaddress = $2)
       AND acctstarttime <= $3
       AND (acctstoptime IS NULL OR acctstoptime >= $4)
       AND username IS NOT NULL
       AND username <> ''
     ORDER BY CASE WHEN acctstoptime IS NULL THEN 0 ELSE 1 END ASC, acctstarttime DESC
     LIMIT 1`,
    [clientIp, clientIpCidr, skewAfterIso, skewBeforeIso],
  )
  if (acctMatch?.username) {
    const user = await findUserByEmail(acctMatch.username)
    if (user) return user
  }

  // Prioritas 2: korelasi melalui tabel DHCP/ARP lease (IP -> MAC -> radacct.callingstationid)
  const mac = await lookupMacByIp(db, clientIp)
  if (mac) {
    const variants = macVariants(mac)
    if (variants.length === 3) {
      const macMatch = await db.queryOne<{ username: string }>(
        `SELECT username
         FROM radacct
         WHERE UPPER(callingstationid) IN ($1, $2, $3)
           AND (acctstoptime IS NULL OR (acctstarttime <= $4 AND acctstoptime >= $5))
           AND username IS NOT NULL
           AND username <> ''
         ORDER BY CASE WHEN acctstoptime IS NULL THEN 0 ELSE 1 END ASC, acctstarttime DESC
         LIMIT 1`,
        [variants[0], variants[1], variants[2], skewAfterIso, skewBeforeIso],
      )
      if (macMatch?.username) {
        const user = await findUserByEmail(macMatch.username)
        if (user) return user
      }
    }
  }

  // Prioritas 3: sesi aktif radacct dengan IP cocok (menangani perbedaan jam >5 menit)
  const activeIpMatch = await db.queryOne<{ username: string }>(
    `SELECT username
     FROM radacct
     WHERE (framedipaddress = $1 OR framedipaddress = $2)
       AND acctstoptime IS NULL
       AND username IS NOT NULL
       AND username <> ''
     ORDER BY acctstarttime DESC
     LIMIT 1`,
    [clientIp, clientIpCidr],
  )
  if (activeIpMatch?.username) {
    const user = await findUserByEmail(activeIpMatch.username)
    if (user) return user
  }

  // Prioritas 4: fallback ke static_ip atau last_ip user
  const fallback = await db.queryOne<MatchedUser>(
    `SELECT u.id AS user_id, u.email AS username, u.role_id, r.vlan_id
     FROM nm_users u
     JOIN nm_roles r ON r.id = u.role_id
     WHERE u.static_ip = $1 OR u.last_ip = $1
     LIMIT 1`,
    [clientIp],
  )
  return fallback ?? null
}

export async function backfillUnmappedDnsLogs(
  db: DbClient,
  onlyIp?: string,
  limit = 500,
): Promise<number> {
  const normIp = onlyIp ? normalizeIp(onlyIp) : null
  const rows = normIp
    ? await db.query<{ id: number; client_ip: string; queried_at: string }>(
        `SELECT id, client_ip, queried_at
         FROM nm_dns_logs
         WHERE user_id IS NULL AND (client_ip = $1 OR client_ip = $2)
         ORDER BY queried_at DESC
         LIMIT $3`,
        [normIp, `${normIp}/32`, limit],
      )
    : await db.query<{ id: number; client_ip: string; queried_at: string }>(
        `SELECT id, client_ip, queried_at
         FROM nm_dns_logs
         WHERE user_id IS NULL
         ORDER BY queried_at DESC
         LIMIT $1`,
        [limit],
      )

  if (rows.length === 0) return 0

  const cache = new Map<string, MatchedUser | null>()
  const updates: Array<{ id: number; matched: MatchedUser }> = []

  for (const row of rows) {
    const ip = normalizeIp(row.client_ip)
    if (!ip) continue
    const ts = new Date(row.queried_at).getTime()
    const bucket = Number.isFinite(ts) ? Math.floor(ts / (5 * 60_000)) : 0
    const cacheKey = `${ip}|${bucket}`

    let matched: MatchedUser | null
    if (cache.has(cacheKey)) {
      matched = cache.get(cacheKey)!
    } else {
      matched = await correlateIpToUser(db, ip, row.queried_at)
      cache.set(cacheKey, matched)
    }

    if (!matched) continue
    updates.push({ id: row.id, matched })
  }

  if (updates.length === 0) return 0

  let updated = 0
  await db.transaction(async (tx) => {
    for (const u of updates) {
      const res = await tx.execute(
        `UPDATE nm_dns_logs
         SET user_id = $1, username = $2, role_id = $3, vlan_id = $4
         WHERE id = $5 AND user_id IS NULL`,
        [u.matched.user_id, u.matched.username, u.matched.role_id, u.matched.vlan_id, u.id],
      )
      updated += res.rowCount
    }
  })

  return updated
}

const DEMO_ALLOWED_DOMAINS = [
  'github.com',
  'docs.google.com',
  'mail.google.com',
  'slack.com',
  'zoom.us',
  'teams.microsoft.com',
  'login.microsoftonline.com',
  'stackoverflow.com',
  'npmjs.com',
  'cloudflare.com',
  'youtube.com',
  'googlevideo.com',
  'whatsapp.net',
  'web.whatsapp.com',
  'cdn.jsdelivr.net',
  'aws.amazon.com',
  'notion.so',
  'figma.com',
  'detik.com',
  'kompas.com',
  'bca.co.id',
  'pajak.go.id',
]

const DEMO_BLOCKED_DOMAINS = [
  { domain: 'doubleclick.net', rule: '||doubleclick.net^' },
  { domain: 'pagead2.googlesyndication.com', rule: '||googlesyndication.com^' },
  { domain: 'ads.tiktok.com', rule: '||ads.tiktok.com^' },
  { domain: 'analytics.tiktok.com', rule: '||analytics.tiktok.com^' },
  { domain: 'graph.instagram.com', rule: '||graph.instagram.com^' },
  { domain: 'tracking.example-ad.net', rule: '||example-ad.net^' },
  { domain: 'telemetry.sdk.example', rule: '||telemetry.sdk.example^' },
  { domain: 'slot-gacor.example', rule: '||slot-gacor.example^' },
]

export async function generateDemoDnsBurst(db: DbClient, count = 12): Promise<number> {
  const activeUsers = await db.query<{
    user_id: number
    username: string
    role_id: number
    vlan_id: number
    client_ip: string
  }>(
    `SELECT u.id AS user_id, u.email AS username, u.role_id, r.vlan_id, a.framedipaddress AS client_ip
     FROM radacct a
     JOIN nm_users u ON u.email = a.username
     JOIN nm_roles r ON r.id = u.role_id
     WHERE a.acctstoptime IS NULL AND a.framedipaddress IS NOT NULL`,
  )

  if (activeUsers.length === 0) return 0

  let inserted = 0
  const now = Date.now()

  for (let i = 0; i < count; i++) {
    const user = activeUsers[crypto.randomInt(0, activeUsers.length)]!
    const isBlocked = crypto.randomInt(0, 100) < 22
    const queriedAt = new Date(now - crypto.randomInt(0, 25_000)).toISOString()

    let domain: string
    let status: 'allowed' | 'blocked'
    let reason: string
    let rule: string

    if (isBlocked) {
      const item = DEMO_BLOCKED_DOMAINS[crypto.randomInt(0, DEMO_BLOCKED_DOMAINS.length)]!
      domain = item.domain
      status = 'blocked'
      reason = 'FilteredBlackList'
      rule = item.rule
    } else {
      domain = DEMO_ALLOWED_DOMAINS[crypto.randomInt(0, DEMO_ALLOWED_DOMAINS.length)]!
      status = 'allowed'
      reason = 'NotFilteredNotFound'
      rule = ''
    }

    const queryType = crypto.randomInt(0, 10) < 7 ? 'A' : 'AAAA'
    const elapsedMs = Number((1.2 + Math.random() * 28).toFixed(2))
    const externalKey = sha256(`demo|${queriedAt}|${user.client_ip}|${domain}|${i}|${crypto.randomUUID()}`)

    const res = await db.execute(
      `INSERT INTO nm_dns_logs
        (external_key, queried_at, client_ip, user_id, username, role_id, vlan_id, domain, query_type, status, reason, rule, elapsed_ms)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
       ON CONFLICT (external_key) DO NOTHING`,
      [
        externalKey,
        queriedAt,
        user.client_ip,
        user.user_id,
        user.username,
        user.role_id,
        user.vlan_id,
        domain,
        queryType,
        status,
        reason,
        rule,
        elapsedMs,
      ],
    )
    inserted += res.rowCount
  }

  return inserted
}

export async function syncAdGuardQueryLogs(
  db: DbClient,
  limit = 500,
): Promise<{
  synced: number
  skipped: number
  totalFetched: number
  mapped: number
  unmapped: number
  backfilled: number
  source: 'adguard' | 'demo'
  error?: string
}> {
  if (env.demoMode) {
    const inserted = await generateDemoDnsBurst(db, 14)
    adguardSyncState.lastSyncAt = new Date().toISOString()
    adguardSyncState.lastError = null
    adguardSyncState.lastFetched = inserted
    adguardSyncState.lastSynced = inserted
    adguardSyncState.lastMapped = inserted
    adguardSyncState.lastUnmapped = 0
    return {
      synced: inserted,
      skipped: 0,
      totalFetched: inserted,
      mapped: inserted,
      unmapped: 0,
      backfilled: 0,
      source: 'demo',
    }
  }

  const settings = await getRuntimeSettings(db)
  const url = normalizeBaseUrl(settings.adguardUrl)

  try {
    const res = await fetch(
      `${url}/control/querylog?limit=${Math.min(1000, Math.max(50, limit))}&response_status=all`,
      {
        headers: buildAuthHeader(settings.adguardUsername, settings.adguardPassword),
        signal: AbortSignal.timeout(8000),
      },
    )
    if (!res.ok) {
      const errorMsg = `AdGuard API HTTP ${res.status}`
      adguardSyncState.lastSyncAt = new Date().toISOString()
      adguardSyncState.lastError = errorMsg
      return {
        synced: 0,
        skipped: 0,
        totalFetched: 0,
        mapped: 0,
        unmapped: 0,
        backfilled: 0,
        source: 'adguard',
        error: errorMsg,
      }
    }

    const payload = (await res.json()) as { data?: AdGuardQueryLogItem[] }
    const items = payload.data ?? []

    // 1. Normalisasi dan hitung externalKey untuk semua item lebih dulu
    interface PreparedDnsRow {
      externalKey: string
      queriedAt: string
      clientIp: string
      domain: string
      queryType: string
      status: 'allowed' | 'blocked'
      reason: string
      rule: string
      elapsedMs: number
    }
    const prepared: PreparedDnsRow[] = []
    let skipped = 0

    for (const item of items) {
      const domain = item.question?.name?.replace(/\.$/, '').toLowerCase()
      const clientIp = normalizeIp(item.client)
      const queriedAt = item.time ? new Date(item.time).toISOString() : new Date().toISOString()
      if (!domain || !clientIp) {
        skipped++
        continue
      }
      const queryType = item.question?.type || 'A'
      const reason = item.reason || ''
      const status: 'allowed' | 'blocked' = isBlockedReason(reason) ? 'blocked' : 'allowed'
      const rule = item.rule || item.rules?.[0]?.text || ''
      const elapsedMs = Number(item.elapsedMs ?? 0)
      const externalKey = sha256(`${queriedAt}|${clientIp}|${domain}|${queryType}|${reason}`)

      prepared.push({
        externalKey,
        queriedAt,
        clientIp,
        domain,
        queryType,
        status,
        reason,
        rule,
        elapsedMs: Number.isFinite(elapsedMs) ? elapsedMs : 0,
      })
    }

    // 2. Batch cek key yang sudah tersimpan & sudah terpetakan agar skip correlateIpToUser
    const alreadyMappedKeys = new Set<string>()
    const uniqueKeys = Array.from(new Set(prepared.map((p) => p.externalKey)))
    const chunkSize = 100
    for (let i = 0; i < uniqueKeys.length; i += chunkSize) {
      const chunk = uniqueKeys.slice(i, i + chunkSize)
      const placeholders = chunk.map((_, idx) => `$${idx + 1}`).join(', ')
      const existingRows = await db.query<{ external_key: string; user_id: number | null }>(
        `SELECT external_key, user_id FROM nm_dns_logs WHERE external_key IN (${placeholders})`,
        chunk,
      )
      for (const er of existingRows) {
        if (er.user_id !== null && er.user_id !== undefined) {
          alreadyMappedKeys.add(er.external_key)
        }
      }
    }

    // 3. Korelasikan hanya row baru / belum terpetakan dengan cache per (IP, 5-menit)
    const correlationCache = new Map<string, MatchedUser | null>()
    const toInsert: Array<{ row: PreparedDnsRow; matched: MatchedUser | null }> = []
    let mapped = 0
    let unmapped = 0

    for (const row of prepared) {
      if (alreadyMappedKeys.has(row.externalKey)) {
        skipped++
        continue
      }
      const ts = new Date(row.queriedAt).getTime()
      const bucket = Number.isFinite(ts) ? Math.floor(ts / (5 * 60_000)) : 0
      const cacheKey = `${row.clientIp}|${bucket}`

      let matched: MatchedUser | null
      if (correlationCache.has(cacheKey)) {
        matched = correlationCache.get(cacheKey)!
      } else {
        matched = await correlateIpToUser(db, row.clientIp, row.queriedAt)
        correlationCache.set(cacheKey, matched)
      }

      if (matched) mapped++
      else unmapped++
      toInsert.push({ row, matched })
    }

    // 4. Batch insert dalam 1 transaksi DB
    let synced = 0
    if (toInsert.length > 0) {
      await db.transaction(async (tx) => {
        for (const { row, matched } of toInsert) {
          const insertRes = await tx.execute(
            `INSERT INTO nm_dns_logs
              (external_key, queried_at, client_ip, user_id, username, role_id, vlan_id, domain, query_type, status, reason, rule, elapsed_ms)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
             ON CONFLICT (external_key) DO UPDATE SET
               user_id = EXCLUDED.user_id,
               username = EXCLUDED.username,
               role_id = EXCLUDED.role_id,
               vlan_id = EXCLUDED.vlan_id
             WHERE nm_dns_logs.user_id IS NULL AND EXCLUDED.user_id IS NOT NULL`,
            [
              row.externalKey,
              row.queriedAt,
              row.clientIp,
              matched?.user_id ?? null,
              matched?.username ?? null,
              matched?.role_id ?? null,
              matched?.vlan_id ?? null,
              row.domain,
              row.queryType,
              row.status,
              row.reason,
              row.rule,
              row.elapsedMs,
            ],
          )
          if (insertRes.rowCount > 0) synced++
          else skipped++
        }
      })
    }

    const backfilled = (unmapped > 0 || synced > 0) ? await backfillUnmappedDnsLogs(db) : 0

    adguardSyncState.lastSyncAt = new Date().toISOString()
    adguardSyncState.lastError = null
    adguardSyncState.lastFetched = items.length
    adguardSyncState.lastSynced = synced
    adguardSyncState.lastMapped = mapped
    adguardSyncState.lastUnmapped = unmapped

    return {
      synced,
      skipped,
      totalFetched: items.length,
      mapped,
      unmapped,
      backfilled,
      source: 'adguard',
    }
  } catch (err) {
    const errorMsg = err instanceof Error ? err.message : 'Koneksi AdGuard API gagal'
    adguardSyncState.lastSyncAt = new Date().toISOString()
    adguardSyncState.lastError = errorMsg
    return {
      synced: 0,
      skipped: 0,
      totalFetched: 0,
      mapped: 0,
      unmapped: 0,
      backfilled: 0,
      source: 'adguard',
      error: errorMsg,
    }
  }
}
