const DEFAULT_MODELS_URL = 'https://opencode.ai/console/api/v1/models'
const DEFAULT_MODEL = 'deepseek-v4.1-flash'
const DEFAULT_ONEGATE_HEADER = 'x-onegate-secret'
const VALIDATOR_VERSIONS = ['2.8', '3.0', '3.2', '3.4', '3.5']

function number(value, fallback, min, max) {
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(max, Math.max(min, Math.round(parsed)))
}

function boolean(value, fallback) {
  if (value === undefined) return fallback
  return value === 'true' || value === '1' || value === 'yes'
}

function text(value, fallback = '') {
  return typeof value === 'string' ? value.trim() : fallback
}

function validatorUrls(env) {
  const result = {}
  for (const version of VALIDATOR_VERSIONS) {
    const key = `VALIDATOR_${version.replace('.', '_')}_URL`
    const url = text(env[key])
    if (url) result[version] = url
  }
  return result
}

export function loadConfig(env = process.env) {
  const secret = text(env.ONEGATE_AI_SECRET)
  const requireOneGate = boolean(env.AI_ONEGATE_REQUIRED, true)
  const config = {
    enabled: boolean(env.AI_ENABLED, false),
    host: text(env.AI_HOST, '0.0.0.0'),
    port: number(env.AI_PORT, 8787, 1, 65_535),
    oneGate: {
      header: text(env.ONEGATE_SECRET_HEADER, DEFAULT_ONEGATE_HEADER).toLowerCase(),
      secret,
      required: requireOneGate,
    },
    localUser: text(env.AI_LOCAL_USER),
    localPasswordHash: text(env.AI_LOCAL_PASSWORD_HASH),
    sessionSecret: text(env.AI_SESSION_SECRET),
    cookieSecure: boolean(env.AI_COOKIE_SECURE, true),
    sessionTtlMs: number(env.AI_SESSION_TTL_MINUTES, 480, 5, 1_440) * 60_000,
    maxInputBytes: number(env.AI_MAX_INPUT_BYTES, 700_000, 10_000, 2_000_000),
    maxConfigBytes: number(env.AI_MAX_CONFIG_BYTES, 600_000, 1_000, 1_500_000),
    timeoutMs: number(env.AI_TIMEOUT_MS, 180_000, 5_000, 300_000),
    modelsCacheMs: number(env.AI_MODELS_CACHE_SECONDS, 60, 5, 3_600) * 1_000,
    loginMaxAttempts: number(env.AI_LOGIN_MAX_ATTEMPTS, 8, 1, 100),
    loginWindowMs: number(env.AI_LOGIN_WINDOW_MINUTES, 15, 1, 1_440) * 60_000,
    aiRateLimit: number(env.AI_RATE_LIMIT_PER_MINUTE, 10, 1, 1_000),
    publicOrigin: text(env.AI_PUBLIC_ORIGIN),
    trustProxy: boolean(env.AI_TRUST_PROXY, false),
    validators: validatorUrls(env),
    validatorTimeoutMs: number(env.VALIDATOR_TIMEOUT_MS, 15_000, 1_000, 60_000),
    openCode: {
      apiKey: text(env.OPENCODE_API_KEY),
      modelsUrl: text(env.OPENCODE_MODELS_URL, DEFAULT_MODELS_URL),
      defaultModel: text(env.OPENCODE_DEFAULT_MODEL, DEFAULT_MODEL),
    },
  }

  const problems = []
  if (config.enabled) {
    if (!config.localUser) problems.push('AI_LOCAL_USER is required.')
    if (!config.localPasswordHash) problems.push('AI_LOCAL_PASSWORD_HASH is required.')
    else if (!/^scrypt\$\d+\$\d+\$\d+\$[A-Za-z0-9_-]+\$[A-Za-z0-9_-]+$/.test(config.localPasswordHash)) {
      problems.push('AI_LOCAL_PASSWORD_HASH must be a complete scrypt hash; keep it single-quoted in .env.')
    }
    if (!config.sessionSecret || config.sessionSecret.length < 32) {
      problems.push('AI_SESSION_SECRET must be at least 32 characters.')
    }
    if (!config.openCode.apiKey) problems.push('OPENCODE_API_KEY is required.')
    if (config.oneGate.required && !config.oneGate.secret) {
      problems.push('ONEGATE_AI_SECRET is required when OneGate is the front door.')
    }
    if (config.oneGate.required && config.oneGate.secret && config.oneGate.secret.length < 16) {
      problems.push('ONEGATE_AI_SECRET must be at least 16 characters.')
    }
    if (Object.keys(config.validators).length === 0) {
      problems.push('At least one VALIDATOR_<VERSION>_URL is required for haproxy -c validation.')
    }
  }

  return { config, problems, availableVersions: Object.keys(config.validators) }
}

export { DEFAULT_MODEL, DEFAULT_MODELS_URL, DEFAULT_ONEGATE_HEADER, VALIDATOR_VERSIONS }
