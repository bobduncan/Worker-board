// F157 (testOwner's orphan board, 2026-12-10): a board its keeper runs ends with its keeper, also when the keeper is gone before
// the board's start is through. The test plays the keeper (a channel to the board, as keepBoard starts it) on a copy of the board
// in a temporary folder; the live boards are never touched.

import '../src/gitEnv.mjs' // first (F125)
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test, { describe } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { childTemp } from './childTemp.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const COPIED = ['server.mjs', 'run-game.mjs', 'start-board.mjs', 'package.json', 'src', 'public', 'roles', 'examples', 'fixtures']
/** How long a board may take to end once its keeper is gone: the end is one event, so this cap only fails loudly. */
const GONE_CAP_MS = 30_000
/** How long a board with no keeper must stay up after its start line, in the pin. */
const STAYS_MS = 2_000

const freePort = () => new Promise(done => {
  const server = createServer().listen(0, '127.0.0.1', () => {
    const { port } = server.address()
    server.close(() => done(port))
  })
})

const exited = child => new Promise(done => {
  if (child.exitCode !== null || child.signalCode !== null) done(child.exitCode)
  else child.once('exit', code => done(code))
})

/** Ended or not within `ms`: the exit code, or 'running'. The timer is cleared at once (a timer left would hold the file's test slot). */
async function endedWithin(child, ms) {
  let timer
  try {
    return await Promise.race([exited(child), new Promise(done => { timer = setTimeout(() => done('running'), ms) })])
  } finally {
    clearTimeout(timer)
  }
}

/**
 * F157 (chat 1's review, item 1): a preload that waits until the channel is gone, so the board's main begins with its keeper
 * already gone ('disconnect' has passed with no listener): only the early exit at main's top ends that board. Its wait is capped
 * loudly (3).
 */
const GONE_FIRST = `const end = performance.now() + 20_000
while (process.connected && performance.now() < end) await new Promise(done => setTimeout(done, 20))
if (process.connected) {
  console.error('F157 preload: the channel to the keeper did not close within 20 s')
  process.exit(3)
}
`

/** A board whose keeper is gone ends with 0 within GONE_CAP_MS: not an orphan ('running'), and no crash (another code). */
function endsClean(end, said) {
  assert.notEqual(end, 'running', `F157: the board still runs ${GONE_CAP_MS / 1000} s after its keeper was gone (an orphan): ${said}`)
  assert.equal(end, 0, `F157: the board crashed (${end}) once its keeper was gone, instead of ending: ${said}`)
}

async function stop(child) {
  if (child.exitCode !== null || child.signalCode !== null) return
  const gone = exited(child)
  child.kill('SIGKILL')
  await gone
}

describe('a board and its keeper', () => {
  let dir
  let board
  const started = []
  const out = new Map()

  test.before(async () => {
    dir = await mkdtemp(join(tmpdir(), 'keeper-gone-'))
    board = join(dir, 'board')
    for (const part of COPIED) await cp(join(ROOT, part), join(board, part), { recursive: true })
    await mkdir(join(dir, 'project', '.claude', 'chats'), { recursive: true })
    await writeFile(join(dir, 'project', '.claude', 'chats', 'list.json'), '{"prefix":"Studio · ","main":"Lead"}')
  })
  test.after(async () => {
    await Promise.all(started.map(stop))
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  })

  /** Starts the copy on a port of its own: with a channel (`isKept`, as its keeper starts it) or without one. */
  async function start(label, { isKept, preload = null }) {
    const port = await freePort()
    const [project, app] = ['project', 'app'].map(name => join(dir, name))
    await writeFile(join(board, 'config.json'), JSON.stringify({
      name: 'keeper-gone', refreshSeconds: 2, project, port, gamePort: 7364, gameRepo: '', appSessions: app, transcripts: join(dir, 'transcripts'), usageHistory: join(app, 'none.json'),
    }))
    const temp = childTemp(label)
    const child = spawn(process.execPath, [join(board, 'server.mjs')], {
      cwd: board,
      env: { ...process.env, CLAUDE_CONFIG_DIR: join(dir, 'claude-config'), WORKER_BOARD_HOME: join(dir, 'pc'), WORKER_BOARD_CHILD: '1', TEMP: temp, TMP: temp, TMPDIR: temp, ...(preload === null ? {} : { NODE_OPTIONS: `--import="${pathToFileURL(preload).href}"` }) },
      stdio: isKept ? ['ignore', 'pipe', 'pipe', 'ipc'] : ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })
    started.push(child)
    out.set(child, '')
    const read = chunk => out.set(child, out.get(child) + chunk)
    child.stdout.setEncoding('utf8').on('data', read)
    child.stderr.setEncoding('utf8').on('data', read)
    return { child, port }
  }

  const said = child => out.get(child).trim().split('\n').slice(-8).join('\n')

  test('a keeper gone right after the board\'s first word: the board ends, before its start is through', { timeout: 120_000 }, async () => {
    const { child } = await start('gone-after-word', { isKept: true })
    // The board's first word to its keeper (its page token) comes before any await of its start.
    await new Promise((done, fail) => {
      child.once('message', done)
      child.once('exit', code => fail(new Error(`The board ended (${code}) before its first word: ${said(child)}`)))
    })
    child.disconnect()
    endsClean(await endedWithin(child, GONE_CAP_MS), said(child))
    assert.doesNotMatch(out.get(child), /Worker board: http/, 'it ended before it listened')
  })

  test('a keeper gone at once, while the board still loads: the board ends', { timeout: 120_000 }, async () => {
    const { child } = await start('gone-at-once', { isKept: true })
    child.disconnect()
    endsClean(await endedWithin(child, GONE_CAP_MS), said(child))
  })

  test('a keeper gone before the board\'s main begins (a preload waits for it): the board ends at once', { timeout: 120_000 }, async () => {
    const preload = join(dir, 'gone-first.mjs')
    await writeFile(preload, GONE_FIRST)
    const { child } = await start('gone-first', { isKept: true, preload })
    child.disconnect()
    endsClean(await endedWithin(child, GONE_CAP_MS), said(child))
    assert.doesNotMatch(out.get(child), /Worker board: http/, 'it ended before it listened')
  })

  test('a board started without a keeper (no channel) goes on running', { timeout: 120_000 }, async () => {
    const { child, port } = await start('no-keeper', { isKept: false })
    await new Promise((done, fail) => {
      const late = setTimeout(() => fail(new Error(`The board did not start: ${said(child)}`)), 90_000)
      const look = () => {
        if (!/Worker board: http:\/\/127\.0\.0\.1:\d+\//.test(out.get(child))) return
        clearTimeout(late)
        done()
      }
      child.stdout.on('data', look)
      child.stderr.on('data', look)
      child.once('exit', code => {
        clearTimeout(late)
        fail(new Error(`The board ended (${code}): ${said(child)}`))
      })
    })
    assert.equal(await endedWithin(child, STAYS_MS), 'running', `a board with no keeper ended by itself: ${said(child)}`)
    assert.equal((await fetch(`http://127.0.0.1:${port}/`, { headers: { connection: 'close' } })).status, 200, 'it answers its page')
    await stop(child)
  })
})

test('F162 (F157 review, item 4): every word to the keeper (the token, the key, up) goes through toKeeper, and only toKeeper sends', () => {
  const source = readFileSync(join(ROOT, 'server.mjs'), 'utf8')
  // The one send: inside toKeeper, never once the channel is gone, with a callback so a failed one cannot throw.
  assert.deepEqual(source.match(/process\.send\??\.?\(/g), ['process.send('], 'one process.send in server.mjs: toKeeper\'s')
  assert.match(source, /const toKeeper = message => \{\n {4}if \(process\.connected\) process\.send\(message, \(\) => \{\}\)\n {2}\}/)
  for (const [word, call] of [['token', 'toKeeper({ token: pageToken })'], ['key', 'toKeeper({ key: bridgeKey })'], ['up', 'toKeeper({ up: true })']]) {
    assert.ok(source.includes(call), `the ${word} goes through toKeeper`)
  }
})
