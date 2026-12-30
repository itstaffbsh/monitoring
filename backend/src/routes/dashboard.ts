import { Hono } from 'hono'
import { env } from '../config.js'
import { getDb } from '../db/index.js'
import { getAdGuardStatus, getAdGuardSyncState } from '../services/adguard.js'
import { lookupIpsByMacs, normalizeIp, normalizeMac } from '../services/mikrotik.js'
import { getRuntimeSettings } from '../services/settings.js'
import { rangeToCutoffIso, toNumber, type AppVariables } from '../types.js'

export const dashboardRoutes = new Hono<{ Variables: AppVariables }>()

dashboardRoutes.get('/overview', async (c) => {
  const db = getDb()
  const range = c.req.query('range') || '24h'
  const cutoff = rangeToCutoffIso(range)

  const [
    userStats,
    roleStats,
    onlineStats,
    trafficStats,
    dnsStats,
    latestBw,
    adguardStatus,
    settings,
  ] = await Promise.all([
    db.queryOne<{ total: number; active: number }>(
      `SELECT COUNT(*) AS total,
              SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END) AS active
       FROM nm_users`,
    ),
    db.queryOne<{ total: number }>('SELECT COUNT(*) AS total FROM nm_roles'),
    db.queryOne<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM radacct WHERE acctstoptime IS NULL'),
    db.queryOne<{ up_bytes: number; down_bytes: number }>(
      `SELECT COALESCE(SUM(acctinputoctets), 0) AS up_bytes,
              COALESCE(SUM(acctoutputoctets), 0) AS down_bytes
       FROM radacct
       WHERE acctstarttime >= $1 OR acctstoptime IS NULL`,
      [cutoff],
    ),
    db.queryOne<{ total: number; blocked: number; unmapped: number }>(
      `SELECT COUNT(*) AS total,
              SUM(CASE WHEN status = 'blocked' THEN 1 ELSE 0 END) AS blocked,
              SUM(CASE WHEN user_id IS NULL THEN 1 ELSE 0 END) AS unmapped
       FROM nm_dns_logs
       WHERE queried_at >= $1`,
      [cutoff],
    ),
    db.query<{ username: string; rx_bps: number; tx_bps: number; sampled_at: string }>(
      `SELECT s.username, s.rx_bps, s.tx_bps, s.sampled_at
       FROM nm_bandwidth_samples s
       INNER JOIN radacct a ON a.acctuniqueid = s.acctuniqueid AND a.acctstoptime IS NULL
       INNER JOIN (
         SELECT acctuniqueid, MAX(sampled_at) AS max_ts
         FROM nm_bandwidth_samples
         WHERE acctuniqueid IN (SELECT acctuniqueid FROM radacct WHERE acctstoptime IS NULL)
         GROUP BY acctuniqueid
       ) latest ON latest.acctuniqueid = s.acctuniqueid AND latest.max_ts = s.sampled_at`,
    ),
    env.demoMode
      ? Promise.resolve({ connected: true, url: 'demo://adguard', version: 'v0.107 (Demo)', protectionEnabled: true, running: true, error: undefined })
      : getAdGuardStatus(db),
    getRuntimeSettings(db),
  ])

  const syncState = getAdGuardSyncState()
  const currentUploadBps = latestBw.reduce((sum, r) => sum + toNumber(r.rx_bps, 0), 0)
  const currentDownloadBps = latestBw.reduce((sum, r) => sum + toNumber(r.tx_bps, 0), 0)

  return c.json({
    range,
    totalUsers: toNumber(userStats?.total, 0),
    activeUsers: toNumber(userStats?.active, 0),
    onlineSessions: toNumber(onlineStats?.cnt, 0),
    totalRoles: toNumber(roleStats?.total, 0),
    totalUploadBytes: toNumber(trafficStats?.up_bytes, 0),
    totalDownloadBytes: toNumber(trafficStats?.down_bytes, 0),
    currentUploadBps,
    currentDownloadBps,
    totalDnsQueries: toNumber(dnsStats?.total, 0),
    blockedDnsQueries: toNumber(dnsStats?.blocked, 0),
    unmappedDnsQueries: toNumber(dnsStats?.unmapped, 0),
    adguardConnected: adguardStatus.connected,
    adguardVersion: adguardStatus.version || null,
    adguardError: adguardStatus.error || syncState.lastError || null,
    lastDnsSyncAt: syncState.lastSyncAt,
    mikrotikCoaEnabled: settings.mikrotikCoaEnabled,
    mikrotikApiEnabled: settings.mikrotikApiEnabled,
    demoMode: env.demoMode,
  })
})

dashboardRoutes.get('/bandwidth-series', async (c) => {
  const db = getDb()
  const range = c.req.query('range') || '24h'
  const username = c.req.query('username')?.trim().toLowerCase()
  const cutoff = rangeToCutoffIso(range)

  const rows = username
    ? await db.query<{
        sampled_at: string
        rx_bps: number
        tx_bps: number
        total_upload_bytes: number
        total_download_bytes: number
      }>(
        `SELECT sampled_at, rx_bps, tx_bps, total_upload_bytes, total_download_bytes
         FROM nm_bandwidth_samples
         WHERE sampled_at >= $1 AND LOWER(username) = $2
         ORDER BY sampled_at ASC`,
        [cutoff, username],
      )
    : await db.query<{
        sampled_at: string
        rx_bps: number
        tx_bps: number
        total_upload_bytes: number
        total_download_bytes: number
      }>(
        `SELECT sampled_at, rx_bps, tx_bps, total_upload_bytes, total_download_bytes
         FROM nm_bandwidth_samples
         WHERE sampled_at >= $1
         ORDER BY sampled_at ASC`,
        [cutoff],
      )

  // Bucket per 5 menit (1h), 30 menit (24h), atau 2 jam (7d/30d) di JS agar kompatibel Postgres & SQLite
  const bucketMs = range === '1h' ? 5 * 60_000 : range === '7d' || range === '30d' ? 2 * 3600_000 : 30 * 60_000
  const buckets = new Map<number, { upBpsSum: number; downBpsSum: number; count: number; upBytes: number; downBytes: number }>()

  for (const r of rows) {
    const ts = new Date(r.sampled_at).getTime()
    if (!Number.isFinite(ts)) continue
    const key = Math.floor(ts / bucketMs) * bucketMs
    const cur = buckets.get(key) || { upBpsSum: 0, downBpsSum: 0, count: 0, upBytes: 0, downBytes: 0 }
    cur.upBpsSum += toNumber(r.rx_bps, 0)
    cur.downBpsSum += toNumber(r.tx_bps, 0)
    cur.upBytes = Math.max(cur.upBytes, toNumber(r.total_upload_bytes, 0))
    cur.downBytes = Math.max(cur.downBytes, toNumber(r.total_download_bytes, 0))
    cur.count++
    buckets.set(key, cur)
  }

  const series = Array.from(buckets.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([key, b]) => ({
      timestamp: new Date(key).toISOString(),
      // Jika agregasi seluruh jaringan, rx/tx merupakan total dari beberapa user pada slot waktu tsb
      uploadBps: Math.round(b.upBpsSum / Math.max(1, username ? b.count : 1)),
      downloadBps: Math.round(b.downBpsSum / Math.max(1, username ? b.count : 1)),
      uploadBytes: b.upBytes,
      downloadBytes: b.downBytes,
    }))

  return c.json({ range, username: username || null, series })
})

dashboardRoutes.get('/vlan-traffic', async (c) => {
  const db = getDb()
  const range = c.req.query('range') || '24h'
  const cutoff = rangeToCutoffIso(range)

  const [roles, userCounts, onlineCounts, trafficRows, dnsRows] = await Promise.all([
    db.query<{
      id: number
      name: string
      slug: string
      vlan_id: number
      vlan_name: string
      subnet_cidr: string
      color: string
    }>('SELECT id, name, slug, vlan_id, vlan_name, subnet_cidr, color FROM nm_roles ORDER BY vlan_id ASC'),
    db.query<{ role_id: number; cnt: number }>(
      'SELECT role_id, COUNT(*) AS cnt FROM nm_users GROUP BY role_id',
    ),
    db.query<{ role_id: number; cnt: number }>(
      `SELECT u.role_id, COUNT(*) AS cnt
       FROM radacct a
       JOIN nm_users u ON LOWER(u.email) = LOWER(a.username)
       WHERE a.acctstoptime IS NULL
       GROUP BY u.role_id`,
    ),
    db.query<{ role_id: number; up_bytes: number; down_bytes: number }>(
      `SELECT u.role_id,
              COALESCE(SUM(a.acctinputoctets), 0) AS up_bytes,
              COALESCE(SUM(a.acctoutputoctets), 0) AS down_bytes
       FROM radacct a
       JOIN nm_users u ON LOWER(u.email) = LOWER(a.username)
       WHERE a.acctstarttime >= $1 OR a.acctstoptime IS NULL
       GROUP BY u.role_id`,
      [cutoff],
    ),
    db.query<{ role_id: number; total: number; blocked: number }>(
      `SELECT role_id,
              COUNT(*) AS total,
              SUM(CASE WHEN status = 'blocked' THEN 1 ELSE 0 END) AS blocked
       FROM nm_dns_logs
       WHERE role_id IS NOT NULL AND queried_at >= $1
       GROUP BY role_id`,
      [cutoff],
    ),
  ])

  const userCountMap = new Map(userCounts.map((r) => [toNumber(r.role_id), toNumber(r.cnt)]))
  const onlineCountMap = new Map(onlineCounts.map((r) => [toNumber(r.role_id), toNumber(r.cnt)]))
  const trafficMap = new Map(trafficRows.map((r) => [toNumber(r.role_id), r]))
  const dnsMap = new Map(dnsRows.map((r) => [toNumber(r.role_id), r]))

  const result = roles.map((r) => {
    const t = trafficMap.get(r.id)
    const d = dnsMap.get(r.id)
    return {
      roleId: r.id,
      roleName: r.name,
      slug: r.slug,
      vlanId: r.vlan_id,
      vlanName: r.vlan_name,
      subnetCidr: r.subnet_cidr,
      color: r.color,
      userCount: userCountMap.get(r.id) ?? 0,
      onlineCount: onlineCountMap.get(r.id) ?? 0,
      uploadBytes: toNumber(t?.up_bytes, 0),
      downloadBytes: toNumber(t?.down_bytes, 0),
      dnsQueries: toNumber(d?.total, 0),
      blockedQueries: toNumber(d?.blocked, 0),
    }
  })

  return c.json({ range, vlans: result })
})

dashboardRoutes.get('/active-sessions', async (c) => {
  const db = getDb()
  const rows = await db.query<{
    radacctid: number
    acctsessionid: string
    acctuniqueid: string
    username: string
    nasipaddress: string
    nasportid: string | null
    acctstarttime: string | null
    acctupdatetime: string | null
    acctsessiontime: number | null
    acctinputoctets: number | null
    acctoutputoctets: number | null
    callingstationid: string | null
    framedipaddress: string | null
    user_id: number | null
    full_name: string | null
    department: string | null
    user_status: string | null
    role_id: number | null
    role_name: string | null
    vlan_id: number | null
    role_color: string | null
  }>(
    `SELECT a.radacctid, a.acctsessionid, a.acctuniqueid, a.username, a.nasipaddress, a.nasportid,
            a.acctstarttime, a.acctupdatetime, a.acctsessiontime, a.acctinputoctets, a.acctoutputoctets,
            a.callingstationid, a.framedipaddress,
            u.id AS user_id, u.full_name, u.department, u.status AS user_status, u.role_id,
            r.name AS role_name, r.vlan_id, r.color AS role_color
     FROM radacct a
     LEFT JOIN nm_users u ON LOWER(u.email) = LOWER(a.username)
     LEFT JOIN nm_roles r ON r.id = u.role_id
     WHERE a.acctstoptime IS NULL
     ORDER BY (COALESCE(a.acctinputoctets, 0) + COALESCE(a.acctoutputoctets, 0)) DESC`,
  )

  // Batch latest bandwidth sample per active acctuniqueid & DHCP IP fallback
  const bwMap = new Map<string, { rx_bps: number; tx_bps: number }>()
  if (rows.length > 0) {
    const bwRows = await db.query<{ acctuniqueid: string; rx_bps: number; tx_bps: number; sampled_at: string }>(
      `SELECT s.acctuniqueid, s.rx_bps, s.tx_bps, s.sampled_at
       FROM nm_bandwidth_samples s
       INNER JOIN (
         SELECT acctuniqueid, MAX(sampled_at) AS max_ts
         FROM nm_bandwidth_samples
         WHERE acctuniqueid IN (SELECT acctuniqueid FROM radacct WHERE acctstoptime IS NULL)
         GROUP BY acctuniqueid
       ) latest ON latest.acctuniqueid = s.acctuniqueid AND latest.max_ts = s.sampled_at`,
    )
    for (const b of bwRows) {
      bwMap.set(b.acctuniqueid, { rx_bps: toNumber(b.rx_bps, 0), tx_bps: toNumber(b.tx_bps, 0) })
    }
  }

  const macsNeedingIp = rows
    .filter((s) => !normalizeIp(s.framedipaddress) && s.callingstationid)
    .map((s) => s.callingstationid)
  const dhcpIpMap = macsNeedingIp.length > 0
    ? await lookupIpsByMacs(db, macsNeedingIp)
    : new Map<string, string>()

  const sessions = rows.map((s) => {
    const bw = bwMap.get(s.acctuniqueid)
    const radiusIp = normalizeIp(s.framedipaddress)
    const normMac = normalizeMac(s.callingstationid)
    const dhcpIp = !radiusIp && normMac ? (dhcpIpMap.get(normMac) ?? null) : null
    const framedIp = radiusIp || dhcpIp || '-'
    const ipSource: 'radius' | 'dhcp' | 'none' = radiusIp ? 'radius' : dhcpIp ? 'dhcp' : 'none'

    return {
      id: toNumber(s.radacctid, 0),
      acctSessionId: s.acctsessionid,
      acctUniqueId: s.acctuniqueid,
      userId: s.user_id,
      fullName: s.full_name || s.username,
      username: s.username,
      department: s.department || '',
      userStatus: s.user_status || 'active',
      roleId: s.role_id,
      roleName: s.role_name || 'Tanpa Role',
      vlanId: s.vlan_id,
      roleColor: s.role_color || '#64748b',
      framedIp,
      ipSource,
      macAddress: s.callingstationid || '-',
      nasIp: s.nasipaddress,
      nasPort: s.nasportid || '-',
      startedAt: s.acctstarttime,
      updatedAt: s.acctupdatetime,
      durationSec: toNumber(s.acctsessiontime, 0),
      uploadBytes: toNumber(s.acctinputoctets, 0),
      downloadBytes: toNumber(s.acctoutputoctets, 0),
      uploadBps: bw?.rx_bps ?? 0,
      downloadBps: bw?.tx_bps ?? 0,
    }
  })

  return c.json({ sessions })
})

dashboardRoutes.get('/top-users', async (c) => {
  const db = getDb()
  const range = c.req.query('range') || '24h'
  const limit = Math.min(50, Math.max(1, Number(c.req.query('limit') || 10)))
  const cutoff = rangeToCutoffIso(range)

  const users = await db.query<{
    id: number
    full_name: string
    email: string
    department: string
    status: string
    last_ip: string | null
    role_id: number
    role_name: string
    vlan_id: number
    role_color: string
    upload_bytes: number
    download_bytes: number
    online_count: number
  }>(
    `SELECT u.id, u.full_name, u.email, u.department, u.status, u.last_ip,
            u.role_id, r.name AS role_name, r.vlan_id, r.color AS role_color,
            COALESCE((
              SELECT SUM(a.acctinputoctets) FROM radacct a
              WHERE LOWER(a.username) = LOWER(u.email) AND (a.acctstarttime >= $1 OR a.acctstoptime IS NULL)
            ), 0) AS upload_bytes,
            COALESCE((
              SELECT SUM(a.acctoutputoctets) FROM radacct a
              WHERE LOWER(a.username) = LOWER(u.email) AND (a.acctstarttime >= $1 OR a.acctstoptime IS NULL)
            ), 0) AS download_bytes,
            (
              SELECT COUNT(*) FROM radacct a
              WHERE LOWER(a.username) = LOWER(u.email) AND a.acctstoptime IS NULL
            ) AS online_count
     FROM nm_users u
     JOIN nm_roles r ON r.id = u.role_id`,
    [cutoff],
  )

  const dnsRows = await db.query<{ user_id: number; total: number; blocked: number }>(
    `SELECT user_id,
            COUNT(*) AS total,
            SUM(CASE WHEN status = 'blocked' THEN 1 ELSE 0 END) AS blocked
     FROM nm_dns_logs
     WHERE user_id IS NOT NULL AND queried_at >= $1
     GROUP BY user_id`,
    [cutoff],
  )
  const dnsMap = new Map(dnsRows.map((d) => [toNumber(d.user_id), d]))

  const enriched = users.map((u) => {
    const dns = dnsMap.get(u.id)
    const up = toNumber(u.upload_bytes, 0)
    const down = toNumber(u.download_bytes, 0)
    return {
      id: u.id,
      fullName: u.full_name,
      email: u.email,
      department: u.department,
      status: u.status,
      lastIp: u.last_ip,
      roleId: u.role_id,
      roleName: u.role_name,
      vlanId: u.vlan_id,
      roleColor: u.role_color,
      uploadBytes: up,
      downloadBytes: down,
      totalBytes: up + down,
      online: toNumber(u.online_count, 0) > 0,
      dnsQueries: toNumber(dns?.total, 0),
      blockedQueries: toNumber(dns?.blocked, 0),
    }
  })

  enriched.sort((a, b) => b.totalBytes - a.totalBytes)
  return c.json({ range, users: enriched.slice(0, limit) })
})
