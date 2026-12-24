export interface RoleRow {
  id: number
  name: string
  slug: string
  vlan_id: number
  vlan_name: string
  subnet_cidr: string
  rate_limit_up: string
  rate_limit_down: string
  mikrotik_address_list: string
  mikrotik_ip_pool: string
  interim_interval: number
  session_timeout: number
  color: string
  description: string
  created_at: string
  updated_at: string
}

export interface UserRow {
  id: number
  full_name: string
  email: string
  department: string
  role_id: number
  status: 'active' | 'suspended'
  static_ip: string | null
  last_ip: string | null
  must_reset_password: number
  password_updated_at: string | null
  notes: string
  created_at: string
  updated_at: string
}

export interface AdminRow {
  id: number
  email: string
  name: string
  password_hash: string
  role: string
  created_at: string
  updated_at: string
}

export interface RadAcctRow {
  radacctid: number
  acctsessionid: string
  acctuniqueid: string
  username: string | null
  nasipaddress: string
  nasportid: string | null
  nasporttype: string | null
  acctstarttime: string | null
  acctupdatetime: string | null
  acctstoptime: string | null
  acctsessiontime: number | null
  acctinputoctets: number | null
  acctoutputoctets: number | null
  calledstationid: string | null
  callingstationid: string | null
  acctterminatecause: string | null
  framedipaddress: string | null
}

export interface AppVariables {
  admin: {
    id: number
    email: string
    name: string
    role: string
  }
}

export function rangeToCutoffIso(range?: string | null): string {
  const now = Date.now()
  switch (range) {
    case '1h':
      return new Date(now - 60 * 60 * 1000).toISOString()
    case '7d':
      return new Date(now - 7 * 24 * 60 * 60 * 1000).toISOString()
    case '30d':
      return new Date(now - 30 * 24 * 60 * 60 * 1000).toISOString()
    case '24h':
    default:
      return new Date(now - 24 * 60 * 60 * 1000).toISOString()
  }
}

export function toNumber(value: unknown, fallback = 0): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'bigint') return Number(value)
  if (typeof value === 'string') {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : fallback
  }
  return fallback
}
