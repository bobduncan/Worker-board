// Chat 1 (2026-11-29, its core review): a test file red on main refused every unrelated go-live (B1582's and B1593's, on wakeCarryBoard's
// "chat 1's re-check 1", which failed on main too and failed alone). A file that fails again alone is reported, not the branch's
// refusal, only when the gate's own "big suite: RED on main at <sha>: <files>" line names it AND its failing cases alone are among the
// cases the big suite recorded red for it. src/landing.mjs failingCases and redOnMainExcuse; the big suite records the cases; land.ps1.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { recordRun, stateFiles } from '../src/bigSuite.mjs'
import { failingCases, redOnMainExcuse, testCount } from '../src/landing.mjs'
import { bigSuiteRecord } from '../tools/landing.mjs'
import { lockPath } from '../tools/one-at-a-time.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const LAND = readFileSync(join(ROOT, 'tools', 'land.ps1'), 'utf8')
const RECHECK = 'chat 1\'s re-check 1: past the grace the holder that still has not started gets the courier\'s word'

/** B1582's rerun alone of wakeCarryBoard (2026-11-28 22:14), as its gate log holds it. */
const ALONE = [
  '✖ failing tests:',
  '',
  'test at test\\wakeCarryBoard.test.mjs:150:3',
  `✖ ${RECHECK} (81324.3431ms)`,
  '  AssertionError [ERR_ASSERTION]: the courier\'s word for the holder, past the grace',
  '',
  'ℹ tests 12',
  'ℹ fail 1',
  '',
].join('\r\n')
/** The gate's big suite line when the big suite is red on wakeCarryBoard (main of 2026-11-29: fd48e3c). */
const RED = 'big suite: RED on main at fd48e3c (last green: 2a985e5): test/wakeCarryBoard.test.mjs, test/landScript.test.mjs\r\n'
const RECORD = { last: { outcome: 'failed', commit: 'fd48e3c8', failed: ['test/wakeCarryBoard.test.mjs'], cases: { 'test/wakeCarryBoard.test.mjs': { names: [RECHECK], tests: 12 } } } }

test('chat 1\'s core review: failingCases names each failing case per file, its time left off, either slash; a run with no case line names none', () => {
  assert.deepEqual(failingCases(ALONE), { 'test/wakeCarryBoard.test.mjs': [RECHECK] })
  const two = `${ALONE}test at test/other.test.mjs:12:1\n✖ a break (3.2ms)\ntest at test\\other.test.mjs:40:1\n✖ another (1ms)\ntest at test/other.test.mjs:12:1\n✖ a break (3.2ms)\n`
  assert.deepEqual(failingCases(two)['test/other.test.mjs'], ['a break', 'another', 'a break'], 'every occurrence: twins are counted')
  // Chat 1's re-check: a load failure or a crash shows as a "case" named as its file: no case.
  assert.deepEqual(failingCases('test at test\\crash.test.mjs:1:1\n✖ test\\crash.test.mjs (12ms)\n'), {})
  assert.equal(testCount(ALONE), 12)
  assert.equal(testCount('no summary'), null)
  assert.deepEqual(failingCases('stalled: no test output for 15 minutes\r\nℹ tests 3\r\n'), {})
  assert.deepEqual(failingCases(''), {})
})

test('chat 1\'s core review: redOnMainExcuse: excused only when the gate\'s big suite line names the file and the cases alone are among the recorded red ones', () => {
  assert.equal(redOnMainExcuse({ gateLog: RED, file: 'test\\wakeCarryBoard.test.mjs', aloneOutput: ALONE, record: RECORD }).excused, true)
  assert.match(redOnMainExcuse({ gateLog: RED, file: 'test\\wakeCarryBoard.test.mjs', aloneOutput: ALONE, record: RECORD }).why, /^red on main at fd48e3c with the same case \(chat 1's re-check 1/)
  // B1582's own gate of 22:14: its big suite line named startBoard, not wakeCarryBoard: refused, as it was.
  assert.equal(redOnMainExcuse({ gateLog: 'big suite: RED on main at 2a985e5: test/startBoard.test.mjs\r\n', file: 'test\\wakeCarryBoard.test.mjs', aloneOutput: ALONE, record: RECORD }).excused, false)
  // A new break in the same file: refused.
  const fresh = ALONE.replace(RECHECK, 'chat 1\'s re-check 2: a new break')
  assert.match(redOnMainExcuse({ gateLog: RED, file: 'test/wakeCarryBoard.test.mjs', aloneOutput: fresh, record: RECORD }).why, /^a case the big suite did not record red: chat 1's re-check 2/)
  // The recorded case and a new one: refused (a subset, not an overlap).
  const both = `${ALONE}test at test\\wakeCarryBoard.test.mjs:200:3\n✖ a new case (2ms)\n`
  assert.equal(redOnMainExcuse({ gateLog: RED, file: 'test/wakeCarryBoard.test.mjs', aloneOutput: both, record: RECORD }).excused, false)
  // A rerun that names no case (a stall, the cap, the queue's bound): refused.
  assert.match(redOnMainExcuse({ gateLog: RED, file: 'test/wakeCarryBoard.test.mjs', aloneOutput: 'the gate waited longer than 2 hours for the one-at-a-time slot and was stopped\r\n', record: RECORD }).why, /names no failing case/)
  // No recorded cases (a record of before): refused.
  assert.equal(redOnMainExcuse({ gateLog: RED, file: 'test/wakeCarryBoard.test.mjs', aloneOutput: ALONE, record: { last: { failed: ['test/wakeCarryBoard.test.mjs'] } } }).excused, false)
  // Chat 1's re-check: a record without a test count (one of before), and an alone run that ran fewer tests (a crash after the case).
  assert.equal(redOnMainExcuse({ gateLog: RED, file: 'test/wakeCarryBoard.test.mjs', aloneOutput: ALONE, record: { last: { cases: { 'test/wakeCarryBoard.test.mjs': { names: [RECHECK] } } } } }).excused, false)
  assert.match(redOnMainExcuse({ gateLog: RED, file: 'test/wakeCarryBoard.test.mjs', aloneOutput: ALONE.replace('ℹ tests 12', 'ℹ tests 4'), record: RECORD }).why, /ran 4 test\(s\), the recorded red run 12/)
  // Twin names: the record holds one, the go-live's alone run failed both: refused.
  const twins = `${ALONE}test at test\\wakeCarryBoard.test.mjs:300:3\n✖ ${RECHECK} (5ms)\n`
  assert.equal(redOnMainExcuse({ gateLog: RED, file: 'test/wakeCarryBoard.test.mjs', aloneOutput: twins, record: RECORD }).excused, false)
  // The probation entry's cases when the last run has none for it.
  assert.equal(redOnMainExcuse({ gateLog: RED, file: 'test/wakeCarryBoard.test.mjs', aloneOutput: ALONE, record: { last: { cases: {} }, probation: { 'test/wakeCarryBoard.test.mjs': { cases: { names: [RECHECK], tests: 12 } } } } }).excused, true)
})

test('chat 1\'s core review: the big suite records the cases a red run\'s files failed alone, on its last run and on each probation entry', () => {
  const results = recordRun({}, { commit: 'fd48e3c8', outcome: 'failed', at: '2026-11-29T08:00:00.000Z', seconds: 1800, failed: ['test/wakeCarryBoard.test.mjs'], cases: { 'test/wakeCarryBoard.test.mjs': { names: [RECHECK], tests: 12 } } })
  assert.deepEqual(results.last.cases, { 'test/wakeCarryBoard.test.mjs': { names: [RECHECK], tests: 12 } })
  assert.deepEqual(results.probation['test/wakeCarryBoard.test.mjs'].cases, { names: [RECHECK], tests: 12 })
  const green = recordRun(results, { commit: 'abc12345', outcome: 'passed', at: '2026-11-29T12:00:00.000Z', seconds: 1700, failed: [] })
  assert.deepEqual(green.probation['test/wakeCarryBoard.test.mjs'].cases, { names: [RECHECK], tests: 12 }, 'a green run keeps the entry\'s cases while it stays')
  assert.deepEqual(green.last.cases, {})
})

test('chat 1\'s core review: `node tools/landing.mjs red-on-main` reads the big suite\'s record beside the test lock (HEAVY_RUN_LOCK)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'land-red-'))
  try {
    const lock = join(dir, 'heavy.lock')
    writeFileSync(stateFiles(lock).results, JSON.stringify(RECORD))
    const gateLog = join(dir, 'gate.log')
    const aloneLog = join(dir, 'gate.log.alone')
    writeFileSync(gateLog, RED)
    writeFileSync(aloneLog, ALONE)
    const ask = (of, env = { HEAVY_RUN_LOCK: lock }) => JSON.parse(spawnSync(process.execPath, [join(ROOT, 'tools', 'landing.mjs'), 'red-on-main', '--gate-log', gateLog, '--alone-log', aloneLog, '--of', of], { encoding: 'utf8', windowsHide: true, env: { ...process.env, ...env } }).stdout)
    assert.equal(ask('test\\wakeCarryBoard.test.mjs').excused, true)
    assert.equal(ask('test\\landScript.test.mjs').excused, false, 'red on main, but the rerun failed another file\'s case')
    assert.equal(ask('test\\wakeCarryBoard.test.mjs', { HEAVY_RUN_LOCK: join(dir, 'none.lock') }).excused, false, 'no record: nothing excused')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('chat 1\'s re-check (the blocker): tools/landing.mjs and src/landing.mjs copied aside as land.ps1 copies them still answer every command (node\'s own modules only); the record\'s path is the big suite\'s', () => {
  const dir = mkdtempSync(join(tmpdir(), 'land-aside-'))
  try {
    // As land.ps1: <work>\tools\landing.mjs and <work>\src\landing.mjs, nothing else.
    for (const part of ['tools', 'src']) {
      mkdirSync(join(dir, part))
      copyFileSync(join(ROOT, part, 'landing.mjs'), join(dir, part, 'landing.mjs'))
    }
    const lock = join(dir, 'heavy.lock')
    writeFileSync(stateFiles(lock).results, JSON.stringify(RECORD))
    const gateLog = join(dir, 'gate.log')
    const aloneLog = join(dir, 'gate.log.alone')
    writeFileSync(gateLog, `${RED}ℹ tests 1\r\nℹ fail 0\r\n`)
    writeFileSync(aloneLog, ALONE)
    const cli = (...args) => spawnSync(process.execPath, [join(dir, 'tools', 'landing.mjs'), ...args], { encoding: 'utf8', windowsHide: true, env: { ...process.env, HEAVY_RUN_LOCK: lock } })
    const checked = cli('gate-check', '--kind', 'board', '--file', gateLog, '--exit', '0')
    assert.equal(checked.status, 0, checked.stderr)
    assert.deepEqual(JSON.parse(checked.stdout), { ok: true, why: null })
    const red = cli('red-on-main', '--gate-log', gateLog, '--alone-log', aloneLog, '--of', 'test\\wakeCarryBoard.test.mjs')
    assert.equal(red.status, 0, red.stderr)
    assert.equal(JSON.parse(red.stdout).excused, true)
    const took = cli('lock-take', '--file', join(dir, 'landing.lock'), '--by', 'chat 2', '--branch', 'b1', '--pid', String(process.pid))
    assert.equal(took.status, 0, took.stderr)
    assert.equal(JSON.parse(took.stdout).ok, true)
    // One place for the path in effect: the inline copy (node's own modules) is the big suite's own.
    for (const env of [{ HEAVY_RUN_LOCK: lock }, {}]) assert.equal(bigSuiteRecord(env), stateFiles(lockPath(env)).results)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('chat 1\'s core review: land.ps1\'s rerun loop asks before the alone log goes, and a file red on main the same way is reported before the refusal; P3\'s merge note stands there', () => {
  const loop = LAND.slice(LAND.indexOf('      foreach ($file in $files) {'), LAND.indexOf('      Say "note: $passedAlone"'))
  const asked = loop.indexOf('if ($null -ne $alone.json -and -not $alone.json.ok) { $excuse = Get-RedOnMainExcuse $script:gateLog $aloneLog $file }')
  const removed = loop.indexOf('Remove-Item -LiteralPath $aloneLog')
  const excused = loop.indexOf('if ($null -ne $excuse) {')
  const refusal = loop.indexOf('Refuse "the gate failed on ${failedOn}: $why; rerun alone ${aloneAt}: $file failed again')
  assert.ok(asked > 0 && removed > asked, 'asked while the alone log is there')
  assert.ok(excused > removed && refusal > excused, 'reported before the refusal')
  assert.match(loop.slice(excused, refusal), /\$redOnMain \+= \$file[\s\S]*reported, not refused[\s\S]*continue/)
  assert.match(loop, /P3 \(chat 4\): this `continue` stays ahead of its `\$againAlone \+=` and its cause-tests break/)
  assert.equal(/Test-RanForProbation|ran-for-probation/.test(LAND), false, 'the reason it ran is no longer the rule')
  assert.equal(/[^\x00-\x7f]/.test(LAND), false, 'land.ps1 stays ASCII')
})

test('chat 1\'s core review, real: land.ps1\'s own Get-RedOnMainExcuse with its own Invoke-Landing: why for the same red case, nothing for a new break or no alone log', { skip: process.platform !== 'win32' && 'land.ps1 is PowerShell on Windows' }, () => {
  const fn = (name) => {
    const from = LAND.indexOf(`\nfunction ${name}(`)
    const to = LAND.indexOf('\n}\n', from)
    assert.ok(from >= 0 && to > from, `land.ps1 has ${name}`)
    return LAND.slice(from + 1, to + 3)
  }
  const dir = mkdtempSync(join(tmpdir(), 'land-red-'))
  try {
    const lock = join(dir, 'heavy.lock')
    writeFileSync(stateFiles(lock).results, JSON.stringify(RECORD))
    const gateLog = join(dir, 'gate.log')
    writeFileSync(gateLog, RED)
    writeFileSync(join(dir, 'same.alone'), ALONE)
    writeFileSync(join(dir, 'fresh.alone'), ALONE.replace(RECHECK, 'a new break'))
    const harness = join(dir, 'red.ps1')
    writeFileSync(harness, [
      "$ErrorActionPreference = 'Stop'",
      ...['ConvertTo-Arg', 'Stop-Tree', 'Invoke-Native', 'Invoke-Landing', 'Get-RedOnMainExcuse'].map(fn),
      `$script:work = '${ROOT.replace(/'/g, "''")}'`,
      `$node = '${process.execPath.replace(/'/g, "''")}'`,
      `"same: [$(Get-RedOnMainExcuse '${gateLog}' '${join(dir, 'same.alone')}' 'test\\wakeCarryBoard.test.mjs')]"`,
      `"fresh: [$(Get-RedOnMainExcuse '${gateLog}' '${join(dir, 'fresh.alone')}' 'test\\wakeCarryBoard.test.mjs')]"`,
      `"gone: [$(Get-RedOnMainExcuse '${gateLog}' '${join(dir, 'gone.alone')}' 'test\\wakeCarryBoard.test.mjs')]"`,
    ].join('\r\n'))
    const { NODE_TEST_CONTEXT: _context, ...env } = process.env
    const ran = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', harness], { encoding: 'utf8', windowsHide: true, timeout: 120_000, env: { ...env, HEAVY_RUN_LOCK: lock } })
    assert.match(ran.stdout, /^same: \[red on main at fd48e3c with the same case \(chat 1's re-check 1/m, ran.stdout + ran.stderr)
    assert.match(ran.stdout, /^fresh: \[\]\r?$/m)
    assert.match(ran.stdout, /^gone: \[\]\r?$/m)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
