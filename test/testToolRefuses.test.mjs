// B1736: tools/test.mjs gave its whole environment to node's test runner. With a test option in NODE_OPTIONS tests were left out and a
// go-live's check passed without them; with NODE_TEST_CONTEXT set no test ran at all (code 0). Now the tool starts nothing, ends with 2 and
// names the cause. Real runs of the real tool on made-up files; every made-up file has a test that FAILS, so a run that was not refused is
// seen at once (code 1, "fail 1"). Trials of the Advisor: logs/left-out-trial/.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { leftOutBy, nodeOptionWords } from '../tools/test.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const TOOL = join(ROOT, 'tools', 'test.mjs')

const scratch = mkdtempSync(join(os.tmpdir(), 'b1736-'))
process.on('exit', () => rmSync(scratch, { recursive: true, force: true }))
mkdirSync(join(scratch, 'test'))
// a good test and a bad one in one file: left out, the bad one makes the run green
writeFileSync(join(scratch, 'test', 'mixed.test.mjs'), "import { test } from 'node:test'\nimport assert from 'node:assert/strict'\ntest('keep good', () => {})\ntest('other bad', () => assert.equal(1, 2))\n")
writeFileSync(join(scratch, 'test', 'two.test.mjs'), "import { test } from 'node:test'\nimport assert from 'node:assert/strict'\ntest('other bad two', () => assert.equal(1, 2))\n")

/** The real tool, in the scratch folder, with `extra` set over a clean environment (never the run around this one). */
function run(extra, args = ['test/mixed.test.mjs']) {
  const env = {}
  for (const [name, value] of Object.entries(process.env)) {
    if (!/^(NODE_TEST_|NODE_OPTIONS$|GOLIVE_EVENTS$|HEAVY_RUN_)/i.test(name)) env[name] = value
  }
  const done = spawnSync(process.execPath, [TOOL, ...args], { cwd: scratch, env: { ...env, ...extra }, encoding: 'utf8', windowsHide: true, timeout: 120_000 })
  return { code: done.status, out: done.stdout ?? '', err: done.stderr ?? '' }
}
const refused = (done, words) => {
  assert.equal(done.code, 2, done.err)
  assert.match(done.err.split('\n')[0], words)
  assert.doesNotMatch(done.out, /^ℹ (tests|fail) /m, 'nothing was started')
}
const ranAndFailed = (done) => {
  assert.equal(done.code, 1, `${done.err}${done.out}`)
  assert.match(done.out, /^ℹ fail 1$/m)
}

test('B1736: a control run with nothing set shows the failing test', () => ranAndFailed(run({})))

test('B1736: each option of node\'s test runner in NODE_OPTIONS is refused, with its name, however it is written', () => {
  const rows = [
    ['--test-name-pattern=keep', /--test-name-pattern/],
    ['--test-name-pattern keep', /--test-name-pattern/],
    ['"--test-name-pattern=keep"', /--test-name-pattern/],
    ['--test_name_pattern=keep', /--test-name-pattern/],
    ['--test-skip-pattern=other', /--test-skip-pattern/],
    ['--test-only', /--test-only/],
    ['--test-shard=1/2', /--test-shard/],
    ['--test-rerun-failures=x.json', /--test-rerun-failures/],
    ['--test-isolation=none', /--test-isolation/],
    ['--experimental-test-isolation=none', /--experimental-test-isolation/],
    ['--no-test-only', /--no-test-only/],
    ['--max-old-space-size=4096 --test-only', /--test-only/],
  ]
  for (const [value, words] of rows) refused(run({ NODE_OPTIONS: value }), words)
})

test('B1736: NODE_TEST_CONTEXT, with any value, empty, or in any letters, is refused, and names itself', () => {
  for (const env of [{ NODE_TEST_CONTEXT: 'child-v8' }, { NODE_TEST_CONTEXT: 'child' }, { NODE_TEST_CONTEXT: '' }, { node_test_context: 'child-v8' }]) {
    refused(run(env), /NODE_TEST_CONTEXT/)
  }
})

test('B1736: named files, --guards and --gate are refused the same, before anything starts', () => {
  const env = { NODE_OPTIONS: '--test-name-pattern=keep' }
  refused(run(env, ['test/mixed.test.mjs', 'test/two.test.mjs']), /--test-name-pattern/)
  refused(run(env, ['--guards']), /--test-name-pattern/)
  refused(run(env, ['--gate']), /--test-name-pattern/)
  refused(run({ NODE_TEST_CONTEXT: 'child' }, ['--guards']), /NODE_TEST_CONTEXT/)
  refused(run({ NODE_TEST_CONTEXT: 'child' }, ['--gate']), /NODE_TEST_CONTEXT/)
})

test('B1736: --stopped only reads, so it is never refused (land.ps1 starts it inside tests, where NODE_TEST_CONTEXT is set)', () => {
  const done = run({ NODE_TEST_CONTEXT: 'child', NODE_OPTIONS: '--test-only' }, [`--stopped=${join(scratch, 'none.jsonl')}`])
  assert.equal(done.code, 0, done.err)
  assert.doesNotMatch(done.err, /nothing was started/)
  assert.ok(JSON.parse(done.out.trim().split('\n').pop()), 'it answers')
})

test('B1736: NODE_OPTIONS without a test option runs and shows the failing test, also with a test option only in another option\'s value', () => {
  for (const value of ['--max-old-space-size=4096', '--no-warnings', '--title=--test-only', '--title "a --test-only"']) {
    ranAndFailed(run({ NODE_OPTIONS: value }))
  }
})

test('B1736: an option on the tool\'s own command line works as before', () => {
  ranAndFailed(run({}, ['--priority=normal', 'test/mixed.test.mjs']))
})

test('B1736: node\'s own words for NODE_OPTIONS are read as node does (leftOutBy, nodeOptionWords)', () => {
  assert.deepEqual(nodeOptionWords('--a "b c" "--d=e" f\\g "h\\"i"  '), ['--a', 'b c', '--d=e', 'f\\g', 'h"i'])
  assert.equal(leftOutBy({}), null)
  assert.equal(leftOutBy({ NODE_OPTIONS: '' }), null)
  assert.match(leftOutBy({ NODE_OPTIONS: '--test-randomize' }), /--test-randomize/, 'a harmless one is refused too')
  assert.match(leftOutBy({ NODE_OPTIONS: '--test-only --test-only --test-shard=1/2' }), /^NODE_OPTIONS has --test-only, --test-shard,/, 'each once')
  assert.equal(leftOutBy({ NODE_OPTIONS: '--testing' }), null, 'a name that only starts with "test"')
  assert.match(leftOutBy({ node_options: '--test-only' }), /--test-only/, 'small letters (Windows)')
})

test('B1736: every option of this node with "test" in its name is refused (a newer node with another kind of name fails this test)', () => {
  const names = [...process.allowedNodeEnvironmentFlags].filter((name) => name.includes('test'))
  assert.ok(names.length > 0)
  for (const name of names) assert.notEqual(leftOutBy({ NODE_OPTIONS: name }), null, name)
})

test('B1736: a test that starts the tool on its own folder ends at the first level (NODE_TEST_CONTEXT stays, and is refused)', () => {
  const { NODE_TEST_CONTEXT: _context, ...env } = process.env
  const level = join(scratch, 'level')
  mkdirSync(join(level, 'test'), { recursive: true })
  writeFileSync(join(level, 'test', 'again.test.mjs'), `import { test } from 'node:test'\nimport assert from 'node:assert/strict'\nimport { spawnSync } from 'node:child_process'\ntest('starts the tool again', () => {\n  const done = spawnSync(process.execPath, [${JSON.stringify(TOOL)}, 'test/again.test.mjs'], { cwd: ${JSON.stringify(level)}, encoding: 'utf8', windowsHide: true, timeout: 60000 })\n  assert.equal(done.status, 2, done.stderr)\n  assert.match(done.stderr, /NODE_TEST_CONTEXT/)\n})\n`)
  const done = spawnSync(process.execPath, [TOOL, 'test/again.test.mjs'], { cwd: level, env, encoding: 'utf8', windowsHide: true, timeout: 120_000 })
  assert.equal(done.status, 0, `${done.stderr}${done.stdout}`)
  assert.match(done.stdout, /^ℹ pass 1$/m)
})
