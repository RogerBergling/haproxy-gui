const STATUS_TTL_MS = 15_000
let cachedStatus = null
let cachedAt = 0

export class AiHttpError extends Error {
  constructor(status, code, message) {
    super(message)
    this.name = 'AiHttpError'
    this.status = status
    this.code = code
  }
}

async function request(path, options = {}) {
  const response = await fetch(path, {
    credentials: 'same-origin',
    cache: 'no-store',
    ...options,
    headers: {
      Accept: 'application/json',
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers || {}),
    },
  })
  const text = await response.text()
  let data = null
  try {
    data = text ? JSON.parse(text) : null
  } catch {
    data = null
  }
  if (!response.ok) {
    throw new AiHttpError(
      response.status,
      data?.code || 'request_failed',
      data?.error || `AI request failed with HTTP ${response.status}.`,
    )
  }
  return data
}

export async function getAiStatus({ force = false } = {}) {
  const now = Date.now()
  if (!force && cachedStatus && now - cachedAt < STATUS_TTL_MS) return cachedStatus
  const status = await request('/api/ai/status')
  cachedStatus = status
  cachedAt = now
  return status
}

export function clearAiStatus() {
  cachedStatus = null
  cachedAt = 0
}

export async function syncAiNav({ force = false } = {}) {
  const link = document.querySelector('[data-nav="ai"]')
  if (!link) return null
  try {
    const status = await getAiStatus({ force })
    link.hidden = !status?.enabled
    return status
  } catch {
    link.hidden = true
    cachedStatus = null
    cachedAt = 0
    return null
  }
}

export async function loginAi(username, password, csrf) {
  const status = await request('/api/auth/login', {
    method: 'POST',
    headers: { 'X-CSRF-Token': csrf },
    body: JSON.stringify({ username, password }),
  })
  cachedStatus = status
  cachedAt = Date.now()
  return status
}

export async function logoutAi(csrf) {
  const status = await request('/api/auth/logout', {
    method: 'POST',
    headers: { 'X-CSRF-Token': csrf },
    body: JSON.stringify({}),
  })
  cachedStatus = status
  cachedAt = Date.now()
  return status
}

export async function getAiModels() {
  return request('/api/ai/models')
}

export async function getAiVersions() {
  return request('/api/ai/versions')
}

export async function askAi({ question, model, version, config, csrf }) {
  return request('/api/ai/chat', {
    method: 'POST',
    headers: { 'X-CSRF-Token': csrf },
    body: JSON.stringify({
      question,
      model,
      version,
      config,
      consent: { accepted: true, sendConfig: true },
    }),
  })
}

export async function verifyAi({ model, version, question, config, csrf }) {
  return request('/api/ai/verify', {
    method: 'POST',
    headers: { 'X-CSRF-Token': csrf },
    body: JSON.stringify({
      model,
      version,
      question,
      config,
      consent: { accepted: true, sendConfig: true },
    }),
  })
}

export async function validateAi({ version, config, csrf }) {
  return request('/api/ai/validate', {
    method: 'POST',
    headers: { 'X-CSRF-Token': csrf },
    body: JSON.stringify({ version, config }),
  })
}
