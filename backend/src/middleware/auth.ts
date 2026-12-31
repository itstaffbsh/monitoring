import { createMiddleware } from 'hono/factory'
import { verify } from 'hono/jwt'
import { env } from '../config.js'
import { getDb } from '../db/index.js'
import type { AdminRow, AppVariables } from '../types.js'

export const requireAuth = createMiddleware<{ Variables: AppVariables }>(async (c, next) => {
  const authHeader = c.req.header('Authorization')
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return c.json({ error: 'Token autentikasi tidak ditemukan. Silakan login kembali.' }, 401)
  }

  const token = authHeader.slice(7).trim()
  try {
    const payload = (await verify(token, env.jwtSecret, 'HS256')) as {
      sub?: number
      email?: string
      name?: string
      role?: string
    }
    if (!payload.sub || !payload.email) {
      return c.json({ error: 'Token tidak valid.' }, 401)
    }

    const db = getDb()
    const row = await db.queryOne<Pick<AdminRow, 'id' | 'email' | 'name' | 'role'>>(
      'SELECT id, email, name, role FROM nm_admins WHERE id = $1',
      [Number(payload.sub)],
    )
    if (!row) {
      return c.json({ error: 'Akun admin tidak ditemukan atau telah dihapus. Silakan login kembali.' }, 401)
    }

    c.set('admin', {
      id: Number(row.id),
      email: row.email,
      name: row.name,
      role: row.role || 'superadmin',
    })
    await next()
  } catch {
    return c.json({ error: 'Sesi login kedaluwarsa atau token tidak valid.' }, 401)
  }
})

export const requireSuperAdmin = createMiddleware<{ Variables: AppVariables }>(async (c, next) => {
  const admin = c.get('admin')
  if (!admin || admin.role !== 'superadmin') {
    return c.json({ error: 'Akses ditolak. Hanya Super Admin yang dapat mengelola akun admin dashboard.' }, 403)
  }
  await next()
})

export const requireWriteAccess = createMiddleware<{ Variables: AppVariables }>(async (c, next) => {
  const method = c.req.method.toUpperCase()
  if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') {
    if (c.get('admin')?.role === 'viewer') {
      return c.json({ error: 'Akun Viewer hanya memiliki akses lihat (read-only).' }, 403)
    }
  }
  await next()
})
