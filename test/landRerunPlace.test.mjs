// P4 follow-up (B1579, 2026-11-28): land.ps1's rerun alone keeps its gate's place in the PC's one-at-a-time queue. B1579's rerun came
// 30 minutes after its gate and ranked behind five runs that came 14:04-14:26 (F39 gives a first-class ticket 30 minutes); the big
// suite took the slot while the landing held its lock. The gate's launch is the rerun's HEAVY_RUN_CAME_AT, which every copy of the
// queue code reads the same way (the ticket's name); the order itself is tested in test/oneAtATime.test.mjs. Here: the script's
// wiring, read from its text (test/landScript.test.mjs runs the script whole).
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const LAND = readFileSync(fileURLToPath(new URL('../tools/land.ps1', import.meta.url)), 'utf8')

test('P4 follow-up: the gate notes when it was launched; the rerun alone and the mod check (one check, 2026-11-30) queue at that place (HEAVY_RUN_CAME_AT), the gate at its own', () => {
  assert.match(LAND, /^function Invoke-GateCommand\(\[string\]\$Command, \[string\]\$WorkDir, \[string\]\$Output, \[long\]\$CameAt = 0, \[switch\]\$HoldPlace, .*\) \{$/m)
  assert.match(LAND, /^ {2}if \(\$CameAt -gt 0\) \{ \$psi\.EnvironmentVariables\['HEAVY_RUN_CAME_AT'\] = \[string\]\$CameAt \}$/m)
  const calls = [...LAND.matchAll(/^\s*\$(\w+) = Invoke-GateCommand (.+)$/gm)].map((one) => [one[1], one[2].trim()])
  assert.deepEqual(calls.map(([name]) => name), ['code', 'code', 'code', 'modCode'], 'the rerun alone (Invoke-RerunAlone), the daily run (Invoke-DailyRun), the gate, the mod check')
  const [alone, daily, gate, mod] = calls.map(([, call]) => call)
  assert.match(alone, /^\(\$gateFileCommand\.Replace\('\{file\}', \$File\)\) \$WorkDir \$Log \$script:gateCameAt -Minutes \$rerunMinutes -Spent \$script:rerunUsed /, 'the rerun alone keeps the gate\'s place')
  assert.match(daily, /^\(\$gateDailyCommand\.Replace\('\{file\}', \$file\)\) \$WorkDir \$log \$script:gateCameAt -Minutes \$dailyMinutes -Events \$events$/, 'and so does the daily run')
  assert.match(gate, /^\$gateBoardCommand /)
  assert.doesNotMatch(gate, /CameAt/, 'the gate queues as it comes')
  assert.match(mod, / mod-check -- \$command" \(Join-Path \$temp 'mods\\workers'\) \$modLog \$script:gateCameAt -Minutes \$modMinutes -HoldDir \$temp -BelowNormal -LevelLimit$/, 'and so does the mod check')
  // The moment is taken right before the gate's own call, so a rerun stands where the gate stood.
  assert.match(LAND, /^ {4}\$script:gateCameAt = \[DateTimeOffset\]::UtcNow\.ToUnixTimeMilliseconds\(\)\r?\n {4}\$code = Invoke-GateCommand \$gateBoardCommand /m)
  assert.equal(/[^\x00-\x7f]/.test(LAND), false, 'land.ps1 stays ASCII')
})

test('chat 1\'s follow-up (the hand-off gap): the gate holds the landing\'s place from its "runs now" (its launch + 1 ms, watched by this script); the place is let go after the mod check and in the gate\'s finally', () => {
  assert.match(LAND, /^ {4}\$code = Invoke-GateCommand \$gateBoardCommand \$temp \$script:gateLog -HoldPlace -Minutes \$gateMinutes /m, 'the gate holds it')
  assert.match(LAND, /^function Invoke-GateCommand\(.*\[switch\]\$HoldPlace, .*\) \{$/m)
  assert.match(LAND, /if \(\$fresh -match 'one-at-a-time: \.\* runs now'\) \{\r?\n {8}\$clockFrom = \$now\r?\n {8}if \(\$HoldPlace\) \{ Start-HandOffPlace \(\$script:gateCameAt \+ 1\) \$HoldDir \}/, 'at the gate\'s "runs now", 1 ms after its launch')
  assert.match(LAND, /--hold-place \$At --watch \$PID --until/, 'the holder watches this script')
  // Chat 1's review (the net): it lets go once the landing lock is not this script's, and at its cap (one check: the four limits and the time to spare).
  assert.match(LAND, /--lock `"\$lockFile`" --max-ms \$capMs"$/m)
  // B1791: the main run's, the reruns' and the mod check's limits as Low makes them, whatever the level at the start (a switch to Low after it).
  assert.match(LAND, /^ {2}\$capMs = \[long\]\(\(\(\(\$gateMinutes \+ \$rerunMinutes \+ \$modMinutes\) \* \$script:lowFactorOf\) \+ \$dailyMinutes \+ \$handOffSpareMinutes\) \* 60000\)$/m)
  // Let go right before the gate's finally: after the reruns and the mod check, and nowhere before.
  const gate = LAND.replace(/\r\n/g, '\n').slice(LAND.replace(/\r\n/g, '\n').indexOf('\nfunction Invoke-Gate {'))
  const ends = gate.indexOf('\n  } finally {\n')
  // The daily run: after the reruns, before the mod check, and whatever goes wrong in it but a lost lock ends nothing.
  assert.match(gate, /\n {4}try \{ Invoke-DailyRun \$temp \} catch \{\n {6}if \(\$script:refused\) \{ throw \}\n {6}Say "note: /)
  const order = ['Say "note: $passedAlone"', 'try { Invoke-DailyRun $temp }', '$modCode = Invoke-GateCommand'].map(one => gate.indexOf(one))
  assert.ok(order[0] > 0 && order[0] < order[1] && order[1] < order[2], order.join(', '))
  assert.match(gate.slice(0, ends), /\n {4}\}\n(?: {4}#.*\n)* {4}Stop-HandOffPlace$/, 'let go once the mod check is over')
  assert.equal(gate.slice(0, ends).split('Stop-HandOffPlace').length - 1, 1, 'not before it')
  assert.ok(gate.indexOf('$modCode = Invoke-GateCommand') > 0 && gate.indexOf('$modCode = Invoke-GateCommand') < gate.indexOf('Stop-HandOffPlace'))
  assert.match(LAND, /^ {2}\} finally \{\r?\n(?: {4}#.*\r?\n)* {4}Stop-HandOffPlace$/m, 'and in the gate\'s finally, first')
  const calls = [...LAND.matchAll(/Invoke-GateCommand .*-HoldPlace/g)]
  assert.equal(calls.length, 1, 'only the gate holds a place')
})
