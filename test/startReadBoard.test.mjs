// B1721: the board's own server, started while another program holds its messages and the other files of its start (a real EBUSY on
// Windows, as the trials did: logs/start-read-trial). It starts and its page answers, says why it waits, and sends and writes nothing:
// a word of the page gets a 409 with the real reason, never "another board". Once the files are free it goes on by itself, without a
// restart: the gap line once with the right times, Main one line, the person's ideas and the rounds kept, nothing sent twice. A copy of
// the board on a made-up project in a temporary folder only.

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer, request } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { answer, typed } from '../fixtures/lines.mjs'
import { foldOutbox } from '../src/store.mjs'
import { emptyWakes, textOfWakes } from '../src/wake.mjs'
import { migrateBacklog } from '../src/work/migrate.mjs'
import { writeStore } from '../src/work/store.mjs'
import { markPass, waitForPass } from './waitFor.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const COPIED = ['server.mjs', 'run-game.mjs', 'start-board.mjs', 'package.json', 'src', 'public', 'roles', 'examples', 'fixtures']
const NOW = Date.now()
const MIN = 60_000
const HOUR = 60 * MIN

const freePort = () => new Promise(done => {
  const server = createServer().listen(0, '127.0.0.1', () => {
    const { port } = server.address()
    server.close(() => done(port))
  })
})

async function hold(files, share = 'None') {
  const opens = files.map((file, n) => `$f${n}=[IO.File]::Open('${file}','Open','ReadWrite','${share}')`).join('; ')
  const child = spawn('powershell.exe', ['-NoProfile', '-Command', `${opens}; [Console]::Out.WriteLine('held'); [Console]::In.ReadLine() | Out-Null`], { windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] })
  await new Promise((done, fail) => {
    child.stdout.once('data', done)
    child.once('exit', code => fail(new Error(`the holder ended (${code})`)))
  })
  const over = new Promise(done => child.once('exit', done))
  return { free: async () => { if (child.exitCode === null) { child.stdin.end('\n'); await over } } }
}

function run(started, board, env, port, { isKept = false } = {}) {
  // undefined: spawn leaves such a name out.
  const child = spawn(process.execPath, [join(board, 'server.mjs'), '--port', String(port)], { cwd: board, env: { ...process.env, ...env, WORKER_BOARD_CHILD: isKept ? undefined : '1' }, windowsHide: true })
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

const wait = ms => new Promise(done => setTimeout(done, ms))
async function until(check, what, within = 40_000) {
  for (const end = Date.now() + within; Date.now() < end;) {
    if (await check()) return
    await wait(200)
  }
  assert.fail(`Not within ${within / 1000} s: ${what}`)
}

function post(port, path, body, headers = {}) {
  return new Promise((done, fail) => {
    const req = request({ host: '127.0.0.1', port, method: 'POST', path, headers: { Origin: `http://127.0.0.1:${port}`, 'Content-Type': 'application/json', ...headers } }, res => {
      let text = ''
      res.on('data', chunk => { text += chunk })
      res.on('end', () => done({ status: res.statusCode, text }))
    })
    req.on('error', fail)
    req.end(JSON.stringify(body))
  })
}

const linesOf = async file => (await readFile(file, 'utf8').catch(() => '')).split('\n').filter(line => line.trim() !== '').map(line => { try { return JSON.parse(line) } catch { return null } }).filter(Boolean)

/** A board copy on a made-up project whose data files are those of a board that ran until an hour ago; `t` ends what it starts. */
async function makeBoard(t, more = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'board-start-read-'))
  const started = []
  let held = null
  t.after(async () => {
    await held?.free()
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
  await put(join(chats, 'list.json'), '{"prefix":"Game - ","main":"Main"}')
  for (const name of ['Main', 'Units']) {
    await put(join(chats, `${name.toLowerCase()}-id.json`), JSON.stringify({ name, role: name === 'Main' ? 'main' : 'worker', state: 'waiting', task: null, at: NOW }))
    await put(join(app, 'a', 'b', `local_${name.toLowerCase()}.json`), JSON.stringify({ title: `Game - ${name}`, sessionId: `local_${name}`, cliSessionId: `${name.toLowerCase()}-id`, cwd: project, isArchived: false, createdAt: name.length, lastActivityAt: NOW }))
    await put(join(transcripts, `${name.toLowerCase()}-id.jsonl`), `${[typed(NOW - 9 * MIN, 'Status?'), answer(NOW - 8 * MIN, 'All fine.')].join('\n')}\n`)
  }
  const data = join(board, 'data')
  // The board ran until an hour ago: two words wait for Units, one went before under a key; its history; the person's idea; a round
  // that is not due; the answer of a work call.
  const outbox = join(data, 'outbox.jsonl')
  const history = join(data, 'history.jsonl')
  const ideasFile = join(data, 'ideas.json')
  const roundsFile = join(data, 'rounds.json')
  await put(outbox, `${[
    { id: 'w1', at: NOW - 2 * HOUR, to: 'Units', text: 'word one', state: 'waiting' },
    { id: 'w2', at: NOW - 2 * HOUR, to: 'Units', text: 'word two', state: 'waiting' },
    { id: 'told', at: NOW - 3 * HOUR, to: 'Units', text: 'told once', key: 'landed B7', state: 'waiting' },
    { id: 'told', state: 'delivered', deliveredAt: NOW - 3 * HOUR },
  ].map(line => JSON.stringify(line)).join('\n')}\n`)
  await put(history, `${JSON.stringify({ at: NOW - 3 * HOUR, chat: 'Units', state: 'free' })}\n`)
  await put(join(data, 'alive.json'), JSON.stringify({ at: NOW - HOUR }))
  const ideas = JSON.stringify({ ideas: [{ id: 'i1', name: 'Shield', kind: 'unit', text: 'A shield', createdAt: NOW - HOUR, folder: 'art/ideas/shield', references: [], versions: [] }] })
  await put(ideasFile, ideas)
  const rounds = JSON.stringify({ morning: NOW, weekly: NOW, nextWeekly: null, skipped: null })
  await put(roundsFile, rounds)
  await put(join(data, 'work-requests.json'), JSON.stringify({ answers: [] }))
  const refineFile = join(data, 'refine-gate.json')
  await put(refineFile, JSON.stringify({ since: 13, queuedBefore: [], waiting: [] }))
  const wakesFile = join(data, 'wakes.json')
  await put(wakesFile, textOfWakes(emptyWakes()))
  const journal = join(data, 'chat-logs.json')
  await put(journal, JSON.stringify({ jobs: [], left: [], done: [] }))
  const clicksFile = join(data, 'clicks.jsonl')
  await put(clicksFile, `${JSON.stringify({ click: 'click-00000001', via: 'talk', word: 'told', at: NOW - 3 * HOUR })}
`)
  const port = await freePort()
  await writeFile(join(board, 'config.json'), JSON.stringify({ name: 'start-read', project, port, refreshSeconds: 5, morningRound: '00:00', weeklyRound: false, gamePort: 7400, gameRepo: '', appSessions: app, transcripts, usageHistory: join(app, 'none.json') }))
  const env = { WORKER_BOARD_HOME: join(dir, 'pc'), WORKER_BOARD_TICK_MS: '1000', ...more }
  return {
    port, project, data, outbox, history, ideasFile, roundsFile, refineFile, wakesFile, journal, clicksFile,
    hold: async files => { held = await hold(files) },
    holdFor: hold,
    free: async () => { await held?.free(); held = null },
    start: () => run(started, board, env, port),
    // B1862: `node server.mjs` as a command runs it: a keeper with the board as its child, which it starts again. A cold env (no
    // child mark, key or token kept from a board this test may run under); the keeper's end ends its board (the channel closes).
    startKept: () => run(started, board, { ...env, WORKER_BOARD_CHILD: undefined, WORKER_BOARD_KEY: undefined, WORKER_BOARD_TOKEN: undefined }, port, { isKept: true }),
  }
}

/** The page's token and a reader of its state. */
async function pageOf(port) {
  const page = await fetch(`http://127.0.0.1:${port}/`).then(res => res.text())
  const token = page.match(/name="board-token" content="([0-9a-f]{64})"/)?.[1]
  assert.ok(token, 'the page answers with its token')
  const headers = { 'X-Board-Token': token }
  const state = async () => {
    const res = await fetch(`http://127.0.0.1:${port}/api/state`, { headers })
    // Round 2 (chat 1's review, 2): the state answers while a file is not read, so the page can say why.
    assert.equal(res.status, 200, `the state answers: ${res.status}`)
    return res.json()
  }
  // B1771: the light version read says the same unread files as the state, with no state build.
  const version = async () => (await fetch(`http://127.0.0.1:${port}/api/version`, { headers })).json()
  return { headers, state, version }
}

const WINDOWS_ONLY = { timeout: 300_000, skip: process.platform !== 'win32' && 'holds files the Windows way' }

test('B1721: a board whose outbox is free but whose other start files are held owes them too: its loops wait, its writes get the reason', WINDOWS_ONLY, async t => {
  const one = await makeBoard(t)
  await one.hold([one.ideasFile, one.roundsFile, one.refineFile, one.wakesFile, one.clicksFile])
  await one.start()
  const { headers, state, version } = await pageOf(one.port)
  // At once, before any gain: each file is owed from the start (a start that read it as none would run its loops on that).
  assert.deepEqual((await state()).board.unread.map(row => `${row.file}, ${row.code}`).sort(), ['clicks.jsonl, EBUSY', 'ideas.json, EBUSY', 'refine-gate.json, EBUSY', 'rounds.json, EBUSY', 'wakes.json, EBUSY'])
  const light = await version()
  assert.deepEqual(light.unread.map(row => `${row.file}, ${row.code}`).sort(), ['clicks.jsonl, EBUSY', 'ideas.json, EBUSY', 'refine-gate.json, EBUSY', 'rounds.json, EBUSY', 'wakes.json, EBUSY'], 'B1771: /api/version names the same unread files')
  assert.deepEqual(Object.keys(light.version).sort(), ['canRestart', 'commit', 'since'])
  const said = await post(one.port, '/api/say', { to: 'Main', text: 'Hello' }, headers)
  assert.equal(said.status, 409)
  assert.match(said.text, /can't read its messages: .*rounds\.json, EBUSY/)
  await one.free()
  await until(async () => (await version()).unread.length === 0, 'B1771: /api/version says nothing unread once read', 30_000)
  await until(async () => (await state()).board.unread.length === 0, 'every file read', 30_000)
  assert.equal(JSON.parse(await readFile(one.refineFile, 'utf8')).since, 13, 'the refine gate keeps its first step')
  assert.deepEqual(JSON.parse(await readFile(one.ideasFile, 'utf8')).ideas.map(idea => idea.id), ['i1'])
})

test('B1721: a board that starts while its messages and start files are held waits, says why, and goes on by itself once they are free', WINDOWS_ONLY, async t => {
  const { port, project, data, outbox, history, ideasFile, roundsFile, refineFile, wakesFile, journal, hold: holdFiles, free, start } = await makeBoard(t)
  await holdFiles([outbox, history, ideasFile, roundsFile, join(data, 'work-requests.json'), refineFile, wakesFile, journal])
  const startedAt = Date.now()
  const { out } = await start()
  // It starts: its page answers, and it says why it waits, never that another board runs the loops.
  assert.match(out(), /can't read its messages: .*outbox\.jsonl, EBUSY/)
  assert.doesNotMatch(out(), /Another board process of this project runs the loops/)
  const { headers, state } = await pageOf(port)
  const named = (await state()).board.unread.map(one => `${one.file}, ${one.code}`).sort()
  assert.deepEqual(named, ['chat-logs.json, EBUSY', 'history.jsonl, EBUSY', 'ideas.json, EBUSY', 'outbox.jsonl, EBUSY', 'refine-gate.json, EBUSY', 'rounds.json, EBUSY', 'wakes.json, EBUSY', 'work-requests.json, EBUSY'])
  // The page shows the failing loop with its own words.
  await until(async () => (await state()).loops.failing.some(one => one.name === 'start-read' && /can't read its messages: .*outbox.jsonl, EBUSY.*since/.test(one.error ?? '')), 'the failing loop start-read on the page', 15_000)
  // A word of the page gets the real reason.
  const said = await post(port, '/api/say', { to: 'Main', text: 'Hello' }, headers)
  assert.equal(said.status, 409)
  assert.match(said.text, /can't read its messages: .*outbox\.jsonl, EBUSY.*try again in a moment/)
  assert.doesNotMatch(said.text, /Another board process/)
  // The board holds the loop lock meanwhile (it is the one that will run the loops), with its heartbeat.
  const lock = JSON.parse(await readFile(join(project, '.claude', 'sync-loop.json'), 'utf8'))
  assert.equal(lock.port, port)
  await wait(3000) // real time on purpose: time with the files held, so what ran from the start is told apart from what ran once free

  // Free: it goes on by itself.
  const freedAt = Date.now()
  await free()
  await until(async () => (await state()).board.unread.length === 0, 'every file read', 30_000)
  await until(async () => (await state()).loops.failing.every(one => one.name !== 'start-read'), 'the loop start-read healthy again', 15_000)
  const toMain = async () => foldOutbox(await readFile(outbox, 'utf8')).filter(one => one.to === 'Main' && /could not read its messages/.test(one.text ?? ''))
  await until(async () => (await toMain()).length > 0, 'Main\'s one line', 30_000)
  // A few looks later: still one line, and it says how long it took and to tell chat 1.
  await waitForPass(state, await markPass(state, 'look'), 30_000) // B1907: one whole look (every second here) that began after Main's line: Main may get no second line
  const lines = await toMain()
  assert.equal(lines.length, 1, 'Main got exactly one line')
  assert.match(lines[0].text, /outbox\.jsonl, EBUSY/)
  assert.match(lines[0].text, /\(\d+ min\)/)
  assert.match(lines[0].text, /tell chat 1/)
  // The gap line once, from when the board last ran, then a line that it ran from its start: not from when the files came free.
  const historyNow = await linesOf(history)
  const gaps = historyNow.filter(line => line.gap === true)
  assert.equal(gaps.length, 1, 'one gap line')
  assert.equal(gaps[0].at, NOW - HOUR)
  const ran = historyNow.filter(line => line.ran === true && line.at < freedAt)
  assert.ok(ran.length >= 1 && ran[0].at >= startedAt - 1000, 'the board ran from its start')
  // Nothing of the files was replaced: the person's idea and the round stand; nothing went twice; the told key is known.
  assert.deepEqual(JSON.parse(await readFile(ideasFile, 'utf8')).ideas.map(idea => idea.id), ['i1'])
  assert.equal(JSON.parse(await readFile(roundsFile, 'utf8')).morning >= NOW, true)
  assert.equal(JSON.parse(await readFile(refineFile, 'utf8')).since, 13, 'the refine gate keeps its first step')
  const words = foldOutbox(await readFile(outbox, 'utf8'))
  assert.equal(words.filter(one => one.key === 'landed B7').length, 1, 'one word under the told key')
  assert.equal(words.find(one => one.id === 'told')?.state, 'delivered')
  assert.deepEqual(words.filter(one => /^w\d$/.test(one.id)).map(one => one.state), ['waiting', 'waiting'], 'the waiting words wait, once each')
  // A word of the page goes now.
  assert.equal((await post(port, '/api/say', { to: 'Main', text: 'Hello' }, headers)).status, 200)
})

test('B1721 round 2: a board without the loops pays the owed read by its look, and once it gains them Main still gets the one line', WINDOWS_ONLY, async t => {
  const one = await makeBoard(t)
  // Another board process holds the loops: a live process named in a fresh lock (made up: a sleeper this test ends).
  const other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { windowsHide: true })
  const lockFile = join(one.project, '.claude', 'sync-loop.json')
  const beat = async () => writeFile(lockFile, JSON.stringify({ pid: other.pid, port: 1, at: Date.now() }))
  await mkdir(dirname(lockFile), { recursive: true })
  await beat()
  const beating = setInterval(() => void beat().catch(() => {}), 1000)
  t.after(() => {
    clearInterval(beating)
    other.kill()
  })
  await one.hold([one.outbox, one.history])
  await one.start()
  const { state } = await pageOf(one.port)
  assert.deepEqual((await state()).board.unread.map(row => row.file).sort(), ['history.jsonl', 'outbox.jsonl'])
  await one.free()
  // Its look (a process without the loops reads what the other wrote) pays the owed read.
  await until(async () => (await state()).board.unread.length === 0, 'the owed read, paid by the look', 30_000)
  const toMain = async () => foldOutbox(await readFile(one.outbox, 'utf8')).filter(word => word.to === 'Main' && /could not read its messages/.test(word.text ?? ''))
  assert.equal((await toMain()).length, 0, 'no line while it does not run the loops')
  // The other ends: this one gains the loops, and Main gets its one line.
  clearInterval(beating)
  other.kill()
  await until(async () => (await toMain()).length > 0, "Main's line once it runs the loops", 40_000)
  await waitForPass(state, await markPass(state, 'look'), 30_000) // B1907: one whole look (every second here) that began after Main's line: Main may get no second line
  assert.equal((await toMain()).length, 1)
  assert.match((await toMain())[0].text, /outbox\.jsonl, EBUSY/)
})

test('B1721 round 2: a gain of its own (after a failed lock check) keeps a wake change not saved yet: the older file never replaces it', WINDOWS_ONLY, async t => {
  const KEY = 'ab'.repeat(32)
  const one = await makeBoard(t, { WORKER_BOARD_KEY: KEY })
  await one.start()
  await until(async () => readFile(join(one.project, '.claude', 'board.json'), 'utf8').then(() => true, () => false), 'the board runs the loops')
  const report = run => fetch(`http://127.0.0.1:${one.port}/api/bridge/report`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Board-Key': KEY }, body: JSON.stringify({ chat: 'Units', session: 'units-id', report: { state: 'idle', since: NOW - MIN, seq: run, run } }) })
  const heardOnFile = async () => JSON.parse(await readFile(one.wakesFile, 'utf8').catch(() => '{}')).heardRunAt ?? null
  // A report with a new run: the wake record notes when (heardRunAt), saved a moment later.
  assert.equal((await report(1)).status, 200)
  await until(async () => Number.isFinite(await heardOnFile()), 'the first heard run on file')
  const first = await heardOnFile()
  // Its saves fail from now (another program may read the file, not replace it), and a new run is heard: in memory only.
  const wakesHeld = await one.holdFor([one.wakesFile], 'Read')
  t.after(() => wakesHeld.free())
  await wait(1100) // real time on purpose: the board's own loop gate holds its answer for 1 s
  const secondAt = Date.now()
  assert.equal((await report(2)).status, 200)
  await wait(2500) // real time on purpose: the save must be tried and fail, and the file must not change
  assert.equal(await heardOnFile(), first, 'the save failed: the file has the older record')
  // One failed lock check (its heartbeat can't replace the lock), then a gain of its own.
  const lockFile = join(one.project, '.claude', 'sync-loop.json')
  const blip = async () => {
    const lockHeld = await one.holdFor([lockFile], 'Read')
    await wait(6000) // real time on purpose: the board's own lock check must run while the lock file is held
    await lockHeld.free()
    await wait(3000) // real time on purpose: the board's own loop gate must gain the loops again
  }
  await blip()
  // The file comes free; the next gain saves what it holds first: the newer heard run, never the file's older one put back.
  await wakesHeld.free()
  await blip()
  await until(async () => (await heardOnFile()) !== first, 'the record saved again', 20_000)
  assert.ok((await heardOnFile()) >= secondAt, 'the change made while the save failed survived the gain')
})

test("B1721 round 3: a gain after another board process held the loops takes that one's wake record: its spell stays, and this one's next save keeps it", WINDOWS_ONLY, async t => {
  const KEY = 'cd'.repeat(32)
  const one = await makeBoard(t, { WORKER_BOARD_KEY: KEY })
  // Another board process holds the loops (made up: a live sleeper named in a fresh lock).
  const other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { windowsHide: true })
  const lockFile = join(one.project, '.claude', 'sync-loop.json')
  const beat = async () => writeFile(lockFile, JSON.stringify({ pid: other.pid, port: 1, at: Date.now() }))
  await mkdir(dirname(lockFile), { recursive: true })
  await beat()
  const beating = setInterval(() => void beat().catch(() => {}), 1000)
  t.after(() => {
    clearInterval(beating)
    other.kill()
  })
  const { out } = await one.start()
  assert.match(out(), /Another board process of this project runs the loops/)
  // Meanwhile the other one woke Units by a message and wrote its wake record.
  const at = Date.now() - MIN
  const spell = { spell: at, attempts: [{ path: 'message', at, by: 'Main', jobId: 'job-of-the-other', sentAt: at, runBefore: null, verdict: 'woke', verdictAt: at + 1000, why: null }], turnEndedAt: null, told: { failed: false, nobody: false } }
  await writeFile(one.wakesFile, `${JSON.stringify({ wakes: { Units: [spell] } })}\n`)
  // It ends: this one gains the loops.
  clearInterval(beating)
  other.kill()
  await until(async () => JSON.parse(await readFile(join(one.project, '.claude', 'board.json'), 'utf8').catch(() => '{}')).url === `http://127.0.0.1:${one.port}`, 'this board runs the loops')
  // A change of this one's own (a report with a new run) makes it save its record: the other's spell is in it.
  const report = run => fetch(`http://127.0.0.1:${one.port}/api/bridge/report`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Board-Key': KEY }, body: JSON.stringify({ chat: 'Main', session: 'main-id', report: { state: 'idle', since: NOW - MIN, seq: run, run } }) })
  assert.equal((await report(1)).status, 200)
  const onFile = async () => JSON.parse(await readFile(one.wakesFile, 'utf8').catch(() => '{}'))
  await until(async () => Number.isFinite((await onFile()).heardRunAt), 'its own change saved')
  const units = (await onFile()).wakes?.Units ?? []
  assert.deepEqual(units.flatMap(entry => entry.attempts.map(attempt => attempt.jobId)), ['job-of-the-other'], "the other's wake stays, once: no second attempt")
  // No second message to Units for that wake.
  assert.equal(foldOutbox(await readFile(one.outbox, 'utf8')).filter(word => word.to === 'Units' && word.at > at).length, 0, 'no word to Units since')
})

/** The pid of the board process that runs now (data/started.json, written by each board at its start), or null. */
const boardPid = async data => JSON.parse(await readFile(join(data, 'started.json'), 'utf8').catch(() => '{}')).pid ?? null

test('B1862: the keeper starts the board anew while its messages are held: the new board owes the read too, and once free it goes on as one start did', WINDOWS_ONLY, async t => {
  const one = await makeBoard(t)
  const historyBefore = await readFile(one.history, 'utf8')
  const outboxBefore = await readFile(one.outbox, 'utf8')
  await one.hold([one.outbox, one.history])
  // Its keeper's end (makeBoard's cleanup) ends the board it runs: its channel closes.
  await one.startKept()
  const { headers, state } = await pageOf(one.port)
  assert.deepEqual((await state()).board.unread.map(row => `${row.file}, ${row.code}`).sort(), ['history.jsonl, EBUSY', 'outbox.jsonl, EBUSY'])
  await until(async () => (await boardPid(one.data)) !== null, 'the first board wrote its start')
  const firstPid = await boardPid(one.data)
  // The page's click on Restart: the board ends with the restart code and its keeper starts the next one, files still held.
  const origin = `http://127.0.0.1:${one.port}`
  const restarted = await fetch(`${origin}/api/restart`, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json', Origin: origin }, body: '{}' })
  assert.equal(restarted.status, 200, await restarted.text())
  await until(async () => {
    const pid = await boardPid(one.data)
    if (pid === null || pid === firstPid) return false
    return fetch(`${origin}/api/state`, { headers, signal: AbortSignal.timeout(5000) }).then(res => res.status === 200, () => false)
  }, 'the keeper started the next board, and it answers', 90_000)
  // The next board owes the read as the first did: the same files, the reason on the page, a word of the page refused with it.
  assert.deepEqual((await state()).board.unread.map(row => `${row.file}, ${row.code}`).sort(), ['history.jsonl, EBUSY', 'outbox.jsonl, EBUSY'])
  const said = await post(one.port, '/api/say', { to: 'Main', text: 'Hello' }, headers)
  assert.equal(said.status, 409)
  assert.match(said.text, /can't read its messages: .*outbox\.jsonl, EBUSY/)
  await wait(2000) // real time on purpose: nothing may be written while the files are held
  await one.free()
  // Nothing of either board went into the files while they were held (a start that took them as empty would write a new history).
  assert.equal(await readFile(one.history, 'utf8').then(text => text.startsWith(historyBefore)), true, 'the history as it was, at its head')
  assert.equal(await readFile(one.outbox, 'utf8').then(text => text.startsWith(outboxBefore)), true, 'the outbox as it was, at its head')
  await until(async () => (await state()).board.unread.length === 0, 'every file read by the next board', 30_000)
  const toMain = async () => foldOutbox(await readFile(one.outbox, 'utf8')).filter(word => word.to === 'Main' && /could not read its messages/.test(word.text ?? ''))
  await until(async () => (await toMain()).length > 0, "Main's line", 30_000)
  await waitForPass(state, await markPass(state, 'look'), 30_000) // B1907: one whole look (every second here) that began after Main's line: Main may get no second line
  assert.equal((await toMain()).length, 1, 'Main got exactly one line for both boards')
  // The gap line once, from when the board last ran (an hour ago): neither board wrote one before it could read.
  const gaps = (await linesOf(one.history)).filter(line => line.gap === true)
  assert.equal(gaps.length, 1, 'one gap line')
  assert.equal(gaps[0].at, NOW - HOUR)
  // The waiting words wait, once each; the told key's word is not there twice.
  const words = foldOutbox(await readFile(one.outbox, 'utf8'))
  assert.deepEqual(words.filter(word => /^w\d$/.test(word.id)).map(word => word.state), ['waiting', 'waiting'])
  assert.equal(words.filter(word => word.key === 'landed B7').length, 1)
  assert.equal(words.find(word => word.id === 'told')?.state, 'delivered')
})

test('B1862: while the read is owed a take, a work call and a click get the reason and change nothing; once free each goes exactly once', WINDOWS_ONLY, async t => {
  const KEY = 'ef'.repeat(32)
  const one = await makeBoard(t, { WORKER_BOARD_KEY: KEY })
  await writeStore(join(one.project, '.claude', 'work'), migrateBacklog(['# Backlog', '', '## Units', '- [ ] B1 Train the archers (about 1 h)', ''].join('\n'), { now: NOW }), undefined, { now: NOW })
  const requestsFile = join(one.data, 'work-requests.json')
  const before = { requests: await readFile(requestsFile, 'utf8'), clicks: await readFile(one.clicksFile, 'utf8') }
  await one.hold([one.outbox, one.history, requestsFile, one.clicksFile])
  await one.start()
  const { headers, state } = await pageOf(one.port)
  const base = `http://127.0.0.1:${one.port}`
  const bridge = (path, body, more = {}) => fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Board-Key': KEY, 'X-Workers-Mod': '0.43.0', ...more }, body: JSON.stringify(body) })
    .then(async res => ({ status: res.status, text: (await res.text()).trim() }))
  const take = () => bridge('/api/bridge/take', { chat: 'Units', session: 'units-id' })
  const REQUEST = 'units-req-00000001'
  const note = () => bridge('/api/bridge/work', { chat: 'Units', session: 'units-id', action: 'note', to: 'main', text: 'A note sent once.' }, { 'X-Work-Request': REQUEST })
  const CLICK = 'click-b1862-0001'
  const click = () => post(one.port, '/api/say', { to: 'Main', text: 'Hello by a click', click: CLICK, via: 'talk-send' }, headers)
  const reason = /can't read its messages: .*outbox\.jsonl, EBUSY.*try again in a moment/
  // Owed: each gets a 409 with the real reason, never another board's, and runs nothing.
  for (const [what, ask] of [['take', take], ['work call', note], ['click', click]]) {
    const got = await ask()
    assert.equal(got.status, 409, `${what}: ${got.text}`)
    assert.match(got.text, reason, what)
    assert.doesNotMatch(got.text, /Another board process/, what)
  }
  // Asked again a while later (the mod repeats its call, the page its click): the same, with the same words.
  await wait(2000) // real time on purpose: asked again a while later, nothing may have changed
  for (const [what, ask] of [['take', take], ['work call', note], ['click', click]]) {
    const got = await ask()
    assert.equal(got.status, 409, `${what} again: ${got.text}`)
    assert.match(got.text, reason, `${what} again`)
    assert.doesNotMatch(got.text, /Another board process/, `${what} again`)
  }
  await one.free()
  await until(async () => (await state()).board.unread.length === 0, 'every file read', 30_000)
  // Read: the gate's next check gains the loops. Until then a call gets this board's own words (the mod asks again), never another
  // board's with its own page's address (it did for about a second, B1862).
  const seen = []
  await until(async () => {
    const got = await take()
    seen.push(got.text)
    if (got.status === 200) return true
    assert.equal(got.status, 409, got.text)
    assert.match(got.text, /^This board does not run its loops yet: try again in a moment\.$|can't read its messages/, 'its own reason')
    return false
  }, 'the take answered once the loops are gained', 30_000)
  const firstTake = JSON.parse(seen.at(-1))
  // The take hands out the two waiting words once; the told one never again.
  const handed = [...(firstTake.messages ?? []).map(word => word.id)]
  for (let n = 0; n < 2; n += 1) {
    const got = await take()
    assert.equal(got.status, 200, got.text)
    handed.push(...(JSON.parse(got.text).messages ?? []).map(word => word.id))
  }
  assert.deepEqual(handed.filter(id => /^w\d$|^told$/.test(id)).sort(), ['w1', 'w2'], 'each waiting word once, the told one not again')
  // The loops run and every file is read: what was asked while owed changed nothing, on file or in memory (a call that ran then
  // would be in the store, its answer saved with the loops' gain; a click's word in the outbox, its record in clicks.jsonl).
  const work = join(one.project, '.claude', 'work')
  const notesNow = async () => {
    const found = []
    for (const name of await readdir(work, { recursive: true })) {
      if ((await readFile(join(work, name), 'utf8').catch(() => '')).includes('A note sent once.')) found.push(name)
    }
    return found
  }
  const clickLines = async () => (await readFile(one.clicksFile, 'utf8')).split('\n').filter(line => line.trim() !== '').map(line => JSON.parse(line))
  await wait(2000) // real time on purpose: a call that ran while owed would have written by now, and none may
  assert.deepEqual(await notesNow(), [], 'no note in the store: the work call did not run while owed')
  assert.deepEqual(JSON.parse(await readFile(requestsFile, 'utf8')), JSON.parse(before.requests), 'no answer of a work call saved')
  assert.deepEqual(await clickLines(), before.clicks.split('\n').filter(line => line.trim() !== '').map(line => JSON.parse(line)), 'no click recorded')
  assert.equal(foldOutbox(await readFile(one.outbox, 'utf8')).some(word => word.click === CLICK || /Hello by a click/.test(word.text ?? '')), false, 'no word of the click')
  // The work call runs once: its repeat gets the first answer, and the store holds one such note.
  const first = await note()
  assert.equal(first.status, 200, first.text)
  const again = await note()
  assert.equal(again.status, 200, again.text)
  assert.deepEqual(JSON.parse(again.text), JSON.parse(first.text), 'the repeat gets the first answer')
  const notes = await notesNow()
  assert.equal(notes.length, 1, `one note in the store: ${notes.join(', ')}`)
  // The click goes once: its repeat answers the first word, and the outbox holds one word of it.
  const clicked = await click()
  assert.equal(clicked.status, 200, clicked.text)
  const clickedAgain = await click()
  assert.equal(clickedAgain.status, 200, clickedAgain.text)
  assert.equal(JSON.parse(clickedAgain.text).again, true, `the repeat answers the first word: ${clickedAgain.text}`)
  assert.equal(JSON.parse(clickedAgain.text).id, JSON.parse(clicked.text).id)
  assert.equal(foldOutbox(await readFile(one.outbox, 'utf8')).filter(word => word.click === CLICK || /Hello by a click/.test(word.text ?? '')).length, 1, 'one word of the click')
  // A lock check of its own that fails (another program holds the lock file a moment, so its heartbeat can't replace it): the same
  // words of its own, never another board's with its own address.
  const lockHeld = await one.holdFor([join(one.project, '.claude', 'sync-loop.json')], 'Read')
  try {
    await until(async () => {
      const got = await take()
      if (got.status === 200) return false
      assert.equal(got.status, 409, got.text)
      assert.equal(got.text, 'This board does not run its loops yet: try again in a moment.')
      return true
    }, 'a take refused while its lock check fails', 20_000)
  } finally {
    await lockHeld.free()
  }
  await until(async () => (await take()).status === 200, 'the take answers again once the lock is free', 30_000)
})
