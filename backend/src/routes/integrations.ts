import crypto from 'node:crypto'
import { Hono } from 'hono'
import { getDb } from '../db/index.js'
import { backfillUnmappedDnsLogs } from '../services/adguard.js'
import { upsertDhcpLease } from '../services/mikrotik.js'
import { getRuntimeSettings } from '../services/settings.js'
import type { AppVariables } from '../types.js'

export const integrationRoutes = new Hono<{ Variables: AppVariables }>()

function verifySecret(provided: string, expected: string): boolean {
  if (!provided || !expected) return false
  const a = crypto.createHash('sha256').update(provided, 'utf8').digest()
  const b = crypto.createHash('sha256').update(expected, 'utf8').digest()
  return crypto.timingSafeEqual(a, b)
}

async function handleDhcpLease(input: {
  secret: string
  ip: string
  mac: string
  hostname: string
  server: string
  bound: string | number | boolean | undefined
}) {
  const db = getDb()
  const settings = await getRuntimeSettings(db)

  if (!verifySecret(input.secret, settings.mikrotikRadiusSecret)) {
    return { status: 401 as const, body: { ok: false, error: 'Secret webhook tidak valid.' } }
  }

  if (input.bound === '0' || input.bound === 0 || input.bound === false || input.bound === 'false') {
    return { status: 200 as const, body: { ok: true, ignored: true } }
  }

  const res = await upsertDhcpLease(db, {
    mac: input.mac,
    ip: input.ip,
    hostname: input.hostname,
    serverName: input.server,
    source: 'dhcp-script',
  })

  if (!res.ok || !res.ip || !res.mac) {
    return {
      status: 400 as const,
      body: { ok: false, error: 'Parameter IP atau MAC address tidak valid.' },
    }
  }

  const backfilledDns = await backfillUnmappedDnsLogs(db, res.ip)
  return {
    status: 200 as const,
    body: {
      ok: true,
      mac: res.mac,
      ip: res.ip,
      backfilledDns,
    },
  }
}

integrationRoutes.get('/mikrotik/dhcp-lease', async (c) => {
  const secret = c.req.header('x-netmonitor-secret') || c.req.query('secret') || ''
  const result = await handleDhcpLease({
    secret,
    ip: c.req.query('ip') || '',
    mac: c.req.query('mac') || '',
    hostname: c.req.query('host') || c.req.query('hostname') || '',
    server: c.req.query('server') || '',
    bound: c.req.query('bound'),
  })
  return c.json(result.body, result.status)
})

integrationRoutes.post('/mikrotik/dhcp-lease', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>
  const secret =
    c.req.header('x-netmonitor-secret') ||
    c.req.query('secret') ||
    (typeof body.secret === 'string' ? body.secret : '')

  const result = await handleDhcpLease({
    secret,
    ip: String(body.ip ?? c.req.query('ip') ?? ''),
    mac: String(body.mac ?? c.req.query('mac') ?? ''),
    hostname: String(body.host ?? body.hostname ?? c.req.query('host') ?? c.req.query('hostname') ?? ''),
    server: String(body.server ?? c.req.query('server') ?? ''),
    bound: (body.bound ?? c.req.query('bound')) as string | number | boolean | undefined,
  })
  return c.json(result.body, result.status)
})
