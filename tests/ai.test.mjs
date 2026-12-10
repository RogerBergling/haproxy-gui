import test from 'node:test'
import assert from 'node:assert/strict'

import { SAMPLES } from '../public/assets/js/data/samples.js'
import { createApp } from '../ai/server/app.mjs'
import { analyzeConfigText } from '../ai/server/analysis.mjs'
import { hashPassword, safeEqual, verifyPassword } from '../ai/server/auth.mjs'
import { loadConfig } from '../ai/server/config.mjs'
import { buildPrompt, redactConfig } from '../ai/server/prompt.mjs'

const sampleA = SAMPLES.find((sample) => sample.id === 'sni-passthrough').text

const baseEnv = {
  AI_ENABLED: 'true',
  AI_LOCAL_USER: 'admin',
  AI_LOCAL_PASSWORD_HASH: hashPassword('correct horse battery staple'),
  AI_SESSION_SECRET: 's'.repeat(48),
  ONEGATE_AI_SECRET: 'o'.repeat(32),
  OPENCODE_API_KEY: 'oc_sk_test',
  VALIDATOR_3_2_URL: 'http://validator-3-2:8090',
}

test('loads AI config only when both OneGate and local login are configured', () => {
  const { config, problems, availableVersions } = loadConfig(baseEnv)
  assert.deepEqual(problems, [])
  assert.equal(config.oneGate.required, true)
  assert.equal(config.oneGate.header, 'x-onegate-secret')
  assert.deepEqual(availableVersions, ['3.2'])
  assert.equal(verifyPassword('correct horse battery staple', config.localPasswordHash), true)
  assert.equal(safeEqual('same', 'same'), true)
  assert.equal(safeEqual('same', 'different'), false)

  const missingOneGate = loadConfig({ ...baseEnv, ONEGATE_AI_SECRET: '' })
  assert.ok(missingOneGate.problems.some((problem) => /ONEGATE_AI_SECRET/.test(problem)))

  const mangledHash = loadConfig({ ...baseEnv, AI_LOCAL_PASSWORD_HASH: 'scrypt$16384$8$1$$' })
  assert.ok(mangledHash.problems.some((problem) => /AI_LOCAL_PASSWORD_HASH/.test(problem)))
})

test('rejects private key material and redacts obvious secrets', () => {
  assert.throws(
    () => redactConfig('global\nssl crt /tmp/site.pem\n-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----\n'),
    /Private key material/,
  )

  const result = redactConfig(`global
    stats socket /run/haproxy/admin.sock mode 660
    stats auth admin:super-secret
defaults
    mode http
userlist admins
    user admin password $6$hash
frontend fe
    bind *:443 ssl crt /etc/haproxy/certs/site.pem
    http-request set-header Authorization Bearer abc.def.ghi
    http-request set-header X-Test value
`)
  assert.match(result.config, /stats auth admin:\[redacted\]/)
  assert.match(result.config, /user admin password \[redacted\]/)
  assert.match(result.config, /Authorization \[redacted\]/)
  assert.doesNotMatch(result.config, /super-secret/)
  assert.doesNotMatch(result.config, /Bearer abc/)
  assert.doesNotMatch(result.config, /abc\.def\.ghi/)
  assert.ok(result.redactions >= 3)
})

test('builds a prompt with deterministic analysis and untrusted-data framing', () => {
  const analysis = analyzeConfigText(sampleA)
  const prompt = buildPrompt({
    mode: 'verify',
    question: 'Check TLS and security headers.',
    config: sampleA,
    analysis,
    validator: {
      version: '3.2',
      exitCode: 0,
      stdout: 'Configuration file is valid',
      stderr: 'stats auth admin:super-secret',
      timedOut: false,
    },
    haproxyVersion: '3.2',
  })
  assert.match(prompt.system, /UNTRUSTED DATA/)
  assert.match(prompt.system, /authoritative/)
  assert.match(prompt.user, /<haproxy_request>/)
  assert.match(prompt.user, /"score"/)
  assert.match(prompt.user, /Configuration file is valid/)
  assert.doesNotMatch(prompt.user, /super-secret/)
  assert.match(prompt.user, /Check TLS and security headers/)
  assert.ok(prompt.bytes > 0)
})

test('analyzes a config server-side with the shared parser and analyzer', () => {
  const analysis = analyzeConfigText(sampleA)
  assert.ok(analysis.stats.lines > 50)
  assert.equal(analysis.counts.error, 0)
  assert.ok(analysis.findings.some((finding) => finding.id === 'security-headers-missing'))
  assert.ok(analysis.sections.some((section) => section.type === 'frontend'))
})

test('AI app requires OneGate and the local AI login before status access', async (t) => {
  const { config, problems } = loadConfig(baseEnv)
  const server = createApp(config, problems)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  t.after(() => new Promise((resolve) => {
    server.closeAllConnections?.()
    server.close(resolve)
  }))
  const base = `http://127.0.0.1:${port}`

  const noSecret = await fetch(`${base}/api/ai/status`)
  assert.equal(noSecret.status, 403)

  const statusResponse = await fetch(`${base}/api/ai/status`, {
    headers: { 'x-onegate-secret': baseEnv.ONEGATE_AI_SECRET },
  })
  assert.equal(statusResponse.status, 200)
  const status = await statusResponse.json()
  assert.equal(status.enabled, true)
  assert.equal(status.authenticated, false)
  assert.equal(status.loginRequired, true)
  assert.ok(status.csrf)
  const cookie = String(statusResponse.headers.get('set-cookie') || '').split(';')[0]

  const loginResponse = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-onegate-secret': baseEnv.ONEGATE_AI_SECRET,
      'x-csrf-token': status.csrf,
      cookie,
    },
    body: JSON.stringify({ username: 'admin', password: 'correct horse battery staple' }),
  })
  assert.equal(loginResponse.status, 200)
  const loggedIn = await loginResponse.json()
  assert.equal(loggedIn.authenticated, true)
  assert.equal(loggedIn.user, 'admin')
})
