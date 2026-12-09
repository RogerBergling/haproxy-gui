import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { loadConfig } from './config.mjs'
import {
  FixedWindowLimiter,
  SessionStore,
  clientIp,
  csrfMatches,
  safeEqual,
  sameOrigin,
  verifyPassword,
} from './auth.mjs'
import { analyzeConfigText } from './analysis.mjs'
import { AiError, getConsoleModels, inferWithOpenCode, publicModels } from './opencode.mjs'
import { buildPrompt, redactConfig } from './prompt.mjs'
import { availableVersions, validateWithHaproxy } from './validator.mjs'

const MAX_BODY_BYTES = 1_000_000

function sendJson(res, status, payload, extraHeaders = {}) {
  if (res.headersSent) return
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    Pragma: 'no-cache',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    ...extraHeaders,
  })
  res.end(JSON.stringify(payload))
}

function sendError(res, error) {
  if (error instanceof AiError) {
    sendJson(res, error.status, { error: error.message, code: error.code })
    return
  }
  console.error('AI API error:', error instanceof Error ? error.message : String(error))
  sendJson(res, 500, { error: 'AI request failed.', code: 'internal_error' })
}

async function readJson(req, limit = MAX_BODY_BYTES) {
  const contentType = req.headers['content-type'] ?? ''
  if (!String(contentType).toLowerCase().includes('application/json')) {
    throw new AiError(415, 'content_type', 'Content-Type must be application/json.')
  }
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > limit) throw new AiError(413, 'too_large', 'The request body is too large.')
    chunks.push(chunk)
  }
  if (size === 0) throw new AiError(400, 'empty_body', 'A JSON body is required.')
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new AiError(400, 'invalid_json', 'The request body is not valid JSON.')
  }
}

function requireOneGate(req, config) {
  if (!config.oneGate.required) return
  const provided = req.headers[config.oneGate.header]
  if (!safeEqual(typeof provided === 'string' ? provided : '', config.oneGate.secret)) {
    throw new AiError(403, 'onegate_required', 'OneGate authentication is required.')
  }
}

function requireActive(config, problems) {
  if (!config.enabled) {
    throw new AiError(503, 'ai_disabled', 'AI assist is disabled on this deployment.')
  }
  if (problems.length > 0) {
    throw new AiError(503, 'ai_unconfigured', 'AI assist is not fully configured.')
  }
}

function requireSession(session) {
  if (!session?.authenticated) {
    throw new AiError(401, 'auth_required', 'Local AI account login is required.')
  }
}

function requireCsrf(req, session) {
  if (!csrfMatches(session, req.headers['x-csrf-token'])) {
    throw new AiError(403, 'csrf', 'CSRF validation failed.')
  }
}

function checkPostOrigin(req, config) {
  if (!sameOrigin(req, config.publicOrigin)) {
    throw new AiError(403, 'origin', 'Request origin is not allowed.')
  }
}

function statusPayload(config, problems, session, versions, reason = null) {
  const active = config.enabled && problems.length === 0
  return {
    enabled: active,
    configured: active,
    authenticated: Boolean(session?.authenticated),
    user: session?.authenticated ? session.user : null,
    csrf: session?.csrf ?? null,
    loginRequired: true,
    defaultModel: config.openCode.defaultModel,
    versions,
    reason,
  }
}

function requireConsent(body) {
  if (body.consent?.accepted !== true || body.consent?.sendConfig !== true) {
    throw new AiError(400, 'consent_required', 'Explicit consent to send the configuration is required.')
  }
}

function requireConfig(body, config) {
  if (typeof body.config !== 'string' || !body.config.trim()) {
    throw new AiError(400, 'config_required', 'A configuration is required.')
  }
  if (new TextEncoder().encode(body.config).byteLength > config.maxConfigBytes) {
    throw new AiError(413, 'config_too_large', 'The configuration is too large for AI assist.')
  }
  // Rejects private key blocks and enforces the size limit. The original text
  // is still used for local validation; only the provider request is redacted.
  let redacted
  try {
    redacted = redactConfig(body.config, config.maxConfigBytes)
  } catch (error) {
    throw new AiError(
      400,
      'invalid_config',
      error instanceof Error ? error.message : 'The configuration is not acceptable for AI assist.',
    )
  }
  return { text: body.config, analysisText: redacted.config, redactions: redacted.redactions }
}

function normalizeVersion(value, config) {
  if (value === undefined || value === null || value === '') return ''
  const version = String(value).slice(0, 20)
  if (!config.validators[version]) {
    throw new AiError(400, 'version_unavailable', `HAProxy ${version} is not available in the validator.`)
  }
  return version
}

function buildSafePrompt(options) {
  try {
    return buildPrompt(options)
  } catch (error) {
    throw new AiError(
      400,
      'invalid_prompt',
      error instanceof Error ? error.message : 'The AI request is not valid.',
    )
  }
}

export function createApp(config, problems = []) {
  const active = config.enabled && problems.length === 0
  if (config.enabled && problems.length > 0) {
    console.error('AI companion disabled:', problems.join(' '))
  }
  const sessions = new SessionStore({
    ttlMs: config.sessionTtlMs,
    secure: config.cookieSecure,
    secret: config.sessionSecret,
  })
  const loginLimiter = new FixedWindowLimiter(config.loginMaxAttempts, config.loginWindowMs)
  const aiLimiter = new FixedWindowLimiter(config.aiRateLimit, 60_000)
  const versions = availableVersions(config)

  const handler = async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://localhost')
      const path = url.pathname
      const method = req.method ?? 'GET'

      if (method === 'GET' && path === '/api/health') {
        sendJson(res, 200, { ok: true, aiEnabled: active, versions })
        return
      }

      requireOneGate(req, config)

      if (method === 'GET' && path === '/api/ai/status') {
        const session = active ? sessions.getOrCreate(req, res) : null
        sendJson(
          res,
          200,
          statusPayload(
            config,
            problems,
            session,
            versions,
            active ? null : config.enabled ? 'AI configuration is incomplete.' : 'AI is disabled.',
          ),
        )
        return
      }

      if (!active) requireActive(config, problems)

      if (method === 'POST' && path === '/api/auth/login') {
        checkPostOrigin(req, config)
        const session = sessions.getOrCreate(req, res)
        requireCsrf(req, session)
        const ip = clientIp(req, config.trustProxy)
        if (!loginLimiter.check(ip)) {
          throw new AiError(429, 'rate_limited', 'Too many AI login attempts. Try again later.')
        }
        const body = await readJson(req)
        const username = typeof body.username === 'string' ? body.username : ''
        const password = typeof body.password === 'string' ? body.password : ''
        const validUser = username === config.localUser
        const validPassword = verifyPassword(password, config.localPasswordHash)
        if (!validUser || !validPassword) {
          throw new AiError(401, 'invalid_credentials', 'Invalid local AI account credentials.')
        }
        loginLimiter.reset(ip)
        session.authenticated = true
        session.user = config.localUser
        session.csrf = randomBytes(24).toString('base64url')
        sendJson(res, 200, statusPayload(config, problems, session, versions))
        return
      }

      if (method === 'POST' && path === '/api/auth/logout') {
        checkPostOrigin(req, config)
        const session = sessions.getOrCreate(req, res)
        requireCsrf(req, session)
        session.authenticated = false
        session.user = null
        session.csrf = randomBytes(24).toString('base64url')
        sendJson(res, 200, statusPayload(config, problems, session, versions))
        return
      }

      if (method === 'GET' && path === '/api/ai/models') {
        const session = sessions.getOrCreate(req, res)
        requireSession(session)
        const models = await getConsoleModels(config)
        sendJson(res, 200, {
          models: publicModels(models),
          defaultModel: config.openCode.defaultModel,
        })
        return
      }

      if (method === 'GET' && path === '/api/ai/versions') {
        const session = sessions.getOrCreate(req, res)
        requireSession(session)
        sendJson(res, 200, { versions })
        return
      }

      if (method === 'POST' && path === '/api/ai/validate') {
        checkPostOrigin(req, config)
        const session = sessions.getOrCreate(req, res)
        requireSession(session)
        requireCsrf(req, session)
        if (!aiLimiter.check(session.user ?? clientIp(req, config.trustProxy))) {
          throw new AiError(429, 'rate_limited', 'AI request rate limit reached.')
        }
        const body = await readJson(req, config.maxInputBytes + 10_000)
        const input = requireConfig(body, config)
        const version = normalizeVersion(body.version, config)
        if (!version) throw new AiError(400, 'version_required', 'Choose a HAProxy version to validate.')
        const validation = await validateWithHaproxy(config, { version, text: input.text })
        sendJson(res, 200, { validation })
        return
      }

      if (method === 'POST' && path === '/api/ai/verify') {
        checkPostOrigin(req, config)
        const session = sessions.getOrCreate(req, res)
        requireSession(session)
        requireCsrf(req, session)
        if (!aiLimiter.check(session.user ?? clientIp(req, config.trustProxy))) {
          throw new AiError(429, 'rate_limited', 'AI request rate limit reached.')
        }
        const body = await readJson(req, config.maxInputBytes + 10_000)
        requireConsent(body)
        const input = requireConfig(body, config)
        const version = normalizeVersion(body.version, config)
        const analysis = analyzeConfigText(input.analysisText)
        const validation = version
          ? await validateWithHaproxy(config, { version, text: input.text })
          : null
        const question = typeof body.question === 'string' && body.question.trim()
          ? body.question.trim()
          : 'Review this HAProxy configuration for correctness, security and operational risks.'
        const prompt = buildSafePrompt({
          mode: 'verify',
          question,
          config: input.text,
          analysis,
          validator: validation,
          haproxyVersion: version,
        })
        const startedAt = Date.now()
        const result = await inferWithOpenCode(config, {
          modelId: typeof body.model === 'string' ? body.model.slice(0, 200) : '',
          prompt,
          sessionId: session.id,
        })
        console.log(
          `AI verify ok: model=${result.model} version=${version || 'none'} redactions=${prompt.redactions} durationMs=${Date.now() - startedAt}`,
        )
        sendJson(res, 200, {
          ...result,
          analysis,
          validation,
          redactions: prompt.redactions,
        })
        return
      }

      if (method === 'POST' && ['/api/ai/chat', '/api/ai/explain'].includes(path)) {
        checkPostOrigin(req, config)
        const session = sessions.getOrCreate(req, res)
        requireSession(session)
        requireCsrf(req, session)
        if (!aiLimiter.check(session.user ?? clientIp(req, config.trustProxy))) {
          throw new AiError(429, 'rate_limited', 'AI request rate limit reached.')
        }
        const body = await readJson(req, config.maxInputBytes + 10_000)
        requireConsent(body)
        const input = requireConfig(body, config)
        const question = typeof body.question === 'string' ? body.question.trim() : ''
        if (!question) throw new AiError(400, 'question_required', 'A question is required.')
        const version = normalizeVersion(body.version, config)
        const analysis = analyzeConfigText(input.analysisText)
        const prompt = buildSafePrompt({
          mode: 'explain',
          question,
          config: input.text,
          analysis,
          haproxyVersion: version,
        })
        const startedAt = Date.now()
        const result = await inferWithOpenCode(config, {
          modelId: typeof body.model === 'string' ? body.model.slice(0, 200) : '',
          prompt,
          sessionId: session.id,
        })
        console.log(
          `AI chat ok: model=${result.model} version=${version || 'none'} redactions=${prompt.redactions} durationMs=${Date.now() - startedAt}`,
        )
        sendJson(res, 200, {
          ...result,
          analysis,
          redactions: prompt.redactions,
        })
        return
      }

      if (method !== 'GET' && method !== 'HEAD' && path.startsWith('/api/')) {
        throw new AiError(405, 'method', 'Method not allowed.')
      }
      throw new AiError(404, 'not_found', 'Not found.')
    } catch (error) {
      sendError(res, error)
    }
  }

  return createServer(handler)
}

const isMain =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href

if (isMain) {
  const { config, problems, availableVersions: versions } = loadConfig()
  if (!config.enabled) {
    console.log('AI companion is disabled (AI_ENABLED is not true).')
  } else if (problems.length > 0) {
    console.error('AI companion configuration is incomplete; AI will stay disabled.')
  } else {
    console.log(
      `AI companion listening on ${config.host}:${config.port}; validators=${versions.join(', ')}; OneGate ${config.oneGate.required ? 'required' : 'not required'}.`,
    )
  }
  const server = createApp(config, problems)
  server.listen(config.port, config.host)
  const shutdown = () => server.close(() => process.exit(0))
  process.on('SIGTERM', shutdown)
  process.on('SIGINT', shutdown)
}
