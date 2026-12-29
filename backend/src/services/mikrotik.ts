import http from 'node:http'
import https from 'node:https'
import type { DbClient } from '../db/index.js'
import type { RoleRow } from '../types.js'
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
  method: 'GET' | 'POST' | 'DELETE'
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

async function removeMikrotikResource(
  reqOpts: {
    url: string
    username: string
    password: string
    insecureTls: boolean
  },
  basePath: string,
  id: string,
): Promise<void> {
  try {
    await mikrotikRequest({
      ...reqOpts,
      method: 'POST',
      path: `${basePath}/remove`,
      body: { '.id': id },
    })
  } catch {
    await mikrotikRequest({
      ...reqOpts,
      method: 'DELETE',
      path: `${basePath}/${encodeURIComponent(id)}`,
    })
  }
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

        await removeMikrotikResource(reqOpts, '/rest/interface/dot1x/server/active', entryId)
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

        await removeMikrotikResource(reqOpts, '/rest/ip/hotspot/active', entryId)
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

        await removeMikrotikResource(reqOpts, '/rest/ip/hotspot/host', entryId)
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

export interface Dot1xDiagnosticItem {
  severity: 'ok' | 'warning' | 'error'
  title: string
  detail: string
  fix?: string
}

export interface MikrotikDot1xDiagnosticResult {
  connected: boolean
  mode: 'hotspot' | 'dot1x' | 'mixed' | 'none'
  issues: Dot1xDiagnosticItem[]
  summary: {
    bridges: Array<{ name: string; vlanFiltering: boolean; pvid: number }>
    dot1xPorts: Array<{ interface: string; authTypes: string; rejectVlanId?: string; edge?: string; pvid?: string; hw?: string }>
    dot1xActive: Array<{ interface: string; username: string; macAddress: string; vlanId: string; status: string }>
    hotspotServers: Array<{ name: string; interface: string; addressPool: string; profile: string }>
    hotspotActive: Array<{ user: string; address: string; macAddress: string; server: string; uptime: string }>
    ipPools: Array<{ name: string; ranges: string }>
    dhcpVlans: Array<{ vlanId: number; interface: string; dhcpServer: string; pool: string }>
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
  interface?: string
  'auth-types'?: string
  'reject-vlan-id'?: string | number
  disabled?: string | boolean
}

interface MikrotikDot1xActiveRow {
  interface?: string
  username?: string
  'mac-address'?: string
  'vlan-id'?: string | number
  status?: string
}

interface MikrotikIpPoolRow {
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
  'use-radius'?: string | boolean
  'radius-accounting'?: string | boolean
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
  chain?: string
  action?: string
  'in-interface'?: string
  'src-address-list'?: string
  'dst-address-list'?: string
  'out-interface-list'?: string
  comment?: string
  disabled?: string | boolean
}

interface MikrotikFirewallNatRow {
  chain?: string
  action?: string
  'dst-port'?: string
  'to-addresses'?: string
  disabled?: string | boolean
}

interface MikrotikIpAddressRow {
  address?: string
  network?: string
  interface?: string
  disabled?: string | boolean
}

interface MikrotikRadiusIncomingRow {
  accept?: string | boolean
  port?: string | number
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
         'Mikrotik-Rate-Limit'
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

  const emptySummary: MikrotikDot1xDiagnosticResult['summary'] = {
    bridges: [],
    dot1xPorts: [],
    dot1xActive: [],
    hotspotServers: [],
    hotspotActive: [],
    ipPools: [],
    dhcpVlans: [],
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

  const [
    bridgesRaw,
    bridgePortsRaw,
    bridgeVlansRaw,
    vlanIfacesRaw,
    dhcpServersRaw,
    dot1xServersRaw,
    dot1xActiveRaw,
    ipPoolsRaw,
    ipAddressesRaw,
    radiusIncomingRaw,
    hotspotServersRaw,
    hotspotProfilesRaw,
    hotspotUserProfilesRaw,
    hotspotActiveRaw,
    firewallFilterRaw,
    firewallNatRaw,
  ] = await Promise.all([
    safeGet<MikrotikBridgeRow>('bridge', '/rest/interface/bridge'),
    safeGet<MikrotikBridgePortRow>('bridge-port', '/rest/interface/bridge/port'),
    safeGet<MikrotikBridgeVlanRow>('bridge-vlan', '/rest/interface/bridge/vlan'),
    safeGet<MikrotikVlanInterfaceRow>('vlan', '/rest/interface/vlan'),
    safeGet<MikrotikDhcpServerRow>('dhcp-server', '/rest/ip/dhcp-server'),
    safeGet<MikrotikDot1xServerRow>('dot1x-server', '/rest/interface/dot1x/server'),
    safeGet<MikrotikDot1xActiveRow>('dot1x-active', '/rest/interface/dot1x/server/active'),
    safeGet<MikrotikIpPoolRow>('ip-pool', '/rest/ip/pool'),
    safeGet<MikrotikIpAddressRow>('ip-address', '/rest/ip/address'),
    safeGetObject<MikrotikRadiusIncomingRow>('radius-incoming', '/rest/radius/incoming'),
    safeGet<MikrotikHotspotServerRow>('hotspot', '/rest/ip/hotspot'),
    safeGet<MikrotikHotspotProfileRow>('hotspot-profile', '/rest/ip/hotspot/profile'),
    safeGet<MikrotikHotspotUserProfileRow>('hotspot-user-profile', '/rest/ip/hotspot/user/profile'),
    safeGet<MikrotikHotspotActiveRow>('hotspot-active', '/rest/ip/hotspot/active'),
    safeGet<MikrotikFirewallFilterRow>('firewall-filter', '/rest/ip/firewall/filter'),
    safeGet<MikrotikFirewallNatRow>('firewall-nat', '/rest/ip/firewall/nat'),
  ])

  const connected =
    bridgesRaw.length > 0 ||
    bridgePortsRaw.length > 0 ||
    bridgeVlansRaw.length > 0 ||
    vlanIfacesRaw.length > 0 ||
    dhcpServersRaw.length > 0 ||
    dot1xServersRaw.length > 0 ||
    ipPoolsRaw.length > 0 ||
    ipAddressesRaw.length > 0 ||
    radiusIncomingRaw !== null ||
    hotspotServersRaw.length > 0 ||
    errors.length < 16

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
      summary: emptySummary,
      error: errors.join('; '),
    }
  }

  const issues: Dot1xDiagnosticItem[] = []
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

  const dot1xActive = dot1xActiveRaw.map((a) => ({
    interface: String(a.interface || '-'),
    username: String(a.username || '-'),
    macAddress: String(a['mac-address'] || '-'),
    vlanId: a['vlan-id'] !== undefined && String(a['vlan-id']).trim() !== '' ? String(a['vlan-id']).trim() : '',
    status: String(a.status || '-'),
  }))

  const enabledHotspots = hotspotServersRaw.filter((h) => !isRouterOsTrue(h.disabled))
  const hotspotServers = enabledHotspots.map((h) => ({
    name: String(h.name || '-'),
    interface: String(h.interface || '-'),
    addressPool: String(h['address-pool'] || 'none').trim() || 'none',
    profile: String(h.profile || 'default'),
  }))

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

  const mode: MikrotikDot1xDiagnosticResult['mode'] =
    enabledHotspots.length > 0 && enabledDot1xServers.length > 0
      ? 'mixed'
      : enabledHotspots.length > 0
        ? 'hotspot'
        : enabledDot1xServers.length > 0
          ? 'dot1x'
          : 'none'

  // Petakan interface VLAN ke parent bridge & VLAN ID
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

  // Petakan DHCP server aktif ke VLAN ID
  const dhcpVlans: MikrotikDot1xDiagnosticResult['summary']['dhcpVlans'] = []
  const dhcpVlanSet = new Set<number>()
  for (const d of dhcpServersRaw) {
    if (isRouterOsTrue(d.disabled) || isRouterOsTrue(d.invalid) || !d.interface) continue
    const ifaceName = String(d.interface)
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
        pool: String(d['address-pool'] || ''),
      })
    }
  }

  // Kumpulan VLAN ID yang ter-tag ke bridge interface di /interface/bridge/vlan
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

  const isNonePool = (val?: string | null) => {
    const cleaned = String(val ?? '').trim().toLowerCase()
    return cleaned === '' || cleaned === 'none'
  }

  const rolesCheck: MikrotikDot1xDiagnosticResult['summary']['rolesCheck'] = []

  if (mode === 'mixed') {
    issues.push({
      severity: 'error',
      title: 'Hotspot dan 802.1X (dot1x) aktif bersamaan di RB3011',
      detail: `Terdeteksi ${enabledHotspots.length} Hotspot server (${hotspotServers.map((h) => h.interface).join(', ')}) sekaligus ${enabledDot1xServers.length} port dot1x aktif (${dot1xPorts.map((p) => p.interface).join(', ')}). Pada topologi 2 VLAN Hotspot (vlan10-mgmt & vlan50-access), dot1x yang aktif akan memindahkan port klien ke VLAN 20/99 yang tidak ada sehingga klien mendapat IP 169.254.x.x.`,
      fix: '/interface/dot1x/server disable [find]',
    })
  }

  if (mode === 'hotspot' || mode === 'mixed') {
    // 1. Cek vlan-filtering pada bridge yang menaungi interface Hotspot
    const hotspotBridgeNames = new Set<string>()
    for (const hs of hotspotServers) {
      if (bridgeMap.has(hs.interface)) {
        hotspotBridgeNames.add(hs.interface)
      } else if (vlanParentBridgeMap.has(hs.interface)) {
        hotspotBridgeNames.add(vlanParentBridgeMap.get(hs.interface)!)
      }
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

    // 2. Cek Hotspot server address-pool=none & profile use-radius / radius-accounting
    const hsProfileMap = new Map(
      hotspotProfilesRaw.filter((p) => p.name).map((p) => [String(p.name), p]),
    )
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
          detail: 'use-radius=yes dan radius-accounting=yes wajib aktif agar login dashboard, Framed-Pool, dan trafik radacct berjalan.',
          fix: `/ip/hotspot/profile set [find name="${hs.profile}"] use-radius=yes radius-accounting=yes radius-interim-update=1m login-by=http-pap,http-chap`,
        })
      }
    }

    // 3. Cek Hotspot user profile default address-pool=none
    const defaultUserProf = hotspotUserProfilesRaw.find((u) => String(u.name || '') === 'default')
    if (defaultUserProf && !isNonePool(defaultUserProf['address-pool'])) {
      issues.push({
        severity: 'error',
        title: `Hotspot user profile "default" masih memakai address-pool="${defaultUserProf['address-pool']}"`,
        detail: 'address-pool pada user profile default wajib none agar atribut Framed-Pool dari FreeRADIUS tidak tertimpa.',
        fix: '/ip/hotspot/user/profile set default address-pool=none',
      })
    }

    // 4. Cek FastTrack aktif di firewall filter
    const enabledFilters = firewallFilterRaw.filter((f) => !isRouterOsTrue(f.disabled))
    const hasFastTrack = enabledFilters.some((f) => String(f.action || '').toLowerCase() === 'fasttrack-connection')
    if (hasFastTrack) {
      issues.push({
        severity: 'warning',
        title: 'Rule firewall FastTrack masih aktif',
        detail: 'FastTrack mengganggu Simple Queue (Mikrotik-Rate-Limit), Hotspot accounting, dan akurasi firewall per Role di RB3011.',
        fix: '/ip/firewall/filter disable [find action=fasttrack-connection]',
      })
    }

    // 5. Cek NAT redirect DNS chain=pre-hotspot port 53
    const enabledNats = firewallNatRaw.filter((n) => !isRouterOsTrue(n.disabled))
    const hasPreHotspotDns = enabledNats.some((n) => {
      const chain = String(n.chain || '').toLowerCase()
      const dstPort = String(n['dst-port'] || '')
      return chain === 'pre-hotspot' && dstPort.split(',').map((p) => p.trim()).includes('53')
    })
    if (!hasPreHotspotDns) {
      issues.push({
        severity: 'warning',
        title: 'Rule NAT redirect DNS chain=pre-hotspot (port 53) belum ditemukan',
        detail: 'Tanpa redirect DNS di chain=pre-hotspot untuk user Hotspot yang sudah login, DNS proxy dinamis Hotspot (port 64872) dapat menyamarkan IP asli client di log AdGuard Home.',
        fix: '/ip/firewall/nat add chain=pre-hotspot in-interface=vlan50-access hotspot=auth protocol=udp dst-port=53 src-address=!10.71.32.10 action=dst-nat to-addresses=10.71.32.10 to-ports=53 comment="Force DNS UDP Auth -> AdGuard"',
      })
    }

    // 5B. Cek /radius/incoming untuk CoA Disconnect
    if (radiusIncomingRaw && !isRouterOsTrue(radiusIncomingRaw.accept)) {
      issues.push({
        severity: 'warning',
        title: 'RADIUS Incoming (CoA UDP 3799) belum aktif di RB3011',
        detail: 'Tanpa /radius/incoming accept=yes, tombol Putus dari dashboard tidak bisa memutus sesi Hotspot melalui CoA.',
        fix: '/radius/incoming set accept=yes port=3799',
      })
    }

    // 6. Cek konsistensi setiap Role (DB vs radgroupreply vs /ip/pool, gateway IP sekunder & firewall forward RB3011)
    const hotspotIfaceSet = new Set(hotspotServers.map((h) => h.interface))
    const primaryHsIface = hotspotServers[0]?.interface || 'vlan50-access'
    const enabledIpAddresses = ipAddressesRaw.filter(
      (a) => !isRouterOsTrue(a.disabled) && a.address && a.interface,
    )
    const hotspotInterfaceCidrs = enabledIpAddresses
      .filter((a) => hotspotIfaceSet.has(String(a.interface)))
      .map((a) => String(a.address))
    const ipPoolRangeMap = new Map(ipPools.map((p) => [p.name, p.ranges]))
    const forwardRules = enabledFilters.filter((f) => String(f.chain || '').toLowerCase() === 'forward')
    const hotspotDropIdx = forwardRules.findIndex((f) => {
      const action = String(f.action || '').toLowerCase()
      const inIface = String(f['in-interface'] || '')
      const srcList = String(f['src-address-list'] || '').trim()
      const dstList = String(f['dst-address-list'] || '').trim()
      return action === 'drop' && hotspotIfaceSet.has(inIface) && !srcList && !dstList
    })
    const activePoolsLabel = ipPools.length > 0
      ? ipPools.map((p) => p.name).join(', ')
      : 'tidak ada IP Pool terdeteksi'

    for (const role of roles) {
      const attrMap = groupAttrMap.get(role.slug)
      const tVlan = attrMap?.get('Tunnel-Private-Group-Id') || []
      const fPool = attrMap?.get('Framed-Pool') || []
      const mAddr = attrMap?.get('Mikrotik-Address-List') || []
      const ipPool = (role.mikrotik_ip_pool || '').trim()
      const addrList = (role.mikrotik_address_list || '').trim()

      const radiusVlanId = tVlan.length > 0 ? tVlan.join(', ') : null
      const radiusIpPool = fPool.length > 0 ? fPool.join(', ') : null
      const radiusAddressList = mAddr.length > 0 ? mAddr.join(', ') : null

      const hasPoolOnRouter = Boolean(ipPool) && ipPoolSet.has(ipPool)
      const acceptIdx = addrList
        ? forwardRules.findIndex((f) => {
            const action = String(f.action || '').toLowerCase()
            const srcList = String(f['src-address-list'] || '').trim()
            return action === 'accept' && srcList === addrList
          })
        : -1
      const hasFirewallAccept = acceptIdx >= 0 && (hotspotDropIdx === -1 || acceptIdx < hotspotDropIdx)

      rolesCheck.push({
        id: role.id,
        name: role.name,
        slug: role.slug,
        vlanId: role.vlan_id,
        radiusVlanId,
        hasDhcpOnRouter: dhcpVlanSet.has(role.vlan_id),
        inBridgeVlan: role.vlan_id === 1 ? true : bridgeTaggedVlans.has(role.vlan_id),
        ipPool,
        addressList: addrList,
        radiusIpPool,
        radiusAddressList,
        hasPoolOnRouter,
        hasFirewallAccept,
      })

      if (!ipPool) {
        issues.push({
          severity: 'error',
          title: `Role "${role.name}" (${role.slug}) belum mengisi MikroTik IP Pool (Framed-Pool)`,
          detail: 'Pada mode Hotspot Terpadu, setiap Role wajib memiliki nama IP Pool (mis. pool-vlan10 / pool-vlan20 / pool-vlan99) agar mendapat IP to-address sesuai Role.',
          fix: `Edit Role "${role.name}" di menu Role & VLAN lalu isi MikroTik IP Pool.`,
        })
      } else if (!hasPoolOnRouter) {
        issues.push({
          severity: 'error',
          title: `IP Pool "${ipPool}" untuk Role "${role.name}" tidak ditemukan di RB3011`,
          detail: `Pool yang saat ini tersedia di RB3011: ${activePoolsLabel}. Jika pool tidak ada, MikroTik gagal memberi IP to-address yang sesuai Role.`,
          fix: `/ip/pool add name=${ipPool} ranges=<ISI_RANGE_SUBNET>`,
        })
      } else if (enabledIpAddresses.length > 0) {
        const firstPoolIp = extractFirstIpFromPoolRange(ipPoolRangeMap.get(ipPool))
        if (firstPoolIp && !hotspotInterfaceCidrs.some((cidr) => ipInCidr(firstPoolIp, cidr))) {
          const octets = firstPoolIp.split('.')
          const gwCandidate = `${octets[0]}.${octets[1]}.${octets[2]}.1/24`
          issues.push({
            severity: 'error',
            title: `Subnet IP Pool "${ipPool}" belum memiliki IP Gateway pada interface Hotspot (${primaryHsIface})`,
            detail: `Tanpa IP gateway sekunder pada ${primaryHsIface} yang mencakup subnet pool ${ipPool} (${firstPoolIp}), paket balasan internet & AdGuard ke to-address akan kembali keluar WAN (0.0.0.0/0), menyebabkan Tx = 0 bps (↓ 0 B), loading login terus menerus, dan tidak ada internet.`,
            fix: `/ip/address add address=${gwCandidate} interface=${primaryHsIface} comment="GW Pool ${ipPool}"`,
          })
        }
      }

      if (!addrList) {
        issues.push({
          severity: 'error',
          title: `Role "${role.name}" (${role.slug}) belum mengisi MikroTik Address-List`,
          detail: 'Mikrotik-Address-List dibutuhkan oleh rule firewall forward untuk memberi akses internet & isolasi sesuai Role.',
          fix: `Edit Role "${role.name}" di menu Role & VLAN lalu isi MikroTik Address-List.`,
        })
      } else if (!hasFirewallAccept) {
        const reason = acceptIdx >= 0 && hotspotDropIdx >= 0 && acceptIdx > hotspotDropIdx
          ? `rule accept untuk src-address-list="${addrList}" berada DI BAWAH rule drop default Hotspot`
          : `belum ada rule forward accept untuk src-address-list="${addrList}"`
        issues.push({
          severity: 'error',
          title: `Rule firewall forward untuk Role "${role.name}" (${addrList}) belum valid`,
          detail: `Masalah: ${reason}. User akan sukses login Hotspot (Access-Accept) tetapi tidak mendapat akses internet!`,
          fix: `/ip/firewall/filter add chain=forward in-interface=vlan50-access hotspot=auth src-address-list=${addrList} out-interface-list=WAN action=accept place-before=[find comment="BLOCK All Other Hotspot Traffic"]`,
        })
      }

      const poolSynced = !ipPool || (fPool.length === 1 && fPool[0] === ipPool)
      const addrSynced = !addrList || (mAddr.length === 1 && mAddr[0] === addrList)
      if (!poolSynced || !addrSynced) {
        issues.push({
          severity: 'error',
          title: `Atribut Hotspot FreeRADIUS untuk Role "${role.name}" (${role.slug}) tidak sinkron`,
          detail: `Di radgroupreply: Framed-Pool=[${fPool.join(', ') || '-'}] (seharusnya "${ipPool || '-'}"), Mikrotik-Address-List=[${mAddr.join(', ') || '-'}] (seharusnya "${addrList || '-'}").`,
          fix: 'Klik tombol "Resync Role → RADIUS" di halaman Pengaturan.',
        })
      }
    }

    // 7. Ringkasan sesi aktif Hotspot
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
        title: 'Konfigurasi Hotspot Terpadu (Opsi 3), IP Pool, Firewall & Role selaras',
        detail: `Tidak ditemukan masalah pada ${hotspotServers.length} server Hotspot dan ${roles.length} Role.`,
      })
    }
  } else if (mode === 'dot1x') {
    // 1. Cek vlan-filtering pada bridge yang menaungi port dot1x
    const dot1xBridgeNames = new Set<string>()
    for (const dp of dot1xPorts) {
      const bp = bridgePortByIface.get(dp.interface)
      if (bp?.bridge) dot1xBridgeNames.add(String(bp.bridge))
    }
    const bridgesToCheck = dot1xBridgeNames.size > 0
      ? bridges.filter((b) => dot1xBridgeNames.has(b.name))
      : bridges

    let allBridgesFiltered = true
    for (const b of bridgesToCheck) {
      if (!b.vlanFiltering) {
        allBridgesFiltered = false
        issues.push({
          severity: 'error',
          title: `Bridge "${b.name}" belum mengaktifkan vlan-filtering`,
          detail: 'Dynamic VLAN 802.1X (Tunnel-Private-Group-Id) tidak akan memindahkan port ke VLAN Role tanpa vlan-filtering=yes.',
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

    // 2. Cek konflik static untagged di /interface/bridge/vlan untuk port dot1x
    const staticBridgeVlans = bridgeVlansRaw.filter(
      (bv) => !isRouterOsTrue(bv.dynamic) && !isRouterOsTrue(bv.disabled),
    )
    for (const dp of dot1xPorts) {
      for (const bv of staticBridgeVlans) {
        const untaggedList = parseCsvList(bv.untagged)
        if (!untaggedList.includes(dp.interface)) continue
        const remaining = untaggedList.filter((u) => u !== dp.interface)
        const vlanIdsStr = String(bv['vlan-ids'] || '')
        const bridgeName = String(bv.bridge || '')
        issues.push({
          severity: 'error',
          title: `Port 802.1X "${dp.interface}" ada di untagged statis VLAN ${vlanIdsStr}`,
          detail: 'RouterOS dot1x harus memasukkan port secara dinamis ke VLAN dari FreeRADIUS. Entri untagged statis memicu konflik switching VLAN sehingga DHCP client gagal (169.254.x.x).',
          fix: `/interface/bridge/vlan set [find bridge="${bridgeName}" vlan-ids=${vlanIdsStr}] untagged=${remaining.join(',') || '""'}`,
        })
      }
    }

    // 3. Cek edge=yes pada port bridge dot1x
    for (const dp of dot1xPorts) {
      const bp = bridgePortByIface.get(dp.interface)
      if (!bp) continue
      const edgeVal = String(bp.edge || '').trim().toLowerCase()
      if (edgeVal !== 'yes' && edgeVal !== 'yes-discover') {
        issues.push({
          severity: 'warning',
          title: `Port 802.1X "${dp.interface}" belum memakai edge=yes (saat ini: ${edgeVal || 'auto'})`,
          detail: 'Delay RSTP pada port client dapat membuat request DHCP Discover Windows timeout (169.254.x.x) tepat setelah autentikasi 802.1X berhasil.',
          fix: `/interface/bridge/port set [find interface="${dp.interface}"] pvid=1 edge=yes hw=no frame-types=admit-all`,
        })
      }
    }

    // 4. Cek reject-vlan-id pada server dot1x
    for (const dp of dot1xPorts) {
      if (dp.rejectVlanId) {
        issues.push({
          severity: 'warning',
          title: `reject-vlan-id=${dp.rejectVlanId} aktif pada port 802.1X "${dp.interface}"`,
          detail: 'Jika VLAN reject tersebut memiliki akses internet (mis. Guest VLAN), user yang ditolak/di-suspend tetap bisa mendapat internet.',
          fix: `/interface/dot1x/server set [find interface="${dp.interface}"] !reject-vlan-id`,
        })
      }
    }

    // 5. Cek konsistensi setiap Role (DB vs radgroupreply vs DHCP/Bridge VLAN RB3011)
    const activeVlanListLabel = dhcpVlans.length > 0
      ? dhcpVlans.map((d) => `VLAN ${d.vlanId} (${d.interface})`).join(', ')
      : 'tidak ada DHCP Server aktif terdeteksi'

    for (const role of roles) {
      const attrMap = groupAttrMap.get(role.slug)
      const tType = attrMap?.get('Tunnel-Type') || []
      const tMed = attrMap?.get('Tunnel-Medium-Type') || []
      const tVlan = attrMap?.get('Tunnel-Private-Group-Id') || []
      const fPool = attrMap?.get('Framed-Pool') || []
      const mAddr = attrMap?.get('Mikrotik-Address-List') || []
      const radiusVlanId = tVlan.length > 0 ? tVlan.join(', ') : null
      const attrsValid =
        tType.length === 1 &&
        tMed.length === 1 &&
        tVlan.length === 1 &&
        tVlan[0] === String(role.vlan_id)

      if (!attrsValid) {
        issues.push({
          severity: 'error',
          title: `Atribut FreeRADIUS untuk Role "${role.name}" (${role.slug}) tidak lengkap / tidak sinkron`,
          detail: `Saat ini di radgroupreply: Tunnel-Type=[${tType.join(', ') || '-'}], Tunnel-Medium-Type=[${tMed.join(', ') || '-'}], Tunnel-Private-Group-Id=[${tVlan.join(', ') || '-'}], seharusnya VLAN ${role.vlan_id}.`,
          fix: 'Klik tombol "Resync Role → RADIUS" di halaman Pengaturan.',
        })
      }

      const hasDhcpOnRouter = dhcpVlanSet.has(role.vlan_id)
      const inBridgeVlan = role.vlan_id === 1 ? true : bridgeTaggedVlans.has(role.vlan_id)
      rolesCheck.push({
        id: role.id,
        name: role.name,
        slug: role.slug,
        vlanId: role.vlan_id,
        radiusVlanId,
        hasDhcpOnRouter,
        inBridgeVlan,
        ipPool: (role.mikrotik_ip_pool || '').trim(),
        addressList: (role.mikrotik_address_list || '').trim(),
        radiusIpPool: fPool.length > 0 ? fPool.join(', ') : null,
        radiusAddressList: mAddr.length > 0 ? mAddr.join(', ') : null,
        hasPoolOnRouter: Boolean(role.mikrotik_ip_pool && ipPoolSet.has(role.mikrotik_ip_pool.trim())),
        hasFirewallAccept: false,
      })

      if (!hasDhcpOnRouter || !inBridgeVlan) {
        const reasons: string[] = []
        if (!hasDhcpOnRouter) reasons.push(`tidak ada DHCP Server aktif untuk VLAN ${role.vlan_id}`)
        if (!inBridgeVlan) reasons.push(`VLAN ${role.vlan_id} belum memiliki bridge interface di kolom tagged /interface/bridge/vlan`)
        issues.push({
          severity: 'error',
          title: `Role "${role.name}" (VLAN ${role.vlan_id}) tidak cocok dengan VLAN/DHCP RB3011`,
          detail: `${reasons.join(' dan ')}. User dengan Role ini akan sukses Access-Accept di log dashboard tetapi mendapat IP 169.254.x.x. DHCP VLAN aktif di RB3011: ${activeVlanListLabel}.`,
          fix: `Ubah VLAN ID Role "${role.name}" di menu Role & VLAN agar cocok dengan RB3011 (${dhcpVlans.map((d) => d.vlanId).join('/') || 'buat VLAN + DHCP baru di RB3011'}), lalu Resync Role → RADIUS.`,
        })
      }
    }

    // 6. Cek sesi aktif 802.1X saat ini
    if (dot1xActive.length > 0) {
      const brokenActive = dot1xActive.filter((a) => {
        if (!a.vlanId) return true
        const vid = Number(a.vlanId)
        return !Number.isInteger(vid) || !dhcpVlanSet.has(vid)
      })
      if (brokenActive.length > 0) {
        issues.push({
          severity: 'error',
          title: `${brokenActive.length} sesi 802.1X aktif tidak mendapat VLAN DHCP yang valid`,
          detail: brokenActive
            .map((a) => `${a.interface} (${a.username || a.macAddress}): vlan-id=${a.vlanId || 'kosong'}, status=${a.status}`)
            .join('; '),
        })
      } else {
        issues.push({
          severity: 'ok',
          title: `${dot1xActive.length} sesi 802.1X aktif berada pada VLAN DHCP valid`,
          detail: dot1xActive
            .map((a) => `${a.interface} (${a.username}): VLAN ${a.vlanId} [${a.status}]`)
            .join('; '),
        })
      }
    }

    if (issues.filter((i) => i.severity === 'error' || i.severity === 'warning').length === 0) {
      issues.push({
        severity: 'ok',
        title: 'Konfigurasi 802.1X, Bridge VLAN, DHCP & Role selaras',
        detail: `Tidak ditemukan masalah pada ${dot1xPorts.length} port dot1x dan ${roles.length} Role.`,
      })
    }
  } else {
    issues.push({
      severity: 'warning',
      title: 'Belum ada server Hotspot maupun 802.1X (dot1x) yang aktif di RB3011',
      detail: 'Aktifkan Hotspot Terpadu di vlan50-access (Opsi 3) dengan skrip mikrotik/rb3011-ros7-setup.rsc atau mikrotik/rb3011-opsi3-hotspot-patch.rsc.',
      fix: '/ip/hotspot enable [find name="hs-access"]',
    })
  }

  return {
    connected: true,
    mode,
    issues,
    summary: {
      bridges,
      dot1xPorts,
      dot1xActive,
      hotspotServers,
      hotspotActive,
      ipPools,
      dhcpVlans,
      rolesCheck,
    },
  }
}

export const diagnoseMikrotikSetup = diagnoseMikrotikDot1x
