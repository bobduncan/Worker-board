// What a stopped test run of a go-live means for the change (one check, 2026-11-30; src/runStop.mjs), and what tools/test.mjs keeps for
// it: the reporter's lines (GOLIVE_EVENTS), how long no file has ended, and `--stopped`, which reads both after the stop.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { awakeClock } from '../src/awakeClock.mjs'
import { gatePassed } from '../src/landing.mjs'
import { OWN_QUIET_MS, quietTime, stopKind } from '../src/runStop.mjs'
import { endedFiles } from '../src/testEvents.mjs'
import { cliOf, runTests, stoppedRun } from '../tools/test.mjs'

// As test/testRun.test.mjs: runTests is judged on its own here, never inside the fence of the run around it.
for (const name of ['HEAVY_RUN_PRIORITY', 'HEAVY_RUN_MASK', 'HEAVY_RUN_CORES']) delete process.env[name]

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const MIN = 60_000
const A = 'test/a.test.mjs'
const B = 'test/work/b.test.mjs'

/** A folder of its own for `work`, removed afterwards. */
async function inFolder(work) {
  const dir = mkdtempSync(join(os.tmpdir(), 'run-stop-'))
  try {
    return await work(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
}

// Mutants: one own file is enough, no open file is own, an unread change is own, a stall asks for the quiet time, the limit needs none,
// the limit of the reruns too, over in place of at least, the case or the slashes of a path count.
test('a stop is could-not-check, and own-gate only when the change touches every file still open and the run hung: a stall, or the main run\'s limit after 5 minutes in which no file ended', () => {
  const kind = over => stopKind({ main: true, by: 'stall', open: [A, B], changed: [A, B, 'src/x.mjs'], ...over }).kind
  for (const main of [true, false]) {
    assert.equal(kind({ main }), 'own-gate', 'a stall, in the main run and in a rerun')
    assert.equal(kind({ main, quietMs: 0 }), 'own-gate', 'a stall needs no quiet time')
    assert.equal(kind({ main, changed: [A] }), 'could-not-check', 'one file is not the change\'s')
    assert.equal(kind({ main, open: [] }), 'could-not-check', 'no file named')
    assert.equal(kind({ main, changed: null }), 'could-not-check', 'the change could not be read')
    assert.equal(kind({ main, changed: [] }), 'could-not-check')
  }
  const limit = { by: 'limit' }
  assert.equal(kind({ ...limit, quietMs: OWN_QUIET_MS - 1 }), 'could-not-check', 'just under 5 minutes')
  assert.equal(kind({ ...limit, quietMs: OWN_QUIET_MS }), 'own-gate', '5 minutes')
  assert.equal(kind({ ...limit, quietMs: OWN_QUIET_MS, changed: [A] }), 'could-not-check')
  assert.equal(kind({ ...limit, quietMs: OWN_QUIET_MS, open: [] }), 'could-not-check')
  for (const quietMs of [null, undefined, NaN]) assert.equal(kind({ ...limit, quietMs }), 'could-not-check', 'the quiet time is not known')
  assert.equal(kind({ ...limit, main: false, quietMs: 20 * MIN }), 'could-not-check', 'the reruns share their time')
  assert.equal(OWN_QUIET_MS, 5 * MIN)
  assert.equal(kind({ open: [String.raw`.\test\A.test.mjs`], changed: [String.raw`TEST\a.test.mjs`] }), 'own-gate')
})

test('the words of a stop: the files still open, or that none could be named, and for the limit how long no file had ended', () => {
  const why = over => stopKind({ main: true, by: 'limit', open: [A, B], changed: [A, B], quietMs: 7 * MIN + 59_000, ...over }).why
  assert.equal(why({}), `a test of the change hung: the change touches every file still open (${A}, ${B}), and no test file had ended for 7 minutes`)
  assert.equal(why({ by: 'stall' }), `a test of the change hung: the change touches every file still open (${A}, ${B})`)
  assert.equal(why({ changed: [A] }), `could not check: the PC was slow or a test hung; files still open: ${A}, ${B}`)
  assert.equal(why({ open: [] }), 'could not check: the PC was slow or a test hung; files still open: none named')
})

// Mutants: the time of the sleep counted, the quiet time from the run's start, from the first file that ended.
test('both sides of the 5 minutes, awake: a main run stopped at its limit, its last file ended so long before, also with a sleep of the PC in between', () => {
  const beatMs = 30_000
  for (const sleepMs of [0, 8 * 60 * MIN]) {
    for (const [looks, kind] of [[9, 'could-not-check'], [10, 'own-gate']]) {
      let at = 0
      const clock = awakeClock({ beatMs, now: () => at })
      const quiet = quietTime()
      let ms = 0
      const look = (count, gap = beatMs) => {
        at += gap
        ms = quiet(count, clock.read())
      }
      // Fifteen minutes in which files end, the last at the look that the quiet time starts from.
      for (let count = 1; count <= 30; count += 1) look(count)
      assert.equal(ms, 0)
      // The sleep falls in the middle; the clock counts that gap as one look.
      for (let one = 1; one <= looks; one += 1) look(30, one === 5 ? beatMs + sleepMs : beatMs)
      assert.equal(ms, looks * beatMs, `${sleepMs} ms asleep`)
      assert.equal(clock.slept() > 0, sleepMs > 0)
      assert.equal(stopKind({ main: true, by: 'limit', open: [A], changed: [A], quietMs: ms }).kind, kind, `${looks} looks, ${sleepMs} ms asleep`)
    }
  }
})

test('the files that ended, from the reporter\'s lines: a file\'s end counts, a test\'s end, a failure, a summary and a line cut off do not', () => {
  const line = one => JSON.stringify(one)
  assert.equal(endedFiles(''), 0)
  assert.equal(endedFiles(undefined), 0)
  assert.equal(endedFiles([
    line({ at: 'start', file: 'a', test: null }), line({ at: 'start', file: 'a', test: 'one' }), line({ at: 'end', file: 'a', test: 'one' }),
    line({ at: 'fail', file: 'a', case: null }), line({ at: 'end', file: 'a', test: null, ms: 5 }), line({ at: 'start', file: 'b', test: null }),
    line({ at: 'end', file: 'b', test: null }), line({ at: 'summary', tests: 3 }), 'null', '{"at":"end","file":"c","te',
  ].join('\n')), 2)
})

// Mutants: the quiet time never written, or with the sleep in it; a second read of the clock at a look; the lines kept in the temporary folder, or removed at the end.
test('runTests keeps the lines of its reporter where it is told, and beside them, at each look, how long awake no file has ended', { timeout: 30_000 }, () => inFolder(async (dir) => {
  const eventsFile = join(dir, 'events.jsonl')
  const child = new EventEmitter()
  child.stdout = new PassThrough()
  child.stderr = new PassThrough()
  let args = null
  let reads = 0
  let time = Date.parse('2026-11-30T08:41:41Z')
  // One read is one look: a minute later each, and five hours later at the 9th. A file ends at the 4th and the 6th.
  const now = () => {
    reads += 1
    time += MIN + (reads === 9 ? 5 * 60 * MIN : 0)
    if (reads === 4 || reads === 6) appendFileSync(eventsFile, `${JSON.stringify({ at: 'end', file: `${reads}`, test: null, ms: 1 })}\n`)
    if (reads === 13) setImmediate(() => child.emit('close', 0))
    return time
  }
  const out = new PassThrough().resume()
  const code = await runTests({ files: [A], cores: 2, start: (_node, given) => { args = given; return child }, setPriority: () => {}, watchMs: 5, now, out, err: out, cwd: dir, eventsFile })
  assert.equal(code, 0)
  assert.ok(args.includes(`--test-reporter-destination=${eventsFile}`))
  // Six looks of a minute since the 6th read, and the look after the sleep, which counts as one beat (5 ms).
  assert.equal(readFileSync(`${eventsFile}.quiet`, 'utf8'), String(6 * MIN + 5))
  assert.equal(endedFiles(readFileSync(eventsFile, 'utf8')), 2, 'the lines are still there')
  assert.deepEqual(stoppedRun(eventsFile, dir), { open: [], quietMs: 6 * MIN + 5 })
}))

// Mutants: the paths not from the folder, the tests left out, a missing file that throws, an unread quiet time as 0.
test('node tools/test.mjs --stopped=<file> says which files were still open, as repository paths, and the quiet time; nothing can be read: none, and null', () => inFolder((dir) => {
  assert.equal(cliOf(['--stopped=C:\\x y\\e.jsonl']).stopped, 'C:\\x y\\e.jsonl')
  assert.equal(cliOf([A]).stopped, null)
  const file = join(dir, 'events.jsonl')
  writeFileSync(file, [
    { at: 'start', file: join(dir, 'test', 'a.test.mjs'), test: null }, { at: 'end', file: join(dir, 'test', 'a.test.mjs'), test: null },
    { at: 'start', file: join(dir, 'test', 'work', 'b.test.mjs'), test: null }, { at: 'start', file: join(dir, 'test', 'work', 'b.test.mjs'), test: 'hangs' },
  ].map(one => JSON.stringify(one)).join('\n'))
  const asked = (name) => {
    const ran = spawnSync(process.execPath, [join(ROOT, 'tools', 'test.mjs'), `--stopped=${name}`], { cwd: dir, encoding: 'utf8', windowsHide: true })
    assert.equal(ran.status, 0, ran.stderr)
    return JSON.parse(ran.stdout)
  }
  const open = [{ file: B, tests: ['hangs'] }]
  assert.deepEqual(asked(file), { open, quietMs: null })
  writeFileSync(`${file}.quiet`, '300000')
  assert.deepEqual(asked(file), { open, quietMs: 300000 })
  // Cut off by the stop.
  for (const cut of ['', 'x']) {
    writeFileSync(`${file}.quiet`, cut)
    assert.equal(stoppedRun(file, dir).quietMs, null, `"${cut}"`)
  }
  assert.deepEqual(asked(join(dir, 'gone.jsonl')), { open: [], quietMs: null })
}))

// Mutants: the variable ignored, or left in the environment of the tests.
test('the real case: GOLIVE_EVENTS names the file of the reporter\'s lines, which stays after the run, and no test sees the variable', { timeout: 60_000 }, () => inFolder((dir) => {
  mkdirSync(join(dir, 'test'))
  writeFileSync(join(dir, 'test', 'a.test.mjs'), "import assert from 'node:assert'\nimport test from 'node:test'\ntest('sees no variable', () => assert.equal(process.env.GOLIVE_EVENTS, undefined))\n")
  const file = join(dir, 'lines.jsonl')
  const { NODE_TEST_CONTEXT: _context, ...env } = process.env
  const ran = spawnSync(process.execPath, [join(ROOT, 'tools', 'test.mjs'), A], { cwd: dir, encoding: 'utf8', windowsHide: true, env: { ...env, GOLIVE_EVENTS: file } })
  assert.equal(ran.status, 0, ran.stdout + ran.stderr)
  assert.ok(existsSync(file))
  assert.equal(endedFiles(readFileSync(file, 'utf8')), 1)
  assert.deepEqual(stoppedRun(file, dir).open, [])
}))

// Mutants: never lowered, always lowered, raised from idle, the script's own priority left lower.
test('the real script: -BelowNormal starts a command below normal when the script runs at normal, never raises an idle one, and leaves the script as it was', { timeout: 60_000, skip: process.platform !== 'win32' }, () => inFolder((dir) => {
  const land = readFileSync(join(ROOT, 'tools', 'land.ps1'), 'utf8').replace(/\r\n/g, '\n')
  const from = land.indexOf('\nfunction Invoke-GateCommand(')
  assert.ok(from > 0)
  const harness = join(dir, 'priority.ps1')
  const path = name => `'${join(dir, name).replace(/'/g, "''")}'`
  writeFileSync(join(dir, 'say.mjs'), "import { getPriority } from 'node:os'\nconsole.log(getPriority())\n")
  writeFileSync(harness, [
    "$ErrorActionPreference = 'Stop'",
    'Set-StrictMode -Version 2.0',
    land.slice(from + 1, land.indexOf('\n}\n', from) + 3),
    'function Get-SleepGapMs { return [double]1e12 }',
    'function Restore-HandOffPlace([string]$Dir) {}',
    'function Write-SleptNote($Stretches, $Ms) {}',
    "function Read-NewText($Path, $From) { return '' }",
    "$pollMs = 50; $lockBeatSeconds = 1e9; $gateMinutes = [double]20; $gateQueueMinutes = [double]120",
    '$self = [System.Diagnostics.Process]::GetCurrentProcess()',
    "foreach ($class in 'Normal', 'Idle') {",
    '  $self.PriorityClass = $class',
    '  foreach ($low in $true, $false) {',
    `    $log = Join-Path ${path('.')} "$class-$low.log"`,
    `    $code = Invoke-GateCommand "\`"${process.execPath}\`" say.mjs" ${path('.')} $log -Limit 'x' -BelowNormal:$low`,
    '    "$class $low code=$code said=$([System.IO.File]::ReadAllText($log).Trim()) self=$([System.Diagnostics.Process]::GetCurrentProcess().PriorityClass)"',
    '  }',
    '}',
  ].join('\r\n'))
  const { NODE_TEST_CONTEXT: _context, ...env } = process.env
  const ran = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', harness], { encoding: 'utf8', windowsHide: true, env })
  assert.deepEqual(ran.stdout.trim().split(/\r?\n/), [
    'Normal True code=0 said=10 self=Normal', 'Normal False code=0 said=0 self=Normal', 'Idle True code=0 said=19 self=Idle', 'Idle False code=0 said=19 self=Idle',
  ], ran.stdout + ran.stderr)
}))

// Mutants: each rerun gets the whole limit, the time used not added or only the last one's, a rerun with nothing left started, the words
// of the limit, no look at the held place before a rerun.
test('the real script: the reruns alone share one limit: each gets what the ones before it left, and with nothing left the next does not start', { timeout: 60_000, skip: process.platform !== 'win32' }, () => inFolder((dir) => {
  const land = readFileSync(join(ROOT, 'tools', 'land.ps1'), 'utf8').replace(/\r\n/g, '\n')
  const fn = (name) => {
    const from = land.search(new RegExp(`^function ${name}[ ({]`, 'm'))
    assert.ok(from >= 0, `land.ps1 has ${name}`)
    const line = land.slice(from, land.indexOf('\n', from))
    return line.endsWith('}') ? line : land.slice(from, land.indexOf('\n}\n', from) + 3)
  }
  const harness = join(dir, 'reruns.ps1')
  writeFileSync(harness, [
    "$ErrorActionPreference = 'Stop'",
    'Set-StrictMode -Version 2.0',
    ...['Span-Words', 'Invoke-RerunAlone'].map(fn),
    "$gateFileCommand = 'run {file}'; $rerunMinutes = [double]20; $script:gateCameAt = [long]5; $script:rerunUsed = [double]0; $script:gateUsed = [double]0",
    'function Restore-HandOffPlace([string]$WorkDir) { "held $WorkDir" | Out-Host }',
    'function Invoke-GateCommand([string]$Command, [string]$WorkDir, [string]$Output, [long]$CameAt, [double]$Minutes, [string]$Limit, [string]$Events) {',
    '  "$Command in $WorkDir at $CameAt for $Minutes of $Limit to $Events" | Out-Host',
    '  $script:gateUsed = $script:takes',
    '  return 7',
    '}',
    'foreach ($takes in 8, 9.5, 2.5, 1) {',
    '  $script:takes = [double]$takes',
    "  \"code $(Invoke-RerunAlone \"f$takes\" 'W' (Join-Path '" + dir.replace(/'/g, "''") + "' \"$takes.log\") 'E')\"",
    '}',
  ].join('\r\n'))
  const { NODE_TEST_CONTEXT: _context, ...env } = process.env
  const ran = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', harness], { encoding: 'utf8', windowsHide: true, env })
  assert.deepEqual(ran.stdout.trim().split(/\r?\n/), [
    'held W', 'run f8 in W at 5 for 20 of 20 minutes (all reruns together) to E', 'code 7',
    'held W', 'run f9.5 in W at 5 for 12 of 20 minutes (all reruns together) to E', 'code 7',
    'held W', 'run f2.5 in W at 5 for 2.5 of 20 minutes (all reruns together) to E', 'code 7',
    'code -1',
  ], ran.stdout + ran.stderr)
  const words = readFileSync(join(dir, '1.log'), 'utf8').trim()
  assert.equal(words, 'the gate ran longer than 20 minutes (all reruns together) before this rerun could start and was stopped')
  assert.deepEqual(gatePassed(words, 'board', -1), { ok: false, why: words, stop: 'limit', cause: 'pc' })
}))
