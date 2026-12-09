import {
  createHmac,
  randomBytes,
  scryptSync,
  timingSafeEqual,
} from 'node:crypto'

const SESSION_COOKIE_SECURE = '__Host-haproxy_ai'
const SESSION_COOKIE_INSECURE = 'haproxy_ai_session'
const SCRYPT_N = 16_384
const SCRYPT_R = 8
const SCRYPT_P = 1
const SCRYPT_KEY_BYTES = 64
const SCRYPT_MAX_MEM = 64 * 1024 * 1024

function base64Url(buffer) {
  return Buffer.from(buffer).toString('base64url')
}

function fromBase64Url(value) {
  return Buffer.from(value, 'base64url')
}

export function hashPassword(password) {
  if (typeof password !== 'string' || password.length < 8 || password.length > 1_024) {
    throw new Error('The AI local password must be between 8 and 1024 characters.')
  }
  const salt = randomBytes(16)
  const hash = scryptSync(password, salt, SCRYPT_KEY_BYTES, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
    maxmem: SCRYPT_MAX_MEM,
  })
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${base64Url(salt)}$${base64Url(hash)}`
}

export function verifyPassword(password, encoded) {
  if (typeof password !== 'string' || typeof encoded !== 'string') return false
  const parts = encoded.split('$')
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false
  const [, n, r, p, saltPart, hashPart] = parts
  const N = Number(n)
  const rr = Number(r)
  const pp = Number(p)
  if (!Number.isInteger(N) || !Number.isInteger(rr) || !Number.isInteger(pp)) return false
  if (N < 2_048 || N > 1_048_576 || rr < 1 || rr > 32 || pp < 1 || pp > 16) return false
  try {
    const salt = fromBase64Url(saltPart ?? '')
    const expected = fromBase64Url(hashPart ?? '')
    const actual = scryptSync(password, salt, expected.length, {
      N,
      r: rr,
      p: pp,
      maxmem: SCRYPT_MAX_MEM,
    })
    return expected.length === actual.length && timingSafeEqual(expected, actual)
  } catch {
    return false
  }
}

export function parseCookies(header) {
  const cookies = {}
  if (!header) return cookies
  for (const part of header.split(';')) {
    const index = part.indexOf('=')
    if (index <= 0) continue
    const name = part.slice(0, index).trim()
    if (!name) continue
    cookies[name] = part.slice(index + 1).trim()
  }
  return cookies
}

function cookieName(secure) {
  return secure ? SESSION_COOKIE_SECURE : SESSION_COOKIE_INSECURE
}

function cookieHeader(name, value, maxAgeSeconds, secure) {
  const attributes = [
    `${name}=${value}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    `Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`,
  ]
  if (secure) attributes.push('Secure')
  return attributes.join('; ')
}

export class SessionStore {
  constructor({ ttlMs, secure, secret }) {
    this.ttlMs = ttlMs
    this.secure = secure
    this.secret = secret
    this.sessions = new Map()
    this.name = cookieName(secure)
  }

  signature(id) {
    return createHmac('sha256', this.secret).update(id).digest('base64url')
  }

  cookieValue(id) {
    return `${id}.${this.signature(id)}`
  }

  readCookie(value) {
    if (typeof value !== 'string') return null
    const separator = value.lastIndexOf('.')
    if (separator <= 0) return null
    const id = value.slice(0, separator)
    const signature = value.slice(separator + 1)
    if (!safeEqual(this.signature(id), signature)) return null
    return id
  }

  cleanup(now = Date.now()) {
    for (const [id, session] of this.sessions) {
      if (session.expiresAt <= now) this.sessions.delete(id)
    }
  }

  create(now = Date.now()) {
    this.cleanup(now)
    const id = base64Url(randomBytes(32))
    const session = {
      id,
      csrf: base64Url(randomBytes(24)),
      authenticated: false,
      user: null,
      createdAt: now,
      expiresAt: now + this.ttlMs,
    }
    this.sessions.set(id, session)
    return session
  }

  get(id) {
    if (!id) return null
    const session = this.sessions.get(id)
    if (!session) return null
    if (session.expiresAt <= Date.now()) {
      this.sessions.delete(id)
      return null
    }
    return session
  }

  getOrCreate(req, res) {
    const cookies = parseCookies(req.headers.cookie)
    const id = this.readCookie(cookies[this.name])
    const existing = this.get(id)
    if (existing) return existing
    const session = this.create()
    res.setHeader(
      'Set-Cookie',
      cookieHeader(this.name, this.cookieValue(session.id), this.ttlMs / 1_000, this.secure),
    )
    return session
  }

  refresh(res, session) {
    res.setHeader(
      'Set-Cookie',
      cookieHeader(this.name, this.cookieValue(session.id), this.ttlMs / 1_000, this.secure),
    )
  }

  clear(res) {
    res.setHeader('Set-Cookie', cookieHeader(this.name, '', 0, this.secure))
  }

  destroy(session) {
    if (session) this.sessions.delete(session.id)
  }
}

export function safeEqual(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string') return false
  const a = Buffer.from(left)
  const b = Buffer.from(right)
  return a.length === b.length && timingSafeEqual(a, b)
}

export function csrfMatches(session, token) {
  return Boolean(session && typeof token === 'string' && safeEqual(session.csrf, token))
}

export function clientIp(req, trustProxy) {
  if (trustProxy) {
    const real = req.headers['x-real-ip']
    if (typeof real === 'string' && real.trim()) return real.trim().slice(0, 200)
  }
  return req.socket.remoteAddress ?? 'unknown'
}

export class FixedWindowLimiter {
  constructor(max, windowMs) {
    this.max = max
    this.windowMs = windowMs
    this.buckets = new Map()
  }

  check(key, now = Date.now()) {
    const bucket = this.buckets.get(key)
    if (!bucket || bucket.resetAt <= now) {
      this.buckets.set(key, { count: 1, resetAt: now + this.windowMs })
      return true
    }
    if (bucket.count >= this.max) return false
    bucket.count += 1
    return true
  }

  reset(key) {
    this.buckets.delete(key)
  }
}

export function sameOrigin(req, publicOrigin) {
  const origin = req.headers.origin
  if (!origin) return true
  try {
    const parsed = new URL(origin)
    if (publicOrigin) return parsed.origin === new URL(publicOrigin).origin
    const host = req.headers.host
    return typeof host === 'string' && parsed.host === host
  } catch {
    return false
  }
}
