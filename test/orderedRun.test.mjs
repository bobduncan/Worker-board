// F129 (2026-12-05): a go-live's main run keeps the order of its files through tools/orderedRun.mjs, which runTests starts in place of
// `node --test` with the very same words. These runs compare both ways on the same made-up files: the same tests, cases, files that failed as
// a whole, verdict and exit code; only the order and the times may differ.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import os from 'node:os'
import { basename, join } from 'node:path'
import test from 'node:test'

import { gateVerdict } from '../src/landing.mjs'
import { ownFailures, readRun } from '../src/testEvents.mjs'
import openFilesReporter, { listedReporter } from '../tools/openFilesReporter.mjs'
import { optionsOf } from '../tools/orderedRun.mjs'
import { ORDERED_RUN, runTests, startedFiles, stopTree } from '../tools/test.mjs'

// Each real run works in its own temporary folder (`cwd`), as test/testRun.test.mjs's do: a stopped run ends what was started inside its folder
// (stopInside), so in the task folder it would end the other tests that run beside it (it did, 2026-12-05).
// As test/testRun.test.mjs: these runs are judged on their own, never by the fence of the run around them.
for (const name of ['HEAVY_RUN_PRIORITY', 'HEAVY_RUN_MASK', 'HEAVY_RUN_CORES', 'HEAVY_RUN_AT_ONCE']) delete process.env[name]

const sink = () => {
  const seen = { text: '' }
  return { seen, stream: { write: (chunk) => { seen.text += String(chunk) } } }
}
const realStart = () => {
  const { NODE_TEST_CONTEXT: _context, ...env } = process.env
  return (program, args, options) => spawn(program, args, { ...options, env })
}
const folderOf = (t, files) => {
  const folder = mkdtempSync(join(os.tmpdir(), 'ordered-run-'))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  for (const [name, body] of Object.entries(files)) writeFileSync(join(folder, name), body)
  return folder
}
const T = "import { test } from 'node:test'\n"

test('the words runTests gives node --test are the words this runner takes; any other word, no file or a reporter without its place ends it', () => {
  const words = ['--test', '--test-concurrency=4', '--test-timeout=600000', '--test-reporter=spec', '--test-reporter-destination=stdout',
    '--test-reporter=file:///C:/x/r.mjs', '--test-reporter-destination=C:\\t\\e.jsonl', 'test/b.test.mjs', 'test/a.test.mjs']
  assert.deepEqual(optionsOf(words), {
    concurrency: 4, timeout: 600000, files: ['test/b.test.mjs', 'test/a.test.mjs'],
    reporters: [{ name: 'spec', destination: 'stdout' }, { name: 'file:///C:/x/r.mjs', destination: 'C:\\t\\e.jsonl' }], sleep: [], sleepConcurrency: null, imports: [],
  })
  assert.throws(() => optionsOf([...words, '--test-force-exit']), /--test-force-exit: a word this script does not know/)
  assert.throws(() => optionsOf([...words, '--test-name-pattern=x']), /a word this script does not know/)
  assert.throws(() => optionsOf(['--test', '--test-reporter=spec', 'a.test.mjs']), /--test-reporter=spec: no --test-reporter-destination right after it/)
  assert.throws(() => optionsOf(words.slice(0, -2)), /no test files: a run of none is never green/)
  assert.throws(() => optionsOf(['--test-concurrency=x', ...words.slice(1)]), /--test-concurrency=x: not a whole number/)
  assert.throws(() => optionsOf(['--test', 'a.test.mjs']), /no reporter/)
})

test('runTests starts this runner in place of node --test only when asked, with the very same words, which the runner takes', async (t) => {
  const calls = []
  // A stand-in for spawn, as test/testRun.test.mjs's: records what it was asked and ends with 0 on the next tick.
  const start = (program, args) => {
    calls.push({ program, args })
    const child = new EventEmitter()
    child.pid = 4242
    setImmediate(() => child.emit('exit', 0))
    return child
  }
  const folder = folderOf(t, {})
  const eventsFile = join(folder, 'events.jsonl')
  const files = ['test/b.test.mjs', 'test/a.test.mjs']
  const quiet = { cores: 8, start, setPriority: () => {}, getPriority: () => 10, env: {}, eventsFile }
  await runTests({ files, ...quiet, out: sink().stream })
  await runTests({ files, ...quiet, out: sink().stream, ordered: true })
  assert.equal(calls[0].args[0], '--test')
  assert.deepEqual(calls[1].args, [ORDERED_RUN, ...calls[0].args])
  assert.equal(calls[1].program, calls[0].program)
  assert.deepEqual(optionsOf(calls[1].args.slice(1)).files, files)
})

test('both ways side by side: the same tests, cases, whole-file failures, verdict and code', { timeout: 120_000 }, async (t) => {
  const folder = folderOf(t, {
    'pass.test.mjs': `${T}test('passes', () => {})\n`,
    'fail.test.mjs': `${T}import assert from 'node:assert'\ntest('fine', () => {})\ntest('wrong', () => assert.equal(1, 2))\n`,
    'load.test.mjs': 'this is not javascript (\n',
    'none.test.mjs': 'export {}\n',
    // As test/testEvents.test.mjs's: a test that ran first, so node has sent that the file began before its process ends.
    'early.test.mjs': `${T}test('a', () => new Promise((done) => setTimeout(done, 300)))\ntest('ends the process', () => { process.exit(0) })\ntest('never', () => {})\n`,
    'late.test.mjs': `${T}test('passes, then throws', () => { setTimeout(() => { throw new Error('too late') }, 10) })\n`,
    // A test over the run's time limit (timeoutMs below): it fails both ways, so the limit reaches the files' tests both ways.
    'slow.test.mjs': `${T}test('waits too long', () => new Promise((done) => setTimeout(done, 6000)))\n`,
  })
  const files = ['pass', 'fail', 'load', 'none', 'early', 'late', 'slow'].map((name) => join(folder, `${name}.test.mjs`).replace(/\\/g, '/'))
  const both = []
  for (const ordered of [false, true]) {
    const out = sink()
    const eventsFile = join(folder, `events-${ordered}.jsonl`)
    const code = await runTests({ files, cores: 4, start: realStart(), env: {}, cwd: folder, out: out.stream, err: out.stream, eventsFile, timeoutMs: 2000, ordered })
    const lines = readFileSync(eventsFile, 'utf8')
    const run = readRun(lines)
    const verdict = gateVerdict(out.seen.text, 'board', code)
    both.push({
      code, ended: run.ended, tests: run.tests, cases: run.cases.map((one) => one.join(' > ')).sort(), fileFailed: run.fileFailed,
      whole: ownFailures(lines).map(({ file, why }) => `${basename(file)} ${why}`).sort(),
      ok: verdict.ok, why: verdict.why, failing: (verdict.files ?? []).map((file) => basename(file)).sort(),
    })
  }
  assert.deepEqual(both[1], both[0])
  // And it is a real comparison: the run failed, for the reasons made up above.
  assert.equal(both[0].code, 1)
  assert.deepEqual(both[0].whole, ['early.test.mjs early', 'late.test.mjs late', 'none.test.mjs none'])
  assert.deepEqual(both[0].cases, ['waits too long', 'wrong'])
  assert.equal(both[0].ok, false)
})

test('the files start in the order given: node --test sorts them', { timeout: 60_000 }, async (t) => {
  const folder = folderOf(t, Object.fromEntries(['a', 'b', 'c'].map((name) => [`${name}.test.mjs`, `${T}test('${name}', () => {})\n`])))
  const given = ['c', 'a', 'b'].map((name) => join(folder, `${name}.test.mjs`).replace(/\\/g, '/'))
  const starts = []
  for (const ordered of [false, true]) {
    const eventsFile = join(folder, `events-${ordered}.jsonl`)
    const code = await runTests({ files: given, cores: 2, start: realStart(), env: {}, cwd: folder, out: sink().stream, err: sink().stream, eventsFile, ordered })
    assert.equal(code, 0)
    starts.push(startedFiles(readFileSync(eventsFile, 'utf8')).map((file) => basename(file)))
  }
  assert.deepEqual(starts, [['a.test.mjs', 'b.test.mjs', 'c.test.mjs'], ['c.test.mjs', 'a.test.mjs', 'b.test.mjs']])
})

// Two files that each wait for the other: they pass only when both run at once. Mutant (the mutants found it untested): the runner without the
// concurrency it is given (run() then takes one file at a time, and node --test's 2 at once would not hold).
// Each goes on as soon as the other's mark is there (B1716's go-live, 2026-12-06: under a gate's load a node start can take seconds; it waited
// 10 s). Only one that runs alone gives up, after MEET_LIMIT_MS, with the same "ran alone" as before.
const MEET_LIMIT_MS = 60_000
test('the files run as many at once as runTests gives, both ways', { timeout: 180_000 }, async (t) => {
  const folder = folderOf(t, {})
  const mark = (name) => JSON.stringify(join(folder, `${name}.mark`))
  const meets = (me, other) => `${T}import { existsSync, writeFileSync } from 'node:fs'\ntest('meets ${other}', async () => {\n  writeFileSync(${mark(me)}, '')\n  const until = Date.now() + ${MEET_LIMIT_MS}\n  while (!existsSync(${mark(other)}) && Date.now() < until) await new Promise((done) => setTimeout(done, 100))\n  if (!existsSync(${mark(other)})) throw new Error('ran alone')\n})\n`
  writeFileSync(join(folder, 'x.test.mjs'), meets('x', 'y'))
  writeFileSync(join(folder, 'y.test.mjs'), meets('y', 'x'))
  const files = ['x', 'y'].map((name) => join(folder, `${name}.test.mjs`).replace(/\\/g, '/'))
  for (const ordered of [false, true]) {
    for (const name of ['x', 'y']) rmSync(join(folder, `${name}.mark`), { force: true })
    const out = sink()
    const code = await runTests({ files, cores: 4, start: realStart(), env: {}, cwd: folder, out: out.stream, err: out.stream, eventsFile: join(folder, `e-${ordered}.jsonl`), ordered })
    // The failed cases and their errors, not the whole run: its summary's "cancelled 0" reads as a time limit to tools/pieces.mjs.
    assert.equal(code, 0, `ordered ${ordered}: ${out.seen.text.split('\n').filter((line) => /^\s*(?:✖ |Error)/.test(line)).join(' | ')}`)
  }
})

test('a run of no files, or of a file that is not there, is never green', { timeout: 60_000 }, async (t) => {
  const folder = folderOf(t, {})
  const out = sink()
  assert.equal(await runTests({ files: [], cores: 2, start: realStart(), env: {}, cwd: folder, out: out.stream, err: out.stream, eventsFile: join(folder, 'e1.jsonl'), ordered: true }), 1)
  assert.match(out.seen.text, /tools\/orderedRun\.mjs: no test files: a run of none is never green/)
  const missing = join(folder, 'missing.test.mjs').replace(/\\/g, '/')
  const code = await runTests({ files: [missing], cores: 2, start: realStart(), env: {}, cwd: folder, out: sink().stream, err: sink().stream, eventsFile: join(folder, 'e2.jsonl'), ordered: true })
  assert.equal(code, 1)
})

// The hanging file's process is known by a connection of its own to this test, not by its pid (B1716's go-live, 2026-12-06: under a gate's load
// its pid still answered 5 s after the stop; Windows ends a stopped process only once its threads get to run, and may give its pid to another).
// The connection closes when that very process ends, and only then. The run's clock stands still until the file is connected, so the stall
// (3 s awake without output) always comes after it, however slowly the file starts; a file that never connects lets it go on after
// CONNECT_LIMIT_MS, and that is red. A process that stays behind keeps it open: after CLOSE_LIMIT_MS that is red, and t.after ends what is left.
const CONNECT_LIMIT_MS = 60_000
const CLOSE_LIMIT_MS = 30_000
const LEFT_END_MS = 10_000
test('a run that stalls is stopped with its files\' processes: none stays behind', { timeout: 180_000 }, async (t) => {
  const server = createServer()
  let runner = null
  let socket = null
  let pid = null
  let connectedAt = null
  let closedAt = null
  let giveUp = null
  // Before the folder's own clean-up: node runs a test's after hooks in their order and skips the rest after one that throws, and a folder a
  // live process works in cannot be removed (EPERM). So what a run left behind is ended first: the runner's whole tree while node has not seen
  // it end (its handle keeps the pid its own), the hanging file by the pid it sent while its connection is open (the connection's own); then the
  // runner's end is awaited. Without this, the proof's mutant that stops nothing failed by its assertion and then held the file open (2026-12-06).
  t.after(async () => {
    clearTimeout(giveUp)
    const left = runner !== null && runner.exitCode === null && runner.signalCode === null
    const runnerEnded = left ? new Promise((resolve) => runner.once('exit', resolve)) : null
    if (left) stopTree(runner)
    if (closedAt === null && Number.isInteger(pid)) {
      try {
        process.kill(pid)
      } catch {
        // gone after all
      }
    }
    if (runnerEnded !== null) {
      let wait
      await Promise.race([runnerEnded, new Promise((resolve) => { wait = setTimeout(resolve, LEFT_END_MS) })])
      clearTimeout(wait)
    }
    socket?.destroy()
    server.close()
  })
  const folder = folderOf(t, {})
  const closed = new Promise((resolve) => {
    server.once('connection', (one) => {
      socket = one
      one.setEncoding('utf8')
      one.on('data', (text) => { pid = Number(text) })
      one.on('error', () => {})
      one.on('close', () => {
        closedAt = Date.now()
        resolve()
      })
      connectedAt ??= Date.now()
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  giveUp = setTimeout(() => { connectedAt ??= Date.now() }, CONNECT_LIMIT_MS)
  // Still until connected, then on with the real clock from where it stood (no jump, so the awake clock never takes it for a sleep).
  const stood = Date.now()
  const now = () => (connectedAt === null ? stood : stood + Date.now() - connectedAt)
  const { port } = server.address()
  writeFileSync(join(folder, 'hang.test.mjs'), `${T}import { connect } from 'node:net'\nglobalThis.kept = connect(${port}, '127.0.0.1', () => globalThis.kept.write(String(process.pid)))\ntest('hangs', () => new Promise(() => {}))\n`)
  const out = sink()
  const code = await runTests({
    files: [join(folder, 'hang.test.mjs').replace(/\\/g, '/')], cores: 2, start: (...words) => (runner = realStart()(...words)), env: {}, cwd: folder,
    out: out.stream, err: out.stream,
    eventsFile: join(folder, 'e.jsonl'), stallMs: 3000, watchMs: 500, now, ordered: true,
  })
  const ended = Date.now()
  assert.equal(code, 1)
  assert.match(out.seen.text, /hang\.test\.mjs/)
  assert.notEqual(socket, null, `the hanging file never connected (the run's clock went on after ${CONNECT_LIMIT_MS / 1000} s)`)
  let limit
  await Promise.race([closed, new Promise((resolve) => { limit = setTimeout(resolve, CLOSE_LIMIT_MS) })])
  clearTimeout(limit)
  assert.notEqual(closedAt, null, `the hanging file's process ${pid} stayed behind: its connection was still open ${CLOSE_LIMIT_MS / 1000} s after the run ended`)
  t.diagnostic(`the hanging file's process ended ${closedAt - ended} ms after the run ended (less than 0: before)`)
})

// Mutant: the runner giving every reporter its default export, so the list never reaches tools/openFilesReporter.mjs.
test('a reporter module that exports listedReporter gets the run\'s files, in their order; any other gets its default export', { timeout: 60_000 }, async (t) => {
  const folder = folderOf(t, {
    'b.test.mjs': `${T}test('b', () => {})\n`,
    'a.test.mjs': `${T}test('a', () => {})\n`,
    'listed.mjs': "export default async function * (source) { for await (const _ of source); yield 'default\\n' }\nexport const listedReporter = (files) => async function * (source) { for await (const _ of source); yield `${JSON.stringify(files)}\\n` }\n",
    'plain.mjs': "export default async function * (source) { for await (const _ of source); yield 'default\\n' }\n",
  })
  const files = ['b', 'a'].map((name) => join(folder, `${name}.test.mjs`).replace(/\\/g, '/'))
  const [listed, plain] = ['listed', 'plain'].map((name) => join(folder, `${name}.out`))
  const words = ['--test-reporter=spec', '--test-reporter-destination=stdout', `--test-reporter=${join(folder, 'listed.mjs')}`, `--test-reporter-destination=${listed}`,
    `--test-reporter=${join(folder, 'plain.mjs')}`, `--test-reporter-destination=${plain}`, ...files]
  const code = await new Promise((done) => realStart()(process.execPath, [ORDERED_RUN, ...words], { windowsHide: true, stdio: 'ignore' }).on('exit', done))
  assert.equal(code, 0)
  assert.deepEqual([JSON.parse(readFileSync(listed, 'utf8')), readFileSync(plain, 'utf8')], [files, 'default\n'])
})

// Q2 (the design): node mentions only the files it starts, so a listed file that never started would be green by being left out. Mutants: the
// list not read; a listed file that was seen named too; one that sent no test told twice; the reporter without a list naming any.
test('with the run\'s list, a listed file that node never mentioned is none, once; without the list nothing changes', async () => {
  const [a, b, c] = ['a', 'b', 'c'].map((name) => `C:\\gate\\test\\${name}.test.mjs`)
  const file = (path, tests) => [
    { type: 'test:enqueue', data: { file: path, nesting: 0, name: path, type: 'suite' } },
    ...tests.map((name) => ({ type: 'test:enqueue', data: { file: path, nesting: 1, name, type: 'test' } })),
    { type: 'test:summary', data: { file: path, counts: { tests: tests.length } } },
  ]
  const events = [...file(a, ['one']), ...file(b, []), { type: 'test:summary', data: { counts: { tests: 1 } } }]
  const read = async (reporter) => {
    let text = ''
    for await (const line of reporter(events)) text += line
    return ownFailures(text).map(({ file: one, why }) => `${basename(one)} ${why}`)
  }
  assert.deepEqual(await read(listedReporter([a, b, c])), ['b.test.mjs none', 'c.test.mjs none'])
  assert.deepEqual(await read(openFilesReporter), ['b.test.mjs none'])
  assert.deepEqual(await read(listedReporter([a])), ['b.test.mjs none'])
})
