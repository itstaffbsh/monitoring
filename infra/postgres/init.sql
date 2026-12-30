-- ==============================================================================
-- NetMonitor — PostgreSQL Schema (FreeRADIUS 3.x + NetMonitor Extensions)
-- Dipakai otomatis saat container postgres pertama kali diinisialisasi.
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. Tabel Standar FreeRADIUS (PostgreSQL dialect)
-- ------------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS radcheck (
    id SERIAL PRIMARY KEY,
    username TEXT NOT NULL DEFAULT '',
    attribute TEXT NOT NULL DEFAULT '',
    op CHAR(2) NOT NULL DEFAULT ':=',
    value TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS radcheck_username_idx ON radcheck (username);

CREATE TABLE IF NOT EXISTS radreply (
    id SERIAL PRIMARY KEY,
    username TEXT NOT NULL DEFAULT '',
    attribute TEXT NOT NULL DEFAULT '',
    op CHAR(2) NOT NULL DEFAULT '=',
    value TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS radreply_username_idx ON radreply (username);

CREATE TABLE IF NOT EXISTS radgroupcheck (
    id SERIAL PRIMARY KEY,
    groupname TEXT NOT NULL DEFAULT '',
    attribute TEXT NOT NULL DEFAULT '',
    op CHAR(2) NOT NULL DEFAULT '==',
    value TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS radgroupcheck_groupname_idx ON radgroupcheck (groupname);

CREATE TABLE IF NOT EXISTS radgroupreply (
    id SERIAL PRIMARY KEY,
    groupname TEXT NOT NULL DEFAULT '',
    attribute TEXT NOT NULL DEFAULT '',
    op CHAR(2) NOT NULL DEFAULT '=',
    value TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS radgroupreply_groupname_idx ON radgroupreply (groupname);

CREATE TABLE IF NOT EXISTS radusergroup (
    id SERIAL PRIMARY KEY,
    username TEXT NOT NULL DEFAULT '',
    groupname TEXT NOT NULL DEFAULT '',
    priority INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS radusergroup_username_idx ON radusergroup (username);

CREATE TABLE IF NOT EXISTS radacct (
    radacctid BIGSERIAL PRIMARY KEY,
    acctsessionid TEXT NOT NULL,
    acctuniqueid TEXT NOT NULL UNIQUE,
    username TEXT,
    realm TEXT,
    nasipaddress TEXT NOT NULL,
    nasportid TEXT,
    nasporttype TEXT,
    acctstarttime TIMESTAMPTZ,
    acctupdatetime TIMESTAMPTZ,
    acctstoptime TIMESTAMPTZ,
    acctinterval BIGINT,
    acctsessiontime BIGINT,
    acctauthentic TEXT,
    connectinfo_start TEXT,
    connectinfo_stop TEXT,
    acctinputoctets BIGINT DEFAULT 0,
    acctoutputoctets BIGINT DEFAULT 0,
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
);
CREATE INDEX IF NOT EXISTS radacct_username_idx ON radacct (username);
CREATE INDEX IF NOT EXISTS radacct_framedip_idx ON radacct (framedipaddress);
CREATE INDEX IF NOT EXISTS radacct_starttime_idx ON radacct (acctstarttime);
CREATE INDEX IF NOT EXISTS radacct_stoptime_idx ON radacct (acctstoptime);
CREATE INDEX IF NOT EXISTS radacct_uniqueid_idx ON radacct (acctuniqueid);

CREATE TABLE IF NOT EXISTS radpostauth (
    id BIGSERIAL PRIMARY KEY,
    username TEXT NOT NULL,
    pass TEXT,
    reply TEXT,
    calledstationid TEXT,
    callingstationid TEXT,
    authdate TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    class TEXT
);
CREATE INDEX IF NOT EXISTS radpostauth_username_idx ON radpostauth (username);
CREATE INDEX IF NOT EXISTS radpostauth_authdate_idx ON radpostauth (authdate);

CREATE TABLE IF NOT EXISTS nas (
    id SERIAL PRIMARY KEY,
    nasname TEXT NOT NULL UNIQUE,
    shortname TEXT NOT NULL,
    type TEXT NOT NULL DEFAULT 'other',
    ports INTEGER,
    secret TEXT NOT NULL,
    server TEXT,
    community TEXT,
    description TEXT
);

-- Contoh entri NAS default (sesuaikan IP & secret dengan MikroTik RB3011 Anda)
INSERT INTO nas (nasname, shortname, type, secret, description)
VALUES ('10.71.32.1', 'rb3011-main', 'other', 'ChangeMeRadiusSecret', 'MikroTik RB3011UiAS-RM RouterOS v7')
ON CONFLICT (nasname) DO NOTHING;

-- ------------------------------------------------------------------------------
-- 2. Tabel Ekstensi NetMonitor
-- ------------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS nm_admins (
    id SERIAL PRIMARY KEY,
    email TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'superadmin',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS nm_roles (
    id SERIAL PRIMARY KEY,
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
);

CREATE TABLE IF NOT EXISTS nm_users (
    id SERIAL PRIMARY KEY,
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
);
CREATE INDEX IF NOT EXISTS nm_users_role_idx ON nm_users (role_id);
CREATE INDEX IF NOT EXISTS nm_users_status_idx ON nm_users (status);

CREATE TABLE IF NOT EXISTS nm_password_resets (
    id SERIAL PRIMARY KEY,
    batch_id TEXT,
    user_id INTEGER,
    user_email TEXT NOT NULL,
    reset_by_admin_id INTEGER,
    reset_by_email TEXT NOT NULL,
    reset_type TEXT NOT NULL,
    scope_label TEXT NOT NULL DEFAULT '',
    coa_disconnected INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS nm_password_resets_created_idx ON nm_password_resets (created_at);

CREATE TABLE IF NOT EXISTS nm_bandwidth_samples (
    id BIGSERIAL PRIMARY KEY,
    username TEXT NOT NULL,
    role_id INTEGER,
    vlan_id INTEGER,
    acctuniqueid TEXT,
    rx_bps BIGINT NOT NULL DEFAULT 0,
    tx_bps BIGINT NOT NULL DEFAULT 0,
    total_upload_bytes BIGINT NOT NULL DEFAULT 0,
    total_download_bytes BIGINT NOT NULL DEFAULT 0,
    sampled_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS nm_bw_sampled_idx ON nm_bandwidth_samples (sampled_at);
CREATE INDEX IF NOT EXISTS nm_bw_user_sampled_idx ON nm_bandwidth_samples (username, sampled_at);
CREATE INDEX IF NOT EXISTS nm_bw_acct_sampled_idx ON nm_bandwidth_samples (acctuniqueid, sampled_at);

CREATE TABLE IF NOT EXISTS nm_dns_logs (
    id BIGSERIAL PRIMARY KEY,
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
);
CREATE INDEX IF NOT EXISTS nm_dns_user_time_idx ON nm_dns_logs (user_id, queried_at);
CREATE INDEX IF NOT EXISTS nm_dns_role_time_idx ON nm_dns_logs (role_id, queried_at);
CREATE INDEX IF NOT EXISTS nm_dns_time_idx ON nm_dns_logs (queried_at);
CREATE INDEX IF NOT EXISTS nm_dns_domain_idx ON nm_dns_logs (domain);

CREATE TABLE IF NOT EXISTS nm_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS nm_dhcp_leases (
    mac_address TEXT PRIMARY KEY,
    ip_address TEXT NOT NULL,
    hostname TEXT NOT NULL DEFAULT '',
    server_name TEXT NOT NULL DEFAULT '',
    source TEXT NOT NULL DEFAULT 'mikrotik',
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS nm_dhcp_leases_ip_idx ON nm_dhcp_leases (ip_address);
