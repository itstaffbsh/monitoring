import { Hono } from 'hono'
import { z } from 'zod'
import { env } from '../config.js'
import { getDb } from '../db/index.js'
import { getAdGuardStatus } from '../services/adguard.js'
import { demoTrafficTick } from '../services/bandwidth.js'
import { sendCoaDisconnect } from '../services/radius.js'
import { getRuntimeSettings, setSetting } from '../services/settings.js'
import type { AppVariables } from '../types.js'

const updateSettingsSchema = z.object({
  adguardUrl: z.string().trim().url('Format URL AdGuard tidak valid').optional(),
  adguardUsername: z.string().trim().max(80).optional(),
  adguardPassword: z.string().max(120).optional(),
  adguardSyncIntervalSec: z.coerce.number().int().min(10).max(600).optional(),
  mikrotikCoaEnabled: z.boolean().optional(),
  mikrotikNasIp: z.string().trim().min(7).max(45).optional(),
  mikrotikRadiusSecret: z.string().max(120).optional(),
  mikrotikCoaPort: z.coerce.number().int().min(1).max(65535).optional(),
})

export const settingsRoutes = new Hono<{ Variables: AppVariables }>()

settingsRoutes.get('/', async (c) => {
  const db = getDb()
  const s = await getRuntimeSettings(db)
  return c.json({
    settings: {
      adguardUrl: s.adguardUrl,
      adguardUsername: s.adguardUsername,
      hasAdguardPassword: Boolean(s.adguardPassword),
      adguardSyncIntervalSec: s.adguardSyncIntervalSec,
      mikrotikCoaEnabled: s.mikrotikCoaEnabled,
      mikrotikNasIp: s.mikrotikNasIp,
      hasRadiusSecret: Boolean(s.mikrotikRadiusSecret),
      mikrotikCoaPort: s.mikrotikCoaPort,
      demoMode: env.demoMode,
      dbDriver: env.dbDriver,
    },
  })
})

settingsRoutes.put('/', async (c) => {
  const body = await c.req.json().catch(() => null)
  const parsed = updateSettingsSchema.safeParse(body)
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message || 'Pengaturan tidak valid' }, 400)
  }

  const db = getDb()
  const d = parsed.data

  if (d.adguardUrl !== undefined) await setSetting(db, 'adguard_url', d.adguardUrl)
  if (d.adguardUsername !== undefined) await setSetting(db, 'adguard_username', d.adguardUsername)
  if (d.adguardPassword !== undefined && d.adguardPassword !== '') {
    await setSetting(db, 'adguard_password', d.adguardPassword)
  }
  if (d.adguardSyncIntervalSec !== undefined) {
    await setSetting(db, 'adguard_sync_interval_sec', String(d.adguardSyncIntervalSec))
  }
  if (d.mikrotikCoaEnabled !== undefined) {
    await setSetting(db, 'mikrotik_coa_enabled', String(d.mikrotikCoaEnabled))
  }
  if (d.mikrotikNasIp !== undefined) await setSetting(db, 'mikrotik_nas_ip', d.mikrotikNasIp)
  if (d.mikrotikRadiusSecret !== undefined && d.mikrotikRadiusSecret !== '') {
    await setSetting(db, 'mikrotik_radius_secret', d.mikrotikRadiusSecret)
  }
  if (d.mikrotikCoaPort !== undefined) {
    await setSetting(db, 'mikrotik_coa_port', String(d.mikrotikCoaPort))
  }

  return c.json({ message: 'Pengaturan berhasil disimpan.' })
})

settingsRoutes.post('/test-adguard', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as {
    adguardUrl?: string
    adguardUsername?: string
    adguardPassword?: string
  }
  const db = getDb()
  const result = await getAdGuardStatus(db, {
    url: body.adguardUrl || undefined,
    username: body.adguardUsername || undefined,
    password: body.adguardPassword || undefined,
  })
  return c.json(result, result.connected ? 200 : 502)
})

settingsRoutes.post('/test-coa', async (c) => {
  const db = getDb()
  const settings = await getRuntimeSettings(db)
  if (env.demoMode && !settings.mikrotikCoaEnabled) {
    return c.json({
      sent: false,
      ack: false,
      message: 'DEMO_MODE aktif dan CoA belum diaktifkan. Aktifkan toggle CoA setelah terhubung ke MikroTik RB3011.',
    })
  }
  const result = await sendCoaDisconnect({
    nasIp: settings.mikrotikNasIp,
    secret: settings.mikrotikRadiusSecret,
    port: settings.mikrotikCoaPort,
    username: '__netmonitor_coa_probe__',
    timeoutMs: 2500,
  })
  return c.json({
    ...result,
    note:
      result.code === 42
        ? 'Berhasil! MikroTik merespons Disconnect-NAK artinya UDP 3799 & RADIUS secret cocok.'
        : result.message,
  })
})

settingsRoutes.post('/demo-tick', async (c) => {
  if (!env.demoMode) {
    return c.json({ error: 'Simulasi demo hanya tersedia saat DEMO_MODE=true.' }, 400)
  }
  const db = getDb()
  const res = await demoTrafficTick(db)
  return c.json({
    ...res,
    message: `[DEMO] ${res.sessionsUpdated} sesi diperbarui & ${res.dnsAdded} log DNS baru ditambahkan.`,
  })
})
