// B1749 (X93's eighth return, 2026-12-02): 49 of the day's 73 slow work calls were a chat's `next` waiting 3 to 9 s in its context for a
// whole state rebuild, because some write had come since the last read. Now `next` answers from the kept state (keptState.mjs
// KEPT_SAFE_ACTIONS) and reads the one store-derived fact it must show fresh, the recap rows' verdicts, itself (sources.mjs `recapRowsNow`).
// Through the server's own pass: a copy of the board whose every whole read takes 5 s (WORKER_BOARD_READ_DELAY_MS), a write, the person's
// verdict on a recap row just written, then the worker's `next`: answered well before a rebuild could end, from the kept state, with that
// verdict's words in its row words. A copy of the board on a made-up project in a temporary folder only.

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { answer, typed } from '../fixtures/lines.mjs'
import { migrateBacklog, stamp } from '../src/work/migrate.mjs'
import { writeStore } from '../src/work/store.mjs'
import { RUN_GOALS } from './partnerState.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const COPIED = ['server.mjs', 'run-game.mjs', 'start-board.mjs', 'package.json', 'src', 'public', 'roles', 'examples', 'fixtures']
const NOW = Date.now()
const MIN = 60_000
/** Every whole read of the copy takes this long; a `next` that does not wait for one answers well within it. */
const READ_MS = 5_000
const QUICK_MS = 2_000
const pause = ms => new Promise(done => setTimeout(done, ms))

const freePort = () => new Promise(done => {
  const server = createServer().listen(0, '127.0.0.1', () => {
    const { port } = server.address()
    server.close(() => done(port))
  })
})

function run(started, board, env) {
  const claude = join(dirname(board), 'claude-config')
  const child = spawn(process.execPath, [join(board, 'server.mjs')], { cwd: board, env: { ...process.env, CLAUDE_CONFIG_DIR: claude, ...env, WORKER_BOARD_CHILD: '1' }, windowsHide: true })
  started.push(child)
  return new Promise((done, fail) => {
    let out = ''
    const late = setTimeout(() => fail(new Error(`The board did not start: ${out}`)), 90_000)
    const read = chunk => {
      out += chunk
      if (!/Worker board: http:\/\/127\.0\.0\.1:\d+\//.test(out)) return
      clearTimeout(late)
      done(child)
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
  for (const end = Date.now() + 120_000; Date.now() < end;) {
    const found = await check()
    if (found) return found
    await pause(200)
  }
  throw new Error(`Not within 120 s: ${what}`)
}

/** What `call` answered and how long it took. */
async function timed(call) {
  const from = Date.now()
  const answered = await call()
  return { answered, ms: Date.now() - from }
}

/** The row words' line of the person's verdict on the recap row, as `work next` shows it (work/rowWords.mjs `rowWordsText`). */
const VERDICT_LINE = /- \d{4}-\d\d-\d\d \d\d:\d\d · recap round 1, row "1\. Round shapes", sent-back: "still stepped"/

test('a write, the person\'s recap verdict, then next: answered from the kept state within 2 s while a whole read takes 5 s, with the verdict in its row words', { timeout: 400_000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'next-kept-'))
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
  const chats = join(project, '.claude', 'chats')
  await put(join(chats, 'list.json'), '{"prefix":"Garden - ","main":"Lead"}')
  const NAMES = { Lead: 'lead-id', Digger: 'digger-id' }
  for (const [name, id] of Object.entries(NAMES)) {
    await put(join(chats, `${id}.json`), JSON.stringify({ name, role: name === 'Lead' ? 'main' : 'worker', state: 'waiting', task: null, at: NOW - 5 * MIN }))
    await put(join(app, 'a', 'b', `local_${id}.json`), JSON.stringify({ title: `Garden - ${name}`, sessionId: `local_${id}`, cliSessionId: id, cwd: project, isArchived: false, createdAt: name.length, lastActivityAt: NOW - MIN }))
    await put(join(transcripts, `${id}.jsonl`), `${[typed(NOW - 9 * MIN, 'Go on.'), answer(NOW - 8 * MIN, 'On it.')].join('\n')}\n`)
  }
  // G6's recap: its one row shows Digger's step B12.
  await put(join(project, '.claude', 'goals.md'), RUN_GOALS)
  const demoDir = join(project, 'pictures', 'g6')
  await put(join(demoDir, 'demo.json'), JSON.stringify({
    goal: 'G6', title: 'The polish', step: 'B12',
    sections: [{ kind: 'not-reached', rows: [{ title: '1. Round shapes', steps: ['B12'], pictures: [{ kind: 'final-not', caption: 'last', path: 'c.png' }] }] }],
  }))
  await writeStore(join(project, '.claude', 'work'), migrateBacklog('## Garden\n- [ ] B12 Round the shapes (for Digger; about 1 h)\n', { now: NOW }), undefined, { now: NOW })
  const port = await freePort()
  await writeFile(join(board, 'config.json'), JSON.stringify({ name: 'next-kept', project, port, gamePort: 7380, gameRepo: '', appSessions: app, transcripts, usageHistory: join(app, 'none.json'), refreshSeconds: 3600 }))
  // Chat 1's review: the trace's `rebuilds` counts every rebuild that starts during the call, so no loop of the board may start one by a
  // timer meanwhile (the reconciler every refreshSeconds, the look every tick): only what the calls themselves do reads the state here.
  await run(started, board, { WORKER_BOARD_HOME: join(dir, 'pc'), WORKER_BOARD_READ_DELAY_MS: String(READ_MS), WORKER_BOARD_TICK_MS: String(3_600_000) })
  const { key } = JSON.parse(await readFile(join(project, '.claude', 'board.json'), 'utf8'))
  const base = `http://127.0.0.1:${port}`
  const bridge = (path, body, request) => fetch(`${base}/api/bridge/${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Board-Key': key, 'X-Workers-Mod': '0.21.0', ...(request === undefined ? {} : { 'X-Work-Request': request }) },
    body: JSON.stringify(body),
  }).then(async reply => ({ status: reply.status, body: reply.ok ? await reply.json() : await reply.text() }))
  let seq = 0
  const report = (name, state) => bridge('report', { chat: name, session: NAMES[name], report: { state, since: Date.now(), background: false, run: 1, seq: ++seq } })
  const work = (name, body, request) => bridge('work', { chat: name, session: NAMES[name], ...body }, request)
  const trace = async () => (await readFile(join(board, 'data', 'call-trace.jsonl'), 'utf8').catch(() => '')).split('\n').filter(Boolean).map(line => JSON.parse(line))

  await until(async () => (await report('Digger', 'busy')).status === 200 && (await report('Lead', 'busy')).status === 200, 'every chat\'s report kept')
  // Digger takes B12; its next shows the step (and makes the kept state one that knows Digger, read after the take).
  const taken = await work('Digger', { action: 'take', id: 'B12', branch: 'b12-round', minutes: 45 })
  assert.equal(taken.status, 200, JSON.stringify(taken.body))
  const before = await work('Digger', { action: 'next' })
  assert.equal(before.status, 200, JSON.stringify(before.body))
  assert.match(before.body.text, /^Yours, Digger:\n- B12 in progress/)
  assert.doesNotMatch(before.body.text, VERDICT_LINE, 'no verdict yet')
  // A kept state read after every write so far: the page's read waits for the one under way.
  const token = /[0-9a-f]{64}/.exec(await fetch(`${base}/`).then(reply => reply.text()))?.[0]
  await fetch(`${base}/api/state`, { headers: { 'X-Board-Token': token } }).then(reply => reply.json())

  // A write somewhere (the state is marked written since its last read), then the person's verdict on the row, as feedback.json keeps it.
  const noted = await work('Lead', { action: 'note', to: 'main', text: 'a write before the next' })
  assert.equal(noted.status, 200, JSON.stringify(noted.body))
  await pause(300)
  await writeFile(join(demoDir, 'feedback.json'), JSON.stringify({ rounds: [{ n: 1, at: stamp(Date.now()), parts: [{ key: '1. Round shapes', verdict: 'sent-back', comment: 'still stepped' }] }] }))
  const request = `digger-id-${Date.now()}-9`
  const next = await timed(() => work('Digger', { action: 'next' }, request))
  assert.equal(next.answered.status, 200, JSON.stringify(next.answered.body))
  assert.ok(next.ms < QUICK_MS, `next waited ${next.ms} ms for a whole read`)
  assert.match(next.answered.body.text, /^Yours, Digger:\n- B12 in progress/)
  assert.match(next.answered.body.text, VERDICT_LINE, next.answered.body.text)
  // The call's trace: answered from the kept state, no rebuild started inside it.
  const line = await until(async () => (await trace()).find(one => one.request === request), 'the next\'s trace line')
  assert.deepEqual([line.action, line.chat, line.stateWhy, line.rebuilds], ['next', 'Digger', 'kept', 0], JSON.stringify(line))
})
