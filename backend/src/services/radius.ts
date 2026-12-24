import crypto from 'node:crypto'
import dgram from 'node:dgram'
import { env } from '../config.js'
import type { DbClient } from '../db/index.js'
import type { RadAcctRow, RoleRow } from '../types.js'
import { getRuntimeSettings } from './settings.js'

export interface RadiusAttribute {
  attribute: string
  op: string
  value: string
}

export function buildRoleRadiusAttributes(role: Pick<
  RoleRow,
  'vlan_id' | 'interim_interval' | 'rate_limit_up' | 'rate_limit_down' | 'mikrotik_address_list' | 'mikrotik_ip_pool' | 'session_timeout'
>): RadiusAttribute[] {
  const attrs: RadiusAttribute[] = [
    { attribute: 'Tunnel-Type', op: ':=', value: 'VLAN' },
    { attribute: 'Tunnel-Medium-Type', op: ':=', value: 'IEEE-802' },
    { attribute: 'Tunnel-Private-Group-Id', op: ':=', value: String(role.vlan_id) },
    { attribute: 'Acct-Interim-Interval', op: ':=', value: String(Math.max(30, role.interim_interval || 60)) },
  ]

  const up = (role.rate_limit_up || '').trim()
  const down = (role.rate_limit_down || '').trim()
  if (up && down) {
    attrs.push({ attribute: 'Mikrotik-Rate-Limit', op: ':=', value: `${up}/${down}` })
  }

  const addrList = (role.mikrotik_address_list || '').trim()
  if (addrList) {
    attrs.push({ attribute: 'Mikrotik-Address-List', op: ':=', value: addrList })
  }

  const ipPool = (role.mikrotik_ip_pool || '').trim()
  if (ipPool) {
    attrs.push({ attribute: 'Framed-Pool', op: ':=', value: ipPool })
  }

  if (role.session_timeout && role.session_timeout > 0) {
    attrs.push({ attribute: 'Session-Timeout', op: ':=', value: String(role.session_timeout) })
  }

  return attrs
}

export async function syncRoleToRadius(
  tx: DbClient,
  role: Pick<
    RoleRow,
    'slug' | 'vlan_id' | 'interim_interval' | 'rate_limit_up' | 'rate_limit_down' | 'mikrotik_address_list' | 'mikrotik_ip_pool' | 'session_timeout'
  >,
  previousSlug?: string,
): Promise<RadiusAttribute[]> {
  if (previousSlug && previousSlug !== role.slug) {
    await tx.execute('DELETE FROM radgroupreply WHERE groupname = $1', [previousSlug])
    await tx.execute('UPDATE radusergroup SET groupname = $1 WHERE groupname = $2', [role.slug, previousSlug])
  }

  await tx.execute('DELETE FROM radgroupreply WHERE groupname = $1', [role.slug])
  const attrs = buildRoleRadiusAttributes(role)
  for (const attr of attrs) {
    await tx.execute(
      `INSERT INTO radgroupreply (groupname, attribute, op, value) VALUES ($1, $2, $3, $4)`,
      [role.slug, attr.attribute, attr.op, attr.value],
    )
  }
  return attrs
}

export async function removeRoleFromRadius(tx: DbClient, slug: string): Promise<void> {
  await tx.execute('DELETE FROM radgroupreply WHERE groupname = $1', [slug])
  await tx.execute('DELETE FROM radgroupcheck WHERE groupname = $1', [slug])
}

export async function syncUserToRadius(
  tx: DbClient,
  params: {
    email: string
    previousEmail?: string
    roleSlug: string
    status: 'active' | 'suspended'
    staticIp?: string | null
    newPassword?: string
  },
): Promise<void> {
  const email = params.email.trim().toLowerCase()
  const prevEmail = params.previousEmail?.trim().toLowerCase()

  if (prevEmail && prevEmail !== email) {
    await tx.execute('UPDATE radcheck SET username = $1 WHERE username = $2', [email, prevEmail])
    await tx.execute('UPDATE radreply SET username = $1 WHERE username = $2', [email, prevEmail])
    await tx.execute('UPDATE radusergroup SET username = $1 WHERE username = $2', [email, prevEmail])
  }

  // Cleartext-Password wajib agar EAP-PEAP/MSCHAPv2, CHAP, dan PAP semuanya berfungsi di FreeRADIUS
  if (params.newPassword !== undefined) {
    await tx.execute(
      `DELETE FROM radcheck WHERE username = $1 AND attribute = 'Cleartext-Password'`,
      [email],
    )
    await tx.execute(
      `INSERT INTO radcheck (username, attribute, op, value) VALUES ($1, 'Cleartext-Password', ':=', $2)`,
      [email, params.newPassword],
    )
  }

  // Manajemen status aktif/suspend
  await tx.execute(
    `DELETE FROM radcheck WHERE username = $1 AND attribute = 'Auth-Type'`,
    [email],
  )
  if (params.status === 'suspended') {
    await tx.execute(
      `INSERT INTO radcheck (username, attribute, op, value) VALUES ($1, 'Auth-Type', ':=', 'Reject')`,
      [email],
    )
  }

  // Pemetaan Role/VLAN FreeRADIUS group
  await tx.execute('DELETE FROM radusergroup WHERE username = $1', [email])
  await tx.execute(
    `INSERT INTO radusergroup (username, groupname, priority) VALUES ($1, $2, 1)`,
    [email, params.roleSlug],
  )

  // Static IP opsional via radreply
  await tx.execute(
    `DELETE FROM radreply WHERE username = $1 AND attribute = 'Framed-IP-Address'`,
    [email],
  )
  if (params.staticIp && params.staticIp.trim()) {
    await tx.execute(
      `INSERT INTO radreply (username, attribute, op, value) VALUES ($1, 'Framed-IP-Address', ':=', $2)`,
      [email, params.staticIp.trim()],
    )
  }
}

export async function removeUserFromRadius(tx: DbClient, email: string): Promise<void> {
  const normalized = email.trim().toLowerCase()
  await tx.execute('DELETE FROM radcheck WHERE username = $1', [normalized])
  await tx.execute('DELETE FROM radreply WHERE username = $1', [normalized])
  await tx.execute('DELETE FROM radusergroup WHERE username = $1', [normalized])
}

// ==============================================================================
// RFC 5176 RADIUS Disconnect-Request (CoA Port UDP 3799) ke MikroTik RB3011
// ==============================================================================

function encodeAttr(type: number, value: Buffer): Buffer {
  const len = 2 + value.length
  const buf = Buffer.alloc(len)
  buf[0] = type
  buf[1] = len
  value.copy(buf, 2)
  return buf
}

function encodeIpAttr(type: number, ip: string): Buffer | null {
  const parts = ip.split('.').map((p) => Number(p))
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return null
  }
  return encodeAttr(type, Buffer.from(parts))
}

export interface CoaResult {
  sent: boolean
  ack: boolean
  code?: number
  message: string
}

export async function sendCoaDisconnect(params: {
  nasIp: string
  secret: string
  port: number
  username: string
  acctSessionId?: string | null
  framedIp?: string | null
  timeoutMs?: number
}): Promise<CoaResult> {
  const attrs: Buffer[] = [encodeAttr(1, Buffer.from(params.username, 'utf8'))] // User-Name (1)

  if (params.framedIp) {
    const ipAttr = encodeIpAttr(8, params.framedIp) // Framed-IP-Address (8)
    if (ipAttr) attrs.push(ipAttr)
  }

  if (params.acctSessionId) {
    attrs.push(encodeAttr(44, Buffer.from(params.acctSessionId, 'utf8'))) // Acct-Session-Id (44)
  }

  const attrsBuf = Buffer.concat(attrs)
  const packetLen = 20 + attrsBuf.length
  const packet = Buffer.alloc(packetLen)
  const identifier = crypto.randomInt(0, 256)

  packet[0] = 40 // Disconnect-Request
  packet[1] = identifier
  packet.writeUInt16BE(packetLen, 2)
  // Request Authenticator = MD5(Code + ID + Length + 16 zero octets + Attributes + Secret)
  packet.fill(0, 4, 20)
  attrsBuf.copy(packet, 20)

  const secretBuf = Buffer.from(params.secret, 'utf8')
  const authenticator = crypto
    .createHash('md5')
    .update(packet)
    .update(secretBuf)
    .digest()
  authenticator.copy(packet, 4)

  const timeoutMs = params.timeoutMs ?? 2500

  return new Promise<CoaResult>((resolve) => {
    const socket = dgram.createSocket('udp4')
    let settled = false

    const finish = (res: CoaResult) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try {
        socket.close()
      } catch {
        // ignore close errors
      }
      resolve(res)
    }

    const timer = setTimeout(() => {
      finish({
        sent: true,
        ack: false,
        message: `Timeout (${timeoutMs}ms) menunggu balasan CoA dari ${params.nasIp}:${params.port}`,
      })
    }, timeoutMs)

    socket.on('error', (err) => {
      finish({
        sent: false,
        ack: false,
        message: `Gagal kirim UDP CoA: ${err.message}`,
      })
    })

    socket.on('message', (msg) => {
      if (msg.length < 20) {
        finish({ sent: true, ack: false, message: 'Balasan CoA tidak valid (terlalu pendek)' })
        return
      }
      const code = msg[0]
      if (code === 41) {
        finish({ sent: true, ack: true, code, message: 'Disconnect-ACK diterima dari MikroTik' })
      } else if (code === 42) {
        finish({ sent: true, ack: false, code, message: 'Disconnect-NAK: sesi tidak ditemukan di MikroTik' })
      } else {
        finish({ sent: true, ack: false, code, message: `Balasan CoA code tidak dikenal: ${code}` })
      }
    })

    socket.send(packet, params.port, params.nasIp, (err) => {
      if (err) {
        finish({
          sent: false,
          ack: false,
          message: `Gagal mengirim paket CoA ke ${params.nasIp}:${params.port}: ${err.message}`,
        })
      }
    })
  })
}

export async function disconnectUserSessions(
  db: DbClient,
  email: string,
  reason = 'Admin-Reset',
): Promise<{
  activeCount: number
  closedCount: number
  coaAttempted: number
  coaAckCount: number
  messages: string[]
}> {
  const settings = await getRuntimeSettings(db)
  const sessions = await db.query<RadAcctRow>(
    `SELECT * FROM radacct WHERE username = $1 AND acctstoptime IS NULL`,
    [email.trim().toLowerCase()],
  )

  if (sessions.length === 0) {
    return { activeCount: 0, closedCount: 0, coaAttempted: 0, coaAckCount: 0, messages: [] }
  }

  let coaAttempted = 0
  let coaAckCount = 0
  let closedCount = 0
  const messages: string[] = []
  const now = new Date().toISOString()

  for (const s of sessions) {
    const shouldSendCoa = settings.mikrotikCoaEnabled && !env.demoMode
    let closeLocal = env.demoMode || !shouldSendCoa

    if (shouldSendCoa) {
      coaAttempted++
      const res = await sendCoaDisconnect({
        nasIp: s.nasipaddress || settings.mikrotikNasIp,
        secret: settings.mikrotikRadiusSecret,
        port: settings.mikrotikCoaPort,
        username: email,
        acctSessionId: s.acctsessionid,
        framedIp: s.framedipaddress,
      })
      messages.push(res.message)
      if (res.ack) {
        coaAckCount++
        closeLocal = true
      } else {
        // Tutup record lokal tetap boleh dilakukan pada Admin-Reset jika NAK (sesi stale)
        if (res.code === 42) closeLocal = true
      }
    } else if (env.demoMode) {
      messages.push(`[DEMO] Sesi ${s.acctsessionid} diputus secara simulasi`)
    }

    if (closeLocal) {
      await db.execute(
        `UPDATE radacct SET acctstoptime = $1, acctupdatetime = $1, acctterminatecause = $2 WHERE radacctid = $3`,
        [now, reason, s.radacctid],
      )
      closedCount++
    }
  }

  return {
    activeCount: sessions.length,
    closedCount,
    coaAttempted,
    coaAckCount,
    messages,
  }
}
