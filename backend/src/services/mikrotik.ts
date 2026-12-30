import http from 'node:http'
import https from 'node:https'
import type { DbClient } from '../db/index.js'
import type { RoleRow } from '../types.js'
import { getRuntimeSettings } from './settings.js'

// Shared keep-alive agents to reuse TCP/TLS connections to RouterOS REST API
const httpAgent = new http.Agent({ keepAlive: true, maxSockets: 4 })
const httpsAgentInsecure = new https.Agent({ keepAlive: true, maxSockets: 4, rejectUnauthorized: false })
const httpsAgentStrict = new https.Agent({ keepAlive: true, maxSockets: 4, rejectUnauthorized: true })

// In-memory lease cache to avoid redundant DB writes for unchanged DHCP/ARP entries
const lastSyncedLeases = new Map<string, string>()

async function runWithConcurrency<T>(
  tasks: Array<() => Promise<T>>,
  concurrency = 4,
): Promise<T[]> {
  const results = new Array<T>(tasks.length)
  let nextIdx = 0
  const workers = Array.from({ length: Math.min(concurrency, tasks.length) }, async () => {
    while (nextIdx < tasks.length) {
      const idx = nextIdx++
      results[idx] = await tasks[idx]!()
    }
  })
  await Promise.all(workers)
  return results
}

export function normalizeIp(ip?: string | null): string | null {
  if (!ip) return null
  let cleaned = ip.trim()
  if (!cleaned || cleaned === '-' || cleaned === '0.0.0.0') return null
  if (/^::ffff:/i.test(cleaned)) {
    cleaned = cleaned.replace(/^::ffff:/i, '')
  }
  if (cleaned.includes('/')) {
    cleaned = cleaned.split('/')[0]!.trim()
  }
  if (!cleaned || cleaned === '-' || cleaned === '0.0.0.0') return null
  return cleaned
}

export function normalizeMac(mac?: string | null): string | null {
  if (!mac) return null
  const hex = mac.replace(/[^0-9a-fA-F]/g, '').toUpperCase()
  if (hex.length !== 12) return null
  return hex.match(/.{2}/g)!.join(':')
}

export function macVariants(mac?: string | null): string[] {
  const norm = normalizeMac(mac)
  if (!norm) return []
  const dashed = norm.replace(/:/g, '-')
  const plain = norm.replace(/:/g, '')
  return Array.from(new Set([norm, dashed, plain]))
}

function stripPortFromSrcAddress(src?: string | null): string | null {
  if (!src) return null
  const trimmed = src.trim()
  if (!trimmed) return null
  if (trimmed.startsWith('[')) {
    const end = trimmed.indexOf(']')
    if (end > 1) return normalizeIp(trimmed.slice(1, end))
  }
  const colonCount = (trimmed.match(/:/g) || []).length
  if (colonCount === 1) {
    return normalizeIp(trimmed.split(':')[0])
  }
  return normalizeIp(trimmed)
}

export async function upsertDhcpLease(
  db: DbClient,
  params: {
    mac: string
    ip: string
    hostname?: string
    serverName?: string
    source?: string
  },
): Promise<{ ok: boolean; mac: string | null; ip: string | null }> {
  const mac = normalizeMac(params.mac)
  const ip = normalizeIp(params.ip)
  if (!mac || !ip) {
    return { ok: false, mac, ip }
  }

  const now = new Date().toISOString()
  await db.execute(
    `INSERT INTO nm_dhcp_leases (mac_address, ip_address, hostname, server_name, source, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (mac_address) DO UPDATE SET
       ip_address = EXCLUDED.ip_address,
       hostname = CASE WHEN EXCLUDED.hostname <> '' THEN EXCLUDED.hostname ELSE nm_dhcp_leases.hostname END,
       server_name = CASE WHEN EXCLUDED.server_name <> '' THEN EXCLUDED.server_name ELSE nm_dhcp_leases.server_name END,
       source = EXCLUDED.source,
       updated_at = EXCLUDED.updated_at`,
    [
      mac,
      ip,
      (params.hostname || '').trim(),
      (params.serverName || '').trim(),
      (params.source || 'mikrotik').trim(),
      now,
    ],
  )

  const variants = macVariants(mac)
  if (variants.length === 3) {
    const activeSessions = await db.query<{ username: string }>(
      `SELECT DISTINCT username
       FROM radacct
       WHERE acctstoptime IS NULL
         AND username IS NOT NULL
         AND username <> ''
         AND UPPER(callingstationid) IN ($1, $2, $3)`,
      variants,
    )
    for (const s of activeSessions) {
      await db.execute(
        `UPDATE nm_users SET last_ip = $1 WHERE LOWER(email) = LOWER($2)`,
        [ip, s.username],
      )
    }
  }

  return { ok: true, mac, ip }
}

export async function lookupIpByMac(db: DbClient, mac?: string | null): Promise<string | null> {
  const norm = normalizeMac(mac)
  if (!norm) return null
  const row = await db.queryOne<{ ip_address: string }>(
    `SELECT ip_address FROM nm_dhcp_leases WHERE mac_address = $1 LIMIT 1`,
    [norm],
  )
  return normalizeIp(row?.ip_address)
}

export async function lookupIpsByMacs(db: DbClient, macs: Array<string | null | undefined>): Promise<Map<string, string>> {
  const result = new Map<string, string>()
  const unique = Array.from(new Set(macs.map((m) => normalizeMac(m)).filter((m): m is string => Boolean(m))))
  if (unique.length === 0) return result

  const chunkSize = 100
  for (let i = 0; i < unique.length; i += chunkSize) {
    const chunk = unique.slice(i, i + chunkSize)
    const placeholders = chunk.map((_, idx) => `$${idx + 1}`).join(', ')
    const rows = await db.query<{ mac_address: string; ip_address: string }>(
      `SELECT mac_address, ip_address FROM nm_dhcp_leases WHERE mac_address IN (${placeholders})`,
      chunk,
    )
    for (const r of rows) {
      const ip = normalizeIp(r.ip_address)
      if (ip) result.set(r.mac_address, ip)
    }
  }
  return result
}

export async function lookupMacByIp(db: DbClient, ip?: string | null): Promise<string | null> {
  const norm = normalizeIp(ip)
  if (!norm) return null
  const row = await db.queryOne<{ mac_address: string }>(
    `SELECT mac_address
     FROM nm_dhcp_leases
     WHERE ip_address = $1
     ORDER BY updated_at DESC
     LIMIT 1`,
    [norm],
  )
  return normalizeMac(row?.mac_address)
}

export async function lookupMacsByIps(db: DbClient, ips: Array<string | null | undefined>): Promise<Map<string, string>> {
  const result = new Map<string, string>()
  const unique = Array.from(new Set(ips.map((ip) => normalizeIp(ip)).filter((ip): ip is string => Boolean(ip))))
  if (unique.length === 0) return result

  const chunkSize = 100
  for (let i = 0; i < unique.length; i += chunkSize) {
    const chunk = unique.slice(i, i + chunkSize)
    const placeholders = chunk.map((_, idx) => `$${idx + 1}`).join(', ')
    const rows = await db.query<{ ip_address: string; mac_address: string; updated_at: string }>(
      `SELECT ip_address, mac_address, updated_at
       FROM nm_dhcp_leases
       WHERE ip_address IN (${placeholders})
       ORDER BY updated_at DESC`,
      chunk,
    )
    for (const r of rows) {
      if (!result.has(r.ip_address)) {
        const mac = normalizeMac(r.mac_address)
        if (mac) result.set(r.ip_address, mac)
      }
    }
  }
  return result
}

function normalizeBaseUrl(url: string): string {
  return url.trim().replace(/\/+$/, '')
}

async function mikrotikRequest<T>(opts: {
  url: string
  username: string
  password: string
  insecureTls: boolean
  method: 'GET' | 'POST' | 'DELETE'
  path: string
  body?: unknown
  timeoutMs?: number
}): Promise<T> {
  const baseUrl = normalizeBaseUrl(opts.url)
  const targetUrl = new URL(`${baseUrl}${opts.path.startsWith('/') ? opts.path : `/${opts.path}`}`)
  const isHttps = targetUrl.protocol === 'https:'
  const client = isHttps ? https : http
  const agent = isHttps
    ? (opts.insecureTls ? httpsAgentInsecure : httpsAgentStrict)
    : httpAgent
  const payload = opts.body !== undefined ? JSON.stringify(opts.body) : undefined

  const headers: Record<string, string> = {
    Accept: 'application/json',
  }
  if (opts.username || opts.password) {
    const token = Buffer.from(`${opts.username}:${opts.password}`).toString('base64')
    headers.Authorization = `Basic ${token}`
  }
  if (payload !== undefined) {
    headers['Content-Type'] = 'application/json'
    headers['Content-Length'] = String(Buffer.byteLength(payload, 'utf8'))
  }

  return new Promise<T>((resolve, reject) => {
    const req = client.request(
      {
        protocol: targetUrl.protocol,
        hostname: targetUrl.hostname,
        port: targetUrl.port || (isHttps ? 443 : 80),
        path: `${targetUrl.pathname}${targetUrl.search}`,
        method: opts.method,
        headers,
        agent,
        timeout: opts.timeoutMs ?? 5000,
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)))
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8').trim()
          const status = res.statusCode ?? 0
          if (status < 200 || status >= 300) {
            let detail = text
            try {
              const parsed = JSON.parse(text) as { message?: string; detail?: string }
              detail = parsed.detail || parsed.message || text
            } catch {
              // keep raw text
            }
            reject(new Error(`MikroTik REST HTTP ${status}${detail ? `: ${detail}` : ''}`))
            return
          }
          if (!text) {
            resolve(undefined as T)
            return
          }
          try {
            resolve(JSON.parse(text) as T)
          } catch {
            resolve(text as T)
          }
        })
      },
    )

    req.on('timeout', () => {
      req.destroy(new Error(`Timeout (${opts.timeoutMs ?? 5000}ms) menghubungi MikroTik REST API`))
    })
    req.on('error', (err) => {
      reject(err)
    })

    if (payload !== undefined) {
      req.write(payload)
    }
    req.end()
  })
}

export interface MikrotikApiTestResult {
  connected: boolean
  url: string
  identity?: string
  version?: string
  boardName?: string
  error?: string
}

export async function testMikrotikApi(
  db: DbClient,
  override?: {
    url?: string
    username?: string
    password?: string
    insecureTls?: boolean
  },
): Promise<MikrotikApiTestResult> {
  const settings = await getRuntimeSettings(db)
  const url = normalizeBaseUrl(override?.url || settings.mikrotikApiUrl)
  const username = override?.username ?? settings.mikrotikApiUsername
  const password = override?.password ?? settings.mikrotikApiPassword
  const insecureTls = override?.insecureTls ?? settings.mikrotikApiInsecureTls

  try {
    const [identityRes, resourceRes] = await Promise.all([
      mikrotikRequest<{ name?: string }>({
        url,
        username,
        password,
        insecureTls,
        method: 'GET',
        path: '/rest/system/identity',
      }),
      mikrotikRequest<{ version?: string; 'board-name'?: string }>({
        url,
        username,
        password,
        insecureTls,
        method: 'GET',
        path: '/rest/system/resource?.proplist=version,board-name',
      }),
    ])
    return {
      connected: true,
      url,
      identity: identityRes?.name,
      version: resourceRes?.version,
      boardName: resourceRes?.['board-name'],
    }
  } catch (err) {
    return {
      connected: false,
      url,
      error: err instanceof Error ? err.message : 'Gagal menghubungi MikroTik REST API',
    }
  }
}

interface MikrotikArpEntry {
  address?: string
  'mac-address'?: string
  interface?: string
  complete?: string
  disabled?: string
  invalid?: string
}

interface MikrotikDhcpLease {
  address?: string
  'active-address'?: string
  'mac-address'?: string
  'active-mac-address'?: string
  'host-name'?: string
  server?: string
  status?: string
  disabled?: string
}

interface NormalizedLeaseRecord {
  mac: string
  ip: string
  hostname: string
  serverName: string
  source: string
  priority: number
}

export async function syncMikrotikLeases(
  db: DbClient,
  force = false,
): Promise<{
  synced: number
  dhcpCount: number
  arpCount: number
  skipped?: boolean
  error?: string
}> {
  const settings = await getRuntimeSettings(db)
  if (!settings.mikrotikApiEnabled && !force) {
    return { synced: 0, dhcpCount: 0, arpCount: 0, skipped: true }
  }

  const reqBase = {
    url: settings.mikrotikApiUrl,
    username: settings.mikrotikApiUsername,
    password: settings.mikrotikApiPassword,
    insecureTls: settings.mikrotikApiInsecureTls,
    method: 'GET' as const,
  }

  const errors: string[] = []
  let arpEntries: MikrotikArpEntry[] = []
  let dhcpLeases: MikrotikDhcpLease[] = []
  let anySuccess = false

  await Promise.all([
    mikrotikRequest<MikrotikArpEntry[]>({
      ...reqBase,
      path: '/rest/ip/arp?.proplist=address,mac-address,interface,complete,disabled,invalid',
    })
      .then((res) => {
        if (Array.isArray(res)) {
          arpEntries = res
          anySuccess = true
        }
      })
      .catch((err) => {
        errors.push(`ARP: ${err instanceof Error ? err.message : String(err)}`)
      }),
    mikrotikRequest<MikrotikDhcpLease[]>({
      ...reqBase,
      path: '/rest/ip/dhcp-server/lease?.proplist=address,active-address,mac-address,active-mac-address,host-name,server,status,disabled',
    })
      .then((res) => {
        if (Array.isArray(res)) {
          dhcpLeases = res
          anySuccess = true
        }
      })
      .catch((err) => {
        errors.push(`DHCP: ${err instanceof Error ? err.message : String(err)}`)
      }),
  ])

  if (!anySuccess) {
    return {
      synced: 0,
      dhcpCount: 0,
      arpCount: 0,
      error: errors.join('; ') || 'Gagal membaca ARP/DHCP dari MikroTik REST API',
    }
  }

  // Deduplicate by MAC in memory with priority: bound DHCP (3) > static DHCP (2) > ARP (1)
  const dedup = new Map<string, NormalizedLeaseRecord>()
  const putLease = (rec: NormalizedLeaseRecord) => {
    const existing = dedup.get(rec.mac)
    if (!existing || rec.priority >= existing.priority) {
      dedup.set(rec.mac, {
        ...rec,
        hostname: rec.hostname || existing?.hostname || '',
        serverName: rec.serverName || existing?.serverName || '',
      })
    }
  }

  let arpCount = 0
  for (const a of arpEntries) {
    if (a.disabled === 'true' || a.invalid === 'true' || a.complete === 'false') continue
    const ip = normalizeIp(a.address)
    const mac = normalizeMac(a['mac-address'])
    if (!ip || !mac) continue
    arpCount++
    putLease({
      mac,
      ip,
      hostname: '',
      serverName: (a.interface || '').trim(),
      source: 'mikrotik-arp',
      priority: 1,
    })
  }

  let dhcpCount = 0
  for (const l of dhcpLeases) {
    if (l.disabled === 'true') continue
    const ip = normalizeIp(l['active-address'] || l.address)
    const mac = normalizeMac(l['active-mac-address'] || l['mac-address'])
    if (!ip || !mac) continue
    dhcpCount++
    const isBound = l.status === 'bound'
    putLease({
      mac,
      ip,
      hostname: (l['host-name'] || '').trim(),
      serverName: (l.server || '').trim(),
      source: isBound ? 'mikrotik-dhcp' : 'mikrotik-dhcp-static',
      priority: isBound ? 3 : 2,
    })
  }

  const toUpsert: Array<{ rec: NormalizedLeaseRecord; fingerprint: string }> = []
  for (const rec of dedup.values()) {
    const fingerprint = `${rec.ip}|${rec.hostname}|${rec.serverName}|${rec.source}`
    if (!force && lastSyncedLeases.get(rec.mac) === fingerprint) continue
    toUpsert.push({ rec, fingerprint })
  }

  if (toUpsert.length > 0) {
    const now = new Date().toISOString()
    await db.transaction(async (tx) => {
      for (const { rec } of toUpsert) {
        await tx.execute(
          `INSERT INTO nm_dhcp_leases (mac_address, ip_address, hostname, server_name, source, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT (mac_address) DO UPDATE SET
             ip_address = EXCLUDED.ip_address,
             hostname = CASE WHEN EXCLUDED.hostname <> '' THEN EXCLUDED.hostname ELSE nm_dhcp_leases.hostname END,
             server_name = CASE WHEN EXCLUDED.server_name <> '' THEN EXCLUDED.server_name ELSE nm_dhcp_leases.server_name END,
             source = EXCLUDED.source,
             updated_at = EXCLUDED.updated_at`,
          [rec.mac, rec.ip, rec.hostname, rec.serverName, rec.source, now],
        )
      }

      // Sinkronkan last_ip untuk sesi radacct aktif yang cocok MAC-nya
      const activeSessions = await tx.query<{ username: string; callingstationid: string | null }>(
        `SELECT DISTINCT username, callingstationid
         FROM radacct
         WHERE acctstoptime IS NULL
           AND username IS NOT NULL
           AND username <> ''
           AND callingstationid IS NOT NULL
           AND callingstationid <> ''`,
      )
      const changedByMac = new Map<string, string>(toUpsert.map((item) => [item.rec.mac, item.rec.ip]))
      for (const s of activeSessions) {
        const mac = normalizeMac(s.callingstationid)
        if (!mac) continue
        const ip = changedByMac.get(mac)
        if (!ip) continue
        await tx.execute(
          `UPDATE nm_users SET last_ip = $1 WHERE LOWER(email) = LOWER($2)`,
          [ip, s.username],
        )
      }
    })

    for (const { rec, fingerprint } of toUpsert) {
      lastSyncedLeases.set(rec.mac, fingerprint)
    }
  }

  return {
    synced: toUpsert.length,
    dhcpCount,
    arpCount,
    ...(errors.length > 0 ? { error: errors.join('; ') } : {}),
  }
}

export interface MikrotikApiDisconnectResult {
  attempted: boolean
  disconnectedDot1x: number
  disconnectedHotspot: number
  removedHotspotHosts: number
  flushedConnections: number
  messages: string[]
  error?: string
}

async function removeMikrotikIds(
  reqOpts: {
    url: string
    username: string
    password: string
    insecureTls: boolean
  },
  basePath: string,
  ids: string[],
): Promise<number> {
  if (ids.length === 0) return 0
  const batchSize = 50
  let removed = 0

  for (let i = 0; i < ids.length; i += batchSize) {
    const batch = ids.slice(i, i + batchSize)
    try {
      await mikrotikRequest({
        ...reqOpts,
        method: 'POST',
        path: `${basePath}/remove`,
        body: { '.id': batch.join(',') },
      })
      removed += batch.length
    } catch {
      // Fallback per-item removal (handles case where one ID already vanished)
      for (const id of batch) {
        try {
          await mikrotikRequest({
            ...reqOpts,
            method: 'POST',
            path: `${basePath}/remove`,
            body: { '.id': id },
          })
          removed++
        } catch {
          try {
            await mikrotikRequest({
              ...reqOpts,
              method: 'DELETE',
              path: `${basePath}/${encodeURIComponent(id)}`,
            })
            removed++
          } catch {
            // Item may already be removed
          }
        }
      }
    }
  }
  return removed
}

export async function forceDisconnectManyOnMikrotikApi(
  db: DbClient,
  target: {
    usernames: string[]
    macAddresses: string[]
    ipAddresses: string[]
  },
): Promise<MikrotikApiDisconnectResult> {
  const settings = await getRuntimeSettings(db)
  if (!settings.mikrotikApiEnabled) {
    return {
      attempted: false,
      disconnectedDot1x: 0,
      disconnectedHotspot: 0,
      removedHotspotHosts: 0,
      flushedConnections: 0,
      messages: [],
    }
  }

  const targetUsers = new Set(target.usernames.map((u) => u.trim().toLowerCase()).filter(Boolean))
  const targetMacs = new Set(target.macAddresses.map((m) => normalizeMac(m)).filter((m): m is string => Boolean(m)))
  const targetIps = new Set(target.ipAddresses.map((ip) => normalizeIp(ip)).filter((ip): ip is string => Boolean(ip)))

  const reqOpts = {
    url: settings.mikrotikApiUrl,
    username: settings.mikrotikApiUsername,
    password: settings.mikrotikApiPassword,
    insecureTls: settings.mikrotikApiInsecureTls,
  }

  let disconnectedHotspot = 0
  let removedHotspotHosts = 0
  let flushedConnections = 0
  const messages: string[] = []
  const errors: string[] = []

  // Fetch hotspot active & hotspot host in parallel using minimal .proplist (dot1x skipped)
  const [hsActiveRes, hsHostsRes] = await Promise.all([
    mikrotikRequest<Array<{ '.id'?: string; user?: string; 'mac-address'?: string; address?: string }>>({
      ...reqOpts,
      method: 'GET',
      path: '/rest/ip/hotspot/active?.proplist=.id,user,mac-address,address',
    }).catch((err) => {
      errors.push(`hotspot-active: ${err instanceof Error ? err.message : String(err)}`)
      return null
    }),
    mikrotikRequest<Array<{ '.id'?: string; 'mac-address'?: string; address?: string; 'to-address'?: string }>>({
      ...reqOpts,
      method: 'GET',
      path: '/rest/ip/hotspot/host?.proplist=.id,mac-address,address,to-address',
    }).catch((err) => {
      errors.push(`hotspot-host: ${err instanceof Error ? err.message : String(err)}`)
      return null
    }),
  ])

  // 1. Remove matching Hotspot active sessions
  if (Array.isArray(hsActiveRes)) {
    const activeIds: string[] = []
    for (const entry of hsActiveRes) {
      const entryId = entry['.id']
      if (!entryId) continue
      const entryUser = (entry.user || '').trim().toLowerCase()
      const entryMac = normalizeMac(entry['mac-address'])
      const entryIp = normalizeIp(entry.address)
      const matched =
        (entryUser !== '' && targetUsers.has(entryUser)) ||
        (entryMac !== null && targetMacs.has(entryMac)) ||
        (entryIp !== null && targetIps.has(entryIp))
      if (!matched) continue

      activeIds.push(entryId)
      if (entryMac) targetMacs.add(entryMac)
      if (entryIp) targetIps.add(entryIp)
    }
    if (activeIds.length > 0) {
      disconnectedHotspot = await removeMikrotikIds(reqOpts, '/rest/ip/hotspot/active', activeIds)
      if (disconnectedHotspot > 0) {
        messages.push(`REST API: ${disconnectedHotspot} sesi Hotspot aktif dihapus dari RB3011.`)
      }
    }
  }

  // 2. Remove matching Hotspot host entries
  if (Array.isArray(hsHostsRes)) {
    const hostIds: string[] = []
    for (const entry of hsHostsRes) {
      const entryId = entry['.id']
      if (!entryId) continue
      const entryMac = normalizeMac(entry['mac-address'])
      const entryIp = normalizeIp(entry.address)
      const entryToIp = normalizeIp(entry['to-address'])
      const matched =
        (entryMac !== null && targetMacs.has(entryMac)) ||
        (entryIp !== null && targetIps.has(entryIp)) ||
        (entryToIp !== null && targetIps.has(entryToIp))
      if (!matched) continue

      hostIds.push(entryId)
      if (entryIp) targetIps.add(entryIp)
      if (entryToIp) targetIps.add(entryToIp)
    }
    if (hostIds.length > 0) {
      removedHotspotHosts = await removeMikrotikIds(reqOpts, '/rest/ip/hotspot/host', hostIds)
      if (removedHotspotHosts > 0) {
        messages.push(`REST API: ${removedHotspotHosts} entri Hotspot host dibersihkan.`)
      }
    }
  }

  // 3. Flush active firewall connections only when target IPs exist
  if (targetIps.size > 0) {
    try {
      const conns = await mikrotikRequest<Array<{ '.id'?: string; 'src-address'?: string }>>({
        ...reqOpts,
        method: 'GET',
        path: '/rest/ip/firewall/connection?.proplist=.id,src-address',
      })
      if (Array.isArray(conns)) {
        const idsToRemove: string[] = []
        for (const conn of conns) {
          if (!conn['.id']) continue
          const srcIp = stripPortFromSrcAddress(conn['src-address'])
          if (srcIp && targetIps.has(srcIp)) {
            idsToRemove.push(conn['.id'])
          }
        }
        if (idsToRemove.length > 0) {
          flushedConnections = await removeMikrotikIds(reqOpts, '/rest/ip/firewall/connection', idsToRemove)
          if (flushedConnections > 0) {
            messages.push(`REST API: ${flushedConnections} koneksi aktif di connection tracking diputus.`)
          }
        }
      }
    } catch (err) {
      errors.push(`connections: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  return {
    attempted: true,
    disconnectedDot1x: 0,
    disconnectedHotspot,
    removedHotspotHosts,
    flushedConnections,
    messages,
    ...(errors.length > 0 ? { error: errors.join('; ') } : {}),
  }
}

export async function forceDisconnectOnMikrotikApi(
  db: DbClient,
  target: {
    username: string
    macAddresses: string[]
    ipAddresses: string[]
    nasPorts?: string[]
  },
): Promise<MikrotikApiDisconnectResult> {
  return forceDisconnectManyOnMikrotikApi(db, {
    usernames: target.username ? [target.username] : [],
    macAddresses: target.macAddresses,
    ipAddresses: target.ipAddresses,
  })
}

export interface Dot1xDiagnosticItem {
  severity: 'ok' | 'warning' | 'error'
  title: string
  detail: string
  fix?: string
}

export type MikrotikCleanupCategory =
  | 'dot1x'
  | 'ip-address'
  | 'ip-pool'
  | 'firewall-filter'
  | 'firewall-nat'
  | 'firewall-address-list'
  | 'interface-list'
  | 'logging'

export interface MikrotikCleanupItem {
  id: string
  category: MikrotikCleanupCategory
  path: string
  label: string
  reason: string
  command: string
}

export interface MikrotikDot1xDiagnosticResult {
  connected: boolean
  mode: 'hotspot' | 'dot1x' | 'mixed' | 'none'
  issues: Dot1xDiagnosticItem[]
  cleanupCandidates: MikrotikCleanupItem[]
  summary: {
    bridges: Array<{ name: string; vlanFiltering: boolean; pvid: number }>
    dot1xPorts: Array<{ interface: string; authTypes: string; rejectVlanId?: string; edge?: string; pvid?: string; hw?: string }>
    dot1xActive: Array<{ interface: string; username: string; macAddress: string; vlanId: string; status: string }>
    hotspotServers: Array<{ name: string; interface: string; addressPool: string; profile: string }>
    hotspotActive: Array<{ user: string; address: string; macAddress: string; server: string; uptime: string }>
    ipPools: Array<{ name: string; ranges: string }>
    dhcpVlans: Array<{ vlanId: number; interface: string; dhcpServer: string; pool: string }>
    legacyRolePools: Array<{ id: number; name: string; slug: string; ipPool: string }>
    stats: {
      ipAddresses: number
      ipPools: number
      firewallFilters: number
      firewallNats: number
      staticAddressLists: number
      customInterfaceLists: number
      unusedCount: number
    }
    rolesCheck: Array<{
      id: number
      name: string
      slug: string
      vlanId: number
      radiusVlanId: string | null
      hasDhcpOnRouter: boolean
      inBridgeVlan: boolean
      ipPool: string
      addressList: string
      radiusIpPool: string | null
      radiusAddressList: string | null
      hasPoolOnRouter: boolean
      hasFirewallAccept: boolean
    }>
  }
  error?: string
}

function isRouterOsTrue(val: unknown): boolean {
  if (typeof val === 'boolean') return val
  if (typeof val === 'string') return val.trim().toLowerCase() === 'true' || val.trim().toLowerCase() === 'yes'
  return false
}

function parseCsvList(val?: string | null): string[] {
  if (!val) return []
  return val
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
}

function parseVlanIdList(val?: string | null): number[] {
  if (!val) return []
  const ids = new Set<number>()
  for (const token of parseCsvList(val)) {
    const rangeMatch = token.match(/^(\d+)\s*-\s*(\d+)$/)
    if (rangeMatch) {
      const start = Number(rangeMatch[1])
      const end = Number(rangeMatch[2])
      if (Number.isInteger(start) && Number.isInteger(end) && start >= 1 && end <= 4094 && start <= end) {
        for (let v = start; v <= end; v++) ids.add(v)
      }
      continue
    }
    const num = Number(token)
    if (Number.isInteger(num) && num >= 1 && num <= 4094) {
      ids.add(num)
    }
  }
  return Array.from(ids)
}

function parseIpv4ToUint(ip: string): number | null {
  const parts = ip.trim().split('.')
  if (parts.length !== 4) return null
  let val = 0
  for (const p of parts) {
    if (!/^\d+$/.test(p)) return null
    const n = Number(p)
    if (!Number.isInteger(n) || n < 0 || n > 255) return null
    val = ((val << 8) | n) >>> 0
  }
  return val >>> 0
}

function ipInCidr(ip: string, cidr: string): boolean {
  const [netStr, prefixStr] = cidr.trim().split('/')
  if (!netStr || prefixStr === undefined || !/^\d+$/.test(prefixStr)) return false
  const prefix = Number(prefixStr)
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > 32) return false
  const ipNum = parseIpv4ToUint(ip)
  const netNum = parseIpv4ToUint(netStr)
  if (ipNum === null || netNum === null) return false
  const mask = prefix === 0 ? 0 : ((0xffffffff << (32 - prefix)) >>> 0)
  return (ipNum & mask) === (netNum & mask)
}

function extractFirstIpFromPoolRange(ranges?: string | null): string | null {
  if (!ranges) return null
  const firstSegment = ranges.split(',')[0]?.trim() || ''
  const firstIp = firstSegment.split('-')[0]?.trim() || ''
  return parseIpv4ToUint(firstIp) !== null ? firstIp : null
}

function isNonePool(val?: string | null): boolean {
  const cleaned = String(val ?? '').trim().toLowerCase()
  return cleaned === '' || cleaned === 'none'
}

interface MikrotikBridgeRow {
  name?: string
  'vlan-filtering'?: string | boolean
  pvid?: string | number
}

interface MikrotikBridgePortRow {
  interface?: string
  bridge?: string
  pvid?: string | number
  edge?: string
  hw?: string | boolean
  disabled?: string | boolean
}

interface MikrotikBridgeVlanRow {
  bridge?: string
  'vlan-ids'?: string
  tagged?: string
  untagged?: string
  'current-tagged'?: string
  dynamic?: string | boolean
  disabled?: string | boolean
}

interface MikrotikVlanInterfaceRow {
  name?: string
  interface?: string
  'vlan-id'?: string | number
  disabled?: string | boolean
}

interface MikrotikDhcpServerRow {
  name?: string
  interface?: string
  'address-pool'?: string
  disabled?: string | boolean
  invalid?: string | boolean
}

interface MikrotikDot1xServerRow {
  '.id'?: string
  interface?: string
  'auth-types'?: string
  'reject-vlan-id'?: string | number
  disabled?: string | boolean
}

interface MikrotikIpPoolRow {
  '.id'?: string
  name?: string
  ranges?: string
}

interface MikrotikHotspotServerRow {
  name?: string
  interface?: string
  'address-pool'?: string
  profile?: string
  disabled?: string | boolean
}

interface MikrotikHotspotProfileRow {
  name?: string
  'hotspot-address'?: string
  'use-radius'?: string | boolean
  'radius-accounting'?: string | boolean
  'radius-interim-update'?: string
  'login-by'?: string
}

interface MikrotikHotspotUserProfileRow {
  name?: string
  'address-pool'?: string
}

interface MikrotikHotspotActiveRow {
  user?: string
  address?: string
  'mac-address'?: string
  server?: string
  uptime?: string
}

interface MikrotikFirewallFilterRow {
  '.id'?: string
  chain?: string
  action?: string
  'in-interface'?: string
  'in-interface-list'?: string
  'out-interface'?: string
  'out-interface-list'?: string
  'src-address'?: string
  'dst-address'?: string
  'src-address-list'?: string
  'dst-address-list'?: string
  protocol?: string
  'dst-port'?: string
  hotspot?: string
  comment?: string
  dynamic?: string | boolean
  disabled?: string | boolean
  invalid?: string | boolean
}

interface MikrotikFirewallNatRow {
  '.id'?: string
  chain?: string
  action?: string
  'in-interface'?: string
  'in-interface-list'?: string
  'out-interface-list'?: string
  'src-address-list'?: string
  'dst-address-list'?: string
  protocol?: string
  'dst-port'?: string
  'to-addresses'?: string
  comment?: string
  dynamic?: string | boolean
  disabled?: string | boolean
  invalid?: string | boolean
}

interface MikrotikAddressListRow {
  '.id'?: string
  list?: string
  address?: string
  comment?: string
  dynamic?: string | boolean
  disabled?: string | boolean
}

interface MikrotikInterfaceListRow {
  '.id'?: string
  name?: string
  builtin?: string | boolean
  dynamic?: string | boolean
  comment?: string
}

interface MikrotikInterfaceListMemberRow {
  '.id'?: string
  list?: string
  interface?: string
  dynamic?: string | boolean
}

interface MikrotikIpAddressRow {
  '.id'?: string
  address?: string
  network?: string
  interface?: string
  comment?: string
  dynamic?: string | boolean
  disabled?: string | boolean
  invalid?: string | boolean
}

interface MikrotikRadiusRow {
  '.id'?: string
  address?: string
  service?: string
  comment?: string
  disabled?: string | boolean
}

interface MikrotikRadiusIncomingRow {
  accept?: string | boolean
  port?: string | number
}

interface MikrotikLoggingRow {
  '.id'?: string
  topics?: string
  action?: string
  prefix?: string
  disabled?: string | boolean
}

const BUILTIN_OR_PROTECTED_IFACE_LISTS = new Set(['all', 'none', 'dynamic', 'static', 'wan', 'mgmt'])
const LEGACY_VLAN_NAMES = new Set(['vlan500-bod', 'vlan200-guest'])
const LEGACY_INTERNAL_ADDR_LISTS = new Set(['INTERNAL-NETS', 'INTERNAL-VLANS'])

export async function diagnoseMikrotikDot1x(db: DbClient): Promise<MikrotikDot1xDiagnosticResult> {
  const settings = await getRuntimeSettings(db)
  const reqOpts = {
    url: settings.mikrotikApiUrl,
    username: settings.mikrotikApiUsername,
    password: settings.mikrotikApiPassword,
    insecureTls: settings.mikrotikApiInsecureTls,
    method: 'GET' as const,
  }

  const [roles, groupReplies] = await Promise.all([
    db.query<RoleRow>('SELECT * FROM nm_roles ORDER BY vlan_id ASC, name ASC'),
    db.query<{ groupname: string; attribute: string; value: string }>(
      `SELECT groupname, attribute, value
       FROM radgroupreply
       WHERE attribute IN (
         'Tunnel-Type',
         'Tunnel-Medium-Type',
         'Tunnel-Private-Group-Id',
         'Framed-Pool',
         'Mikrotik-Address-List',
         'Mikrotik-Rate-Limit',
         'Acct-Interim-Interval',
         'Session-Timeout'
       )`,
    ),
  ])

  const groupAttrMap = new Map<string, Map<string, string[]>>()
  for (const row of groupReplies) {
    let attrMap = groupAttrMap.get(row.groupname)
    if (!attrMap) {
      attrMap = new Map<string, string[]>()
      groupAttrMap.set(row.groupname, attrMap)
    }
    const vals = attrMap.get(row.attribute) || []
    vals.push(String(row.value).trim())
    attrMap.set(row.attribute, vals)
  }

  // Framed-Pool per Role adalah desain aktif untuk memisahkan segmen IP tiap Role
  const legacyRolePools: Array<{ id: number; name: string; slug: string; ipPool: string }> = []

  const emptySummary: MikrotikDot1xDiagnosticResult['summary'] = {
    bridges: [],
    dot1xPorts: [],
    dot1xActive: [],
    hotspotServers: [],
    hotspotActive: [],
    ipPools: [],
    dhcpVlans: [],
    legacyRolePools,
    stats: {
      ipAddresses: 0,
      ipPools: 0,
      firewallFilters: 0,
      firewallNats: 0,
      staticAddressLists: 0,
      customInterfaceLists: 0,
      unusedCount: 0,
    },
    rolesCheck: [],
  }

  const errors: string[] = []
  async function safeGet<T>(label: string, path: string): Promise<T[]> {
    try {
      const res = await mikrotikRequest<T[]>({ ...reqOpts, path })
      return Array.isArray(res) ? res : []
    } catch (err) {
      errors.push(`${label}: ${err instanceof Error ? err.message : String(err)}`)
      return []
    }
  }

  async function safeGetObject<T>(label: string, path: string): Promise<T | null> {
    try {
      const res = await mikrotikRequest<T>({ ...reqOpts, path })
      return res && typeof res === 'object' && !Array.isArray(res) ? res : null
    } catch (err) {
      errors.push(`${label}: ${err instanceof Error ? err.message : String(err)}`)
      return null
    }
  }

  let bridgesRaw: MikrotikBridgeRow[] = []
  let bridgePortsRaw: MikrotikBridgePortRow[] = []
  let bridgeVlansRaw: MikrotikBridgeVlanRow[] = []
  let vlanIfacesRaw: MikrotikVlanInterfaceRow[] = []
  let dhcpServersRaw: MikrotikDhcpServerRow[] = []
  let dot1xServersRaw: MikrotikDot1xServerRow[] = []
  let ipPoolsRaw: MikrotikIpPoolRow[] = []
  let ipAddressesRaw: MikrotikIpAddressRow[] = []
  let radiusRaw: MikrotikRadiusRow[] = []
  let radiusIncomingRaw: MikrotikRadiusIncomingRow | null = null
  let hotspotServersRaw: MikrotikHotspotServerRow[] = []
  let hotspotProfilesRaw: MikrotikHotspotProfileRow[] = []
  let hotspotUserProfilesRaw: MikrotikHotspotUserProfileRow[] = []
  let hotspotActiveRaw: MikrotikHotspotActiveRow[] = []
  let firewallFilterRaw: MikrotikFirewallFilterRow[] = []
  let firewallNatRaw: MikrotikFirewallNatRow[] = []
  let addressListRaw: MikrotikAddressListRow[] = []
  let ifaceListRaw: MikrotikInterfaceListRow[] = []
  let ifaceListMemberRaw: MikrotikInterfaceListMemberRow[] = []
  let loggingRaw: MikrotikLoggingRow[] = []

  const tasks: Array<() => Promise<void>> = [
    async () => { bridgesRaw = await safeGet('bridge', '/rest/interface/bridge?.proplist=name,vlan-filtering,pvid') },
    async () => { bridgePortsRaw = await safeGet('bridge-port', '/rest/interface/bridge/port?.proplist=interface,bridge,pvid,edge,hw,disabled') },
    async () => { bridgeVlansRaw = await safeGet('bridge-vlan', '/rest/interface/bridge/vlan?.proplist=bridge,vlan-ids,tagged,untagged,current-tagged,dynamic,disabled') },
    async () => { vlanIfacesRaw = await safeGet('vlan', '/rest/interface/vlan?.proplist=name,interface,vlan-id,disabled') },
    async () => { dhcpServersRaw = await safeGet('dhcp-server', '/rest/ip/dhcp-server?.proplist=name,interface,address-pool,disabled,invalid') },
    async () => { dot1xServersRaw = await safeGet('dot1x-server', '/rest/interface/dot1x/server?.proplist=.id,interface,auth-types,reject-vlan-id,disabled') },
    async () => { ipPoolsRaw = await safeGet('ip-pool', '/rest/ip/pool?.proplist=.id,name,ranges') },
    async () => { ipAddressesRaw = await safeGet('ip-address', '/rest/ip/address?.proplist=.id,address,network,interface,comment,dynamic,disabled,invalid') },
    async () => { radiusRaw = await safeGet('radius', '/rest/radius?.proplist=.id,address,service,comment,disabled') },
    async () => { radiusIncomingRaw = await safeGetObject('radius-incoming', '/rest/radius/incoming') },
    async () => { hotspotServersRaw = await safeGet('hotspot', '/rest/ip/hotspot?.proplist=name,interface,address-pool,profile,disabled') },
    async () => { hotspotProfilesRaw = await safeGet('hotspot-profile', '/rest/ip/hotspot/profile?.proplist=name,hotspot-address,use-radius,radius-accounting,radius-interim-update,login-by') },
    async () => { hotspotUserProfilesRaw = await safeGet('hotspot-user-profile', '/rest/ip/hotspot/user/profile?.proplist=name,address-pool') },
    async () => { hotspotActiveRaw = await safeGet('hotspot-active', '/rest/ip/hotspot/active?.proplist=user,address,mac-address,server,uptime') },
    async () => { firewallFilterRaw = await safeGet('firewall-filter', '/rest/ip/firewall/filter?.proplist=.id,chain,action,in-interface,in-interface-list,out-interface,out-interface-list,src-address,dst-address,src-address-list,dst-address-list,protocol,dst-port,hotspot,comment,dynamic,disabled,invalid') },
    async () => { firewallNatRaw = await safeGet('firewall-nat', '/rest/ip/firewall/nat?.proplist=.id,chain,action,in-interface,in-interface-list,out-interface-list,src-address-list,dst-address-list,protocol,dst-port,to-addresses,comment,dynamic,disabled,invalid') },
    async () => { addressListRaw = await safeGet('firewall-address-list', '/rest/ip/firewall/address-list?.proplist=.id,list,address,comment,dynamic,disabled') },
    async () => { ifaceListRaw = await safeGet('interface-list', '/rest/interface/list?.proplist=.id,name,builtin,dynamic,comment') },
    async () => { ifaceListMemberRaw = await safeGet('interface-list-member', '/rest/interface/list/member?.proplist=.id,list,interface,dynamic') },
    async () => { loggingRaw = await safeGet('logging', '/rest/system/logging?.proplist=.id,topics,action,prefix,disabled') },
  ]
  await runWithConcurrency(tasks, 4)

  const connected = errors.length < tasks.length
  if (!connected) {
    return {
      connected: false,
      mode: 'none',
      issues: [
        {
          severity: 'error',
          title: 'Tidak dapat menghubungi MikroTik REST API',
          detail: errors.join('; ') || `Gagal terhubung ke ${settings.mikrotikApiUrl}`,
          fix: 'Aktifkan integrasi REST API di halaman Pengaturan, pastikan URL/username/password benar, dan coba Test Koneksi API.',
        },
      ],
      cleanupCandidates: [],
      summary: emptySummary,
      error: errors.join('; '),
    }
  }

  const issues: Dot1xDiagnosticItem[] = []
  const cleanupCandidates: MikrotikCleanupItem[] = []

  if (errors.length > 0) {
    issues.push({
      severity: 'warning',
      title: 'Sebagian endpoint REST API gagal dibaca',
      detail: errors.join('; '),
    })
  }

  const bridges = bridgesRaw
    .filter((b) => b.name)
    .map((b) => ({
      name: String(b.name),
      vlanFiltering: isRouterOsTrue(b['vlan-filtering']),
      pvid: Number(b.pvid || 1) || 1,
    }))
  const bridgeMap = new Map(bridges.map((b) => [b.name, b]))

  const enabledBridgePorts = bridgePortsRaw.filter((p) => p.interface && !isRouterOsTrue(p.disabled))
  const bridgePortByIface = new Map(enabledBridgePorts.map((p) => [String(p.interface), p]))

  const enabledDot1xServers = dot1xServersRaw.filter((s) => s.interface && !isRouterOsTrue(s.disabled))
  const dot1xPorts = enabledDot1xServers.map((s) => {
    const iface = String(s.interface)
    const bp = bridgePortByIface.get(iface)
    const rejectRaw = s['reject-vlan-id'] !== undefined ? String(s['reject-vlan-id']).trim() : ''
    return {
      interface: iface,
      authTypes: String(s['auth-types'] || 'dot1x'),
      ...(rejectRaw && rejectRaw !== 'none' ? { rejectVlanId: rejectRaw } : {}),
      ...(bp?.edge !== undefined ? { edge: String(bp.edge) } : {}),
      ...(bp?.pvid !== undefined ? { pvid: String(bp.pvid) } : {}),
      ...(bp?.hw !== undefined ? { hw: String(bp.hw) } : {}),
    }
  })

  const enabledHotspots = hotspotServersRaw.filter((h) => !isRouterOsTrue(h.disabled))
  const hotspotServers = enabledHotspots.map((h) => ({
    name: String(h.name || '-'),
    interface: String(h.interface || '-'),
    addressPool: String(h['address-pool'] || 'none').trim() || 'none',
    profile: String(h.profile || 'default'),
  }))
  const hotspotIfaceSet = new Set(hotspotServers.map((h) => h.interface))
  const hsProfileMap = new Map(hotspotProfilesRaw.filter((p) => p.name).map((p) => [String(p.name), p]))

  const hotspotActive = hotspotActiveRaw.map((a) => ({
    user: String(a.user || '-'),
    address: String(a.address || '-'),
    macAddress: String(a['mac-address'] || '-'),
    server: String(a.server || '-'),
    uptime: String(a.uptime || '-'),
  }))

  const ipPools = ipPoolsRaw
    .filter((p) => p.name)
    .map((p) => ({
      name: String(p.name),
      ranges: String(p.ranges || ''),
    }))
  const ipPoolSet = new Set(ipPools.map((p) => p.name))
  const ipPoolRangeMap = new Map(ipPools.map((p) => [p.name, p.ranges]))

  const mode: MikrotikDot1xDiagnosticResult['mode'] =
    enabledHotspots.length > 0 && enabledDot1xServers.length > 0
      ? 'mixed'
      : enabledHotspots.length > 0
        ? 'hotspot'
        : enabledDot1xServers.length > 0
          ? 'dot1x'
          : 'none'

  // Map VLAN interfaces -> VLAN ID & parent bridge
  const vlanIfaceMap = new Map<string, number>()
  const vlanParentBridgeMap = new Map<string, string>()
  for (const v of vlanIfacesRaw) {
    if (!v.name || isRouterOsTrue(v.disabled)) continue
    const vid = Number(v['vlan-id'])
    if (Number.isInteger(vid) && vid >= 1 && vid <= 4094) {
      vlanIfaceMap.set(String(v.name), vid)
    }
    if (v.interface) {
      vlanParentBridgeMap.set(String(v.name), String(v.interface))
    }
  }

  // Map active DHCP servers -> VLAN ID & used pools
  const dhcpVlans: MikrotikDot1xDiagnosticResult['summary']['dhcpVlans'] = []
  const dhcpVlanSet = new Set<number>()
  const dhcpPoolsByIface = new Map<string, string[]>()
  const usedPoolNames = new Set<string>()
  for (const d of dhcpServersRaw) {
    if (isRouterOsTrue(d.disabled) || isRouterOsTrue(d.invalid) || !d.interface) continue
    const ifaceName = String(d.interface)
    const poolName = String(d['address-pool'] || '').trim()
    if (poolName && !isNonePool(poolName) && poolName !== 'static-only') {
      usedPoolNames.add(poolName)
      const list = dhcpPoolsByIface.get(ifaceName) || []
      list.push(poolName)
      dhcpPoolsByIface.set(ifaceName, list)
    }
    let vlanId: number | null = null
    if (bridgeMap.has(ifaceName)) {
      vlanId = bridgeMap.get(ifaceName)!.pvid || 1
    } else if (vlanIfaceMap.has(ifaceName)) {
      vlanId = vlanIfaceMap.get(ifaceName)!
    }
    if (vlanId !== null) {
      dhcpVlanSet.add(vlanId)
      dhcpVlans.push({
        vlanId,
        interface: ifaceName,
        dhcpServer: String(d.name || ''),
        pool: poolName,
      })
    }
  }
  for (const hs of hotspotServers) {
    if (!isNonePool(hs.addressPool)) usedPoolNames.add(hs.addressPool)
  }
  for (const up of hotspotUserProfilesRaw) {
    const p = String(up['address-pool'] || '').trim()
    if (!isNonePool(p)) usedPoolNames.add(p)
  }
  for (const r of roles) {
    const p = (r.mikrotik_ip_pool || '').trim()
    if (p) usedPoolNames.add(p)
  }

  const bridgeTaggedVlans = new Set<number>()
  for (const bv of bridgeVlansRaw) {
    if (isRouterOsTrue(bv.disabled)) continue
    const bridgeName = String(bv.bridge || '')
    const tagged = new Set([...parseCsvList(bv.tagged), ...parseCsvList(bv['current-tagged'])])
    if (bridgeName && tagged.has(bridgeName)) {
      for (const vid of parseVlanIdList(bv['vlan-ids'])) {
        bridgeTaggedVlans.add(vid)
      }
    }
  }

  // Primary Hotspot gateway IPs per interface (protected from cleanup)
  const primaryHotspotGwsByIface = new Map<string, Set<string>>()
  for (const hs of hotspotServers) {
    const gwSet = primaryHotspotGwsByIface.get(hs.interface) || new Set<string>()
    const prof = hsProfileMap.get(hs.profile)
    const hsAddr = normalizeIp(prof?.['hotspot-address'])
    if (hsAddr) gwSet.add(hsAddr)
    primaryHotspotGwsByIface.set(hs.interface, gwSet)
  }

  // Protect secondary gateway IPs belonging to active Role Framed-Pools
  const protectedPoolStartIps = new Set<string>()
  for (const r of roles) {
    const pName = (r.mikrotik_ip_pool || '').trim()
    if (!pName) continue
    const firstIp = extractFirstIpFromPoolRange(ipPoolRangeMap.get(pName))
    if (firstIp) protectedPoolStartIps.add(firstIp)
  }
  // Active DHCP pool start IPs per interface (protected)
  const dhcpPoolStartIpsByIface = new Map<string, string[]>()
  for (const [iface, pools] of dhcpPoolsByIface.entries()) {
    const starts = pools
      .map((pn) => extractFirstIpFromPoolRange(ipPoolRangeMap.get(pn)))
      .filter((x): x is string => Boolean(x))
    dhcpPoolStartIpsByIface.set(iface, starts)
  }

  const enabledFilters = firewallFilterRaw.filter((f) => !isRouterOsTrue(f.disabled) && !isRouterOsTrue(f.invalid))
  const enabledInputFilters = enabledFilters.filter((f) => String(f.chain || '').toLowerCase() === 'input')
  const enabledForwardFilters = enabledFilters.filter((f) => String(f.chain || '').toLowerCase() === 'forward')
  const enabledNats = firewallNatRaw.filter((n) => !isRouterOsTrue(n.disabled) && !isRouterOsTrue(n.invalid))

  const hasMgmtInputAccept = enabledInputFilters.some((f) => {
    if (String(f.action || '').toLowerCase() !== 'accept') return false
    const inList = String(f['in-interface-list'] || '').trim().toUpperCase()
    const inIface = String(f['in-interface'] || '').trim()
    const narrow = Boolean(f.protocol || f['dst-port'] || f['src-address'])
    return !narrow && (inList === 'MGMT' || inIface === 'vlan10-mgmt')
  })

  const hotspotDropIdx = enabledForwardFilters.findIndex((f) => {
    const action = String(f.action || '').toLowerCase()
    const inIface = String(f['in-interface'] || '')
    const srcList = String(f['src-address-list'] || '').trim()
    const dstList = String(f['dst-address-list'] || '').trim()
    return action === 'drop' && hotspotIfaceSet.has(inIface) && !srcList && !dstList
  })

  const unifiedInternetAcceptIdx = enabledForwardFilters.findIndex((f) => {
    const action = String(f.action || '').toLowerCase()
    const inIface = String(f['in-interface'] || '')
    const hotspot = String(f.hotspot || '').toLowerCase()
    const outList = String(f['out-interface-list'] || '').trim().toUpperCase()
    const srcList = String(f['src-address-list'] || '').trim()
    return action === 'accept' && hotspotIfaceSet.has(inIface) && hotspot === 'auth' && outList === 'WAN' && !srcList
  })
  const hasValidUnifiedInternet =
    unifiedInternetAcceptIdx >= 0 && (hotspotDropIdx === -1 || unifiedInternetAcceptIdx < hotspotDropIdx)

  const hasPreHotspotDnsUdp = enabledNats.some((n) => {
    const chain = String(n.chain || '').toLowerCase()
    const proto = String(n.protocol || '').toLowerCase()
    const ports = parseCsvList(n['dst-port'])
    return chain === 'pre-hotspot' && (proto === '' || proto === 'udp') && ports.includes('53')
  })
  const hasPreHotspotDnsTcp = enabledNats.some((n) => {
    const chain = String(n.chain || '').toLowerCase()
    const proto = String(n.protocol || '').toLowerCase()
    const ports = parseCsvList(n['dst-port'])
    return chain === 'pre-hotspot' && (proto === '' || proto === 'tcp') && ports.includes('53')
  })
  const hasPreHotspotDns = hasPreHotspotDnsUdp && hasPreHotspotDnsTcp

  // --- COLLECT CLEANUP CANDIDATES (unused / redundant / legacy resources) ---
  const redundantFilterIds = new Set<string>()
  const redundantNatIds = new Set<string>()

  // 1. Any /interface/dot1x/server entries
  for (const s of dot1xServersRaw) {
    if (!s['.id']) continue
    const iface = String(s.interface || '-')
    const isEnabled = !isRouterOsTrue(s.disabled)
    cleanupCandidates.push({
      id: s['.id'],
      category: 'dot1x',
      path: '/rest/interface/dot1x/server',
      label: `802.1X Server (${iface})${isEnabled ? ' [AKTIF!]' : ' [nonaktif]'}`,
      reason: isEnabled
        ? 'Konflik dengan Hotspot Terpadu — harus dihapus agar klien LAN tidak pindah ke VLAN kosong.'
        : 'Konfigurasi 802.1X lama tidak lagi digunakan pada mode Hotspot Terpadu.',
      command: `/interface/dot1x/server remove [find interface="${iface}"]`,
    })
  }

  // 2. Unused / secondary / legacy IP addresses
  for (const addrRow of ipAddressesRaw) {
    if (!addrRow['.id'] || isRouterOsTrue(addrRow.dynamic)) continue
    const rawAddr = String(addrRow.address || '').trim()
    const ipOnly = normalizeIp(rawAddr)
    const iface = String(addrRow.interface || '').trim()
    const comment = String(addrRow.comment || '').trim()
    if (!rawAddr) continue

    if (isRouterOsTrue(addrRow.disabled) || isRouterOsTrue(addrRow.invalid)) {
      cleanupCandidates.push({
        id: addrRow['.id'],
        category: 'ip-address',
        path: '/rest/ip/address',
        label: `${rawAddr} (${iface || '?'})`,
        reason: isRouterOsTrue(addrRow.invalid) ? 'IP address berstatus invalid di RouterOS.' : 'IP address nonaktif (disabled) tidak digunakan.',
        command: `/ip/address remove [find address="${rawAddr}" interface="${iface}"]`,
      })
      continue
    }

    if (LEGACY_VLAN_NAMES.has(iface)) {
      cleanupCandidates.push({
        id: addrRow['.id'],
        category: 'ip-address',
        path: '/rest/ip/address',
        label: `${rawAddr} (${iface})`,
        reason: `Interface VLAN legacy 802.1X (${iface}) tidak lagi digunakan pada mode Hotspot Terpadu.`,
        command: `/ip/address remove [find address="${rawAddr}" interface="${iface}"]`,
      })
      continue
    }

    if (hotspotIfaceSet.has(iface) && ipOnly) {
      const primaryGws = primaryHotspotGwsByIface.get(iface)
      const isPrimaryGw = primaryGws ? primaryGws.has(ipOnly) : false
      const dhcpStarts = dhcpPoolStartIpsByIface.get(iface) || []
      const coversActiveDhcp = dhcpStarts.some((s) => ipInCidr(s, rawAddr))
      const coversLegacyRolePool = Array.from(protectedPoolStartIps).some((s) => ipInCidr(s, rawAddr))
      if (!isPrimaryGw && !coversActiveDhcp && !coversLegacyRolePool) {
        cleanupCandidates.push({
          id: addrRow['.id'],
          category: 'ip-address',
          path: '/rest/ip/address',
          label: `${rawAddr} (${iface})${comment ? ` — ${comment}` : ''}`,
          reason: `IP gateway sekunder pada ${iface} tidak mencakup DHCP aktif maupun Framed-Pool Role mana pun.`,
          command: `/ip/address remove [find address="${rawAddr}" interface="${iface}"]`,
        })
      }
    }
  }

  // 3. Unused IP pools
  for (const pool of ipPoolsRaw) {
    if (!pool['.id'] || !pool.name) continue
    if (usedPoolNames.has(pool.name)) continue
    cleanupCandidates.push({
      id: pool['.id'],
      category: 'ip-pool',
      path: '/rest/ip/pool',
      label: `${pool.name} (${pool.ranges || '-'})`,
      reason: 'Tidak dipakai oleh DHCP Server aktif, Hotspot server, maupun Role di Dashboard.',
      command: `/ip/pool remove [find name="${pool.name}"]`,
    })
  }

  // 4. Disabled / invalid / redundant firewall filter rules
  for (const f of firewallFilterRaw) {
    if (!f['.id'] || isRouterOsTrue(f.dynamic)) continue
    const id = f['.id']
    const chain = String(f.chain || '').toLowerCase()
    const action = String(f.action || '').toLowerCase()
    const comment = String(f.comment || '').trim()
    const inIface = String(f['in-interface'] || '').trim()
    const inList = String(f['in-interface-list'] || '').trim()
    const outList = String(f['out-interface-list'] || '').trim().toUpperCase()
    const srcList = String(f['src-address-list'] || '').trim()
    const dstList = String(f['dst-address-list'] || '').trim()
    const dstPort = String(f['dst-port'] || '').trim()
    const label = comment ? `[${chain}] ${comment}` : `[${chain}] ${action} ${inIface || inList || ''}`.trim()
    const cmd = comment
      ? `/ip/firewall/filter remove [find chain=${chain} comment="${comment}"]`
      : `/ip/firewall/filter remove [find .id="${id}"]`

    if (isRouterOsTrue(f.disabled) || isRouterOsTrue(f.invalid)) {
      redundantFilterIds.add(id)
      cleanupCandidates.push({
        id,
        category: 'firewall-filter',
        path: '/rest/ip/firewall/filter',
        label,
        reason: isRouterOsTrue(f.invalid)
          ? 'Rule firewall berstatus invalid (interface/list sudah tidak ada).'
          : action === 'fasttrack-connection'
            ? 'Rule FastTrack nonaktif bisa dihapus agar daftar firewall lebih bersih.'
            : 'Rule firewall nonaktif (disabled) tidak digunakan.',
        command: cmd,
      })
      continue
    }

    if (inList === 'LAN-CLIENTS' || LEGACY_VLAN_NAMES.has(inIface)) {
      redundantFilterIds.add(id)
      cleanupCandidates.push({
        id,
        category: 'firewall-filter',
        path: '/rest/ip/firewall/filter',
        label,
        reason: 'Rule firewall legacy 802.1X tidak lagi digunakan pada mode Hotspot Terpadu.',
        command: cmd,
      })
      continue
    }

    if (
      chain === 'input' &&
      action === 'accept' &&
      hasMgmtInputAccept &&
      dstPort === '3799' &&
      comment === 'RADIUS CoA from NetMonitor'
    ) {
      redundantFilterIds.add(id)
      cleanupCandidates.push({
        id,
        category: 'firewall-filter',
        path: '/rest/ip/firewall/filter',
        label,
        reason: 'Redundan — trafik RADIUS CoA dari VLAN 10 Infra sudah diizinkan oleh rule accept MGMT.',
        command: cmd,
      })
      continue
    }

    if (
      chain === 'forward' &&
      action === 'drop' &&
      hotspotDropIdx >= 0 &&
      LEGACY_INTERNAL_ADDR_LISTS.has(dstList) &&
      (comment.startsWith('Isolate Role ') || hotspotIfaceSet.has(inIface))
    ) {
      redundantFilterIds.add(id)
      cleanupCandidates.push({
        id,
        category: 'firewall-filter',
        path: '/rest/ip/firewall/filter',
        label,
        reason: `Redundan — sudah dicakup oleh rule default deny ("BLOCK All Other Hotspot Traffic") tanpa perlu ${dstList}.`,
        command: cmd,
      })
      continue
    }

    if (
      chain === 'forward' &&
      action === 'accept' &&
      hasValidUnifiedInternet &&
      outList === 'WAN' &&
      srcList.toLowerCase().startsWith('vlan-') &&
      hotspotIfaceSet.has(inIface)
    ) {
      redundantFilterIds.add(id)
      cleanupCandidates.push({
        id,
        category: 'firewall-filter',
        path: '/rest/ip/firewall/filter',
        label,
        reason: 'Redundan — sudah dicakup oleh 1 rule terpadu "Hotspot Auth -> Internet".',
        command: cmd,
      })
      continue
    }

    if (
      chain === 'forward' &&
      action === 'accept' &&
      comment === 'Infra VLAN 10 -> Internet' &&
      inIface === 'vlan10-mgmt' &&
      outList === 'WAN'
    ) {
      redundantFilterIds.add(id)
      cleanupCandidates.push({
        id,
        category: 'firewall-filter',
        path: '/rest/ip/firewall/filter',
        label,
        reason: 'Redundan — default policy forward chain sudah mengizinkan trafik keluar dari vlan10-mgmt.',
        command: cmd,
      })
    }
  }

  // 5. Disabled / invalid / legacy NAT rules
  for (const n of firewallNatRaw) {
    if (!n['.id'] || isRouterOsTrue(n.dynamic)) continue
    const id = n['.id']
    const chain = String(n.chain || '').toLowerCase()
    const inList = String(n['in-interface-list'] || '').trim()
    const dstPort = String(n['dst-port'] || '').trim()
    const comment = String(n.comment || '').trim()
    const label = comment ? `[nat/${chain}] ${comment}` : `[nat/${chain}] ${n.action || ''}`.trim()
    const cmd = comment
      ? `/ip/firewall/nat remove [find chain=${chain} comment="${comment}"]`
      : `/ip/firewall/nat remove [find .id="${id}"]`

    if (isRouterOsTrue(n.disabled) || isRouterOsTrue(n.invalid)) {
      redundantNatIds.add(id)
      cleanupCandidates.push({
        id,
        category: 'firewall-nat',
        path: '/rest/ip/firewall/nat',
        label,
        reason: isRouterOsTrue(n.invalid) ? 'Rule NAT berstatus invalid.' : 'Rule NAT nonaktif (disabled) tidak digunakan.',
        command: cmd,
      })
      continue
    }

    if (chain === 'dstnat' && inList === 'LAN-CLIENTS' && parseCsvList(dstPort).includes('53') && hasPreHotspotDns) {
      redundantNatIds.add(id)
      cleanupCandidates.push({
        id,
        category: 'firewall-nat',
        path: '/rest/ip/firewall/nat',
        label,
        reason: 'Rule NAT DNS dstnat legacy 802.1X — sudah digantikan rule pre-hotspot.',
        command: cmd,
      })
    }
  }

  // Remaining active rules (used to determine unused address-lists & interface-lists)
  const remainingFilters = enabledFilters.filter((f) => !f['.id'] || !redundantFilterIds.has(f['.id']))
  const remainingNats = enabledNats.filter((n) => !n['.id'] || !redundantNatIds.has(n['.id']))

  const referencedAddressLists = new Set<string>()
  const referencedInterfaceLists = new Set<string>()
  for (const r of [...remainingFilters, ...remainingNats]) {
    if (r['src-address-list']) referencedAddressLists.add(String(r['src-address-list']).trim())
    if (r['dst-address-list']) referencedAddressLists.add(String(r['dst-address-list']).trim())
    if (r['in-interface-list']) referencedInterfaceLists.add(String(r['in-interface-list']).trim().toLowerCase())
    if (r['out-interface-list']) referencedInterfaceLists.add(String(r['out-interface-list']).trim().toLowerCase())
  }

  // 6. Unused static address-list entries
  const staticAddressListEntries = addressListRaw.filter((a) => !isRouterOsTrue(a.dynamic))
  for (const entry of staticAddressListEntries) {
    if (!entry['.id'] || !entry.list) continue
    if (referencedAddressLists.has(entry.list.trim())) continue
    const addr = String(entry.address || '-').trim()
    cleanupCandidates.push({
      id: entry['.id'],
      category: 'firewall-address-list',
      path: '/rest/ip/firewall/address-list',
      label: `${entry.list}: ${addr}`,
      reason: `Address-list "${entry.list}" tidak direferensikan oleh rule firewall/NAT aktif mana pun.`,
      command: `/ip/firewall/address-list remove [find list="${entry.list}" address="${addr}"]`,
    })
  }

  // 7. Unused custom interface lists
  const customInterfaceLists = ifaceListRaw.filter(
    (l) => l.name && !isRouterOsTrue(l.builtin) && !isRouterOsTrue(l.dynamic),
  )
  for (const il of customInterfaceLists) {
    if (!il['.id'] || !il.name) continue
    const lower = il.name.trim().toLowerCase()
    if (BUILTIN_OR_PROTECTED_IFACE_LISTS.has(lower)) continue
    if (referencedInterfaceLists.has(lower)) continue
    cleanupCandidates.push({
      id: il['.id'],
      category: 'interface-list',
      path: '/rest/interface/list',
      label: `Interface List: ${il.name}`,
      reason: `Interface list "${il.name}" tidak dipakai oleh rule firewall/NAT aktif mana pun.`,
      command: `/interface/list/member remove [find list="${il.name}"]; /interface/list remove [find name="${il.name}"]`,
    })
  }

  // 8. Verbose debug logging entries (radius,debug / dot1x,debug)
  for (const logRow of loggingRaw) {
    if (!logRow['.id'] || isRouterOsTrue(logRow.disabled)) continue
    const topics = String(logRow.topics || '').toLowerCase()
    if ((topics.includes('radius') && topics.includes('debug')) || topics.includes('dot1x')) {
      cleanupCandidates.push({
        id: logRow['.id'],
        category: 'logging',
        path: '/rest/system/logging',
        label: `Logging: ${logRow.topics || '-'}`,
        reason: 'Debug logging RADIUS/dot1x membebani RAM & CPU saat produksi normal.',
        command: `/system/logging remove [find topics="${logRow.topics}"]`,
      })
    }
  }

  // --- DIAGNOSTIC CHECKS ---
  const rolesCheck: MikrotikDot1xDiagnosticResult['summary']['rolesCheck'] = []

  if (mode === 'mixed') {
    issues.push({
      severity: 'error',
      title: 'Hotspot dan 802.1X (dot1x) aktif bersamaan di RB3011',
      detail: `Terdeteksi ${enabledHotspots.length} Hotspot server (${hotspotServers.map((h) => h.interface).join(', ')}) sekaligus ${enabledDot1xServers.length} port dot1x aktif (${dot1xPorts.map((p) => p.interface).join(', ')}). Hapus dot1x agar klien LAN tidak pindah ke VLAN kosong (IP 169.254.x.x).`,
      fix: '/interface/dot1x/server remove [find]',
    })
  }

  if (mode === 'hotspot' || mode === 'mixed') {
    // Bridge vlan-filtering
    const hotspotBridgeNames = new Set<string>()
    for (const hs of hotspotServers) {
      if (bridgeMap.has(hs.interface)) hotspotBridgeNames.add(hs.interface)
      else if (vlanParentBridgeMap.has(hs.interface)) hotspotBridgeNames.add(vlanParentBridgeMap.get(hs.interface)!)
    }
    const bridgesToCheck = hotspotBridgeNames.size > 0
      ? bridges.filter((b) => hotspotBridgeNames.has(b.name))
      : bridges

    let allBridgesFiltered = true
    for (const b of bridgesToCheck) {
      if (!b.vlanFiltering) {
        allBridgesFiltered = false
        issues.push({
          severity: 'error',
          title: `Bridge "${b.name}" belum mengaktifkan vlan-filtering`,
          detail: 'Bridge VLAN Filtering diperlukan agar isolasi port LAN (vlan50-access) dan manajemen (vlan10-mgmt) berjalan sesuai skrip RB3011.',
          fix: `/interface/bridge set [find name="${b.name}"] vlan-filtering=yes`,
        })
      }
    }
    if (bridgesToCheck.length > 0 && allBridgesFiltered) {
      issues.push({
        severity: 'ok',
        title: 'Bridge VLAN Filtering aktif',
        detail: `Bridge ${bridgesToCheck.map((b) => b.name).join(', ')} sudah mengaktifkan vlan-filtering=yes.`,
      })
    }

    // Hotspot server & profile
    for (const hs of hotspotServers) {
      if (!isNonePool(hs.addressPool)) {
        issues.push({
          severity: 'error',
          title: `Hotspot "${hs.name}" masih memakai address-pool="${hs.addressPool}"`,
          detail: 'address-pool wajib disetel ke none agar RouterOS mengikuti atribut Framed-Pool dari FreeRADIUS (pool-vlan10 / pool-vlan20 / pool-vlan99) untuk 1:1 NAT to-address.',
          fix: `/ip/hotspot set [find name="${hs.name}"] address-pool=none`,
        })
      }
      const prof = hsProfileMap.get(hs.profile)
      if (!prof || !isRouterOsTrue(prof['use-radius']) || !isRouterOsTrue(prof['radius-accounting'])) {
        issues.push({
          severity: 'error',
          title: `Profil Hotspot "${hs.profile}" belum mengaktifkan RADIUS / Accounting`,
          detail: 'use-radius=yes dan radius-accounting=yes wajib aktif agar login dashboard dan trafik radacct berjalan.',
          fix: `/ip/hotspot/profile set [find name="${hs.profile}"] use-radius=yes radius-accounting=yes radius-interim-update=received login-by=http-pap,http-chap`,
        })
      }

      const expectedGw = normalizeIp(prof?.['hotspot-address'])
      const activeIfAddrs = ipAddressesRaw.filter(
        (a) =>
          String(a.interface || '').trim() === hs.interface &&
          !isRouterOsTrue(a.disabled) &&
          !isRouterOsTrue(a.invalid) &&
          Boolean(normalizeIp(a.address)),
      )
      const hasExpectedGw = expectedGw
        ? activeIfAddrs.some((a) => normalizeIp(a.address) === expectedGw)
        : activeIfAddrs.length > 0
      if (!hasExpectedGw) {
        const gwFallback = expectedGw || '172.16.50.1'
        issues.push({
          severity: 'error',
          title: `Interface Hotspot "${hs.interface}" tidak memiliki IP Gateway (${expectedGw || 'kosong'})`,
          detail: 'Tanpa IP gateway aktif pada interface Hotspot, DHCP client dan halaman login captive portal tidak bisa terhubung.',
          fix: `/ip/address add address=${gwFallback}/24 interface=${hs.interface} comment="GW VLAN 50 Gerbang Hotspot"`,
        })
      }
    }

    const defaultUserProf = hotspotUserProfilesRaw.find((u) => String(u.name || '') === 'default')
    if (defaultUserProf && !isNonePool(defaultUserProf['address-pool'])) {
      issues.push({
        severity: 'error',
        title: `Hotspot user profile "default" masih memakai address-pool="${defaultUserProf['address-pool']}"`,
        detail: 'address-pool pada user profile default wajib none agar atribut Framed-Pool dari FreeRADIUS tidak tertimpa.',
        fix: '/ip/hotspot/user/profile set default address-pool=none',
      })
    }

    // FastTrack active
    const hasFastTrack = enabledFilters.some((f) => String(f.action || '').toLowerCase() === 'fasttrack-connection')
    if (hasFastTrack) {
      issues.push({
        severity: 'warning',
        title: 'Rule firewall FastTrack masih aktif',
        detail: 'FastTrack mengganggu Simple Queue (Mikrotik-Rate-Limit), Hotspot accounting, dan akurasi firewall per Role di RB3011.',
        fix: '/ip/firewall/filter remove [find action=fasttrack-connection]',
      })
    }

    // NAT pre-hotspot DNS
    if (!hasPreHotspotDns) {
      issues.push({
        severity: 'warning',
        title: 'Rule NAT redirect DNS chain=pre-hotspot (UDP/TCP 53) belum lengkap',
        detail: 'Tanpa redirect DNS di chain=pre-hotspot untuk user Hotspot yang sudah login, DNS proxy dinamis Hotspot (port 64872) dapat menyamarkan IP asli client di log AdGuard Home.',
        fix: '/ip/firewall/nat add chain=pre-hotspot in-interface=vlan50-access hotspot=auth protocol=udp dst-port=53 action=dst-nat to-addresses=10.71.32.10 to-ports=53 comment="Force DNS UDP Auth -> AdGuard"',
      })
    }

    // RADIUS incoming CoA
    if (radiusIncomingRaw && !isRouterOsTrue(radiusIncomingRaw.accept)) {
      issues.push({
        severity: 'warning',
        title: 'RADIUS Incoming (CoA UDP 3799) belum aktif di RB3011',
        detail: 'Tanpa /radius/incoming accept=yes, tombol Putus tidak bisa memutus sesi Hotspot melalui CoA.',
        fix: '/radius/incoming set accept=yes port=3799',
      })
    }

    // RADIUS unnecessary services
    for (const rad of radiusRaw) {
      if (isRouterOsTrue(rad.disabled)) continue
      const svcs = parseCsvList(rad.service).map((s) => s.toLowerCase())
      const extras = svcs.filter((s) => s !== 'hotspot')
      if (extras.length > 0) {
        issues.push({
          severity: 'warning',
          title: `Client RADIUS ${rad.address || ''} masih mengaktifkan layanan tak terpakai (${extras.join(', ')})`,
          detail: 'Untuk mode Hotspot Terpadu, cukup aktifkan service=hotspot agar lebih bersih dan aman.',
          fix: `/radius set [find address="${rad.address || '10.71.32.10'}"] service=hotspot`,
        })
      }
    }

    // Unified internet rule recommendation
    if (!hasValidUnifiedInternet) {
      const hasAnyRoleInternet = enabledForwardFilters.some((f) => {
        const action = String(f.action || '').toLowerCase()
        const outList = String(f['out-interface-list'] || '').trim().toUpperCase()
        const srcList = String(f['src-address-list'] || '').trim()
        return action === 'accept' && outList === 'WAN' && Boolean(srcList)
      })
      if (hasAnyRoleInternet) {
        issues.push({
          severity: 'warning',
          title: 'Firewall masih memakai rule Internet terpisah per Role',
          detail: 'Ganti dengan 1 rule terpadu "Hotspot Auth -> Internet" di atas "BLOCK All Other Hotspot Traffic" agar lebih efisien dan Role baru tidak perlu mengubah firewall RB3011.',
          fix: '/ip/firewall/filter add chain=forward in-interface=vlan50-access hotspot=auth out-interface-list=WAN action=accept place-before=[find comment="BLOCK All Other Hotspot Traffic"]',
        })
      }
    }

    // Role checks
    const primaryHsIface = hotspotServers[0]?.interface || 'vlan50-access'
    const enabledHotspotCidrs = ipAddressesRaw
      .filter(
        (a) =>
          hotspotIfaceSet.has(String(a.interface || '').trim()) &&
          !isRouterOsTrue(a.disabled) &&
          !isRouterOsTrue(a.invalid) &&
          Boolean(a.address),
      )
      .map((a) => String(a.address))
    const hasActiveIpAddrs = ipAddressesRaw.some(
      (a) => !isRouterOsTrue(a.disabled) && !isRouterOsTrue(a.invalid) && Boolean(a.address),
    )

    for (const role of roles) {
      const attrMap = groupAttrMap.get(role.slug)
      const tType = attrMap?.get('Tunnel-Type') || []
      const tMed = attrMap?.get('Tunnel-Medium-Type') || []
      const tVlan = attrMap?.get('Tunnel-Private-Group-Id') || []
      const fPool = attrMap?.get('Framed-Pool') || []
      const mAddr = attrMap?.get('Mikrotik-Address-List') || []
      const mRate = attrMap?.get('Mikrotik-Rate-Limit') || []
      const aInterim = attrMap?.get('Acct-Interim-Interval') || []
      const sTimeout = attrMap?.get('Session-Timeout') || []

      const ipPool = (role.mikrotik_ip_pool || '').trim()
      const addrList = (role.mikrotik_address_list || '').trim()
      const hasPoolOnRouter = ipPool ? ipPoolSet.has(ipPool) : true

      const roleAcceptIdx = addrList
        ? enabledForwardFilters.findIndex((f) => {
            const action = String(f.action || '').toLowerCase()
            const srcList = String(f['src-address-list'] || '').trim()
            return action === 'accept' && srcList === addrList
          })
        : -1
      const hasFirewallAccept =
        hasValidUnifiedInternet || (roleAcceptIdx >= 0 && (hotspotDropIdx === -1 || roleAcceptIdx < hotspotDropIdx))

      rolesCheck.push({
        id: role.id,
        name: role.name,
        slug: role.slug,
        vlanId: role.vlan_id,
        radiusVlanId: tVlan.length > 0 ? tVlan.join(', ') : null,
        hasDhcpOnRouter: dhcpVlanSet.has(role.vlan_id),
        inBridgeVlan: role.vlan_id === 1 ? true : bridgeTaggedVlans.has(role.vlan_id),
        ipPool,
        addressList: addrList,
        radiusIpPool: fPool.length > 0 ? fPool.join(', ') : null,
        radiusAddressList: mAddr.length > 0 ? mAddr.join(', ') : null,
        hasPoolOnRouter,
        hasFirewallAccept,
      })

      if (!ipPool) {
        issues.push({
          severity: 'warning',
          title: `Role "${role.name}" (${role.slug}) belum mengisi MikroTik IP Pool (Framed-Pool)`,
          detail: 'Tanpa Framed-Pool, user dengan Role ini akan memakai segmen IP bersama Hotspot (172.16.50.x). Isi nama IP Pool (mis. pool-vlan10 / pool-vlan20 / pool-vlan99) jika ingin segmen IP terpisah.',
          fix: `Edit Role "${role.name}" di menu Role & VLAN lalu isi MikroTik IP Pool.`,
        })
      } else if (!ipPoolSet.has(ipPool)) {
        issues.push({
          severity: 'error',
          title: `IP Pool "${ipPool}" untuk Role "${role.name}" tidak ditemukan di RB3011`,
          detail: 'Role mengirim Framed-Pool ke RB3011 tetapi pool tersebut belum ada sehingga login user gagal ("address pool not found").',
          fix: `/ip/pool add name=${ipPool} ranges=<ISI_RANGE_SUBNET>`,
        })
      } else if (hasActiveIpAddrs) {
        const firstPoolIp = extractFirstIpFromPoolRange(ipPoolRangeMap.get(ipPool))
        if (firstPoolIp && !enabledHotspotCidrs.some((cidr) => ipInCidr(firstPoolIp, cidr))) {
          const octets = firstPoolIp.split('.')
          const gwCandidate = `${octets[0]}.${octets[1]}.${octets[2]}.1/24`
          issues.push({
            severity: 'error',
            title: `Subnet IP Pool "${ipPool}" belum memiliki IP Gateway pada interface Hotspot (${primaryHsIface})`,
            detail: `Tanpa IP gateway sekunder pada ${primaryHsIface} yang mencakup subnet pool ${ipPool} (${firstPoolIp}), paket balasan internet & AdGuard ke to-address akan looping keluar WAN (Tx = 0 bps / tidak ada internet).`,
            fix: `/ip/address add address=${gwCandidate} interface=${primaryHsIface} comment="GW Pool ${ipPool}"`,
          })
        }
      }

      if (!addrList) {
        issues.push({
          severity: 'warning',
          title: `Role "${role.name}" (${role.slug}) belum mengisi MikroTik Address-List`,
          detail: 'Direkomendasikan mengisi Mikrotik-Address-List (mis. vlan-mgmt, vlan-bod, vlan-guest) untuk identifikasi & akses VLAN 10 Infra.',
        })
      }

      if (!hasFirewallAccept) {
        issues.push({
          severity: 'error',
          title: `Akses Internet firewall untuk Role "${role.name}" (${addrList || role.slug}) belum tersedia`,
          detail: 'Belum ada rule unified "Hotspot Auth -> Internet" maupun rule per-role di atas "BLOCK All Other Hotspot Traffic".',
          fix: '/ip/firewall/filter add chain=forward in-interface=vlan50-access hotspot=auth out-interface-list=WAN action=accept place-before=[find comment="BLOCK All Other Hotspot Traffic"]',
        })
      }

      // Check radgroupreply sync (detect stale Tunnel-* attrs or mismatched attrs)
      const expectedInterim = String(Math.max(30, role.interim_interval || 60))
      const expectedRate = role.rate_limit_up.trim() && role.rate_limit_down.trim()
        ? `${role.rate_limit_up.trim()}/${role.rate_limit_down.trim()}`
        : ''
      const expectedTimeout = role.session_timeout > 0 ? String(role.session_timeout) : ''

      const hasStaleTunnel = tType.length > 0 || tMed.length > 0 || tVlan.length > 0
      const poolSynced = ipPool ? (fPool.length === 1 && fPool[0] === ipPool) : fPool.length === 0
      const addrSynced = addrList ? (mAddr.length === 1 && mAddr[0] === addrList) : mAddr.length === 0
      const rateSynced = expectedRate ? (mRate.length === 1 && mRate[0] === expectedRate) : mRate.length === 0
      const interimSynced = aInterim.length === 1 && aInterim[0] === expectedInterim
      const timeoutSynced = expectedTimeout ? (sTimeout.length === 1 && sTimeout[0] === expectedTimeout) : sTimeout.length === 0

      if (hasStaleTunnel || !poolSynced || !addrSynced || !rateSynced || !interimSynced || !timeoutSynced) {
        issues.push({
          severity: hasStaleTunnel && poolSynced && addrSynced && rateSynced && interimSynced && timeoutSynced ? 'warning' : 'error',
          title: `Atribut FreeRADIUS untuk Role "${role.name}" (${role.slug}) belum sinkron`,
          detail: [
            hasStaleTunnel ? `Atribut legacy Tunnel-* masih ada (hapus via Resync).` : null,
            !poolSynced ? `Framed-Pool=[${fPool.join(',') || '-'}] (seharusnya "${ipPool || 'kosong'}").` : null,
            !addrSynced ? `Mikrotik-Address-List=[${mAddr.join(',') || '-'}] (seharusnya "${addrList || 'kosong'}").` : null,
            !rateSynced ? `Mikrotik-Rate-Limit=[${mRate.join(',') || '-'}] (seharusnya "${expectedRate || 'kosong'}").` : null,
            !interimSynced ? `Acct-Interim-Interval=[${aInterim.join(',') || '-'}] (seharusnya "${expectedInterim}").` : null,
            !timeoutSynced ? `Session-Timeout=[${sTimeout.join(',') || '-'}] (seharusnya "${expectedTimeout || 'kosong'}").` : null,
          ].filter(Boolean).join(' '),
          fix: 'Klik tombol "Resync Role → RADIUS" di halaman Pengaturan.',
        })
      }
    }

    if (cleanupCandidates.length > 0) {
      issues.push({
        severity: 'warning',
        title: `Ditemukan ${cleanupCandidates.length} item IP/Pool/Firewall/Config tidak terpakai di RB3011`,
        detail: 'Tinjau daftar "Item Tidak Terpakai / Redundan di RB3011" di bawah lalu bersihkan untuk mengoptimalkan router.',
      })
    }

    if (hotspotActive.length > 0) {
      issues.push({
        severity: 'ok',
        title: `${hotspotActive.length} sesi Hotspot aktif di RB3011`,
        detail: hotspotActive
          .map((a) => `${a.user} → ${a.address} (${a.server}, uptime ${a.uptime})`)
          .join('; '),
      })
    }

    if (issues.filter((i) => i.severity === 'error' || i.severity === 'warning').length === 0) {
      issues.push({
        severity: 'ok',
        title: 'Konfigurasi Hotspot Terpadu single-subnet, Firewall & Role sudah optimal',
        detail: `Tidak ditemukan masalah maupun item tak terpakai pada ${hotspotServers.length} server Hotspot dan ${roles.length} Role.`,
      })
    }
  } else if (mode === 'dot1x') {
    issues.push({
      severity: 'error',
      title: 'RB3011 masih berjalan pada mode legacy 802.1X (dot1x)',
      detail: 'NetMonitor kini berfokus pada Hotspot Terpadu single-subnet (vlan50-access, 172.16.50.0/24). Terapkan skrip mikrotik/rb3011-opsi3-hotspot-patch.rsc atau mikrotik/rb3011-ros7-setup.rsc.',
      fix: '/interface/dot1x/server remove [find]',
    })
  } else {
    issues.push({
      severity: 'warning',
      title: 'Belum ada server Hotspot aktif di RB3011',
      detail: 'Aktifkan Hotspot Terpadu di vlan50-access dengan skrip mikrotik/rb3011-ros7-setup.rsc.',
      fix: '/ip/hotspot enable [find name="hs-access"]',
    })
  }

  return {
    connected: true,
    mode,
    issues,
    cleanupCandidates,
    summary: {
      bridges,
      dot1xPorts,
      dot1xActive: [],
      hotspotServers,
      hotspotActive,
      ipPools,
      dhcpVlans,
      legacyRolePools,
      stats: {
        ipAddresses: ipAddressesRaw.filter((a) => !isRouterOsTrue(a.dynamic)).length,
        ipPools: ipPoolsRaw.length,
        firewallFilters: firewallFilterRaw.filter((f) => !isRouterOsTrue(f.dynamic)).length,
        firewallNats: firewallNatRaw.filter((n) => !isRouterOsTrue(n.dynamic)).length,
        staticAddressLists: staticAddressListEntries.length,
        customInterfaceLists: customInterfaceLists.length,
        unusedCount: cleanupCandidates.length,
      },
      rolesCheck,
    },
  }
}

export const diagnoseMikrotikSetup = diagnoseMikrotikDot1x

const CLEANUP_PATH_ALLOWLIST = new Set([
  '/rest/interface/dot1x/server',
  '/rest/ip/firewall/filter',
  '/rest/ip/firewall/nat',
  '/rest/ip/firewall/address-list',
  '/rest/interface/list',
  '/rest/interface/list/member',
  '/rest/ip/address',
  '/rest/ip/pool',
  '/rest/system/logging',
])

const CLEANUP_ORDER: Record<MikrotikCleanupCategory, number> = {
  dot1x: 1,
  'firewall-filter': 2,
  'firewall-nat': 3,
  'firewall-address-list': 4,
  'interface-list': 5,
  'ip-address': 6,
  'ip-pool': 7,
  logging: 8,
}

export interface MikrotikCleanupResult {
  removedCount: number
  removed: Array<{ category: string; path: string; label: string }>
  errors: string[]
  clearedLegacyPools: number
  diagnosis: MikrotikDot1xDiagnosticResult
}

export async function cleanupMikrotikUnused(
  db: DbClient,
  options?: {
    items?: Array<{ path: string; id: string }>
    clearLegacyRolePools?: boolean
  },
): Promise<MikrotikCleanupResult> {
  const settings = await getRuntimeSettings(db)
  const reqOpts = {
    url: settings.mikrotikApiUrl,
    username: settings.mikrotikApiUsername,
    password: settings.mikrotikApiPassword,
    insecureTls: settings.mikrotikApiInsecureTls,
  }

  let clearedLegacyPools = 0
  if (options?.clearLegacyRolePools) {
    const rolesWithPools = await db.query<RoleRow>(
      `SELECT * FROM nm_roles WHERE mikrotik_ip_pool IS NOT NULL AND mikrotik_ip_pool <> ''`,
    )
    if (rolesWithPools.length > 0) {
      await db.transaction(async (tx) => {
        for (const r of rolesWithPools) {
          await tx.execute(`UPDATE nm_roles SET mikrotik_ip_pool = '', updated_at = $1 WHERE id = $2`, [
            new Date().toISOString(),
            r.id,
          ])
          await tx.execute(
            `DELETE FROM radgroupreply WHERE groupname = $1 AND (attribute = 'Framed-Pool' OR attribute LIKE 'Tunnel-%')`,
            [r.slug],
          )
        }
      })
      clearedLegacyPools = rolesWithPools.length
    }
  }

  // Always re-run live diagnosis so deletions are strictly validated against current router state
  const freshDiag = await diagnoseMikrotikSetup(db)
  if (!freshDiag.connected) {
    return {
      removedCount: 0,
      removed: [],
      errors: [freshDiag.error || 'Tidak dapat menghubungi MikroTik REST API'],
      clearedLegacyPools,
      diagnosis: freshDiag,
    }
  }

  const candidateMap = new Map<string, MikrotikCleanupItem>()
  for (const c of freshDiag.cleanupCandidates) {
    if (!CLEANUP_PATH_ALLOWLIST.has(c.path)) continue
    candidateMap.set(`${c.path}|${c.id}`, c)
  }

  let selected: MikrotikCleanupItem[]
  if (options?.items && options.items.length > 0) {
    selected = []
    for (const item of options.items) {
      const match = candidateMap.get(`${item.path}|${item.id}`)
      if (match) selected.push(match)
    }
  } else {
    selected = Array.from(candidateMap.values())
  }

  // Dependency-safe deletion order
  selected.sort((a, b) => CLEANUP_ORDER[a.category] - CLEANUP_ORDER[b.category])

  const removed: Array<{ category: string; path: string; label: string }> = []
  const errors: string[] = []

  // Fetch interface list members once if deleting any custom interface list
  let ifaceMembers: MikrotikInterfaceListMemberRow[] = []
  const listsToRemove = selected.filter((s) => s.category === 'interface-list')
  if (listsToRemove.length > 0) {
    try {
      const res = await mikrotikRequest<MikrotikInterfaceListMemberRow[]>({
        ...reqOpts,
        method: 'GET',
        path: '/rest/interface/list/member?.proplist=.id,list,interface,dynamic',
      })
      if (Array.isArray(res)) ifaceMembers = res
    } catch (err) {
      errors.push(`Gagal membaca anggota interface-list: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  for (const item of selected) {
    if (!CLEANUP_PATH_ALLOWLIST.has(item.path)) continue
    try {
      if (item.category === 'interface-list') {
        const listName = item.label.replace(/^Interface List:\s*/i, '').trim()
        const memberIds = ifaceMembers
          .filter((m) => m['.id'] && !isRouterOsTrue(m.dynamic) && String(m.list || '').trim() === listName)
          .map((m) => m['.id']!)
        if (memberIds.length > 0) {
          await removeMikrotikIds(reqOpts, '/rest/interface/list/member', memberIds)
        }
      }
      const count = await removeMikrotikIds(reqOpts, item.path, [item.id])
      if (count > 0) {
        removed.push({ category: item.category, path: item.path, label: item.label })
      } else {
        errors.push(`Gagal menghapus ${item.label}`)
      }
    } catch (err) {
      errors.push(`${item.label}: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  const afterDiag = await diagnoseMikrotikSetup(db)
  return {
    removedCount: removed.length,
    removed,
    errors,
    clearedLegacyPools,
    diagnosis: afterDiag,
  }
}
