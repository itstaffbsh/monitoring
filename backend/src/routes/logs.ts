import { Hono } from 'hono'
import { env } from '../config.js'
import { getDb } from '../db/index.js'
import { getAdGuardSyncState, syncAdGuardQueryLogs } from '../services/adguard.js'
import { buildCsv } from '../services/csv.js'
import { syncMikrotikLeases } from '../services/mikrotik.js'
import { getRuntimeSettings } from '../services/settings.js'
import { rangeToCutoffIso, toNumber, type AppVariables } from '../types.js'

export const logRoutes = new Hono<{ Variables: AppVariables }>()

logRoutes.get('/dns', async (c) => {
  const db = getDb()
  const userId = c.req.query('userId')
  const roleId = c.req.query('roleId')
  const status = c.req.query('status')
  const domain = (c.req.query('domain') || '').trim().toLowerCase()
  const from = c.req.query('from')
  const to = c.req.query('to')
  const format = c.req.query('format') || 'json'
  const page = Math.max(1, Number(c.req.query('page') || 1))
  const limit = format === 'csv' ? 2000 : Math.min(200, Math.max(1, Number(c.req.query('limit') || 50)))
  const offset = format === 'csv' ? 0 : (page - 1) * limit

  const whereParts: string[] = []
  const params: unknown[] = []

  if (userId && Number(userId) > 0) {
    params.push(Number(userId))
    whereParts.push(`l.user_id = $${params.length}`)
  }
  if (roleId && Number(roleId) > 0) {
    params.push(Number(roleId))
    whereParts.push(`l.role_id = $${params.length}`)
  }
  if (status === 'allowed' || status === 'blocked') {
    params.push(status)
    whereParts.push(`l.status = $${params.length}`)
  }
  if (domain) {
    params.push(`%${domain}%`)
    const idx = params.length
    whereParts.push(`(LOWER(l.domain) LIKE $${idx} OR LOWER(COALESCE(l.username, '')) LIKE $${idx} OR LOWER(l.client_ip) LIKE $${idx})`)
  }
  if (from) {
    params.push(new Date(from).toISOString())
    whereParts.push(`l.queried_at >= $${params.length}`)
  }
  if (to) {
    params.push(new Date(to).toISOString())
    whereParts.push(`l.queried_at <= $${params.length}`)
  }

  const whereSql = whereParts.length > 0 ? `WHERE ${whereParts.join(' AND ')}` : ''

  const countRow = await db.queryOne<{ cnt: number }>(
    `SELECT COUNT(*) AS cnt FROM nm_dns_logs l ${whereSql}`,
    params,
  )
  const total = toNumber(countRow?.cnt, 0)

  const listParams = [...params, limit, offset]
  const rows = await db.query<{
    id: number
    queried_at: string
    client_ip: string
    user_id: number | null
    username: string | null
    full_name: string | null
    role_id: number | null
    role_name: string | null
    vlan_id: number | null
    role_color: string | null
    domain: string
    query_type: string
    status: string
    reason: string
    rule: string
    elapsed_ms: number
  }>(
    `SELECT l.id, l.queried_at, l.client_ip, l.user_id, l.username,
            u.full_name, l.role_id, r.name AS role_name, l.vlan_id, r.color AS role_color,
            l.domain, l.query_type, l.status, l.reason, l.rule, l.elapsed_ms
     FROM nm_dns_logs l
     LEFT JOIN nm_users u ON u.id = l.user_id
     LEFT JOIN nm_roles r ON r.id = l.role_id
     ${whereSql}
     ORDER BY l.queried_at DESC
     LIMIT $${listParams.length - 1} OFFSET $${listParams.length}`,
    listParams,
  )

  if (format === 'csv') {
    const csv = buildCsv(
      ['Waktu', 'User', 'Email', 'Role', 'VLAN', 'IP Client', 'Domain', 'Tipe', 'Status', 'Alasan', 'Rule', 'Latency (ms)'],
      rows.map((r) => [
        r.queried_at,
        r.full_name || 'Unknown',
        r.username || '-',
        r.role_name || '-',
        r.vlan_id ?? '-',
        r.client_ip,
        r.domain,
        r.query_type,
        r.status,
        r.reason,
        r.rule,
        r.elapsed_ms,
      ]),
    )
    return new Response(csv, {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="netmonitor-dns-logs-${new Date().toISOString().slice(0, 10)}.csv"`,
      },
    })
  }

  return c.json({
    logs: rows,
    total,
    page,
    limit,
    totalPages: Math.max(1, Math.ceil(total / limit)),
  })
})

logRoutes.get('/dns/summary', async (c) => {
  const db = getDb()
  const range = c.req.query('range') || '24h'
  const userId = c.req.query('userId')
  const roleId = c.req.query('roleId')
  const cutoff = rangeToCutoffIso(range)

  const whereParts = ['queried_at >= $1']
  const params: unknown[] = [cutoff]

  if (userId && Number(userId) > 0) {
    params.push(Number(userId))
    whereParts.push(`user_id = $${params.length}`)
  }
  if (roleId && Number(roleId) > 0) {
    params.push(Number(roleId))
    whereParts.push(`role_id = $${params.length}`)
  }

  const whereSql = `WHERE ${whereParts.join(' AND ')}`

  const [totals, topAllowed, topBlocked, topUsers] = await Promise.all([
    db.queryOne<{ total: number; blocked: number; unmapped: number }>(
      `SELECT COUNT(*) AS total,
              SUM(CASE WHEN status = 'blocked' THEN 1 ELSE 0 END) AS blocked,
              SUM(CASE WHEN user_id IS NULL THEN 1 ELSE 0 END) AS unmapped
       FROM nm_dns_logs ${whereSql}`,
      params,
    ),
    db.query<{ domain: string; hits: number }>(
      `SELECT domain, COUNT(*) AS hits
       FROM nm_dns_logs ${whereSql} AND status = 'allowed'
       GROUP BY domain ORDER BY hits DESC LIMIT 10`,
      params,
    ),
    db.query<{ domain: string; hits: number; rule: string }>(
      `SELECT domain, COUNT(*) AS hits, MAX(rule) AS rule
       FROM nm_dns_logs ${whereSql} AND status = 'blocked'
       GROUP BY domain ORDER BY hits DESC LIMIT 10`,
      params,
    ),
    db.query<{ user_id: number | null; username: string | null; hits: number; blocked: number }>(
      `SELECT user_id, username, COUNT(*) AS hits,
              SUM(CASE WHEN status = 'blocked' THEN 1 ELSE 0 END) AS blocked
       FROM nm_dns_logs ${whereSql} AND username IS NOT NULL
       GROUP BY user_id, username ORDER BY hits DESC LIMIT 10`,
      params,
    ),
  ])

  const total = toNumber(totals?.total, 0)
  const blocked = toNumber(totals?.blocked, 0)
  const unmapped = toNumber(totals?.unmapped, 0)

  return c.json({
    range,
    totalQueries: total,
    blockedQueries: blocked,
    unmappedQueries: unmapped,
    blockedPercent: total > 0 ? Number(((blocked / total) * 100).toFixed(1)) : 0,
    topAllowed: topAllowed.map((d) => ({ domain: d.domain, hits: toNumber(d.hits, 0) })),
    topBlocked: topBlocked.map((d) => ({ domain: d.domain, hits: toNumber(d.hits, 0), rule: d.rule })),
    topUsers: topUsers.map((u) => ({
      userId: u.user_id,
      username: u.username,
      hits: toNumber(u.hits, 0),
      blocked: toNumber(u.blocked, 0),
    })),
    syncState: getAdGuardSyncState(),
  })
})

logRoutes.post('/dns/sync', async (c) => {
  const db = getDb()
  const settings = await getRuntimeSettings(db)
  let leaseInfo = ''
  if (settings.mikrotikApiEnabled && !env.demoMode) {
    const leaseRes = await syncMikrotikLeases(db)
    if (leaseRes.error) {
      leaseInfo = ` (Sync DHCP/ARP RB3011 peringatan: ${leaseRes.error})`
    } else if (leaseRes.synced > 0) {
      leaseInfo = ` (DHCP/ARP RB3011: ${leaseRes.dhcpCount} lease, ${leaseRes.arpCount} ARP)`
    }
  }

  const result = await syncAdGuardQueryLogs(db, 500)
  if (result.error) {
    return c.json({ ...result, message: `Sinkronisasi AdGuard gagal: ${result.error}${leaseInfo}` }, 502)
  }

  const extra = [
    result.backfilled > 0 ? `${result.backfilled} log lama berhasil dipetakan` : null,
    result.unmapped > 0 ? `${result.unmapped} query belum terpetakan ke user` : null,
  ].filter(Boolean).join(', ')

  return c.json({
    ...result,
    message:
      result.source === 'demo'
        ? `[DEMO] ${result.synced} log DNS simulasi baru berhasil ditambahkan.`
        : `Sinkronisasi selesai: ${result.synced} log baru/diperbarui (${result.skipped} duplikat dilewati)${extra ? ` • ${extra}` : ''}${leaseInfo}.`,
  })
})

logRoutes.get('/auth', async (c) => {
  const db = getDb()
  const username = (c.req.query('username') || '').trim().toLowerCase()
  const reply = c.req.query('reply')
  const page = Math.max(1, Number(c.req.query('page') || 1))
  const limit = Math.min(200, Math.max(1, Number(c.req.query('limit') || 50)))
  const offset = (page - 1) * limit

  const whereParts: string[] = []
  const params: unknown[] = []

  if (username) {
    params.push(`%${username}%`)
    whereParts.push(`LOWER(username) LIKE $${params.length}`)
  }
  if (reply === 'Access-Accept' || reply === 'Access-Reject') {
    params.push(reply)
    whereParts.push(`reply = $${params.length}`)
  }

  const whereSql = whereParts.length > 0 ? `WHERE ${whereParts.join(' AND ')}` : ''
  const countRow = await db.queryOne<{ cnt: number }>(
    `SELECT COUNT(*) AS cnt FROM radpostauth ${whereSql}`,
    params,
  )
  const total = toNumber(countRow?.cnt, 0)

  const listParams = [...params, limit, offset]
  const logs = await db.query(
    `SELECT id, username, reply, calledstationid, callingstationid, authdate
     FROM radpostauth
     ${whereSql}
     ORDER BY authdate DESC, id DESC
     LIMIT $${listParams.length - 1} OFFSET $${listParams.length}`,
    listParams,
  )

  return c.json({
    logs,
    total,
    page,
    limit,
    totalPages: Math.max(1, Math.ceil(total / limit)),
  })
})
