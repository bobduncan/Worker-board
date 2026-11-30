// The failed cases of a test run, from its own reporter's lines (tools/openFilesReporter.mjs, src/testEvents.mjs): each with the names
// of the groups around it, whether the run ended by itself, and how many tests it ran. The real runs are node --test's own.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { readRun } from '../src/testEvents.mjs'
import openFilesReporter from '../tools/openFilesReporter.mjs'
import { fileTimes, openFiles } from '../tools/test.mjs'

const REPORTER = new URL('../tools/openFilesReporter.mjs', import.meta.url).href

/** Runs `files` (name → text) for real through the reporter, in a folder of their own: `{ text, status }`, the reporter's lines. */
function play(files) {
  const dir = mkdtempSync(join(os.tmpdir(), 'test-events-'))
  try {
    mkdirSync(join(dir, 'test'))
    for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, 'test', name), text)
    const { NODE_TEST_CONTEXT: _context, ...env } = process.env
    const ran = spawnSync(process.execPath, ['--test', `--test-reporter=${REPORTER}`, '--test-reporter-destination=events.jsonl', ...Object.keys(files).map(name => `test/${name}`)], { cwd: dir, encoding: 'utf8', windowsHide: true, env })
    return { status: ran.status, text: readFileSync(join(dir, 'events.jsonl'), 'utf8') }
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
}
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
  assert.deepEqual(run.cases, a)
  assert.deepEqual([run.ended, run.fileFailed], [true, false])
  assert.deepEqual(readRun(text, String.raw`test\b.test.mjs`).cases, [['group b', 'same name']])
  assert.deepEqual(readRun(text).cases, [...a, ['group b', 'same name']], 'without a file: all of them')
  assert.deepEqual(readRun(text, 'other/a.test.mjs').cases, [], 'another file of that name')
  assert.deepEqual(readRun(text, 'a.test.mjs').cases, a)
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
  assert.deepEqual([readRun(text, 'test/a.test.mjs').cases, readRun(text, 'test/b.test.mjs').cases], [[['group a', 'case']], [['group b', 'case']]])
})

// Mutants: the file's own failure named as a case, or left out; a green run not ended.
test('the real run: a file that cannot be loaded, and one whose process ends early, fail as the file itself, never as a case; a green run ended, with no case', () => {
  const load = readRun(play({ 'load.test.mjs': "import './gone.mjs'\n" }).text, 'test/load.test.mjs')
  assert.deepEqual([load.ended, load.fileFailed, load.cases], [true, true, []])
  const crash = play({ 'crash.test.mjs': `${HEAD}test('fails first', bad)\ntest('then the process ends', () => { process.exit(3) })\ntest('never runs', () => {})\n` })
  const crashed = readRun(crash.text, 'test/crash.test.mjs')
  assert.deepEqual([crash.status, crashed.ended, crashed.fileFailed], [1, true, true])
  assert.equal(crashed.cases.some(one => one.at(-1).endsWith('crash.test.mjs')), false)
  const green = play({ 'green.test.mjs': `${HEAD}test('passes', () => {})\n` })
  assert.deepEqual([green.status, readRun(green.text, 'test/green.test.mjs')], [0, { ended: true, tests: 1, cases: [], fileFailed: false }])
})

// Mutants: a run with no summary counts as ended, a line cut off ends the reading, a count that is no number.
test('a run that did not end by itself has no summary line, so it did not end and has no count, whatever it says; a line cut off by the stop is passed over', () => {
  const fail = JSON.stringify({ at: 'fail', file: String.raw`C:\gate\test\work\x.test.mjs`, case: ['group', 'case'] })
  const none = { ended: false, tests: null, cases: [], fileFailed: false }
  assert.deepEqual(readRun(''), none)
  assert.deepEqual(readRun(undefined), none)
  assert.deepEqual(readRun(`${JSON.stringify({ at: 'start', file: 'x', test: null })}\n${fail}\n{"at":"summary","te`, 'test/work/x.test.mjs'), { ...none, cases: [['group', 'case']] })
  assert.deepEqual(readRun(`{"at":"fa\n${fail}\nnull\n7\n{"at":"summary","tests":"3"}\n`, './TEST/work/X.test.mjs'), { ...none, ended: true, cases: [['group', 'case']] })
})
