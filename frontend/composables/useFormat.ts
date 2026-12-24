export function useFormat() {
  function formatBytes(bytes: number | null | undefined, decimals = 2): string {
    const val = Number(bytes || 0)
    if (!Number.isFinite(val) || val <= 0) return '0 B'
    const k = 1024
    const sizes = ['B', 'KB', 'MB', 'GB', 'TB']
    const i = Math.min(sizes.length - 1, Math.floor(Math.log(val) / Math.log(k)))
    return `${(val / Math.pow(k, i)).toFixed(i === 0 ? 0 : decimals)} ${sizes[i]}`
  }

  function formatBps(bps: number | null | undefined): string {
    const val = Number(bps || 0)
    if (!Number.isFinite(val) || val <= 0) return '0 bps'
    if (val >= 1_000_000_000) return `${(val / 1_000_000_000).toFixed(2)} Gbps`
    if (val >= 1_000_000) return `${(val / 1_000_000).toFixed(2)} Mbps`
    if (val >= 1_000) return `${(val / 1_000).toFixed(1)} Kbps`
    return `${Math.round(val)} bps`
  }

  function formatDuration(seconds: number | null | undefined): string {
    const s = Math.max(0, Math.floor(Number(seconds || 0)))
    const h = Math.floor(s / 3600)
    const m = Math.floor((s % 3600) / 60)
    const sec = s % 60
    if (h > 0) return `${h}j ${m}m`
    if (m > 0) return `${m}m ${sec}d`
    return `${sec}d`
  }

  function formatDateTime(iso: string | null | undefined): string {
    if (!iso) return '-'
    const d = new Date(iso)
    if (Number.isNaN(d.getTime())) return String(iso)
    return d.toLocaleString('id-ID', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    })
  }

  function formatTimeShort(iso: string | null | undefined): string {
    if (!iso) return '-'
    const d = new Date(iso)
    if (Number.isNaN(d.getTime())) return String(iso)
    return d.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })
  }

  function exportCsvRows(filename: string, headers: string[], rows: Array<Array<string | number | null | undefined>>) {
    const esc = (v: unknown) => {
      let str = v === null || v === undefined ? '' : String(v)
      if (/^[=+\-@\t\r]/.test(str)) str = `'${str}`
      return /[",\n\r]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str
    }
    const content = '\uFEFF' + [headers.map(esc).join(','), ...rows.map((r) => r.map(esc).join(','))].join('\r\n')
    const blob = new Blob([content], { type: 'text/csv;charset=utf-8;' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = filename
    document.body.appendChild(a)
    a.click()
    a.remove()
    URL.revokeObjectURL(a.href)
  }

  return { formatBytes, formatBps, formatDuration, formatDateTime, formatTimeShort, exportCsvRows }
}
