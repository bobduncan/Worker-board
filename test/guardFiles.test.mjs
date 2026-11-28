// F89 (2026-11-28, chat 1): the repo-wide guard tests run first, in seconds. One list (test/guard-files.json), read by
// tools/test.mjs --guards; land.ps1 runs that command before it queues for the test slot, and roles/worker.md names it.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { GUARD_LIST, guardFiles } from '../src/guardFiles.mjs'
import { cliOf } from '../tools/test.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const TEST_TOOL = join(ROOT, 'tools', 'test.mjs')
const read = (path) => readFileSync(join(ROOT, ...path.split('/')), 'utf8')

test('F89: the one list names the five repo-wide guard tests of 2026-11-28, each one there', () => {
  assert.deepEqual(guardFiles(ROOT), ['test/anyProject.test.mjs', 'test/pathGuard.test.mjs', 'test/silentCatches.test.mjs', 'test/page.test.mjs', 'test/milestone.test.mjs'])
  assert.equal(cliOf(['--guards']).guards, true)
  assert.equal(cliOf([]).guards, false)
})

test('F89: a list that is not there is null; one that cannot be read, names nothing or names a file that is not there throws (a guard set never shrinks silently)', () => {
  const root = mkdtempSync(join(tmpdir(), 'guard-files-'))
  try {
    assert.equal(guardFiles(root), null)
    mkdirSync(join(root, 'test'))
    const list = (text) => writeFileSync(join(root, ...GUARD_LIST.split('/')), text)
    list('{ not json')
    assert.throws(() => guardFiles(root), /cannot be read/)
    list(JSON.stringify({ files: [] }))
    assert.throws(() => guardFiles(root), /names no test files/)
    list(JSON.stringify({ files: ['test/gone.test.mjs'] }))
    assert.throws(() => guardFiles(root), /not there: test\/gone\.test\.mjs/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('F89, real: `node tools/test.mjs --guards` runs the listed files alone and says so; one that fails ends it with a failure naming the file', () => {
  const root = mkdtempSync(join(tmpdir(), 'guard-run-'))
  try {
    mkdirSync(join(root, 'test'))
    writeFileSync(join(root, 'test', 'a.test.mjs'), "import test from 'node:test'\ntest('a holds', () => {})\n")
    writeFileSync(join(root, 'test', 'b.test.mjs'), "import test from 'node:test'\nimport assert from 'node:assert/strict'\ntest('b breaks its rule', () => assert.equal(1, 2))\n")
    writeFileSync(join(root, 'test', 'other.test.mjs'), "import test from 'node:test'\ntest('not a guard', () => { throw new Error('must not run') })\n")
    // Without NODE_TEST_CONTEXT: a node --test inside this one would report to it, and end with 0 whatever failed.
    const { NODE_TEST_CONTEXT: _context, ...env } = process.env
    const run = () => spawnSync(process.execPath, [TEST_TOOL, '--guards'], { cwd: root, env, encoding: 'utf8', windowsHide: true, timeout: 120_000 })
    writeFileSync(join(root, 'test', 'guard-files.json'), JSON.stringify({ files: ['test/a.test.mjs'] }))
    const passed = run()
    assert.equal(passed.status, 0, passed.stdout + passed.stderr)
    assert.match(passed.stdout, /^guard set: 1 files of test\/guard-files\.json: test\/a\.test\.mjs$/m)
    assert.doesNotMatch(passed.stdout, /must not run/)
    writeFileSync(join(root, 'test', 'guard-files.json'), JSON.stringify({ files: ['test/a.test.mjs', 'test/b.test.mjs'] }))
    const failed = run()
    assert.notEqual(failed.status, 0)
    assert.match(failed.stdout, /test at test[\\/]b\.test\.mjs:/)
    rmSync(join(root, 'test', 'guard-files.json'))
    const none = run()
    assert.equal(none.status, 2)
    assert.match(none.stderr, /no test\/guard-files\.json here/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('F89: one rule, one place: land.ps1 runs `node tools/test.mjs --guards` before its gate queues, and roles/worker.md names the same command; neither names a guard file', () => {
  const land = read('tools/land.ps1')
  const worker = read('roles/worker.md')
  const names = guardFiles(ROOT).map((file) => file.split('/').at(-1))
  for (const name of names) assert.equal(land.includes(name), false, `land.ps1 names ${name}: a second copy of the list`)
  // The note may name a guard where it speaks of its rule (anyProject's ties), never two on one line, as a list would.
  for (const line of worker.split('\n')) assert.ok(names.filter((name) => line.includes(name)).length < 2, `roles/worker.md lists guard files: ${line}`)
  assert.match(worker, /`node tools\/test\.mjs --guards`/)
  assert.match(worker, /test\/guard-files\.json/)
  assert.match(land, /^\$gateGuardsCommand = 'node tools\/test\.mjs --guards'$/m)
  const stage = land.indexOf("if (Test-Path -LiteralPath (Join-Path $temp 'test\\guard-files.json')) {")
  const gate = land.indexOf('$code = Invoke-GateCommand $gateBoardCommand')
  assert.ok(stage > 0 && gate > stage, 'the guard stage comes before the gate queues for the slot')
  const body = land.slice(stage, gate)
  assert.match(body, /Invoke-Native 'cmd\.exe' @\(\) \$temp \$guardSeconds /, 'outside the queue, bounded, in the gate\'s worktree')
  assert.match(body, /Refuse "the guard tests failed on .* before the test slot: \$\(\$guardFailed -join ', '\)/, 'a failing guard file refuses at once, by name')
  assert.match(body, /Say "note: the guard tests gave no verdict/, 'a run with no verdict is a note, and the gate goes on')
  assert.equal(/[^\x00-\x7f]/.test(land), false, 'land.ps1 stays ASCII')
})
