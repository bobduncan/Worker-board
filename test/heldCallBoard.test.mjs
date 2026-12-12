// B1891 (the result check of B1767): a work call whose time was all before the board took it, while the board took another chat's call at
// once and its loop ran free, was held in its chat's own process (callTrace.mjs heldInChat). The pure tests proved the verdict and the
// hearing log's skip, but not the server's wiring between them: with `hearing?.answered(request, clock())` (the verdict not passed on) every
// one of them stayed green while board-slow counted held calls live again. Here through the server's own pass: a copy of the board on a
// made-up project in a temporary folder, Lead and Ash. Ash's quick call arrives inside Lead's call's wait; Lead's call (sent 11 s before it
// reached the board) is held in its chat: the state's lateCalls never names it, its heldCalls does. Ash's own late call after it, with no
// other chat's quick call inside its wait, is the board's: lateCalls names it (the log is fed at all).

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { answer, typed } from '../fixtures/lines.mjs'
import { migrateBacklog } from '../src/work/migrate.mjs'
import { writeStore } from '../src/work/store.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const COPIED = ['server.mjs', 'run-game.mjs', 'start-board.mjs', 'package.json', 'src', 'public', 'roles', 'examples', 'fixtures']
const NOW = Date.now()
const MIN = 60_000
/** How long before its arrival the late calls were sent: over the Workers mod's 10 s (hearing.mjs LATE_CALL_MS). */
const WAITED_MS = 11_000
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

async function until(check, what, ms = 60_000) {
  for (const end = Date.now() + ms; Date.now() < end;) {
    const found = await check()
    if (found) return found
    await pause(100)
  }
  throw new Error(`Not within ${ms / 1000} s: ${what}`)
}

test('a call held in its chat\'s own process is no late call of the board\'s through the server: lateCalls never names it, heldCalls does; the board\'s own late call is still counted', { timeout: 300_000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'held-call-'))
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
  const NAMES = { Lead: 'lead-id', Ash: 'ash-id' }
  for (const [name, id] of Object.entries(NAMES)) {
    await put(join(chats, `${id}.json`), JSON.stringify({ name, role: name === 'Lead' ? 'main' : 'worker', state: 'waiting', task: null, at: NOW - 5 * MIN }))
    await put(join(app, 'a', 'b', `local_${id}.json`), JSON.stringify({ title: `Garden - ${name}`, sessionId: `local_${id}`, cliSessionId: id, cwd: project, isArchived: false, createdAt: name.length, lastActivityAt: NOW - MIN }))
    await put(join(transcripts, `${id}.jsonl`), `${[typed(NOW - 9 * MIN, 'Go on.'), answer(NOW - 8 * MIN, 'On it.')].join('\n')}\n`)
  }
  const workDir = join(project, '.claude', 'work')
  await writeStore(workDir, migrateBacklog('## Garden\n- [ ] B11 Tend bed 1 (for Ash; about 1 h)\n', { now: NOW }), undefined, { now: NOW })
  const port = await freePort()
  await writeFile(join(board, 'config.json'), JSON.stringify({ name: 'held-call', project, port, gamePort: 7381, gameRepo: '', appSessions: app, transcripts, usageHistory: join(app, 'none.json'), refreshSeconds: 3600 }))
  // Chat 1's review: a held call of before the board's start, in the call trace of 3 minutes ago, is a held call of the new board too.
  const seededSent = Date.now() - 3 * MIN
  await put(join(board, 'data', 'call-trace.jsonl'), `${JSON.stringify({ request: `birch-id-${seededSent}-5`, attempt: 1, sent: seededSent, arrived: seededSent + 79_500, action: 'next', chat: 'Birch', status: 200, total: 80_000, beforeBoard: 79_500, held: 'chat' })}\n`)
  await run(started, board, { WORKER_BOARD_HOME: join(dir, 'pc'), WORKER_BOARD_TICK_MS: String(3_600_000) })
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
  const token = /[0-9a-f]{64}/.exec(await fetch(`${base}/`).then(reply => reply.text()))?.[0]
  const stateNow = () => fetch(`${base}/api/state`, { headers: { 'X-Board-Token': token } }).then(reply => reply.json())
  const trace = async () => (await readFile(join(board, 'data', 'call-trace.jsonl'), 'utf8').catch(() => '')).split('\n').filter(Boolean).map(line => JSON.parse(line))

  // Both chats heard; the state built once; then the board settles, so no start-up block of its loop lies inside the calls' wait.
  await until(async () => (await Promise.all(Object.keys(NAMES).map(name => report(name, 'idle')))).every(one => one.status === 200), 'both chats\' reports kept')
  assert.equal((await work('Lead', { action: 'pause-state' })).status, 200)
  assert.equal((await work('Ash', { action: 'pause-state' })).status, 200)
  await stateNow()
  await pause(WAITED_MS + 2_000) // real time on purpose: the late calls say they were sent 11 s ago: the board must have been up and quiet that long

  // Ash's quick call (sent now), then Lead's call sent 11 s ago: all its wait was before the board took it, and Ash's arrived meanwhile.
  // Ash's own late call after it: only Lead's (11 s before the board, never quick) and Ash's own arrived inside its wait: the board's.
  // Chat 1's review: under a full gate the board's loop may block a moment inside the wait (then the tracer rightly calls Lead's call the
  // board's): the trio is tried once more after a pause, never more.
  const trio = async round => {
    const quick = `${NAMES.Ash}-${Date.now()}-${round * 10 + 2}`
    assert.equal((await work('Ash', { action: 'pause-state' }, quick)).status, 200)
    const heldRequest = `${NAMES.Lead}-${Date.now() - WAITED_MS}-${round * 10 + 3}`
    assert.equal((await work('Lead', { action: 'pause-state' }, heldRequest)).status, 200)
    const lateRequest = `${NAMES.Ash}-${Date.now() - WAITED_MS}-${round * 10 + 4}`
    assert.equal((await work('Ash', { action: 'pause-state' }, lateRequest)).status, 200)
    const lines = await until(async () => {
      const all = await trace()
      return [heldRequest, lateRequest].every(request => all.some(one => one.request === request)) ? all : null
    }, 'both late calls\' trace lines')
    const lineOf = request => lines.find(one => one.request === request)
    return { held: lineOf(heldRequest), late: lineOf(lateRequest) }
  }
  let calls = await trio(0)
  const retried = calls.held.held !== 'chat'
  if (retried) {
    await pause(WAITED_MS + 2_000) // real time on purpose: the retry needs the same 11 s of the board's own quiet
    calls = await trio(1)
  }
  // The tracer's own verdicts (the precondition of the wiring under test).
  assert.equal(calls.held.held, 'chat', JSON.stringify(calls.held))
  assert.equal(calls.late.held ?? null, null, JSON.stringify(calls.late))

  // A write, so the next state is built anew with the hearing log as it stands now.
  assert.equal((await work('Lead', { action: 'note', to: 'main', text: 'after the calls' })).status, 200)
  const state = await until(async () => {
    const read = await stateNow()
    return Array.isArray(read.lateCalls) && read.lateCalls.length > 0 ? read : null
  }, 'the state names a late call')
  const waits = list => (Array.isArray(list) ? list : []).filter(one => typeof one.popup !== 'string').map(one => one.ms)
  // The board's own late call (a first trio whose Lead call the board held adds its two, never a held one).
  assert.equal(waits(state.lateCalls).length, retried ? 3 : 1, `late calls: ${JSON.stringify(state.lateCalls)}`)
  assert.ok(waits(state.lateCalls)[0] >= WAITED_MS, 'the board\'s own late call is counted')
  assert.deepEqual(state.heldCalls.filter(one => one.chat === 'Birch').map(one => [one.sent, one.ms]), [[seededSent, 80_000]], 'the trace\'s held call of before the start')
  const heldNow = state.heldCalls.filter(one => one.chat !== 'Birch').filter(one => one.ms >= WAITED_MS)
  assert.ok(heldNow.length >= 1, `held calls: ${JSON.stringify(state.heldCalls)}`)
  // B1891 (chat 1's review): with its chat and its send, so a popup ask is tied to its own chat's call.
  assert.deepEqual([heldNow.at(-1).chat, heldNow.at(-1).sent], ['Lead', heldNow.at(-1).at - heldNow.at(-1).ms])
})
