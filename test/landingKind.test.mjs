// P3 (chat 1's third look at the go-live line, B): every landings line carries a machine-readable `kind` (src/landing.mjs landingKind,
// from the line's `result` and the `stage` land.ps1's Refuse names), so the go-live line never reads land.ps1's words. A table over EVERY
// refusal path of tools/land.ps1 (read as text here: land.ps1 itself is never run by this test) and over the kinds, and the gate verdict's
// `cause` that the two gate refusals turn into own-gate or pc-fault.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { failuresOf, gatePassed, gateVerdict, KINDS, landingKind, landingLine } from '../src/landing.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const SCRIPT = readFileSync(join(ROOT, 'tools', 'land.ps1'), 'utf8')

/**
 * Every Refuse of land.ps1, by the start of its words, and the stage it names: 'own-merge' and 'slot-busy' fixed, 'gate' the two gate
 * refusals whose stage is their verdict's cause (own-gate for failing tests, pc-fault for anything else), 'stopped' (one check) the kind
 * that landing.mjs stop-kind gives (could-not-check or own-gate), 'could-not-check' fixed, none the default pc-fault.
 */
const SITES = [
  ["$missing", null], ['"$missing (the gate worktree', null], ['"the PC\'s list of boards', null], ['"no trial copy of the main checkout', null], ["'node is not on the PATH'", null],
  ['"$What is not a git checkout', null], ['"$What is not clean', null], ['"the trial copy $dir is not a git checkout', null], ['"the trial copy $dir is on', null],
  ['"the trial copy $dir has no remote', null], ['"the trial copy $dir is at', null], ['"the check for a debugger could not run', null], ['"the check for a debugger gave no answer', null],
  ['$inspection.refusal', null], ['"the board on $($board.port) was started without its keeper', null], ["\"the board on $($board.port) can't read its messages", null], ['"the main checkout $mainDir is not a git checkout', null],
  ['"the main checkout is on', null], ['"there is no branch $Branch', null], ['"$Branch moved during the gate', null],
  // -Head (2026-12-01): the exact commit that lands; not a full hash (or empty), or not in the main checkout.
  ['"-Head must be the full commit hash', null], ['"-Head $(Short $script:wantHead) is not a commit in the main checkout', null],
  ["'main moved during the gate: merge and land again'", 'own-merge'], ['"merge main into $Branch first"', 'own-merge'],
  ['"main could not be compared with', null], ['"nothing to land', null], ['"the landing lock is not ours any more', null],
  ['"the gate cannot start: $nodeModules', null], ['"the gate cannot start: $notMade', null],
  // F89 (chat 2): the guard tests before the test slot; their red is the change's own (chat 3's merge of P3, 2026-11-30).
  ['"the guard tests failed on $Head in $span s, before the test slot', 'own-gate'],
  // One check (chat 2): a run of the gate that was stopped.
  ['"the gate cannot start: git cannot tell what the branch changes', null],
  ['"${What}: $($Next.why) (see', 'stopped'], ['"${What}: $($Checked.json.why); its open files could not be read', 'could-not-check'], ['"${What}: $($Checked.json.why); $($said.json.why) (see', 'stopped'],
  ['"the gate\'s result could not be read', null], ['"the gate failed on ${failedOn}: $why (see', null],
  ['"the gate failed on ${failedOn}: $why; $($againAlone -join', 'gate'], ['"the mod gate cannot run', null], ['"the mod gate\'s result could not be read', null],
  ['"the mod gate failed on', 'gate'], ['$script:teardownWhy', null], ['"the landing lock could not be taken', null], ["$took.json.why", 'slot-busy'],
  ['"fast-forward refused', null], ['"$($published.why); main is back at', null],
]

/** The Refuse calls of land.ps1 (its definition left out): the words after "Refuse " on each line, and the stage it passes. */
function refusals(text) {
  return text.split('\n').flatMap((line, index) => [...line.matchAll(/(?<![\w-])Refuse (?!\[)(.+?)(?:\s*\}\s*)?$/g)].map(found => {
    const call = found[1]
    const stage = /\s'(own-merge|slot-busy|own-gate|could-not-check)'$/.exec(call)?.[1] ?? (/ \(\[string\]\$(?:said\.json|Next)\.kind\)$/.test(call) ? 'stopped' : null) ?? (/\$\(if \((?:\$\w+\.json\.cause -eq 'tests'|\$ownAlone)\) \{ 'own-gate' \} else \{ 'pc-fault' \}\)$/.test(call) ? 'gate' : null)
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

test('third check 1: land.ps1 reruns the failing files alone while each that failed again was the PC\'s, and stops at the first own failure (own-gate)', () => {
  const from = SCRIPT.indexOf('      foreach ($file in $files) {')
  const to = SCRIPT.indexOf('\n      }\n', from)
  assert.ok(from > 0 && to > from)
  const loop = SCRIPT.slice(from, to)
  assert.doesNotMatch(loop, /Refuse /, 'no refusal inside the loop: a PC failure goes on to the next file')
  assert.equal([...loop.matchAll(/\bbreak\b/g)].length, 1, 'the one break: after an own failure')
  // One check: a run that was stopped ends them at once (Deny-Stopped), as the decision says (src/compareWithMain.mjs nextStep).
  const [stopped, refused] = ['if ($null -ne $stoppedRun) { Deny-Stopped ', "elseif ($found.step -eq 'refused') {"].map(part => loop.indexOf(part))
  assert.ok(stopped > 0 && stopped < refused, 'in this order')
  // With the folder the run was in and rerun-step's answer, whose words and kind stand when the verdict got lost (test/runStop.test.mjs).
  assert.match(loop, /\n {8}if \(\$null -ne \$stoppedRun\) \{ Deny-Stopped \$stoppedAs\[\$stoppedRun\] 'rerun' .*\.checked .*\.events \$file .*\.folder \$next\.json \}\n/)
  assert.match(loop, /\n {10}if \(\$next\.json\.kind -eq 'own-gate'\) \{ \$ownAlone = \$true; break \}\n {8}\} else \{ \$againAlone \+= "what comes after the rerun alone \$aloneAt of \$file could not be read: \$\(\$next\.err\)" \}/)
  const before = SCRIPT.slice(SCRIPT.lastIndexOf('      $againAlone = @()\n', from), from)
  assert.match(before, /^ {6}\$againAlone = @\(\)\n {6}\$ownAlone = \$false\n/)
  assert.doesNotMatch(before.slice(before.indexOf('$false\n') + 7), /\$againAlone|\$ownAlone/)
  assert.match(SCRIPT.slice(to, to + 260), /if \(\$againAlone\.Count -gt 0\) \{ Refuse "the gate failed on \$\{failedOn\}: \$why; \$\(\$againAlone -join '; '\) \(see \$\(\$script:gateLog\)\)" \$\(if \(\$ownAlone\) \{ 'own-gate' \} else \{ 'pc-fault' \}\) \}/)
})

// F132: by its text alone no failed test is the PC's (a test may throw node's very words); every failure with words of a time limit is only `unsure`, for
// tools/pieces.mjs. A go-live takes the cause of a run from its reporter's lines (src/compareWithMain.mjs runResult; test/testRun.test.mjs).
test('third check 2, since F132: a run whose every failure has words of a timeout or a cancellation is still the tests\' failure by its text, and only unsure (real shapes of the gate logs)', () => {
  const run = failures => ['ℹ tests 9', 'ℹ pass 7', `ℹ fail ${failures.length}`, 'ℹ cancelled 0', '', '✖ failing tests:', '', ...failures.flatMap(one => [...one, ''])].join('\n')
  // From 20261127-162014-b1535-work-call-stalls.log: an abort by time.
  const aborted = ['test at test\\restartKeepsToken.test.mjs:91:3', '✖ a board its keeper starts anew keeps the page\'s token: the open page is answered 200 all the way, and has nothing to reload (12864.1358ms)', '  [TimeoutError: The operation was aborted due to timeout]']
  // From 20261111-004755-stuck-talk-fix.log: the runner's own timeout.
  const timedOut = ['test at test\\landScript.test.mjs:775:1', '✖ the gate runs without colour (NO_COLOR, no FORCE_COLOR) and a refusal names the failing test files (26601184.8034ms)', "  'test timed out after 400000ms'"]
  // From 20261125-113329-b1502-moved-session.log: the push's 3 s timeout under load, inside an assertion.
  const push = ['test at test\\landScript.test.mjs:891:1', '✖ a push that times out but landed is found out with git ls-remote and the landing goes on (13090.2067ms)', '  AssertionError [ERR_ASSERTION]: boards: ...', '  refused: the push to origin failed (timed out after 3 s); origin/main does not have the landing; main is back at a425e9e', '  1 !== 0']
  const cancelled = ['test at test\\x.test.mjs:1:1', '✖ a sub (1ms)', "  failureType: 'cancelledByParent'", "  code: 'ERR_TEST_FAILURE'"]
  // From the same b1535 log: a real assertion of the change.
  const real = ['test at test\\startBoard.test.mjs:321:1', '✖ F10, re-check item 2: a keeper that loses the port race ... (21798.996ms)', '  AssertionError [ERR_ASSERTION]: The input did not match the regular expression /^The worker board runs already/']
  const said = failures => [gatePassed(run(failures), 'board')].map(one => [one.cause, one.unsure === true])[0]
  for (const failures of [[aborted], [timedOut], [push], [cancelled], [aborted, timedOut, cancelled]]) assert.deepEqual(said(failures), ['tests', true], failures[0][0])
  assert.deepEqual(said([aborted, real]), ['tests', false], 'one without such words beside them')
  assert.deepEqual(said([real]), ['tests', false])
  assert.equal(gatePassed('ℹ tests 2\nℹ pass 1\nℹ fail 1\n', 'board').cause, 'tests', 'no failing list: the summary counts')
  assert.deepEqual(failuresOf(run([aborted, real])).map(one => one.split('\n')[0]), ['test at test\\restartKeepsToken.test.mjs:91:3', 'test at test\\startBoard.test.mjs:321:1'])
  // The tap reporter's shape.
  const tap = ['not ok 1 - a slow one', '  ---', "  failureType: 'testTimeoutFailure'", "  error: 'test timed out after 100ms'", '  ...', '# fail 1'].join('\n')
  assert.deepEqual([gatePassed(tap, 'board')].map(one => [one.cause, one.unsure]), [['tests', true]])
})

test('a landing line\'s kind comes from its result and stage alone, never its words', () => {
  const table = [
    [{ result: 'landed' }, 'landed'],
    [{ result: 'landed', stage: 'own-gate' }, 'landed'],
    [{ result: 'rolled-back' }, 'rolled-back'],
    [{ result: 'rollback-failed' }, 'rollback-failed'],
    [{ result: 'refused', stage: 'slot-busy' }, 'slot-busy'],
    [{ result: 'refused', stage: 'own-gate' }, 'own-gate'],
    [{ result: 'refused', stage: 'own-merge' }, 'own-merge'],
    [{ result: 'refused', stage: 'could-not-check' }, 'could-not-check'],
    [{ result: 'refused', stage: 'pc-fault' }, 'pc-fault'],
    [{ result: 'refused', stage: null }, 'pc-fault'],
    [{ result: 'refused', stage: 'gate' }, 'pc-fault'],
    [{ result: 'refused', stage: 'something new' }, 'pc-fault'],
    [{}, 'pc-fault'],
  ]
  for (const [given, kind] of table) assert.equal(landingKind(given), kind, JSON.stringify(given))
  assert.deepEqual(KINDS, ['landed', 'slot-busy', 'own-gate', 'own-merge', 'could-not-check', 'rolled-back', 'rollback-failed', 'pc-fault'])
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
  // One check: which stop it was (none for a run that ended by itself).
  for (const [output, stop] of [
    ['the gate ran longer than 20 minutes after it got its slot and was stopped', 'limit'], ['the gate ran longer than 20 minutes (all reruns together) before this rerun could start and was stopped', 'limit'],
    ['one-at-a-time: test ran longer than 120 minutes and was stopped', 'limit'], ['stalled: no test output for 15 minutes; files still open: none named', 'stall'],
    ['the gate waited longer than 120 minutes for the one-at-a-time slot and was stopped', 'queue'], ['no summary at all', undefined], [pass.replace('ℹ fail 0', 'ℹ fail 2'), undefined],
  ]) {
    assert.equal(gatePassed(output, 'board', 1).stop, stop, output)
    const verdict = gateVerdict(`${output}\n✖ failing tests:\n\ntest at test/a.test.mjs:1:1\n`, 'board', 1)
    // F117, the core review: neither does one without its summary, as it was cut off. Mutant: it names them.
    const files = /^ℹ fail \d+$/m.test(output) ? ['test/a.test.mjs'] : undefined
    assert.deepEqual([verdict.stop, verdict.files], [stop, files], `a run that was stopped, or has no summary, names no files to run again alone: ${output}`)
  }
  assert.equal(gatePassed(pass, 'board', 1).cause, 'pc', 'an exit code over a summary of fail 0')
  assert.equal(gatePassed(pass, 'board', 0).cause, undefined, 'a pass has no cause')
})

test('B1768: land.ps1 writes the time of the stop before it ends a gate at either limit, and takes an old one away at the start', () => {
  const run = SCRIPT.slice(SCRIPT.indexOf('function Invoke-GateCommand('))
  assert.match(run, /Remove-Item -LiteralPath "\$Events\.stopat"/)
  assert.equal([...run.slice(0, run.indexOf('\n}')).matchAll(/Write-StopTime \$Events\r?\n\s+Stop-GateTree \$process/g)].length, 2)
  assert.match(SCRIPT, /WriteAllText\("\$Events\.stopat", \[string\]\[DateTimeOffset\]::UtcNow\.ToUnixTimeMilliseconds\(\)\)/)
})
