import { createMiddleware } from 'hono/factory'
import { verify } from 'hono/jwt'
import { env } from '../config.js'
import type { AppVariables } from '../types.js'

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
    c.set('admin', {
      id: Number(payload.sub),
      email: String(payload.email),
      name: String(payload.name || 'Admin IT'),
      role: String(payload.role || 'superadmin'),
    })
    await next()
  } catch {
    return c.json({ error: 'Sesi login kedaluwarsa atau token tidak valid.' }, 401)
  }
})
