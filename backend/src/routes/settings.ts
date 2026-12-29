import { Hono } from 'hono'
import { z } from 'zod'
import { env } from '../config.js'
import { getDb } from '../db/index.js'
import { backfillUnmappedDnsLogs, getAdGuardStatus } from '../services/adguard.js'
import { demoTrafficTick } from '../services/bandwidth.js'
import { syncMikrotikLeases, testMikrotikApi, diagnoseMikrotikSetup } from '../services/mikrotik.js'
import { sendCoaDisconnect, syncRoleToRadius } from '../services/radius.js'
import { getRuntimeSettings, setSetting } from '../services/settings.js'
import type { AppVariables, RoleRow } from '../types.js'

const updateSettingsSchema = z.object({
  adguardUrl: z.string().trim().url('Format URL AdGuard tidak valid').optional(),
  adguardUsername: z.string().trim().max(80).optional(),
  adguardPassword: z.string().max(120).optional(),
  adguardSyncIntervalSec: z.coerce.number().int().min(10).max(600).optional(),
  mikrotikCoaEnabled: z.boolean().optional(),
  mikrotikNasIp: z.string().trim().min(7).max(45).optional(),
  mikrotikRadiusSecret: z.string().max(120).optional(),
  mikrotikCoaPort: z.coerce.number().int().min(1).max(65535).optional(),
  mikrotikApiEnabled: z.boolean().optional(),
  mikrotikApiUrl: z.string().trim().url('Format URL MikroTik REST API tidak valid').optional().or(z.literal('')),
  mikrotikApiUsername: z.string().trim().max(80).optional(),
  mikrotikApiPassword: z.string().max(120).optional(),
  mikrotikApiInsecureTls: z.boolean().optional(),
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
      mikrotikApiEnabled: s.mikrotikApiEnabled,
      mikrotikApiUrl: s.mikrotikApiUrl,
      mikrotikApiUsername: s.mikrotikApiUsername,
      hasMikrotikApiPassword: Boolean(s.mikrotikApiPassword),
      mikrotikApiInsecureTls: s.mikrotikApiInsecureTls,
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
  if (d.mikrotikApiEnabled !== undefined) {
    await setSetting(db, 'mikrotik_api_enabled', String(d.mikrotikApiEnabled))
  }
  if (d.mikrotikApiUrl !== undefined) {
    await setSetting(db, 'mikrotik_api_url', d.mikrotikApiUrl)
  }
  if (d.mikrotikApiUsername !== undefined) {
    await setSetting(db, 'mikrotik_api_username', d.mikrotikApiUsername)
  }
  if (d.mikrotikApiPassword !== undefined && d.mikrotikApiPassword !== '') {
    await setSetting(db, 'mikrotik_api_password', d.mikrotikApiPassword)
  }
  if (d.mikrotikApiInsecureTls !== undefined) {
    await setSetting(db, 'mikrotik_api_insecure_tls', String(d.mikrotikApiInsecureTls))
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

settingsRoutes.post('/test-mikrotik', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as {
    mikrotikApiUrl?: string
    mikrotikApiUsername?: string
    mikrotikApiPassword?: string
    mikrotikApiInsecureTls?: boolean
  }
  const db = getDb()
  const result = await testMikrotikApi(db, {
    url: body.mikrotikApiUrl || undefined,
    username: body.mikrotikApiUsername || undefined,
    password: body.mikrotikApiPassword || undefined,
    insecureTls: body.mikrotikApiInsecureTls,
  })
  return c.json(result, result.connected ? 200 : 502)
})

settingsRoutes.post('/sync-mikrotik-leases', async (c) => {
  const db = getDb()
  const leaseRes = await syncMikrotikLeases(db, true)
  const backfilledDns = await backfillUnmappedDnsLogs(db)
  if (leaseRes.error && leaseRes.synced === 0) {
    return c.json({ ...leaseRes, backfilledDns, message: `Sinkronisasi MikroTik gagal: ${leaseRes.error}` }, 502)
  }
  return c.json({
    ...leaseRes,
    backfilledDns,
    message: `Sinkronisasi selesai: ${leaseRes.dhcpCount} lease DHCP & ${leaseRes.arpCount} ARP tersimpan, ${backfilledDns} log DNS lama berhasil dipetakan.${leaseRes.error ? ` (Catatan: ${leaseRes.error})` : ''}`,
  })
})

settingsRoutes.post('/diagnose-mikrotik', async (c) => {
  const db = getDb()
  const result = await diagnoseMikrotikSetup(db)
  return c.json(result, result.connected ? 200 : 502)
})

settingsRoutes.post('/diagnose-dot1x', async (c) => {
  const db = getDb()
  const result = await diagnoseMikrotikSetup(db)
  return c.json(result, result.connected ? 200 : 502)
})

settingsRoutes.post('/resync-radius-roles', async (c) => {
  const db = getDb()
  const roles = await db.query<RoleRow>('SELECT * FROM nm_roles ORDER BY vlan_id ASC, name ASC')
  await db.transaction(async (tx) => {
    for (const role of roles) {
      await syncRoleToRadius(tx, role)
    }
  })
  return c.json({
    syncedRoles: roles.length,
    message: `Berhasil menyinkronkan ulang ${roles.length} Role ke tabel FreeRADIUS radgroupreply.`,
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
