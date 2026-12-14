// F59 on a running board (a copy on a made-up project in a temporary folder), the real case of 2026-11-24: at 10:23 the app relaunched
// itself and every board chat's process ended; no hand claimed, the board launched five chats (all "the app did not start it") and the
// courier got an empty list at each run. Here five closed chats (Main, Workers 1, 2, 4 and 5) each have a word waiting, no hand claims
// (the hands' window, HANDS_GONE_MS, a minute on a real board; F59 review 2's quiet, NO_HANDS_MS, 3 minutes; F167: 10 and 30 seconds in
// this copy, with a wake pass every 3 s, by their env seams: SEAMS below), and the copy records its launches in a file
// (WORKER_BOARD_OPEN_STUB) instead of starting the program.

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import { answer, typed } from '../fixtures/lines.mjs'
import { foldOutbox } from '../src/store.mjs'
import { COURIER_ALIVE_MS } from '../src/wakeCarry.mjs'
import { markPass, waitForPass } from './waitFor.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const COPIED = ['server.mjs', 'run-game.mjs', 'start-board.mjs', 'package.json', 'src', 'public', 'roles', 'examples', 'fixtures']
const MIN = 60_000
const NAMES = ['Main', 'Worker 1', 'Worker 2', 'Worker 4', 'Worker 5']
const uuid = index => `${index}${index}${index}${index}${index}${index}${index}${index}-aaaa-4bbb-8ccc-dddddddddddd`
const appId = name => `local_${name.toLowerCase().replace(/ /g, '')}`
const sessionOf = name => uuid(NAMES.indexOf(name) + 1)
const pause = ms => new Promise(done => setTimeout(done, ms))
/**
 * F167 (chat 1, 2026-12-12: the file took 126 s of a gate): this copy's wake times by their env seams, in the same order as a real
 * board's. The wake pass 2 s after the start, then every 3 s (src/opener.mjs OPEN_FIRST_MS, OPEN_CHECK_MS: 10 s and a minute); the
 * hands' window 10 s (HANDS_GONE_MS, a minute); F59's quiet 30 s (server.mjs NO_HANDS_MS, 3 minutes; 90 s in this copy before F167).
 */
const PASS_MS = 3_000
const HANDS_GONE = 10_000
// Chat 1's review (2026-12-12): 30 s, so case 1's check before the quiet has 13 s of room after it under a gate's load.
const NO_HANDS = 30_000
const SEAMS = { WORKER_BOARD_OPEN_FIRST_MS: '2000', WORKER_BOARD_OPEN_CHECK_MS: String(PASS_MS), WORKER_BOARD_HANDS_GONE_MS: String(HANDS_GONE), WORKER_BOARD_NO_HANDS_MS: String(NO_HANDS) }

const freePort = () => new Promise(done => {
  const server = createServer().listen(0, '127.0.0.1', () => {
    const { port } = server.address()
    server.close(() => done(port))
  })
})

// B1902: the board says where it listens. A port freePort() gave may be taken by another file's board before this one binds it
// (the more load, the longer the gap): the board then takes the next free one (src/ports.mjs), and calls to the configured port
// reach that other board (403) or nobody (ECONNREFUSED).
const SAID = /Worker board: http:\/\/127\.0\.0\.1:(\d+)\//

function run(started, board, env) {
  const child = spawn(process.execPath, [join(board, 'server.mjs')], { cwd: board, env: { ...process.env, CLAUDE_CONFIG_DIR: join(dirname(board), 'claude-config'), WORKER_BOARD_TICK_MS: '1000', ...env, WORKER_BOARD_CHILD: '1' }, windowsHide: true })
  started.push(child)
  return new Promise((done, fail) => {
    let out = ''
    const late = setTimeout(() => fail(new Error(`The board did not start: ${out}`)), 90_000)
    const read = chunk => {
      out += chunk
      const said = SAID.exec(out)
      if (said === null) return
      clearTimeout(late)
      done({ child, port: Number(said[1]), out: () => out })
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
    if (await check()) return
    await pause(250)
  }
  throw new Error(`Not within ${Math.round(ms / 1000)} s: ${what}`)
}

/**
 * A board whose five chats are closed: each reported its session ended at `spell` (40 minutes ago), none claims the hands. `waiting` the
 * chats a word (the person's answer) waits for; `attempts` more tries of each chat's spell, by name; `pause` the person's pause;
 * `courierAgo` minutes since the courier's last call as data/wakes.json keeps it (F59 review 5), or null; `running` the chats that run (they
 * report idle, claim no hands: `keepRunning()` reports them again); `extra` more outbox lines, made from the board's spell and the time.
 */
async function boardOf(t, { waiting = NAMES, attempts = {}, pause: paused = null, courierAgo = null, running = [], extra = () => [], env = {} } = {}) {
  const now = Date.now()
  const spell = now - 40 * MIN
  const dir = await mkdtemp(join(tmpdir(), 'board-nohands-'))
  const started = []
  t.after(async () => {
    await Promise.all(started.map(stop))
    // B1304: Windows can hold a stopped board's files for seconds (EBUSY).
    await rm(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 500 })
  })
  const [board, project, app, transcripts] = ['board', 'project', 'app', 'transcripts'].map(name => join(dir, name))
  for (const part of COPIED) await cp(join(ROOT, part), join(board, part), { recursive: true })
  const put = async (path, text) => {
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, text)
  }
  const lines = [...waiting.map((name, index) => ({ id: `answer00000000${index}`, at: now - 5 * MIN, to: name, ask: `chat:${name}`, step: null, title: null, version: null, verdict: null, text: 'Yes, go on.', state: 'waiting' })), ...extra(spell, now)]
  await put(join(board, 'data', 'outbox.jsonl'), lines.length === 0 ? '' : `${lines.map(line => JSON.stringify(line)).join('\n')}\n`)
  const wakes = Object.fromEntries(Object.entries(attempts).map(([name, list]) => [name, [{ spell, attempts: list(spell, now), turnEndedAt: null, told: { failed: false, nobody: false } }]]))
  await put(join(board, 'data', 'wakes.json'), `${JSON.stringify({ wakes, ...(courierAgo === null ? {} : { courierAt: now - courierAgo * MIN }) })}\n`)
  if (paused !== null) await put(join(project, '.claude', 'work', 'pause.json'), JSON.stringify(paused(now)))
  await put(join(project, '.claude', 'chats', 'list.json'), '{"prefix":"Game - ","main":"Main"}')
  for (const name of NAMES) {
    await put(join(app, 'a', 'b', `${appId(name)}.json`), JSON.stringify({ title: `Game - ${name}`, sessionId: appId(name), cliSessionId: sessionOf(name), cwd: project, isArchived: false, createdAt: now - 600 * MIN, lastActivityAt: spell }))
  }
  await mkdir(transcripts, { recursive: true })
  // A running chat as wakeCarryBoard's Main: its conversation and its chat file.
  for (const name of running) {
    await put(join(transcripts, `${sessionOf(name)}.jsonl`), `${[typed(now - 8 * MIN, 'Status?'), answer(now - 7 * MIN, 'All fine.')].join('\n')}\n`)
    await put(join(project, '.claude', 'chats', `${sessionOf(name)}.json`), JSON.stringify({ name, role: name === 'Main' ? 'main' : 'worker', state: 'waiting', task: null, at: now - MIN }))
  }
  const port = await freePort()
  await writeFile(join(board, 'config.json'), JSON.stringify({ name: 'nohands', project, port, gamePort: 7340, gameRepo: '', appSessions: app, transcripts, usageHistory: join(app, 'none.json') }))
  const launchFile = join(dir, 'launches.jsonl')
  const { out, port: up } = await run(started, board, { WORKER_BOARD_HOME: join(dir, 'pc'), WORKER_BOARD_CARRY_BY_MODEL: '0', WORKER_BOARD_OPEN_STUB: launchFile, ...SEAMS, ...env })
  const upAt = Date.now()
  // Chat 1's review: the hands' window and the quiet count from the board's own start (server.mjs `startedAt`, kept in data/started.json),
  // which is earlier than `upAt` by the board's start-up time.
  let boardStart = null
  await until(async () => (boardStart = await readFile(join(board, 'data', 'started.json'), 'utf8').then(text => JSON.parse(text).at, () => null)) !== null, 'the board\'s start time', 30_000)
  assert.ok(Number.isFinite(boardStart) && boardStart <= upAt, `the board's start time: ${boardStart}`)
  const base = `http://127.0.0.1:${up}`
  const { key } = JSON.parse(await readFile(join(project, '.claude', 'board.json'), 'utf8'))
  const call = (path, body) => fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Board-Key': key, 'X-Workers-Mod': '0.27.1' }, body: JSON.stringify(body) })
  const json = async (path, body) => {
    const reply = await call(path, body)
    const text = await reply.text()
    assert.equal(reply.status, 200, text)
    const parsed = JSON.parse(text)
    return parsed.result ?? parsed
  }
  // Every chat's session ended at `spell`: none runs (the app's relaunch).
  for (const name of NAMES.filter(one => !running.includes(one))) await json('/api/bridge/report', { chat: name, session: sessionOf(name), report: { state: 'ended', since: spell, seq: 1, run: 1 } })
  let seq = 1
  const keepRunning = async () => {
    seq += 1
    for (const name of running) await json('/api/bridge/report', { chat: name, session: sessionOf(name), report: { state: 'idle', since: now - 2 * MIN, seq, run: 1 } })
  }
  await keepRunning()
  const claim = async name => (await json('/api/bridge/hands', { chat: name, session: sessionOf(name), mod: '0.27.1', can: ['send'] })).jobs ?? []
  const courier = async () => (await json('/api/bridge/wakes-due', {})).wakes
  const words = async () => foldOutbox(await readFile(join(board, 'data', 'outbox.jsonl'), 'utf8'))
  const carried = async () => (await words()).filter(one => one.command === 'wake-carry')
  const record = async () => JSON.parse(await readFile(join(board, 'data', 'wakes.json'), 'utf8'))
  const launches = () => readFile(launchFile, 'utf8').then(text => text.split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line)), () => [])
  // The state as the page reads it (the lanes' wake).
  const token = /[0-9a-f]{64}/.exec(await fetch(`${base}/`).then(reply => reply.text()))?.[0]
  const state = () => fetch(`${base}/api/state`, { headers: { 'X-Board-Token': token } }).then(reply => reply.json())
  /** Waits until the hands' window (HANDS_GONE) has passed since the board's start. */
  const handsGone = () => pause(Math.max(0, upAt + HANDS_GONE + 5_000 - Date.now()))
  /**
   * F167, chat 1's review: waits until two wake passes after the hands' window and 1 s more, counted from the board's own start: 13 s
   * before F59's quiet (NO_HANDS), so nothing for the courier yet, whatever the board's start-up took.
   */
  const beforeQuiet = () => pause(Math.max(0, boardStart + HANDS_GONE + 2 * PASS_MS + 1_000 - Date.now()))
  /** Waits until F59's quiet (NO_HANDS) has passed since the board's start: from then the board reads no hands. */
  const handsQuiet = () => pause(Math.max(0, upAt + NO_HANDS + 5_000 - Date.now()))
  return { out, call, json, claim, courier, words, carried, record, launches, state, handsGone, beforeQuiet, handsQuiet, keepRunning, upAt, spell, now }
}

// B1553 (gate diet): the cases each start a board of their own on a port of their own and wait out the same fixed windows (the hands' window,
// the quiet), so they run side by side: the file takes as long as its slowest case, not the sum of all six.
describe('F59: no hand claims after an app relaunch', { concurrency: true }, () => {
  it('F59, the 10:23 case: no hand, five wakes due, the courier called before the board started (kept, review 5): nothing until the hands are quiet (review 2), then ONE courier word each, no launch before its window; the courier takes each once and keeps them', { timeout: 300_000 }, async t => {
    const { claim, courier, carried, record, launches, beforeQuiet, state } = await boardOf(t, { courierAgo: 5 })
    // Past the hands' window and the wake passes after it, before the quiet: no word yet, and the launch waits (the courier counts).
    // F167: 13 s before the quiet by the board's clock (with a pass every 3 s, a check after it would find the words already; a real board's
    // next pass came later).
    await beforeQuiet()
    assert.deepEqual(await carried(), [], 'no courier word before NO_HANDS_MS of quiet')
    assert.deepEqual(await launches(), [], 'no launch while the hands may be back and the courier calls')
    // The wake pass after the quiet: one word for each closed chat, all to the courier, with no call of it on this board yet.
    await until(async () => (await carried()).length >= NAMES.length, 'a courier word for each closed chat', 90_000)
    // A moment for a launch that would come in the same pass.
    // B1907: one whole wake pass (the loop opener, every 3 s here) that began after the words stood.
    await waitForPass(state, await markPass(state, 'opener'), 30_000)
    const first = await carried()
    assert.deepEqual(first.map(one => [one.about, one.to, one.state]).sort(), NAMES.map(name => [name, 'the courier', 'waiting']), JSON.stringify(first))
    assert.deepEqual(await launches(), [], 'no launch while the courier\'s words wait (the board-wide one neither)')
    // The courier's run: each word once; then nothing.
    const due = await courier()
    assert.deepEqual(due.map(one => one.chat).sort(), [...NAMES].sort())
    assert.deepEqual(due.map(one => one.session).sort(), NAMES.map(appId).sort())
    assert.deepEqual(await courier(), [], 'never handed twice')
    // A hand comes back after the courier took them: no message job beside the courier's (a held word stays the courier's).
    const jobs = await claim('Main')
    assert.deepEqual(jobs.filter(job => NAMES.includes(job.chat)), [], JSON.stringify(jobs))
    assert.equal((await carried()).length, NAMES.length, 'never a second word for a spell')
    await until(async () => {
      const saved = await record()
      return NAMES.every(name => Number.isFinite(saved.wakes[name]?.at(-1)?.attempts?.[0]?.heldAt))
    }, 'the hand-offs saved', 10_000)
    const kept = await record()
    for (const name of NAMES) assert.deepEqual(kept.wakes[name].at(-1).attempts.map(one => [one.path, one.by, one.carry]), [['message', 'the courier', 'courier']], name)
    assert.equal(typeof kept.courierAt, 'number', 'the courier\'s call kept')
    assert.deepEqual(await launches(), [])
  })

  it('F59 review 1: a hand that may send comes back while the courier\'s words wait: it takes the messages in that claim, the words go back unspent, the courier gets none', { timeout: 300_000 }, async t => {
    const { claim, courier, carried, handsQuiet } = await boardOf(t)
    assert.deepEqual(await courier(), [])
    await handsQuiet()
    await until(async () => (await carried()).length >= NAMES.length, 'the courier\'s words', 90_000)
    // Main's hands are back and may send: the four workers' messages are its jobs now.
    const jobs = await claim('Main')
    const workers = NAMES.filter(name => name !== 'Main')
    assert.deepEqual(jobs.filter(job => workers.includes(job.chat)).map(job => [job.chat, job.to]).sort(), workers.map(name => [name, appId(name)]).sort(), JSON.stringify(jobs))
    const words = await carried()
    assert.deepEqual(words.filter(one => workers.includes(one.about)).map(one => [one.state, one.why]), workers.map(() => ['dropped', 'a hand that may send is back: it sends the wake']))
    assert.deepEqual(await courier(), [], 'the courier gets none of them')
  })

  it('F59: the courier\'s window passed untaken: the launch goes (the main chat first), and the courier gets no second word', { timeout: 300_000 }, async t => {
    // Each chat's courier word went 16 minutes ago and was never taken: failed (wake.mjs `pass`, COURIER_WAIT_MS).
    const untaken = name => (spell, now) => [{ path: 'message', at: now - 16 * MIN, by: 'the courier', jobId: `c0c0c0c0c0c0c0${NAMES.indexOf(name)}0`, sentAt: null, runBefore: 1, verdict: 'failed', verdictAt: now - MIN, why: 'the scheduled courier did not carry the message within 10 minutes', step: null, carry: 'courier' }]
    const { courier, carried, launches, handsGone } = await boardOf(t, { attempts: Object.fromEntries(NAMES.map(name => [name, untaken(name)])) })
    assert.deepEqual(await courier(), [])
    await until(async () => (await launches()).length >= 1, 'the first launch')
    assert.deepEqual((await launches())[0].chat, 'Main')
    assert.equal((await launches())[0].session, sessionOf('Main'))
    // Past the hands' window, the courier calling (it counts as the sender): the next launch, one per check; still no word for it.
    await handsGone()
    await courier()
    await until(async () => (await launches()).length >= 2, 'the next launch, no hand and the courier calling', 150_000)
    assert.deepEqual((await carried()).filter(one => ['waiting', 'taken'].includes(one.state)), [], 'one word per chat per spell: the courier\'s was its one')
    assert.equal(new Set((await launches()).map(one => one.chat)).size, (await launches()).length, 'each chat launched once')
  })

  it('F59 point 3: a launch that failed before the courier called: at the courier\'s next call its word is made and handed in that very call', { timeout: 300_000 }, async t => {
    // 10:24 Worker 4's launch, which the app did not start (2 minutes without its report). Only Worker 4 has a word waiting.
    const launchFailed = (spell, now) => [{ path: 'launch', at: now - 20 * MIN, by: 'board', jobId: `launch:${now - 20 * MIN}:Worker 4`, sentAt: now - 20 * MIN, runBefore: 1, verdict: 'failed', verdictAt: now - 18 * MIN, why: 'the app did not start it', step: null }]
    // Worker 5's launch failed too, and nothing waits for it (no wake need): the review's unverified point.
    const launchFailed5 = (spell, now) => launchFailed(spell, now).map(one => ({ ...one, jobId: one.jobId.replace('Worker 4', 'Worker 5') }))
    const { courier, record, launches, state, handsQuiet } = await boardOf(t, { waiting: ['Worker 4'], attempts: { 'Worker 4': launchFailed, 'Worker 5': launchFailed5 } })
    // No courier yet; past the quiet the spell would end here ("could not wake").
    await handsQuiet()
    const due = await courier()
    assert.deepEqual(due.map(one => [one.chat, one.session]), [['Worker 4', appId('Worker 4')]], 'handed in the call that found it')
    await until(async () => (await record()).wakes['Worker 4'].at(-1).attempts.length === 2, 'the courier\'s attempt saved', 10_000)
    const attempts = (await record()).wakes['Worker 4'].at(-1).attempts
    assert.deepEqual(attempts.map(one => [one.path, one.verdict, one.carry ?? null]), [['launch', 'failed', null], ['message', null, 'courier']])
    assert.deepEqual(await courier(), [], 'once')
    assert.deepEqual((await launches()).filter(one => one.chat === 'Worker 4'), [], 'Worker 4 is not launched again')
    // The courier counts now: Worker 4 waits for it; Worker 5, which no wake needs and no courier word goes to, keeps "could not wake".
    const lanes = (await state()).chats
    const wake = name => lanes.find(lane => lane.name === name).wake
    assert.deepEqual([wake('Worker 4').state, wake('Worker 4').final], ['sent', false])
    assert.deepEqual([wake('Worker 5').state, wake('Worker 5').final, wake('Worker 5').need], ['failed', true, false], JSON.stringify(wake('Worker 5')))
  })

  it('F59 re-check b: the courier stops calling: its untaken word goes back (no try spent) at the first pass after its alive window, and the launch goes', { timeout: 300_000 }, async t => {
    // Main runs (no board-wide "nobody ran" launch), its hands claim nothing. Worker 4's courier word went a minute ago, untaken; the courier
    // last called so long ago that it counts only until about 95 s from now (COURIER_ALIVE_MS).
    const word = (spell, now) => [{ id: 'c0c0c0c0c0c0c0f9', at: now - MIN, to: 'the courier', command: 'wake-carry', about: 'Worker 4', forModel: true, spell, session: appId('Worker 4'), wakeText: 'The worker board holds words for you: run work next', text: 'Wake Worker 4', state: 'waiting' }]
    const attempt = (spell, now) => [{ path: 'message', at: now - MIN, by: 'the courier', jobId: 'c0c0c0c0c0c0c0f9', sentAt: null, runBefore: 1, verdict: null, verdictAt: null, why: null, step: null, carry: 'courier' }]
    // F167: the courier counts until 45 s after the case's `now` (it was about 95 s), from `now`, so the board's start-up eats no margin.
    const courierAgo = 25 - 45 / 60
    const { words, record, launches, keepRunning, state, now } = await boardOf(t, { waiting: ['Worker 4'], running: ['Main'], attempts: { 'Worker 4': attempt }, extra: word, courierAgo, env: { WORKER_BOARD_STATE_MS: '1000' } })
    // The end of the courier's alive window by the board's own rule (courierAlive: alive while now - courierAt <= COURIER_ALIVE_MS).
    const mark = now - courierAgo * MIN + COURIER_ALIVE_MS
    const carry = async () => (await words()).find(one => one.id === 'c0c0c0c0c0c0c0f9')
    // While the courier counts (the passes every 3 s): the word waits, no launch.
    // F171 (chat 1, 2026-12-14; was B1902's test-clock stamp with a mark 15 s early, which a slow start under a gate's load left no
    // reading before): each reading is judged by the board's own stamp on a state read begun after it (`readAt`, taken after the board
    // read its words). A state built before the reading (the board keeps one for WORKER_BOARD_STATE_MS) does not judge it. A stamp before
    // the window's end means the reading came before the board's first pass after it, the only pass that drops the word and launches.
    let seen = null
    for (;;) {
      await keepRunning()
      const reading = { state: (await carry()).state, launched: await launches() }
      const after = Date.now()
      const { readAt } = await state()
      if (Number.isFinite(readAt) && readAt >= after && readAt < mark) seen = { ...reading, at: readAt }
      if (Date.now() >= mark) break
      await pause(1000)
    }
    assert.notEqual(seen, null, 'no reading before the mark')
    assert.equal(seen.state, 'waiting', 'it waits while the courier counts')
    assert.deepEqual(seen.launched, [], 'no launch while the courier counts')
    // The first pass after its window: the word goes back, and Worker 4's own launch goes.
    for (const end = Date.now() + 80_000; Date.now() < end && (await launches()).length === 0;) {
      await keepRunning()
      await pause(1000)
    }
    assert.deepEqual((await launches()).map(one => one.chat), ['Worker 4'])
    assert.deepEqual([(await carry()).state, (await carry()).why], ['dropped', 'the courier no longer calls: the launch may go'])
    await until(async () => ((await record()).wakes['Worker 4'].at(-1).attempts ?? []).every(one => one.jobId !== 'c0c0c0c0c0c0c0f9'), 'its attempt given back', 10_000)
    assert.deepEqual((await record()).wakes['Worker 4'].at(-1).attempts.map(one => one.path), ['launch'], 'no try spent: the launch is the spell\'s one try')
  })

  it('F59: the person\'s pause holds it: no hand, the courier calling, nothing for it and no launch', { timeout: 300_000 }, async t => {
    const { courier, carried, launches, handsQuiet, state } = await boardOf(t, { pause: now => ({ state: 'pausing', since: now - 2 * MIN, by: 'person' }) })
    assert.deepEqual(await courier(), [])
    await handsQuiet()
    assert.deepEqual(await courier(), [], 'the courier\'s call makes no word while the person pauses')
    // Past a wake pass with no hand and the courier calling.
    // B1907: one whole wake pass (every 3 s here) that began after the hands' quiet must run and make nothing while the person pauses.
    await waitForPass(state, await markPass(state, 'opener'), 30_000)
    assert.deepEqual(await carried(), [])
    assert.deepEqual(await launches(), [])
  })
})
