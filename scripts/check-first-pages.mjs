/* eslint-disable no-console */
// node scripts/check-first-pages.mjs, after `npm run build`: does the built application start and answer a visitor?
// No database is needed: everything here happens before anybody signs in.
import { spawn } from 'node:child_process'

const BASE = 'http://127.0.0.1:3927'
const ID = '00000000-0000-4000-8000-000000000000'
const PAGES = [
  ['/', 200],
  ['/login', 200],
  ['/privacy', 200],
  ['/terms', 200],
  ['/not-a-page', 404],
  // Closed without an account: to the login page, and nothing of the page itself.
  ['/dashboard', 307, '/login'],
  [`/retro/${ID}`, 307, '/login'],
  [`/retro/${ID}/summary`, 307, '/login'],
]

const app = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '-H', '127.0.0.1', '-p', '3927'], { stdio: ['ignore', 'pipe', 'pipe'] })
let output = ''
for (const stream of [app.stdout, app.stderr]) stream.on('data', (d) => { output += d })
const get = (path) => fetch(BASE + path, { redirect: 'manual', signal: AbortSignal.timeout(20_000) })
const problems = []

try {
  for (let i = 0; ; i++) {
    if (app.exitCode !== null) throw new Error('the application stopped while starting')
    if (await get('/login').then(() => true, () => false)) break
    if (i === 60) throw new Error('the application did not start within 30 seconds')
    await new Promise((resolve) => setTimeout(resolve, 500))
  }
  for (const [path, status, target] of PAGES) {
    const answer = await get(path)
    const to = answer.headers.get('location') ?? ''
    const good = answer.status === status && (!target || new URL(to, BASE).pathname === target)
    console.log(good ? 'ok  ' : 'FAIL', path, answer.status, to)
    if (!good) problems.push(path)
  }
  const login = await get('/login')
  for (const [name, part] of [['content-security-policy', "frame-ancestors 'none'"], ['strict-transport-security', 'max-age='], ['x-content-type-options', 'nosniff']])
    if (!login.headers.get(name)?.includes(part)) problems.push(`header ${name}`)
  const files = [...new Set((await login.text()).match(/\/_next\/static\/[^"'\\]+\.(?:js|css)/g))]
  if (!files.length) problems.push('no script on the login page')
  for (const file of files) if ((await get(file)).status !== 200) problems.push(file)
  console.log(`${files.length} files of the login page`)
} catch (e) {
  problems.push(e.message)
} finally {
  app.kill()
}
if (problems.length) {
  console.error(`FAILED: ${problems.join(', ')}\n${output.slice(-3000)}`)
  process.exit(1)
}
console.log('The application starts and answers.')
