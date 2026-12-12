// B1535 (X93, chat 1's way A): the live cases of 2026-11-25 through the server's own pass. At 19:50 Worker 2's turn-ended took
// 28 s, 26 s of it in its hand-over's decide (a whole rebuild); at 19:55 the main chat's next took 49 s, 39 s of it before the
// board's handler even began, as the loop was held by a build. A copy of the board whose every build holds its thread 10 s
// (WORKER_BOARD_BUILD_BLOCK_MS): while one runs, other chats' calls are taken and answered from the kept state sooner than a call
// held behind the build could be (F88: the bound is the build's rest less a second, so a go-live's load fails nothing), a
// call that needs a fresh state (the decide, a next after a write) awaits the build without holding anyone, and the call trace
// shows the loop free. A copy of the board on a made-up project in a temporary folder only.

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer, request as httpRequest } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { answer, assistant, tool, toolResult, typed } from '../fixtures/lines.mjs'
import { parseItem } from '../src/work/item.mjs'
import { migrateBacklog, stamp } from '../src/work/migrate.mjs'
import { writeStore } from '../src/work/store.mjs'
import { readTextForWait, writtenAtForWait } from './readForWait.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const COPIED = ['server.mjs', 'run-game.mjs', 'start-board.mjs', 'package.json', 'src', 'public', 'roles', 'examples', 'fixtures']
const NOW = Date.now()
const MIN = 60_000
/** Every build of the copy holds its thread this long (the 19:50 decide waited 26 s on a full PC). */
const BUILD_MS = 10_000
/** The call that must not wait is sent this far into the build (or the hang). */
const INTO_MS = 1_500
/**
 * F88 (2026-11-28): a bound is what the fault would cost at least, less a second. A call held behind the build (or the hung thread)
 * waits its rest; under a go-live's load a call answered from the kept state took up to 3.3 s and the loop was held 1.9 s, past the
 * old bound of 1 s, on no fault. So the build is 10 s (was 6 s) and the hang limit 8 s (was 3 s): a held call waits 8.5 s or 6.5 s.
 */
const heldBound = rest => rest - 1_000
/** What must not wait for a build is answered within this (7.5 s: a call held behind the build waits 8.5 s at least). */
const QUICK_MS = heldBound(BUILD_MS - INTO_MS)
const MOD = '0.33.0'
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
    if (await check()) return
    await pause(200)
  }
  throw new Error(`Not within 120 s: ${what}`)
}

async function timed(call) {
  const from = Date.now()
  const answered = await call()
  return { answered, ms: Date.now() - from }
}

/** A copy of the board on a made-up project with three chats, started with `env`; its work and report calls. */
async function boardWith(t, env, { workers = ['Digger', 'Delver'], steps = [], linesOf = () => null } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'board-thread-'))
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
  const NAMES = { Lead: 'lead-id', ...Object.fromEntries(workers.map(name => [name, `${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-id`])) }
  for (const [name, id] of Object.entries(NAMES)) {
    await put(join(chats, `${id}.json`), JSON.stringify({ name, role: name === 'Lead' ? 'main' : 'worker', state: 'waiting', task: null, at: NOW - 5 * MIN }))
    await put(join(app, 'a', 'b', `local_${id}.json`), JSON.stringify({ title: `Garden - ${name}`, sessionId: `local_${id}`, cliSessionId: id, cwd: project, isArchived: false, createdAt: name.length, lastActivityAt: NOW - MIN }))
    await put(join(transcripts, `${id}.jsonl`), `${(linesOf(name) ?? [typed(NOW - 9 * MIN, 'Go on.'), answer(NOW - 8 * MIN, 'On it.')]).join('\n')}\n`)
  }
  // B1598: and the ready steps a case gives (`steps`: ids), which go out beyond the focus.
  const backlog = migrateBacklog('## Garden\n- [ ] B730 Something else (about 1 h)\n', { now: NOW })
  for (const id of steps) {
    backlog.items.set(id, parseItem([`Id: ${id}`, 'Kind: step', `Title: Ready step ${id}`, 'State: refined', 'Refined: ready', 'Activity: Garden', `Since: ${stamp(NOW - 30 * MIN)}`, '', '## History', ''].join('\n')))
    backlog.activities[0].steps.push(id)
  }
  await writeStore(join(project, '.claude', 'work'), backlog, undefined, { now: NOW })
  const port = await freePort()
  await writeFile(join(board, 'config.json'), JSON.stringify({ name: 'thread', project, port, gamePort: 7371, gameRepo: '', appSessions: app, transcripts, usageHistory: join(app, 'none.json'), handover: 'sequence', ...(steps.length > 0 ? { handOutBeyondFocus: true } : {}) }))
  await run(started, board, { WORKER_BOARD_HOME: join(dir, 'pc'), ...env })
  const { key } = JSON.parse(await readFile(join(project, '.claude', 'board.json'), 'utf8'))
  const base = `http://127.0.0.1:${port}`
  let count = 0
  const requestOf = name => `${NAMES[name]}-${Date.now()}-${++count}`
  // A connection of its own per call (no kept-alive socket the board may close while its loop is held: a reset, not an answer).
  const bridge = (path, body, request = null) => new Promise((done, fail) => {
    const text = JSON.stringify(body)
    const sent = httpRequest(`${base}/api/bridge/${path}`, {
      method: 'POST', agent: false,
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(text), 'X-Board-Key': key, 'X-Workers-Mod': MOD, ...(request === null ? {} : { 'X-Work-Request': request }) },
    }, reply => {
      let got = ''
      reply.setEncoding('utf8')
      reply.on('data', chunk => { got += chunk })
      reply.on('end', () => {
        let parsed = got
        try {
          parsed = JSON.parse(got)
        } catch {
          // a refusal's words
        }
        done({ status: reply.statusCode, body: parsed })
      })
    })
    sent.on('error', fail)
    sent.end(text)
  })
  let seq = 0
  const report = (name, state) => bridge('report', { chat: name, session: NAMES[name], report: { state, since: Date.now(), background: false, run: 1, seq: ++seq } })
  const work = (name, body, request = requestOf(name)) => ({ request, done: bridge('work', { chat: name, session: NAMES[name], ...body }, request) })

  await until(async () => {
    for (const name of Object.keys(NAMES)) if ((await report(name, 'busy')).status !== 200) return false
    return true
  }, 'every chat\'s report kept')
  await until(async () => (await work(workers.at(-1), { action: 'pause-state' }).done).status === 200, 'the board answers work calls')
  return { board, project, work, report, base }
}

/** B1579: the page's token the copy is started with (WORKER_BOARD_TOKEN), and its /api/state as the page reads it. */
const TOKEN = 'b'.repeat(64)
async function pageState(base) {
  const res = await fetch(`${base}/api/state`, { headers: { 'X-Board-Token': TOKEN } })
  assert.equal(res.status, 200)
  return res.json()
}
const titlesOf = state => (state.backlog ?? []).flatMap(activity => activity.steps ?? []).map(step => step.title ?? step.text ?? '')

for (const way of ['thread', 'loop']) {
  const said = way === 'thread'
    ? 'B1579: the thread reads the sources itself: what goes in holds no store item nor chat file, and a write shows in the next state'
    : 'B1579: the fallback (no thread) reads the sources in the loop, and a write shows in the next state'
  test(said, { timeout: 400_000 }, async t => {
    const sentLog = join(await mkdtemp(join(tmpdir(), 'board-sent-')), 'sent.jsonl')
    t.after(() => rm(dirname(sentLog), { recursive: true, force: true }))
    const { work, base } = await boardWith(t, { WORKER_BOARD_TOKEN: TOKEN, WORKER_BOARD_SENT_LOG: sentLog, ...(way === 'loop' ? { WORKER_BOARD_STATE_THREAD: 'off' } : {}) })
    // The state built from the store as the build's own place read it: the store's step is there.
    await until(async () => titlesOf(await pageState(base)).some(title => title.includes('Something else')), 'the store\'s step in the state')
    // A write through the work tool: its reset makes the next state read the store anew, in the thread too: neither the thread's read of
    // the store (kept 30 s) nor its shared listing (1.5 s, which the loop's write does not drop there) holds it back.
    const made = await work('Lead', { action: 'new', title: 'Plant the marker bulbs by the gate', activity: 'Garden', text: 'MARKER-B1579 in the bed.' }).done
    assert.equal(made.status, 200, JSON.stringify(made.body))
    // The page may be answered from the kept state while the build after the write runs; within that build's time it shows.
    const madeAt = Date.now()
    while (!titlesOf(await pageState(base)).some(title => title.includes('Plant the marker bulbs'))) {
      assert.ok(Date.now() - madeAt < 5_000, `the new step is not in the states 5 s after the write: ${JSON.stringify(titlesOf(await pageState(base)))}`)
      await pause(100)
    }
    // What each build handed the thread: the loop's small facts, never the store's items, the chats' files or their transcripts; with no
    // thread, nothing was handed (every build in the loop).
    const sent = (await readFile(sentLog, 'utf8').catch(() => '')).split('\n').filter(Boolean)
    if (way === 'loop') return assert.deepEqual(sent, [])
    assert.ok(sent.length >= 2, `${sent.length} builds`)
    for (const line of sent) {
      assert.deepEqual(Object.keys(JSON.parse(line)), ['facts'])
      for (const words of ['Something else', 'MARKER-B1579', 'Garden - Digger', 'On it.']) assert.ok(!line.includes(words), `the thread was handed ${words}: ${line.slice(0, 300)}`)
    }
  })
}

test('the 19:50 and 19:55 cases: while a build of 10 s runs in its thread, other calls are answered from the kept state before a held call could be, and the loop stays free', { timeout: 400_000 }, async t => {
  const { board, work } = await boardWith(t, { WORKER_BOARD_BUILD_BLOCK_MS: String(BUILD_MS) })

  // 19:50: Digger's turn ends; its hand-over's decide reads the state anew, a build of 10 s.
  const turnFrom = Date.now()
  const turn = work('Digger', { action: 'turn-ended', since: Date.now() - MIN })
  await pause(INTO_MS) // real time on purpose: the calls must come while the 10 s build runs
  // Meanwhile: Delver's note and the Lead's pause-state are answered from the kept state, each within QUICK_MS.
  const note = work('Delver', { action: 'note', to: 'main', text: 'a note while the board builds' })
  const noted = await timed(() => note.done)
  assert.equal(noted.answered.status, 200, JSON.stringify(noted.answered.body))
  assert.ok(noted.ms < QUICK_MS, `a work note waited ${noted.ms} ms while a build ran`)
  const asked = await timed(() => work('Lead', { action: 'pause-state' }).done)
  assert.equal(asked.answered.status, 200, JSON.stringify(asked.answered.body))
  assert.ok(asked.ms < QUICK_MS, `pause-state waited ${asked.ms} ms while a build ran`)
  // B1598: the turn end itself is decided from the kept state (the store and the outbox read anew), so it no longer waits for a build.
  const ended = await turn.done
  const turnMs = Date.now() - turnFrom
  assert.equal(ended.status, 200, JSON.stringify(ended.body))
  assert.ok(turnMs < BUILD_MS - 1_000, `the turn end waited ${turnMs} ms: for a build`)

  // 19:55: a next sent while a build runs is taken at once (before, 39 s passed before the handler began); it may await the build.
  const busyTurn = work('Delver', { action: 'turn-ended', since: Date.now() - MIN })
  await pause(INTO_MS) // real time on purpose: the next must be sent while a build runs
  const next = work('Lead', { action: 'next' })
  const nexted = await next.done
  assert.equal(nexted.status, 200, JSON.stringify(nexted.body))
  await busyTurn.done

  // The trace (data/call-trace.jsonl): the note and the next were taken within QUICK_MS of their send, the loop never held that
  // long while they ran, and the build ran in its thread.
  let traced = []
  await until(async () => {
    traced = (await readTextForWait(join(board, 'data', 'call-trace.jsonl'))).split('\n').filter(Boolean).map(line => JSON.parse(line))
    return [note.request, next.request].every(request => traced.some(one => one.request === request))
  }, 'the trace of the note and the next')
  for (const request of [note.request, next.request]) {
    const line = traced.find(one => one.request === request)
    assert.ok(line.beforeBoard < QUICK_MS, `${line.action}: taken ${line.beforeBoard} ms after its send: ${JSON.stringify(line)}`)
    assert.ok(line.loopMax < QUICK_MS, `${line.action}: the loop was held ${line.loopMax} ms: ${JSON.stringify(line)}`)
    assert.ok(line.jobs.includes('state build (thread)'), `${line.action}: ${JSON.stringify(line.jobs)}`)
  }
  assert.equal(traced.find(one => one.request === note.request).stateWhy, 'kept')
})

test('chat 1\'s check: a hung thread (16 s, its hang limit 8 s) holds nobody: calls answer from the kept state, the hung read fails, the next is built in the loop', { timeout: 400_000 }, async t => {
  // F88: the hang limit 8 s (was 3 s) and the hang 16 s (was 10 s): a note held until the limit ends the hang waits 6.5 s at least.
  const LIMIT_MS = 8_000
  const STUCK_MS = 16_000
  const HUNG_QUICK_MS = heldBound(LIMIT_MS - INTO_MS)
  const { work } = await boardWith(t, { WORKER_BOARD_BUILD_LIMIT_MS: String(LIMIT_MS), WORKER_BOARD_THREAD_BLOCK_MS: String(STUCK_MS) })
  // Digger's turn ends: its decide reads anew; the thread's build hangs and is ended at 8 s (that read fails, never answered with
  // the kept state), and the turn end's own repeat or the next call reads anew, in the loop.
  const turnFrom = Date.now()
  const turn = work('Digger', { action: 'turn-ended', since: Date.now() - MIN })
  await pause(INTO_MS) // real time on purpose: the note must come while the thread hangs
  const noted = await timed(() => work('Delver', { action: 'note', to: 'main', text: 'a note while the thread hangs' }).done)
  assert.equal(noted.answered.status, 200, JSON.stringify(noted.answered.body))
  assert.ok(noted.ms < HUNG_QUICK_MS, `a work note waited ${noted.ms} ms while the thread hung`)
  await turn.done
  const turnMs = Date.now() - turnFrom
  assert.ok(turnMs < STUCK_MS - 2_000, `the turn end waited ${turnMs} ms for a hung thread`)
  // The next read is built in the loop: the turn end again answers, with a decision.
  const again = await timed(() => work('Digger', { action: 'turn-ended', since: Date.now() - MIN }).done)
  assert.equal(again.answered.status, 200, JSON.stringify(again.answered.body))
  assert.ok(again.ms < STUCK_MS - 2_000, `the turn end after the hang waited ${again.ms} ms`)
})

// B1598's case; B1674: each answer had to come within 2 s, and one go-live check failed on it on a busy PC (2728 ms), not when it ran
// again alone. What the 2 s caught beside `decideWhy` is an answer that waits for a build some other way: a decision that reads the
// state anew and still says `kept`, or a give whose own write is followed by a whole read (the work API's `advance`, part of the 17:23
// case). Now that is proven by order: a build begins before the first turn end is sent, and all eight answers come before any build
// ends (the copy writes each build's end to WORKER_BOARD_PARTS_LOG). A build holds its thread BUILD_MS, so an answer that waits for
// the running build, or for a new one, comes after a build's end. What failing looks like: "was answered after a build that ended
// <n> ms before it".
test('B1598, the 17:23 case of 11-28: eight turn ends at once while a build of 10 s runs are all answered before it ends, and no step goes twice', { timeout: 400_000 }, async t => {
  const logs = await mkdtemp(join(tmpdir(), 'board-builds-'))
  t.after(() => rm(logs, { recursive: true, force: true }))
  const [sentLog, partsLog] = ['sent.jsonl', 'parts.jsonl'].map(name => join(logs, name))
  const WORKERS = Array.from({ length: 8 }, (_, index) => `Worker ${index + 1}`)
  const STEPS = ['B801', 'B802', 'B803']
  const { board, project, work, base } = await boardWith(t, {
    WORKER_BOARD_BUILD_BLOCK_MS: String(BUILD_MS), WORKER_BOARD_TOKEN: TOKEN, WORKER_BOARD_SENT_LOG: sentLog, WORKER_BOARD_PARTS_LOG: partsLog,
  }, { workers: WORKERS, steps: STEPS })
  // A build that just began: the copy writes a line to WORKER_BOARD_SENT_LOG as it hands a build to the thread, which holds it
  // BUILD_MS, so within a second of a line that build has 9 s left. The page's read that starts one may wait for it: it is not awaited.
  let isReading = false
  await until(async () => {
    if (Date.now() - await writtenAtForWait(sentLog) < 1_000) return true
    if (!isReading) {
      isReading = true
      void pageState(base).catch(() => {}).finally(() => { isReading = false })
    }
    return false
  }, 'a build that just began')
  const sentAt = Date.now()
  // The eight workers end their turns within a second (at 17:23 the eight came within 17 s and waited 6 to 21 s each, one decision
  // after another, each on whole rebuilds).
  const calls = []
  for (const name of WORKERS) {
    const call = work(name, { action: 'turn-ended', since: Date.now() - MIN })
    calls.push({ name, request: call.request, done: call.done.then(answered => ({ answered, at: Date.now() })) })
    await pause(100)
  }
  const answers = await Promise.all(calls.map(one => one.done))
  for (const [index, { answered }] of answers.entries()) assert.equal(answered.status, 200, `${WORKERS[index]}: ${JSON.stringify(answered.body)}`)
  // The same decisions as before: the three ready steps go to three workers, each once; no worker gets two.
  const given = answers.map(({ answered }) => answered.body?.handover?.envelope?.step ?? null).filter(step => step !== null)
  assert.deepEqual([...given].sort(), STEPS)
  const owners = []
  for (const id of STEPS) {
    const text = await readFile(join(project, '.claude', 'work', `${id}.md`), 'utf8')
    assert.match(text, /^State: queued$/m, `${id}: ${text}`)
    owners.push(/^Owner: (.+)$/m.exec(text)?.[1])
  }
  assert.equal(new Set(owners).size, 3, JSON.stringify(owners))
  // The call trace names how each decision read the state: from the kept state, no whole read in the answer.
  let traced = []
  await until(async () => {
    traced = (await readTextForWait(join(board, 'data', 'call-trace.jsonl'))).split('\n').filter(Boolean).map(line => JSON.parse(line))
    return calls.every(one => traced.some(line => line.request === one.request))
  }, 'the trace of the eight turn ends')
  for (const one of calls) {
    const line = traced.findLast(each => each.request === one.request)
    assert.equal(line.decideWhy, 'kept', `${one.name}: ${JSON.stringify(line)}`)
  }
  // The order. The trace comes up to 2 s after the last answer, so the end of every build that ended before that answer is written.
  const ends = (await readTextForWait(partsLog)).split('\n').filter(Boolean).map(line => JSON.parse(line).to).filter(to => Number.isFinite(to) && to >= sentAt)
  t.diagnostic(`17:23 case: the last answer ${Math.max(...answers.map(one => one.at)) - sentAt} ms after the first send, the first end of a build after it ${ends.length === 0 ? 'not yet' : `${Math.min(...ends) - sentAt} ms`}`)
  for (const [index, { at }] of answers.entries()) {
    const end = ends.find(to => to <= at)
    assert.equal(end, undefined, `${WORKERS[index]}'s turn end was answered after a build that ended ${at - end} ms before it`)
  }
})

/** B1598 (chat 1's review): the traced decision of one call, once its line is in the copy's call trace. */
async function tracedOf(board, request) {
  let line = null
  await until(async () => {
    const traced = (await readTextForWait(join(board, 'data', 'call-trace.jsonl'))).split('\n').filter(Boolean).map(one => JSON.parse(one))
    line = traced.findLast(one => one.request === request) ?? null
    return line !== null
  }, `the trace of ${request}`)
  return line
}
const stateOfStep = async (project, id) => /^State: (.+)$/m.exec(await readFile(join(project, '.claude', 'work', `${id}.md`), 'utf8'))?.[1]

test('B1598, chat 1\'s review: a worker that told the main chat it paused for the limit is decided after a whole read and given nothing', { timeout: 400_000 }, async t => {
  const PAUSE = 'Note from Garden - Digger: paused for the limit until 23:59'
  const paused = [typed(NOW - 9 * MIN, 'Go on.'), assistant(NOW - 3 * MIN, 'tool_use', [tool('SendMessage', { to: 'Garden - Lead', message: PAUSE })]), toolResult(NOW - 3 * MIN), answer(NOW - 3 * MIN + 1000, 'Paused for the limit.')]
  const { board, project, work } = await boardWith(t, {}, { steps: ['B801'], linesOf: name => (name === 'Digger' ? paused : null) })
  const call = work('Digger', { action: 'turn-ended', since: NOW - 3 * MIN + 1000 })
  const answered = await call.done
  assert.equal(answered.status, 200, JSON.stringify(answered.body))
  assert.equal(answered.body?.handover?.envelope ?? null, null, JSON.stringify(answered.body?.handover))
  assert.equal((await tracedOf(board, call.request)).decideWhy, 'pause note')
  assert.equal(await stateOfStep(project, 'B801'), 'refined')
  // The other worker, not paused, is decided from the kept state and given the step.
  const other = work('Delver', { action: 'turn-ended', since: Date.now() - MIN })
  assert.equal((await other.done).body?.handover?.envelope?.step, 'B801')
  assert.equal((await tracedOf(board, other.request)).decideWhy, 'kept')
})

test('B1598, chat 1\'s review: a decision whose kept facts fail is made again after a whole read, and gives the step', { timeout: 400_000 }, async t => {
  const { board, project, work } = await boardWith(t, { WORKER_BOARD_KEPT_FACTS_FAIL: '1' }, { steps: ['B801'] })
  const call = work('Digger', { action: 'turn-ended', since: Date.now() - MIN })
  const answered = await call.done
  assert.equal(answered.status, 200, JSON.stringify(answered.body))
  assert.equal(answered.body?.handover?.envelope?.step, 'B801', JSON.stringify(answered.body?.handover))
  assert.equal((await tracedOf(board, call.request)).decideWhy, 'kept failed')
  assert.equal(await stateOfStep(project, 'B801'), 'queued')
})

/**
 * B1718 (X93: the 14:17:13 turn end waited 14.6 s in decide, and the trace could not say for what): through a copy of the board, each
 * turn end's decide is cut into its waits. A decision from the kept state that gives a step waited for the hand-over's turn, the landing
 * lock, the chat's transcript, the store, and the write of the step with its flush and rename; one after a whole read (a worker that
 * told the main chat it paused) waited for a state build, which holds its thread 3 s here, and is named by it.
 */
test('B1718: a turn end\'s decide names what it waited for, through the board\'s own server', { timeout: 400_000 }, async t => {
  const { callCause, WAITS } = await import('../src/callTrace.mjs')
  const PAUSE = 'Note from Garden - Digger: paused for the limit until 23:59'
  const paused = [typed(NOW - 9 * MIN, 'Go on.'), assistant(NOW - 3 * MIN, 'tool_use', [tool('SendMessage', { to: 'Garden - Lead', message: PAUSE })]), toolResult(NOW - 3 * MIN), answer(NOW - 3 * MIN + 1000, 'Paused for the limit.')]
  const { board, work } = await boardWith(t, { WORKER_BOARD_BUILD_BLOCK_MS: '3000' }, { steps: ['B801'], linesOf: name => (name === 'Digger' ? paused : null) })
  const give = work('Delver', { action: 'turn-ended', since: NOW - 8 * MIN })
  assert.equal((await give.done).body?.handover?.envelope?.step, 'B801')
  const gave = await tracedOf(board, give.request)
  assert.equal(gave.decideWhy, 'kept')
  for (const wait of ['queue', 'lock', 'transcript', 'store', 'write', 'flush', 'rename']) assert.ok(Number.isFinite(gave.waits?.decide?.[wait]), `${wait} in ${JSON.stringify(gave.waits)}`)
  const whole = await work('Digger', { action: 'turn-ended', since: NOW - 3 * MIN + 1000 })
  assert.equal((await whole.done).status, 200)
  const read = await tracedOf(board, whole.request)
  assert.equal(read.decideWhy, 'pause note')
  assert.ok(read.waits.decide.build >= 2_500, JSON.stringify(read.waits))
  assert.equal(callCause(read).wait, 'build', JSON.stringify(read))
  t.diagnostic(`B1718: given ${JSON.stringify(gave.waits)} ${JSON.stringify(gave.cpuParts)} ${JSON.stringify(gave.slowFile)}; whole read ${JSON.stringify(read.waits)}`)
  for (const line of [gave, read]) {
    for (const [wait, ms] of Object.entries(line.waits.decide)) assert.ok([...WAITS, 'rest'].includes(wait) && Number.isFinite(ms), `${wait}: ${ms}`)
    // A wait may overlap others, never its own part.
    const decide = line.marks.decide - line.marks.action
    for (const [wait, ms] of Object.entries(line.waits.decide)) assert.ok(ms <= decide + 1, `${wait} ${ms} ms in a decide of ${decide} ms`)
  }
})
