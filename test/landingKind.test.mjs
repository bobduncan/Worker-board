// P3 (chat 1's third look at the go-live line, B): every landings line carries a machine-readable `kind` (src/landing.mjs landingKind,
// from the line's `result` and the `stage` land.ps1's Refuse names), so the go-live line never reads land.ps1's words. A table over EVERY
// refusal path of tools/land.ps1 (read as text here: land.ps1 itself is never run by this test) and over the kinds, and the gate verdict's
// `cause` that the two gate refusals turn into own-gate or pc-fault.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { gatePassed, KINDS, landingKind, landingLine } from '../src/landing.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const SCRIPT = readFileSync(join(ROOT, 'tools', 'land.ps1'), 'utf8')

/**
 * Every Refuse of land.ps1, by the start of its words, and the stage it names: 'own-merge' and 'slot-busy' fixed, 'gate' the two gate
 * refusals whose stage is their verdict's cause (own-gate for failing tests, pc-fault for anything else), none the default pc-fault.
 */
const SITES = [
  ["$missing", null], ['"$missing (the gate worktree', null], ['"the PC\'s list of boards', null], ['"no trial copy of the main checkout', null], ["'node is not on the PATH'", null],
  ['"$What is not a git checkout', null], ['"$What is not clean', null], ['"the trial copy $dir is not a git checkout', null], ['"the trial copy $dir is on', null],
  ['"the trial copy $dir has no remote', null], ['"the trial copy $dir is at', null], ['"the check for a debugger could not run', null], ['"the check for a debugger gave no answer', null],
  ['$inspection.refusal', null], ['"the board on $($board.port) was started without its keeper', null], ['"the main checkout $mainDir is not a git checkout', null],
  ['"the main checkout is on', null], ['"there is no branch $Branch', null], ['"$Branch moved during the gate', null],
  ["'main moved during the gate: merge and land again'", 'own-merge'], ['"merge main into $Branch first"', 'own-merge'],
  ['"main could not be compared with', null], ['"nothing to land', null], ['"the landing lock is not ours any more', null],
  ['"the gate cannot start: $nodeModules', null], ['"the gate cannot start: git worktree add failed', null], ['"the gate cannot start: the node_modules junction', null],
  ['"the gate\'s result could not be read', null], ['"the gate failed on ${failedOn}: $why (see', null], ['"the gate failed on ${failedOn}: $why; the rerun alone', null],
  ['"the gate failed on ${failedOn}: $why; rerun alone ${aloneAt}: $file failed again', 'gate'], ['"the mod gate cannot run', null], ['"the mod gate\'s result could not be read', null],
  ['"the mod gate failed on', 'gate'], ['$script:teardownWhy', null], ['"the landing lock could not be taken', null], ["$took.json.why", 'slot-busy'],
  ['"fast-forward refused', null], ['"$($published.why); main is back at', null],
]

/** The Refuse calls of land.ps1 (its definition left out): the words after "Refuse " on each line, and the stage it passes. */
function refusals(text) {
  return text.split('\n').flatMap((line, index) => [...line.matchAll(/(?<![\w-])Refuse (?!\[)(.+?)(?:\s*\}\s*)?$/g)].map(found => {
    const call = found[1]
    const stage = /\s'(own-merge|slot-busy)'$/.exec(call)?.[1] ?? (/\$\(if \(\$\w+\.json\.cause -eq 'tests'\) \{ 'own-gate' \} else \{ 'pc-fault' \}\)$/.test(call) ? 'gate' : null)
    return { line: index + 1, call, stage }
  })).filter(one => !one.call.startsWith('([string]'))
}

test('every refusal path of land.ps1 is in the table, with the stage that gives its kind (a new Refuse needs its row here)', () => {
  const found = refusals(SCRIPT)
  assert.ok(found.length >= 35, `found only ${found.length} refusals`)
  for (const one of found) {
    const row = SITES.find(([start]) => one.call.startsWith(start))
    assert.ok(row !== undefined, `land.ps1:${one.line} has no row: Refuse ${one.call.slice(0, 100)}`)
    assert.equal(one.stage, row[1], `land.ps1:${one.line}: ${one.call.slice(0, 80)}`)
  }
  // Every row is still a refusal of the script (no row for a path that is gone).
  for (const [start] of SITES) assert.ok(found.some(one => one.call.startsWith(start)), `no Refuse starts with ${start} any more`)
  // The stage reaches the landings line: the Refuse keeps it, and Write-LandingLine passes it.
  assert.match(SCRIPT, /function Refuse\(\[string\]\$Why, \[string\]\$Stage = 'pc-fault'\) \{\n {2}\$script:refused = \$true\n {2}\$script:why = \$Why\n {2}\$script:stage = \$Stage/)
  assert.match(SCRIPT, /result = \$script:result; stage = \$script:stage; why = \$script:why/)
})

test('a landing line\'s kind comes from its result and stage alone, never its words', () => {
  const table = [
    [{ result: 'landed' }, 'landed'],
    [{ result: 'landed', stage: 'own-gate' }, 'landed'],
    [{ result: 'rolled-back' }, 'rolled-back'],
    [{ result: 'rollback-failed' }, 'rolled-back'],
    [{ result: 'refused', stage: 'slot-busy' }, 'slot-busy'],
    [{ result: 'refused', stage: 'own-gate' }, 'own-gate'],
    [{ result: 'refused', stage: 'own-merge' }, 'own-merge'],
    [{ result: 'refused', stage: 'pc-fault' }, 'pc-fault'],
    [{ result: 'refused', stage: null }, 'pc-fault'],
    [{ result: 'refused', stage: 'gate' }, 'pc-fault'],
    [{ result: 'refused', stage: 'something new' }, 'pc-fault'],
    [{}, 'pc-fault'],
  ]
  for (const [given, kind] of table) assert.equal(landingKind(given), kind, JSON.stringify(given))
  assert.deepEqual(KINDS, ['landed', 'slot-busy', 'own-gate', 'own-merge', 'rolled-back', 'pc-fault'])
  const words = 'the gate failed on 1111: x; rerun alone: test/a.test.mjs failed again (the test run stalled (stalled: no test output for 5 min))'
  assert.equal(JSON.parse(landingLine({ at: 'A', by: 'b', branch: 'c', head: 'h', before: 'b', result: 'refused', why: words })).kind, 'pc-fault', 'the words never make it own-gate')
  assert.equal(JSON.parse(landingLine({ at: 'A', by: 'b', branch: 'c', head: 'h', before: 'b', result: 'refused', stage: 'own-gate', why: 'x' })).kind, 'own-gate')
})

test('the gate verdict\'s cause: tests only when the run\'s own summary counts failing tests; a stop, a stall, a cap, no summary or an exit code is the PC\'s', () => {
  const pass = 'ℹ tests 3\nℹ pass 3\nℹ fail 0\n'
  assert.equal(gatePassed(pass.replace('ℹ fail 0', 'ℹ fail 2'), 'board').cause, 'tests')
  assert.equal(gatePassed('(fail) x [1ms]\n 4 pass\n 1 fail\n', 'mod').cause, 'tests')
  for (const output of [
    `${pass}the gate waited longer than 30 min for the one-at-a-time slot and was stopped\n`,
    `${pass}the gate ran longer than 60 min after it got its slot and was stopped\n`,
    'stalled: no test output for 5 min\nℹ fail 1\n',
    'one-at-a-time: npm test ran longer than 90 minutes and was stopped\nℹ fail 1\n',
    'no summary at all',
  ]) assert.equal(gatePassed(output, 'board').cause, 'pc', output)
  assert.equal(gatePassed(pass, 'board', 1).cause, 'pc', 'an exit code over a summary of fail 0')
  assert.equal(gatePassed(pass, 'board', 0).cause, undefined, 'a pass has no cause')
})
