import type { DbClient } from './index.js'

export async function initSchema(db: DbClient): Promise<void> {
  const isPg = db.driver === 'postgres'
  const pk = isPg ? 'SERIAL PRIMARY KEY' : 'INTEGER PRIMARY KEY AUTOINCREMENT'
  const bigPk = isPg ? 'BIGSERIAL PRIMARY KEY' : 'INTEGER PRIMARY KEY AUTOINCREMENT'
  const bigInt = isPg ? 'BIGINT' : 'INTEGER'

  const statements = [
    // Tabel standar FreeRADIUS
    `CREATE TABLE IF NOT EXISTS radcheck (
      id ${pk},
      username TEXT NOT NULL DEFAULT '',
      attribute TEXT NOT NULL DEFAULT '',
      op TEXT NOT NULL DEFAULT ':=',
      value TEXT NOT NULL DEFAULT ''
    )`,
    `CREATE INDEX IF NOT EXISTS radcheck_username_idx ON radcheck (username)`,

    `CREATE TABLE IF NOT EXISTS radreply (
      id ${pk},
      username TEXT NOT NULL DEFAULT '',
      attribute TEXT NOT NULL DEFAULT '',
      op TEXT NOT NULL DEFAULT '=',
      value TEXT NOT NULL DEFAULT ''
    )`,
    `CREATE INDEX IF NOT EXISTS radreply_username_idx ON radreply (username)`,

    `CREATE TABLE IF NOT EXISTS radgroupcheck (
      id ${pk},
      groupname TEXT NOT NULL DEFAULT '',
      attribute TEXT NOT NULL DEFAULT '',
      op TEXT NOT NULL DEFAULT '==',
      value TEXT NOT NULL DEFAULT ''
    )`,
    `CREATE INDEX IF NOT EXISTS radgroupcheck_groupname_idx ON radgroupcheck (groupname)`,

    `CREATE TABLE IF NOT EXISTS radgroupreply (
      id ${pk},
      groupname TEXT NOT NULL DEFAULT '',
      attribute TEXT NOT NULL DEFAULT '',
      op TEXT NOT NULL DEFAULT '=',
      value TEXT NOT NULL DEFAULT ''
    )`,
    `CREATE INDEX IF NOT EXISTS radgroupreply_groupname_idx ON radgroupreply (groupname)`,

    `CREATE TABLE IF NOT EXISTS radusergroup (
      id ${pk},
      username TEXT NOT NULL DEFAULT '',
      groupname TEXT NOT NULL DEFAULT '',
      priority INTEGER NOT NULL DEFAULT 1
    )`,
    `CREATE INDEX IF NOT EXISTS radusergroup_username_idx ON radusergroup (username)`,

    `CREATE TABLE IF NOT EXISTS radacct (
      radacctid ${bigPk},
      acctsessionid TEXT NOT NULL,
      acctuniqueid TEXT NOT NULL UNIQUE,
      username TEXT,
      realm TEXT,
      nasipaddress TEXT NOT NULL,
      nasportid TEXT,
      nasporttype TEXT,
      acctstarttime TEXT,
      acctupdatetime TEXT,
      acctstoptime TEXT,
      acctinterval ${bigInt},
      acctsessiontime ${bigInt},
      acctauthentic TEXT,
      connectinfo_start TEXT,
      connectinfo_stop TEXT,
      acctinputoctets ${bigInt} DEFAULT 0,
      acctoutputoctets ${bigInt} DEFAULT 0,
      calledstationid TEXT,
      callingstationid TEXT,
      acctterminatecause TEXT,
      servicetype TEXT,
      framedprotocol TEXT,
      framedipaddress TEXT,
      framedipv6address TEXT,
      framedipv6prefix TEXT,
      framedinterfaceid TEXT,
      delegatedipv6prefix TEXT,
      class TEXT
    )`,
    `CREATE INDEX IF NOT EXISTS radacct_username_idx ON radacct (username)`,
    `CREATE INDEX IF NOT EXISTS radacct_framedip_idx ON radacct (framedipaddress)`,
    `CREATE INDEX IF NOT EXISTS radacct_starttime_idx ON radacct (acctstarttime)`,
    `CREATE INDEX IF NOT EXISTS radacct_stoptime_idx ON radacct (acctstoptime)`,

    `CREATE TABLE IF NOT EXISTS radpostauth (
      id ${bigPk},
      username TEXT NOT NULL,
      pass TEXT,
      reply TEXT,
      calledstationid TEXT,
      callingstationid TEXT,
      authdate TEXT NOT NULL,
      class TEXT
    )`,
    `CREATE INDEX IF NOT EXISTS radpostauth_username_idx ON radpostauth (username)`,
    `CREATE INDEX IF NOT EXISTS radpostauth_authdate_idx ON radpostauth (authdate)`,

    `CREATE TABLE IF NOT EXISTS nas (
      id ${pk},
      nasname TEXT NOT NULL UNIQUE,
      shortname TEXT NOT NULL,
      type TEXT NOT NULL DEFAULT 'other',
      ports INTEGER,
      secret TEXT NOT NULL,
      server TEXT,
      community TEXT,
      description TEXT
    )`,

    // Tabel ekstensi NetMonitor
    `CREATE TABLE IF NOT EXISTS nm_admins (
      id ${pk},
      email TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'superadmin',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`,

    `CREATE TABLE IF NOT EXISTS nm_roles (
      id ${pk},
      name TEXT NOT NULL UNIQUE,
      slug TEXT NOT NULL UNIQUE,
      vlan_id INTEGER NOT NULL,
      vlan_name TEXT NOT NULL DEFAULT '',
      subnet_cidr TEXT NOT NULL DEFAULT '',
      rate_limit_up TEXT NOT NULL DEFAULT '',
      rate_limit_down TEXT NOT NULL DEFAULT '',
      mikrotik_address_list TEXT NOT NULL DEFAULT '',
      mikrotik_ip_pool TEXT NOT NULL DEFAULT '',
      interim_interval INTEGER NOT NULL DEFAULT 60,
      session_timeout INTEGER NOT NULL DEFAULT 0,
      color TEXT NOT NULL DEFAULT '#6366f1',
      description TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`,

    `CREATE TABLE IF NOT EXISTS nm_users (
      id ${pk},
      full_name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      department TEXT NOT NULL DEFAULT '',
      role_id INTEGER NOT NULL REFERENCES nm_roles(id),
      status TEXT NOT NULL DEFAULT 'active',
      static_ip TEXT,
      last_ip TEXT,
      must_reset_password INTEGER NOT NULL DEFAULT 0,
      password_updated_at TEXT,
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS nm_users_role_idx ON nm_users (role_id)`,
    `CREATE INDEX IF NOT EXISTS nm_users_status_idx ON nm_users (status)`,

    `CREATE TABLE IF NOT EXISTS nm_password_resets (
      id ${pk},
      batch_id TEXT,
      user_id INTEGER,
      user_email TEXT NOT NULL,
      reset_by_admin_id INTEGER,
      reset_by_email TEXT NOT NULL,
      reset_type TEXT NOT NULL,
      scope_label TEXT NOT NULL DEFAULT '',
      coa_disconnected INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS nm_password_resets_created_idx ON nm_password_resets (created_at)`,

    `CREATE TABLE IF NOT EXISTS nm_bandwidth_samples (
      id ${bigPk},
      username TEXT NOT NULL,
      role_id INTEGER,
      vlan_id INTEGER,
      acctuniqueid TEXT,
      rx_bps ${bigInt} NOT NULL DEFAULT 0,
      tx_bps ${bigInt} NOT NULL DEFAULT 0,
      total_upload_bytes ${bigInt} NOT NULL DEFAULT 0,
      total_download_bytes ${bigInt} NOT NULL DEFAULT 0,
      sampled_at TEXT NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS nm_bw_sampled_idx ON nm_bandwidth_samples (sampled_at)`,
    `CREATE INDEX IF NOT EXISTS nm_bw_user_sampled_idx ON nm_bandwidth_samples (username, sampled_at)`,

    `CREATE TABLE IF NOT EXISTS nm_dns_logs (
      id ${bigPk},
      external_key TEXT NOT NULL UNIQUE,
      queried_at TEXT NOT NULL,
      client_ip TEXT NOT NULL,
      user_id INTEGER,
      username TEXT,
      role_id INTEGER,
      vlan_id INTEGER,
      domain TEXT NOT NULL,
      query_type TEXT NOT NULL DEFAULT 'A',
      status TEXT NOT NULL DEFAULT 'allowed',
      reason TEXT NOT NULL DEFAULT '',
      rule TEXT NOT NULL DEFAULT '',
      elapsed_ms REAL NOT NULL DEFAULT 0
    )`,
    `CREATE INDEX IF NOT EXISTS nm_dns_user_time_idx ON nm_dns_logs (user_id, queried_at)`,
    `CREATE INDEX IF NOT EXISTS nm_dns_time_idx ON nm_dns_logs (queried_at)`,
    `CREATE INDEX IF NOT EXISTS nm_dns_domain_idx ON nm_dns_logs (domain)`,

    `CREATE TABLE IF NOT EXISTS nm_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL
    )`,

    `CREATE TABLE IF NOT EXISTS nm_dhcp_leases (
      mac_address TEXT PRIMARY KEY,
      ip_address TEXT NOT NULL,
      hostname TEXT NOT NULL DEFAULT '',
      server_name TEXT NOT NULL DEFAULT '',
      source TEXT NOT NULL DEFAULT 'mikrotik',
      updated_at TEXT NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS nm_dhcp_leases_ip_idx ON nm_dhcp_leases (ip_address)`,
  ]

  for (const stmt of statements) {
    await db.execRaw(stmt)
  }

  // Migrasi idempoten: tambahkan kolom mikrotik_ip_pool (Framed-Pool) untuk database lama
  let hasIpPoolColumn = false
  if (isPg) {
    const col = await db.queryOne<{ column_name: string }>(
      `SELECT column_name
       FROM information_schema.columns
       WHERE table_schema = current_schema()
         AND table_name = 'nm_roles'
         AND column_name = 'mikrotik_ip_pool'`,
    )
    hasIpPoolColumn = Boolean(col)
  } else {
    const cols = await db.query<{ name: string }>(`PRAGMA table_info(nm_roles)`)
    hasIpPoolColumn = cols.some((c) => c.name === 'mikrotik_ip_pool')
  }

  if (!hasIpPoolColumn) {
    if (isPg) {
      await db.execRaw(`ALTER TABLE nm_roles ADD COLUMN IF NOT EXISTS mikrotik_ip_pool TEXT NOT NULL DEFAULT ''`)
    } else {
      await db.execRaw(`ALTER TABLE nm_roles ADD COLUMN mikrotik_ip_pool TEXT NOT NULL DEFAULT ''`)
    }

    const defaultPools: Array<{ slug: string; pool: string }> = [
      { slug: 'mgmt', pool: 'pool-vlan10' },
      { slug: 'bod', pool: 'pool-vlan20' },
      { slug: 'guest', pool: 'pool-vlan99' },
    ]

    for (const item of defaultPools) {
      const existingRole = await db.queryOne<{ id: number }>(
        `SELECT id FROM nm_roles WHERE slug = $1 AND mikrotik_ip_pool = ''`,
        [item.slug],
      )
      if (!existingRole) continue

      await db.execute(
        `UPDATE nm_roles SET mikrotik_ip_pool = $1 WHERE id = $2 AND mikrotik_ip_pool = ''`,
        [item.pool, existingRole.id],
      )
      await db.execute(
        `DELETE FROM radgroupreply WHERE groupname = $1 AND attribute = 'Framed-Pool'`,
        [item.slug],
      )
      await db.execute(
        `INSERT INTO radgroupreply (groupname, attribute, op, value) VALUES ($1, 'Framed-Pool', ':=', $2)`,
        [item.slug, item.pool],
      )
    }
  }
}
