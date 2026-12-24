import { Hono } from 'hono'
import { sign } from 'hono/jwt'
import { z } from 'zod'
import { env } from '../config.js'
import { getDb } from '../db/index.js'
import { requireAuth } from '../middleware/auth.js'
import { hashPassword, verifyPassword } from '../services/crypto.js'
import type { AdminRow, AppVariables } from '../types.js'

const loginSchema = z.object({
  email: z.string().email('Format email tidak valid'),
  password: z.string().min(1, 'Password wajib diisi'),
})

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'Password saat ini wajib diisi'),
  newPassword: z.string().min(8, 'Password baru minimal 8 karakter'),
})

export const authRoutes = new Hono<{ Variables: AppVariables }>()

authRoutes.post('/login', async (c) => {
  const body = await c.req.json().catch(() => null)
  const parsed = loginSchema.safeParse(body)
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message || 'Input login tidak valid' }, 400)
  }

  const db = getDb()
  const admin = await db.queryOne<AdminRow>(
    'SELECT * FROM nm_admins WHERE LOWER(email) = LOWER($1)',
    [parsed.data.email.trim()],
  )

  if (!admin || !verifyPassword(parsed.data.password, admin.password_hash)) {
    return c.json({ error: 'Email atau password salah.' }, 401)
  }

  const exp = Math.floor(Date.now() / 1000) + 60 * 60 * 24 // 24 jam
  const token = await sign(
    {
      sub: admin.id,
      email: admin.email,
      name: admin.name,
      role: admin.role,
      exp,
    },
    env.jwtSecret,
    'HS256',
  )

  return c.json({
    token,
    admin: {
      id: admin.id,
      email: admin.email,
      name: admin.name,
      role: admin.role,
    },
  })
})

authRoutes.get('/me', requireAuth, async (c) => {
  return c.json({ admin: c.get('admin') })
})

authRoutes.post('/change-password', requireAuth, async (c) => {
  const body = await c.req.json().catch(() => null)
  const parsed = changePasswordSchema.safeParse(body)
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message || 'Input tidak valid' }, 400)
  }

  const currentAdmin = c.get('admin')
  const db = getDb()
  const admin = await db.queryOne<AdminRow>('SELECT * FROM nm_admins WHERE id = $1', [currentAdmin.id])
  if (!admin || !verifyPassword(parsed.data.currentPassword, admin.password_hash)) {
    return c.json({ error: 'Password saat ini salah.' }, 400)
  }

  const now = new Date().toISOString()
  await db.execute(
    'UPDATE nm_admins SET password_hash = $1, updated_at = $2 WHERE id = $3',
    [hashPassword(parsed.data.newPassword), now, admin.id],
  )

  return c.json({ message: 'Password admin berhasil diperbarui.' })
})
