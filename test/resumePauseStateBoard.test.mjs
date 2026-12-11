// B1767 (X93 after Resume all, 2026-12-05): right after Resume all every chat starts at once and polls pause-state while writes land. Three
// of the burst's slow calls were a pause-state waiting for whole state builds after a write (Main 19.5 s, Workers 1 and 2 about 4.8 s).
// Only the main chat's answer reads lanes (its resume list, while resuming: work/pause.mjs `pauseAnswer`), so a worker's pause-state
// answers from the kept state (keptState.mjs `pauseReadsLanes`), and main's reads fresh but waits for at most one build begun after it
// arrived, also when a write lands during that build (folders.mjs `cached`).
// Through the server's own pass: a copy of the board on a made-up project in a temporary folder, Lead (main) and six workers each holding
// a step, pause.json resuming. Every whole read of the copy takes READ_MS (WORKER_BOARD_READ_DELAY_MS); a hold file (WORKER_BOARD_READ_HOLD)
// keeps one build stale and under way while the calls arrive; the copy logs each build's start (WORKER_BOARD_READ_LOG).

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
/** Every whole read of the copy takes this long. */
const READ_MS = 3_000
/** A pause-state answered from the kept state answers well within one read. */
const QUICK_MS = 1_500
const WORKERS = ['Ash', 'Birch', 'Cedar', 'Dale', 'Elm', 'Fir']
/** The worker that starts while main's pause-state waits for the build under way. */
const STARTER = 'Cedar'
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

async function until(check, what, ms = 120_000) {
  for (const end = Date.now() + ms; Date.now() < end;) {
    const found = await check()
    if (found) return found
    await pause(50)
  }
  throw new Error(`Not within ${ms / 1000} s: ${what}`)
}

/** What `call` answered and how long it took. */
async function timed(call) {
  const from = Date.now()
  const answered = await call()
  return { answered, ms: Date.now() - from }
}

test('a resume with six workers and main polling pause-state while writes land: the workers answer from the kept state, main waits for one build begun after it arrived and names the chat that started meanwhile', { timeout: 400_000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'resume-pause-state-'))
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
  const NAMES = Object.fromEntries(['Lead', ...WORKERS].map(name => [name, `${name.toLowerCase()}-id`]))
  for (const [name, id] of Object.entries(NAMES)) {
    await put(join(chats, `${id}.json`), JSON.stringify({ name, role: name === 'Lead' ? 'main' : 'worker', state: 'waiting', task: null, at: NOW - 5 * MIN }))
    await put(join(app, 'a', 'b', `local_${id}.json`), JSON.stringify({ title: `Garden - ${name}`, sessionId: `local_${id}`, cliSessionId: id, cwd: project, isArchived: false, createdAt: name.length, lastActivityAt: NOW - MIN }))
    await put(join(transcripts, `${id}.jsonl`), `${[typed(NOW - 9 * MIN, 'Go on.'), answer(NOW - 8 * MIN, 'On it.')].join('\n')}\n`)
  }
  const workDir = join(project, '.claude', 'work')
  await writeStore(workDir, migrateBacklog(`## Garden\n${WORKERS.map((name, index) => `- [ ] B${11 + index} Tend bed ${index + 1} (for ${name}; about 1 h)\n`).join('')}`, { now: NOW }), undefined, { now: NOW })
  const port = await freePort()
  await writeFile(join(board, 'config.json'), JSON.stringify({ name: 'resume-pause-state', project, port, gamePort: 7380, gameRepo: '', appSessions: app, transcripts, usageHistory: join(app, 'none.json'), refreshSeconds: 3600 }))
  const readLog = join(dir, 'reads.log')
  const hold = join(dir, 'read.hold')
  // No loop of the board starts a build by a timer meanwhile (the reconciler every refreshSeconds, the look every tick): only what the
  // calls and the page's read do reads the state here, so the read log's starts are theirs.
  await run(started, board, { WORKER_BOARD_HOME: join(dir, 'pc'), WORKER_BOARD_READ_DELAY_MS: String(READ_MS), WORKER_BOARD_TICK_MS: String(3_600_000), WORKER_BOARD_READ_LOG: readLog, WORKER_BOARD_READ_HOLD: hold })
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
  const reads = async () => (await readFile(readLog, 'utf8').catch(() => '')).split('\n').filter(Boolean).map(Number)
  const token = /[0-9a-f]{64}/.exec(await fetch(`${base}/`).then(reply => reply.text()))?.[0]
  const pageRead = () => fetch(`${base}/api/state`, { headers: { 'X-Board-Token': token } }).then(reply => reply.json())
  const note = text => work('Lead', { action: 'note', to: 'main', text })

  // Every chat heard; each worker takes its step, then goes idle (it holds it, as before a pause).
  await until(async () => (await Promise.all(['Lead', ...WORKERS].map(name => report(name, 'busy')))).every(one => one.status === 200), 'every chat\'s report kept')
  for (const [index, name] of WORKERS.entries()) {
    const taken = await work(name, { action: 'take', id: `B${11 + index}`, branch: `b${11 + index}-bed`, minutes: 45 })
    assert.equal(taken.status, 200, `${name}: ${JSON.stringify(taken.body)}`)
  }
  for (const name of WORKERS) assert.equal((await report(name, 'idle')).status, 200)
  // Chat 1's condition: main's pause-state while pausing answers from the kept state (it reads no lane then), yet its very next one after
  // Pause all says pausing: the pause is read from pause.json at the call, never from a kept answer.
  await pageRead()
  const before = await work('Lead', { action: 'pause-state' })
  assert.equal(before.body.state, 'running', JSON.stringify(before.body))
  await writeFile(join(workDir, 'pause.json'), JSON.stringify({ state: 'pausing', since: Date.now(), by: 'person' }))
  assert.equal((await note('a write after Pause all')).status, 200)
  const pausingRequest = `${NAMES.Lead}-${Date.now()}-5`
  const pausing = await timed(() => work('Lead', { action: 'pause-state' }, pausingRequest))
  assert.equal(pausing.answered.body.state, 'pausing', JSON.stringify(pausing.answered.body))
  assert.equal(pausing.answered.body.forChat.mustStop, true)
  assert.ok(pausing.ms < QUICK_MS, `main's pause-state while pausing waited ${pausing.ms} ms`)
  const pausingLine = await until(async () => (await trace()).find(one => one.request === pausingRequest), 'the pausing pause-state\'s trace line')
  assert.equal(pausingLine.stateWhy, 'kept', JSON.stringify(pausingLine))
  // The person's Resume all, as pause.json keeps it: every holder is to start.
  const since = Date.now()
  await writeFile(join(workDir, 'pause.json'), JSON.stringify({ state: 'resuming', since, by: 'person', pausedSince: since - 10 * MIN }))
  // A kept state read after every write so far, that knows every chat.
  await pageRead()

  // A write, then a build that begins and is held under way (the page's read); a second write makes it stale.
  assert.equal((await note('a write before the build')).status, 200)
  const readsBefore = (await reads()).length
  await writeFile(hold, 'held')
  const held = pageRead()
  await until(async () => (await reads()).length > readsBefore, 'the held build began')
  assert.equal((await note('a write during the held build')).status, 200)

  // Main and the six workers poll pause-state at once, while that stale build is held.
  const requestOf = name => `${NAMES[name]}-${Date.now()}-7`
  const mainRequest = requestOf('Lead')
  const mainCall = timed(() => work('Lead', { action: 'pause-state' }, mainRequest))
  const workerCalls = await Promise.all(WORKERS.map(name => timed(() => work(name, { action: 'pause-state' }, requestOf(name)))))
  for (const [index, call] of workerCalls.entries()) {
    assert.equal(call.answered.status, 200, JSON.stringify(call.answered.body))
    assert.ok(call.ms < QUICK_MS, `${WORKERS[index]}'s pause-state waited ${call.ms} ms behind a build`)
    assert.equal(call.answered.body.state, 'resuming')
    assert.deepEqual(call.answered.body.forChat.holds.map(one => one.id), [`B${11 + index}`])
    assert.deepEqual(call.answered.body.resumeList, [], 'a worker gets no resume list')
  }
  // Meanwhile one worker starts (its report says it runs a turn): the build main waits for must show it.
  assert.equal((await report(STARTER, 'busy')).status, 200)
  // The stale build ends; the build main waits for begins, and a write lands during it.
  const readsAtRelease = (await reads()).length
  await rm(hold, { force: true })
  await held
  await until(async () => (await reads()).length > readsAtRelease, 'the build after the stale one began')
  assert.equal((await note('a write during main\'s build')).status, 200)
  const main = await mainCall
  assert.equal(main.answered.status, 200, JSON.stringify(main.answered.body))
  assert.equal(main.answered.body.state, 'resuming')
  const hasStarted = Object.fromEntries(main.answered.body.resumeList.map(one => [one.chat, one.hasStarted]))
  assert.deepEqual(Object.keys(hasStarted).sort(), [...WORKERS].sort(), JSON.stringify(main.answered.body.resumeList))
  for (const name of WORKERS) assert.equal(hasStarted[name], name === STARTER, `${name} started: ${hasStarted[name]}`)

  // The traces: no worker's pause-state read the state fresh; main's did, and waited for one build begun after it arrived.
  const lines = await until(async () => {
    const all = await trace()
    return WORKERS.every(name => all.some(one => one.action === 'pause-state' && one.chat === name)) && all.some(one => one.request === mainRequest) ? all : null
  }, 'every pause-state\'s trace line')
  const ofChat = name => lines.findLast(one => one.action === 'pause-state' && one.chat === name)
  for (const name of WORKERS) assert.deepEqual([ofChat(name).stateWhy, ofChat(name).stateBuilds], ['kept', 0], `${name}: ${JSON.stringify(ofChat(name))}`)
  const mainLine = lines.find(one => one.request === mainRequest)
  assert.equal(mainLine.stateWhy, 'dirty', JSON.stringify(mainLine))
  const waited = (await reads()).filter(at => at >= mainLine.arrived && at <= mainLine.arrived + mainLine.marks.ctx)
  assert.equal(waited.length, 1, `builds begun while main waited for its state: ${waited.length} (${JSON.stringify(mainLine)})`)
  // The trace says the same (chat 1's condition: `stateBuilds` beside `rebuilds`, which B1631 counts to the handler's end).
  assert.equal(mainLine.stateBuilds, 1, JSON.stringify(mainLine))
})
