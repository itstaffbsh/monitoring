import zlib from 'node:zlib'

export interface ParsedImportUserRow {
  rowNumber: number
  fullName: string
  email: string
  department: string
  notes: string
}

export interface SkippedImportRow {
  rowNumber: number
  fullName: string
  email: string
  reason: string
}

export interface ParseSpreadsheetResult {
  rows: ParsedImportUserRow[]
  skipped: SkippedImportRow[]
  totalDataRows: number
}

const MAX_ENTRY_BYTES = 20 * 1024 * 1024
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

const LEGACY_XLS_MAGIC = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])

const HEADER_ALIASES: Record<'fullName' | 'email' | 'department' | 'notes', Set<string>> = {
  fullName: new Set([
    'nama',
    'nama lengkap',
    'full name',
    'fullname',
    'name',
    'karyawan',
    'nama karyawan',
    'nama user',
    'user',
  ]),
  email: new Set([
    'email',
    'e mail',
    'alamat email',
    'username',
    'user email',
    'mail',
    'akun',
  ]),
  department: new Set([
    'departemen',
    'department',
    'divisi',
    'division',
    'bagian',
    'unit',
    'jabatan',
    'dept',
  ]),
  notes: new Set([
    'catatan',
    'notes',
    'note',
    'keterangan',
    'ket',
    'deskripsi',
  ]),
}

interface ZipEntry {
  name: string
  method: number
  compressedSize: number
  uncompressedSize: number
  localHeaderOffset: number
}

function unescapeXml(raw: string): string {
  return raw
    .replace(/&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/g, (_match, entity: string) => {
      if (entity === 'amp') return '&'
      if (entity === 'lt') return '<'
      if (entity === 'gt') return '>'
      if (entity === 'quot') return '"'
      if (entity === 'apos') return "'"
      if (entity.startsWith('#x') || entity.startsWith('#X')) {
        const cp = Number.parseInt(entity.slice(2), 16)
        return Number.isFinite(cp) ? String.fromCodePoint(cp) : ''
      }
      if (entity.startsWith('#')) {
        const cp = Number.parseInt(entity.slice(1), 10)
        return Number.isFinite(cp) ? String.fromCodePoint(cp) : ''
      }
      return ''
    })
    .replace(/_x([0-9a-fA-F]{4})_/g, (_match, hex: string) => {
      const code = Number.parseInt(hex, 16)
      if (code === 0x0d || code === 0x0a || code === 0x09) return String.fromCharCode(code)
      return _match
    })
}

function escapeXml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

function readZipEntries(buf: Buffer): Map<string, ZipEntry> {
  const minEocdSize = 22
  if (buf.length < minEocdSize) {
    throw new Error('File .xlsx tidak valid atau rusak.')
  }

  const searchStart = Math.max(0, buf.length - 65557)
  let eocdOffset = -1
  for (let i = buf.length - minEocdSize; i >= searchStart; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i
      break
    }
  }
  if (eocdOffset === -1) {
    throw new Error('Struktur ZIP pada file .xlsx tidak ditemukan.')
  }

  const cdCount = buf.readUInt16LE(eocdOffset + 10)
  const cdSize = buf.readUInt32LE(eocdOffset + 12)
  const cdOffset = buf.readUInt32LE(eocdOffset + 16)
  if (cdCount === 0xffff || cdOffset === 0xffffffff || cdOffset + cdSize > buf.length) {
    throw new Error('Ukuran atau struktur file .xlsx tidak didukung.')
  }

  const entries = new Map<string, ZipEntry>()
  let ptr = cdOffset
  for (let i = 0; i < cdCount; i++) {
    if (ptr + 46 > buf.length || buf.readUInt32LE(ptr) !== 0x02014b50) {
      throw new Error('Central directory file .xlsx tidak valid.')
    }
    const method = buf.readUInt16LE(ptr + 10)
    const compressedSize = buf.readUInt32LE(ptr + 20)
    const uncompressedSize = buf.readUInt32LE(ptr + 24)
    const fileNameLen = buf.readUInt16LE(ptr + 28)
    const extraLen = buf.readUInt16LE(ptr + 30)
    const commentLen = buf.readUInt16LE(ptr + 32)
    const localHeaderOffset = buf.readUInt32LE(ptr + 42)
    const nameStart = ptr + 46
    const nameEnd = nameStart + fileNameLen
    if (nameEnd > buf.length) {
      throw new Error('Header nama file dalam .xlsx terpotong.')
    }
    const name = buf.subarray(nameStart, nameEnd).toString('utf8').replace(/\\/g, '/')
    entries.set(name, {
      name,
      method,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
    })
    ptr = nameEnd + extraLen + commentLen
  }

  return entries
}

function extractZipEntry(buf: Buffer, entry: ZipEntry): Buffer {
  const lh = entry.localHeaderOffset
  if (lh + 30 > buf.length || buf.readUInt32LE(lh) !== 0x04034b50) {
    throw new Error(`Header entri "${entry.name}" di dalam .xlsx tidak valid.`)
  }
  const localNameLen = buf.readUInt16LE(lh + 26)
  const localExtraLen = buf.readUInt16LE(lh + 28)
  const dataStart = lh + 30 + localNameLen + localExtraLen
  const dataEnd = dataStart + entry.compressedSize
  if (dataEnd > buf.length) {
    throw new Error(`Data entri "${entry.name}" di dalam .xlsx terpotong.`)
  }
  if (entry.uncompressedSize > MAX_ENTRY_BYTES) {
    throw new Error('Ukuran isi file .xlsx melebihi batas aman 20 MB.')
  }

  const slice = buf.subarray(dataStart, dataEnd)
  if (entry.method === 0) {
    if (slice.length > MAX_ENTRY_BYTES) {
      throw new Error('Ukuran isi file .xlsx melebihi batas aman 20 MB.')
    }
    return slice
  }
  if (entry.method === 8) {
    return zlib.inflateRawSync(slice, { maxOutputLength: MAX_ENTRY_BYTES })
  }
  throw new Error(`Metode kompresi ZIP (${entry.method}) pada file .xlsx tidak didukung.`)
}

function normalizeZipPath(target: string): string {
  const clean = target.replace(/\\/g, '/').replace(/^\/+/, '')
  const parts = (clean.startsWith('xl/') ? clean : `xl/${clean}`).split('/')
  const resolved: string[] = []
  for (const part of parts) {
    if (!part || part === '.') continue
    if (part === '..') resolved.pop()
    else resolved.push(part)
  }
  return resolved.join('/')
}

function resolveFirstWorksheetPath(buf: Buffer, entries: Map<string, ZipEntry>): string | null {
  const wbEntry = entries.get('xl/workbook.xml')
  const relsEntry = entries.get('xl/_rels/workbook.xml.rels')
  if (wbEntry && relsEntry) {
    const wbXml = extractZipEntry(buf, wbEntry).toString('utf8')
    const relsXml = extractZipEntry(buf, relsEntry).toString('utf8')
    const sheetMatch = wbXml.match(/<(?:\w+:)?sheet\b[^>]*>/i)
    if (sheetMatch) {
      const rIdMatch = sheetMatch[0].match(/\b(?:r:)?id\s*=\s*"([^"]+)"/i)
      const rId = rIdMatch?.[1]
      if (rId) {
        const relRegex = /<(?:\w+:)?Relationship\b[^>]*>/gi
        let relTag: RegExpExecArray | null
        while ((relTag = relRegex.exec(relsXml)) !== null) {
          const idAttr = relTag[0].match(/\bId\s*=\s*"([^"]+)"/i)?.[1]
          const targetAttr = relTag[0].match(/\bTarget\s*=\s*"([^"]+)"/i)?.[1]
          if (idAttr === rId && targetAttr) {
            const candidate = normalizeZipPath(targetAttr)
            if (entries.has(candidate)) return candidate
          }
        }
      }
    }
  }

  if (entries.has('xl/worksheets/sheet1.xml')) return 'xl/worksheets/sheet1.xml'
  const sortedSheets = Array.from(entries.keys())
    .filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(k))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
  return sortedSheets[0] ?? null
}

function parseSharedStrings(xml: string): string[] {
  const strings: string[] = []
  const siRegex = /<(?:\w+:)?si\b[^>]*>([\s\S]*?)<\/(?:\w+:)?si>/gi
  let siMatch: RegExpExecArray | null
  while ((siMatch = siRegex.exec(xml)) !== null) {
    // Strip phonetic runs (<rPh>...</rPh>) so Asian/ruby annotations do not pollute text
    const body = (siMatch[1] || '').replace(/<(?:\w+:)?rPh\b[\s\S]*?<\/(?:\w+:)?rPh>/gi, '')
    const parts: string[] = []
    const tRegex = /<(?:\w+:)?t\b[^>]*>([\s\S]*?)<\/(?:\w+:)?t>/gi
    let tMatch: RegExpExecArray | null
    while ((tMatch = tRegex.exec(body)) !== null) {
      parts.push(unescapeXml(tMatch[1] || ''))
    }
    strings.push(parts.join(''))
  }
  return strings
}

function colRefToIndex(ref: string): number {
  const letters = ref.match(/^[A-Za-z]+/)?.[0]?.toUpperCase()
  if (!letters) return -1
  let index = 0
  for (let i = 0; i < letters.length; i++) {
    index = index * 26 + (letters.charCodeAt(i) - 64)
  }
  return index - 1
}

function parseWorksheetXml(xml: string, sharedStrings: string[]): string[][] {
  const matrix: string[][] = []
  const rowRegex = /<(?:\w+:)?row\b[^>]*>([\s\S]*?)<\/(?:\w+:)?row>/gi
  const cellRegex = /<(?:\w+:)?c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/gi
  let rowMatch: RegExpExecArray | null
  while ((rowMatch = rowRegex.exec(xml)) !== null) {
    const rowBody = rowMatch[1] || ''
    const row: string[] = []
    let nextCol = 0
    cellRegex.lastIndex = 0
    let cellMatch: RegExpExecArray | null
    while ((cellMatch = cellRegex.exec(rowBody)) !== null) {
      const attrs = cellMatch[1] || ''
      const inner = cellMatch[2] || ''
      const rAttr = attrs.match(/\br\s*=\s*"([^"]+)"/i)?.[1]
      const colIdx = rAttr ? colRefToIndex(rAttr) : nextCol
      const targetIdx = colIdx >= 0 ? colIdx : nextCol
      nextCol = targetIdx + 1

      if (!inner) {
        row[targetIdx] = ''
        continue
      }

      const typeAttr = attrs.match(/\bt\s*=\s*"([^"]+)"/i)?.[1] || ''
      let value = ''
      if (typeAttr === 'inlineStr') {
        const parts: string[] = []
        const tRegex = /<(?:\w+:)?t\b[^>]*>([\s\S]*?)<\/(?:\w+:)?t>/gi
        let tMatch: RegExpExecArray | null
        while ((tMatch = tRegex.exec(inner)) !== null) {
          parts.push(unescapeXml(tMatch[1] || ''))
        }
        value = parts.join('')
      } else {
        const vMatch = inner.match(/<(?:\w+:)?v\b[^>]*>([\s\S]*?)<\/(?:\w+:)?v>/i)
        const rawVal = vMatch ? unescapeXml(vMatch[1] || '') : ''
        if (typeAttr === 's') {
          const strIdx = Number.parseInt(rawVal, 10)
          value = Number.isInteger(strIdx) && strIdx >= 0 ? (sharedStrings[strIdx] ?? '') : ''
        } else if (typeAttr === 'b') {
          value = rawVal === '1' ? 'true' : 'false'
        } else {
          value = rawVal
        }
      }

      while (row.length < targetIdx) row.push('')
      row[targetIdx] = value
    }
    matrix.push(row)
  }
  return matrix
}

function parseXlsxBuffer(buf: Buffer): string[][] {
  const entries = readZipEntries(buf)
  const sheetPath = resolveFirstWorksheetPath(buf, entries)
  if (!sheetPath) {
    throw new Error('Sheet pertama tidak ditemukan di dalam file .xlsx.')
  }
  const sharedEntry = entries.get('xl/sharedStrings.xml')
  const sharedStrings = sharedEntry ? parseSharedStrings(extractZipEntry(buf, sharedEntry).toString('utf8')) : []
  const sheetXml = extractZipEntry(buf, entries.get(sheetPath)!).toString('utf8')
  return parseWorksheetXml(sheetXml, sharedStrings)
}

function detectDelimiter(text: string): string {
  const lines = text.split(/\r\n|\n|\r/)
  const firstLine = lines.find((l) => l.trim().length > 0) || ''
  const counts = { ',': 0, ';': 0, '\t': 0 }
  let inQuotes = false
  for (let i = 0; i < firstLine.length; i++) {
    const ch = firstLine[i]
    if (ch === '"') {
      if (inQuotes && firstLine[i + 1] === '"') i++
      else inQuotes = !inQuotes
    } else if (!inQuotes && (ch === ',' || ch === ';' || ch === '\t')) {
      counts[ch]++
    }
  }
  if (counts['\t'] > counts[';'] && counts['\t'] > counts[',']) return '\t'
  if (counts[';'] > counts[',']) return ';'
  return ','
}

function parseCsvText(rawText: string): string[][] {
  const text = rawText.replace(/^\uFEFF/, '')
  const delimiter = detectDelimiter(text)
  const matrix: string[][] = []
  let row: string[] = []
  let cell = ''
  let inQuotes = false

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"'
          i++
        } else {
          inQuotes = false
        }
      } else {
        cell += ch
      }
      continue
    }

    if (ch === '"') {
      inQuotes = true
    } else if (ch === delimiter) {
      row.push(cell)
      cell = ''
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i++
      row.push(cell)
      matrix.push(row)
      row = []
      cell = ''
    } else if (ch === '\n') {
      row.push(cell)
      matrix.push(row)
      row = []
      cell = ''
    } else {
      cell += ch
    }
  }

  if (cell.length > 0 || row.length > 0) {
    row.push(cell)
    matrix.push(row)
  }
  return matrix
}

function normalizeHeader(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
}

function deriveNameFromEmail(email: string): string {
  const local = email.split('@')[0] || email
  const pretty = local
    .replace(/[._+-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ')
  return (pretty.length >= 2 ? pretty : local).slice(0, 100)
}

function extractUserRows(matrix: string[][]): ParseSpreadsheetResult {
  let firstNonEmptyIdx = -1
  for (let i = 0; i < matrix.length; i++) {
    if (matrix[i]!.some((c) => String(c ?? '').trim().length > 0)) {
      firstNonEmptyIdx = i
      break
    }
  }
  if (firstNonEmptyIdx === -1) {
    return { rows: [], skipped: [], totalDataRows: 0 }
  }

  const headerRow = matrix[firstNonEmptyIdx]!
  let nameIdx = -1
  let emailIdx = -1
  let deptIdx = -1
  let notesIdx = -1

  headerRow.forEach((cell, idx) => {
    const norm = normalizeHeader(String(cell ?? ''))
    if (!norm) return
    if (emailIdx === -1 && HEADER_ALIASES.email.has(norm)) emailIdx = idx
    else if (nameIdx === -1 && HEADER_ALIASES.fullName.has(norm)) nameIdx = idx
    else if (deptIdx === -1 && HEADER_ALIASES.department.has(norm)) deptIdx = idx
    else if (notesIdx === -1 && HEADER_ALIASES.notes.has(norm)) notesIdx = idx
  })

  let dataStartIdx = firstNonEmptyIdx + 1
  if (emailIdx === -1 && nameIdx === -1) {
    const col0HasAt = String(headerRow[0] ?? '').includes('@')
    const col1HasAt = String(headerRow[1] ?? '').includes('@')
    if (col0HasAt || col1HasAt) {
      dataStartIdx = firstNonEmptyIdx
      if (col0HasAt) {
        emailIdx = 0
        nameIdx = 1
        deptIdx = 2
        notesIdx = 3
      } else {
        nameIdx = 0
        emailIdx = 1
        deptIdx = 2
        notesIdx = 3
      }
    } else {
      throw new Error('Header kolom Email tidak ditemukan. Gunakan kolom "Nama Lengkap" dan "Email" atau unduh template Excel.')
    }
  } else if (emailIdx === -1) {
    throw new Error('Kolom "Email" tidak ditemukan pada baris header file.')
  }

  const rows: ParsedImportUserRow[] = []
  const skipped: SkippedImportRow[] = []
  const seenEmails = new Set<string>()
  let totalDataRows = 0

  for (let i = dataStartIdx; i < matrix.length; i++) {
    const rawRow = matrix[i]!
    const hasAnyValue = rawRow.some((c) => String(c ?? '').trim().length > 0)
    if (!hasAnyValue) continue
    totalDataRows++

    const rowNumber = i + 1
    const rawEmail = String(rawRow[emailIdx] ?? '').trim().toLowerCase()
    const rawName = nameIdx >= 0 ? String(rawRow[nameIdx] ?? '').trim() : ''
    const department = deptIdx >= 0 ? String(rawRow[deptIdx] ?? '').trim().slice(0, 80) : ''
    const notes = notesIdx >= 0 ? String(rawRow[notesIdx] ?? '').trim().slice(0, 300) : ''

    if (!rawEmail) {
      skipped.push({ rowNumber, fullName: rawName, email: '', reason: 'Email kosong' })
      continue
    }
    if (rawEmail.length > 120 || !EMAIL_REGEX.test(rawEmail)) {
      skipped.push({ rowNumber, fullName: rawName, email: rawEmail, reason: 'Format email tidak valid' })
      continue
    }
    if (seenEmails.has(rawEmail)) {
      skipped.push({ rowNumber, fullName: rawName, email: rawEmail, reason: 'Email duplikat di dalam file' })
      continue
    }
    seenEmails.add(rawEmail)

    const fullName = rawName.length >= 2 ? rawName.slice(0, 100) : deriveNameFromEmail(rawEmail)
    rows.push({
      rowNumber,
      fullName,
      email: rawEmail,
      department,
      notes,
    })
  }

  return { rows, skipped, totalDataRows }
}

export function parseUsersSpreadsheet(buffer: Buffer, filename: string): ParseSpreadsheetResult {
  if (buffer.length === 0) {
    throw new Error('File yang diunggah kosong.')
  }
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(LEGACY_XLS_MAGIC)) {
    throw new Error('Format .xls (Excel 97-2003) tidak didukung. Simpan file sebagai .xlsx (Excel Workbook) atau .csv terlebih dahulu.')
  }

  const lowerName = (filename || '').toLowerCase()
  const isZip = buffer.length >= 4 && buffer[0] === 0x50 && buffer[1] === 0x4b && (buffer[2] === 0x03 || buffer[2] === 0x05)
  const matrix = isZip || lowerName.endsWith('.xlsx')
    ? parseXlsxBuffer(buffer)
    : parseCsvText(buffer.toString('utf8'))

  return extractUserRows(matrix)
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let i = 0; i < 256; i++) {
    let c = i
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
    }
    table[i] = c >>> 0
  }
  return table
})()

function crc32(buf: Buffer): number {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) {
    c = CRC32_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8)
  }
  return (c ^ 0xffffffff) >>> 0
}

function buildZip(files: Array<{ name: string; content: string | Buffer }>): Buffer {
  const localParts: Buffer[] = []
  const centralParts: Buffer[] = []
  let offset = 0

  for (const file of files) {
    const nameBuf = Buffer.from(file.name, 'utf8')
    const dataBuf = Buffer.isBuffer(file.content) ? file.content : Buffer.from(file.content, 'utf8')
    const compressedBuf = zlib.deflateRawSync(dataBuf)
    const checksum = crc32(dataBuf)

    const localHeader = Buffer.alloc(30)
    localHeader.writeUInt32LE(0x04034b50, 0)
    localHeader.writeUInt16LE(20, 4) // version needed
    localHeader.writeUInt16LE(0, 6) // flags
    localHeader.writeUInt16LE(8, 8) // deflate
    localHeader.writeUInt16LE(0, 10) // mod time
    localHeader.writeUInt16LE(0x5421, 12) // mod date
    localHeader.writeUInt32LE(checksum, 14)
    localHeader.writeUInt32LE(compressedBuf.length, 18)
    localHeader.writeUInt32LE(dataBuf.length, 22)
    localHeader.writeUInt16LE(nameBuf.length, 26)
    localHeader.writeUInt16LE(0, 28) // extra length

    localParts.push(localHeader, nameBuf, compressedBuf)

    const centralHeader = Buffer.alloc(46)
    centralHeader.writeUInt32LE(0x02014b50, 0)
    centralHeader.writeUInt16LE(20, 4) // version made by
    centralHeader.writeUInt16LE(20, 6) // version needed
    centralHeader.writeUInt16LE(0, 8) // flags
    centralHeader.writeUInt16LE(8, 10) // deflate
    centralHeader.writeUInt16LE(0, 12) // mod time
    centralHeader.writeUInt16LE(0x5421, 14) // mod date
    centralHeader.writeUInt32LE(checksum, 16)
    centralHeader.writeUInt32LE(compressedBuf.length, 20)
    centralHeader.writeUInt32LE(dataBuf.length, 24)
    centralHeader.writeUInt16LE(nameBuf.length, 28)
    centralHeader.writeUInt16LE(0, 30) // extra length
    centralHeader.writeUInt16LE(0, 32) // comment length
    centralHeader.writeUInt16LE(0, 34) // disk number
    centralHeader.writeUInt16LE(0, 36) // internal attr
    centralHeader.writeUInt32LE(0, 38) // external attr
    centralHeader.writeUInt32LE(offset, 42)

    centralParts.push(centralHeader, nameBuf)
    offset += localHeader.length + nameBuf.length + compressedBuf.length
  }

  const centralBuf = Buffer.concat(centralParts)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(0, 4)
  eocd.writeUInt16LE(0, 6)
  eocd.writeUInt16LE(files.length, 8)
  eocd.writeUInt16LE(files.length, 10)
  eocd.writeUInt32LE(centralBuf.length, 12)
  eocd.writeUInt32LE(offset, 16)
  eocd.writeUInt16LE(0, 20)

  return Buffer.concat([...localParts, centralBuf, eocd])
}

function buildInlineCell(col: string, rowNum: number, value: string): string {
  return `<c r="${col}${rowNum}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(value)}</t></is></c>`
}

export function buildUsersImportTemplateXlsx(): Buffer {
  const sampleRows = [
    ['Nama Lengkap', 'Email', 'Departemen', 'Catatan'],
    ['Andi Pratama', 'andi.pratama@company.local', 'Operasional', 'Contoh user 1'],
    ['Sari Dewi', 'sari.dewi@company.local', 'Finance', 'Contoh user 2'],
  ]
  const cols = ['A', 'B', 'C', 'D']
  const rowsXml = sampleRows
    .map((r, rIdx) => {
      const rowNum = rIdx + 1
      const cells = r.map((val, cIdx) => buildInlineCell(cols[cIdx]!, rowNum, val)).join('')
      return `<row r="${rowNum}">${cells}</row>`
    })
    .join('')

  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
</Types>`

  const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`

  const workbook = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="Users" sheetId="1" r:id="rId1"/>
  </sheets>
</workbook>`

  const workbookRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
</Relationships>`

  const sheet1 = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>${rowsXml}</sheetData>
</worksheet>`

  return buildZip([
    { name: '[Content_Types].xml', content: contentTypes },
    { name: '_rels/.rels', content: rootRels },
    { name: 'xl/workbook.xml', content: workbook },
    { name: 'xl/_rels/workbook.xml.rels', content: workbookRels },
    { name: 'xl/worksheets/sheet1.xml', content: sheet1 },
  ])
}
