import { randomUUID } from 'node:crypto'

export class AiError extends Error {
  constructor(status, code, message) {
    super(message)
    this.name = 'AiError'
    this.status = status
    this.code = code
  }
}

const SUPPORTED_PROTOCOLS = ['chat-completions', 'responses', 'messages', 'generate-content']
const USER_AGENT = 'haproxy-workbench/1.10.0'

let modelsCache = null

function timeoutSignal(ms) {
  if (typeof AbortSignal.timeout === 'function') return AbortSignal.timeout(ms)
  const controller = new AbortController()
  setTimeout(() => controller.abort(), ms).unref?.()
  return controller.signal
}

function upstreamDetail(data, status) {
  const record = data && typeof data === 'object' ? data : null
  const error = record?.error
  if (typeof error === 'string') return error
  if (error && typeof error === 'object') {
    const type = typeof error.type === 'string' ? error.type : ''
    const message = typeof error.message === 'string' ? error.message : ''
    if (type && message) return `${type}: ${message}`
    if (message) return message
    if (type) return type
  }
  for (const key of ['message', 'detail', 'type']) {
    if (typeof record?.[key] === 'string') return record[key]
  }
  if (typeof record?.raw === 'string') return record.raw
  return `HTTP ${status}`
}

async function fetchJson(url, options, timeoutMs) {
  let response
  try {
    response = await fetch(url, { ...options, signal: timeoutSignal(timeoutMs) })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Network failure'
    const timedOut =
      error instanceof Error &&
      (error.name === 'AbortError' ||
        error.name === 'TimeoutError' ||
        /aborted|timed out|timeout/i.test(message))
    throw new AiError(
      timedOut ? 504 : 502,
      timedOut ? 'opencode_timeout' : 'opencode_unreachable',
      timedOut
        ? `OpenCode did not answer before the ${Math.round(timeoutMs / 1_000)}s timeout. Increase AI_TIMEOUT_MS and retry.`
        : `OpenCode could not be reached: ${message}`,
    )
  }
  const text = await response.text()
  let data = null
  try {
    data = text ? JSON.parse(text) : null
  } catch {
    data = { raw: text.slice(0, 500) }
  }
  if (!response.ok) {
    const detail = upstreamDetail(data, response.status)
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 300)
    console.error(`OpenCode API ${response.status}: ${detail}`)
    throw new AiError(
      502,
      'opencode_error',
      `OpenCode request failed: ${detail}`,
    )
  }
  return data
}

function modelProtocol(model) {
  if (!model || typeof model !== 'object' || !model.api || typeof model.api !== 'object') {
    return null
  }
  for (const protocol of SUPPORTED_PROTOCOLS) {
    const api = model.api[protocol]
    if (api && typeof api.base_url === 'string') {
      return { protocol, baseUrl: api.base_url }
    }
  }
  return null
}

function publicModel(model, provider, defaultModel) {
  const selected = modelProtocol(model)
  if (!selected) return null
  return {
    id: model.id,
    name: model.name || model.id,
    provider,
    protocol: selected.protocol,
    context: model.limit?.context ?? null,
    output: model.limit?.output ?? null,
    default: model.id === defaultModel,
  }
}

function flattenModels(data, defaultModel) {
  if (!data || typeof data !== 'object') return []
  const models = []
  for (const [providerId, provider] of Object.entries(data)) {
    if (!provider || typeof provider !== 'object' || !provider.models) continue
    for (const [modelId, model] of Object.entries(provider.models)) {
      if (!model || typeof model !== 'object') continue
      if (model.type !== 'chat') continue
      const id = typeof model.id === 'string' ? model.id : modelId
      const publicEntry = publicModel({ ...model, id }, provider.name || providerId, defaultModel)
      if (!publicEntry) continue
      models.push({ ...publicEntry, internal: { ...model, id } })
    }
  }
  models.sort((a, b) => {
    if (a.default !== b.default) return a.default ? -1 : 1
    return a.name.localeCompare(b.name)
  })
  return models
}

export async function getConsoleModels(config, { force = false } = {}) {
  const now = Date.now()
  if (
    !force &&
    modelsCache &&
    modelsCache.key === config.openCode.apiKey &&
    modelsCache.expiresAt > now
  ) {
    return modelsCache.models
  }
  if (!config.openCode.apiKey) {
    throw new AiError(503, 'ai_not_configured', 'OpenCode API key is not configured.')
  }
  const data = await fetchJson(
    config.openCode.modelsUrl,
    {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${config.openCode.apiKey}`,
        Accept: 'application/json',
        'Cache-Control': 'no-store',
      },
    },
    config.timeoutMs,
  )
  const models = flattenModels(data, config.openCode.defaultModel)
  if (models.length === 0) {
    throw new AiError(502, 'no_models', 'No supported chat models are available in this OpenCode workspace.')
  }
  modelsCache = {
    key: config.openCode.apiKey,
    expiresAt: now + config.modelsCacheMs,
    models,
  }
  return models
}

export function publicModels(models) {
  return models.map((model) => ({
    id: model.id,
    name: model.name,
    provider: model.provider,
    protocol: model.protocol,
    context: model.context,
    output: model.output,
    default: model.default,
  }))
}

function messageContent(value) {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) {
    return value
      .map((item) => {
        if (typeof item === 'string') return item
        if (item && typeof item === 'object' && typeof item.text === 'string') return item.text
        return ''
      })
      .join('')
  }
  return ''
}

function extractAnswer(protocol, data) {
  if (!data || typeof data !== 'object') return ''
  if (protocol === 'chat-completions') {
    return messageContent(data.choices?.[0]?.message?.content)
  }
  if (protocol === 'responses') {
    if (typeof data.output_text === 'string') return data.output_text
    if (Array.isArray(data.output)) {
      return data.output
        .flatMap((item) => (Array.isArray(item?.content) ? item.content : []))
        .map((item) => (typeof item?.text === 'string' ? item.text : ''))
        .join('')
    }
    return ''
  }
  if (protocol === 'messages') {
    return messageContent(data.content)
  }
  if (protocol === 'generate-content') {
    return messageContent(data.candidates?.[0]?.content?.parts)
  }
  return ''
}

function requestHeaders(sessionId) {
  return {
    'Content-Type': 'application/json',
    'User-Agent': USER_AGENT,
    'x-opencode-session': sessionId || randomUUID(),
  }
}

function requestForModel(model, protocol, baseUrl, prompt, maxTokens, sessionId) {
  if (protocol === 'chat-completions') {
    return {
      url: `${baseUrl.replace(/\/$/, '')}/chat/completions`,
      headers: requestHeaders(sessionId),
      body: {
        model: model.id,
        messages: [
          { role: 'system', content: prompt.system },
          { role: 'user', content: prompt.user },
        ],
        max_tokens: maxTokens,
        temperature: 0.2,
        stream: false,
      },
    }
  }
  if (protocol === 'responses') {
    return {
      url: `${baseUrl.replace(/\/$/, '')}/responses`,
      headers: requestHeaders(sessionId),
      body: {
        model: model.id,
        input: [
          { role: 'system', content: prompt.system },
          { role: 'user', content: prompt.user },
        ],
        max_output_tokens: maxTokens,
      },
    }
  }
  if (protocol === 'messages') {
    return {
      url: `${baseUrl.replace(/\/$/, '')}/messages`,
      headers: {
        ...requestHeaders(sessionId),
        'anthropic-version': '2023-06-01',
      },
      body: {
        model: model.id,
        max_tokens: maxTokens,
        system: prompt.system,
        messages: [{ role: 'user', content: prompt.user }],
      },
    }
  }
  return {
    url: `${baseUrl.replace(/\/$/, '')}/models/${encodeURIComponent(model.id)}:generateContent`,
    headers: requestHeaders(sessionId),
    body: {
      systemInstruction: { parts: [{ text: prompt.system }] },
      contents: [{ role: 'user', parts: [{ text: prompt.user }] }],
    },
  }
}

export async function inferWithOpenCode(config, { modelId, prompt, sessionId }) {
  const models = await getConsoleModels(config)
  const model = modelId
    ? models.find((candidate) => candidate.id === modelId)
    : models[0]
  if (!model) throw new AiError(400, 'model_not_found', 'The requested model is not available.')
  const selected = modelProtocol(model.internal)
  if (!selected) {
    throw new AiError(400, 'unsupported_model', 'This model does not expose a supported chat API.')
  }
  const contextLimit = Number(model.internal?.limit?.context || model.context || 0)
  const estimatedTokens = Math.ceil((prompt.system.length + prompt.user.length) / 4)
  if (contextLimit > 0 && estimatedTokens > contextLimit - 2_000) {
    throw new AiError(
      413,
      'context_too_large',
      `This config and analysis are too large for the selected model (about ${estimatedTokens} tokens, model context ${contextLimit}). Choose a larger-context model or a smaller config section.`,
    )
  }
  const request = requestForModel(
    model.internal,
    selected.protocol,
    selected.baseUrl,
    prompt,
    Math.min(6_000, model.output ?? 4_000),
    sessionId,
  )
  const data = await fetchJson(
    request.url,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.openCode.apiKey}`,
        Accept: 'application/json',
        ...request.headers,
      },
      body: JSON.stringify(request.body),
    },
    config.timeoutMs,
  )
  const answer = extractAnswer(selected.protocol, data)
  if (!answer.trim()) {
    throw new AiError(502, 'empty_answer', 'OpenCode returned an empty answer.')
  }
  return {
    answer: answer.slice(0, 24_000),
    model: model.id,
    provider: model.provider,
    usage: data?.usage ?? data?.usageMetadata ?? null,
  }
}
