import { serve } from '@hono/node-server'
import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { logger } from 'hono/logger'
import { env } from './config.js'
import { closeDb, getDb } from './db/index.js'
import { initSchema } from './db/schema.js'
import { seedDatabase } from './db/seed.js'
import { requireAuth, requireSuperAdmin, requireWriteAccess } from './middleware/auth.js'
import { adminRoutes } from './routes/admins.js'
import { authRoutes } from './routes/auth.js'
import { dashboardRoutes } from './routes/dashboard.js'
import { integrationRoutes } from './routes/integrations.js'
import { logRoutes } from './routes/logs.js'
import { roleRoutes } from './routes/roles.js'
import { settingsRoutes } from './routes/settings.js'
import { userRoutes } from './routes/users.js'
import { syncAdGuardQueryLogs } from './services/adguard.js'
import { demoTrafficTick, sampleBandwidth } from './services/bandwidth.js'
import { syncMikrotikLeases } from './services/mikrotik.js'
import { getRuntimeSettings } from './services/settings.js'
import type { AppVariables } from './types.js'

const app = new Hono<{ Variables: AppVariables }>()

app.use('*', logger())

const allowedOrigins = env.corsOrigin
  .split(',')
  .map((o) => o.trim())
  .filter(Boolean)

app.use(
  '/api/*',
  cors({
    origin: (origin) => {
      if (!origin) return allowedOrigins[0] || '*'
      if (allowedOrigins.includes('*') || allowedOrigins.includes(origin)) return origin
      return allowedOrigins[0] || '*'
    },
    allowHeaders: ['Content-Type', 'Authorization'],
    allowMethods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
    exposeHeaders: ['Content-Disposition'],
  }),
)

app.onError((err, c) => {
  console.error('[api-error]', err)
  return c.json({ error: 'Terjadi kesalahan internal server.' }, 500)
})

app.get('/api/health', (c) => {
  return c.json({
    status: 'ok',
    dbDriver: env.dbDriver,
    demoMode: env.demoMode,
    timestamp: new Date().toISOString(),
  })
})

app.route('/api/auth', authRoutes)
app.route('/api/integrations', integrationRoutes)

// Proteksi semua route monitoring & manajemen dengan JWT (+ RBAC write guard & superadmin guard)
app.use('/api/dashboard/*', requireAuth)
app.use('/api/roles', requireAuth, requireWriteAccess)
app.use('/api/roles/*', requireAuth, requireWriteAccess)
app.use('/api/users', requireAuth, requireWriteAccess)
app.use('/api/users/*', requireAuth, requireWriteAccess)
app.use('/api/logs/*', requireAuth, requireWriteAccess)
app.use('/api/settings', requireAuth, requireWriteAccess)
app.use('/api/settings/*', requireAuth, requireWriteAccess)
app.use('/api/admins', requireAuth, requireSuperAdmin)
app.use('/api/admins/*', requireAuth, requireSuperAdmin)

app.route('/api/dashboard', dashboardRoutes)
app.route('/api/roles', roleRoutes)
app.route('/api/users', userRoutes)
app.route('/api/logs', logRoutes)
app.route('/api/settings', settingsRoutes)
app.route('/api/admins', adminRoutes)

async function main() {
  const db = getDb()
  await initSchema(db)
  await seedDatabase(db)

  let server: ReturnType<typeof serve> | null = null
  let stopped = false
  let syncTimer: NodeJS.Timeout | null = null
  const timers: NodeJS.Timeout[] = []

  // Worker dinamis sinkronisasi MikroTik DHCP/ARP (throttled) & AdGuard querylog (hanya mode produksi)
  if (!env.demoMode) {
    let lastLeaseSyncMs = 0
    const LEASE_SYNC_INTERVAL_MS = 5 * 60_000

    const runSyncCycle = async () => {
      if (stopped) return
      let nextIntervalSec = env.adguardSyncIntervalSec
      try {
        const settings = await getRuntimeSettings(db)
        nextIntervalSec = Math.max(10, settings.adguardSyncIntervalSec)

        if (settings.mikrotikApiEnabled) {
          const nowMs = Date.now()
          const dueByInterval = nowMs - lastLeaseSyncMs >= LEASE_SYNC_INTERVAL_MS
          let missingFramedIp = false
          if (!dueByInterval) {
            const missingRow = await db.queryOne<{ hit: number }>(
              `SELECT 1 AS hit
               FROM radacct
               WHERE acctstoptime IS NULL
                 AND (framedipaddress IS NULL OR framedipaddress = '' OR framedipaddress = '0.0.0.0')
               LIMIT 1`,
            )
            missingFramedIp = Boolean(missingRow)
          }
          if (dueByInterval || missingFramedIp) {
            const leaseRes = await syncMikrotikLeases(db)
            lastLeaseSyncMs = nowMs
            if (leaseRes.error) {
              console.warn('[worker:mikrotik]', leaseRes.error)
            }
          }
        }

        const dnsRes = await syncAdGuardQueryLogs(db, 300)
        if (dnsRes.error) {
          console.warn('[worker:adguard]', dnsRes.error)
        }
      } catch (err) {
        console.warn('[worker:sync]', err instanceof Error ? err.message : err)
      } finally {
        if (!stopped) {
          syncTimer = setTimeout(runSyncCycle, nextIntervalSec * 1000)
        }
      }
    }

    syncTimer = setTimeout(runSyncCycle, 3_000)
  }

  // Worker sampling bandwidth per 60 detik (di DEMO_MODE juga menaikkan counter simulasi)
  timers.push(
    setInterval(() => {
      const task = env.demoMode ? demoTrafficTick(db) : sampleBandwidth(db)
      task.catch((err) => {
        console.warn('[worker:bandwidth]', err instanceof Error ? err.message : err)
      })
    }, 60_000),
  )

  server = serve(
    {
      fetch: app.fetch,
      port: env.port,
    },
    (info) => {
      console.log(
        `[NetMonitor API] Running on http://localhost:${info.port} (DB=${env.dbDriver}, DEMO_MODE=${env.demoMode})`,
      )
    },
  )

  const shutdown = async () => {
    console.log('\n[NetMonitor API] Shutting down...')
    stopped = true
    if (syncTimer) clearTimeout(syncTimer)
    for (const t of timers) clearInterval(t)
    server?.close()
    await closeDb()
    process.exit(0)
  }

  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)
}

main().catch((err) => {
  console.error('[startup-error]', err)
  process.exit(1)
})
