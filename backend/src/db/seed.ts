import crypto from 'node:crypto'
import { env } from '../config.js'
import { insertReturningId, type DbClient } from './index.js'
import { hashPassword, sha256 } from '../services/crypto.js'
import { syncRoleToRadius, syncUserToRadius } from '../services/radius.js'
import { ensureDefaultSettings } from '../services/settings.js'

const STARTER_ROLES = [
  {
    name: 'Management / IT',
    slug: 'mgmt',
    vlan_id: 10,
    vlan_name: 'VLAN10-MGMT',
    subnet_cidr: '10.71.33.0/24',
    rate_limit_up: '100M',
    rate_limit_down: '200M',
    mikrotik_address_list: 'vlan-mgmt',
    mikrotik_ip_pool: 'pool-vlan10',
    interim_interval: 60,
    session_timeout: 0,
    color: '#6366f1',
    description: 'Pool Hotspot pool-vlan10 (10.71.33.0/24) dengan address-list vlan-mgmt untuk akses penuh ke VLAN 10 Infra (10.71.32.0/24).',
  },
  {
    name: 'BOD',
    slug: 'bod',
    vlan_id: 20,
    vlan_name: 'VLAN20-BOD',
    subnet_cidr: '10.50.22.0/24',
    rate_limit_up: '100M',
    rate_limit_down: '200M',
    mikrotik_address_list: 'vlan-bod',
    mikrotik_ip_pool: 'pool-vlan20',
    interim_interval: 60,
    session_timeout: 0,
    color: '#0ea5e9',
    description: 'Segmen khusus Board of Directors / jajaran direksi dengan prioritas bandwidth tinggi (akses Internet saja).',
  },
  {
    name: 'Guest / Tamu',
    slug: 'guest',
    vlan_id: 99,
    vlan_name: 'VLAN99-GUEST',
    subnet_cidr: '192.168.22.0/24',
    rate_limit_up: '5M',
    rate_limit_down: '15M',
    mikrotik_address_list: 'vlan-guest',
    mikrotik_ip_pool: 'pool-vlan99',
    interim_interval: 60,
    session_timeout: 14400,
    color: '#f59e0b',
    description: 'Akses internet saja untuk tamu (isolasi otomatis dari VLAN 10 Infra, timeout 4 jam).',
  },
]

const DEMO_USERS = [
  { full_name: 'Budi Santoso', email: 'budi.santoso@company.local', department: 'IT Management', roleSlug: 'mgmt', status: 'active' as const, ip: '10.71.33.21', mac: 'A4:5E:60:11:22:01', online: true, upMb: 1840, downMb: 8420 },
  { full_name: 'Raka Pratama', email: 'raka.pratama@company.local', department: 'IT Security', roleSlug: 'mgmt', status: 'active' as const, ip: '10.71.33.22', mac: 'A4:5E:60:11:22:02', online: true, upMb: 1210, downMb: 5390 },
  { full_name: 'Siti Rahmawati', email: 'siti.rahma@company.local', department: 'Network Ops', roleSlug: 'mgmt', status: 'active' as const, ip: '10.71.33.25', mac: 'A4:5E:60:11:22:05', online: true, upMb: 740, downMb: 4820 },
  { full_name: 'Andi Wijaya', email: 'andi.wijaya@company.local', department: 'BOD - CEO', roleSlug: 'bod', status: 'active' as const, ip: '10.50.22.11', mac: '3C:22:FB:22:01:11', online: true, upMb: 1420, downMb: 6940 },
  { full_name: 'Dewi Lestari', email: 'dewi.lestari@company.local', department: 'BOD - CFO', roleSlug: 'bod', status: 'active' as const, ip: '10.50.22.12', mac: 'D8:9E:F3:22:01:12', online: true, upMb: 560, downMb: 2130 },
  { full_name: 'Dimas Saputra', email: 'dimas.saputra@company.local', department: 'BOD - CTO', roleSlug: 'bod', status: 'active' as const, ip: '10.50.22.15', mac: '3C:22:FB:22:01:15', online: true, upMb: 2150, downMb: 6710 },
  { full_name: 'Maya Puspita', email: 'maya.puspita@company.local', department: 'BOD - COO', roleSlug: 'bod', status: 'active' as const, ip: '10.50.22.18', mac: 'D8:9E:F3:22:01:18', online: false, upMb: 480, downMb: 2510 },
  { full_name: 'Rendra Kusuma', email: 'rendra.kusuma@company.local', department: 'BOD - Advisor', roleSlug: 'bod', status: 'suspended' as const, ip: '10.50.22.24', mac: '3C:22:FB:22:01:24', online: false, upMb: 180, downMb: 920 },
  { full_name: 'Tamu Vendor A', email: 'vendor.a@guest.local', department: 'Visitor', roleSlug: 'guest', status: 'active' as const, ip: '192.168.22.101', mac: '88:66:5A:22:01:01', online: true, upMb: 140, downMb: 980 },
  { full_name: 'Tamu Audit Eksternal', email: 'audit.guest@guest.local', department: 'Visitor', roleSlug: 'guest', status: 'active' as const, ip: '192.168.22.105', mac: '88:66:5A:22:01:05', online: false, upMb: 95, downMb: 640 },
]

const ALLOWED_BY_ROLE: Record<string, string[]> = {
  mgmt: ['github.com', 'cloudflare.com', 'aws.amazon.com', 'docker.io', 'npmjs.com', 'stackoverflow.com', 'mikrotik.com', 'adguard.com', 'docs.google.com', 'slack.com'],
  bod: ['klikbca.com', 'pajak.go.id', 'login.microsoftonline.com', 'docs.google.com', 'mail.google.com', 'teams.microsoft.com', 'zoom.us', 'notion.so', 'kompas.com', 'detik.com'],
  guest: ['youtube.com', 'google.com', 'speedtest.net', 'instagram.com', 'tiktok.com', 'whatsapp.net', 'tokopedia.com'],
}

const BLOCKED_DOMAINS = [
  { domain: 'doubleclick.net', rule: '||doubleclick.net^' },
  { domain: 'pagead2.googlesyndication.com', rule: '||googlesyndication.com^' },
  { domain: 'ads.tiktok.com', rule: '||ads.tiktok.com^' },
  { domain: 'analytics.tiktok.com', rule: '||analytics.tiktok.com^' },
  { domain: 'graph.instagram.com', rule: '||graph.instagram.com^' },
  { domain: 'adservice.google.com', rule: '||adservice.google.com^' },
  { domain: 'tracking.example-ad.net', rule: '||example-ad.net^' },
  { domain: 'slot-online-promo.example', rule: '||slot-online-promo.example^' },
]

export async function seedDatabase(db: DbClient): Promise<void> {
  const now = new Date().toISOString()

  // 1. Default settings
  await ensureDefaultSettings(db)

  // 2. Default IT Admin
  const existingAdmin = await db.queryOne<{ id: number }>(
    'SELECT id FROM nm_admins WHERE email = $1',
    [env.defaultAdminEmail.toLowerCase()],
  )
  if (!existingAdmin) {
    await db.execute(
      `INSERT INTO nm_admins (email, name, password_hash, role, created_at, updated_at)
       VALUES ($1, $2, $3, 'superadmin', $4, $4)`,
      [
        env.defaultAdminEmail.toLowerCase(),
        'Administrator IT',
        hashPassword(env.defaultAdminPassword),
        now,
      ],
    )
    console.log(`[seed] Admin IT dibuat: ${env.defaultAdminEmail}`)
  }

  // 3. Starter Roles & VLANs (selalu ada jika nm_roles masih kosong)
  const roleCountRow = await db.queryOne<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM nm_roles')
  if (Number(roleCountRow?.cnt ?? 0) === 0) {
    for (const r of STARTER_ROLES) {
      await insertReturningId(
        db,
        `INSERT INTO nm_roles
          (name, slug, vlan_id, vlan_name, subnet_cidr, rate_limit_up, rate_limit_down, mikrotik_address_list, mikrotik_ip_pool, interim_interval, session_timeout, color, description, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $14)`,
        [
          r.name,
          r.slug,
          r.vlan_id,
          r.vlan_name,
          r.subnet_cidr,
          r.rate_limit_up,
          r.rate_limit_down,
          r.mikrotik_address_list,
          r.mikrotik_ip_pool,
          r.interim_interval,
          r.session_timeout,
          r.color,
          r.description,
          now,
        ],
      )
      await syncRoleToRadius(db, r)
    }
    console.log('[seed] 3 Role/VLAN default berhasil dibuat dan disinkronkan ke FreeRADIUS radgroupreply.')
  }

  // 4. Demo dataset jika DEMO_MODE=true dan nm_users masih kosong
  if (!env.demoMode) return

  const userCountRow = await db.queryOne<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM nm_users')
  if (Number(userCountRow?.cnt ?? 0) > 0) return

  console.log('[seed] DEMO_MODE aktif — mengisi data simulasi kantor, radacct, bandwidth, dan log DNS...')

  const roles = await db.query<{ id: number; slug: string; vlan_id: number }>('SELECT id, slug, vlan_id FROM nm_roles')
  const roleMap = new Map(roles.map((r) => [r.slug, r]))
  const seededUsers: Array<{
    id: number
    email: string
    roleId: number
    vlanId: number
    roleSlug: string
    ip: string
    mac: string
    online: boolean
    upBytes: number
    downBytes: number
  }> = []

  const nowMs = Date.now()
  const MB = 1024 * 1024

  for (const u of DEMO_USERS) {
    const role = roleMap.get(u.roleSlug)
    if (!role) continue

    const userId = await insertReturningId(
      db,
      `INSERT INTO nm_users
        (full_name, email, department, role_id, status, static_ip, last_ip, must_reset_password, password_updated_at, notes, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 0, $8, $9, $8, $8)`,
      [
        u.full_name,
        u.email,
        u.department,
        role.id,
        u.status,
        null,
        u.ip,
        now,
        u.status === 'suspended' ? 'Dinonaktifkan sementara oleh IT (demo).' : '',
      ],
    )

    await syncUserToRadius(db, {
      email: u.email,
      roleSlug: role.slug,
      status: u.status,
      newPassword: `Demo@${u.roleSlug.toUpperCase()}2026`,
    })

    const upBytes = u.upMb * MB
    const downBytes = u.downMb * MB
    seededUsers.push({
      id: userId,
      email: u.email,
      roleId: role.id,
      vlanId: role.vlan_id,
      roleSlug: role.slug,
      ip: u.ip,
      mac: u.mac,
      online: u.online,
      upBytes,
      downBytes,
    })

    // Sesi saat ini (active) atau sesi terakhir (stopped)
    const activeStartMs = nowMs - (3 * 3600 + crypto.randomInt(600, 7200)) * 1000
    const activeDurationSec = Math.floor((nowMs - activeStartMs) / 1000)
    const sessUniqueId = sha256(`demo-sess-active-${u.email}`)
    const sessId = `8100${String(userId).padStart(4, '0')}`
    const currentUp = Math.round(upBytes * 0.42)
    const currentDown = Math.round(downBytes * 0.45)

    await db.execute(
      `INSERT INTO radacct
        (acctsessionid, acctuniqueid, username, nasipaddress, nasportid, nasporttype,
         acctstarttime, acctupdatetime, acctstoptime, acctinterval, acctsessiontime,
         acctauthentic, acctinputoctets, acctoutputoctets, calledstationid, callingstationid,
         acctterminatecause, servicetype, framedprotocol, framedipaddress)
       VALUES ($1, $2, $3, '10.71.32.1', $4, 'Ethernet',
               $5, $6, $7, 60, $8,
               'RADIUS', $9, $10, $11, $12,
               $13, 'Framed-User', 'PPP', $14)
       ON CONFLICT (acctuniqueid) DO NOTHING`,
      [
        sessId,
        sessUniqueId,
        u.email,
        `ether${(userId % 8) + 2}`,
        new Date(activeStartMs).toISOString(),
        u.online ? now : new Date(nowMs - 2 * 3600 * 1000).toISOString(),
        u.online ? null : new Date(nowMs - 2 * 3600 * 1000).toISOString(),
        activeDurationSec,
        currentUp,
        currentDown,
        `rb3011-vlan${role.vlan_id}`,
        u.mac,
        u.online ? null : 'User-Request',
        u.ip,
      ],
    )

    // 2 sesi historis dalam 7 hari terakhir
    for (let h = 1; h <= 2; h++) {
      const hStart = nowMs - (h * 26 + crypto.randomInt(2, 10)) * 3600 * 1000
      const hDur = crypto.randomInt(3600 * 3, 3600 * 8)
      const hStop = hStart + hDur * 1000
      await db.execute(
        `INSERT INTO radacct
          (acctsessionid, acctuniqueid, username, nasipaddress, nasportid, nasporttype,
           acctstarttime, acctupdatetime, acctstoptime, acctinterval, acctsessiontime,
           acctauthentic, acctinputoctets, acctoutputoctets, calledstationid, callingstationid,
           acctterminatecause, servicetype, framedprotocol, framedipaddress)
         VALUES ($1, $2, $3, '10.71.32.1', $4, 'Ethernet',
                 $5, $6, $6, 60, $7,
                 'RADIUS', $8, $9, $10, $11,
                 $12, 'Framed-User', 'PPP', $13)
         ON CONFLICT (acctuniqueid) DO NOTHING`,
        [
          `8000${h}${String(userId).padStart(3, '0')}`,
          sha256(`demo-sess-hist-${u.email}-${h}`),
          u.email,
          `ether${(userId % 8) + 2}`,
          new Date(hStart).toISOString(),
          new Date(hStop).toISOString(),
          hDur,
          Math.round(upBytes * (h === 1 ? 0.33 : 0.25)),
          Math.round(downBytes * (h === 1 ? 0.31 : 0.24)),
          `rb3011-vlan${role.vlan_id}`,
          u.mac,
          h === 1 ? 'Session-Timeout' : 'User-Request',
          u.ip,
        ],
      )
    }

    // Sampel bandwidth 24 jam (48 titik per 30 menit) untuk user online
    if (u.online) {
      let runningUp = 0
      let runningDown = 0
      for (let i = 47; i >= 0; i--) {
        const tsMs = nowMs - i * 30 * 60 * 1000
        const hour = new Date(tsMs).getHours()
        // Jam kerja 08-17 trafik lebih tinggi
        const loadFactor = hour >= 8 && hour <= 17 ? 1.0 : 0.28
        const roleFactor = u.roleSlug === 'mgmt' ? 2.4 : u.roleSlug === 'bod' ? 1.8 : 0.45
        const rxBps = Math.round((450_000 + crypto.randomInt(150_000, 2_800_000)) * loadFactor * roleFactor)
        const txBps = Math.round((2_400_000 + crypto.randomInt(800_000, 14_500_000)) * loadFactor * roleFactor)
        runningUp += Math.round((rxBps / 8) * 1800)
        runningDown += Math.round((txBps / 8) * 1800)

        await db.execute(
          `INSERT INTO nm_bandwidth_samples
            (username, role_id, vlan_id, acctuniqueid, rx_bps, tx_bps, total_upload_bytes, total_download_bytes, sampled_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
          [
            u.email,
            role.id,
            role.vlan_id,
            sessUniqueId,
            rxBps,
            txBps,
            i === 0 ? currentUp : runningUp,
            i === 0 ? currentDown : runningDown,
            new Date(tsMs).toISOString(),
          ],
        )
      }
    }

    // Log autentikasi radpostauth
    await db.execute(
      `INSERT INTO radpostauth (username, pass, reply, calledstationid, callingstationid, authdate)
       VALUES ($1, '********', $2, $3, $4, $5)`,
      [
        u.email,
        u.status === 'suspended' ? 'Access-Reject' : 'Access-Accept',
        `rb3011-vlan${role.vlan_id}`,
        u.mac,
        new Date(activeStartMs).toISOString(),
      ],
    )
    if (u.status === 'suspended' || userId % 3 === 0) {
      await db.execute(
        `INSERT INTO radpostauth (username, pass, reply, calledstationid, callingstationid, authdate)
         VALUES ($1, '********', 'Access-Reject', $2, $3, $4)`,
        [
          u.email,
          `rb3011-vlan${role.vlan_id}`,
          u.mac,
          new Date(nowMs - crypto.randomInt(600, 18000) * 1000).toISOString(),
        ],
      )
    }
  }

  // ~260 log DNS AdGuard terkorelasi dengan user & VLAN
  for (let i = 0; i < 260; i++) {
    const u = seededUsers[crypto.randomInt(0, seededUsers.length)]!
    const isBlocked = crypto.randomInt(0, 100) < 24
    const queriedAt = new Date(nowMs - crypto.randomInt(30, 23 * 3600) * 1000).toISOString()

    let domain: string
    let status: 'allowed' | 'blocked'
    let reason: string
    let rule: string

    if (isBlocked) {
      const b = BLOCKED_DOMAINS[crypto.randomInt(0, BLOCKED_DOMAINS.length)]!
      domain = b.domain
      status = 'blocked'
      reason = 'FilteredBlackList'
      rule = b.rule
    } else {
      const pool = ALLOWED_BY_ROLE[u.roleSlug] ?? ALLOWED_BY_ROLE.bod!
      domain = pool[crypto.randomInt(0, pool.length)]!
      status = 'allowed'
      reason = 'NotFilteredNotFound'
      rule = ''
    }

    await db.execute(
      `INSERT INTO nm_dns_logs
        (external_key, queried_at, client_ip, user_id, username, role_id, vlan_id, domain, query_type, status, reason, rule, elapsed_ms)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
       ON CONFLICT (external_key) DO NOTHING`,
      [
        sha256(`seed-dns-${i}-${queriedAt}-${u.ip}-${domain}`),
        queriedAt,
        u.ip,
        u.id,
        u.email,
        u.roleId,
        u.vlanId,
        domain,
        crypto.randomInt(0, 10) < 7 ? 'A' : 'AAAA',
        status,
        reason,
        rule,
        Number((1.1 + Math.random() * 24).toFixed(2)),
      ],
    )
  }

  console.log(`[seed] Data simulasi selesai: ${DEMO_USERS.length} user, sesi radacct, 48x sampel bandwidth, dan 260 log DNS.`)
}
