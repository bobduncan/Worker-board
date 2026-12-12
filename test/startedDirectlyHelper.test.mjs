// B1689 (2026-12-12): the one started-directly rule of the board's own files (src/startedDirectly.mjs). Started through a folder
// link (a junction), 16 of 20 board files did nothing and ended with 0 (chat 4's trial, 2026-12-01; the test queue's tool did the
// same, F120). Every case here uses a copy in this file's own temporary folder, a made-up port, data and PC list, and the link points
// at that copy only: never the live board, its data or the real go-live lock. tools/one-at-a-time.mjs keeps its own copy of the rule
// (the game has one too): the rule's table runs on both, so the two can't drift apart.

import '../src/gitEnv.mjs' // first (F125)
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, rmdirSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import test, { after } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { startEnv } from '../src/keeper.mjs'
import * as helper from '../src/startedDirectly.mjs'
import * as queue from '../tools/one-at-a-time.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const scratch = mkdtempSync(join(realpathSync.native(tmpdir()), 'Started-Helper-'))
const real = join(scratch, 'Real Folder')
const link = join(scratch, 'Link')
let counter = 0

// The made-up tool: it writes the file PROOF only when the helper says it was started.
mkdirSync(join(real, 'src'), { recursive: true })
cpSync(join(ROOT, 'src', 'startedDirectly.mjs'), join(real, 'src', 'startedDirectly.mjs'))
const TOOL = 'tool.mjs'
writeFileSync(join(real, TOOL), "import { writeFileSync } from 'node:fs'\nimport { ranDirectly } from './src/startedDirectly.mjs'\nif (ranDirectly(import.meta)) writeFileSync(process.env.PROOF, 'ran')\n")
writeFileSync(join(real, 'package.json'), JSON.stringify({ type: 'module', main: TOOL }))
writeFileSync(join(real, 'nothing.mjs'), '')
symlinkSync(real, link, 'junction')

after(() => {
  // The link alone goes first, never through a recursive delete; when that fails, the rest stays too (chat 4).
  for (const one of [link, ...junctions]) {
    if (process.platform === 'win32') rmdirSync(one)
    else unlinkSync(one) // there it is a symlink, which rmdir refuses
  }
  rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})
const junctions = []

const cleanEnv = extra => ({
  ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('HEAVY_RUN_') && !['NODE_OPTIONS', 'GOLIVE_EVENTS'].includes(name))),
  ...extra,
})
/** Node with `args`; answers its exit code, its words, and whether the proof was written. */
function run(args, { cwd = real, input = '', env = {} } = {}) {
  const proof = join(scratch, `proof-${++counter}.txt`)
  const out = spawnSync(process.execPath, args, { cwd, input, encoding: 'utf8', windowsHide: true, timeout: 60000, env: cleanEnv({ PROOF: proof, ...env }) })
  return { status: out.status, out: out.stdout, err: out.stderr, ran: existsSync(proof) }
}
const OURS = /^tool\.mjs: cannot tell whether it was started itself, so nothing was started: /
/** The lines of ours in `err` (Node adds its own warning for --entry-url). */
const ours = err => err.split(/\r?\n/).filter(line => line.includes('cannot tell whether it was started itself'))

test('the made-up tool runs: by its own path, through a link, relative inside the link, in other letter case, with options that keep links, and after a preload', { timeout: 120000 }, () => {
  const cases = [
    ['its own path', [join(real, TOOL)]],
    ['a folder link', [join(link, TOOL)]],
    ['relative, inside the link', [TOOL], { cwd: link }],
    ['a link, --preserve-symlinks-main', ['--preserve-symlinks-main', join(link, TOOL)]],
    ['a script loaded before it', ['--import', pathToFileURL(join(real, 'nothing.mjs')).href, join(link, TOOL)]],
  ]
  if (process.platform === 'win32') cases.push(['lower case', [join(real, TOOL).toLowerCase()]], ['lower case through the link', [join(link, TOOL).toLowerCase()]])
  for (const [how, args, options] of cases) {
    const out = run(args, options)
    assert.deepEqual([out.status, out.ran, out.err], [0, true, ''], `${how}: ${out.out}${out.err}`)
  }
})

test('started by its url (with and without a query), as its folder (package.json names it), or with another argv[1] by then: it ends with 1, one line of ours, and starts nothing', { timeout: 60000 }, () => {
  const swapped = join(real, 'swapped.mjs')
  writeFileSync(swapped, `process.argv[1] = ${JSON.stringify(join(real, 'nothing.mjs'))}`)
  const url = pathToFileURL(join(real, TOOL)).href
  for (const [how, args] of [
    ['its url', ['--entry-url', url]],
    ['its url with a query', ['--entry-url', `${url}?x=1`]],
    ['another argv[1]', ['--import', pathToFileURL(swapped).href, join(real, TOOL)]],
    // argv[1] is the folder, Node runs the file package.json names: Node says it is the main file, the paths differ.
    ['its folder', [real]],
    ['its folder through the link', [link]],
  ]) {
    const out = run(args)
    assert.deepEqual([out.status, out.ran], [1, false], `${how}: ${out.out}${out.err}`)
    assert.equal(ours(out.err).length, 1, `${how}: ${out.err}`)
    assert.match(ours(out.err)[0], OURS)
    assert.match(ours(out.err)[0], /start it by its path$/)
  }
})

/** A script, loaded first, in which read number `call` of a path by the helper fails with `code`; it notes that in the file FAILED. */
function failingRead(call, code = 'EBUSY') {
  const broken = join(real, `broken-${++counter}.mjs`)
  writeFileSync(broken, `import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
const was = fs.realpathSync
let calls = 0
fs.realpathSync = Object.assign((...args) => {
  if (/startedDirectly[.]mjs:[0-9]/.test(new Error('who calls').stack) && ++calls === ${call}) {
    fs.appendFileSync(process.env.FAILED, 'x')
    throw Object.assign(new Error('${code}: not now'), { code: '${code}' })
  }
  return was(...args)
}, was)
syncBuiltinESMExports()
`)
  return ['--import', pathToFileURL(broken).href]
}
const newFailed = () => join(scratch, `failed-${++counter}.txt`)

test('a started tool whose own path or typed path cannot be read ends with 1 and one line of ours, and starts nothing', { timeout: 60000 }, () => {
  // Read 1 is its own path, read 2 the typed one; its own path not found is an error too, as Node says it is the main file.
  for (const [call, code] of [[1, 'EBUSY'], [2, 'EBUSY'], [1, 'ENOENT'], [2, 'EACCES']]) {
    const FAILED = newFailed()
    const out = run([...failingRead(call, code), join(link, TOOL)], { env: { FAILED } })
    assert.deepEqual([out.status, out.ran, existsSync(FAILED)], [1, false, true], `read ${call} ${code}: ${out.out}${out.err}`)
    assert.equal(out.err.trim(), `tool.mjs: cannot tell whether it was started itself, so nothing was started: ${code}: not now`)
  }
})

test('an import starts nothing and gives no error: by a script (also through the link), -e, standard input, --import, worker threads', { timeout: 120000 }, () => {
  const url = pathToFileURL(join(real, TOOL)).href
  const load = `await import(${JSON.stringify(url)}); console.log('loaded')`
  const script = (name, text) => {
    writeFileSync(join(real, name), text)
    return name
  }
  for (const [how, args, options] of [
    ['a script', [script('importer.mjs', load)]],
    ['a script through the link', [join(link, 'importer.mjs')]],
    ['-e with its url as a word', ['--input-type=module', '-e', "await import(process.argv[1]); console.log('loaded')", url]],
    ['-e with a word', ['--input-type=module', '-e', load, 'word']],
    ['-e with nothing else', ['--input-type=module', '-e', load]],
    ['standard input', ['--input-type=module', '-'], { input: load }],
    ['--import', ['--import', url, script('after.mjs', "console.log('loaded')")]],
    ['a worker thread made from text', [script('text-worker.mjs', `import { Worker } from 'node:worker_threads'\nnew Worker(${JSON.stringify(`import(${JSON.stringify(url)}).then(() => console.log('loaded'))`)}, { eval: true })`)]],
    ['a worker thread that is a file', [script('file-worker.mjs', "import { Worker } from 'node:worker_threads'\nnew Worker(new URL('./importer.mjs', import.meta.url))")]],
  ]) {
    const out = run(args, options)
    assert.deepEqual([out.status, out.out.trim(), out.err, out.ran], [0, 'loaded', '', false], `${how}: ${out.err}`)
  }
})

test('an import never ends the program that imports it: each read of a path may fail, in a script and in a worker thread', { timeout: 120000 }, () => {
  writeFileSync(join(real, 'importer.mjs'), `await import(${JSON.stringify(pathToFileURL(join(real, TOOL)).href)}); console.log('loaded')`)
  writeFileSync(join(real, 'file-worker.mjs'), "import { Worker } from 'node:worker_threads'\nnew Worker(new URL('./importer.mjs', import.meta.url)).on('exit', code => console.log('the thread ended with ' + code + ', the program goes on'))")
  for (const [call, code] of [[1, 'EBUSY'], [2, 'EBUSY'], [1, 'ENOENT'], [2, 'EPERM']]) {
    for (const [how, script, says] of [['a script', 'importer.mjs', 'loaded'], ['a worker thread', 'file-worker.mjs', 'loaded\nthe thread ended with 0, the program goes on']]) {
      const FAILED = newFailed()
      const out = run([...failingRead(call, code), script], { env: { FAILED } })
      assert.deepEqual([out.status, out.out.trim().replaceAll('\r\n', '\n'), out.err, out.ran, existsSync(FAILED)], [0, says, '', false, true], `${how}, read ${call} ${code}`)
    }
  }
})

// The rule's own table, run on both copies: this helper and tools/one-at-a-time.mjs's (the game keeps a third).
const COPIES = { 'src/startedDirectly.mjs': helper.startedDirectly, 'tools/one-at-a-time.mjs': queue.startedDirectly }
for (const [name, startedDirectly] of Object.entries(COPIES)) {
  test(`the rule itself (${name}): the paths match: started; Node says it is the main file and they differ or argv[1] is not found: an error; else an import`, () => {
    const self = join(real, TOOL)
    const typed = join(real, 'nothing.mjs')
    const same = file => file
    // An import must answer false, never throw: a throw is turned into words, so the assertion (not the error) fails the case.
    const said = args => { try { return startedDirectly(args) } catch (error) { return `an error: ${error.message}` } }
    const fails = (code, at) => file => {
      if (file === at) throw Object.assign(new Error(code), { code })
      return file
    }
    // null stands for "not there": undefined would take the parameter's default. The lookups are counted: an import goes on after an
    // error, so an assertion in the lookup would be lost.
    for (const argv1 of [null, '']) {
      for (const main of [false, null, true]) {
        let lookups = 0
        const started = startedDirectly({ argv1, self, main, real: file => { lookups += 1; return file } })
        assert.deepEqual([started, lookups], [false, 0], `argv[1] ${JSON.stringify(argv1)}, main ${main}`)
      }
    }
    for (const main of [true, false, null]) assert.equal(said({ argv1: self, self, main, real: same }), true, `matching paths, main ${main}`)
    // In a real start Node keeps the typed case in both paths, so only a made-up lookup shows that case does not count on Windows.
    assert.equal(startedDirectly({ argv1: self.toUpperCase(), self: self.toLowerCase(), main: false, real: same }), process.platform === 'win32', 'only the case differs')
    // The typed path is made absolute before it is looked up.
    assert.equal(startedDirectly({ argv1: relative(process.cwd(), self), self, main: true, real: same }), true, 'a relative argv[1]')
    for (const real_ of [same, fails('ENOENT', typed)]) {
      for (const main of [false, null]) assert.equal(said({ argv1: typed, self, main, real: real_ }), false, `an import, main ${main}`)
      assert.throws(() => startedDirectly({ argv1: typed, self, main: true, real: real_ }), /which is (?:another file|no file path); start it by its path/)
    }
    // A path that cannot be read: an import goes on; true, and a Node that does not say (null), are an error.
    const unread = [...['EACCES', 'EPERM', 'EBUSY', 'EMFILE', 'ELOOP'].flatMap(code => [[code, typed], [code, self]]), ['ENOENT', self]]
    for (const [code, at] of unread) {
      assert.equal(said({ argv1: typed, self, main: false, real: fails(code, at) }), false, `${code} on ${at === self ? 'its own' : 'the typed'} path: an import`)
      for (const main of [true, null]) assert.throws(() => startedDirectly({ argv1: typed, self, main, real: fails(code, at) }), new RegExp(code), `${code}, ${main}`)
    }
  })
}

test('ranDirectly gives the rule the asking file\'s own import.meta, and on an error writes one line itself and ends with 1', () => {
  const self = join(ROOT, 'tools', 'some-tool.mjs')
  const meta = main => ({ url: pathToFileURL(self).href, ...(main === undefined ? {} : { main }) })
  const said = []
  const ended = []
  const ports = (more = {}) => ({ write: line => said.push(line), exit: code => ended.push(code), real: file => file, ...more })
  assert.equal(helper.ranDirectly(meta(false), ports({ argv1: self })), true)
  assert.equal(helper.ranDirectly(meta(false), ports({ argv1: join(ROOT, 'other.mjs') })), false)
  // A Node without import.meta.main is "not known": a path that cannot be read is then an error, not an import.
  const busy = ports({ argv1: join(ROOT, 'other.mjs'), real: () => { throw Object.assign(new Error('EBUSY: held'), { code: 'EBUSY' }) } })
  assert.equal(helper.ranDirectly(meta(undefined), busy), false)
  assert.deepEqual([said, ended], [['tools/some-tool.mjs: cannot tell whether it was started itself, so nothing was started: EBUSY: held\n'], [1]])
  said.length = 0
  ended.length = 0
  assert.equal(helper.ranDirectly(meta(true), ports({ argv1: join(ROOT, 'other.mjs') })), false)
  assert.equal(said.length, 1)
  assert.match(said[0], /^tools\/some-tool\.mjs: cannot tell .*: started as .*other\.mjs, which is another file; start it by its path\n$/)
  assert.deepEqual(ended, [1])
  assert.equal(helper.nameOf(join(scratch, 'x.mjs')), join(scratch, 'x.mjs'), 'a file outside the board keeps its whole path')
})

// ---- the board's own files, each kind through a folder link, in a copy with made-up data, port and PC list -----------------------

const board = join(scratch, 'Board')
const boardLink = join(scratch, 'BoardLink')
for (const part of ['server.mjs', 'run-game.mjs', 'start-board.mjs', 'package.json', 'src', 'public', 'roles', 'examples', 'fixtures', 'tools']) {
  cpSync(join(ROOT, part), join(board, part), { recursive: true })
}
symlinkSync(board, boardLink, 'junction')
junctions.push(boardLink)
const home = join(scratch, 'pc')
mkdirSync(home)
const project = join(scratch, 'project')
mkdirSync(join(project, '.claude'), { recursive: true })
const freePort = () => new Promise(done => {
  const server = createServer().listen(0, '127.0.0.1', () => {
    const { port } = server.address()
    server.close(() => done(port))
  })
})
const boardRun = (file, args, options = {}) => run([join(boardLink, file), ...args], { cwd: board, ...options, env: { WORKER_BOARD_HOME: home, ...options.env } })

test('through a folder link: the go-live helper answers, a tool says its usage, the probe answers, the watcher looks, start-board reads its stop sign', { timeout: 120000 }, async () => {
  const landing = boardRun(join('tools', 'landing.mjs'), ['awake-gap', '--beat', '1000'])
  assert.deepEqual([landing.status, Object.keys(JSON.parse(landing.out))], [0, ['gapMs']], landing.err)
  const remove = boardRun(join('tools', 'remove-task-folder.mjs'), [])
  assert.deepEqual([remove.status, /^Usage: node .*remove-task-folder\.mjs <folder>/.test(remove.err)], [2, true], remove.err)
  const help = boardRun(join('tools', 'help-pictures.mjs'), [join(scratch, 'help')])
  assert.deepEqual([help.status, readdirSync(join(scratch, 'help')).length > 0], [0, true], help.err)
  writeFileSync(join(home, 'boards.json'), JSON.stringify({ boards: [{ project, folder: board, port: await freePort(), gamePort: 5999 }] }))
  const watcher = boardRun(join('tools', 'watch-boards.mjs'), ['--dry'])
  assert.equal(watcher.status, 0, watcher.err)
  assert.match(watcher.out, /\d+ \(.+\): \w+/, `the watcher says what it would do: ${watcher.out}${watcher.err}`)
  // A stop sign the person meant: start-board says so and starts nothing (no keeper, no board).
  mkdirSync(join(board, 'data'), { recursive: true })
  writeFileSync(join(board, 'data', 'stop.json'), JSON.stringify({ at: Date.now(), why: 'stopped', by: 'command' }))
  writeFileSync(join(board, 'config.json'), JSON.stringify({ name: 'started-helper', project, port: await freePort(), gamePort: 7343, gameRepo: '' }))
  const start = boardRun('start-board.mjs', ['--quiet'])
  const startLoud = boardRun('start-board.mjs', [])
  assert.deepEqual([start.status, start.out, startLoud.status], [0, '', 0], start.err)
  assert.notEqual(startLoud.out.trim(), '', `start-board ran and said why it starts nothing: ${startLoud.err}`)
  rmSync(join(board, 'data', 'stop.json'))
  // The lag probe: one line in, one answer out, through the link.
  const probe = spawn(process.execPath, [join(boardLink, 'src', 'lagProbe.mjs')], { cwd: board, windowsHide: true, env: cleanEnv() })
  const answer = await new Promise((done, fail) => {
    let out = ''
    const late = setTimeout(() => fail(new Error('the probe did not answer')), 30000)
    probe.stdout.on('data', chunk => {
      out += chunk
      if (out.includes('\n')) { clearTimeout(late); done(out) }
    })
    probe.stdin.write('0.1\n')
  })
  probe.stdin.end()
  assert.ok('p99' in JSON.parse(answer), answer)
})

test('through a folder link: the board itself starts and answers on its made-up port', { timeout: 180000 }, async () => {
  const port = await freePort()
  const app = join(scratch, 'app')
  mkdirSync(app, { recursive: true })
  writeFileSync(join(board, 'config.json'), JSON.stringify({ name: 'started-helper', project, port, gamePort: 7343, gameRepo: '', appSessions: app, transcripts: app, usageHistory: join(app, 'none.json') }))
  const child = spawn(process.execPath, [join(boardLink, 'server.mjs')], { cwd: board, env: { ...process.env, CLAUDE_CONFIG_DIR: join(scratch, 'claude-config'), WORKER_BOARD_HOME: home, WORKER_BOARD_CHILD: '1' }, windowsHide: true })
  try {
    const up = await new Promise((done, fail) => {
      let out = ''
      const late = setTimeout(() => fail(new Error(`The board did not start: ${out}`)), 150000)
      const read = chunk => {
        out += chunk
        if (!/Worker board: http:\/\/127\.0\.0\.1:\d+\//.test(out)) return
        clearTimeout(late)
        done(out)
      }
      child.stdout.on('data', read)
      child.stderr.on('data', read)
      child.once('exit', code => { clearTimeout(late); fail(new Error(`The board ended (${code}): ${out}`)) })
    })
    assert.match(up, new RegExp(`Worker board: http://127\\.0\\.0\\.1:${port}/`))
    assert.equal((await fetch(`http://127.0.0.1:${port}/`)).status, 200)
  } finally {
    if (child.exitCode === null) {
      const gone = new Promise(done => child.once('exit', done))
      child.kill('SIGKILL')
      await gone
    }
  }
})

// Chat 1's condition (1): a board started the normal ways is started as before. Its demo on a made-up port, owned by this file's
// process (F134: none stays up when this run is ended before its clean-up), in the copy; every case stops what it started.
const page = async (port, path = '/', options = {}) => {
  try {
    return await fetch(`http://127.0.0.1:${port}${path}`, { signal: AbortSignal.timeout(3000), ...options })
  } catch {
    return null
  }
}
const until = async (ready, ms, what) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise(done => setTimeout(done, 200))) if (await ready()) return
  assert.fail(what)
}
const stopDemo = (port, folder = board) => spawnSync(process.execPath, [join(folder, 'start-board.mjs'), '--stop', '--demo', '--port', String(port)], { cwd: scratch, encoding: 'utf8', windowsHide: true, timeout: 90000, env: { ...startEnv(process.env), WORKER_BOARD_HOME: home } })

for (const [how, folder] of [['by its full path from another folder (the app\'s Run pane)', board], ['through a folder link', boardLink]]) {
  test(`start-board.mjs ${how} starts the board; land.ps1's restart brings it back; --stop ends it`, { timeout: 240000, skip: process.platform !== 'win32' && 'the keeper starts through WMI' }, async t => {
    const port = await freePort()
    t.after(() => stopDemo(port))
    const started = spawnSync(process.execPath, [join(folder, 'start-board.mjs'), '--demo', '--port', String(port), '--owner', String(process.pid)], { cwd: scratch, encoding: 'utf8', windowsHide: true, timeout: 180000, env: { ...startEnv(process.env), WORKER_BOARD_HOME: home } })
    assert.equal(started.status, 0, `${started.stdout}${started.stderr}`)
    assert.match(started.stdout, new RegExp(`^The worker board runs: http://127\\.0\\.0\\.1:${port}/ \\(process \\d+`))
    const first = await page(port)
    assert.equal(first?.status, 200)
    // As land.ps1 restarts a board: POST /api/restart with the page's token; its keeper starts the child anew by its real path.
    const token = /[0-9a-f]{64}/.exec(await first.text())?.[0]
    assert.ok(token, 'the page holds its token')
    const headers = { 'X-Board-Token': token, Origin: `http://127.0.0.1:${port}`, 'Content-Type': 'application/json' }
    // As land.ps1 reads it: /api/version's version.since, or /api/state's for a board with no light version read (a copy outside git).
    const read = async path => { const got = await page(port, path, { headers }); return got?.status === 200 ? got.json().catch(() => null) : null }
    const since = async () => ((await read('/api/version')) ?? (await read('/api/state')))?.version?.since ?? null
    const was = await since()
    assert.notEqual(was, null, 'it says when it started')
    assert.equal((await page(port, '/api/restart', { method: 'POST', headers, body: '{}' }))?.status, 200)
    await until(async () => { const now = await since(); return now !== null && now !== was }, 120000, 'the board came back after its restart')
    const stopped = stopDemo(port)
    assert.equal(stopped.status, 0, `${stopped.stdout}${stopped.stderr}`)
    await until(async () => (await page(port)) === null, 30000, 'the board is gone after --stop')
  })
}

test("a board whose own start check fails says so in data/board.log, and its keeper ends ('before it was up') instead of a board that does nothing", { timeout: 120000 }, () => {
  // The keeper as src/keeperStart.mjs starts it (--log); its child's read of a path is held a moment, so Node's main file can't tell.
  const held = join(scratch, 'held-child.mjs')
  writeFileSync(held, `import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
const was = fs.realpathSync
if (process.env.WORKER_BOARD_CHILD === '1') {
  fs.realpathSync = Object.assign((...args) => {
    if (/startedDirectly[.]mjs:[0-9]/.test(new Error('who calls').stack)) throw Object.assign(new Error('EBUSY: held a moment'), { code: 'EBUSY' })
    return was(...args)
  }, was)
  syncBuiltinESMExports()
}
`)
  const log = join(board, 'data', 'board.log')
  mkdirSync(dirname(log), { recursive: true })
  writeFileSync(log, '')
  const keeper = spawnSync(process.execPath, ['--import', pathToFileURL(held).href, join(boardLink, 'server.mjs'), '--log', '--demo', '--port', '1', '--owner', String(process.pid)],
    { cwd: board, encoding: 'utf8', windowsHide: true, timeout: 90000, env: { ...startEnv(process.env), WORKER_BOARD_HOME: home } })
  const said = readFileSync(log, 'utf8')
  assert.equal(keeper.status, 1, `${keeper.stdout}${keeper.stderr}${said}`)
  assert.match(said, /^server\.mjs: cannot tell whether it was started itself, so nothing was started: EBUSY: held a moment$/m)
  assert.match(said, /keeper: The board ended with code 1 before it was up: the keeper does not start it again\./)
})

test("server.mjs passes the board's load check (src/version.mjs: imported with -e): it starts nothing and says nothing", { timeout: 120000 }, () => {
  const out = run(['--input-type=module', '-e', "await import(process.argv[1]); console.log('loaded'); process.exit(0)", pathToFileURL(join(board, 'server.mjs')).href], { cwd: board })
  assert.deepEqual([out.status, out.out.trim(), out.err], [0, 'loaded', ''])
})

// ---- the guard: no file brings its own question back -------------------------------------------------------------------------

/** The files that may still read argv[1] or import.meta.main, and why. */
const MAY = {
  'src/startedDirectly.mjs': 'the one rule',
  'tools/one-at-a-time.mjs': "the queue tool's own copy of the rule (the game has one too); its table runs above",
  'tools/test.mjs': 'asks the queue tool\'s copy with its own import.meta',
  'src/version.mjs': 'the load check, which imports server.mjs with -e (argv[1] is a url there)',
  'tools/pieces.mjs': 'asks which of its job\'s scripts node started, not whether it was started itself',
  'tools/fileTemp.mjs': 'names its temporary folder after the started file',
}
function filesUnder(dir) {
  return readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap(one => {
    const path = `${dir}/${one.name}`
    if (one.isDirectory()) return one.name === 'node_modules' ? [] : filesUnder(path)
    return path.endsWith('.mjs') ? [path] : []
  })
}

test('only the helper and the files named here read argv[1] or import.meta.main: every other board file asks ranDirectly(import.meta)', () => {
  const files = ['server.mjs', 'start-board.mjs', ...filesUnder('src'), ...filesUnder('tools')]
  const asking = files.filter(file => /process\.argv\[1\]|import\.meta\.main/.test(readFileSync(join(ROOT, file), 'utf8')))
  assert.deepEqual(asking.filter(file => !(file in MAY)), [], 'a file asks in its own way')
  for (const file of Object.keys(MAY)) assert.ok(existsSync(join(ROOT, file)) && statSync(join(ROOT, file)).isFile(), `${file} is there`)
  // The files of the step, and those that came after, ask the helper.
  const users = files.filter(file => /\branDirectly\(import\.meta\)/.test(readFileSync(join(ROOT, file), 'utf8')))
  for (const file of ['server.mjs', 'start-board.mjs', 'src/lagProbe.mjs', 'tools/landing.mjs', 'tools/carry.mjs', 'tools/remove-task-folder.mjs', 'tools/leftover-worktrees.mjs', 'tools/watch-boards.mjs', 'tools/help-pictures.mjs',
    'tools/call-trace-read.mjs', 'tools/routing-replay.mjs', 'tools/stability-backfill.mjs', 'tools/migrate-backlog.mjs', 'tools/migrate-vibe-lines.mjs', 'tools/step-probe.mjs', 'tools/task-probe.mjs',
    'tools/lag-summary.mjs', 'tools/slots-compare.mjs', 'tools/demo.mjs', 'tools/evidence.mjs', 'tools/go.mjs', 'tools/namedTests.mjs', 'tools/orderedRun.mjs', 'tools/sleepBound.mjs',
    'tools/perf/lag-probe.mjs', 'tools/perf/matrix.mjs', 'tools/perf/run-share.mjs', 'tools/perf/video-probe/video-probe.mjs']) assert.ok(users.includes(file), `${file} asks the helper`)
})

test('the helper loads node\'s own modules only (start-board.mjs and the watcher load very little)', () => {
  const text = readFileSync(join(ROOT, 'src', 'startedDirectly.mjs'), 'utf8')
  const from = [...text.matchAll(/^import .* from '([^']+)'/gm)].map(match => match[1])
  assert.ok(from.length > 0 && from.every(spec => spec.startsWith('node:')), from.join(', '))
})
