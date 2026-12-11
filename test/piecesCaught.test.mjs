// B1741: what a pieces job (tools/pieces.mjs) counts as proof. Every case is a real pieces job on a made-up repository with real runs of
// node's test runner (the board's tools/test.mjs, node --test in spec and in tap): a mutant counts as caught only when a case failed by an
// assertion (or by its own named time limit), and a run in which no case ran has no answer.
import '../src/gitEnv.mjs' // first (F125)
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'

import { answerOf, caught, runPieces } from '../tools/pieces.mjs'
import { removeDir } from './tempDir.mjs'

const TEST_TOOL = join(import.meta.dirname, '..', 'tools', 'test.mjs')
// Without anything that the queue, a go-live or a test run around this one may have set.
const CLEAN = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(?:GIT|HEAVY_RUN|GOLIVE|NODE_TEST|TEST)_/i.test(name) && !/^(?:NODE_OPTIONS|FORCE_COLOR)$/i.test(name)))
const HEAD = "import assert from 'node:assert/strict'\nimport { test } from 'node:test'\n"
const FILES = {
  'src/value.mjs': 'export const value = 1\nexport const spare = 1\nexport const names = ["a", "b"]\n',
  'test/value.test.mjs': `${HEAD}import { value } from '../src/value.mjs'\ntest('the value is one', () => { assert.equal(value, 1) })\ntest('another case', () => { assert.ok(true) })\n`,
  // Its cases come from a list in the code, so a change of that list takes them all away.
  'test/list.test.mjs': `${HEAD}import { names } from '../src/value.mjs'\nfor (const name of names) test(\`case \${name}\`, () => { assert.ok(name) })\n`,
  // A case that fails without an assertion (a plain Error), and one that runs into its own limit.
  'test/plain.test.mjs': `${HEAD}import { value } from '../src/value.mjs'\ntest('throws a plain error', () => { if (value !== 1) throw new Error('plain') })\n`,
  // A case whose name ends like a file's path, one skipped and one todo.
  'test/path.test.mjs': `${HEAD}import { value } from '../src/value.mjs'\ntest('reads the value of src/value.mjs', () => { assert.equal(value, 1) })\n`,
  'test/skipped.test.mjs': `${HEAD}test('skipped one', { skip: true }, () => {})\ntest('todo one', { todo: true }, () => {})\n`,
  // A suite and a test with subtests whose only cases are skipped, and a failing todo beside a case that throws a plain Error.
  'test/suite.test.mjs': `${HEAD}import { describe, it } from 'node:test'\ndescribe('a suite', () => { it('only skipped', { skip: true }, () => {}) })\ntest('a parent', async t => { await t.test('only skipped child', { skip: true }, () => {}) })\n`,
  'test/empty.test.mjs': `${HEAD}import { describe, it } from 'node:test'\ndescribe('an empty one', () => {})\nit.skip('s', () => {})\nit.todo('t')\n`,
  'test/todo.test.mjs': `${HEAD}import { value } from '../src/value.mjs'\ntest('todo that asserts', { todo: 'later' }, () => { assert.equal(value, 1) })\ntest('plain case', () => { if (value !== 1) throw new Error('plain') })\ntest('another passing case', () => {})\n`,
  'test/slow.test.mjs': `${HEAD}import { value } from '../src/value.mjs'\ntest('waits for the value', { timeout: 300 }, async () => { if (value !== 1) await new Promise(() => {}) })\n`,
}
const NAMED = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'core.autocrlf=false']
const program = (file, args, more = {}) => new Promise((done) => {
  const child = execFile(file, args, { windowsHide: true, maxBuffer: 1 << 26, encoding: 'utf8', ...more }, (error, stdout, stderr) => done({ status: child.exitCode, signal: child.signalCode, stdout, stderr }))
})
const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'pieces-caught-')))
after(() => removeDir(root))
const MADE = join(root, 'made')
for (const [name, text] of Object.entries(FILES)) {
  mkdirSync(join(MADE, name, '..'), { recursive: true })
  writeFileSync(join(MADE, name), text)
}
for (const args of [['init', '-q', '-b', 'main'], ['add', '.'], ['commit', '-q', '-m', 'made up']]) {
  const ran = await program('git', ['-C', MADE, ...NAMED, ...args], { env: CLEAN })
  assert.equal(ran.status, 0, ran.stderr)
}
let jobs = 0

const START = {
  'tools/test.mjs': args => [TEST_TOOL, ...args],
  'node --test': args => ['--test', '--test-reporter=spec', ...args],
  'node --test, tap': args => ['--test', '--test-reporter=tap', ...args],
}
const CAUGHT = { file: 'src/value.mjs', from: 'value = 1', to: 'value = 2' }
const HARMLESS = { file: 'src/value.mjs', from: 'spare = 1', to: 'spare = 2' }
const TYPO = { file: 'src/value.mjs', from: 'value = 1', to: 'value = = 1' }
const EMPTY = { file: 'src/value.mjs', from: '["a", "b"]', to: '[]' }
const FILE = ['test/value.test.mjs']
const named = name => [`--test-name-pattern=${name}`, 'test/value.test.mjs']

/**
 * One real pieces job with one piece, as the header of pieces.mjs shows it: a piece for a mutant uses caught(). `start` says how the tests
 * start. `plain: true` is the old way (`ok: !got.ok`).
 */
async function play({ start, change, args, control = args, limits, plain = false }) {
  jobs += 1
  const results = join(root, `results-${jobs}`)
  const repo = join(root, `repo-${jobs}`)
  const cloned = await program('git', ['clone', '-q', MADE, repo], { env: CLEAN })
  assert.equal(cloned.status, 0, cloned.stderr)
  const run = async words => answerOf(await program(process.execPath, START[start](words), { cwd: repo, env: { ...CLEAN, NO_COLOR: '1', TEST_STALL_MS: '60000' } }), { limits, cwd: repo })
  const job = await runPieces({
    // B1806: no queue's signal (it names itself as the script): under a plain yield run it could take one.
    folder: repo, results, script: import.meta.filename, say: () => {}, env: {},
    control: () => run(control),
    pieces: [{ name: 'the piece', changes: [change], run: async () => { const got = await run(args); return plain ? { ...got, ok: !got.ok } : caught(got) } }],
  })
  const [piece] = job.pieces
  return { job, piece, state: piece === undefined ? 'nothing ran' : piece.answer ? (piece.ok ? 'caught' : 'not caught') : 'no answer' }
}

describe('what a pieces job counts as proof', { concurrency: 6 }, () => {
  // The 18 cases of the trial (logs/no-tests-trial, 2026-12-01): 9 cases, each started with the board's tool and with node itself.
  const CASES = [
    ['a mutant that its test catches', CAUGHT, FILE, FILE, 'caught'],
    ['a harmless change, the whole file', HARMLESS, FILE, FILE, 'not caught'],
    ['a harmless change, one case by its name', HARMLESS, named('the value is one'), named('the value is one'), 'not caught'],
    ['a harmless change, a name that no case has (the control runs the whole file)', HARMLESS, named('the valeu is one'), FILE, 'no answer'],
    ['a harmless change, a name that no case has, in the control too', HARMLESS, named('the valeu is one'), named('the valeu is one'), 'nothing ran'],
    ['a file that is not there (the control runs the right one)', HARMLESS, ['test/valeu.test.mjs'], FILE, 'no answer'],
    ['a change that takes all cases of a file away', EMPTY, ['test/list.test.mjs'], ['test/list.test.mjs'], 'no proof'],
    ['the same, with a name that its cases have', EMPTY, ['--test-name-pattern=case', 'test/list.test.mjs'], ['--test-name-pattern=case', 'test/list.test.mjs'], 'no proof'],
    ['a change with a typing error, so the test file cannot load', TYPO, FILE, FILE, 'not caught'],
  ]
  for (const start of ['tools/test.mjs', 'node --test']) {
    for (const [what, change, args, control, meant] of CASES) {
      it(`${start}: ${what}: ${meant}`, async () => {
        const got = await play({ start, change, args, control })
        // 'no proof': not caught or without an answer, whichever the reporter makes of it (the trial's "meant"); never caught.
        if (meant === 'no proof') assert.ok(['no answer', 'not caught'].includes(got.state), got.state)
        else assert.equal(got.state, meant, `${got.state}: ${got.piece?.text ?? got.job.control.text}`)
        if (meant === 'nothing ran') assert.equal(got.job.code, 1)
        if (meant === 'caught') {
          assert.match(got.piece.text, /failed assertion in "the value is one": /, 'its words name the case')
          assert.equal(got.job.code, 0)
        }
      })
    }
  }

  it('the old way (ok: !got.ok) counts a typing error and a file without cases as caught: the reason for caught()', async () => {
    assert.equal((await play({ start: 'node --test', change: TYPO, args: FILE, plain: true })).state, 'caught')
    assert.equal((await play({ start: 'tools/test.mjs', change: EMPTY, args: ['test/list.test.mjs'], plain: true })).state, 'caught')
  })

  it('a typing error says which file could not load, and a green run says that no test failed', async () => {
    const typo = await play({ start: 'node --test', change: TYPO, args: FILE })
    assert.match(typo.piece.text, /^not caught: a test file failed whole: test[/\\]value\.test\.mjs/)
    const none = await play({ start: 'node --test', change: HARMLESS, args: FILE })
    assert.match(none.piece.text, /: no test failed$/)
  })

  it('a case that throws a plain Error is not caught: no assertion failed', async () => {
    for (const start of ['tools/test.mjs', 'node --test', 'node --test, tap']) {
      const got = await play({ start, change: CAUGHT, args: ['test/plain.test.mjs'] })
      assert.equal(got.state, 'not caught', start)
      assert.match(got.piece.text, /no case failed by an assertion/, start)
    }
  })

  it('a case that ran into its own named limit is caught, and its words name it; one nobody named is no answer', async () => {
    const got = await play({ start: 'node --test', change: CAUGHT, args: ['test/slow.test.mjs'], limits: ['waits for the value'] })
    assert.equal(got.state, 'caught')
    assert.equal(got.piece.limit, true)
    assert.match(got.piece.text, /waits for the value/)
    const unnamed = await play({ start: 'node --test', change: CAUGHT, args: ['test/slow.test.mjs'] })
    assert.equal(unnamed.state, 'no answer')
  })

  it("in node's tap reporter: a catch names the case, a green run needs a case, a name that no case has is no answer", async () => {
    const start = 'node --test, tap'
    const hit = await play({ start, change: CAUGHT, args: FILE })
    assert.equal(hit.state, 'caught')
    assert.match(hit.piece.text, /failed assertion in "the value is one": /)
    assert.equal((await play({ start, change: HARMLESS, args: FILE })).state, 'not caught')
    assert.equal((await play({ start, change: HARMLESS, args: named('the valeu is one'), control: FILE })).state, 'no answer')
    assert.notEqual((await play({ start, change: TYPO, args: FILE })).state, 'caught')
  })

  it("the header's example of a piece for a mutant uses caught(), and says why `!got.ok` is not enough", () => {
    const header = readFileSync(join(import.meta.dirname, '..', 'tools', 'pieces.mjs'), 'utf8').split("import '../src/gitEnv.mjs'")[0]
    assert.match(header, /run: \(\) => caught\(tests\(\)\)/)
    assert.doesNotMatch(header, /ok: !got\.ok \}/)
    assert.match(header, /never `ok: !got\.ok`/)
  })

  it("a case whose name ends like a file's path is a case, green and caught", async () => {
    const file = ['test/path.test.mjs']
    for (const start of Object.keys(START)) {
      const hit = await play({ start, change: CAUGHT, args: file })
      assert.match(hit.piece.text, /failed assertion in "reads the value of src\/value\.mjs"/, start)
      assert.equal((await play({ start, change: HARMLESS, args: file })).state, 'not caught', start)
    }
  })

  it('a skipped case and a todo case are no case: a run with only those has no answer, in every reporter', async () => {
    for (const start of Object.keys(START)) assert.equal((await play({ start, change: HARMLESS, args: ['test/skipped.test.mjs'], control: FILE })).state, 'no answer', start)
  })

  it('a suite whose only case is skipped has no case: no answer, in every reporter', async () => {
    for (const start of Object.keys(START)) assert.equal((await play({ start, change: HARMLESS, args: ['test/suite.test.mjs'], control: FILE })).state, 'no answer', start)
  })

  it('a todo case that fails by an assertion is no catch: with a plain-Error case beside it the mutant is not caught', async () => {
    for (const start of ['tools/test.mjs', 'node --test', 'node --test, tap']) {
      const got = await play({ start, change: CAUGHT, args: ['test/todo.test.mjs'] })
      assert.notEqual(got.state, 'caught', `${start}: ${got.piece?.text}`)
    }
    const spec = await play({ start: 'node --test', change: CAUGHT, args: ['test/todo.test.mjs'] })
    assert.equal(spec.state, 'not caught')
    assert.match(spec.piece.text, /no case failed by an assertion/)
  })

  it('with tools/test.mjs a file whose cases are all gone is named in the words, with its reason', async () => {
    const got = await play({ start: 'tools/test.mjs', change: EMPTY, args: ['test/list.test.mjs'] })
    assert.equal(got.state, 'not caught')
    assert.match(got.piece.text, /a test file failed whole: .*list\.test\.mjs \(.+\)/)
  })

  it('B1768: a failing case whose name holds a bracket, a space and a hash is caught and named whole; a failing todo with a reason is not', () => {
    const run = text => caught(answerOf({ status: 1, stdout: text, stderr: '' }))
    const failing = (mark, name) => `✖ failing tests:\n\ntest at test\\a.test.mjs:1:1\n${mark} ${name} (0.5ms)\n  AssertionError [ERR_ASSERTION]: no\n  { code: 'ERR_ASSERTION' }\n`
    const summary = '✖ reads f(x) # twice (0.5ms)\nℹ tests 1\nℹ pass 0\nℹ fail 1\n'
    const hit = run(summary + failing('✖', 'reads f(x) # twice'))
    assert.equal(hit.ok, true)
    assert.match(hit.text, /failed assertion in "reads f\(x\) # twice": /)
    assert.equal(run(summary + failing('⚠', 'later one (todo) # reason')).ok, false)
  })

  it('B1768: tap: the last case is caught by its assertion, nested too; a time limit in its block stays no answer', () => {
    const fail = (indent, n, name, text = '') => `${indent}not ok ${n} - ${name}\n${indent}  ---\n${indent}  error: 'no'\n${indent}  code: 'ERR_ASSERTION'\n${text}${indent}  ...`
    const tail = '1..1\n# tests 1\n# pass 0\n# fail 1\n# cancelled 0\n'
    const run = body => caught(answerOf({ status: 1, stdout: `TAP version 13\n${body}\n${tail}`, stderr: '' }))
    assert.match(run(fail('', 1, 'one')).text, /failed assertion in "one"/)
    assert.match(run(`# Subtest: s\n${fail('    ', 1, 'inner')}\n    1..1\nnot ok 1 - s\n  ---\n  type: 'suite'\n  ...`).text, /failed assertion in "inner"/)
    assert.equal(run(fail('', 1, 'one', '  # cancelled by the test\n')).answer, false)
  })

  it('B1768: tap: a parent that only says its subtest failed is no failure of its own; a subtest\'s plan line does not cut a case', () => {
    const run = body => caught(answerOf({ status: 1, stdout: `TAP version 13\n${body}\n1..1\n# tests 1\n# pass 0\n# fail 1\n# cancelled 0\n`, stderr: '' }))
    const nested = error => `# Subtest: s\n    not ok 1 - inner\n      ---\n      error: '${error}'\n      code: 'ERR_ASSERTION'\n      ...\n    1..1\nnot ok 1 - s\n  ---\n  type: 'suite'\n  failureType: 'subtestsFailed'\n  error: '1 subtest failed'\n  ...`
    assert.equal(run(nested('timed out')).answer, false)
    assert.match(run(nested('no')).text, /failed assertion in "inner"/)
    const planned = "not ok 1 - one\n  ---\n  error: 'no'\n    1..1\n  code: 'ERR_ASSERTION'\n  ..."
    assert.match(run(planned).text, /failed assertion in "one"/)
  })

  it('B1768: an empty describe() beside only a skipped and a todo case is "no case ran", in every reporter', async () => {
    for (const start of Object.keys(START)) {
      const got = await play({ start, change: HARMLESS, args: ['test/empty.test.mjs'], control: FILE })
      assert.equal(got.state, 'no answer', start)
      assert.match(got.piece.text, /no case ran/, start)
      assert.equal((await play({ start, change: HARMLESS, args: ['test/empty.test.mjs', 'test/value.test.mjs'], control: FILE })).state, 'not caught', start)
    }
  })

  it('caught() refuses a promise, and what is no whole answer stays a whole no-answer', async () => {
    assert.throws(() => caught(Promise.resolve({ answer: true, ok: false, text: 'x', limit: false })), /caught\(await tests\(\)\)/)
    for (const odd of [undefined, null, {}, { answer: true }, { answer: true, ok: false }, 'text']) assert.deepEqual(caught(odd), { answer: false, ok: false, text: 'it gave no answer', limit: false })
    assert.equal(caught(await Promise.resolve({ answer: true, ok: false, text: 'x', limit: false, by: '"a": it broke' })).ok, true)
  })

  it('caught() never makes an answer: a run without one stays without one, and a green run is not caught', () => {
    const none = { answer: false, ok: false, text: 'it was stopped', limit: false }
    assert.deepEqual(caught(none), none)
    assert.equal(caught({ answer: true, ok: true, text: 'green', limit: false }).ok, false)
    assert.equal(caught({ answer: true, ok: false, text: 'the summary says fail 1', limit: false, by: undefined, files: [] }).ok, false)
    assert.equal(caught({ answer: true, ok: false, text: 'the summary says fail 1', limit: false, by: '"a": it broke' }).ok, true)
    assert.equal(caught({ answer: true, ok: false, text: 'caught by a time limit: a', limit: true }).ok, true)
  })

  it("answerOf: a green run in which no case ran is no answer, in both reporters; a file's own line is no case, a case of any other name is", () => {
    const run = stdout => answerOf({ status: 0, signal: null, stdout, stderr: '' })
    const spec = lines => `${lines}\nℹ tests 1\nℹ pass 1\nℹ fail 0\n`
    assert.equal(run(spec('✔ test/value.test.mjs (50.5ms)')).answer, false)
    assert.equal(run(spec('✔ test/value.test.mjs (50.5ms)')).text, 'no case ran')
    // A path with a space in it is known as a file by being one, in the folder the tests ran in.
    const spaced = join(root, 'a b', 'value.test.mjs')
    mkdirSync(join(root, 'a b'), { recursive: true })
    writeFileSync(spaced, '')
    assert.equal(answerOf({ status: 0, signal: null, stdout: spec('✔ a b/value.test.mjs (50.5ms)'), stderr: '' }, { cwd: root }).answer, false)
    assert.equal(answerOf({ status: 0, signal: null, stdout: spec('✔ a b/value.test.mjs (50.5ms)'), stderr: '' }).answer, true, 'not a file where the run did not happen')
    assert.equal(run(spec('✔ some.file.mjs (5ms)')).answer, false)
    assert.equal(run(spec('✔ the value is one (0.5ms)')).ok, true)
    assert.equal(run(spec('✔ parses a.mjs files (0.5ms)')).ok, true)
    // A case whose name only ends like a file's path is a case; a skipped or todo case is none, in both reporters.
    assert.equal(run(spec('✔ reads the value of src/stepStatus.mjs (0.5ms)')).ok, true)
    assert.equal(run(spec('✔ todo one (0.5ms) # TODO')).answer, false)
    assert.equal(run(spec('﹣ skipped one (0ms) # SKIP')).answer, false)
    assert.equal(run(spec('✔ todo with a reason (0.5ms) # later because')).answer, false)
    assert.equal(run(spec('▶ a suite\n  ﹣ only skipped (0ms) # SKIP\n✔ a suite (1ms)')).answer, false)
    assert.equal(run(spec('▶ a suite\n  ✔ its case (0ms)\n✔ a suite (1ms)')).ok, true)
    const tap = lines => `TAP version 13\n${lines}\n1..1\n# tests 1\n# pass 1\n# fail 0\n`
    assert.equal(run(tap('# Subtest: a.test.mjs\nok 1 - a.test.mjs')).answer, false)
    assert.equal(run(tap('# Subtest: one\nok 1 - one')).ok, true)
    assert.equal(run(tap('# Subtest: one\nok 1 - one # SKIP')).answer, false)
    assert.equal(run(tap('# Subtest: one\nok 1 - one # TODO later')).answer, false)
    assert.equal(run(tap('# Subtest: a suite\n    # Subtest: only skipped\n    ok 1 - only skipped # SKIP\nok 1 - a suite\n  ---\n  type: \'suite\'\n  ...')).answer, false)
    assert.equal(run(tap('# Subtest: a suite\n    # Subtest: its case\n    ok 1 - its case\nok 1 - a suite\n  ---\n  type: \'suite\'\n  ...')).ok, true)
  })
})
