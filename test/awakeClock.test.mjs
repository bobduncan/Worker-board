// F95 (2026-11-30): limits on a test run count only the time the PC is awake (src/awakeClock.mjs). The real cases: the full run of
// 2026-11-28 23:00:08Z (the PC slept 23:11:12-09:07:58Z) and the one of 2026-11-30 08:41:41Z (slept 08:57:40-13:02:24Z) were both
// "stalled: no test output for 15 minutes" seconds after the wake.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import { dirname, join } from 'node:path'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { awakeClock } from '../src/awakeClock.mjs'
import { sleepGapOf } from '../tools/one-at-a-time.mjs'
import { runTests } from '../tools/test.mjs'

// As test/testRun.test.mjs: runTests is judged on its own here, never inside the fence of the run around it.
for (const name of ['HEAVY_RUN_PRIORITY', 'HEAVY_RUN_MASK', 'HEAVY_RUN_CORES']) delete process.env[name]

const MIN = 60_000
const utc = text => Date.parse(`${text}Z`)

test('F95: the awake clock leaves out a sleep (a gap well over the beat, the test queue\'s own threshold) and counts every gap under it', () => {
  const beatMs = 30_000
  let at = 0
  const clock = awakeClock({ beatMs, now: () => at })
  at += 30_000
  assert.equal(clock.read(), 30_000)
  // Just under and at the threshold is a slow look, not a sleep.
  at += sleepGapOf(beatMs)
  assert.equal(clock.read(), 30_000 + sleepGapOf(beatMs))
  assert.equal(clock.slept(), 0)
  // One millisecond over it is a sleep: it counts as one beat.
  const before = clock.read()
  at += sleepGapOf(beatMs) + 1
  assert.equal(clock.read() - before, beatMs)
  assert.equal(clock.slept(), sleepGapOf(beatMs) + 1 - beatMs)
})

test('F95, the real sleeps: the clock counts the minutes before each sleep and after it, not the hours asleep', () => {
  for (const [start, slept, woke] of [
    ['2026-11-28T23:00:08', '2026-11-28T23:11:12', '2026-11-29T09:07:58'],
    ['2026-11-30T08:41:41', '2026-11-30T08:57:40', '2026-11-30T13:02:24'],
  ]) {
    let at = utc(start)
    const clock = awakeClock({ beatMs: 30_000, now: () => at })
    for (; at < utc(slept); at += 30_000) clock.read()
    at = utc(woke) + 10_000
    const read = clock.read()
    const awake = utc(slept) - utc(start)
    assert.ok(Math.abs(read - awake) <= 60_000, `${Math.round(read / 1000)} s read, ${Math.round(awake / 1000)} s awake before the sleep`)
    assert.ok(clock.slept() > utc(woke) - utc(slept) - MIN)
  }
})

const LOOKS_MAX = 300
/**
 * runTests with a child of its own and a wall clock that moves one minute at every read (a look, an output): `at` maps a read's
 * number to what happens then (`sleep` ms the clock jumps at that read; `say` the child writes a line, right after a sleep of
 * `asleep` ms, so the output comes before the first look after the wake; `end` it ends with that code). `step`: how far a read moves it.
 */
async function play(at, step = MIN) {
  const child = new EventEmitter()
  child.stdout = new PassThrough()
  child.stderr = new PassThrough()
  let time = utc('2026-11-30T08:41:41')
  let reads = 0
  let stalledAt = null
  let text = ''
  let pending = 0
  const now = () => {
    reads += 1
    const todo = at[reads] ?? {}
    time += step + (todo.sleep ?? 0) + pending
    pending = 0
    if (todo.say) {
      setImmediate(() => {
        // No timer runs between this write and its 'data': the next read is the output's.
        pending = todo.asleep ?? 0
        child.stdout.write(`${todo.say}\n`)
      })
    }
    if (todo.end !== undefined) setImmediate(() => child.emit('close', todo.end))
    // A watchdog that never ends the run fails here, after a few seconds (a clock that stands still hung this test until its file's limit).
    if (reads === LOOKS_MAX) setImmediate(() => child.emit('close', 99))
    return time
  }
  const out = {
    write(chunk) {
      text += String(chunk)
      if (stalledAt === null && /^stalled: /m.test(String(chunk))) {
        stalledAt = reads
        // The watchdog ended the run's tree: the child closes.
        setImmediate(() => child.emit('close', 1))
      }
      return true
    },
  }
  const code = await runTests({
    files: ['test/a.test.mjs'], cores: 2, start: () => child, setPriority: () => {}, watchMs: 5, now, out, err: out, cwd: os.tmpdir(),
    // No list of boards: the watchdog's sweep does nothing (it fails closed).
    env: { WORKER_BOARD_HOME: join(os.tmpdir(), `no-boards-${process.pid}`) },
  })
  assert.ok(reads < LOOKS_MAX, `the watchdog never ended a run that should have ended or stalled (${LOOKS_MAX} looks)`)
  return { code, text, stalledAt, reads }
}

test('F95, the real case (2026-11-30): a run that spans a sleep of hours is not stalled by it, and ends with its own code', { timeout: 60_000 }, async () => {
  const ran = await play({ 8: { sleep: utc('2026-11-30T13:02:24') - utc('2026-11-30T08:57:40') }, 14: { end: 0 } })
  assert.equal(ran.stalledAt, null, ran.text)
  assert.equal(ran.code, 0)
  assert.doesNotMatch(ran.text, /stalled/)
  assert.match(ran.text, /^the PC slept 24[56] min during this run: the stall watchdog left that out$/m, 'it says how much it left out')
})

test('F95: without a sleep a run with no output for 15 minutes is still ended, and so is one that stalls after a sleep, also when an output comes before the first look after the wake', { timeout: 60_000 }, async () => {
  const plain = await play({})
  assert.equal(plain.code, 1)
  assert.match(plain.text, /^stalled: no test output for 15 minutes/m)
  assert.ok(plain.stalledAt >= 15 && plain.stalledAt <= 18, `at read ${plain.stalledAt}`)
  assert.doesNotMatch(plain.text, /the PC slept/)

  // Chat 1: a busy PC whose every look comes just under the threshold is no sleep, or a hung run would go on forever.
  const busy = await play({}, sleepGapOf(5) - 1)
  assert.equal(busy.code, 1)
  assert.ok(busy.stalledAt <= 11, `15 minutes at 2 minutes a look: read ${busy.stalledAt}`)
  assert.doesNotMatch(busy.text, /the PC slept/)

  const woke = await play({ 3: { say: 'ok 1', asleep: 5 * 60 * MIN } })
  assert.equal(woke.code, 1)
  assert.match(woke.text, /^ok 1$/m)
  assert.match(woke.text, /^stalled: no test output for 15 minutes/m)
  assert.ok(woke.stalledAt <= 22, `the real stall is found 15 awake minutes after the last output, not hours later: read ${woke.stalledAt}`)
})

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const LAND = readFileSync(join(ROOT, 'tools', 'land.ps1'), 'utf8').replace(/\r\n/g, '\n')

// Chat 1: a copied tool that imports a file nobody copied fails in every go-live (a review found one once).
test('F95: what land.ps1 copies aside holds everything it imports (its own Copy-Item lines, each import followed), and those copies answer awake-gap with the queue\'s own threshold', () => {
  const copies = [...LAND.matchAll(/^ *Copy-Item -LiteralPath \(Join-Path \$PSScriptRoot '([^']+)'\) -Destination \(Join-Path \$script:work '([^']+)'\)$/gm)].map(one => ({ from: join(ROOT, 'tools', one[1]), to: one[2].replace(/\\/g, '/') }))
  assert.deepEqual(copies.map(one => one.to).sort(), ['src/landing.mjs', 'tools/landing.mjs', 'tools/one-at-a-time.mjs'])
  assert.equal((LAND.match(/Join-Path \$script:work '(?:tools|src)\\[^']+\.mjs'\)/g) ?? []).length, copies.length + 1, 'every file of the folder is copied by such a line (and landing.mjs is run once)')
  const dir = mkdtempSync(join(os.tmpdir(), 'land-awake-'))
  try {
    for (const { from, to } of copies) {
      mkdirSync(dirname(join(dir, to)), { recursive: true })
      copyFileSync(from, join(dir, to))
    }
    for (const { to } of copies) {
      const text = readFileSync(join(dir, to), 'utf8')
      const imported = [...text.matchAll(/(?:^(?:import|export)\b[^'"]*?from |^import |\bimport\()['"]([^'"]+)['"]/gm)].map(one => one[1])
      assert.ok(imported.length > 0, `${to} imports something`)
      for (const one of imported) assert.ok(one.startsWith('node:') || existsSync(join(dir, dirname(to), one)), `${to} imports ${one}, which is not copied aside`)
    }
    const asked = beat => spawnSync(process.execPath, [join(dir, 'tools', 'landing.mjs'), 'awake-gap', '--beat', beat], { encoding: 'utf8', windowsHide: true })
    const said = asked('2000')
    assert.equal(said.status, 0, said.stderr)
    assert.deepEqual(JSON.parse(said.stdout), { gapMs: sleepGapOf(2000) })
    assert.equal(asked('0').status, 2, 'a wrong call')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('F95, real: land.ps1\'s own Invoke-GateCommand counts awake time only (the gate\'s clock and the wait for its slot), still stops a gate that is too slow, and gives a sleep before the slot no extra time', { timeout: 180_000, skip: process.platform !== 'win32' && 'land.ps1 is PowerShell on Windows' }, () => {
  const fn = (name) => {
    const from = LAND.search(new RegExp(`^function ${name}[ ({]`, 'm'))
    assert.ok(from >= 0, `land.ps1 has ${name}`)
    const line = LAND.slice(from, LAND.indexOf('\n', from))
    if (line.endsWith('}')) return line
    return LAND.slice(from, LAND.indexOf('\n}\n', from) + 3)
  }
  const psWord = text => `'${text.replace(/'/g, "''")}'`
  const dir = mkdtempSync(join(os.tmpdir(), 'land-clock-'))
  try {
    // The command ends with code 7 after its first word's milliseconds; with a second word it writes that line after a second.
    writeFileSync(join(dir, 'child.mjs'), [
      'const [ms, line] = process.argv.slice(2)',
      "if (line) setTimeout(() => console.log(line.replaceAll('_', ' ')), 1000)",
      'setTimeout(() => process.exit(7), Number(ms))',
    ].join('\n'))
    const harness = join(dir, 'clock.ps1')
    writeFileSync(harness, [
      "$ErrorActionPreference = 'Stop'",
      'Set-StrictMode -Version 2.0',
      ...['ConvertTo-Arg', 'Stop-Tree', 'Invoke-Native', 'Invoke-Landing', 'Say', 'Span-Words', 'Read-NewText', 'Get-SleepGapMs', 'Get-SleptMinutes', 'Get-SleptStretch', 'Write-SleptNote', 'Invoke-GateCommand'].map(fn),
      "function Update-LockBeat([bool]$MustHold = $false, [string]$Phase = '') {}",
      'function Stop-GateTree([System.Diagnostics.Process]$Root) { Stop-Tree $Root.Id }',
      `$script:work = ${psWord(ROOT)}`,
      `$node = ${psWord(process.execPath)}`,
      `$dir = ${psWord(dir)}`,
      '$pollMs = 50; $lockBeatSeconds = 1000000000; $gateMinutes = [double]60; $gateQueueMinutes = [double]120',
      '$script:gateCameAt = 0; $script:sleepGapMs = $null; $script:sleptTotalMs = [double]0',
      // Asked before the clock below takes over.
      '"gap=$(Get-SleepGapMs)"',
      // The wall clock: $step seconds at every read, and five hours more at read $jumpAt (a sleep of the PC).
      'function Get-Date { $script:calls += 1; $script:clock = $script:clock.AddSeconds($script:step); if ($script:calls -eq $script:jumpAt) { $script:clock = $script:clock.AddHours(5) }; if ($script:calls -eq $script:againAt) { $script:clock = $script:clock.AddHours(2) }; return $script:clock }',
      // Called at the moment the gate's clock starts: from then on each read is $slowStep seconds (110: under the threshold, so no sleep).
      'function Start-HandOffPlace([long]$At, [string]$WorkDir) { $script:slotAt = $script:calls; $script:step = $script:slowStep }',
      'function Play([string]$Name, [string]$First, [int]$JumpAt, [double]$SlowStep, [string]$Words, [int]$AgainAt = 0) {',
      "  $script:calls = 0; $script:slotAt = 0; $script:clock = [datetime]'2026-11-30T09:41:41'; $script:step = 1; $script:slowStep = $SlowStep; $script:jumpAt = $JumpAt; $script:againAt = $AgainAt",
      '  $log = Join-Path $dir "$Name.log"',
      '  $script:gateLog = Join-Path $dir "$Name.gate.log"',
      '  [System.IO.File]::WriteAllText($script:gateLog, "")',
      // Written before the launch, so the first look reads it.
      '  [System.IO.File]::WriteAllText($log, "$First`r`n")',
      '  $code = Invoke-GateCommand "`"$node`" child.mjs $Words" $dir $log 0 -HoldPlace',
      '  $text = [System.IO.File]::ReadAllText($log)',
      '  $tail = ($text.Trim() -split "`n")[-1].Trim()',
      '  "$Name gatelog=$([System.IO.File]::ReadAllText($script:gateLog).Trim())"',
      '  "$Name code=$code looks=$($script:calls - $script:slotAt) said=$tail"',
      '}',
      "Play 'sleptGate' 'one-at-a-time: gate runs now (waited 0 s)' 10 1 '2000'",
      "Play 'sleptQueue' 'waiting for yield:other in C:\\x (since 09:00)' 10 1 '2000'",
      "Play 'twoSleeps' 'one-at-a-time: gate runs now (waited 0 s)' 10 1 '2500' 15",
      "Play 'slowGate' 'one-at-a-time: gate runs now (waited 0 s)' 0 110 '60000'",
      "Play 'slowAfterSleep' 'one-at-a-time: gate runs now (waited 0 s)' 10 110 '60000'",
      "Play 'sleptBeforeSlot' 'waiting for yield:other in C:\\x (since 09:00)' 5 110 '60000 one-at-a-time:_gate_runs_now'",
    ].join('\r\n'))
    const { NODE_TEST_CONTEXT: _context, ...env } = process.env
    const ran = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', harness], { encoding: 'utf8', windowsHide: true, timeout: 150_000, env })
    const said = ran.stdout + ran.stderr
    const of = name => new RegExp(`^${name} code=(-?\\d+) looks=(\\d+) said=(.*?)\\r?$`, 'm').exec(ran.stdout) ?? assert.fail(`${name}: ${said}`)
    assert.match(ran.stdout, new RegExp(`^gap=${sleepGapOf(50)}\\r?$`, 'm'), said)
    assert.equal(of('sleptGate')[1], '7', `a gate that spans a sleep ends with its own code: ${said}`)
    assert.equal(of('sleptQueue')[1], '7', `so does one that waits for its slot: ${said}`)
    assert.equal(of('twoSleeps')[1], '7', said)
    // Each stretch with its length and when it began is said at once; the gate log has them all, with the go-live's total so far.
    const spoken = [...ran.stdout.matchAll(/^note: the clocks of this run leave out (\d+) minutes from \d\d:\d\d:\d\d \(the PC slept, or a look hung\)\r?$/gm)].map(one => Number(one[1]))
    assert.deepEqual(spoken.map(one => Math.round(one / 60)), [5, 5, 5, 2, 5, 5], said)
    const logged = name => new RegExp(`^${name} gatelog=(.*?)\\r?$`, 'm').exec(ran.stdout)?.[1] ?? assert.fail(`${name}: ${said}`)
    const note = text => /^note: the clocks of this run left out (.+); in this go-live so far: (\d+) minutes$/.exec(text) ?? assert.fail(text)
    assert.equal(logged('slowGate'), '', 'nothing left out, nothing said')
    assert.match(note(logged('sleptGate'))[1], /^30\d minutes from 09:4\d:\d\d$/)
    assert.match(note(logged('twoSleeps'))[1], /^30\d minutes from 09:4\d:\d\d, 12\d minutes from 14:4\d:\d\d$/)
    const totals = ['sleptGate', 'sleptQueue', 'twoSleeps', 'slowAfterSleep', 'sleptBeforeSlot'].map(name => Math.round(Number(note(logged(name))[2]) / 60))
    assert.deepEqual(totals, [5, 10, 17, 22, 27], 'the total grows over the commands of one go-live (the gate, its reruns)')
    // 60 minutes at 110 s a look: the 33rd look after the clock started (the sleeps add none, before the slot or after it).
    for (const name of ['slowGate', 'slowAfterSleep', 'sleptBeforeSlot']) {
      const [, code, looks, words] = of(name)
      assert.equal(code, '-1', `${name}: ${said}`)
      assert.equal(words, 'the gate ran longer than 60 minutes after it got its slot and was stopped')
      assert.ok(Number(looks) >= 32 && Number(looks) <= 36, `${name} was stopped after ${looks} looks: ${said}`)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
})
