import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      server.close(() => resolve(port))
    })
  })
}

async function waitForHealth(url, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url)
      if (response.ok) return response.json()
    } catch {
      // retry
    }
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw new Error('validator did not become healthy')
}

test('validator service runs the selected HAProxy binary and returns its result', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'haproxy-validator-'))
  const fakeHaproxy = path.join(directory, 'haproxy-fake')
  const stubCert = path.join(directory, 'stub.pem')
  await writeFile(stubCert, 'dummy certificate and key\n', 'utf8')
  await writeFile(
    fakeHaproxy,
    '#!/bin/sh\nif [ -n "$(tail -c 1 "$3")" ]; then echo "Missing LF on last line" >&2; exit 1; fi\nif grep -q "/missing/cert.pem" "$3"; then echo "unable to stat SSL certificate from file \'/missing/cert.pem\' : No such file or directory." >&2; exit 1; fi\nif grep -q "/missing/400.http" "$3"; then echo "error opening file \'/missing/400.http\'." >&2; exit 1; fi\nif grep -q INVALID "$3"; then echo "config invalid" >&2; exit 1; fi\necho "Configuration file is valid"\nexit 0\n',
    'utf8',
  )
  await chmod(fakeHaproxy, 0o755)

  const port = await freePort()
  const child = spawn(process.env.PYTHON || 'python3', ['validator/validator.py'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      VALIDATOR_PORT: String(port),
      VALIDATOR_VERSION: '3.2',
      HAPROXY_BIN: fakeHaproxy,
      VALIDATOR_TIMEOUT_SECONDS: '5',
      VALIDATOR_STUB_CERT: stubCert,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  t.after(async () => {
    child.kill('SIGTERM')
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, 2_000)
      child.once('exit', () => {
        clearTimeout(timer)
        resolve()
      })
    })
    await rm(directory, { recursive: true, force: true })
  })

  const health = await waitForHealth(`http://127.0.0.1:${port}/health`)
  assert.equal(health.ok, true)
  assert.equal(health.version, '3.2')

  const valid = await fetch(`http://127.0.0.1:${port}/validate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ config: 'global\ndefaults\n    mode http\n' }),
  })
  assert.equal(valid.status, 200)
  const validBody = await valid.json()
  assert.equal(validBody.exitCode, 0)
  assert.match(validBody.stdout, /Configuration file is valid/)
  assert.equal(validBody.timedOut, false)

  const missingFinalLf = await fetch(`http://127.0.0.1:${port}/validate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ config: 'global\ndefaults\n    mode http' }),
  })
  assert.equal(missingFinalLf.status, 200)
  const missingFinalLfBody = await missingFinalLf.json()
  assert.equal(missingFinalLfBody.exitCode, 0)
  assert.match(missingFinalLfBody.stdout, /Configuration file is valid/)

  const stubbed = await fetch(`http://127.0.0.1:${port}/validate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      config: 'global\ndefaults\n    mode http\n    errorfile 400 /missing/400.http\nfrontend fe\n    bind *:443 ssl crt /missing/cert.pem\n',
    }),
  })
  assert.equal(stubbed.status, 200)
  const stubbedBody = await stubbed.json()
  assert.equal(stubbedBody.exitCode, 0)
  assert.equal(stubbedBody.syntaxOnly, true)
  assert.deepEqual([...stubbedBody.stubbedFiles].sort(), ['/missing/400.http', '/missing/cert.pem'])
  assert.match(stubbedBody.warning, /sandbox stubs/)

  const invalid = await fetch(`http://127.0.0.1:${port}/validate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ config: 'INVALID\n' }),
  })
  assert.equal(invalid.status, 200)
  const invalidBody = await invalid.json()
  assert.equal(invalidBody.exitCode, 1)
  assert.match(invalidBody.stderr, /config invalid/)

  const wrongType = await fetch(`http://127.0.0.1:${port}/validate`, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain' },
    body: 'global',
  })
  assert.equal(wrongType.status, 400)
})
