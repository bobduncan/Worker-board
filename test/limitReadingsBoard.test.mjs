// B1707 (chat 1's review of 8929fb65), end to end on a running board: a failed read or write of the kept limit readings never stops
// what a hand reports. The hand's report holds a usage answer and a word it sent; the readings file is a folder (EISDIR, a real error
// that is not "not there"). The word is settled, the failure shows as the loop 'limit-readings', and it is gone once the folder is
// removed and the next lookup comes. A copy of the board on a made-up project in a temporary folder only.

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { answer, typed } from '../fixtures/lines.mjs'
import { foldOutbox } from '../src/store.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const COPIED = ['server.mjs', 'run-game.mjs', 'start-board.mjs', 'package.json', 'src', 'public', 'roles', 'examples', 'fixtures']
const NOW = Date.now()
const MIN = 60_000
const ID = '6b1707a1b2c3d4e5'

const freePort = () => new Promise(done => {
  const server = createServer().listen(0, '127.0.0.1', () => {
    const { port } = server.address()
    server.close(() => done(port))
  })
})

function run(started, board, env) {
  const child = spawn(process.execPath, [join(board, 'server.mjs')], { cwd: board, env: { ...process.env, CLAUDE_CONFIG_DIR: join(dirname(board), 'claude-config'), WORKER_BOARD_TICK_MS: '1000', ...env, WORKER_BOARD_CHILD: '1' }, windowsHide: true })
  started.push(child)
  return new Promise((done, fail) => {
    let out = ''
    const late = setTimeout(() => fail(new Error(`The board did not start: ${out}`)), 90_000)
    const read = chunk => {
      out += chunk
      if (!/Worker board: http:\/\/127\.0\.0\.1:\d+\//.test(out)) return
      clearTimeout(late)
      done({ child, out: () => out })
    }
    child.stdout.on('data', read)
    child.stderr.on('data', read)
    child.once('exit', code => {
      clearTimeout(late)
      fail(new Error(`The board ended (${code}): ${out}`))
    })
  })
}

async function stop(child) {
  if (child.exitCode !== null || child.signalCode !== null) return
  const gone = new Promise(done => child.once('exit', done))
  child.kill('SIGKILL')
  await gone
}

async function until(check, what) {
  for (const end = Date.now() + 60_000; Date.now() < end;) {
    if (await check()) return
    await new Promise(done => setTimeout(done, 200))
  }
  throw new Error(`Not within 60 s: ${what}`)
}

/** A usage answer as the app's tool gives it: the 5-hour window at `used`%. */
const usage = used => JSON.stringify({ plan: { windows: [{ label: '5-hour limit', percentUsed: used, resetsAt: new Date(NOW + 100 * MIN).toISOString() }] } })

test('B1707: a readings file the board cannot read or write never stops a hand\'s report: its word is settled, the failure shows and clears', { timeout: 300_000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'board-readings-'))
  const started = []
  t.after(async () => {
    await Promise.all(started.map(stop))
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  })
  const [board, project, app, transcripts] = ['board', 'project', 'app', 'transcripts'].map(name => join(dir, name))
  for (const part of COPIED) await cp(join(ROOT, part), join(board, part), { recursive: true })
  const put = async (path, text) => {
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, text)
  }
  // A word to the main chat, taken by Worker 2's hand just now.
  const lines = [
    { id: ID, at: NOW - MIN, to: 'Main', ask: null, step: null, title: null, version: null, verdict: null, command: null, count: 1, why: null, about: null, text: 'Note from Game - Worker 1: a made-up note.', state: 'waiting' },
    { id: ID, state: 'taken', takenAt: NOW, takenBy: 'Worker 2', handTakenAt: NOW },
  ]
  await put(join(board, 'data', 'outbox.jsonl'), `${lines.map(line => JSON.stringify(line)).join('\n')}\n`)
  const chats = join(project, '.claude', 'chats')
  await put(join(chats, 'list.json'), '{"prefix":"Game - ","main":"Main"}')
  const appChat = (name, sessionId, cliSessionId) => JSON.stringify({ title: `Game - ${name}`, sessionId, cliSessionId, cwd: project, isArchived: false, createdAt: NOW - 600 * MIN, lastActivityAt: NOW - 2 * MIN })
  for (const [name, sessionId, cli, role] of [['Main', 'local_main', 'main-id', 'main'], ['Worker 1', 'local_w1', 'w1-id', 'worker'], ['Worker 2', 'local_w2', 'w2-id', 'worker']]) {
    await put(join(app, 'a', 'b', `${sessionId}.json`), appChat(name, sessionId, cli))
    await put(join(transcripts, `${cli}.jsonl`), `${[typed(NOW - 8 * MIN, 'Status?'), answer(NOW - 7 * MIN, 'All fine.')].join('\n')}\n`)
    await put(join(chats, `${cli}.json`), JSON.stringify({ name, role, state: 'waiting', task: null, at: NOW - MIN }))
  }
  // The readings file is a folder: every read and write of it fails, and never as "not there".
  const readings = join(project, '.claude', 'limit-readings.json')
  await mkdir(readings, { recursive: true })
  const port = await freePort()
  await writeFile(join(board, 'config.json'), JSON.stringify({ name: 'readings-fail', project, port, gamePort: 7342, gameRepo: '', appSessions: app, transcripts, usageHistory: join(app, 'none.json') }))
  await run(started, board, { WORKER_BOARD_HOME: join(dir, 'pc') })
  const base = `http://127.0.0.1:${port}`
  const { key } = JSON.parse(await readFile(join(project, '.claude', 'board.json'), 'utf8'))
  const call = (path, body) => fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Board-Key': key, 'X-Workers-Mod': '0.27.1' }, body: JSON.stringify(body) })
  for (const [chat, session] of [['Main', 'main-id'], ['Worker 1', 'w1-id'], ['Worker 2', 'w2-id']]) {
    const sent = await call('/api/bridge/report', { chat, session, report: { state: 'idle', since: NOW - 2 * MIN, seq: 1, run: 1 } })
    assert.equal(sent.status, 200, await sent.text())
  }
  const pageToken = async () => /[0-9a-f]{64}/.exec(await fetch(`${base}/`).then(reply => reply.text()))?.[0]
  const failing = async () => ((await (await fetch(`${base}/api/state`, { headers: { 'X-Board-Token': await pageToken() } })).json()).loops?.failing ?? []).map(one => one.name)
  const word = async () => foldOutbox(await readFile(join(board, 'data', 'outbox.jsonl'), 'utf8')).find(one => one.id === ID)

  // The state's own read of the readings fails, and shows.
  await until(async () => (await failing()).includes('limit-readings'), 'the failed read of the readings shown')
  // The hand reports the word it sent and a lookup of the limits: the report is taken, and the word is settled.
  const done = await call('/api/bridge/hands-done', { chat: 'Worker 2', session: 'w2-id', results: [{ id: ID, ok: true }, { id: `usage:${Date.now()}`, ok: true, text: usage(42) }] })
  assert.equal(done.status, 200, await done.text())
  await until(async () => (await word())?.state === 'delivered', 'the word settled')
  assert.ok((await failing()).includes('limit-readings'), 'the failure still shows')

  // The folder gone and the next lookup: the reading is kept, and the failure is gone.
  await rm(readings, { recursive: true, force: true })
  const next = await call('/api/bridge/hands-done', { chat: 'Worker 2', session: 'w2-id', results: [{ id: `usage:${Date.now()}`, ok: true, text: usage(43) }] })
  assert.equal(next.status, 200, await next.text())
  await until(async () => JSON.parse(await readFile(readings, 'utf8').catch(() => '[]')).some(one => one.fiveHour?.used === 43), 'the next reading kept')
  await until(async () => !(await failing()).includes('limit-readings'), 'the failure gone')
})
