// B1864: a second board process on the project whose start could not read its files. A board without the loops never gains them, so
// its owed read was never paid, and its writes said "not read yet" for ever instead of naming the board that runs the loops. Now the
// holder's words come first at every place (src/supervisor/loop.mjs `loopNoWhy`), and the look of the process without the loops reads
// the start files it still owes, writing nothing. Copies of the board on a made-up project in a temporary folder, on free ports only;
// each test ends the boards it started (their pids) and nothing else.

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { answer, typed } from '../fixtures/lines.mjs'
import { foldOutbox } from '../src/store.mjs'
import { emptyWakes, textOfWakes } from '../src/wake.mjs'
import { markPass, waitForPass } from './waitFor.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const COPIED = ['server.mjs', 'run-game.mjs', 'start-board.mjs', 'package.json', 'src', 'public', 'roles', 'examples', 'fixtures']
const NOW = Date.now()
const MIN = 60_000
const HOUR = 60 * MIN
const KEY = '64'.repeat(32)
const WINDOWS_ONLY = { timeout: 300_000, skip: process.platform !== 'win32' && 'holds files the Windows way' }
const RESERVED = new Set([4310, 4314])

const freePort = () => new Promise(done => {
  const server = createServer().listen(0, '127.0.0.1', () => {
    const { port } = server.address()
    server.close(() => done(port))
  })
}).then(port => (RESERVED.has(port) ? freePort() : port))

/** Another program holds `files` (a real EBUSY on Windows) until `free()`. */
async function hold(files) {
  const opens = files.map((file, n) => `$f${n}=[IO.File]::Open('${file}','Open','ReadWrite','None')`).join('; ')
  const child = spawn('powershell.exe', ['-NoProfile', '-Command', `${opens}; [Console]::Out.WriteLine('held'); [Console]::In.ReadLine() | Out-Null`], { windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] })
  await new Promise((done, fail) => {
    child.stdout.once('data', done)
    child.once('exit', code => fail(new Error(`the holder ended (${code})`)))
  })
  const over = new Promise(done => child.once('exit', done))
  return { free: async () => { if (child.exitCode === null) { child.stdin.end('\n'); await over } } }
}

function run(started, board, env, port) {
  const child = spawn(process.execPath, [join(board, 'server.mjs'), '--port', String(port)], { cwd: board, env: { ...process.env, ...env, WORKER_BOARD_CHILD: '1' }, windowsHide: true })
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

/** Ends one board this test started, by its own pid (a board run as a child starts no keeper). */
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

/** One board folder on a made-up project, its data that of a board that ran until an hour ago; two processes may run it. */
async function makeBoard(t) {
  const dir = await mkdtemp(join(tmpdir(), 'board-start-read-other-'))
  const started = []
  const holds = []
  t.after(async () => {
    for (const one of holds) await one.free()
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
  const file = name => join(data, name)
  await put(file('outbox.jsonl'), `${JSON.stringify({ id: 'w1', at: NOW - 2 * HOUR, to: 'Units', text: 'word one', state: 'waiting' })}\n`)
  await put(file('history.jsonl'), `${JSON.stringify({ at: NOW - 3 * HOUR, chat: 'Units', state: 'free' })}\n`)
  await put(file('alive.json'), JSON.stringify({ at: NOW - HOUR }))
  await put(file('ideas.json'), JSON.stringify({ ideas: [{ id: 'i1', name: 'Shield', kind: 'unit', text: 'A shield', createdAt: NOW - HOUR, folder: 'art/ideas/shield', references: [], versions: [] }] }))
  await put(file('rounds.json'), JSON.stringify({ morning: NOW, weekly: NOW, nextWeekly: null, skipped: null }))
  await put(file('work-requests.json'), JSON.stringify({ answers: [] }))
  await put(file('refine-gate.json'), JSON.stringify({ since: 13, queuedBefore: [], waiting: [] }))
  await put(file('wakes.json'), textOfWakes(emptyWakes()))
  await put(file('chat-logs.json'), JSON.stringify({ jobs: [], left: [], done: [] }))
  await put(file('clicks.jsonl'), `${JSON.stringify({ click: 'click-00000001', via: 'talk', word: 'told', at: NOW - 3 * HOUR })}\n`)
  const [port, second] = [await freePort(), await freePort()]
  await writeFile(join(board, 'config.json'), JSON.stringify({ name: 'start-read-other', project, port, refreshSeconds: 5, morningRound: '00:00', weeklyRound: false, gamePort: 7500, gameRepo: '', appSessions: app, transcripts, usageHistory: join(app, 'none.json') }))
  const env = { WORKER_BOARD_HOME: join(dir, 'pc'), WORKER_BOARD_TICK_MS: '1000', WORKER_BOARD_KEY: KEY }
  return {
    port, second, project, data, file,
    // The start files other than the store's (server.mjs `roundReads`, `lazyReads`, the ideas and the wake record, walked by the gain's
    // read and the owed read alike): those this fix reads on a process without the loops.
    startFiles: ['ideas.json', 'rounds.json', 'refine-gate.json', 'wakes.json', 'work-requests.json', 'clicks.jsonl', 'chat-logs.json'].map(file),
    lock: join(project, '.claude', 'sync-loop.json'),
    hold: async files => {
      const one = await hold(files)
      holds.push(one)
      return one
    },
    start: (at = port) => run(started, board, env, at),
  }
}

async function pageOf(port) {
  const page = await fetch(`http://127.0.0.1:${port}/`).then(res => res.text())
  const token = page.match(/name="board-token" content="([0-9a-f]{64})"/)?.[1]
  assert.ok(token, 'the page answers with its token')
  const headers = { 'X-Board-Token': token, Origin: `http://127.0.0.1:${port}`, 'Content-Type': 'application/json' }
  const version = async () => (await fetch(`http://127.0.0.1:${port}/api/version`, { headers })).json()
  const unread = async () => (await version()).unread.map(row => row.file).sort()
  const send = async (path, body, more = {}) => {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, { method: 'POST', headers: { ...headers, ...more }, body: JSON.stringify(body) })
    return { status: res.status, text: (await res.text()).trim() }
  }
  const bridge = (path, body, more = {}) => send(path, body, { 'X-Board-Key': KEY, 'X-Workers-Mod': '0.43.0', ...more })
  const state = async () => (await fetch(`http://127.0.0.1:${port}/api/state`, { headers })).json()
  return {
    unread,
    state,
    say: () => send('/api/say', { to: 'Main', text: 'Hello' }),
    wake: () => send('/api/say', { command: 'wake-again', chat: 'Units' }),
    saveLog: () => bridge('/api/bridge/work', { chat: 'Units', session: 'units-id', action: 'save-log', stepId: 'B1' }, { 'X-Work-Request': `units-req-${Date.now()}` }),
  }
}

/** Every file of the data folder (names and bytes), with what a board process writes as it runs left out (its start, its alive beat). */
async function folderOf(data) {
  const out = {}
  for (const name of (await readdir(data, { recursive: true })).sort()) {
    if (/^(started|alive)\.json$/.test(name)) continue
    out[name] = await readFile(join(data, name)).then(bytes => bytes.toString('base64'), error => `(not read: ${error.code})`)
  }
  return out
}

const START_FILES = ['chat-logs.json', 'clicks.jsonl', 'ideas.json', 'refine-gate.json', 'rounds.json', 'wakes.json', 'work-requests.json']

test('B1864: a second board process whose start files are held names the holder\'s page at every place, reads them once free while the other holds, and takes over with Main\'s one line', WINDOWS_ONLY, async t => {
  const one = await makeBoard(t)
  const holder = await one.start(one.port)
  await until(async () => JSON.parse(await readFile(one.lock, 'utf8').catch(() => '{}')).pid === holder.child.pid, 'the first board holds the loops')
  const held = await one.hold(one.startFiles)
  const { out } = await one.start(one.second)
  const b = await pageOf(one.second)
  assert.deepEqual(await b.unread(), START_FILES, 'the second owes every start file')
  // Its start line names the holder, not its own unread files.
  assert.match(out(), /Another board process of this project runs the loops/)
  // Each place names the holder's page (its port), never only "not read yet" (the order of src/supervisor/loop.mjs loopNoWhy).
  for (const [what, ask] of [['a write', b.say], ['a wake again', b.wake], ['a save-log', b.saveLog]]) {
    const got = await ask()
    assert.ok(got.status === 409 || got.status === 503 || (got.status === 200 && /"ok":false/.test(got.text)), `${what}: ${got.status} ${got.text}`)
    assert.match(got.text, /Another board process of this project/, what)
    assert.doesNotMatch(got.text, /can't read its messages/, what)
  }
  const said = await b.say()
  assert.match(said.text, new RegExp(`http://127\\.0\\.0\\.1:${one.port}/`), "the write names the holder's page")
  // Free: its look reads them while the first still holds the loops.
  await held.free()
  await until(async () => (await b.unread()).length === 0, 'the second read its owed files while the other holds', 20_000)
  assert.equal(JSON.parse(await readFile(one.lock, 'utf8')).pid, holder.child.pid, 'the first still holds the loops')
  // What it read is applied, not only no longer owed: the person's idea shows on its page before any gain.
  assert.deepEqual((await b.state()).design.ideas.map(idea => idea.name), ['Shield'], 'the idea read by the owed read shows')
  // The holder ends: the second takes over, and Main gets the one line of its owed read.
  await stop(holder.child)
  await until(async () => JSON.parse(await readFile(join(one.project, '.claude', 'board.json'), 'utf8').catch(() => '{}')).url === `http://127.0.0.1:${one.second}`, 'the second runs the loops', 60_000)
  const toMain = async () => foldOutbox(await readFile(one.file('outbox.jsonl'), 'utf8')).filter(word => word.to === 'Main' && /could not read its messages/.test(word.text ?? ''))
  await until(async () => (await toMain()).length > 0, "Main's line once it runs the loops", 40_000)
  await waitForPass(b.state, await markPass(b.state, 'look'), 30_000) // B1907: one whole look (every second here) that began after Main's line: Main may get no second line
  assert.equal((await toMain()).length, 1)
  assert.match((await toMain())[0].text, /wakes\.json, EBUSY/)
  assert.equal((await b.say()).status, 200, 'a write goes now')
})

test('B1864: the owed read of a board process without the loops writes nothing: every file of the data folder stays as it was, byte for byte; a torn one stays owed where it is', WINDOWS_ONLY, async t => {
  const one = await makeBoard(t)
  // Four start files are torn (writes cut off by the other board's end), one for each read that keeps a file aside on a gain: a read
  // that writes nothing leaves each where it is, owed.
  const TORN_FILES = ['ideas.json', 'refine-gate.json', 'rounds.json', 'wakes.json']
  const whole = {}
  for (const name of TORN_FILES) {
    whole[name] = await readFile(one.file(name), 'utf8')
    await writeFile(one.file(name), whole[name].slice(0, 9))
  }
  // Another board process holds the loops (made up: a live sleeper named in a fresh lock), so nothing else writes the files.
  const other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { windowsHide: true })
  const beat = () => writeFile(one.lock, JSON.stringify({ pid: other.pid, port: 1, at: Date.now() }))
  await mkdir(dirname(one.lock), { recursive: true })
  await beat()
  const beating = setInterval(() => void beat().catch(() => {}), 1000)
  t.after(() => {
    clearInterval(beating)
    other.kill()
  })
  // The start files' bytes before anyone holds them (a held one can't be read for the picture of the folder below).
  const startBytes = Object.fromEntries(await Promise.all(one.startFiles.map(async path => [path.slice(one.data.length + 1), (await readFile(path)).toString('base64')])))
  const held = await one.hold(one.startFiles)
  await one.start()
  const b = await pageOf(one.port)
  assert.deepEqual(await b.unread(), START_FILES)
  // Held: it tries on each look, and each file stays owed with its code.
  await waitForPass(b.state, await markPass(b.state, 'look'), 30_000) // B1907: one whole look (it tries the held files again) that began now: each held file must stay owed
  assert.deepEqual(await b.unread(), START_FILES, 'a file still held stays owed')
  const before = { ...await folderOf(one.data), ...startBytes }
  await held.free()
  await until(async () => (await b.unread()).join() === TORN_FILES.join(), 'the owed read paid by its look, but for the torn files', 20_000)
  // A few more looks: still nothing written, nothing moved aside, and the torn files stay owed.
  await waitForPass(b.state, await markPass(b.state, 'look'), 30_000) // B1907: one whole look that began after the files were free: nothing may be written or moved
  assert.deepEqual(await folderOf(one.data), before, 'no file of the data folder changed, none came or went')
  assert.deepEqual(await b.unread(), TORN_FILES, 'the torn files stay owed')
  // The other board writes them whole: the next look reads them, and still writes nothing.
  for (const name of TORN_FILES) await writeFile(one.file(name), whole[name])
  await until(async () => (await b.unread()).length === 0, 'the files read once whole', 20_000)
  await waitForPass(b.state, await markPass(b.state, 'look'), 30_000) // B1907: one whole look that began after the whole files: still nothing may be written
  assert.deepEqual(await folderOf(one.data), { ...before, ...Object.fromEntries(TORN_FILES.map(name => [name, Buffer.from(whole[name]).toString('base64')])) }, 'still nothing written')
  // It still names the holder, not its own read.
  assert.match((await b.say()).text, /Another board process of this project runs the loops: do this on its page, http:\/\/127\.0\.0\.1:1\//)
})
