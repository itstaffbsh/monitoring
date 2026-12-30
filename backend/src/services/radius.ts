import crypto from 'node:crypto'
import dgram from 'node:dgram'
import { env } from '../config.js'
import type { DbClient } from '../db/index.js'
import type { RadAcctRow, RoleRow } from '../types.js'
import {
  forceDisconnectManyOnMikrotikApi,
  forceDisconnectOnMikrotikApi,
  lookupIpsByMacs,
  lookupMacsByIps,
  normalizeIp,
  normalizeMac,
} from './mikrotik.js'
import { getRuntimeSettings } from './settings.js'

export interface RadiusAttribute {
  attribute: string
  op: string
  value: string
}

export function buildRoleRadiusAttributes(role: Pick<
  RoleRow,
  'interim_interval' | 'rate_limit_up' | 'rate_limit_down' | 'mikrotik_address_list' | 'mikrotik_ip_pool' | 'session_timeout'
>): RadiusAttribute[] {
  const attrs: RadiusAttribute[] = [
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

  // Opsional: hanya kirim Framed-Pool jika admin memang mengisinya (mode single-subnet mengosongkan ini)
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
    'slug' | 'interim_interval' | 'rate_limit_up' | 'rate_limit_down' | 'mikrotik_address_list' | 'mikrotik_ip_pool' | 'session_timeout'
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

const ERROR_CAUSE_LABELS: Record<number, string> = {
  401: 'Unsupported Attribute',
  402: 'Missing Attribute',
  403: 'NAS Identification Mismatch',
  404: 'Invalid Request',
  405: 'Unsupported Service',
  406: 'Unsupported Extension',
  407: 'Invalid Attribute Value',
  501: 'Administratively Prohibited',
  502: 'Request Not Routable',
  503: 'Session Context Not Found',
  504: 'Session Context Not Removable',
  505: 'Other Proxy Processing Error',
  506: 'Resources Unavailable',
}

function parseRadiusAttributes(msg: Buffer): { errorCause?: number; replyMessage?: string } {
  let offset = 20
  let errorCause: number | undefined
  let replyMessage: string | undefined

  while (offset + 2 <= msg.length) {
    const type = msg[offset]!
    const len = msg[offset + 1]!
    if (len < 2 || offset + len > msg.length) break
    const val = msg.subarray(offset + 2, offset + len)
    if (type === 101 && val.length === 4) {
      errorCause = val.readUInt32BE(0)
    } else if (type === 18 && val.length > 0) {
      replyMessage = val.toString('utf8')
    }
    offset += len
  }

  return { errorCause, replyMessage }
}

export interface CoaDisconnectPacketParams {
  nasIp?: string | null
  secret: string
  username: string
  acctSessionId?: string | null
  framedIp?: string | null
  callingStationId?: string | null
  includeNasIp?: boolean
  includeMessageAuthenticator?: boolean
  identifier?: number
}

export function buildCoaDisconnectPacket(params: CoaDisconnectPacketParams): Buffer {
  const attrs: Buffer[] = [encodeAttr(1, Buffer.from(params.username, 'utf8'))] // User-Name (1)

  if (params.includeNasIp !== false) {
    const normNasIp = normalizeIp(params.nasIp)
    if (normNasIp) {
      const nasAttr = encodeIpAttr(4, normNasIp) // NAS-IP-Address (4)
      if (nasAttr) attrs.push(nasAttr)
    }
  }

  const normFramedIp = normalizeIp(params.framedIp)
  if (normFramedIp) {
    const ipAttr = encodeIpAttr(8, normFramedIp) // Framed-IP-Address (8)
    if (ipAttr) attrs.push(ipAttr)
  }

  const calling = params.callingStationId?.trim()
  if (calling && calling !== '-') {
    attrs.push(encodeAttr(31, Buffer.from(calling, 'utf8'))) // Calling-Station-Id (31)
  }

  const sessionId = params.acctSessionId?.trim()
  if (sessionId) {
    attrs.push(encodeAttr(44, Buffer.from(sessionId, 'utf8'))) // Acct-Session-Id (44)
  }

  const includeMsgAuth = params.includeMessageAuthenticator !== false
  let msgAuthValueOffset = -1
  if (includeMsgAuth) {
    msgAuthValueOffset = 20 + attrs.reduce((sum, b) => sum + b.length, 0) + 2
    attrs.push(encodeAttr(80, Buffer.alloc(16, 0))) // Message-Authenticator (80)
  }

  const attrsBuf = Buffer.concat(attrs)
  const packetLen = 20 + attrsBuf.length
  const packet = Buffer.alloc(packetLen)
  const identifier = params.identifier ?? crypto.randomInt(0, 256)

  packet[0] = 40 // Disconnect-Request
  packet[1] = identifier & 0xff
  packet.writeUInt16BE(packetLen, 2)
  // Header Request Authenticator sementara 16 byte nol untuk RFC 5176 Section 3.4
  packet.fill(0, 4, 20)
  attrsBuf.copy(packet, 20)

  const secretBuf = Buffer.from(params.secret, 'utf8')

  // Langkah 1 (RFC 5176 Section 3.4): hitung HMAC-MD5 Message-Authenticator sebelum Request Authenticator
  if (includeMsgAuth && msgAuthValueOffset >= 20) {
    const msgAuth = crypto.createHmac('md5', secretBuf).update(packet).digest()
    msgAuth.copy(packet, msgAuthValueOffset)
  }

  // Langkah 2: Request Authenticator = MD5(Code + ID + Length + 16 zero octets + Attributes + Secret)
  const authenticator = crypto
    .createHash('md5')
    .update(packet)
    .update(secretBuf)
    .digest()
  authenticator.copy(packet, 4)

  return packet
}

export interface CoaResult {
  sent: boolean
  ack: boolean
  code?: number
  errorCause?: number
  message: string
}

export async function sendCoaDisconnect(params: {
  nasIp: string
  secret: string
  port: number
  username: string
  acctSessionId?: string | null
  framedIp?: string | null
  callingStationId?: string | null
  includeNasIp?: boolean
  includeMessageAuthenticator?: boolean
  timeoutMs?: number
}): Promise<CoaResult> {
  const packet = buildCoaDisconnectPacket(params)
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
        const { errorCause, replyMessage } = parseRadiusAttributes(msg)
        const causeLabel = errorCause !== undefined
          ? (ERROR_CAUSE_LABELS[errorCause] ? `${errorCause} (${ERROR_CAUSE_LABELS[errorCause]})` : String(errorCause))
          : null
        const details = [
          causeLabel ? `Error-Cause=${causeLabel}` : null,
          replyMessage ? replyMessage : null,
        ].filter(Boolean).join(' - ')
        finish({
          sent: true,
          ack: false,
          code,
          errorCause,
          message: `Disconnect-NAK dari MikroTik${details ? `: ${details}` : ': sesi tidak ditemukan di router'}`,
        })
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
  options?: { forceLocalClose?: boolean },
): Promise<{
  activeCount: number
  closedCount: number
  disconnected: boolean
  coaAttempted: number
  coaAckCount: number
  apiAttempted: number
  apiDisconnectedCount: number
  flushedConnections: number
  messages: string[]
  warnings: string[]
}> {
  const settings = await getRuntimeSettings(db)
  const normalizedEmail = email.trim().toLowerCase()
  const [sessions, userRow] = await Promise.all([
    db.query<RadAcctRow>(
      `SELECT * FROM radacct WHERE LOWER(username) = LOWER($1) AND acctstoptime IS NULL`,
      [normalizedEmail],
    ),
    db.queryOne<{ last_ip: string | null; static_ip: string | null }>(
      `SELECT last_ip, static_ip FROM nm_users WHERE LOWER(email) = LOWER($1) LIMIT 1`,
      [normalizedEmail],
    ),
  ])

  const shouldSendCoa = settings.mikrotikCoaEnabled && !env.demoMode
  const shouldCallApi = settings.mikrotikApiEnabled && !env.demoMode

  let coaAttempted = 0
  let coaAckCount = 0
  let apiAttempted = 0
  let apiDisconnectedCount = 0
  let flushedConnections = 0
  let closedCount = 0
  let confirmedStaleCount = 0
  const messages: string[] = []
  const warnings: string[] = []

  if (!shouldSendCoa && !shouldCallApi && !env.demoMode) {
    warnings.push(
      'RADIUS CoA dan MikroTik REST API sama-sama nonaktif. Sesi di router TIDAK diputus. Aktifkan di menu Pengaturan.',
    )
  }

  // Kumpulkan MAC/IP/port kandidat untuk pemutusan via MikroTik REST API
  const macSet = new Set<string>()
  const ipSet = new Set<string>()
  const portSet = new Set<string>()

  for (const s of sessions) {
    const mac = normalizeMac(s.callingstationid)
    if (mac) macSet.add(mac)
    const framedIp = normalizeIp(s.framedipaddress)
    if (framedIp) ipSet.add(framedIp)
    if (s.nasportid && s.nasportid !== '-') portSet.add(s.nasportid)
  }

  const userLastIp = normalizeIp(userRow?.last_ip)
  const userStaticIp = normalizeIp(userRow?.static_ip)
  const seedIps: string[] = []
  if (userLastIp) {
    ipSet.add(userLastIp)
    seedIps.push(userLastIp)
  }
  if (userStaticIp) {
    ipSet.add(userStaticIp)
    seedIps.push(userStaticIp)
  }
  if (seedIps.length > 0) {
    const macMap = await lookupMacsByIps(db, seedIps)
    for (const mac of macMap.values()) {
      macSet.add(mac)
    }
  }
  if (macSet.size > 0) {
    const ipMap = await lookupIpsByMacs(db, Array.from(macSet))
    for (const ip of ipMap.values()) {
      ipSet.add(ip)
    }
  }

  // Jalankan CoA per sesi aktif terlebih dahulu (retry hanya saat Disconnect-NAK / code 42, bukan timeout)
  const sessionResults: Array<{ session: RadAcctRow; ack: boolean; errorCause?: number }> = []
  for (const s of sessions) {
    let ack = false
    let errorCause: number | undefined

    if (shouldSendCoa) {
      const rawNasIp = normalizeIp(s.nasipaddress)
      const targetNasIp =
        rawNasIp && rawNasIp !== '127.0.0.1'
          ? rawNasIp
          : normalizeIp(settings.mikrotikNasIp) || settings.mikrotikNasIp
      const framedIp = normalizeIp(s.framedipaddress)
      const callingStationId = s.callingstationid && s.callingstationid !== '-' ? s.callingstationid : null

      coaAttempted++
      let res = await sendCoaDisconnect({
        nasIp: targetNasIp,
        secret: settings.mikrotikRadiusSecret,
        port: settings.mikrotikCoaPort,
        username: s.username || email,
        acctSessionId: s.acctsessionid,
        framedIp,
        callingStationId,
      })
      messages.push(res.message)

      if (res.code === 42 && callingStationId) {
        // Retry 1x tanpa Calling-Station-Id (format MAC / match attribute bisa berbeda di RouterOS)
        coaAttempted++
        res = await sendCoaDisconnect({
          nasIp: targetNasIp,
          secret: settings.mikrotikRadiusSecret,
          port: settings.mikrotikCoaPort,
          username: s.username || email,
          acctSessionId: s.acctsessionid,
          framedIp,
          callingStationId: null,
        })
        messages.push(`Retry CoA (tanpa Calling-Station-Id): ${res.message}`)
      }

      if (res.code === 42 && framedIp) {
        // Retry 2: minimal Hotspot CoA (User-Name + Framed-IP-Address saja, dengan Message-Authenticator)
        coaAttempted++
        res = await sendCoaDisconnect({
          nasIp: targetNasIp,
          secret: settings.mikrotikRadiusSecret,
          port: settings.mikrotikCoaPort,
          username: s.username || email,
          acctSessionId: null,
          framedIp,
          callingStationId: null,
          includeNasIp: false,
          includeMessageAuthenticator: true,
        })
        messages.push(`Retry CoA (minimal Hotspot + Msg-Auth): ${res.message}`)
      }

      if (res.code === 42) {
        // Retry 3: tanpa Message-Authenticator (beberapa versi RouterOS menolak attr 80 dengan NAK 406)
        coaAttempted++
        res = await sendCoaDisconnect({
          nasIp: targetNasIp,
          secret: settings.mikrotikRadiusSecret,
          port: settings.mikrotikCoaPort,
          username: s.username || email,
          acctSessionId: s.acctsessionid,
          framedIp,
          callingStationId: null,
          includeNasIp: false,
          includeMessageAuthenticator: false,
        })
        messages.push(`Retry CoA (tanpa Msg-Auth / NAS-IP): ${res.message}`)
      }

      if (res.ack) {
        ack = true
        coaAckCount++
      } else {
        errorCause = res.errorCause
        if (!res.sent || res.code === undefined) {
          warnings.push(`CoA ke ${targetNasIp}:${settings.mikrotikCoaPort} tidak mendapat ACK: ${res.message}`)
        }
      }
    } else if (env.demoMode) {
      ack = true
      messages.push(`[DEMO] Sesi ${s.acctsessionid} diputus secara simulasi`)
    }

    sessionResults.push({ session: s, ack, errorCause })
  }

  // Jalankan pemutusan paksa via MikroTik REST API (bahkan bila radacct sudah kosong/stale)
  let apiCleanZero = false
  if (shouldCallApi) {
    apiAttempted = 1
    const apiRes = await forceDisconnectOnMikrotikApi(db, {
      username: email,
      macAddresses: Array.from(macSet),
      ipAddresses: Array.from(ipSet),
      nasPorts: Array.from(portSet),
    })
    apiDisconnectedCount = apiRes.disconnectedDot1x + apiRes.disconnectedHotspot
    flushedConnections = apiRes.flushedConnections
    messages.push(...apiRes.messages)
    if (apiRes.error) {
      warnings.push(`MikroTik REST API sebagian gagal: ${apiRes.error}`)
    } else if (apiDisconnectedCount === 0) {
      apiCleanZero = true
      messages.push('REST API: tidak ada sesi Hotspot aktif tersisa di RB3011.')
    }
  }

  const now = new Date().toISOString()
  for (const item of sessionResults) {
    const confirmedStale = apiCleanZero && item.errorCause === 503
    if (confirmedStale) confirmedStaleCount++

    const closeLocal =
      env.demoMode ||
      item.ack ||
      apiDisconnectedCount > 0 ||
      confirmedStale ||
      Boolean(options?.forceLocalClose)

    if (closeLocal) {
      await db.execute(
        `UPDATE radacct SET acctstoptime = $1, acctupdatetime = $1, acctterminatecause = $2 WHERE radacctid = $3`,
        [now, reason, item.session.radacctid],
      )
      closedCount++
    }
  }

  if (options?.forceLocalClose && !env.demoMode && coaAckCount === 0 && apiDisconnectedCount === 0 && sessions.length > 0) {
    warnings.push('Catatan sesi ditutup secara paksa di DB lokal saja; perangkat mungkin masih aktif di MikroTik.')
  }

  const disconnected =
    env.demoMode ||
    coaAckCount > 0 ||
    apiDisconnectedCount > 0 ||
    (sessions.length > 0 && confirmedStaleCount === sessions.length)

  return {
    activeCount: sessions.length,
    closedCount,
    disconnected,
    coaAttempted,
    coaAckCount,
    apiAttempted,
    apiDisconnectedCount,
    flushedConnections,
    messages,
    warnings,
  }
}

export async function disconnectMultipleUserSessions(
  db: DbClient,
  emails: string[],
  reason = 'Bulk-Password-Reset',
): Promise<{
  sessionsClosed: number
  coaAttempted: number
  coaAck: number
  apiDisconnected: number
  flushedConnections: number
}> {
  const uniqueEmails = Array.from(
    new Set(emails.map((e) => e.trim().toLowerCase()).filter(Boolean)),
  )
  if (uniqueEmails.length === 0) {
    return { sessionsClosed: 0, coaAttempted: 0, coaAck: 0, apiDisconnected: 0, flushedConnections: 0 }
  }

  const settings = await getRuntimeSettings(db)
  const shouldSendCoa = settings.mikrotikCoaEnabled && !env.demoMode
  const shouldCallApi = settings.mikrotikApiEnabled && !env.demoMode

  // Batched lookup sesi aktif radacct & IP user
  const sessions: RadAcctRow[] = []
  const userRows: Array<{ email: string; last_ip: string | null; static_ip: string | null }> = []
  const chunkSize = 100
  for (let i = 0; i < uniqueEmails.length; i += chunkSize) {
    const chunk = uniqueEmails.slice(i, i + chunkSize)
    const placeholders = chunk.map((_, idx) => `$${idx + 1}`).join(', ')
    const [sessChunk, userChunk] = await Promise.all([
      db.query<RadAcctRow>(
        `SELECT * FROM radacct WHERE LOWER(username) IN (${placeholders}) AND acctstoptime IS NULL`,
        chunk,
      ),
      db.query<{ email: string; last_ip: string | null; static_ip: string | null }>(
        `SELECT email, last_ip, static_ip FROM nm_users WHERE LOWER(email) IN (${placeholders})`,
        chunk,
      ),
    ])
    sessions.push(...sessChunk)
    userRows.push(...userChunk)
  }

  const macSet = new Set<string>()
  const ipSet = new Set<string>()
  const seedIps: string[] = []
  for (const s of sessions) {
    const mac = normalizeMac(s.callingstationid)
    if (mac) macSet.add(mac)
    const framedIp = normalizeIp(s.framedipaddress)
    if (framedIp) ipSet.add(framedIp)
  }
  for (const u of userRows) {
    const lastIp = normalizeIp(u.last_ip)
    const staticIp = normalizeIp(u.static_ip)
    if (lastIp) {
      ipSet.add(lastIp)
      seedIps.push(lastIp)
    }
    if (staticIp) {
      ipSet.add(staticIp)
      seedIps.push(staticIp)
    }
  }
  if (seedIps.length > 0) {
    const macMap = await lookupMacsByIps(db, seedIps)
    for (const mac of macMap.values()) macSet.add(mac)
  }
  if (macSet.size > 0) {
    const ipMap = await lookupIpsByMacs(db, Array.from(macSet))
    for (const ip of ipMap.values()) ipSet.add(ip)
  }

  // Kirim CoA per sesi aktif (retry hanya pada code 42 Disconnect-NAK)
  let coaAttempted = 0
  let coaAck = 0
  const sessionResults: Array<{ radacctid: number; ack: boolean; errorCause?: number }> = []

  for (const s of sessions) {
    let ack = false
    let errorCause: number | undefined
    if (shouldSendCoa) {
      const rawNasIp = normalizeIp(s.nasipaddress)
      const targetNasIp =
        rawNasIp && rawNasIp !== '127.0.0.1'
          ? rawNasIp
          : normalizeIp(settings.mikrotikNasIp) || settings.mikrotikNasIp
      const framedIp = normalizeIp(s.framedipaddress)
      const callingStationId = s.callingstationid && s.callingstationid !== '-' ? s.callingstationid : null

      coaAttempted++
      let res = await sendCoaDisconnect({
        nasIp: targetNasIp,
        secret: settings.mikrotikRadiusSecret,
        port: settings.mikrotikCoaPort,
        username: s.username || '',
        acctSessionId: s.acctsessionid,
        framedIp,
        callingStationId,
      })
      if (res.code === 42 && framedIp) {
        coaAttempted++
        res = await sendCoaDisconnect({
          nasIp: targetNasIp,
          secret: settings.mikrotikRadiusSecret,
          port: settings.mikrotikCoaPort,
          username: s.username || '',
          acctSessionId: null,
          framedIp,
          callingStationId: null,
          includeNasIp: false,
          includeMessageAuthenticator: true,
        })
      }
      if (res.code === 42) {
        coaAttempted++
        res = await sendCoaDisconnect({
          nasIp: targetNasIp,
          secret: settings.mikrotikRadiusSecret,
          port: settings.mikrotikCoaPort,
          username: s.username || '',
          acctSessionId: s.acctsessionid,
          framedIp,
          callingStationId: null,
          includeNasIp: false,
          includeMessageAuthenticator: false,
        })
      }
      if (res.ack) {
        ack = true
        coaAck++
      } else {
        errorCause = res.errorCause
      }
    } else if (env.demoMode) {
      ack = true
    }
    sessionResults.push({ radacctid: s.radacctid, ack, errorCause })
  }

  // Panggil MikroTik REST API cukup 1 kali untuk seluruh target massal
  let apiDisconnected = 0
  let flushedConnections = 0
  let apiCleanZero = false
  if (shouldCallApi) {
    const apiRes = await forceDisconnectManyOnMikrotikApi(db, {
      usernames: uniqueEmails,
      macAddresses: Array.from(macSet),
      ipAddresses: Array.from(ipSet),
    })
    apiDisconnected = apiRes.disconnectedHotspot
    flushedConnections = apiRes.flushedConnections
    if (!apiRes.error && apiDisconnected === 0) {
      apiCleanZero = true
    }
  }

  const idsToClose = sessionResults
    .filter((r) => env.demoMode || r.ack || apiDisconnected > 0 || (apiCleanZero && r.errorCause === 503))
    .map((r) => r.radacctid)

  let sessionsClosed = 0
  if (idsToClose.length > 0) {
    const now = new Date().toISOString()
    await db.transaction(async (tx) => {
      for (let i = 0; i < idsToClose.length; i += chunkSize) {
        const chunk = idsToClose.slice(i, i + chunkSize)
        const placeholders = chunk.map((_, idx) => `$${idx + 3}`).join(', ')
        const res = await tx.execute(
          `UPDATE radacct SET acctstoptime = $1, acctupdatetime = $1, acctterminatecause = $2
           WHERE radacctid IN (${placeholders})`,
          [now, reason, ...chunk],
        )
        sessionsClosed += res.rowCount
      }
    })
  }

  return { sessionsClosed, coaAttempted, coaAck, apiDisconnected, flushedConnections }
}
