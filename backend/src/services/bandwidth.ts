import crypto from 'node:crypto'
import type { DbClient } from '../db/index.js'
import { toNumber } from '../types.js'
import { generateDemoDnsBurst } from './adguard.js'
import { lookupIpsByMacs, normalizeIp, normalizeMac } from './mikrotik.js'

interface ActiveSessionJoin {
  acctuniqueid: string
  username: string
  framedipaddress: string | null
  callingstationid: string | null
  acctsessiontime: number | null
  acctinputoctets: number | null
  acctoutputoctets: number | null
  role_id: number | null
  vlan_id: number | null
}

/**
 * Menghitung kecepatan upload/download (bps) dengan membandingkan byte counter
 * sesi `radacct` aktif terhadap sampel sebelumnya di `nm_bandwidth_samples`.
 */
export async function sampleBandwidth(db: DbClient): Promise<number> {
  const active = await db.query<ActiveSessionJoin>(
    `SELECT a.acctuniqueid, a.username, a.framedipaddress, a.callingstationid, a.acctsessiontime,
            a.acctinputoctets, a.acctoutputoctets,
            u.role_id, r.vlan_id
     FROM radacct a
     LEFT JOIN nm_users u ON LOWER(u.email) = LOWER(a.username)
     LEFT JOIN nm_roles r ON r.id = u.role_id
     WHERE a.acctstoptime IS NULL AND a.username IS NOT NULL`,
  )

  if (active.length === 0) return 0

  const now = new Date()
  const nowIso = now.toISOString()

  // Batch fetch latest previous bandwidth sample for all active sessions
  const prevRows = await db.query<{
    acctuniqueid: string
    total_upload_bytes: number
    total_download_bytes: number
    sampled_at: string
  }>(
    `SELECT s.acctuniqueid, s.total_upload_bytes, s.total_download_bytes, s.sampled_at
     FROM nm_bandwidth_samples s
     INNER JOIN (
       SELECT acctuniqueid, MAX(sampled_at) AS max_ts
       FROM nm_bandwidth_samples
       WHERE acctuniqueid IN (SELECT acctuniqueid FROM radacct WHERE acctstoptime IS NULL)
       GROUP BY acctuniqueid
     ) latest ON latest.acctuniqueid = s.acctuniqueid AND latest.max_ts = s.sampled_at`,
  )
  const prevMap = new Map(prevRows.map((p) => [p.acctuniqueid, p]))

  // Batch lookup MAC -> IP only for sessions lacking framedipaddress
  const macsNeedingIp = active
    .filter((s) => !normalizeIp(s.framedipaddress) && s.callingstationid)
    .map((s) => s.callingstationid)
  const dhcpIpMap = macsNeedingIp.length > 0
    ? await lookupIpsByMacs(db, macsNeedingIp)
    : new Map<string, string>()

  await db.transaction(async (tx) => {
    for (const s of active) {
      const totalUp = toNumber(s.acctinputoctets, 0)
      const totalDown = toNumber(s.acctoutputoctets, 0)
      const prev = prevMap.get(s.acctuniqueid)

      let rxBps = 0
      let txBps = 0

      if (prev) {
        const elapsedSec = Math.max(1, (now.getTime() - new Date(prev.sampled_at).getTime()) / 1000)
        const deltaUp = Math.max(0, totalUp - toNumber(prev.total_upload_bytes, 0))
        const deltaDown = Math.max(0, totalDown - toNumber(prev.total_download_bytes, 0))
        rxBps = Math.round((deltaUp * 8) / elapsedSec)
        txBps = Math.round((deltaDown * 8) / elapsedSec)
      }

      await tx.execute(
        `INSERT INTO nm_bandwidth_samples
          (username, role_id, vlan_id, acctuniqueid, rx_bps, tx_bps, total_upload_bytes, total_download_bytes, sampled_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          s.username,
          s.role_id ?? null,
          s.vlan_id ?? null,
          s.acctuniqueid,
          rxBps,
          txBps,
          totalUp,
          totalDown,
          nowIso,
        ],
      )

      const normMac = normalizeMac(s.callingstationid)
      const effectiveIp = normalizeIp(s.framedipaddress) || (normMac ? (dhcpIpMap.get(normMac) ?? null) : null)
      if (effectiveIp) {
        await tx.execute(`UPDATE nm_users SET last_ip = $1 WHERE LOWER(email) = LOWER($2)`, [effectiveIp, s.username])
      }
    }
  })

  return active.length
}

/**
 * Tick simulasi khusus DEMO_MODE agar grafik bandwidth dan log DNS terasa hidup.
 */
export async function demoTrafficTick(db: DbClient): Promise<{ sessionsUpdated: number; dnsAdded: number }> {
  const active = await db.query<ActiveSessionJoin>(
    `SELECT a.acctuniqueid, a.username, a.framedipaddress, a.callingstationid, a.acctsessiontime,
            a.acctinputoctets, a.acctoutputoctets,
            u.role_id, r.vlan_id
     FROM radacct a
     LEFT JOIN nm_users u ON LOWER(u.email) = LOWER(a.username)
     LEFT JOIN nm_roles r ON r.id = u.role_id
     WHERE a.acctstoptime IS NULL AND a.username IS NOT NULL`,
  )

  const nowIso = new Date().toISOString()

  for (const s of active) {
    // 60 detik kenaikan acak realistis per role/VLAN
    const multiplier = s.vlan_id === 10 ? 3.2 : s.vlan_id === 99 ? 0.6 : 1.5
    const addUpBytes = Math.round((crypto.randomInt(400_000, 4_500_000)) * multiplier)
    const addDownBytes = Math.round((crypto.randomInt(2_500_000, 22_000_000)) * multiplier)
    const newUp = toNumber(s.acctinputoctets, 0) + addUpBytes
    const newDown = toNumber(s.acctoutputoctets, 0) + addDownBytes
    const newDuration = toNumber(s.acctsessiontime, 0) + 60

    await db.execute(
      `UPDATE radacct
       SET acctinputoctets = $1, acctoutputoctets = $2, acctsessiontime = $3, acctupdatetime = $4
       WHERE acctuniqueid = $5`,
      [newUp, newDown, newDuration, nowIso, s.acctuniqueid],
    )
  }

  const sampled = await sampleBandwidth(db)
  const dnsAdded = await generateDemoDnsBurst(db, 8)

  return { sessionsUpdated: sampled, dnsAdded }
}
