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

test('P4 follow-up: the gate notes when it was launched; the rerun alone queues at that place (HEAVY_RUN_CAME_AT), the gate and the mod check at their own', () => {
  assert.match(LAND, /^function Invoke-GateCommand\(\[string\]\$Command, \[string\]\$WorkDir, \[string\]\$Output, \[long\]\$CameAt = 0\) \{$/m)
  assert.match(LAND, /^ {2}if \(\$CameAt -gt 0\) \{ \$psi\.EnvironmentVariables\['HEAVY_RUN_CAME_AT'\] = \[string\]\$CameAt \}$/m)
  const calls = [...LAND.matchAll(/^\s*\$(\w+) = Invoke-GateCommand (.+)$/gm)].map((one) => [one[1], one[2].trim()])
  assert.deepEqual(calls.map(([name]) => name), ['code', 'aloneCode', 'modCode'], 'the gate, the rerun alone, the mod check')
  const at = (name) => calls.find(([one]) => one === name)[1]
  assert.match(at('aloneCode'), / \$script:gateCameAt$/, 'the rerun alone keeps the gate\'s place')
  assert.doesNotMatch(at('code'), /CameAt/, 'the gate queues as it comes')
  assert.doesNotMatch(at('modCode'), /CameAt/, 'the mod check runs no queued run')
  // The moment is taken right before the gate's own call, so a rerun stands where the gate stood.
  assert.match(LAND, /^ {4}\$script:gateCameAt = \[DateTimeOffset\]::UtcNow\.ToUnixTimeMilliseconds\(\)\r?\n {4}\$code = Invoke-GateCommand \$gateBoardCommand /m)
  assert.equal(/[^\x00-\x7f]/.test(LAND), false, 'land.ps1 stays ASCII')
})
