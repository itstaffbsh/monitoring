import dotenv from 'dotenv'
import path from 'node:path'

dotenv.config({ path: path.resolve(process.cwd(), '../.env') })
dotenv.config()

export const env = {
  port: Number(process.env.PORT || 4000),
  dbDriver: (process.env.DB_DRIVER || 'sqlite').toLowerCase() === 'postgres' ? 'postgres' : 'sqlite',
  sqlitePath: process.env.SQLITE_PATH || './data/netmonitor.sqlite',
  databaseUrl: process.env.DATABASE_URL || 'postgres://radius:changeme@localhost:5432/radius',
  jwtSecret: process.env.JWT_SECRET || 'dev-netmonitor-secret-please-change-in-production',
  corsOrigin: process.env.CORS_ORIGIN || 'http://localhost:3000',
  defaultAdminEmail: process.env.DEFAULT_ADMIN_EMAIL || 'admin@company.local',
  defaultAdminPassword: process.env.DEFAULT_ADMIN_PASSWORD || 'Admin@NetMonitor2026!',
  demoMode: (process.env.DEMO_MODE || 'false').toLowerCase() === 'true',
  adguardUrl: process.env.ADGUARD_URL || 'http://localhost:8080',
  adguardUsername: process.env.ADGUARD_USERNAME || 'admin',
  adguardPassword: process.env.ADGUARD_PASSWORD || '',
  adguardSyncIntervalSec: Math.max(10, Number(process.env.ADGUARD_SYNC_INTERVAL_SEC || 30)),
  mikrotikCoaEnabled: (process.env.MIKROTIK_COA_ENABLED || 'false').toLowerCase() === 'true',
  mikrotikNasIp: process.env.MIKROTIK_NAS_IP || '10.71.32.1',
  mikrotikRadiusSecret: process.env.MIKROTIK_RADIUS_SECRET || 'ChangeMeRadiusSecret',
  mikrotikCoaPort: Number(process.env.MIKROTIK_COA_PORT || 3799),
  mikrotikApiEnabled: (process.env.MIKROTIK_API_ENABLED || 'false').toLowerCase() === 'true',
  mikrotikApiUrl: process.env.MIKROTIK_API_URL || '',
  mikrotikApiUsername: process.env.MIKROTIK_API_USERNAME || 'netmonitor',
  mikrotikApiPassword: process.env.MIKROTIK_API_PASSWORD || '',
  mikrotikApiInsecureTls: (process.env.MIKROTIK_API_INSECURE_TLS || 'true').toLowerCase() !== 'false',
} as const
