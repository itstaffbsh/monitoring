import crypto from 'node:crypto'

const UPPER = 'ABCDEFGHJKLMNPQRSTUVWXYZ'
const LOWER = 'abcdefghijkmnpqrstuvwxyz'
const DIGITS = '23456789'
const SYMBOLS = '!@#$%&*'
const ALL = UPPER + LOWER + DIGITS + SYMBOLS

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex')
  const derived = crypto.scryptSync(password, salt, 64).toString('hex')
  return `${salt}:${derived}`
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':')
  if (parts.length !== 2) return false
  const [salt, keyHex] = parts
  if (!salt || !keyHex) return false
  const derived = crypto.scryptSync(password, salt, 64)
  const stored = Buffer.from(keyHex, 'hex')
  if (derived.length !== stored.length) return false
  return crypto.timingSafeEqual(derived, stored)
}

function pickChar(charset: string): string {
  return charset[crypto.randomInt(0, charset.length)]!
}

export function generateSecurePassword(length = 12): string {
  const targetLen = Math.max(8, Math.min(32, length))
  const chars: string[] = [
    pickChar(UPPER),
    pickChar(LOWER),
    pickChar(DIGITS),
    pickChar(SYMBOLS),
  ]
  while (chars.length < targetLen) {
    chars.push(pickChar(ALL))
  }
  for (let i = chars.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1)
    const tmp = chars[i]!
    chars[i] = chars[j]!
    chars[j] = tmp
  }
  return chars.join('')
}

export function sha256(input: string): string {
  return crypto.createHash('sha256').update(input).digest('hex')
}
