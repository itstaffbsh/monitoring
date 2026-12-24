import crypto from 'node:crypto'
import { env } from '../config.js'
import type { DbClient } from '../db/index.js'
import { sha256 } from './crypto.js'
import { getRuntimeSettings } from './settings.js'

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
  clientIp: string,
  queriedAtIso: string,
): Promise<MatchedUser | null> {
  // Prioritas 1: korelasi historis ke sesi radacct saat query terjadi
  const acctMatch = await db.queryOne<{
    username: string
  }>(
    `SELECT username
     FROM radacct
     WHERE framedipaddress = $1
       AND acctstarttime <= $2
       AND (acctstoptime IS NULL OR acctstoptime >= $2)
       AND username IS NOT NULL
     ORDER BY acctstarttime DESC
     LIMIT 1`,
    [clientIp, queriedAtIso],
  )

  if (acctMatch?.username) {
    const user = await db.queryOne<MatchedUser>(
      `SELECT u.id AS user_id, u.email AS username, u.role_id, r.vlan_id
       FROM nm_users u
       JOIN nm_roles r ON r.id = u.role_id
       WHERE u.email = $1`,
      [acctMatch.username],
    )
    if (user) return user
  }

  // Prioritas 2: fallback ke static_ip atau last_ip user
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
  source: 'adguard' | 'demo'
  error?: string
}> {
  if (env.demoMode) {
    const inserted = await generateDemoDnsBurst(db, 14)
    return { synced: inserted, skipped: 0, totalFetched: inserted, source: 'demo' }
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
      return {
        synced: 0,
        skipped: 0,
        totalFetched: 0,
        source: 'adguard',
        error: `AdGuard API HTTP ${res.status}`,
      }
    }

    const payload = (await res.json()) as { data?: AdGuardQueryLogItem[] }
    const items = payload.data ?? []
    let synced = 0
    let skipped = 0

    for (const item of items) {
      const domain = item.question?.name?.replace(/\.$/, '').toLowerCase()
      const clientIp = item.client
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

      const matched = await correlateIpToUser(db, clientIp, queriedAt)

      const insertRes = await db.execute(
        `INSERT INTO nm_dns_logs
          (external_key, queried_at, client_ip, user_id, username, role_id, vlan_id, domain, query_type, status, reason, rule, elapsed_ms)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
         ON CONFLICT (external_key) DO NOTHING`,
        [
          externalKey,
          queriedAt,
          clientIp,
          matched?.user_id ?? null,
          matched?.username ?? null,
          matched?.role_id ?? null,
          matched?.vlan_id ?? null,
          domain,
          queryType,
          status,
          reason,
          rule,
          Number.isFinite(elapsedMs) ? elapsedMs : 0,
        ],
      )

      if (insertRes.rowCount > 0) synced++
      else skipped++
    }

    return { synced, skipped, totalFetched: items.length, source: 'adguard' }
  } catch (err) {
    return {
      synced: 0,
      skipped: 0,
      totalFetched: 0,
      source: 'adguard',
      error: err instanceof Error ? err.message : 'Koneksi AdGuard API gagal',
    }
  }
}
