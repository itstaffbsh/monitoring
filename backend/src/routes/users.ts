import crypto from 'node:crypto'
import { Hono } from 'hono'
import { z } from 'zod'
import { getDb, insertReturningId } from '../db/index.js'
import { generateSecurePassword } from '../services/crypto.js'
import { lookupIpByMac, lookupIpsByMacs, normalizeIp, normalizeMac } from '../services/mikrotik.js'
import {
  disconnectMultipleUserSessions,
  disconnectUserSessions,
  removeUserFromRadius,
  syncUserToRadius,
} from '../services/radius.js'
import {
  buildUsersImportTemplateXlsx,
  parseUsersSpreadsheet,
  type ParsedImportUserRow,
  type SkippedImportRow,
} from '../services/spreadsheet.js'
import { rangeToCutoffIso, toNumber, type AppVariables, type RoleRow, type UserRow } from '../types.js'

const createUserSchema = z.object({
  full_name: z.string().trim().min(2, 'Nama lengkap minimal 2 karakter').max(100),
  email: z.string().trim().toLowerCase().email('Format email tidak valid').max(120),
  password: z.string().min(6, 'Password minimal 6 karakter').max(64).optional().or(z.literal('')),
  auto_generate_password: z.boolean().optional().default(false),
  department: z.string().trim().max(80).optional().default(''),
  role_id: z.coerce.number().int().positive('Pilih role/VLAN yang valid'),
  static_ip: z.string().trim().max(45).optional().nullable(),
  notes: z.string().trim().max(300).optional().default(''),
})

const updateUserSchema = z.object({
  full_name: z.string().trim().min(2).max(100).optional(),
  email: z.string().trim().toLowerCase().email().max(120).optional(),
  department: z.string().trim().max(80).optional(),
  role_id: z.coerce.number().int().positive().optional(),
  status: z.enum(['active', 'suspended']).optional(),
  static_ip: z.string().trim().max(45).optional().nullable(),
  notes: z.string().trim().max(300).optional(),
  disconnect_on_change: z.boolean().optional().default(true),
})

const singleResetSchema = z.object({
  mode: z.enum(['auto', 'manual']).default('auto'),
  password: z.string().min(6, 'Password minimal 6 karakter').max(64).optional(),
  disconnectActive: z.boolean().optional().default(true),
})

const bulkResetSchema = z.object({
  scope: z.enum(['all', 'role', 'selected']),
  roleId: z.coerce.number().int().positive().optional(),
  userIds: z.array(z.coerce.number().int().positive()).optional(),
  passwordMode: z.enum(['unique', 'shared']).default('unique'),
  sharedPassword: z.string().min(6, 'Password minimal 6 karakter').max(64).optional(),
  disconnectActive: z.boolean().optional().default(true),
})

export const userRoutes = new Hono<{ Variables: AppVariables }>()

userRoutes.get('/reset-history', async (c) => {
  const db = getDb()
  const limit = Math.min(200, Math.max(10, Number(c.req.query('limit') || 60)))
  const rows = await db.query(
    `SELECT id, batch_id, user_id, user_email, reset_by_admin_id, reset_by_email,
            reset_type, scope_label, coa_disconnected, created_at
     FROM nm_password_resets
     ORDER BY created_at DESC, id DESC
     LIMIT $1`,
    [limit],
  )
  return c.json({ history: rows })
})

userRoutes.post('/reset-passwords/bulk', async (c) => {
  const body = await c.req.json().catch(() => null)
  const parsed = bulkResetSchema.safeParse(body)
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message || 'Parameter reset massal tidak valid' }, 400)
  }

  const d = parsed.data
  if (d.passwordMode === 'shared' && !d.sharedPassword) {
    return c.json({ error: 'Masukkan password bersama jika memilih mode Satu Password Sama.' }, 400)
  }

  const db = getDb()
  let targets: Array<UserRow & { role_name: string; role_slug: string; vlan_id: number }> = []
  let scopeLabel = 'Semua User Aktif'

  if (d.scope === 'all') {
    targets = await db.query(
      `SELECT u.*, r.name AS role_name, r.slug AS role_slug, r.vlan_id
       FROM nm_users u JOIN nm_roles r ON r.id = u.role_id
       WHERE u.status = 'active'
       ORDER BY r.vlan_id ASC, u.full_name ASC`,
    )
  } else if (d.scope === 'role') {
    if (!d.roleId) return c.json({ error: 'Pilih Role/VLAN untuk reset per role.' }, 400)
    const role = await db.queryOne<RoleRow>('SELECT * FROM nm_roles WHERE id = $1', [d.roleId])
    if (!role) return c.json({ error: 'Role tidak ditemukan.' }, 404)
    scopeLabel = `Role ${role.name} (VLAN ${role.vlan_id})`
    targets = await db.query(
      `SELECT u.*, r.name AS role_name, r.slug AS role_slug, r.vlan_id
       FROM nm_users u JOIN nm_roles r ON r.id = u.role_id
       WHERE u.role_id = $1 AND u.status = 'active'
       ORDER BY u.full_name ASC`,
      [d.roleId],
    )
  } else {
    if (!d.userIds || d.userIds.length === 0) {
      return c.json({ error: 'Pilih minimal 1 user untuk reset terpilih.' }, 400)
    }
    scopeLabel = `${d.userIds.length} User Terpilih`
    const placeholders = d.userIds.map((_, idx) => `$${idx + 1}`).join(', ')
    targets = await db.query(
      `SELECT u.*, r.name AS role_name, r.slug AS role_slug, r.vlan_id
       FROM nm_users u JOIN nm_roles r ON r.id = u.role_id
       WHERE u.id IN (${placeholders})
       ORDER BY r.vlan_id ASC, u.full_name ASC`,
      d.userIds,
    )
  }

  if (targets.length === 0) {
    return c.json({ error: 'Tidak ada user aktif yang cocok dengan filter reset massal.' }, 404)
  }

  const admin = c.get('admin')
  const batchId = crypto.randomUUID()
  const now = new Date().toISOString()

  const credentials: Array<{
    id: number
    fullName: string
    email: string
    department: string
    roleName: string
    vlanId: number
    newPassword: string
  }> = []

  // Update atomik seluruh user di tabel FreeRADIUS (radcheck) + audit log
  await db.transaction(async (tx) => {
    for (const u of targets) {
      const newPassword = d.passwordMode === 'shared' ? d.sharedPassword! : generateSecurePassword(12)
      await syncUserToRadius(tx, {
        email: u.email,
        roleSlug: u.role_slug,
        status: u.status,
        staticIp: u.static_ip,
        newPassword,
      })
      await tx.execute(
        `UPDATE nm_users SET must_reset_password = 1, password_updated_at = $1, updated_at = $1 WHERE id = $2`,
        [now, u.id],
      )
      await tx.execute(
        `INSERT INTO nm_password_resets
          (batch_id, user_id, user_email, reset_by_admin_id, reset_by_email, reset_type, scope_label, coa_disconnected, created_at)
         VALUES ($1, $2, $3, $4, $5, 'bulk', $6, $7, $8)`,
        [batchId, u.id, u.email, admin.id, admin.email, scopeLabel, d.disconnectActive ? 1 : 0, now],
      )
      credentials.push({
        id: u.id,
        fullName: u.full_name,
        email: u.email,
        department: u.department,
        roleName: u.role_name,
        vlanId: u.vlan_id,
        newPassword,
      })
    }
  })

  // Disconnect CoA & MikroTik REST API secara batch setelah transaksi DB commit
  let totalSessionsClosed = 0
  let totalCoaAttempted = 0
  let totalCoaAck = 0
  if (d.disconnectActive) {
    const discRes = await disconnectMultipleUserSessions(
      db,
      targets.map((u) => u.email),
      'Bulk-Password-Reset',
    )
    totalSessionsClosed = discRes.sessionsClosed
    totalCoaAttempted = discRes.coaAttempted
    totalCoaAck = discRes.coaAck
  }

  return c.json({
    batchId,
    scopeLabel,
    passwordMode: d.passwordMode,
    totalReset: credentials.length,
    credentials,
    coaSummary: {
      enabled: d.disconnectActive,
      sessionsClosed: totalSessionsClosed,
      coaAttempted: totalCoaAttempted,
      coaAck: totalCoaAck,
    },
    message: `Berhasil mereset password ${credentials.length} user (${scopeLabel}).`,
  })
})

userRoutes.get('/import/template', () => {
  const xlsxBuf = buildUsersImportTemplateXlsx()
  return new Response(new Uint8Array(xlsxBuf), {
    status: 200,
    headers: {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': 'attachment; filename="template-import-user.xlsx"',
    },
  })
})

userRoutes.post('/import', async (c) => {
  const formData = await c.req.formData().catch(() => null)
  if (!formData) {
    return c.json({ error: 'Format upload tidak valid. Gunakan multipart/form-data.' }, 400)
  }

  const file = formData.get('file')
  if (!file || typeof file === 'string' || typeof (file as Blob).arrayBuffer !== 'function') {
    return c.json({ error: 'Pilih file Excel (.xlsx) atau CSV terlebih dahulu.' }, 400)
  }
  const upload = file as Blob & { name?: string }
  if (upload.size === 0) {
    return c.json({ error: 'File yang diunggah kosong.' }, 400)
  }
  if (upload.size > 5 * 1024 * 1024) {
    return c.json({ error: 'Ukuran file maksimal 5 MB.' }, 400)
  }

  const roleId = Number(formData.get('role_id'))
  if (!Number.isInteger(roleId) || roleId <= 0) {
    return c.json({ error: 'Pilih Role / VLAN yang valid.' }, 400)
  }

  const password = String(formData.get('password') ?? '')
  if (password.length < 6 || password.length > 64) {
    return c.json({ error: 'Password minimal 6 karakter dan maksimal 64 karakter.' }, 400)
  }

  const db = getDb()
  const role = await db.queryOne<RoleRow>('SELECT * FROM nm_roles WHERE id = $1', [roleId])
  if (!role) return c.json({ error: 'Role/VLAN tidak ditemukan.' }, 404)

  const buffer = Buffer.from(await upload.arrayBuffer())
  let parsed
  try {
    parsed = parseUsersSpreadsheet(buffer, upload.name || 'import.xlsx')
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : 'Gagal membaca file spreadsheet.' }, 400)
  }

  if (parsed.totalDataRows === 0) {
    return c.json({ error: 'File tidak berisi data user. Pastikan terdapat kolom Nama Lengkap dan Email.' }, 400)
  }
  if (parsed.rows.length > 1000) {
    return c.json({ error: 'Maksimal 1000 user dalam satu kali import.' }, 400)
  }

  const existingEmails = new Set<string>()
  const candidateEmails = parsed.rows.map((r) => r.email.toLowerCase())
  const chunkSize = 200
  for (let i = 0; i < candidateEmails.length; i += chunkSize) {
    const chunk = candidateEmails.slice(i, i + chunkSize)
    const placeholders = chunk.map((_, idx) => `$${idx + 1}`).join(', ')
    const found = await db.query<{ email: string }>(
      `SELECT LOWER(email) AS email FROM nm_users WHERE LOWER(email) IN (${placeholders})`,
      chunk,
    )
    for (const row of found) existingEmails.add(row.email)
  }

  const skipped: SkippedImportRow[] = [...parsed.skipped]
  const toCreate: ParsedImportUserRow[] = []
  for (const row of parsed.rows) {
    if (existingEmails.has(row.email)) {
      skipped.push({
        rowNumber: row.rowNumber,
        fullName: row.fullName,
        email: row.email,
        reason: 'Email sudah terdaftar',
      })
      continue
    }
    toCreate.push(row)
  }

  const created: Array<{ id: number; fullName: string; email: string; department: string }> = []
  if (toCreate.length > 0) {
    const now = new Date().toISOString()
    await db.transaction(async (tx) => {
      for (const row of toCreate) {
        const id = await insertReturningId(
          tx,
          `INSERT INTO nm_users
            (full_name, email, department, role_id, status, static_ip, last_ip, must_reset_password, password_updated_at, notes, created_at, updated_at)
           VALUES ($1, $2, $3, $4, 'active', NULL, NULL, 0, $5, $6, $5, $5)`,
          [row.fullName, row.email, row.department, role.id, now, row.notes],
        )
        await syncUserToRadius(tx, {
          email: row.email,
          roleSlug: role.slug,
          status: 'active',
          staticIp: null,
          newPassword: password,
        })
        created.push({
          id,
          fullName: row.fullName,
          email: row.email,
          department: row.department,
        })
      }
    })
  }

  return c.json(
    {
      role: { id: role.id, name: role.name, vlanId: role.vlan_id, slug: role.slug },
      sharedPassword: password,
      totalRows: parsed.totalDataRows,
      createdCount: created.length,
      skippedCount: skipped.length,
      created,
      skipped,
      message: created.length > 0
        ? `${created.length} user berhasil diimport ke ${role.name} (VLAN ${role.vlan_id}) & FreeRADIUS${skipped.length > 0 ? ` (${skipped.length} baris dilewati)` : ''}.`
        : `Tidak ada user baru yang diimport (${skipped.length} baris dilewati).`,
    },
    created.length > 0 ? 201 : 200,
  )
})

userRoutes.get('/', async (c) => {
  const db = getDb()
  const search = (c.req.query('search') || '').trim().toLowerCase()
  const roleId = c.req.query('roleId')
  const status = c.req.query('status')
  const page = Math.max(1, Number(c.req.query('page') || 1))
  const limit = Math.min(200, Math.max(1, Number(c.req.query('limit') || 25)))
  const offset = (page - 1) * limit

  const whereParts: string[] = []
  const params: unknown[] = []

  if (search) {
    params.push(`%${search}%`)
    const idx = params.length
    whereParts.push(`(LOWER(u.full_name) LIKE $${idx} OR LOWER(u.email) LIKE $${idx} OR LOWER(u.department) LIKE $${idx})`)
  }
  if (roleId && Number(roleId) > 0) {
    params.push(Number(roleId))
    whereParts.push(`u.role_id = $${params.length}`)
  }
  if (status === 'active' || status === 'suspended') {
    params.push(status)
    whereParts.push(`u.status = $${params.length}`)
  }

  const whereSql = whereParts.length > 0 ? `WHERE ${whereParts.join(' AND ')}` : ''

  const countRow = await db.queryOne<{ cnt: number }>(
    `SELECT COUNT(*) AS cnt FROM nm_users u ${whereSql}`,
    params,
  )
  const total = toNumber(countRow?.cnt, 0)

  const listParams = [...params, limit, offset]
  const rows = await db.query<{
    id: number
    full_name: string
    email: string
    department: string
    role_id: number
    status: string
    static_ip: string | null
    last_ip: string | null
    must_reset_password: number
    password_updated_at: string | null
    notes: string
    created_at: string
    updated_at: string
    role_name: string
    role_slug: string
    vlan_id: number
    vlan_name: string
    role_color: string
  }>(
    `SELECT u.*, r.name AS role_name, r.slug AS role_slug, r.vlan_id, r.vlan_name, r.color AS role_color
     FROM nm_users u
     JOIN nm_roles r ON r.id = u.role_id
     ${whereSql}
     ORDER BY r.vlan_id ASC, u.full_name ASC
     LIMIT $${listParams.length - 1} OFFSET $${listParams.length}`,
    listParams,
  )

  const users: Array<Record<string, unknown>> = []
  if (rows.length > 0) {
    const userIds = rows.map((u) => u.id)
    const lowerEmails = Array.from(new Set(rows.map((u) => u.email.toLowerCase())))
    const idPlaceholders = userIds.map((_, idx) => `$${idx + 1}`).join(', ')
    const emailPlaceholders = lowerEmails.map((_, idx) => `$${idx + 1}`).join(', ')

    const [trafficRows, onlineRows, dnsRows] = await Promise.all([
      db.query<{ uname: string; up_bytes: number; down_bytes: number; last_seen: string | null }>(
        `SELECT LOWER(username) AS uname,
                COALESCE(SUM(acctinputoctets), 0) AS up_bytes,
                COALESCE(SUM(acctoutputoctets), 0) AS down_bytes,
                MAX(acctupdatetime) AS last_seen
         FROM radacct
         WHERE LOWER(username) IN (${emailPlaceholders})
         GROUP BY LOWER(username)`,
        lowerEmails,
      ),
      db.query<{ uname: string; cnt: number; framedip: string | null; mac: string | null }>(
        `SELECT LOWER(username) AS uname,
                COUNT(*) AS cnt,
                MAX(framedipaddress) AS framedip,
                MAX(callingstationid) AS mac
         FROM radacct
         WHERE LOWER(username) IN (${emailPlaceholders}) AND acctstoptime IS NULL
         GROUP BY LOWER(username)`,
        lowerEmails,
      ),
      db.query<{ user_id: number; total: number }>(
        `SELECT user_id, COUNT(*) AS total
         FROM nm_dns_logs
         WHERE user_id IN (${idPlaceholders}) AND status = 'allowed'
         GROUP BY user_id`,
        userIds,
      ),
    ])

    const trafficMap = new Map(trafficRows.map((t) => [t.uname, t]))
    const onlineMap = new Map(onlineRows.map((o) => [o.uname, o]))
    const macsNeedingIp = onlineRows
      .filter((o) => !normalizeIp(o.framedip) && o.mac)
      .map((o) => o.mac)
    const dhcpIpMap = macsNeedingIp.length > 0
      ? await lookupIpsByMacs(db, macsNeedingIp)
      : new Map<string, string>()

    const dnsByUserId = new Map<number, number>(
      dnsRows.map((d) => [toNumber(d.user_id), toNumber(d.total, 0)]),
    )

    for (const u of rows) {
      const lower = u.email.toLowerCase()
      const traffic = trafficMap.get(lower)
      const online = onlineMap.get(lower)
      const dnsTotal = dnsByUserId.get(u.id) ?? 0
      const normMac = normalizeMac(online?.mac)
      const activeIp = normalizeIp(online?.framedip) || (normMac ? (dhcpIpMap.get(normMac) ?? null) : null)

      users.push({
        id: u.id,
        fullName: u.full_name,
        email: u.email,
        department: u.department,
        roleId: u.role_id,
        roleName: u.role_name,
        roleSlug: u.role_slug,
        vlanId: u.vlan_id,
        vlanName: u.vlan_name,
        roleColor: u.role_color,
        status: u.status,
        staticIp: u.static_ip,
        lastIp: activeIp || u.last_ip,
        mustResetPassword: u.must_reset_password === 1,
        passwordUpdatedAt: u.password_updated_at,
        notes: u.notes,
        createdAt: u.created_at,
        updatedAt: u.updated_at,
        online: toNumber(online?.cnt, 0) > 0,
        totalUploadBytes: toNumber(traffic?.up_bytes, 0),
        totalDownloadBytes: toNumber(traffic?.down_bytes, 0),
        lastSeen: traffic?.last_seen || null,
        dnsQueries: dnsTotal,
        blockedQueries: 0,
      })
    }
  }

  return c.json({ users, total, page, limit, totalPages: Math.max(1, Math.ceil(total / limit)) })
})

userRoutes.post('/', async (c) => {
  const body = await c.req.json().catch(() => null)
  const parsed = createUserSchema.safeParse(body)
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message || 'Data user tidak valid' }, 400)
  }

  const db = getDb()
  const d = parsed.data
  const existing = await db.queryOne<{ id: number }>(
    'SELECT id FROM nm_users WHERE LOWER(email) = LOWER($1)',
    [d.email],
  )
  if (existing) {
    return c.json({ error: `Email "${d.email}" sudah terdaftar.` }, 409)
  }

  const role = await db.queryOne<RoleRow>('SELECT * FROM nm_roles WHERE id = $1', [d.role_id])
  if (!role) return c.json({ error: 'Role/VLAN tidak ditemukan.' }, 404)

  const autoGenerated = d.auto_generate_password || !d.password
  const finalPassword = autoGenerated ? generateSecurePassword(12) : d.password!
  const now = new Date().toISOString()

  const userId = await db.transaction(async (tx) => {
    const id = await insertReturningId(
      tx,
      `INSERT INTO nm_users
        (full_name, email, department, role_id, status, static_ip, last_ip, must_reset_password, password_updated_at, notes, created_at, updated_at)
       VALUES ($1, $2, $3, $4, 'active', $5, NULL, 0, $6, $7, $6, $6)`,
      [
        d.full_name,
        d.email,
        d.department,
        role.id,
        d.static_ip?.trim() || null,
        now,
        d.notes,
      ],
    )
    await syncUserToRadius(tx, {
      email: d.email,
      roleSlug: role.slug,
      status: 'active',
      staticIp: d.static_ip?.trim() || null,
      newPassword: finalPassword,
    })
    return id
  })

  return c.json(
    {
      user: {
        id: userId,
        fullName: d.full_name,
        email: d.email,
        department: d.department,
        roleId: role.id,
        roleName: role.name,
        vlanId: role.vlan_id,
        status: 'active',
      },
      generatedPassword: autoGenerated ? finalPassword : null,
      message: `User "${d.email}" berhasil ditambahkan ke ${role.name} (VLAN ${role.vlan_id}) & FreeRADIUS.`,
    },
    201,
  )
})

userRoutes.get('/:id/detail', async (c) => {
  const id = Number(c.req.param('id'))
  if (!Number.isInteger(id) || id <= 0) return c.json({ error: 'ID user tidak valid' }, 400)

  const range = c.req.query('range') || '24h'
  const cutoff = rangeToCutoffIso(range)
  const db = getDb()

  const user = await db.queryOne<
    UserRow & { role_name: string; role_slug: string; vlan_id: number; vlan_name: string; role_color: string; rate_limit_up: string; rate_limit_down: string; subnet_cidr: string }
  >(
    `SELECT u.*, r.name AS role_name, r.slug AS role_slug, r.vlan_id, r.vlan_name,
            r.color AS role_color, r.rate_limit_up, r.rate_limit_down, r.subnet_cidr
     FROM nm_users u
     JOIN nm_roles r ON r.id = u.role_id
     WHERE u.id = $1`,
    [id],
  )
  if (!user) return c.json({ error: 'User tidak ditemukan.' }, 404)

  const [
    trafficRange,
    trafficAll,
    onlineRow,
    latestBw,
    bwSeries,
    sessions,
    dnsSummary,
    recentDns,
    topDomains,
  ] = await Promise.all([
    db.queryOne<{ up_bytes: number; down_bytes: number; session_count: number }>(
      `SELECT COALESCE(SUM(acctinputoctets), 0) AS up_bytes,
              COALESCE(SUM(acctoutputoctets), 0) AS down_bytes,
              COUNT(*) AS session_count
       FROM radacct
       WHERE LOWER(username) = LOWER($1) AND (acctstarttime >= $2 OR acctstoptime IS NULL)`,
      [user.email, cutoff],
    ),
    db.queryOne<{ up_bytes: number; down_bytes: number }>(
      `SELECT COALESCE(SUM(acctinputoctets), 0) AS up_bytes,
              COALESCE(SUM(acctoutputoctets), 0) AS down_bytes
       FROM radacct WHERE LOWER(username) = LOWER($1)`,
      [user.email],
    ),
    db.queryOne<{ cnt: number; ip: string | null; mac: string | null }>(
      `SELECT COUNT(*) AS cnt, MAX(framedipaddress) AS ip, MAX(callingstationid) AS mac
       FROM radacct WHERE LOWER(username) = LOWER($1) AND acctstoptime IS NULL`,
      [user.email],
    ),
    db.queryOne<{ rx_bps: number; tx_bps: number; sampled_at: string }>(
      `SELECT rx_bps, tx_bps, sampled_at
       FROM nm_bandwidth_samples
       WHERE LOWER(username) = LOWER($1)
       ORDER BY sampled_at DESC
       LIMIT 1`,
      [user.email],
    ),
    db.query<{ sampled_at: string; rx_bps: number; tx_bps: number; total_upload_bytes: number; total_download_bytes: number }>(
      `SELECT sampled_at, rx_bps, tx_bps, total_upload_bytes, total_download_bytes
       FROM nm_bandwidth_samples
       WHERE LOWER(username) = LOWER($1) AND sampled_at >= $2
       ORDER BY sampled_at ASC`,
      [user.email, cutoff],
    ),
    db.query(
      `SELECT radacctid, acctsessionid, nasipaddress, nasportid, acctstarttime, acctupdatetime,
              acctstoptime, acctsessiontime, acctinputoctets, acctoutputoctets,
              callingstationid, framedipaddress, acctterminatecause
       FROM radacct
       WHERE LOWER(username) = LOWER($1)
       ORDER BY acctstarttime DESC
       LIMIT 30`,
      [user.email],
    ),
    db.queryOne<{ total: number; unique_domains: number }>(
      `SELECT COUNT(*) AS total,
              COUNT(DISTINCT domain) AS unique_domains
       FROM nm_dns_logs
       WHERE user_id = $1 AND status = 'allowed' AND queried_at >= $2`,
      [user.id, cutoff],
    ),
    db.query(
      `SELECT id, queried_at, client_ip, domain, query_type, elapsed_ms
       FROM nm_dns_logs
       WHERE user_id = $1 AND status = 'allowed' AND queried_at >= $2
       ORDER BY queried_at DESC
       LIMIT 100`,
      [user.id, cutoff],
    ),
    db.query<{ domain: string; hits: number }>(
      `SELECT domain, COUNT(*) AS hits
       FROM nm_dns_logs
       WHERE user_id = $1 AND status = 'allowed' AND queried_at >= $2
       GROUP BY domain
       ORDER BY hits DESC
       LIMIT 12`,
      [user.id, cutoff],
    ),
  ])

  const resolvedIp = normalizeIp(onlineRow?.ip) || (await lookupIpByMac(db, onlineRow?.mac))

  return c.json({
    range,
    user: {
      id: user.id,
      fullName: user.full_name,
      email: user.email,
      department: user.department,
      status: user.status,
      roleId: user.role_id,
      roleName: user.role_name,
      roleSlug: user.role_slug,
      vlanId: user.vlan_id,
      vlanName: user.vlan_name,
      roleColor: user.role_color,
      rateLimitUp: user.rate_limit_up,
      rateLimitDown: user.rate_limit_down,
      subnetCidr: user.subnet_cidr,
      staticIp: user.static_ip,
      lastIp: resolvedIp || user.last_ip,
      lastMac: onlineRow?.mac || null,
      online: toNumber(onlineRow?.cnt, 0) > 0,
      mustResetPassword: user.must_reset_password === 1,
      passwordUpdatedAt: user.password_updated_at,
      notes: user.notes,
      createdAt: user.created_at,
    },
    summary: {
      uploadBytes: toNumber(trafficRange?.up_bytes, 0),
      downloadBytes: toNumber(trafficRange?.down_bytes, 0),
      allTimeUploadBytes: toNumber(trafficAll?.up_bytes, 0),
      allTimeDownloadBytes: toNumber(trafficAll?.down_bytes, 0),
      sessionCount: toNumber(trafficRange?.session_count, 0),
      currentUploadBps: toNumber(latestBw?.rx_bps, 0),
      currentDownloadBps: toNumber(latestBw?.tx_bps, 0),
      totalDnsQueries: toNumber(dnsSummary?.total, 0),
      uniqueDnsDomains: toNumber(dnsSummary?.unique_domains, 0),
      blockedDnsQueries: 0,
    },
    bandwidthSeries: bwSeries.map((b) => ({
      timestamp: b.sampled_at,
      uploadBps: toNumber(b.rx_bps, 0),
      downloadBps: toNumber(b.tx_bps, 0),
      uploadBytes: toNumber(b.total_upload_bytes, 0),
      downloadBytes: toNumber(b.total_download_bytes, 0),
    })),
    sessions,
    recentDns,
    topDomains: topDomains.map((d) => ({
      domain: d.domain,
      hits: toNumber(d.hits, 0),
    })),
    topBlocked: [],
  })
})

userRoutes.put('/:id', async (c) => {
  const id = Number(c.req.param('id'))
  if (!Number.isInteger(id) || id <= 0) return c.json({ error: 'ID user tidak valid' }, 400)

  const body = await c.req.json().catch(() => null)
  const parsed = updateUserSchema.safeParse(body)
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message || 'Data pembaruan tidak valid' }, 400)
  }

  const db = getDb()
  const existing = await db.queryOne<UserRow>('SELECT * FROM nm_users WHERE id = $1', [id])
  if (!existing) return c.json({ error: 'User tidak ditemukan.' }, 404)

  const d = parsed.data
  const nextEmail = d.email ?? existing.email
  const nextRoleId = d.role_id ?? existing.role_id
  const nextStatus = d.status ?? existing.status
  const nextStaticIp = d.static_ip === undefined ? existing.static_ip : (d.static_ip?.trim() || null)

  if (nextEmail !== existing.email) {
    const dup = await db.queryOne<{ id: number }>(
      'SELECT id FROM nm_users WHERE LOWER(email) = LOWER($1) AND id <> $2',
      [nextEmail, id],
    )
    if (dup) return c.json({ error: `Email "${nextEmail}" sudah dipakai user lain.` }, 409)
  }

  const role = await db.queryOne<RoleRow>('SELECT * FROM nm_roles WHERE id = $1', [nextRoleId])
  if (!role) return c.json({ error: 'Role/VLAN tidak ditemukan.' }, 404)

  const now = new Date().toISOString()
  const roleChanged = nextRoleId !== existing.role_id
  const becameSuspended = nextStatus === 'suspended' && existing.status !== 'suspended'

  await db.transaction(async (tx) => {
    await tx.execute(
      `UPDATE nm_users
       SET full_name = $1, email = $2, department = $3, role_id = $4, status = $5,
           static_ip = $6, notes = $7, updated_at = $8
       WHERE id = $9`,
      [
        d.full_name ?? existing.full_name,
        nextEmail,
        d.department ?? existing.department,
        nextRoleId,
        nextStatus,
        nextStaticIp,
        d.notes ?? existing.notes,
        now,
        id,
      ],
    )
    await syncUserToRadius(tx, {
      email: nextEmail,
      previousEmail: existing.email,
      roleSlug: role.slug,
      status: nextStatus,
      staticIp: nextStaticIp,
    })
  })

  let coaResult = null
  if ((roleChanged || becameSuspended) && d.disconnect_on_change) {
    coaResult = await disconnectUserSessions(
      db,
      nextEmail,
      becameSuspended ? 'Admin-Suspend' : 'VLAN-Changed',
    )
  }

  return c.json({
    message: `User "${nextEmail}" berhasil diperbarui.`,
    coaResult,
  })
})

userRoutes.delete('/:id', async (c) => {
  const id = Number(c.req.param('id'))
  if (!Number.isInteger(id) || id <= 0) return c.json({ error: 'ID user tidak valid' }, 400)

  const db = getDb()
  const existing = await db.queryOne<UserRow>('SELECT * FROM nm_users WHERE id = $1', [id])
  if (!existing) return c.json({ error: 'User tidak ditemukan.' }, 404)

  await disconnectUserSessions(db, existing.email, 'User-Deleted')
  await db.transaction(async (tx) => {
    await removeUserFromRadius(tx, existing.email)
    await tx.execute('DELETE FROM nm_users WHERE id = $1', [id])
  })

  return c.json({ message: `User "${existing.email}" berhasil dihapus dari sistem dan FreeRADIUS.` })
})

userRoutes.post('/:id/reset-password', async (c) => {
  const id = Number(c.req.param('id'))
  if (!Number.isInteger(id) || id <= 0) return c.json({ error: 'ID user tidak valid' }, 400)

  const body = await c.req.json().catch(() => null)
  const parsed = singleResetSchema.safeParse(body)
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message || 'Parameter reset tidak valid' }, 400)
  }

  const d = parsed.data
  if (d.mode === 'manual' && !d.password) {
    return c.json({ error: 'Masukkan password baru untuk mode manual.' }, 400)
  }

  const db = getDb()
  const user = await db.queryOne<UserRow & { role_slug: string; role_name: string; vlan_id: number }>(
    `SELECT u.*, r.slug AS role_slug, r.name AS role_name, r.vlan_id
     FROM nm_users u JOIN nm_roles r ON r.id = u.role_id
     WHERE u.id = $1`,
    [id],
  )
  if (!user) return c.json({ error: 'User tidak ditemukan.' }, 404)

  const newPassword = d.mode === 'manual' ? d.password! : generateSecurePassword(12)
  const admin = c.get('admin')
  const now = new Date().toISOString()

  await db.transaction(async (tx) => {
    await syncUserToRadius(tx, {
      email: user.email,
      roleSlug: user.role_slug,
      status: user.status,
      staticIp: user.static_ip,
      newPassword,
    })
    await tx.execute(
      `UPDATE nm_users SET must_reset_password = 1, password_updated_at = $1, updated_at = $1 WHERE id = $2`,
      [now, id],
    )
    await tx.execute(
      `INSERT INTO nm_password_resets
        (batch_id, user_id, user_email, reset_by_admin_id, reset_by_email, reset_type, scope_label, coa_disconnected, created_at)
       VALUES (NULL, $1, $2, $3, $4, 'single', $5, $6, $7)`,
      [user.id, user.email, admin.id, admin.email, `Single: ${user.email}`, d.disconnectActive ? 1 : 0, now],
    )
  })

  const coaResult = d.disconnectActive
    ? await disconnectUserSessions(db, user.email, 'Password-Reset')
    : null

  return c.json({
    user: {
      id: user.id,
      fullName: user.full_name,
      email: user.email,
      roleName: user.role_name,
      vlanId: user.vlan_id,
    },
    newPassword,
    coaResult,
    message: `Password untuk "${user.email}" berhasil direset.`,
  })
})

const disconnectSchema = z.object({
  suspendUser: z.boolean().optional().default(false),
  forceLocalClose: z.boolean().optional().default(false),
  reason: z.string().trim().max(80).optional(),
})

userRoutes.post('/:id/disconnect', async (c) => {
  const id = Number(c.req.param('id'))
  if (!Number.isInteger(id) || id <= 0) return c.json({ error: 'ID user tidak valid' }, 400)

  const rawBody = await c.req.json().catch(() => ({}))
  const parsed = disconnectSchema.safeParse(rawBody || {})
  const opts = parsed.success ? parsed.data : { suspendUser: false, forceLocalClose: false, reason: undefined }

  const db = getDb()
  const user = await db.queryOne<UserRow & { role_slug: string }>(
    `SELECT u.*, r.slug AS role_slug
     FROM nm_users u
     JOIN nm_roles r ON r.id = u.role_id
     WHERE u.id = $1`,
    [id],
  )
  if (!user) return c.json({ error: 'User tidak ditemukan.' }, 404)

  let didSuspend = false
  if (opts.suspendUser && user.status !== 'suspended') {
    const now = new Date().toISOString()
    await db.transaction(async (tx) => {
      await tx.execute(
        `UPDATE nm_users SET status = 'suspended', updated_at = $1 WHERE id = $2`,
        [now, id],
      )
      await syncUserToRadius(tx, {
        email: user.email,
        roleSlug: user.role_slug,
        status: 'suspended',
        staticIp: user.static_ip,
      })
    })
    didSuspend = true
  }

  const coaResult = await disconnectUserSessions(
    db,
    user.email,
    opts.reason || (opts.suspendUser ? 'Admin-Suspend' : 'Admin-Disconnect'),
    { forceLocalClose: opts.forceLocalClose },
  )

  const suspended = didSuspend || user.status === 'suspended'
  let message: string
  if (coaResult.disconnected) {
    message = `Sesi "${user.email}" berhasil diputus di MikroTik (${coaResult.closedCount}/${coaResult.activeCount} sesi ditutup di DB${coaResult.flushedConnections > 0 ? `, ${coaResult.flushedConnections} koneksi di-flush` : ''})${suspended ? ' dan akun berstatus Suspended.' : '.'}`
  } else if (coaResult.activeCount === 0 && coaResult.apiAttempted === 0) {
    message = suspended
      ? `Akun "${user.email}" telah di-suspend, tidak ada sesi aktif di radacct.`
      : `User "${user.email}" tidak memiliki sesi aktif di radacct.`
  } else if (opts.forceLocalClose && coaResult.closedCount > 0) {
    message = `Catatan sesi "${user.email}" ditutup di DB lokal saja (${coaResult.closedCount}/${coaResult.activeCount}). Sesi di MikroTik BELUM terkonfirmasi putus.`
  } else {
    message = `GAGAL memastikan sesi "${user.email}" putus di MikroTik${didSuspend ? ' (akun sudah di-suspend di FreeRADIUS)' : ''}. Periksa konfigurasi CoA / REST API di menu Pengaturan.`
  }

  return c.json({
    disconnected: coaResult.disconnected,
    suspended,
    coaResult,
    message,
  })
})
