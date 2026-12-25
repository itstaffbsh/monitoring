import http from 'node:http'
import https from 'node:https'
import type { DbClient } from '../db/index.js'
import { getRuntimeSettings } from './settings.js'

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

  // Sinkronkan last_ip di nm_users berdasarkan sesi aktif radacct yang cocok MAC-nya
  // (tanpa mengubah radacct.framedipaddress agar CoA tetap memakai atribut asli dari NAS)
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

function normalizeBaseUrl(url: string): string {
  return url.trim().replace(/\/+$/, '')
}

async function mikrotikRequest<T>(opts: {
  url: string
  username: string
  password: string
  insecureTls: boolean
  method: 'GET' | 'POST'
  path: string
  body?: unknown
  timeoutMs?: number
}): Promise<T> {
  const baseUrl = normalizeBaseUrl(opts.url)
  const targetUrl = new URL(`${baseUrl}${opts.path.startsWith('/') ? opts.path : `/${opts.path}`}`)
  const isHttps = targetUrl.protocol === 'https:'
  const client = isHttps ? https : http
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
        timeout: opts.timeoutMs ?? 5000,
        ...(isHttps ? { rejectUnauthorized: !opts.insecureTls } : {}),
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
        path: '/rest/system/resource',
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

  try {
    const res = await mikrotikRequest<MikrotikArpEntry[]>({ ...reqBase, path: '/rest/ip/arp' })
    if (Array.isArray(res)) {
      arpEntries = res
      anySuccess = true
    }
  } catch (err) {
    errors.push(`ARP: ${err instanceof Error ? err.message : String(err)}`)
  }

  try {
    const res = await mikrotikRequest<MikrotikDhcpLease[]>({ ...reqBase, path: '/rest/ip/dhcp-server/lease' })
    if (Array.isArray(res)) {
      dhcpLeases = res
      anySuccess = true
    }
  } catch (err) {
    errors.push(`DHCP: ${err instanceof Error ? err.message : String(err)}`)
  }

  if (!anySuccess) {
    return {
      synced: 0,
      dhcpCount: 0,
      arpCount: 0,
      error: errors.join('; ') || 'Gagal membaca ARP/DHCP dari MikroTik REST API',
    }
  }

  let arpCount = 0
  for (const a of arpEntries) {
    if (a.disabled === 'true' || a.invalid === 'true' || a.complete === 'false') continue
    const ip = normalizeIp(a.address)
    const mac = normalizeMac(a['mac-address'])
    if (!ip || !mac) continue
    const res = await upsertDhcpLease(db, {
      mac,
      ip,
      serverName: a.interface || '',
      source: 'mikrotik-arp',
    })
    if (res.ok) arpCount++
  }

  // Upsert lease non-bound lebih dulu, lalu bound terakhir agar lease aktif menjadi prioritas
  const enabledLeases = dhcpLeases.filter((l) => l.disabled !== 'true')
  const nonBound = enabledLeases.filter((l) => l.status !== 'bound')
  const bound = enabledLeases.filter((l) => l.status === 'bound')

  let dhcpCount = 0
  for (const l of [...nonBound, ...bound]) {
    const ip = normalizeIp(l['active-address'] || l.address)
    const mac = normalizeMac(l['active-mac-address'] || l['mac-address'])
    if (!ip || !mac) continue
    const res = await upsertDhcpLease(db, {
      mac,
      ip,
      hostname: l['host-name'] || '',
      serverName: l.server || '',
      source: l.status === 'bound' ? 'mikrotik-dhcp' : 'mikrotik-dhcp-static',
    })
    if (res.ok) dhcpCount++
  }

  return {
    synced: arpCount + dhcpCount,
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

export async function forceDisconnectOnMikrotikApi(
  db: DbClient,
  target: {
    username: string
    macAddresses: string[]
    ipAddresses: string[]
    nasPorts: string[]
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

  const targetUser = target.username.trim().toLowerCase()
  const targetMacs = new Set(target.macAddresses.map((m) => normalizeMac(m)).filter((m): m is string => Boolean(m)))
  const targetIps = new Set(target.ipAddresses.map((ip) => normalizeIp(ip)).filter((ip): ip is string => Boolean(ip)))

  const reqOpts = {
    url: settings.mikrotikApiUrl,
    username: settings.mikrotikApiUsername,
    password: settings.mikrotikApiPassword,
    insecureTls: settings.mikrotikApiInsecureTls,
  }

  let disconnectedDot1x = 0
  let disconnectedHotspot = 0
  let removedHotspotHosts = 0
  let flushedConnections = 0
  const messages: string[] = []
  const errors: string[] = []

  // 1. Putus sesi aktif IEEE 802.1X (Dot1X)
  try {
    const dot1xActive = await mikrotikRequest<Array<{ '.id'?: string; username?: string; 'mac-address'?: string; interface?: string }>>({
      ...reqOpts,
      method: 'GET',
      path: '/rest/interface/dot1x/server/active',
    })
    if (Array.isArray(dot1xActive)) {
      for (const entry of dot1xActive) {
        const entryId = entry['.id']
        if (!entryId) continue
        const entryUser = (entry.username || '').trim().toLowerCase()
        const entryMac = normalizeMac(entry['mac-address'])
        const matched =
          (targetUser && entryUser === targetUser) ||
          (entryMac !== null && targetMacs.has(entryMac))
        if (!matched) continue

        await mikrotikRequest({
          ...reqOpts,
          method: 'POST',
          path: '/rest/interface/dot1x/server/active/remove',
          body: { '.id': entryId },
        })
        disconnectedDot1x++
        if (entryMac) targetMacs.add(entryMac)
      }
      if (disconnectedDot1x > 0) {
        messages.push(`REST API: ${disconnectedDot1x} sesi 802.1X (Dot1X) dihapus dari RB3011.`)
      }
    }
  } catch (err) {
    errors.push(`dot1x: ${err instanceof Error ? err.message : String(err)}`)
  }

  // 2. Putus sesi aktif Hotspot
  try {
    const hsActive = await mikrotikRequest<Array<{ '.id'?: string; user?: string; 'mac-address'?: string; address?: string }>>({
      ...reqOpts,
      method: 'GET',
      path: '/rest/ip/hotspot/active',
    })
    if (Array.isArray(hsActive)) {
      for (const entry of hsActive) {
        const entryId = entry['.id']
        if (!entryId) continue
        const entryUser = (entry.user || '').trim().toLowerCase()
        const entryMac = normalizeMac(entry['mac-address'])
        const entryIp = normalizeIp(entry.address)
        const matched =
          (targetUser && entryUser === targetUser) ||
          (entryMac !== null && targetMacs.has(entryMac)) ||
          (entryIp !== null && targetIps.has(entryIp))
        if (!matched) continue

        await mikrotikRequest({
          ...reqOpts,
          method: 'POST',
          path: '/rest/ip/hotspot/active/remove',
          body: { '.id': entryId },
        })
        disconnectedHotspot++
        if (entryMac) targetMacs.add(entryMac)
        if (entryIp) targetIps.add(entryIp)
      }
      if (disconnectedHotspot > 0) {
        messages.push(`REST API: ${disconnectedHotspot} sesi Hotspot aktif dihapus dari RB3011.`)
      }
    }
  } catch (err) {
    errors.push(`hotspot-active: ${err instanceof Error ? err.message : String(err)}`)
  }

  // 3. Hapus entri Hotspot host (agar IP 1:1 / cache bypass ikut terbersihkan)
  try {
    const hsHosts = await mikrotikRequest<Array<{ '.id'?: string; 'mac-address'?: string; address?: string; 'to-address'?: string }>>({
      ...reqOpts,
      method: 'GET',
      path: '/rest/ip/hotspot/host',
    })
    if (Array.isArray(hsHosts)) {
      for (const entry of hsHosts) {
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

        await mikrotikRequest({
          ...reqOpts,
          method: 'POST',
          path: '/rest/ip/hotspot/host/remove',
          body: { '.id': entryId },
        })
        removedHotspotHosts++
      }
      if (removedHotspotHosts > 0) {
        messages.push(`REST API: ${removedHotspotHosts} entri Hotspot host dibersihkan.`)
      }
    }
  } catch (err) {
    errors.push(`hotspot-host: ${err instanceof Error ? err.message : String(err)}`)
  }

  // 4. Flush koneksi firewall aktif (memutus koneksi TCP/UDP/QUIC existing seketika)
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
        const batchSize = 50
        for (let i = 0; i < idsToRemove.length; i += batchSize) {
          const batch = idsToRemove.slice(i, i + batchSize)
          await mikrotikRequest({
            ...reqOpts,
            method: 'POST',
            path: '/rest/ip/firewall/connection/remove',
            body: { '.id': batch.join(',') },
          })
          flushedConnections += batch.length
        }
        if (flushedConnections > 0) {
          messages.push(`REST API: ${flushedConnections} koneksi aktif di connection tracking diputus.`)
        }
      }
    } catch (err) {
      errors.push(`connections: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  return {
    attempted: true,
    disconnectedDot1x,
    disconnectedHotspot,
    removedHotspotHosts,
    flushedConnections,
    messages,
    ...(errors.length > 0 ? { error: errors.join('; ') } : {}),
  }
}
