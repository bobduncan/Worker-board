// The failed cases of a test run, from its own reporter's lines (tools/openFilesReporter.mjs, src/testEvents.mjs): each with the names
// of the groups around it, whether the run ended by itself, and how many tests it ran. The real runs are node --test's own.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, rmdirSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { nextStep, runResult } from '../src/compareWithMain.mjs'
import { gateVerdict } from '../src/landing.mjs'
import { endings, ownFailures, readRun } from '../src/testEvents.mjs'
import openFilesReporter, { leavesCasesOut } from '../tools/openFilesReporter.mjs'
import { fileTimes, openFiles } from '../tools/test.mjs'

const REPORTER = new URL('../tools/openFilesReporter.mjs', import.meta.url).href

/** Runs `files` (name → text; only those in `tests`) for real through the reporter, in a folder of their own: `{ text, status, out }`, the reporter's lines and what it printed. `options` are more options of node, `more` more of its environment. */
function play(files, tests = Object.keys(files), options = [], more = {}) {
  const dir = mkdtempSync(join(os.tmpdir(), 'test-events-'))
  try {
    mkdirSync(join(dir, 'test'))
    for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, 'test', name), text)
    const { NODE_TEST_CONTEXT: _context, ...env } = process.env
    const ran = spawnSync(process.execPath, ['--test', `--test-reporter=${REPORTER}`, '--test-reporter-destination=events.jsonl', ...options, ...tests.map(name => `test/${name}`)], { cwd: dir, encoding: 'utf8', windowsHide: true, env: { ...env, ...more }, timeout: 60_000 })
    return { status: ran.status, text: readFileSync(join(dir, 'events.jsonl'), 'utf8'), out: ran.stdout }
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
}
/**
 * What the reporter writes for made-up `events`, in a node process of its own: it goes by the options of the process it is in, and this file may be
 * run with a filter, which would turn `none` off in it.
 */
function written(events) {
  const { NODE_TEST_CONTEXT: _context, ...env } = process.env
  const script = `import reporter from ${JSON.stringify(REPORTER)}\nfor await (const line of reporter(${JSON.stringify(events)})) process.stdout.write(line)\n`
  const ran = spawnSync(process.execPath, ['--input-type=module', '--eval', script], { encoding: 'utf8', windowsHide: true, env, timeout: 60_000 })
  assert.equal(ran.status, 0, ran.stderr)
  return ran.stdout
}
/** The files that failed as a whole by the reporter's lines, each with why, in order of their names. */
const named = lines => ownFailures(lines).map(one => `${one.file.split(/[\\/]/).at(-1)} ${one.why}`).sort()
const HEAD = "import assert from 'node:assert'\nimport test, { before, describe, it } from 'node:test'\nconst bad = () => assert.equal(1, 2)\n"

// Mutants: the group's name left out, the groups of a sibling kept, a parent or group that failed for its case named, a
// todo named, a failed hook or a case it cancelled left out, the count of one file's own summary, a case twice named once.
test('the real run: a failed case has its full name, also the same name in two groups, in a test in a test and beside another file; a group that failed for its case, a todo and a pass are none, a failed hook and what it cancelled are', () => {
  const { status, text } = play({
    'a.test.mjs': `${HEAD}${[
      "describe('group one', () => { it('same name', bad); it('passes', () => {}) })",
      "describe('group two', () => { describe('inner', () => { it('same name', bad) }); it('after inner', bad) })",
      "test('parent', async t => { await t.test('child', bad) })",
      "test('own failure', async t => { await t.test('child', () => {}); bad() })",
      "test('a todo', { todo: true }, bad)",
      "test('twice', bad)",
      "test('twice', bad)",
      "describe('hooked', () => { before(() => { throw new Error('hook') }); it('never ran', () => {}) })",
      '',
    ].join('\n')}`,
    'b.test.mjs': `${HEAD}describe('group b', () => { it('same name', bad) })\n`,
  })
  assert.equal(status, 1)
  const a = [
    ['group one', 'same name'], ['group two', 'inner', 'same name'], ['group two', 'after inner'], ['parent', 'child'], ['own failure'],
    ['twice'], ['twice'], ['hooked', 'never ran'], ['hooked'],
  ]
  const run = readRun(text, 'test/a.test.mjs')
  assert.deepEqual(run.cases, [...a, ['group b', 'same name']], 'every failed case of the run')
  assert.deepEqual(run.late, run.cases.map(one => one.at(-1) === 'never ran'), 'cancelled, as its hook failed')
  assert.deepEqual([run.ended, run.fileFailed, run.elsewhere], [true, false, true], 'another file failed too')
  // Alone, the run has no other file; a file is known by the end of its path.
  const alone = play({ 'b.test.mjs': `${HEAD}describe('group b', () => { it('same name', bad) })\n` }).text
  for (const name of ['test/b.test.mjs', String.raw`test\b.test.mjs`, './TEST/b.test.mjs', 'b.test.mjs']) assert.equal(readRun(alone, name).elsewhere, false, name)
  for (const name of ['other/b.test.mjs', 'test/a.test.mjs', 'xb.test.mjs', 'est/b.test.mjs']) assert.equal(readRun(alone, name).elsewhere, true, name)
  assert.equal(readRun(text).elsewhere, false, 'without a file: none is another')
  // The whole run's count, not one file's: 12 tests in a, 1 in b.
  assert.equal(run.tests, 13)
  assert.equal(text.split('\n').filter(line => line.includes('"at":"summary"')).length, 1)
  // The readers of the other lines still read them: no file is open, and each has its time.
  assert.deepEqual(openFiles(text), [])
  assert.equal(fileTimes(text).length, 2)
})

// node --test gives these events file by file today, so no real run mixes them. Mutant: one list of groups for all files.
test('the groups are kept apart per file, also when the events of two files come mixed', async () => {
  const [a, b] = ['C:\\gate\\test\\a.test.mjs', 'C:\\gate\\test\\b.test.mjs']
  const start = (file, nesting, name) => ({ type: 'test:start', data: { file, nesting, name } })
  const fail = (file, name) => ({ type: 'test:fail', data: { file, nesting: 1, name, details: { error: { failureType: 'testCodeFailure' } } } })
  const events = [start(a, 0, 'group a'), start(b, 0, 'group b'), start(a, 1, 'case'), fail(a, 'case'), start(b, 1, 'case'), fail(b, 'case')]
  let text = ''
  for await (const line of openFilesReporter(events)) text += line
  assert.deepEqual(readRun(text).cases, [['group a', 'case'], ['group b', 'case']])
})

// Mutants: the file's own failure named as a case, or left out; a green run not ended.
test('the real run: a file that cannot be loaded, and one whose process ends early, fail as the file itself, never as a case; a green run ended, with no case', () => {
  const load = readRun(play({ 'load.test.mjs': "import './gone.mjs'\n" }).text, 'test/load.test.mjs')
  assert.deepEqual([load.ended, load.fileFailed, load.cases], [true, true, []])
  assert.deepEqual(ownFailures(play({ 'load.test.mjs': "import './gone.mjs'\n" }).text), [], "node's own list has it")
  assert.deepEqual([ownFailures(''), ownFailures(undefined), ownFailures('{"at":"fa\nnull\n7\n')], [[], [], []])
  const crash = play({ 'crash.test.mjs': `${HEAD}test('fails first', bad)\ntest('then the process ends', () => { process.exit(3) })\ntest('never runs', () => {})\n` })
  const crashed = readRun(crash.text, 'test/crash.test.mjs')
  assert.deepEqual([crash.status, crashed.ended, crashed.fileFailed], [1, true, true])
  assert.equal(crash.text.split('\n').filter(line => line.includes('"case":null')).length, 1, 'told once, though node may say it too')
  assert.equal(crashed.cases.some(one => one.at(-1).endsWith('crash.test.mjs')), false)
  const green = play({ 'green.test.mjs': `${HEAD}test('passes', () => {})\n` })
  assert.deepEqual([green.status, readRun(green.text, 'test/green.test.mjs')], [0, { ended: true, tests: 1, cases: [], late: [], fileFailed: false, elsewhere: false }])
})

// The core review: once a case has failed, node sends no failure of the file itself, whatever becomes of its process. On Windows a kill and
// process.exit(1) end with the same code as a failed test, and process.exit(0) with none at all; only the file's own summary tells them
// apart. Mutants: each of the three rules left out (late words, exit code, no summary), each of the two late words, the missing summary
// looked at for each file's end or in a run with a file without tests, a test that began known only by its start, the file told twice.
test('the real run: an error after its test, after all tests, and a process that ends early or with another code are the file\'s own failure, also after a case that had failed before; a plain failed case is not', () => {
  const OLD = `${HEAD}const wait = ms => new Promise(done => setTimeout(done, ms))\ntest('old', bad)\n`
  const ends = how => `${OLD}test('b', async () => { await wait(300); ${how} })\ntest('c', () => {})\n`
  for (const [name, text, failed, why] of [
    ['a plain failure', `${OLD}test('b', () => {})\n`, false],
    ['a timer that throws', `${OLD}test('b', () => { setTimeout(() => { throw new Error('late') }, 20) })\ntest('c', () => wait(300))\n`, true, 'late'],
    ['a throw after all tests', `${OLD}setTimeout(() => { throw new Error('after all') }, 300)\n`, true, 'late'],
    ['exit 3', ends('process.exit(3)'), true, 'end'],
    ['exit 1', ends('process.exit(1)'), true, 'early'],
    ['exit 0', ends('process.exit(0)'), true, 'early'],
    ['a kill', ends("process.kill(process.pid, 'SIGKILL')"), true, 'early'],
    ['another code after its summary', `${OLD}process.on('exit', () => process.reallyExit(5))\n`, true, 'end'],
  ]) {
    const { text: lines } = play({ 'x.test.mjs': text })
    const run = readRun(lines, 'test/x.test.mjs')
    assert.deepEqual([run.ended, run.cases, run.fileFailed, run.elsewhere], [true, [['old']], failed, false], `${name}: ${lines}`)
    assert.equal(lines.split('\n').filter(line => line.includes('"case":null')).length, failed ? 1 : 0, `${name}, once: ${lines}`)
    // F117: and why, which tools/test.mjs says. Mutants: no reason, another one, a failure node told itself (below) has one.
    assert.deepEqual(ownFailures(lines).map(one => one.why), failed ? [why] : [], name)
  }
  // Several files at once, as in a main run: one ends early after its tests passed, one fails, one only passes, and the others send no test (an
  // empty file, one whose tests a condition leaves out, one with empty groups, and one with a skipped group, whose cases node never sees; F117:
  // `none`), or skip all of theirs, or have them all todo. Mutants: one with a group is none of them, the kind that test:dequeue says, a skipped or a todo test is no test.
  const many = play({
    'early.test.mjs': `${HEAD}test('a', () => new Promise(done => setTimeout(done, 300)))\ntest('b', () => { process.exit(0) })\ntest('c', () => {})\n`,
    'plain.test.mjs': `${OLD}test('slow', () => wait(600))\n`, 'green.test.mjs': `${HEAD}test('passes', () => {})\n`, 'none.test.mjs': 'export {}\n',
    'left-out.test.mjs': `${HEAD}if (process.env.NO_SUCH_THING) test('never', () => {})\n`,
    'skipped.test.mjs': "import test, { describe, it } from 'node:test'\ntest('one', { skip: 'not here' }, () => {})\ndescribe.skip('two', () => { it('x', () => {}) })\n",
    'todo.test.mjs': `${HEAD}test('one', { todo: true }, bad)\ntest.todo('two')\n`, 'hooked.test.mjs': `${HEAD}describe('g', () => { before(bad); it('never ran', () => {}) })\n`,
    'todo-group.test.mjs': `${HEAD}describe('g', { todo: true }, bad)\n`,
    'group.test.mjs': `${HEAD}describe('empty', () => {})\ndescribe('empty too', () => { describe('in it', () => {}) })\n`, 'skipped-group.test.mjs': `${HEAD}describe.skip('two', () => { it('x', () => {}) })\n`,
  }).text
  assert.deepEqual(named(many), ['early.test.mjs early', 'group.test.mjs none', 'left-out.test.mjs none', 'none.test.mjs none', 'skipped-group.test.mjs none', 'todo-group.test.mjs none'], many)
  // The other readers of a main run's lines (the open files for a stall or a stop, the files' times with P4's list, how far the run is) make the
  // same of them without such a line.
  const rest = many.split('\n').filter(line => !line.includes('"case":null')).join('\n')
  for (const read of [openFiles, fileTimes, endings]) {
    assert.deepEqual(read(many), read(rest), read.name)
    assert.deepEqual(read(many.slice(0, many.length / 2)), read(many.slice(0, many.length / 2).split('\n').filter(line => !line.includes('"case":null')).join('\n')), `${read.name}, half way`)
  }
})

// A signal, which Windows never reports, and what only made-up events can mix. Mutants: the signal not looked at, an exit code of 1 told, words of a
// test's own diagnostic taken for node's.
test('a file that a signal ended has failed itself; an exit code of 1 alone, and a diagnostic with other words, say nothing', () => {
  const file = 'C:\\gate\\test\\x.test.mjs'
  const at = (type, data) => ({ type, data: { file, nesting: 0, ...data } })
  const end = error => at('test:complete', { name: 'test\\x.test.mjs', details: { error: { failureType: 'subtestsFailed', ...error } } })
  const play = (...events) => {
    const text = written([at('test:enqueue', { name: 'old', type: 'test' }), at('test:start', { name: 'old' }), at('test:fail', { name: 'old', details: { error: { failureType: 'testCodeFailure' } } }), at('test:summary', {}), ...events, { type: 'test:summary', data: { counts: { tests: 1 } } }])
    return readRun(text, 'test/x.test.mjs').fileFailed
  }
  assert.equal(play(end({ exitCode: null, signal: 'SIGKILL' })), true)
  assert.equal(play(end({ exitCode: 1, signal: null })), false)
  assert.equal(play(end({})), false)
  assert.equal(play(at('test:diagnostic', { message: 'a test that says: asynchronous activity after the test ended' }), end({ exitCode: 1, signal: null })), false)
})

// F117: in a run that can leave cases out, a file that sends no test says nothing. One rule (leavesCasesOut), by the command line alone. Mutants: each
// option left out of the rule, its value or `_` not looked past, the option alone known with "=", --test-shard taken in, NODE_OPTIONS
// looked at too, the rule not used, or used for `early` as well.
test('the real run: a run that can leave cases out, by each of its options, names no file without tests, only one that ended early; --test-shard and a filter in NODE_OPTIONS do not count', () => {
  const files = {
    'kept.test.mjs': `${HEAD}test('keep', { only: true, tags: ['keep'] }, () => {})\n`,
    'left.test.mjs': `${HEAD}test('other', () => {})\n`,
  }
  for (const options of [
    ['--test-name-pattern=keep'], ['--test-name-pattern', 'keep'], ['--test_name_pattern=keep'], ['--test-skip-pattern=other'], ['--test-only'], ['--experimental-test-tag-filter=keep'],
  ]) {
    const { status, text } = play(files, undefined, options)
    assert.deepEqual([status, text.includes('"test":"keep"'), text.includes('"test":"other"')], [0, true, false], `${options}: it leaves a case out: ${text}`)
    assert.deepEqual([named(text), leavesCasesOut(options)], [[], true], options.join(' '))
  }
  const early = `${HEAD}test('keep', async () => { await new Promise(done => setTimeout(done, 300)); process.exit(0) })\n`
  assert.deepEqual(named(play({ ...files, 'early.test.mjs': early }, undefined, ['--test-name-pattern=keep']).text), ['early.test.mjs early'])
  // --test-shard leaves out whole files, which never start. What it does start counts.
  const two = { 'a-empty.test.mjs': '', 'b-full.test.mjs': `${HEAD}test('one', () => {})\n` }
  const shards = ['1/2', '2/2'].map(shard => play(two, undefined, [`--test-shard=${shard}`]).text)
  assert.deepEqual(shards.map(named), [['a-empty.test.mjs none'], []])
  assert.deepEqual(shards.map(text => [text.includes('a-empty'), text.includes('b-full')]), [[true, false], [false, true]], 'a file it leaves out has no line at all')
  // A filter that is not on the command line leaves cases out too, so a go-live could be green with hardly any test: there the file is named.
  const byEnv = play(files, undefined, [], { NODE_OPTIONS: '--test-name-pattern=keep' }).text
  assert.deepEqual([byEnv.includes('"test":"other"'), named(byEnv)], [false, ['left.test.mjs none']], byEnv)
  for (const options of [[], ['--test'], ['--test-shard=1/2'], ['--test-timeout=5'], ['--test-concurrency', '4'], ['--test-reporter=spec'], ['--test-name-patterns=x'], ['test/--test-only.mjs']]) assert.equal(leavesCasesOut(options), false, options.join(' '))
})

// Mutants: a timeout or a cancelled case not marked, every failed one marked, the mark not read.
test('the real run: a case that timed out is marked late (as is a cancelled one, above); one that failed is not', () => {
  const { text } = play({ 'late.test.mjs': `${HEAD}test('fails', bad)\ntest('times out', { timeout: 40 }, () => new Promise(done => setTimeout(done, 400)))\n` })
  const { cases, late } = readRun(text, 'test/late.test.mjs')
  assert.deepEqual([cases, late], [[['fails'], ['times out']], [false, true]])
})

// The small check: a case that ends on a time limit of its own (TimeoutError, "timed out") is the PC's for gateVerdict, so it is late here too: one rule
// (LOAD_FAILURE). Its `end` line is none of that, as it did get done. Mutants: no rule for the text, only the error itself
// looked at (not its cause), its `end` line marked too.
test('the real run: a case that failed on a time limit of its own is late too, by gateVerdict\'s rule, though its end counts as done; on main it excuses no real failure beside an old one', () => {
  const file = main => ({
    'x.test.mjs': `${HEAD}${[
      "test('old', bad)", main ? "test('X', async () => { await new Promise((_, no) => { const s = AbortSignal.timeout(30); s.addEventListener('abort', () => no(s.reason)) }) })" : "test('X', bad)",
      "test('own words', () => { throw new Error('the page timed out') })", "test('its name says timed out', bad)", '',
    ].join('\n')}`,
  })
  const [onMain, alone] = [true, false].map(main => play(file(main)))
  const run = readRun(onMain.text, 'test/x.test.mjs')
  assert.deepEqual([run.cases, run.late], [[['old'], ['X'], ['own words'], ['its name says timed out']], [false, true, true, false]])
  assert.equal(onMain.text.split('\n').filter(line => line.includes('"at":"end"') && line.includes('"late"')).length, 0)
  assert.equal(endings(onMain.text), 5, 'four tests and the file')
  // As the go-live asks it: both failed for their tests, as 'old' fails in both, and X failed for real only on the change.
  const verdict = gateVerdict('✖ failing tests:\n\ntest at x:1:1\n✖ old (1ms)\n  AssertionError: no\n\nℹ fail 4\n', 'board', 1)
  assert.equal(verdict.cause, 'tests')
  const result = one => runResult({ verdict, events: one.text, file: 'test/x.test.mjs', open: [], changed: [] })
  const asked = nextStep({ alone: result(alone), main: result(onMain) })
  assert.deepEqual([asked.step, asked.why], ['last-try', "on main 'X' only timed out or got cancelled"])
  // One that always ends on its own limit is late in both, so it is still excused.
  assert.equal(nextStep({ alone: result(onMain), main: result(onMain) }).step, 'excused')
})

// A test that never settles normally times out. But node does not wait for one that was made after all tests before it had ended (here by the
// await): it cancels it once nothing else runs. gateVerdict knows none of the words of that, so only the kind of failure tells. Mutant: only
// the text looked at.
test("the real run: a case that never settled and that node cancelled is late too, though its words do not say so; on main it excuses no real failure beside an old one", () => {
  const [onMain, alone] = ['() => new Promise(() => {})', 'bad'].map(body => play({ 'x.test.mjs': `${HEAD}await test('old', bad)\ntest('X', ${body})\n` }))
  const both = { ended: true, tests: 2, cases: [['old'], ['X']], late: [false, false], fileFailed: false, elsewhere: false }
  assert.deepEqual(readRun(onMain.text, 'test/x.test.mjs'), { ...both, late: [false, true] })
  assert.deepEqual(readRun(alone.text, 'test/x.test.mjs'), both)
  // As the log says it: its own words are the tests' failure for gateVerdict, so both runs failed for their tests.
  const verdict = gateVerdict("✖ failing tests:\n\ntest at x:1:1\n✖ X (1ms)\n  'Promise resolution is still pending but the event loop has already resolved'\n\nℹ fail 1\n", 'board', 1)
  assert.equal(verdict.cause, 'tests')
  const result = one => runResult({ verdict, events: one.text, file: 'test/x.test.mjs', open: [], changed: [] })
  const asked = nextStep({ alone: result(alone), main: result(onMain) })
  assert.deepEqual([asked.step, asked.why], ['last-try', "on main 'X' only timed out or got cancelled"])
})

// The core review: node gives a case the file that calls test(). Mutants: the case left out, or its file taken for the test file.
test('the real run: a case that a helper defines counts, and its run failed in another file too', () => {
  const { text } = play({ 'x.test.mjs': `${HEAD}import { shared } from './helper.mjs'\ntest('own', bad)\nshared(bad)\n`, 'helper.mjs': "import test from 'node:test'\nexport const shared = bad => test('from the helper', bad)\n" }, ['x.test.mjs'])
  const run = readRun(text, 'test/x.test.mjs')
  assert.deepEqual([run.cases, run.elsewhere, run.fileFailed], [[['own'], ['from the helper']], true, false])
  // F117: so a file whose tests all come from a helper sends none of its own. Mutant: a helper's test counts for it.
  const only = play({ 'x.test.mjs': "import { shared } from './helper.mjs'\nshared(() => {})\n", 'helper.mjs': "import test from 'node:test'\nexport const shared = body => test('from the helper', body)\n" }, ['x.test.mjs'])
  assert.deepEqual([only.status, named(only.text)], [0, ['x.test.mjs none']], only.text)
})

// F117: what `none` goes by, read in node 24.19.0's own source. A newer node that does any of it another way fails here.
test('node itself, for real: each test is put in its queue as a test, also a skipped or a todo one, and one that waits; each group as a group, and the cases of a skipped one never are', () => {
  const { out } = play({
    'x.test.mjs': `${HEAD}describe('empty', () => {})\ndescribe.skip('skipped group', () => { it('never seen', () => {}) })\ndescribe('group', () => { it('in it', () => {}); it('waits in it', () => {}); describe('inner', () => {}) })
test('skipped', { skip: true }, () => {})\ntest('todo', { todo: true }, () => {})\ntest('plain', () => {})\n`,
    'raw.mjs': "export default async function * raw(source) {\n  for await (const { type, data } of source) if (type === 'test:enqueue') yield `${data.type}: ${data.name}\\n`\n}\n",
  }, ['x.test.mjs'], ['--test-reporter=./test/raw.mjs', '--test-reporter-destination=stdout'])
  const queued = out.trim().split('\n').filter(line => !line.endsWith('x.test.mjs')).sort()
  assert.deepEqual(queued, ['suite: empty', 'suite: group', 'suite: inner', 'suite: skipped group', 'test: in it', 'test: plain', 'test: skipped', 'test: todo', 'test: waits in it'], out)
})

// No real run ends between the two. Mutants: only test:dequeue, or only test:enqueue, says that a test or group began, or
// `none` goes first (also when this file is run with a filter).
test('a file whose process ended after a test or group was only put in the queue, or taken up, ended early, and is not one without tests', () => {
  const file = 'C:\\gate\\test\\x.test.mjs'
  for (const [type, kind] of [['test:enqueue', 'test'], ['test:enqueue', 'suite'], ['test:dequeue', 'test']]) {
    const text = written([
      { type: 'test:dequeue', data: { file, nesting: 0, name: 'test\\x.test.mjs', type: 'test' } }, { type, data: { file, nesting: 0, name: 'a', type: kind } },
      { type: 'test:complete', data: { file, nesting: 0, name: 'test\\x.test.mjs', details: {} } }, { type: 'test:summary', data: { counts: { tests: 1 } } },
    ])
    assert.deepEqual(named(text), ['x.test.mjs early'], `${type} ${kind}`)
  }
})

// The core review, point 3: node gives a file by the path it was started with, and its tests by its real one. Mutants: compared as text, the key
// written in the line, a path that is not there (any more) throws.
test('the real run: in a folder that is reached through a link, a good file is not named, and one that ended early is, by the path that node gives the file', { skip: process.platform !== 'win32' && 'a junction is Windows only' }, () => {
  const dir = mkdtempSync(join(os.tmpdir(), 'test-linked-'))
  const link = join(dir, 'link')
  try {
    mkdirSync(join(dir, 'real', 'test'), { recursive: true })
    writeFileSync(join(dir, 'real', 'test', 'good.test.mjs'), `${HEAD}test('passes', () => {})\n`)
    writeFileSync(join(dir, 'real', 'test', 'early.test.mjs'), `${HEAD}test('a', async () => { await new Promise(done => setTimeout(done, 300)); process.exit(0) })\n`)
    symlinkSync(join(dir, 'real'), link, 'junction')
    const { NODE_TEST_CONTEXT: _context, ...env } = process.env
    for (const [cwd, at] of [[link, 'test'], [dir, 'link/test']]) {
      spawnSync(process.execPath, ['--test', `--test-reporter=${REPORTER}`, `--test-reporter-destination=${join(dir, 'events.jsonl')}`, `${at}/good.test.mjs`, `${at}/early.test.mjs`], { cwd, encoding: 'utf8', windowsHide: true, env, timeout: 60_000 })
      const text = readFileSync(join(dir, 'events.jsonl'), 'utf8')
      assert.deepEqual(ownFailures(text), [{ file: join(link, 'test', 'early.test.mjs'), why: 'early' }], `${at}: ${text}`)
    }
  } finally {
    // The link first, alone, so nothing that is removed is reached through it.
    rmdirSync(link)
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
})

test('node itself, for real: a run again with --test-rerun-failures still takes up the tests that had passed, so their file is never one without tests', () => {
  const dir = mkdtempSync(join(os.tmpdir(), 'test-rerun-'))
  try {
    writeFileSync(join(dir, 'x.test.mjs'), `${HEAD}test('passed', () => {})\n`)
    const { NODE_TEST_CONTEXT: _context, ...env } = process.env
    for (const time of [1, 2]) {
      const ran = spawnSync(process.execPath, ['--test', '--test-rerun-failures=state.json', `--test-reporter=${REPORTER}`, `--test-reporter-destination=events-${time}.jsonl`, 'x.test.mjs'], { cwd: dir, encoding: 'utf8', windowsHide: true, env, timeout: 60_000 })
      const text = readFileSync(join(dir, `events-${time}.jsonl`), 'utf8')
      assert.deepEqual([ran.status, text.includes('"test":"passed"'), named(text)], [0, true, []], `time ${time}: ${text}`)
    }
    assert.notEqual(readFileSync(join(dir, 'state.json'), 'utf8').trim(), '', 'it kept what had passed')
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
})

// A newer node may have another option that leaves cases out, and then leavesCasesOut needs it: look at each new one, then add it here.
test('node itself, for real: it has no option for its tests that nobody has looked at', () => {
  const help = spawnSync(process.execPath, ['--help'], { encoding: 'utf8', windowsHide: true, timeout: 60_000 }).stdout
  const options = [...help.matchAll(/^ {2}(?:-\w+, )?(--(?:experimental-)?test[a-z-]*)/gm)].map(one => one[1]).sort()
  const leaveOut = ['--experimental-test-tag-filter', '--test-name-pattern', '--test-only', '--test-skip-pattern']
  const others = [
    '--experimental-test-coverage', '--experimental-test-isolation', '--experimental-test-module-mocks', '--test', '--test-concurrency', '--test-coverage-branches', '--test-coverage-exclude',
    '--test-coverage-functions', '--test-coverage-include', '--test-coverage-lines', '--test-force-exit', '--test-global-setup', '--test-random-seed', '--test-randomize', '--test-reporter',
    '--test-reporter-destination', '--test-rerun-failures', '--test-shard', '--test-timeout', '--test-update-snapshots',
  ]
  assert.deepEqual(options, [...leaveOut, ...others].sort())
  assert.deepEqual(options.filter(one => leavesCasesOut([one])), leaveOut)
})

// Mutants: a run with no summary counts as ended, a line cut off ends the reading, a count that is no number.
test('a run that did not end by itself has no summary line, so it did not end and has no count, whatever it says; a line cut off by the stop is passed over', () => {
  const fail = JSON.stringify({ at: 'fail', file: String.raw`C:\gate\test\work\x.test.mjs`, case: ['group', 'case'] })
  const none = { ended: false, tests: null, cases: [], late: [], fileFailed: false, elsewhere: false }
  assert.deepEqual(readRun(''), none)
  assert.deepEqual(readRun(undefined), none)
  assert.deepEqual(readRun(`${JSON.stringify({ at: 'start', file: 'x', test: null })}\n${fail}\n{"at":"summary","te`, 'test/work/x.test.mjs'), { ...none, cases: [['group', 'case']], late: [false] })
  assert.deepEqual(readRun(`{"at":"fa\n${fail}\nnull\n7\n{"at":"summary","tests":"3"}\n`, './TEST/work/X.test.mjs'), { ...none, ended: true, cases: [['group', 'case']], late: [false] })
})
