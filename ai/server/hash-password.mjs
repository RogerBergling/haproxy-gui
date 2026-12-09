import { hashPassword } from './auth.mjs'

const chunks = []
for await (const chunk of process.stdin) chunks.push(chunk)
const password = Buffer.concat(chunks).toString('utf8').replace(/\r?\n$/, '')
if (!password) {
  console.error('Provide the local AI password on stdin. Example:')
  console.error("  read -s AI_PASSWORD; printf '%s' \"$AI_PASSWORD\" | node ai/server/hash-password.mjs")
  process.exit(1)
}
try {
  console.log(hashPassword(password))
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Could not hash the password.')
  process.exit(1)
}
