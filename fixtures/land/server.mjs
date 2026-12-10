// A made-up worker board for the landing tests (test/landScript*.test.mjs, test/landWorld.mjs): it answers what tools/land.ps1 asks of a board and nothing else. It
// lives in the made-up checkout as `server.mjs` (the script finds a board's processes by that name), reports the commit its
// folder is on, and "restarts" on POST /api/restart without leaving its process: after 250 ms its `since` is new and its
// commit is the folder's head again. `--stale-once` makes the first restart come back with the OLD commit, as a board does
// whose restart did not take. `--drop-after-move <seconds>` makes it stop answering for that long the first time its folder's head
// has moved (a board between the stop and the start of its own self-update), then answer with the new commit. B1721: `--unread-once`
// makes the first restart come back with the new commit but unable to read its messages (`board.unread` names outbox.jsonl, EBUSY),
// as a board whose start found the file held; the next restart reads it. `--unread-now`: it can't read them from its start on.
// `--mute-after-unread`: after the second answer that names a file it can't read to land.ps1 (PowerShell's own requests: its keeper
// check reads first, then Test-CanRead), it answers nothing more.
// B1771: it answers GET /api/version (commit, since, canRestart, unread) as the real board does, with no state build. `--no-version`: an older
// board, /api/version is a 404. `--slow-state <seconds>`: every /api/state answer takes that long (a fresh board under load that can't build its
// state in the 10 s a poll waits). `--state-hang-once`: after the first restart /api/state never answers (a board that never builds its state),
// until the next restart. `--state-unread-once`: after the first restart only /api/state names an unread file.
//   node server.mjs --port 4500 [--stale-once] [--unread-once] [--unread-now] [--no-version] [--slow-state <s>] [--state-hang-once] [--no-keeper] [--repo <folder>] [--drop-after-move <seconds>]
//     (without --port: the number in data/port.txt, as start-board.mjs gives it; --no-keeper: a board started without its keeper
//     says version.canRestart false and refuses /api/restart; --repo: the folder whose commit it reports, this folder's by default)
import { execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const at = process.argv.indexOf('--port')
const PORT = Number(at >= 0 ? process.argv[at + 1] : readFileSync(join(HERE, 'data', 'port.txt'), 'utf8'))
const repoAt = process.argv.indexOf('--repo')
const REPO = repoAt >= 0 ? process.argv[repoAt + 1] : HERE
const head = () => execFileSync('git', ['-C', REPO, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8', windowsHide: true }).trim()
const NO_KEEPER = process.argv.includes('--no-keeper')
const TOKEN = Array.from({ length: 64 }, () => '0123456789abcdef'[Math.floor(Math.random() * 16)]).join('')
const state = { commit: head(), since: Date.now() }
let stale = process.argv.includes('--stale-once') ? 1 : 0
let unreadLeft = process.argv.includes('--unread-once') ? 1 : 0
const MUTE = process.argv.includes('--mute-after-unread')
const NO_VERSION = process.argv.includes('--no-version')
const slowAt = process.argv.indexOf('--slow-state')
const SLOW_MS = slowAt >= 0 ? Number(process.argv[slowAt + 1]) * 1000 : 0
let hangLeft = process.argv.includes('--state-hang-once') ? 1 : 0
let hanging = false
// `--state-unread-once`: after the first restart /api/state names a file it can't read while /api/version says none (the state's own `board.unread`).
let stateUnreadLeft = process.argv.includes('--state-unread-once') ? 1 : 0
let stateUnread = false
let muted = false
let scriptReads = 0
/** B1721: the files the board could not read at its start, as the real board says them in /api/state's `board.unread`. */
let unread = process.argv.includes('--unread-now') ? [{ file: 'outbox.jsonl', code: 'EBUSY', since: Date.now() }] : []
const dropAt = process.argv.indexOf('--drop-after-move')
const DROP_MS = dropAt >= 0 ? Number(process.argv[dropAt + 1]) * 1000 : 0
let dropUntil = 0
let dropped = false

// F134: start-board.mjs starts this outside the test's tree, so a run that was ended (it gave way) left it up. With data/owner.json (the
// number of the test file's process) it ends once that process has gone, by the board's own rule (src/testOwner.mjs, copied beside it).
if (existsSync(join(HERE, 'data', 'owner.json'))) {
  const { watchOwner } = await import('./data/testOwner.mjs')
  watchOwner({ pid: JSON.parse(readFileSync(join(HERE, 'data', 'owner.json'), 'utf8')).pid, gone: () => process.exit(0) })
}

/** The reads land.ps1 makes of a board that can't read its messages count towards `--mute-after-unread`, whichever of the two routes it reads. */
const countScriptRead = req => {
  if (MUTE && unread.length > 0 && /PowerShell/i.test(req.headers['user-agent'] ?? '') && (scriptReads += 1) >= 2) muted = true
}

const server = createServer((req, res) => {
  if (DROP_MS > 0 && !dropped && head() !== state.commit) {
    dropped = true
    dropUntil = Date.now() + DROP_MS
    setTimeout(() => {
      state.commit = head()
      state.since = Date.now()
    }, DROP_MS)
  }
  if (Date.now() < dropUntil) {
    req.socket.destroy()
    return undefined
  }
  if (muted) {
    req.socket.destroy()
    return undefined
  }
  const { pathname } = new URL(req.url, 'http://x')
  const send = (code, type, body) => {
    res.writeHead(code, { 'content-type': type })
    res.end(body)
  }
  req.resume()
  if (req.headers.host !== `127.0.0.1:${PORT}`) return send(403, 'text/plain', 'host')
  if (req.method === 'GET' && pathname === '/') {
    return send(200, 'text/html', `<!doctype html><html><head><meta name="board-token" content="${TOKEN}"><title>Worker board</title></head><body>a made-up board</body></html>`)
  }
  if (req.headers['x-board-token'] !== TOKEN) return send(403, 'text/plain', 'token')
  if (req.method === 'GET' && pathname === '/api/version') {
    if (NO_VERSION) return send(404, 'text/plain', 'no')
    countScriptRead(req)
    return send(200, 'application/json', JSON.stringify({ version: { commit: state.commit, since: state.since, canRestart: !NO_KEEPER }, unread }))
  }
  if (req.method === 'GET' && pathname === '/api/state') {
    if (hanging) return undefined
    countScriptRead(req)
    const body = JSON.stringify({ version: { commit: state.commit, since: state.since, canRestart: !NO_KEEPER }, board: { unread: stateUnread ? [{ file: 'outbox.jsonl', code: 'EBUSY', since: state.since }] : unread } })
    if (SLOW_MS > 0) return void setTimeout(() => send(200, 'application/json', body), SLOW_MS)
    return send(200, 'application/json', body)
  }
  if (req.method === 'POST' && pathname === '/api/restart') {
    if (req.headers.origin !== `http://127.0.0.1:${PORT}`) return send(403, 'text/plain', 'origin')
    if (NO_KEEPER) return send(409, 'application/json', JSON.stringify({ why: 'This board was started without its keeper: start it once from where it was started.' }))
    try {
      appendFileSync(join(HERE, 'data', 'restarts.log'), String(Date.now()) + '\n')
    } catch {
      // A log that cannot be written is no reason not to restart.
    }
    send(200, 'application/json', JSON.stringify({ at: Date.now() }))
    setTimeout(() => {
      state.since = Date.now()
      if (stale > 0) stale -= 1
      else state.commit = head()
      unread = []
      hanging = false
      stateUnread = false
      if (stateUnreadLeft > 0) {
        stateUnreadLeft -= 1
        stateUnread = true
      }
      if (hangLeft > 0) {
        hangLeft -= 1
        hanging = true
      }
      if (unreadLeft > 0 && stale === 0) {
        unreadLeft -= 1
        unread = [{ file: 'outbox.jsonl', code: 'EBUSY', since: state.since }]
      }
    }, 250)
    return undefined
  }
  return send(404, 'text/plain', 'no')
})

// A board that starts while the old one still holds the port tries again for a few seconds (src/keeper.mjs's holdPort).
let tries = 0
server.on('error', error => {
  if (error.code !== 'EADDRINUSE' || tries > 60) throw error
  tries += 1
  setTimeout(() => server.listen(PORT, '127.0.0.1'), 200)
})
server.listen(PORT, '127.0.0.1', () => {
  mkdirSync(join(HERE, 'data'), { recursive: true })
  writeFileSync(join(HERE, 'data', 'pid.txt'), String(process.pid))
  // Said on stdout as the real board does (a cold start appends it to data/board.log through cmd, which holds that file open
  // for itself: opening it here as well would fail with EBUSY); written to the file too when nothing holds it.
  const said = `a made-up board listens on ${PORT} at ${state.commit}`
  console.log(said)
  try {
    appendFileSync(join(HERE, 'data', 'board.log'), `${said}\n`)
  } catch {
    // Held by the redirect: the line is in the file already.
  }
})
