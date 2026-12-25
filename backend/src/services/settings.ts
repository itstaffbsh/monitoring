import { env } from '../config.js'
import type { DbClient } from '../db/index.js'

export interface RuntimeSettings {
  adguardUrl: string
  adguardUsername: string
  adguardPassword: string
  adguardSyncIntervalSec: number
  mikrotikCoaEnabled: boolean
  mikrotikNasIp: string
  mikrotikRadiusSecret: string
  mikrotikCoaPort: number
  mikrotikApiEnabled: boolean
  mikrotikApiUrl: string
  mikrotikApiUsername: string
  mikrotikApiPassword: string
  mikrotikApiInsecureTls: boolean
}

const SETTING_DEFAULTS: Record<string, string> = {
  adguard_url: env.adguardUrl,
  adguard_username: env.adguardUsername,
  adguard_password: env.adguardPassword,
  adguard_sync_interval_sec: String(env.adguardSyncIntervalSec),
  mikrotik_coa_enabled: String(env.mikrotikCoaEnabled),
  mikrotik_nas_ip: env.mikrotikNasIp,
  mikrotik_radius_secret: env.mikrotikRadiusSecret,
  mikrotik_coa_port: String(env.mikrotikCoaPort),
  mikrotik_api_enabled: String(env.mikrotikApiEnabled),
  mikrotik_api_url: env.mikrotikApiUrl,
  mikrotik_api_username: env.mikrotikApiUsername,
  mikrotik_api_password: env.mikrotikApiPassword,
  mikrotik_api_insecure_tls: String(env.mikrotikApiInsecureTls),
}

export async function ensureDefaultSettings(db: DbClient): Promise<void> {
  const now = new Date().toISOString()
  for (const [key, value] of Object.entries(SETTING_DEFAULTS)) {
    await db.execute(
      `INSERT INTO nm_settings (key, value, updated_at)
       VALUES ($1, $2, $3)
       ON CONFLICT (key) DO NOTHING`,
      [key, value, now],
    )
  }
}

export async function getRuntimeSettings(db: DbClient): Promise<RuntimeSettings> {
  const rows = await db.query<{ key: string; value: string }>('SELECT key, value FROM nm_settings')
  const map = new Map<string, string>(rows.map((r) => [r.key, r.value]))
  const mikrotikNasIp = map.get('mikrotik_nas_ip') || env.mikrotikNasIp
  const rawApiUrl = (map.get('mikrotik_api_url') ?? env.mikrotikApiUrl).trim()
  return {
    adguardUrl: map.get('adguard_url') || env.adguardUrl,
    adguardUsername: map.get('adguard_username') || env.adguardUsername,
    adguardPassword: map.get('adguard_password') ?? env.adguardPassword,
    adguardSyncIntervalSec: Math.max(10, Number(map.get('adguard_sync_interval_sec') || env.adguardSyncIntervalSec)),
    mikrotikCoaEnabled: (map.get('mikrotik_coa_enabled') ?? String(env.mikrotikCoaEnabled)) === 'true',
    mikrotikNasIp,
    mikrotikRadiusSecret: map.get('mikrotik_radius_secret') || env.mikrotikRadiusSecret,
    mikrotikCoaPort: Number(map.get('mikrotik_coa_port') || env.mikrotikCoaPort),
    mikrotikApiEnabled: (map.get('mikrotik_api_enabled') ?? String(env.mikrotikApiEnabled)) === 'true',
    mikrotikApiUrl: rawApiUrl || `http://${mikrotikNasIp}`,
    mikrotikApiUsername: map.get('mikrotik_api_username') || env.mikrotikApiUsername,
    mikrotikApiPassword: map.get('mikrotik_api_password') ?? env.mikrotikApiPassword,
    mikrotikApiInsecureTls: (map.get('mikrotik_api_insecure_tls') ?? String(env.mikrotikApiInsecureTls)) !== 'false',
  }
}

export async function setSetting(db: DbClient, key: string, value: string): Promise<void> {
  const now = new Date().toISOString()
  await db.execute(
    `INSERT INTO nm_settings (key, value, updated_at)
     VALUES ($1, $2, $3)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at`,
    [key, value, now],
  )
}
