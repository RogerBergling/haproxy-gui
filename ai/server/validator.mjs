import { AiError } from './opencode.mjs'

function timeoutSignal(ms) {
  if (typeof AbortSignal.timeout === 'function') return AbortSignal.timeout(ms)
  const controller = new AbortController()
  setTimeout(() => controller.abort(), ms).unref?.()
  return controller.signal
}

export function availableVersions(config) {
  return Object.keys(config.validators).sort((left, right) =>
    left.localeCompare(right, undefined, { numeric: true }),
  )
}

export async function validateWithHaproxy(config, { version, text }) {
  const baseUrl = config.validators[version]
  if (!baseUrl) {
    throw new AiError(400, 'validator_version', `HAProxy ${version} is not available in the validator.`)
  }

  let response
  try {
    response = await fetch(`${baseUrl.replace(/\/$/, '')}/validate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({ config: text }),
      signal: timeoutSignal(config.validatorTimeoutMs),
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Network failure'
    const timedOut = /abort|timeout|timed out/i.test(message)
    throw new AiError(
      timedOut ? 504 : 502,
      timedOut ? 'validator_timeout' : 'validator_unreachable',
      timedOut
        ? `HAProxy ${version} validation did not finish before the timeout.`
        : `The HAProxy ${version} validator could not be reached.`,
    )
  }

  const textBody = await response.text()
  let data = null
  try {
    data = textBody ? JSON.parse(textBody) : null
  } catch {
    data = null
  }
  if (!response.ok || !data) {
    throw new AiError(
      502,
      'validator_error',
      `HAProxy ${version} validator failed: ${String(data?.error || textBody || response.status).slice(0, 300)}`,
    )
  }
  return {
    version: data.version || version,
    exitCode: data.exitCode,
    ok: data.exitCode === 0 && data.timedOut !== true,
    timedOut: Boolean(data.timedOut),
    durationMs: data.durationMs,
    stdout: String(data.stdout || '').slice(-20_000),
    stderr: String(data.stderr || '').slice(-20_000),
    stubbedFiles: Array.isArray(data.stubbedFiles)
      ? data.stubbedFiles.filter((item) => typeof item === 'string').slice(0, 64)
      : [],
    syntaxOnly: Boolean(data.syntaxOnly),
    warning: typeof data.warning === 'string' ? data.warning.slice(0, 2_000) : '',
  }
}
