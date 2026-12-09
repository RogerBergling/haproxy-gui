import { chmod, readFile, writeFile } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { hashPassword } from './auth.mjs'

const ENV_FILE = '.env.ai'
const EXAMPLE_FILE = '.env.ai.example'

function setEnv(text, key, value) {
  const line = `${key}=${value}`
  const pattern = new RegExp(`^${key}=.*$`, 'm')
  if (pattern.test(text)) return text.replace(pattern, line)
  return `${text.replace(/\s*$/, '')}\n${line}\n`
}

async function question(prompt, fallback = '') {
  if (!process.stdin.isTTY) throw new Error('Run this script interactively in a terminal.')
  return new Promise((resolve) => {
    process.stdout.write(prompt)
    let value = ''
    const stdin = process.stdin
    stdin.setEncoding('utf8')
    stdin.setRawMode(true)
    stdin.resume()
    const finish = () => {
      stdin.setRawMode(false)
      stdin.pause()
      stdin.removeListener('data', onData)
      process.stdout.write('\n')
      resolve(value || fallback)
    }
    const onData = (data) => {
      const chunk = typeof data === 'string' ? data : String(data)
      for (const character of chunk) {
        if (character === '\u0003') {
          stdin.setRawMode(false)
          process.stdout.write('\n')
          process.exit(1)
        }
        if (character === '\r' || character === '\n' || character === '\u0004') {
          finish()
          return
        }
        if (character === '\u007f' || character === '\b') {
          value = value.slice(0, -1)
          continue
        }
        if (character >= ' ') value += character
      }
    }
    stdin.on('data', onData)
  })
}

async function main() {
  if (!process.stdin.isTTY) throw new Error('Run this script interactively in a terminal.')

  let text
  try {
    text = await readFile(ENV_FILE, 'utf8')
  } catch {
    try {
      text = await readFile(EXAMPLE_FILE, 'utf8')
    } catch {
      text = ''
    }
  }

  const username = await question('Local AI username [admin]: ', 'admin')
  const password = await question('Local AI password (hidden): ')
  if (password.length < 8) throw new Error('The AI password must be at least 8 characters.')
  const confirmation = await question('Repeat password (hidden): ')
  if (password !== confirmation) throw new Error('The passwords do not match.')

  const key = await question('OpenCode GO service-account key (hidden; blank keeps current): ')
  const oneGateSecret = await question('OneGate shared secret (hidden; blank keeps current): ')
  const hash = hashPassword(password)
  const secret = randomBytes(48).toString('base64url')

  text = setEnv(text, 'AI_ENABLED', 'true')
  text = setEnv(text, 'AI_LOCAL_USER', username)
  text = setEnv(text, 'AI_LOCAL_PASSWORD_HASH', `'${hash}'`)
  text = setEnv(text, 'AI_SESSION_SECRET', secret)
  text = setEnv(text, 'OPENCODE_DEFAULT_MODEL', 'deepseek-v4.1-flash')
  if (key) text = setEnv(text, 'OPENCODE_API_KEY', key)
  if (oneGateSecret) text = setEnv(text, 'ONEGATE_AI_SECRET', oneGateSecret)

  await writeFile(ENV_FILE, text, { mode: 0o600 })
  try {
    await chmod(ENV_FILE, 0o600)
  } catch {
    // Windows does not use POSIX modes; the file is still .gitignored.
  }

  console.log('')
  console.log('AI companion configured in .env.ai.')
  console.log('- Password was stored only as a scrypt hash.')
  console.log('- Session secret generated.')
  console.log('- OPENCODE_API_KEY and ONEGATE_AI_SECRET were not printed.')
  console.log('')
  console.log('Next: docker compose -f compose.yaml -f compose.ai.yaml up -d --build')
  console.log('Keep AI_COOKIE_SECURE=true behind OneGate/TLS; use false only for local HTTP.')
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : 'AI setup failed.')
  process.exit(1)
})
