// Chat 1 (2026-11-29): a test file red on main refused every unrelated go-live (B1582's and B1593's, on wakeCarryBoard's re-check 1,
// red on main too and failing alone). A file that ran in the gate only for its probation (the big suite's red record; the branch does not
// touch its area) and fails again alone is reported, not the branch's refusal. src/landing.mjs ranForProbation; land.ps1's rerun loop.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { ranForProbation } from '../src/landing.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const LAND = readFileSync(join(ROOT, 'tools', 'land.ps1'), 'utf8')

/** B1593's gate log of 2026-11-28 21:10, the light check's lines (the probation file, an area file, the light check's own change). */
const LOG = [
  'light check: 641 of 655 test files; 14 slow file(s) left to the big suite',
  'light check: runs test/wakeCarryBoard.test.mjs (probation)',
  'light check: runs test/carryTwoPc.test.mjs (area)',
  'light check: runs test/landScript.test.mjs (the light check itself changed: src/lightCheck.mjs)',
  '',
].join('\r\n')

test('chat 1 (2026-11-29): ranForProbation: only a file the light check ran for its probation, with either slash; an area, the light check\'s own change, or no line is no', () => {
  assert.equal(ranForProbation(LOG, 'test\\wakeCarryBoard.test.mjs'), true)
  assert.equal(ranForProbation(LOG, 'test/wakeCarryBoard.test.mjs'), true)
  assert.equal(ranForProbation(LOG, 'test\\carryTwoPc.test.mjs'), false, 'its area is the branch\'s: its failure is the branch\'s')
  assert.equal(ranForProbation(LOG, 'test/landScript.test.mjs'), false)
  assert.equal(ranForProbation(LOG, 'test/startBoard.test.mjs'), false, 'a file the light check runs anyway')
  assert.equal(ranForProbation('', 'test/wakeCarryBoard.test.mjs'), false)
  assert.equal(ranForProbation('\u001b[32mlight check: runs test/wakeCarryBoard.test.mjs (probation)\u001b[0m', 'test/wakeCarryBoard.test.mjs'), true, 'colour codes are no part of the line')
})

test('chat 1 (2026-11-29): `node tools/landing.mjs ran-for-probation` answers { probation } for land.ps1', () => {
  const dir = mkdtempSync(join(tmpdir(), 'land-probation-'))
  try {
    const log = join(dir, 'gate.log')
    writeFileSync(log, LOG)
    const ask = (of) => JSON.parse(spawnSync(process.execPath, [join(ROOT, 'tools', 'landing.mjs'), 'ran-for-probation', '--file', log, '--of', of], { encoding: 'utf8', windowsHide: true }).stdout)
    assert.deepEqual(ask('test\\wakeCarryBoard.test.mjs'), { probation: true })
    assert.deepEqual(ask('test\\carryTwoPc.test.mjs'), { probation: false })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('chat 1 (2026-11-29): land.ps1\'s rerun loop: a file that failed again alone and ran only for its probation is reported and the loop goes on; any other refuses as before; the note names both', () => {
  const loop = LAND.slice(LAND.indexOf('      foreach ($file in $files) {'), LAND.indexOf('      Say "note: $passedAlone"'))
  const probation = loop.indexOf('if (Test-RanForProbation $script:gateLog $file) {')
  const refusal = loop.indexOf('Refuse "the gate failed on ${failedOn}: $why; rerun alone ${aloneAt}: $file failed again')
  assert.ok(probation > 0 && refusal > probation, 'the probation look comes before the refusal')
  assert.match(loop.slice(probation, refusal), /\$redOnMain \+= \$file[\s\S]*reported, not refused[\s\S]*continue/)
  assert.match(loop, /if \(\$redOnMain\.Count -gt 0\) \{ \$passedAlone = ".*failed alone as on main, on probation and outside this branch's area \(\$\(\$redOnMain -join ', '\)\): reported, the gate counts as passed" \}/)
  assert.equal(/[^\x00-\x7f]/.test(LAND), false, 'land.ps1 stays ASCII')
})

test('chat 1 (2026-11-29), real: land.ps1\'s own Test-RanForProbation, with its own Invoke-Landing: yes for the probation file, no for an area file', { skip: process.platform !== 'win32' && 'land.ps1 is PowerShell on Windows' }, () => {
  const fn = (name) => {
    const from = LAND.indexOf(`\nfunction ${name}(`)
    const to = LAND.indexOf('\n}\n', from)
    assert.ok(from >= 0 && to > from, `land.ps1 has ${name}`)
    return LAND.slice(from + 1, to + 3)
  }
  const dir = mkdtempSync(join(tmpdir(), 'land-probation-'))
  try {
    const log = join(dir, 'gate.log')
    writeFileSync(log, LOG)
    const harness = join(dir, 'probation.ps1')
    writeFileSync(harness, [
      "$ErrorActionPreference = 'Stop'",
      ...['ConvertTo-Arg', 'Stop-Tree', 'Invoke-Native', 'Invoke-Landing', 'Test-RanForProbation'].map(fn),
      `$script:work = '${ROOT.replace(/'/g, "''")}'`,
      `$node = '${process.execPath.replace(/'/g, "''")}'`,
      `"wake: $(Test-RanForProbation '${log}' 'test\\wakeCarryBoard.test.mjs')"`,
      `"carry: $(Test-RanForProbation '${log}' 'test\\carryTwoPc.test.mjs')"`,
    ].join('\r\n'))
    const ran = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', harness], { encoding: 'utf8', windowsHide: true, timeout: 120_000 })
    assert.match(ran.stdout, /^wake: True\r?$/m, ran.stdout + ran.stderr)
    assert.match(ran.stdout, /^carry: False\r?$/m)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
