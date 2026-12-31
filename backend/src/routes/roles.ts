import { Hono } from 'hono'
import { z } from 'zod'
import { getDb, insertReturningId } from '../db/index.js'
import { buildRoleRadiusAttributes, removeRoleFromRadius, syncRoleToRadius } from '../services/radius.js'
import { toNumber, type AppVariables, type RoleRow } from '../types.js'

const roleSchema = z.object({
  name: z.string().trim().min(2, 'Nama role minimal 2 karakter').max(80),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9-]+$/, 'Slug hanya boleh huruf kecil, angka, dan tanda hubung (-)')
    .min(2)
    .max(40),
  vlan_id: z.coerce.number().int().min(1, 'VLAN ID minimal 1').max(4094, 'VLAN ID maksimal 4094'),
  vlan_name: z.string().trim().max(60).optional().default(''),
  subnet_cidr: z.string().trim().max(40).optional().default(''),
  rate_limit_up: z.string().trim().max(20).optional().default(''),
  rate_limit_down: z.string().trim().max(20).optional().default(''),
  mikrotik_address_list: z.string().trim().max(60).optional().default(''),
  mikrotik_ip_pool: z
    .string()
    .trim()
    .max(60)
    .regex(/^[a-zA-Z0-9._-]*$/, 'Nama IP Pool hanya boleh huruf, angka, titik, underscore, atau tanda hubung (-)')
    .optional()
    .default(''),
  interim_interval: z.coerce.number().int().min(30).max(3600).optional().default(60),
  session_timeout: z.coerce.number().int().min(0).max(604800).optional().default(0),
  color: z.string().trim().regex(/^#[0-9a-fA-F]{6}$/).optional().default('#6366f1'),
  description: z.string().trim().max(300).optional().default(''),
  disable_ip_pool: z.boolean().optional().default(false),
})

function resolveRoleNetworkFields(d: z.infer<typeof roleSchema>) {
  const vlanName = d.vlan_name || `VLAN${d.vlan_id}-${d.slug.toUpperCase()}`
  const addressList = d.mikrotik_address_list || `vlan-${d.slug}`
  const ipPool = d.disable_ip_pool ? '' : (d.mikrotik_ip_pool || `pool-vlan${d.vlan_id}`)
  return { vlanName, addressList, ipPool }
}

export const roleRoutes = new Hono<{ Variables: AppVariables }>()

roleRoutes.get('/', async (c) => {
  const db = getDb()
  const [roles, userCounts, onlineCounts] = await Promise.all([
    db.query<RoleRow>('SELECT * FROM nm_roles ORDER BY vlan_id ASC, name ASC'),
    db.query<{ role_id: number; cnt: number }>('SELECT role_id, COUNT(*) AS cnt FROM nm_users GROUP BY role_id'),
    db.query<{ role_id: number; cnt: number }>(
      `SELECT u.role_id, COUNT(*) AS cnt
       FROM radacct a
       JOIN nm_users u ON LOWER(u.email) = LOWER(a.username)
       WHERE a.acctstoptime IS NULL
       GROUP BY u.role_id`,
    ),
  ])

  const userCountMap = new Map(userCounts.map((r) => [toNumber(r.role_id), toNumber(r.cnt)]))
  const onlineCountMap = new Map(onlineCounts.map((r) => [toNumber(r.role_id), toNumber(r.cnt)]))

  const data = roles.map((r) => ({
    ...r,
    userCount: userCountMap.get(r.id) ?? 0,
    onlineCount: onlineCountMap.get(r.id) ?? 0,
    radiusAttributes: buildRoleRadiusAttributes(r),
  }))

  return c.json({ roles: data })
})

roleRoutes.post('/', async (c) => {
  const body = await c.req.json().catch(() => null)
  const parsed = roleSchema.safeParse(body)
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message || 'Data role tidak valid' }, 400)
  }

  const db = getDb()
  const d = parsed.data
  const dup = await db.queryOne<{ id: number }>(
    'SELECT id FROM nm_roles WHERE LOWER(name) = LOWER($1) OR slug = $2',
    [d.name, d.slug],
  )
  if (dup) {
    return c.json({ error: 'Nama role atau slug sudah digunakan.' }, 409)
  }

  const now = new Date().toISOString()
  const { vlanName, addressList, ipPool } = resolveRoleNetworkFields(d)

  const createdId = await db.transaction(async (tx) => {
    const id = await insertReturningId(
      tx,
      `INSERT INTO nm_roles
        (name, slug, vlan_id, vlan_name, subnet_cidr, rate_limit_up, rate_limit_down, mikrotik_address_list, mikrotik_ip_pool, interim_interval, session_timeout, color, description, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $14)`,
      [
        d.name,
        d.slug,
        d.vlan_id,
        vlanName,
        d.subnet_cidr,
        d.rate_limit_up,
        d.rate_limit_down,
        addressList,
        ipPool,
        d.interim_interval,
        d.session_timeout,
        d.color,
        d.description,
        now,
      ],
    )
    await syncRoleToRadius(tx, {
      ...d,
      mikrotik_address_list: addressList,
      mikrotik_ip_pool: ipPool,
    })
    return id
  })

  const role = await db.queryOne<RoleRow>('SELECT * FROM nm_roles WHERE id = $1', [createdId])
  return c.json(
    {
      role: role ? { ...role, radiusAttributes: buildRoleRadiusAttributes(role) } : null,
      message: 'Role & VLAN berhasil dibuat dan disinkronkan ke FreeRADIUS.',
    },
    201,
  )
})

roleRoutes.put('/:id', async (c) => {
  const id = Number(c.req.param('id'))
  if (!Number.isInteger(id) || id <= 0) return c.json({ error: 'ID role tidak valid' }, 400)

  const body = await c.req.json().catch(() => null)
  const parsed = roleSchema.safeParse(body)
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message || 'Data role tidak valid' }, 400)
  }

  const db = getDb()
  const existing = await db.queryOne<RoleRow>('SELECT * FROM nm_roles WHERE id = $1', [id])
  if (!existing) return c.json({ error: 'Role tidak ditemukan.' }, 404)

  const d = parsed.data
  const dup = await db.queryOne<{ id: number }>(
    'SELECT id FROM nm_roles WHERE (LOWER(name) = LOWER($1) OR slug = $2) AND id <> $3',
    [d.name, d.slug, id],
  )
  if (dup) {
    return c.json({ error: 'Nama role atau slug sudah digunakan oleh role lain.' }, 409)
  }

  const now = new Date().toISOString()
  const { vlanName, addressList, ipPool } = resolveRoleNetworkFields(d)

  await db.transaction(async (tx) => {
    await tx.execute(
      `UPDATE nm_roles
       SET name = $1, slug = $2, vlan_id = $3, vlan_name = $4, subnet_cidr = $5,
           rate_limit_up = $6, rate_limit_down = $7, mikrotik_address_list = $8,
           mikrotik_ip_pool = $9, interim_interval = $10, session_timeout = $11,
           color = $12, description = $13, updated_at = $14
       WHERE id = $15`,
      [
        d.name,
        d.slug,
        d.vlan_id,
        vlanName,
        d.subnet_cidr,
        d.rate_limit_up,
        d.rate_limit_down,
        addressList,
        ipPool,
        d.interim_interval,
        d.session_timeout,
        d.color,
        d.description,
        now,
        id,
      ],
    )
    await syncRoleToRadius(
      tx,
      {
        ...d,
        mikrotik_address_list: addressList,
        mikrotik_ip_pool: ipPool,
      },
      existing.slug,
    )
  })

  const updated = await db.queryOne<RoleRow>('SELECT * FROM nm_roles WHERE id = $1', [id])
  return c.json({
    role: updated ? { ...updated, radiusAttributes: buildRoleRadiusAttributes(updated) } : null,
    message: 'Role & VLAN berhasil diperbarui dan disinkronkan ke FreeRADIUS.',
  })
})

roleRoutes.delete('/:id', async (c) => {
  const id = Number(c.req.param('id'))
  if (!Number.isInteger(id) || id <= 0) return c.json({ error: 'ID role tidak valid' }, 400)

  const db = getDb()
  const existing = await db.queryOne<RoleRow>('SELECT * FROM nm_roles WHERE id = $1', [id])
  if (!existing) return c.json({ error: 'Role tidak ditemukan.' }, 404)

  const userCount = await db.queryOne<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM nm_users WHERE role_id = $1', [id])
  if (toNumber(userCount?.cnt, 0) > 0) {
    return c.json(
      {
        error: `Role "${existing.name}" masih memiliki ${userCount?.cnt} user. Pindahkan user ke role lain terlebih dahulu.`,
      },
      409,
    )
  }

  await db.transaction(async (tx) => {
    await removeRoleFromRadius(tx, existing.slug)
    await tx.execute('DELETE FROM nm_roles WHERE id = $1', [id])
  })

  return c.json({ message: `Role "${existing.name}" berhasil dihapus.` })
})
