// B1791 (chat 1 and the person, 2026-12-05; Q992, 2026-12-06): a go-live on Low is no longer stopped at the main run's 20 minutes.
// Low runs the tests on 2 cores at Idle beside the person's game; the three Low go-lives of the logs (b1704 12-02, b1758 and b1779
// 12-05) were each stopped at 20 minutes with nothing red, and needed about 3.6, 7.7 and 3.6 times that (logs/b1791/factor.mjs).
// Once the PC was on Low in a go-live, the main run's and the reruns' limits are LOW_FACTOR_MAX (6) times longer; Full keeps 20.
// The level is data/cpu.json's (the person's), asked at a run's launch and then once a minute; the levels seen only grow.
import '../src/gitEnv.mjs' // first (F125)
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { LOW_FACTOR_MAX, checkOf, gateFactor, levelsSeen } from '../src/landing.mjs'
import { STALL_MS, runTests } from '../tools/test.mjs'

for (const name of ['HEAVY_RUN_PRIORITY', 'HEAVY_RUN_MASK', 'HEAVY_RUN_CORES']) delete process.env[name]

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const LAND = readFileSync(join(ROOT, 'tools', 'land.ps1'), 'utf8').replace(/\r\n/g, '\n')

// Mutants: the level ignored (Low gives 1), a factor over 6 taken, a factor under 1 taken, the levels cut back on a switch to Full.
test('the rule: Low among the levels seen gives LOW_FACTOR_MAX (6, or less when asked, never more); Full alone gives 1; the levels only grow', () => {
  assert.equal(LOW_FACTOR_MAX, 6, 'Q992: 6 times, 120 minutes for the main run on Low')
  assert.equal(gateFactor(['full']), 1)
  assert.equal(gateFactor([]), 1)
  assert.equal(gateFactor(['low']), 6)
  assert.equal(gateFactor(['full', 'low']), 6)
  assert.equal(gateFactor(['low'], 3), 3, "a test's -Config may ask less")
  assert.equal(gateFactor(['low'], 9), 6, 'never more than the person allowed')
  for (const wrong of [0.5, Number.NaN, 'x', undefined]) assert.equal(gateFactor(['low'], wrong), 6, String(wrong))
  assert.deepEqual(levelsSeen([], 'full'), ['full'])
  assert.deepEqual(levelsSeen(['low'], 'full'), ['low', 'full'], 'a switch back to Full keeps Low')
  assert.deepEqual(levelsSeen(['full'], 'low'), ['full', 'low'])
  assert.deepEqual(levelsSeen(['full', 'low'], 'low'), ['full', 'low'])
  assert.deepEqual(levelsSeen(['low'], null), ['low'], 'a file not read adds nothing')
  assert.deepEqual(levelsSeen(['odd', 'low'], 'other'), ['low'])
})

// Mutants: the limit line not read, read from the first line instead of the last, a level other than full and low taken.
test('checkOf reads the limit the main run had and the level it went by, for the landing line; null without the line', () => {
  assert.equal(checkOf('main run: 7.9 min awake\n').limit, null)
  assert.deepEqual(checkOf('main run limit: 20 min, CPU level full\n').limit, { minutes: 20, level: 'full' })
  assert.deepEqual(checkOf('main run limit: 20 min, CPU level full\nmain run limit: 120 min, CPU level low\r\n').limit, { minutes: 120, level: 'low' })
  assert.deepEqual(checkOf('main run limit: 0.12 min, CPU level low\n').limit, { minutes: 0.12, level: 'low' })
  assert.equal(checkOf('main run limit: 20 min, CPU level high\n').limit, null)
})

// Mutants: the level not read from the file (always full), a file that is not there read as Low, an old word not read, the seen levels left out.
test('landing.mjs gate-limit: the person\'s level from data/cpu.json (src/cpu.mjs readKept), the levels seen with it, the factor, and what Low would give', () => {
  const dir = mkdtempSync(join(os.tmpdir(), 'gate-limit-'))
  try {
    const ask = (text, ...more) => {
      const file = join(dir, 'cpu.json')
      if (text === null) rmSync(file, { force: true })
      else writeFileSync(file, text)
      const ran = spawnSync(process.execPath, [join(ROOT, 'tools', 'landing.mjs'), 'gate-limit', '--file', file, ...more], { encoding: 'utf8', windowsHide: true })
      assert.equal(ran.status, 0, ran.stderr)
      return JSON.parse(ran.stdout)
    }
    assert.deepEqual(ask('{"level":"low","at":1}'), { level: 'low', levels: ['low'], factor: 6, low: 6, why: null })
    assert.deepEqual(ask('{"level":"full"}'), { level: 'full', levels: ['full'], factor: 1, low: 6, why: null })
    assert.deepEqual(ask('{"level":"strong"}', '--seen', 'full'), { level: 'low', levels: ['full', 'low'], factor: 6, low: 6, why: null }, 'an older word for Low')
    assert.deepEqual(ask('{"level":"full"}', '--seen', 'low'), { level: 'full', levels: ['low', 'full'], factor: 6, low: 6, why: null })
    assert.deepEqual(ask(null), { level: 'full', levels: ['full'], factor: 1, low: 6, why: null }, "no file: the board's default, Full")
    assert.deepEqual(ask('{"level":"low"}', '--factor', '9'), { level: 'low', levels: ['low'], factor: 6, low: 6, why: null })
    assert.deepEqual(ask('{"level":"low"}', '--factor', '2'), { level: 'low', levels: ['low'], factor: 2, low: 2, why: null })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// Mutants: the main run without it, its line not written, the daily run or the mod check with it (Q992 is for the main run and the reruns).
test('the wiring: the main run and the reruns go by the level, the line follows the main run, the daily run and the mod check keep theirs', () => {
  assert.match(LAND, /^ {4}\$code = Invoke-GateCommand \$gateBoardCommand \$temp \$script:gateLog -HoldPlace -Minutes \$gateMinutes -Events \$mainEvents -LevelLimit\n {4}Write-LimitLine \$gateMinutes\n/m)
  const calls = [...LAND.matchAll(/^\s*\$\w+ = Invoke-GateCommand (.+)$/gm)].map(one => one[1])
  assert.equal(calls.length, 4)
  assert.deepEqual(calls.map(one => / -LevelLimit\b/.test(one)), [true, false, true, false], 'the rerun, the daily run, the main run, the mod check')
})

const fn = (name) => {
  const from = LAND.search(new RegExp(`^function ${name}[ ({]`, 'm'))
  assert.ok(from >= 0, `land.ps1 has ${name}`)
  const line = LAND.slice(from, LAND.indexOf('\n', from))
  return line.endsWith('}') ? line : LAND.slice(from, LAND.indexOf('\n}\n', from) + 3)
}
const psWord = text => `'${text.replace(/'/g, "''")}'`

// land.ps1's own Invoke-GateCommand, Update-GateLevel and Start-HandOffPlace, with a wall clock that moves 20 s at every read and the
// real landing.mjs reading a data/cpu.json the harness writes (and changes at a given read). The limits: 1 minute Full, 6 on Low.
// Mutants: the level ignored; the factor cut back on a switch to Full; the level read only at the launch; read at every look; the
// hand-off cap at the old sum; the queue's own cap left at its 120; the words without the level; the line without the level.
test('land.ps1, real, with a fake clock: Full keeps its limit, Low gives 6 times it, a switch to Full keeps it, a switch to Low is seen within a minute; the level is read once a minute; the cap, the words and the line', { timeout: 120_000, skip: process.platform !== 'win32' && 'land.ps1 is PowerShell on Windows' }, () => {
  const dir = mkdtempSync(join(os.tmpdir(), 'low-limit-'))
  try {
    writeFileSync(join(dir, 'child.mjs'), "console.log(`cap ${process.env.HEAVY_RUN_MAX_MS}`)\nsetTimeout(() => process.exit(7), Number(process.argv[2]))\n")
    mkdirSync(join(dir, 'hold', 'tools'), { recursive: true })
    writeFileSync(join(dir, 'hold', 'tools', 'one-at-a-time.mjs'), '')
    const harness = join(dir, 'low.ps1')
    writeFileSync(harness, [
      "$ErrorActionPreference = 'Stop'",
      'Set-StrictMode -Version 2.0',
      ...['ConvertTo-Arg', 'Stop-Tree', 'Invoke-Native', 'Say', 'Span-Words', 'Read-NewText', 'Get-SleepGapMs', 'Get-SleptMinutes', 'Get-SleptStretch', 'Add-Words', 'Write-SleptNote', 'Start-HandOffPlace', 'Restore-HandOffPlace', 'Update-GateLevel', 'Get-LimitWords', 'Write-LimitLine', 'Invoke-RerunAlone', 'Invoke-GateCommand'].map(fn),
      fn('Invoke-Landing').replace('function Invoke-Landing(', 'function Invoke-RealLanding('),
      "function Invoke-Landing([string[]]$LandingArgs) { if ($LandingArgs[0] -eq 'gate-limit') { $script:asks += 1 }; return Invoke-RealLanding $LandingArgs }",
      "function Update-LockBeat([bool]$MustHold = $false, [string]$Phase = '') {}",
      'function Stop-GateTree([System.Diagnostics.Process]$Root) { Stop-Tree $Root.Id }',
      `$script:work = ${psWord(ROOT)}`,
      `$node = ${psWord(process.execPath)}; $script:node = $node`,
      `$dir = ${psWord(dir)}`,
      '$script:gateTemp = Join-Path $dir "hold"; $script:dataDir = $dir; $script:cpu = Join-Path $dir "cpu.json"; $lockFile = Join-Path $dir "landing.lock"; $script:lowFactor = $null',
      '$pollMs = 50; $lockBeatSeconds = 60; $gateQueueMinutes = [double]120',
      '$gateMinutes = [double]1; $rerunMinutes = [double]1; $dailyMinutes = [double]0.5; $modMinutes = [double]0.5; $handOffSpareMinutes = [double]1',
      '$script:gateCameAt = 5; $script:sleepGapMs = $null; $script:sleptTotalMs = [double]0; $script:sleptCount = 0; $script:handOffAgain = 0; $script:handOff = $null',
      "$gateFileCommand = \"`\"$node`\" child.mjs 120000 {file}\"",
      '"gap=$(Get-SleepGapMs)"',
      'function Get-Date { $script:calls += 1; $script:clock = $script:clock.AddSeconds(20); if ($script:calls -eq $script:switchAt) { [System.IO.File]::WriteAllText($script:cpu, "{`"level`":`"$($script:switchTo)`"}") }; return $script:clock }',
      'function Reset([string]$Name, [string]$Level, [int]$SwitchAt, [string]$SwitchTo) {',
      "  $script:calls = 0; $script:asks = 0; $script:clock = [datetime]'2026-12-06T20:00:00'; $script:switchAt = $SwitchAt; $script:switchTo = $SwitchTo",
      '  $script:gateLevels = @(); $script:gateFactor = [double]1; $script:lowFactorOf = [double]1; $script:handOff = $null',
      '  [System.IO.File]::WriteAllText($script:cpu, "{`"level`":`"$Level`"}")',
      '  $script:gateLog = Join-Path $dir "$Name.log"',
      '  [System.IO.File]::WriteAllText($script:gateLog, "one-at-a-time: gate runs now (waited 0 s)`r`n")',
      '}',
      'function Said([string]$Name, $Code) {',
      '  $text = [System.IO.File]::ReadAllText($script:gateLog)',
      "  $stop = ($text -split \"`n\" | Where-Object { $_ -match '^the gate ran longer' } | Select-Object -Last 1)",
      "  if ($null -eq $stop) { $stop = '' }",
      "  $cap = if ($null -ne $script:handOff) { [regex]::Match($script:handOff.StartInfo.Arguments, '--max-ms (\\d+)').Groups[1].Value } else { 'none' }",
      '  if ($null -ne $script:handOff) { $null = $script:handOff.WaitForExit(10000) }',
      '  "$Name code=$Code looks=$($script:calls) asks=$($script:asks) cap=$cap said=$($stop.Trim())"',
      '}',
      'function Play([string]$Name, [string]$Level, [int]$SwitchAt = 0, [string]$SwitchTo = "") {',
      '  Reset $Name $Level $SwitchAt $SwitchTo',
      '  $code = Invoke-GateCommand "`"$node`" child.mjs 120000" $dir $script:gateLog 5 -HoldPlace -Minutes $gateMinutes -LevelLimit -HoldDir (Join-Path $dir "hold")',
      '  Write-LimitLine $gateMinutes',
      '  Said $Name $code',
      '}',
      "Play 'full' 'full'",
      "Play 'low' 'low'",
      "Play 'lowThenFull' 'low' 5 'full'",
      "Play 'fullThenLow' 'full' 4 'low'",
      // The reruns share their limit, as Low makes it: 6 minutes, of which 2 are used; on Full, 1 minute was all and none starts.
      "Reset 'rerunLow' 'low' 0 ''; $script:rerunUsed = [double]2; $code = Invoke-RerunAlone 'f.test.mjs' $dir $script:gateLog ''; Said 'rerunLow' $code",
      "Reset 'rerunFull' 'full' 0 ''; $script:rerunUsed = [double]2; $code = Invoke-RerunAlone 'f.test.mjs' $dir $script:gateLog ''; Said 'rerunFull' $code",
    ].join('\r\n'))
    const { NODE_TEST_CONTEXT: _context, ...env } = process.env
    const ran = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', harness], { encoding: 'utf8', windowsHide: true, timeout: 110_000, env })
    const said = ran.stdout + ran.stderr
    const of = name => {
      const found = new RegExp(`^${name} code=(-?\\d+) looks=(\\d+) asks=(\\d+) cap=(\\w+) said=(.*?)\\r?$`, 'm').exec(ran.stdout) ?? assert.fail(`${name}: ${said}`)
      return { code: Number(found[1]), looks: Number(found[2]), asks: Number(found[3]), cap: found[4], words: found[5], log: readFileSync(join(dir, `${name}.log`), 'utf8') }
    }
    const full = of('full')
    const low = of('low')
    // The clock starts at the third read (the launch, the beat, the first look sees "runs now"); 20 s a look: past 60 s at the 7th, past 360 at the 22nd.
    assert.deepEqual([full.code, full.looks, full.words], [-1, 7, 'the gate ran longer than 1 minutes after it got its slot and was stopped'], `Full keeps its limit and its words: ${said}`)
    assert.deepEqual([low.code, low.looks, low.words], [-1, 22, 'the gate ran longer than 6 minutes (CPU level low) after it got its slot and was stopped'], `Low: 6 times it, and the words say why: ${said}`)
    assert.deepEqual([of('lowThenFull').looks, of('lowThenFull').words], [22, low.words], `a switch to Full keeps Low's limit: ${said}`)
    assert.deepEqual([of('fullThenLow').looks, of('fullThenLow').words], [22, low.words], `a switch to Low, made before the Full limit, is read at the next minute: ${said}`)
    // At the launch, then each 60 s of the clock (every third look): never at every look.
    assert.equal(full.asks, 2, said)
    assert.equal(low.asks, 7, said)
    assert.ok(low.asks * 3 <= low.looks + 2, `at most one read a minute: ${low.asks} reads in ${low.looks} looks`)
    // The hand-off place stands for the main run and the reruns as Low makes them (6 x 2 minutes), the daily run, the mod check and the
    // spare: 14 minutes, also when the run started on Full. The queue's own cap of the run is its limit on Low and 5 minutes: 11.
    for (const one of [full, low]) {
      assert.equal(one.cap, String(14 * 60000), said)
      assert.match(one.log, new RegExp(`^cap ${11 * 60000}\\r?$`, 'm'), 'the queue stops it only after this clock would')
    }
    // The line for the landing line, read back by check-of as land.ps1 asks it.
    const checked = name => JSON.parse(spawnSync(process.execPath, [join(ROOT, 'tools', 'landing.mjs'), 'check-of', '--file', join(dir, `${name}.log`)], { encoding: 'utf8', windowsHide: true }).stdout).limit
    assert.deepEqual(checked('full'), { minutes: 1, level: 'full' })
    assert.deepEqual(checked('low'), { minutes: 6, level: 'low' })
    assert.deepEqual(checked('lowThenFull'), { minutes: 6, level: 'low' })
    // The reruns: 4 of Low's 6 minutes left (past 240 s at the 16th read); on Full nothing is left, and the words say the limit.
    const rerunLow = of('rerunLow')
    assert.deepEqual([rerunLow.code, rerunLow.looks, rerunLow.words], [-1, 16, 'the gate ran longer than 6 minutes (CPU level low) (all reruns together) after it got its slot and was stopped'], said)
    const rerunFull = of('rerunFull')
    assert.equal(rerunFull.code, -1, said)
    assert.equal(rerunFull.log.trim(), 'the gate ran longer than 1 minutes (all reruns together) before this rerun could start and was stopped')
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
})

// The stall watch is the runner's own, and Low changes nothing of it. Mutant: a stall watch that grows with the level.
test('on Low (the fence\'s Idle) a run with no output is still stopped by the 15-minute stall watch', { timeout: 60_000 }, async () => {
  assert.equal(STALL_MS, 15 * 60 * 1000)
  const child = new EventEmitter()
  child.stdout = new PassThrough()
  child.stderr = new PassThrough()
  let time = Date.parse('2026-12-06T20:00:00Z')
  let reads = 0
  let stalledAt = null
  let text = ''
  const now = () => {
    reads += 1
    if (reads === 300) setImmediate(() => child.emit('close', 99))
    return (time += 60_000)
  }
  const out = {
    write(chunk) {
      text += String(chunk)
      if (stalledAt === null && /^stalled: /m.test(String(chunk))) {
        stalledAt = reads
        setImmediate(() => child.emit('close', 1))
      }
      return true
    },
  }
  const code = await runTests({
    files: ['test/a.test.mjs'], cores: 2, start: () => child, setPriority: () => {}, watchMs: 5, now, out, err: out, cwd: os.tmpdir(),
    env: { WORKER_BOARD_HOME: join(os.tmpdir(), `no-boards-${process.pid}`), HEAVY_RUN_PRIORITY: 'Idle', HEAVY_RUN_CORES: '2' },
  })
  assert.equal(code, 1, text)
  assert.match(text, /^stalled: no test output for 15 minutes/m)
  assert.ok(stalledAt >= 15 && stalledAt <= 18, `at read ${stalledAt}`)
})
