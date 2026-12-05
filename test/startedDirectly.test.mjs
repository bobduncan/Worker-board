// F120 (2026-12-01): started through a folder link (a junction), tools/one-at-a-time.mjs started nothing and ended with 0, and so did
// tools/test.mjs: a whole check was "green" in seconds without one test. The same rule and cases as in the game (its own copy of the
// queue tool). Every case uses a copy of the board's tools in this file's own temporary folder, and the link points at that copy's folder only.

import '../src/gitEnv.mjs' // first (F125)
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, rmdirSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import test, { after } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import * as queue from '../tools/one-at-a-time.mjs'

const { startedDirectly } = queue
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const scratch = mkdtempSync(join(realpathSync.native(tmpdir()), 'Started-Directly-'))
const real = join(scratch, 'Real Folder')
const link = join(scratch, 'Link')
let counter = 0

mkdirSync(join(real, 'test'), { recursive: true })
for (const part of ['tools', 'src', 'package.json']) cpSync(join(ROOT, part), join(real, part), { recursive: true })
writeFileSync(join(real, 'nothing.mjs'), '')
// The one test of the copy, also its one guard test: it writes the file that the environment names, the proof that it ran.
writeFileSync(join(real, 'test', 'ran.test.mjs'), "import { writeFileSync } from 'node:fs'\nimport test from 'node:test'\ntest('ran', () => writeFileSync(process.env.PROOF, 'ran'))\n")
writeFileSync(join(real, 'test', 'guard-files.json'), JSON.stringify({ files: ['test/ran.test.mjs'] }))
symlinkSync(real, link, 'junction')

after(() => {
  // The link alone goes first, never through a recursive delete; when that fails, the rest stays too.
  if (process.platform === 'win32') rmdirSync(link)
  else unlinkSync(link) // there it is a symlink, which rmdir refuses
  rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})

const QUEUE = join('tools', 'one-at-a-time.mjs')
const RUNNER = join('tools', 'test.mjs')
const newLock = () => join(scratch, `lock-${++counter}`, 'heavy.lock')
const envOf = extra => ({
  ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('HEAVY_RUN_') && !['NODE_TEST_CONTEXT', 'NODE_OPTIONS', 'GOLIVE_EVENTS'].includes(name))),
  HEAVY_RUN_LOCK: newLock(), HEAVY_RUN_POLL_MS: '50', HEAVY_RUN_SLOTS: '1', ...extra,
})
/** Node with `args`; answers its exit code, its words, and whether the proof was written. */
function run(args, { cwd = real, input = '', env = {} } = {}) {
  const proof = join(scratch, `proof-${++counter}.txt`)
  const out = spawnSync(process.execPath, args.map(one => (one === 'PROOF' ? proof : one)), { cwd, input, encoding: 'utf8', windowsHide: true, timeout: 60000, env: envOf({ PROOF: proof, ...env }) })
  return { status: out.status, out: out.stdout, err: out.stderr, ran: existsSync(proof) }
}
const WRITES = ['f120', '--', 'node', '-e', "require('fs').writeFileSync(process.argv[1], 'ran')", 'PROOF']
/** How each of the two tools is started for real: its file, and what comes after it. */
const TOOLS = { 'one-at-a-time.mjs': [QUEUE, WRITES], 'test.mjs': [RUNNER, ['test/ran.test.mjs']], 'test.mjs --guards': [RUNNER, ['--guards']] }

for (const [name, [file, more]] of Object.entries(TOOLS)) {
  test(`${name} runs, started by its own path, through a link, relative inside the link, and with the options that keep links`, { timeout: 120000 }, () => {
    for (const [how, args, options] of [
      ['its own path', [join(real, file)]],
      ['a folder link', [join(link, file)]],
      ['relative, inside the link', [file], { cwd: link }],
      ['a link, --preserve-symlinks-main', ['--preserve-symlinks-main', join(link, file)]],
      ['a script loaded before it', ['--import', pathToFileURL(join(real, 'nothing.mjs')).href, join(link, file)]],
    ]) {
      const out = run([...args, ...more], options)
      assert.deepEqual([out.status, out.ran], [0, true], `${how}: ${out.out}${out.err}`)
    }
  })

  test(`${name}: started by its url, or when its argv[1] is another file by then, it ends with an error and one clear line`, { timeout: 60000 }, () => {
    const tool = basename(file)
    const swapped = join(real, 'swapped.mjs')
    writeFileSync(swapped, `process.argv[1] = ${JSON.stringify(join(real, 'nothing.mjs'))}`)
    for (const [how, args] of [
      ['its url', ['--entry-url', pathToFileURL(join(real, file)).href]],
      ['another argv[1]', ['--import', pathToFileURL(swapped).href, join(real, file)]],
    ]) {
      const out = run([...args, ...more])
      assert.deepEqual([out.status, out.ran], [1, false], `${how}: ${out.out}${out.err}`)
      assert.equal(out.err.split('\n').filter(line => line.includes(`${tool}: cannot tell whether it was started itself, so nothing was started: `) || line.startsWith('one-at-a-time: cannot tell')).length, 1, `${how}: ${out.err}`)
    }
  })
}

test('both tools run when they are started in other upper and lower case, also through the link', { timeout: 60000, skip: process.platform !== 'win32' && 'a file system where the case counts' }, () => {
  for (const [file, more] of [TOOLS['one-at-a-time.mjs'], TOOLS['test.mjs']]) {
    for (const typed of [join(real, file), join(link, file)]) {
      const out = run([typed.toLowerCase(), ...more])
      assert.deepEqual([out.status, out.ran], [0, true], `${typed}: ${out.out}${out.err}`)
    }
  }
})

test("the go-live's place holder (--hold-place) holds its place, started through a link; a wrong call says its usage", { timeout: 60000 }, async () => {
  const wrong = run([join(link, QUEUE), '--hold-place', 'no-time'])
  assert.deepEqual([wrong.status, /Usage: .*--hold-place/.test(wrong.err)], [2, true], wrong.err)
  const env = envOf()
  const flag = join(scratch, 'until')
  const child = spawn(process.execPath, [join(link, QUEUE), '--hold-place', String(Date.now()), '--until', flag, '--max-ms', '20000'], { cwd: real, env, windowsHide: true, stdio: 'ignore' })
  const ended = new Promise(done => child.once('close', done))
  try {
    const queue = `${env.HEAVY_RUN_LOCK}.queue`
    const tickets = () => (existsSync(queue) ? readdirSync(queue).filter(name => name.endsWith('.json')) : [])
    for (const end = Date.now() + 15000; tickets().length === 0 && child.exitCode === null && Date.now() < end;) await new Promise(done => setTimeout(done, 20))
    assert.equal(tickets().length, 1, `its ticket is in the queue (it ended with ${child.exitCode})`)
    writeFileSync(flag, '')
    assert.equal(await ended, 0)
    assert.equal(tickets().length, 0)
  } finally {
    child.kill()
    await ended
  }
})

/** A script, loaded first, in which the read number `call` of a path by the queue tool's function fails; it notes that in the file FAILED. */
function failingRead(call) {
  const broken = join(real, 'broken.mjs')
  writeFileSync(broken, `import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
const was = fs.realpathSync
let calls = 0
fs.realpathSync = Object.assign((...args) => {
  if (/one-at-a-time[.]mjs:[0-9]/.test(new Error('who calls').stack) && ++calls === ${call}) {
    fs.appendFileSync(process.env.FAILED, 'x')
    throw Object.assign(new Error('EBUSY: not now'), { code: 'EBUSY' })
  }
  return was(...args)
}, was)
syncBuiltinESMExports()
`)
  return ['--import', pathToFileURL(broken).href]
}
const newFailed = () => join(scratch, `failed-${++counter}.txt`)
/** The reads of one load of a tool: its own path and argv[1]. tools/test.mjs asks after the queue tool, which it imports, has. */
const READS = { [QUEUE]: [1, 2], [RUNNER]: [1, 2, 3, 4] }

test('an unreadable path, its own or the typed one, ends each tool that was started itself with an error and one clear line', { timeout: 60000 }, () => {
  for (const [file, more] of [TOOLS['one-at-a-time.mjs'], TOOLS['test.mjs']]) {
    // The last two reads are the started tool's own.
    for (const call of READS[file].slice(-2)) {
      const FAILED = newFailed()
      const out = run([...failingRead(call), join(real, file), ...more], { env: { FAILED } })
      assert.deepEqual([out.status, out.ran, existsSync(FAILED)], [1, false, true], `${file}, read ${call}: ${out.out}${out.err}`)
      assert.equal(out.err.trim(), `${file === QUEUE ? 'one-at-a-time' : 'tools/test.mjs'}: cannot tell whether it was started itself, so nothing was started: EBUSY: not now`)
    }
  }
})

test('an import starts nothing and gives no error: by a script (also through the link), -e, standard input, --import, worker threads and a test', { timeout: 120000 }, () => {
  for (const file of [QUEUE, RUNNER]) {
    const url = pathToFileURL(join(real, file)).href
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
      assert.deepEqual([out.status, out.out.trim(), out.err, out.ran], [0, 'loaded', '', false], `${file}, ${how}`)
    }
  }
  assert.equal(startedDirectly(), false, 'this test file imports it')
})

test('an import never ends the program that imports it: each read of a path may fail, in a script and in a worker thread', { timeout: 120000 }, () => {
  for (const [file, reads] of Object.entries(READS)) {
    writeFileSync(join(real, 'importer.mjs'), `await import(${JSON.stringify(pathToFileURL(join(real, file)).href)}); console.log('loaded')`)
    writeFileSync(join(real, 'file-worker.mjs'), "import { Worker } from 'node:worker_threads'\nnew Worker(new URL('./importer.mjs', import.meta.url)).on('exit', code => console.log('the thread ended with ' + code + ', the program goes on'))")
    for (const call of reads) {
      for (const [how, script, says] of [['a script', 'importer.mjs', 'loaded'], ['a worker thread', 'file-worker.mjs', 'loaded\nthe thread ended with 0, the program goes on']]) {
        const FAILED = newFailed()
        const out = run([...failingRead(call), script], { env: { FAILED } })
        assert.deepEqual([out.status, out.out.trim().replaceAll('\r\n', '\n'), out.err, out.ran, existsSync(FAILED)], [0, says, '', false, true], `${file}, ${how}, read ${call}`)
      }
    }
  }
})

test('the rule itself: the paths match: started; Node says it is the main file and they differ or argv[1] is not found: an error; else an import', () => {
  const self = join(real, QUEUE)
  const typed = join(real, 'nothing.mjs')
  const same = file => file
  const fails = (code, at) => file => {
    if (file === at) throw Object.assign(new Error(code), { code })
    return file
  }
  // null stands for "not there": undefined would take the parameter's default.
  // The lookups are counted: an import goes on after an error, so an assertion in the lookup would be lost.
  for (const argv1 of [null, '']) {
    for (const main of [false, null, true]) {
      let lookups = 0
      const started = startedDirectly({ argv1, self, main, real: file => { lookups += 1; return file } })
      assert.deepEqual([started, lookups], [false, 0], `argv[1] ${JSON.stringify(argv1)}, main ${main}`)
    }
  }
  for (const main of [true, false, null]) assert.equal(startedDirectly({ argv1: self, self, main, real: same }), true)
  assert.equal(startedDirectly({ argv1: self.toUpperCase(), self: self.toLowerCase(), main: false, real: same }), process.platform === 'win32', 'only the case differs')
  for (const real_ of [same, fails('ENOENT', typed)]) {
    for (const main of [false, null]) assert.equal(startedDirectly({ argv1: typed, self, main, real: real_ }), false)
    assert.throws(() => startedDirectly({ argv1: typed, self, main: true, real: real_ }), /which is (?:another file|no file path); start it by its path/)
  }
  // A path that cannot be read: an import goes on; true, and a Node that does not say (null), are an error.
  const unread = [...['EACCES', 'EPERM', 'EBUSY', 'EMFILE', 'ELOOP'].flatMap(code => [[code, typed], [code, self]]), ['ENOENT', self]]
  for (const [code, at] of unread) {
    assert.equal(startedDirectly({ argv1: typed, self, main: false, real: fails(code, at) }), false, `${code}: an import`)
    for (const main of [true, null]) assert.throws(() => startedDirectly({ argv1: typed, self, main, real: fails(code, at) }), new RegExp(code), `${code}, ${main}`)
  }
})
