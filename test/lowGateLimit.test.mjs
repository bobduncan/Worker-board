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

import { GATE_LIMITS, LOW_FACTOR_MAX, checkOf, gateFactor, landingCapMs, levelsSeen } from '../src/landing.mjs'
import { LANDING_CAP_MS } from '../src/work/goliveLine.mjs'
import { BEAT_MS, HOLD_MAX_MS, sleepGapOf, whyStale } from '../tools/one-at-a-time.mjs'
import { STALL_MS, runTests } from '../tools/test.mjs'

for (const name of ['HEAVY_RUN_PRIORITY', 'HEAVY_RUN_MASK', 'HEAVY_RUN_CORES']) delete process.env[name]

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const LAND = readFileSync(join(ROOT, 'tools', 'land.ps1'), 'utf8').replace(/\r\n/g, '\n')
// A text check of land.ps1 that fails with a short line: assert.match would print the whole script, whose words of time limits read
// as a run stopped by one (tools/pieces.mjs answerOf).
const has = pattern => assert.ok(pattern.test(LAND), `land.ps1 has no line like ${String(pattern).slice(0, 120)}`)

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
    assert.deepEqual(ask('{"level":"low","at":1}'), { level: 'low', levels: ['low'], factor: 6, low: 6, gapMs: 180000, beatMs: 60000, why: null })
    assert.deepEqual(ask('{"level":"full"}'), { level: 'full', levels: ['full'], factor: 1, low: 6, gapMs: 180000, beatMs: 60000, why: null })
    assert.deepEqual(ask('{"level":"strong"}', '--seen', 'full'), { level: 'low', levels: ['full', 'low'], factor: 6, low: 6, gapMs: 180000, beatMs: 60000, why: null }, 'an older word for Low')
    assert.deepEqual(ask('{"level":"full"}', '--seen', 'low'), { level: 'full', levels: ['low', 'full'], factor: 6, low: 6, gapMs: 180000, beatMs: 60000, why: null })
    assert.deepEqual(ask(null), { level: 'full', levels: ['full'], factor: 1, low: 6, gapMs: 180000, beatMs: 60000, why: null }, "no file: the board's default, Full")
    assert.deepEqual(ask('{"level":"low"}', '--factor', '9'), { level: 'low', levels: ['low'], factor: 6, low: 6, gapMs: 180000, beatMs: 60000, why: null })
    assert.deepEqual(ask('{"level":"low"}', '--factor', '2'), { level: 'low', levels: ['low'], factor: 2, low: 2, gapMs: 180000, beatMs: 60000, why: null })
    // Chat 1's review: config.json's cpuLimit is the default when data/cpu.json keeps none, as the board reads it (server.mjs cpuLimiter).
    const config = join(dir, 'config.json')
    writeFileSync(config, '{"cpuLimit":"low"}')
    assert.deepEqual(ask(null, '--config', config), { level: 'low', levels: ['low'], factor: 6, low: 6, gapMs: 180000, beatMs: 60000, why: null })
    assert.deepEqual(ask('{"level":"full"}', '--config', config), { level: 'full', levels: ['full'], factor: 1, low: 6, gapMs: 180000, beatMs: 60000, why: null }, 'the kept level goes first')
    assert.deepEqual(ask(null, '--config', join(dir, 'none.json')), { level: 'full', levels: ['full'], factor: 1, low: 6, gapMs: 180000, beatMs: 60000, why: null })
    // Without --file nothing is read: the factors alone (land.ps1's start), the queue holder's threshold among them.
    const start = spawnSync(process.execPath, [join(ROOT, 'tools', 'landing.mjs'), 'gate-limit', '--factor', '3'], { encoding: 'utf8', windowsHide: true })
    assert.deepEqual(JSON.parse(start.stdout), { level: null, levels: [], factor: 1, low: 3, gapMs: sleepGapOf(BEAT_MS), beatMs: BEAT_MS, why: null })
    // A file that cannot be read adds no level and says why.
    mkdirSync(join(dir, 'folder.json'))
    const held = JSON.parse(spawnSync(process.execPath, [join(ROOT, 'tools', 'landing.mjs'), 'gate-limit', '--file', join(dir, 'folder.json'), '--seen', 'low'], { encoding: 'utf8', windowsHide: true }).stdout)
    assert.deepEqual([held.level, held.levels, held.factor], [null, ['low'], 6])
    assert.match(held.why, /^the PC's level could not be read: EISDIR/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// Mutants: the main run without it, its line not written, the daily run with it, the mod check without it (chat 1's review: it can refuse).
test('the wiring: the main run, the reruns and the mod check go by the level, the line follows the main run, the daily run keeps its own', () => {
  // The factors first (Low's caps from the start), then the main run with its level, then its line.
  has(/^ {4}Initialize-GateFactor\n {4}\$script:gateCameAt = \[DateTimeOffset\]::UtcNow\.ToUnixTimeMilliseconds\(\)\n {4}\$code = Invoke-GateCommand \$gateBoardCommand \$temp \$script:gateLog -HoldPlace -Minutes \$gateMinutes -Events \$mainEvents -LevelLimit\n {4}Write-LimitLine \$gateMinutes\n/m)
  const calls = [...LAND.matchAll(/^\s*\$\w+ = Invoke-GateCommand (.+)$/gm)].map(one => one[1])
  assert.equal(calls.length, 4)
  assert.deepEqual(calls.map(one => / -LevelLimit\b/.test(one)), [true, false, true, true], 'the rerun, the daily run, the main run, the mod check (it can refuse a go-live too)')
})

// B1791 (chat 1's review): the limits as land.ps1 sets them are src/landing.mjs GATE_LIMITS, the go-live line's cap is made from them,
// and the queue's own cap of a level run (its Low limit and 5 minutes) is under the waiters' hold cap. Mutants: a number of one changed,
// the line's cap at its old 4 hours, a queue cap past the waiters'.
test('the limits: land.ps1\'s are GATE_LIMITS; the go-live line\'s cap is made from them as Low makes them; a level run\'s queue cap is under the waiters\' hold cap', () => {
  for (const [name, minutes] of Object.entries(GATE_LIMITS)) {
    const set = new RegExp(`^\\$${name} = \\[double\\](\\d+)$`, 'm').exec(LAND)
    assert.equal(Number(set?.[1]), minutes, name)
  }
  // Chat 1's review: land.ps1 starts with what Low would give, before landing.mjs answers anything.
  assert.equal(Number(/^\$lowFactorMax = \[double\](\d+)$/m.exec(LAND)?.[1]), LOW_FACTOR_MAX)
  has(/^\$script:lowFactorOf = \$lowFactorMax$/m)
  has(/^ {2}\$script:lowFactor = Get-Setting 'lowFactor' \$script:lowFactor\n {2}Set-LowFactorStart\n/m)
  assert.equal(landingCapMs(GATE_LIMITS, 1), 4 * 60 * 60_000, 'Full: the 4 hours of before')
  assert.equal(LANDING_CAP_MS, landingCapMs())
  assert.equal(LANDING_CAP_MS, 9 * 60 * 60_000)
  has(/^ {2}if \(\$LevelLimit\) \{ \$psi\.EnvironmentVariables\['HEAVY_RUN_MAX_MS'\] = \[string\]\[long\]\(\(\$Minutes \* \$script:lowFactorOf \+ 5\) \* 60000\) \}$/m)
  const now = Date.parse('2026-12-06T20:00:00Z')
  const held = minutes => ({ pid: 1, label: 'test', cwd: 'x', since: new Date(now - minutes * 60_000).toISOString(), startedAt: new Date(now).toISOString(), beat: new Date(now).toISOString() })
  const queueCap = Math.max(GATE_LIMITS.gateMinutes, GATE_LIMITS.rerunMinutes, GATE_LIMITS.modMinutes) * LOW_FACTOR_MAX + 5
  assert.equal(queueCap, 125)
  assert.equal(whyStale(held(queueCap), now, () => true), null, 'no waiter frees the slot of a level run before its own cap stops it')
  assert.ok(HOLD_MAX_MS < queueCap * 60_000, 'and the queue\'s default cap would have stopped it at the Low limit')
})

const fn = (name) => {
  const from = LAND.search(new RegExp(`^function ${name}[ ({]`, 'm'))
  assert.ok(from >= 0, `land.ps1 has ${name}`)
  const line = LAND.slice(from, LAND.indexOf('\n', from))
  return line.endsWith('}') ? line : LAND.slice(from, LAND.indexOf('\n}\n', from) + 3)
}
const psWord = text => `'${text.replace(/'/g, "''")}'`

// land.ps1's own Invoke-GateCommand, Initialize-GateFactor, Update-GateLevel and Start-HandOffPlace, with a wall clock that moves $Step s
// at every read and the real landing.mjs reading a data/cpu.json the harness writes (and changes at a given read). The limits: 1 minute
// Full, 6 on Low. Mutants: the level ignored; the factor cut back on a switch to Full; the level read only at the launch; read at every
// look; the hand-off cap at the old sum; the queue's own cap left at its 120; the words or the line without the level; a factor asked
// for not taken; the caps at Full's until a level was read; a failed read that changes the factor, is not said, or said twice; a level
// run whose look of 150 s (under the queue's threshold of 180) is left out as a sleep; a rerun that asks twice.
test('land.ps1, real, with a fake clock: Full keeps its limit, Low gives 6 times it (or what -Config asks), a switch to Full keeps it, a switch to Low is seen within a minute; the level is read once a minute; a failed read keeps the factor and is said once; the caps, the words and the line', { timeout: 200_000, skip: process.platform !== 'win32' && 'land.ps1 is PowerShell on Windows' }, () => {
  const dir = mkdtempSync(join(os.tmpdir(), 'low-limit-'))
  try {
    writeFileSync(join(dir, 'child.mjs'), "console.log(`cap ${process.env.HEAVY_RUN_MAX_MS}`)\nsetTimeout(() => process.exit(7), Number(process.argv[2]))\n")
    mkdirSync(join(dir, 'hold', 'tools'), { recursive: true })
    writeFileSync(join(dir, 'hold', 'tools', 'one-at-a-time.mjs'), '')
    const harness = join(dir, 'low.ps1')
    writeFileSync(harness, [
      "$ErrorActionPreference = 'Stop'",
      'Set-StrictMode -Version 2.0',
      ...['ConvertTo-Arg', 'Stop-Tree', 'Invoke-Native', 'Say', 'Span-Words', 'Read-NewText', 'Get-SleepGapMs', 'Get-SleptMinutes', 'Get-SleptStretch', 'Add-Words', 'Write-SleptNote', 'Start-HandOffPlace', 'Restore-HandOffPlace', 'Set-LowFactorStart', 'Initialize-GateFactor', 'Update-GateLevel', 'Save-LevelWhy', 'Write-LevelWhy', 'Get-LimitWords', 'Write-LimitLine', 'Invoke-RerunAlone', 'Write-StopTime', 'Invoke-GateCommand'].map(fn),
      fn('Invoke-Landing').replace('function Invoke-Landing(', 'function Invoke-RealLanding('),
      // Counts the reads of the level (gate-limit with a file); from $silentFrom on they answer nothing, as a broken node would.
      "function Invoke-Landing([string[]]$LandingArgs) { if ($LandingArgs[0] -eq 'gate-limit') { if ($LandingArgs -contains '--file') { $script:asks += 1 }; if ($script:silentFrom -ne 0 -and $script:calls -ge $script:silentFrom) { return @{ code = 1; json = $null; err = 'made silent'; out = '' } } }; return Invoke-RealLanding $LandingArgs }",
      // land.ps1's own maximum, as its top line sets it.
      /^\$lowFactorMax = \[double\]\d+$/m.exec(LAND)[0],
      "function Update-LockBeat([bool]$MustHold = $false, [string]$Phase = '') {}",
      'function Stop-GateTree([System.Diagnostics.Process]$Root) { Stop-Tree $Root.Id }',
      `$script:work = ${psWord(ROOT)}`,
      `$node = ${psWord(process.execPath)}; $script:node = $node`,
      `$dir = ${psWord(dir)}`,
      '$script:gateTemp = Join-Path $dir "hold"; $script:dataDir = $dir; $script:mainDir = $dir; $script:cpu = Join-Path $dir "cpu.json"; $lockFile = Join-Path $dir "landing.lock"',
      '$pollMs = 50; $lockBeatSeconds = 60; $gateQueueMinutes = [double]120',
      '$gateMinutes = [double]1; $rerunMinutes = [double]1; $dailyMinutes = [double]0.5; $modMinutes = [double]0.5; $handOffSpareMinutes = [double]1',
      '$script:gateCameAt = 5; $script:sleepGapMs = $null; $script:sleptTotalMs = [double]0; $script:sleptCount = 0; $script:handOffAgain = 0; $script:handOff = $null',
      "$gateFileCommand = \"`\"$node`\" child.mjs 120000 {file}\"",
      '"gap=$(Get-SleepGapMs)"',
      // Every $jumpEvery-th look after the first a sleep of 10 minutes is added (a gap well over the queue's 180 s).
      'function Get-Date { $script:calls += 1; $script:clock = $script:clock.AddSeconds($script:step); if ($script:jumpEvery -gt 0 -and $script:calls -gt 3 -and (($script:calls - 3) % $script:jumpEvery) -eq 0) { $script:clock = $script:clock.AddSeconds(600) }; if ($script:calls -eq $script:switchAt) { [System.IO.File]::WriteAllText($script:cpu, "{`"level`":`"$($script:switchTo)`"}") }; return $script:clock }',
      'function Reset([string]$Name, [string]$Level, [int]$SwitchAt = 0, [string]$SwitchTo = "", [double]$Step = 20, [int]$SilentFrom = 0, $Factor = $null, [int]$JumpEvery = 0) {',
      "  $script:calls = 0; $script:asks = 0; $script:clock = [datetime]'2026-12-06T20:00:00'; $script:switchAt = $SwitchAt; $script:switchTo = $SwitchTo; $script:step = $Step; $script:silentFrom = $SilentFrom; $script:lowFactor = $Factor; $script:jumpEvery = $JumpEvery",
      // What Initialize-Settings does with the setting: Low's factor from the start.
      '  Set-LowFactorStart',
      '  $script:gateLevels = @(); $script:gateFactor = [double]1; $script:levelGapMs = $null; $script:levelBeatMs = $null; $script:levelWhy = $null; $script:levelWhySaid = $false; $script:handOff = $null',
      '  if (Test-Path -LiteralPath $script:cpu) { Remove-Item -LiteralPath $script:cpu }',
      // A folder where the file should be: reading it throws (EISDIR), as a file Windows holds past readKept's tries would.
      '  if ($Level -eq "folder") { $null = New-Item -ItemType Directory -Path $script:cpu } else { [System.IO.File]::WriteAllText($script:cpu, "{`"level`":`"$Level`"}") }',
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
      // As Invoke-Gate: the factors first, then the main run with its level, then its line.
      'function Play([string]$Name, [string]$Level, [int]$SwitchAt = 0, [string]$SwitchTo = "", [double]$Step = 20, [int]$SilentFrom = 0, $Factor = $null, [int]$ChildMs = 120000, [int]$JumpEvery = 0) {',
      '  Reset $Name $Level $SwitchAt $SwitchTo $Step $SilentFrom $Factor $JumpEvery',
      '  Initialize-GateFactor',
      '  $code = Invoke-GateCommand "`"$node`" child.mjs $ChildMs" $dir $script:gateLog 5 -HoldPlace -Minutes $gateMinutes -LevelLimit -HoldDir (Join-Path $dir "hold")',
      '  Write-LimitLine $gateMinutes',
      '  Said $Name $code',
      '}',
      "Play 'full' 'full'",
      "Play 'low' 'low'",
      "Play 'lowThenFull' 'low' 5 'full'",
      "Play 'fullThenLow' 'full' 4 'low'",
      "Play 'lowTwo' 'low' -Factor 2",
      "Play 'folder' 'folder'",
      // A rerun in the same go-live after it: its own failed reads are not said again.
      "$script:rerunUsed = [double]0; $null = Invoke-RerunAlone 'f.test.mjs' $dir (Join-Path $dir 'folder-rerun.log') ''",
      "Play 'lowThenSilent' 'low' -SilentFrom 4",
      "Play 'silent' 'low' -SilentFrom -1",
      "Play 'slowLooks' 'low' -Step 150 -ChildMs 20000",
      "Play 'lowSleeps' 'low' -JumpEvery 3 -ChildMs 30000",
      // The reruns share their limit, as Low makes it: 6 minutes, of which 2 are used; on Full, 1 minute was all and none starts.
      "Reset 'rerunLow' 'low'; $script:rerunUsed = [double]2; $code = Invoke-RerunAlone 'f.test.mjs' $dir $script:gateLog ''; Said 'rerunLow' $code",
      "Reset 'rerunFull' 'full'; $script:rerunUsed = [double]2; $code = Invoke-RerunAlone 'f.test.mjs' $dir $script:gateLog ''; Said 'rerunFull' $code",
    ].join('\r\n'))
    const { NODE_TEST_CONTEXT: _context, ...env } = process.env
    const ran = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', harness], { encoding: 'utf8', windowsHide: true, timeout: 180_000, env })
    const said = ran.stdout + ran.stderr
    const of = name => {
      const found = new RegExp(`^${name} code=(-?\\d+) looks=(\\d+) asks=(\\d+) cap=(\\w+) said=(.*?)\\r?$`, 'm').exec(ran.stdout) ?? assert.fail(`${name}: ${said}`)
      return { code: Number(found[1]), looks: Number(found[2]), asks: Number(found[3]), cap: found[4], words: found[5], log: readFileSync(join(dir, `${name}.log`), 'utf8') }
    }
    const checked = name => JSON.parse(spawnSync(process.execPath, [join(ROOT, 'tools', 'landing.mjs'), 'check-of', '--file', join(dir, `${name}.log`)], { encoding: 'utf8', windowsHide: true }).stdout).limit
    const notes = one => one.log.split(/\r?\n/).filter(line => line.startsWith('note: '))
    const fullWords = 'the gate ran longer than 1 minutes after it got its slot and was stopped'
    const lowWords = 'the gate ran longer than 6 minutes (CPU level low) after it got its slot and was stopped'
    const full = of('full')
    const low = of('low')
    // The clock starts at the third read (the launch, the beat, the first look sees "runs now"); 20 s a look: past 60 s at the 7th, past 360 at the 22nd.
    assert.deepEqual([full.code, full.looks, full.words], [-1, 7, fullWords], `Full keeps its limit and its words: ${said}`)
    assert.deepEqual([low.code, low.looks, low.words], [-1, 22, lowWords], `Low: 6 times it, and the words say why: ${said}`)
    assert.deepEqual([of('lowThenFull').looks, of('lowThenFull').words], [22, lowWords], `a switch to Full keeps Low's limit: ${said}`)
    assert.deepEqual([of('fullThenLow').looks, of('fullThenLow').words], [22, lowWords], `a switch to Low, made before the Full limit, is read at the next minute: ${said}`)
    // At the launch, then each 60 s of the clock (every third look): never at every look.
    assert.equal(full.asks, 2, said)
    assert.equal(low.asks, 7, said)
    // The hand-off place stands for the main run, the reruns and the mod check as Low makes them (6 x 2.5 minutes), the daily run and the
    // spare: 16.5 minutes, also when the run started on Full. The queue's own cap of the run is its limit on Low and 5 minutes: 11.
    for (const one of [full, low]) {
      assert.equal(one.cap, String(16.5 * 60000), said)
      assert.match(one.log, new RegExp(`^cap ${11 * 60000}\\r?$`, 'm'), 'the queue stops it only after this clock would')
      assert.deepEqual(notes(one), [], 'nothing to say')
    }
    assert.deepEqual(checked('full'), { minutes: 1, level: 'full' })
    assert.deepEqual(checked('low'), { minutes: 6, level: 'low' })
    assert.deepEqual(checked('lowThenFull'), { minutes: 6, level: 'low' })
    // -Config lowFactor 2: 2 minutes (past 120 s at the 10th read), the queue's cap 7, the hand-off place's 2.5 x 2 + 1.5.
    const two = of('lowTwo')
    assert.deepEqual([two.looks, two.words, two.cap], [10, 'the gate ran longer than 2 minutes (CPU level low) after it got its slot and was stopped', String(6.5 * 60000)], said)
    assert.match(two.log, new RegExp(`^cap ${7 * 60000}\\r?$`, 'm'))
    // A level that cannot be read: the factor stays (Full's here), the caps are Low's all the same, the why is said once, the line says unknown.
    const folder = of('folder')
    assert.deepEqual([folder.looks, folder.words, folder.cap], [7, fullWords, String(16.5 * 60000)], said)
    assert.match(folder.log, new RegExp(`^cap ${11 * 60000}\\r?$`, 'm'))
    assert.equal(notes(folder).length, 1, folder.log)
    assert.match(notes(folder)[0], /^note: the PC's level could not be read: EISDIR.*; the limits kept the factor they had \(1\)$/)
    assert.deepEqual(checked('folder'), { minutes: 1, level: null })
    // gate-limit that answers nothing: after a Low read the factor stays 6; with none read it stays 1. Said once each.
    const lowThenSilent = of('lowThenSilent')
    assert.deepEqual([lowThenSilent.looks, lowThenSilent.words], [22, lowWords], said)
    assert.deepEqual(notes(lowThenSilent), ['note: landing.mjs gate-limit gave no answer: made silent; the limits kept the factor they had (6)'])
    const silent = of('silent')
    assert.deepEqual([silent.looks, silent.words], [7, fullWords], said)
    // Nothing answered at all, not even at the start: the caps are Low's all the same, from land.ps1's own start (chat 1's review).
    assert.equal(silent.cap, String(16.5 * 60000), said)
    assert.match(silent.log, new RegExp(`^cap ${11 * 60000}\\r?$`, 'm'))
    assert.deepEqual(checked('silent'), { minutes: 1, level: null })
    // A slow PC's looks of 150 s are under the test queue's threshold (180 s, its holder's beat): no sleep for either clock, so this
    // one stops the run at its limit (past 360 s at the 6th read), before the queue's own cap, as the queue counts the same time.
    const slow = of('slowLooks')
    assert.deepEqual([slow.code, slow.looks, slow.words], [-1, 6, lowWords], said)
    // (The stretch before its slot, launch to first look, is two of the harness's reads: before the clock starts, so it counts for nothing.)
    // Sleeps on Low (10 minutes after every third look): each counts one beat of the queue holder's (60 s) as awake, as the holder does,
    // so this clock reaches its 6 minutes no later than the queue's (20 + 20 + 60 s each three looks: past 360 s at the 15th read).
    const sleeps = of('lowSleeps')
    assert.deepEqual([sleeps.code, sleeps.looks, sleeps.words], [-1, 15, lowWords], said)
    assert.equal(notes(sleeps).length, 1, sleeps.log)
    assert.match(notes(sleeps)[0], /^note: the clocks of this run left out 9 minutes from .+, 9 minutes from .+, 9 minutes from .+, 9 minutes from .+; in this go-live so far: \d+ minutes$/)
    // The reruns: 4 of Low's 6 minutes left (past 240 s at the 16th read), the level asked once at the start; on Full nothing is left.
    const rerunLow = of('rerunLow')
    assert.deepEqual([rerunLow.code, rerunLow.looks, rerunLow.words], [-1, 16, 'the gate ran longer than 6 minutes (CPU level low) (all reruns together) after it got its slot and was stopped'], said)
    assert.equal(rerunLow.asks, 5, 'once before it starts, then once a minute: not again at its launch')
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
    // The runner's own default, also when this test runs under a TEST_STALL_MS of its own (a proof job sets one).
    files: ['test/a.test.mjs'], cores: 2, start: () => child, setPriority: () => {}, watchMs: 5, now, out, err: out, cwd: os.tmpdir(), stallMs: STALL_MS,
    env: { WORKER_BOARD_HOME: join(os.tmpdir(), `no-boards-${process.pid}`), HEAVY_RUN_PRIORITY: 'Idle', HEAVY_RUN_CORES: '2' },
  })
  assert.equal(code, 1, text)
  assert.match(text, /^stalled: no test output for 15 minutes/m)
  assert.ok(stalledAt >= 15 && stalledAt <= 18, `at read ${stalledAt}`)
})
