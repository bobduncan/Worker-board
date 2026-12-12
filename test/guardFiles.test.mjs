// F89 (2026-11-28, chat 1): the repo-wide guard tests run first, in seconds. One list (test/guard-files.json), read by
// tools/test.mjs --guards; land.ps1 runs that command before it queues for the test slot, and roles/worker.md names it.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { GUARD_LIST, guardFiles } from '../src/guardFiles.mjs'
import { isGuardLog, runningLanding } from '../src/landing.mjs'
import { cliOf } from '../tools/test.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const TEST_TOOL = join(ROOT, 'tools', 'test.mjs')
const read = (path) => readFileSync(join(ROOT, ...path.split('/')), 'utf8')

/** A function's whole text in land.ps1, from its `function` line to the first line that is `}` alone. */
const functionOf = (land, name) => {
  const from = land.indexOf(`\nfunction ${name}(`)
  const to = land.indexOf('\n}\n', from)
  assert.ok(from >= 0 && to > from, `land.ps1 has function ${name}`)
  return land.slice(from + 1, to + 3)
}

test('F89: the one list names exactly these repo-wide guard tests, each one there (the five of 2026-11-28, the one of F125, the eight of F133, the one of B1789, the sleep pool\'s list and the one of B1905)', () => {
  assert.deepEqual(guardFiles(ROOT), [
    'test/anyProject.test.mjs', 'test/pathGuard.test.mjs', 'test/silentCatches.test.mjs', 'test/page.test.mjs', 'test/milestone.test.mjs',
    'test/gitEnvGuard.test.mjs',
    'test/testApps.test.mjs',
    'test/supervisor/boundary.test.mjs',
    'test/copyModeGone.test.mjs',
    'test/pickRuleWording.test.mjs',
    'test/config.test.mjs',
    'test/windowsHide.test.mjs',
    'test/stepStatus.test.mjs',
    'test/partnerJob.test.mjs',
    'test/work/failedWorkLine.test.mjs',
    'test/sleepBound.test.mjs',
    'test/fixedWaits.test.mjs',
  ])
  assert.equal(cliOf(['--guards']).guards, true)
  assert.equal(cliOf([]).guards, false)
})

test('F89: a list that is not there is null; one that cannot be read, names nothing or names a file that is not there throws (a guard set never shrinks silently)', () => {
  const root = mkdtempSync(join(tmpdir(), 'guard-files-'))
  try {
    assert.equal(guardFiles(root), null)
    mkdirSync(join(root, 'test'))
    const list = (text) => writeFileSync(join(root, ...GUARD_LIST.split('/')), text)
    list('{ not json')
    assert.throws(() => guardFiles(root), /cannot be read/)
    list(JSON.stringify({ files: [] }))
    assert.throws(() => guardFiles(root), /names no test files/)
    list(JSON.stringify({ files: ['test/gone.test.mjs'] }))
    assert.throws(() => guardFiles(root), /not there: test\/gone\.test\.mjs/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('F89, real: `node tools/test.mjs --guards` runs the listed files alone and says so; one that fails ends it with a failure naming the file', () => {
  const root = mkdtempSync(join(tmpdir(), 'guard-run-'))
  try {
    mkdirSync(join(root, 'test'))
    writeFileSync(join(root, 'test', 'a.test.mjs'), "import test from 'node:test'\ntest('a holds', () => {})\n")
    writeFileSync(join(root, 'test', 'b.test.mjs'), "import test from 'node:test'\nimport assert from 'node:assert/strict'\ntest('b breaks its rule', () => assert.equal(1, 2))\n")
    writeFileSync(join(root, 'test', 'other.test.mjs'), "import test from 'node:test'\ntest('not a guard', () => { throw new Error('must not run') })\n")
    // Without NODE_TEST_CONTEXT: a node --test inside this one would report to it, and end with 0 whatever failed.
    const { NODE_TEST_CONTEXT: _context, ...env } = process.env
    const run = () => spawnSync(process.execPath, [TEST_TOOL, '--guards'], { cwd: root, env, encoding: 'utf8', windowsHide: true, timeout: 120_000 })
    writeFileSync(join(root, 'test', 'guard-files.json'), JSON.stringify({ files: ['test/a.test.mjs'] }))
    const passed = run()
    assert.equal(passed.status, 0, passed.stdout + passed.stderr)
    assert.match(passed.stdout, /^guard set: 1 files of test\/guard-files\.json: test\/a\.test\.mjs$/m)
    assert.doesNotMatch(passed.stdout, /must not run/)
    writeFileSync(join(root, 'test', 'guard-files.json'), JSON.stringify({ files: ['test/a.test.mjs', 'test/b.test.mjs'] }))
    const failed = run()
    assert.notEqual(failed.status, 0)
    assert.match(failed.stdout, /test at test[\\/]b\.test\.mjs:/)
    rmSync(join(root, 'test', 'guard-files.json'))
    const none = run()
    assert.equal(none.status, 2)
    assert.match(none.stderr, /no test\/guard-files\.json here/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('F89: one rule, one place: land.ps1 runs `node tools/test.mjs --guards` before its gate queues, and roles/worker.md names the same command; neither names a guard file', () => {
  const land = read('tools/land.ps1')
  const worker = read('roles/worker.md')
  const names = guardFiles(ROOT).map((file) => file.split('/').at(-1))
  for (const name of names) assert.equal(land.includes(name), false, `land.ps1 names ${name}: a second copy of the list`)
  // The note may name a guard where it speaks of its rule (anyProject's ties), never two on one line, as a list would.
  for (const line of worker.split('\n')) assert.ok(names.filter((name) => line.includes(name)).length < 2, `roles/worker.md lists guard files: ${line}`)
  assert.match(worker, /`node tools\/test\.mjs --guards`/)
  assert.match(worker, /test\/guard-files\.json/)
  assert.match(land, /^\$gateGuardsCommand = 'node tools\/test\.mjs --guards'$/m)
  const stage = land.indexOf('    Invoke-GuardStage $temp $script:gateLog $gateGuardsCommand $guardSeconds (Short $script:headFull)')
  const gate = land.indexOf('$code = Invoke-GateCommand $gateBoardCommand')
  assert.ok(stage > 0 && gate > stage, 'the guard stage comes before the gate queues for the slot')
  const body = functionOf(land, 'Invoke-GuardStage')
  assert.match(body, /Invoke-Native 'cmd\.exe' @\(\) \$WorkDir \$Seconds /, 'outside the queue, bounded, in the gate\'s worktree')
  assert.match(body, /Refuse "the guard tests failed on .* before the test slot: \$\(\$red -join ', '\).*" 'own-gate'$/m, 'a failing guard file refuses by name, as own-gate (B1752: after its one rerun alone, when it failed only as a whole)')
  assert.match(body, /Say "note: the guard tests gave no verdict/, 'a run with no verdict is a note, and the gate goes on')
  // Chat 1's core review: the guard run's output stays out of the gate log (the gate's verdict and priority read the whole log).
  assert.doesNotMatch(body, /Add-FileBytes/)
  assert.match(body, /^ {2}\$guardLog = "\$GateLog\.guards\.log"$/m)
  assert.equal(/[^\x00-\x7f]/.test(land), false, 'land.ps1 stays ASCII')
})

/**
 * F89, chat 1's core review: runs land.ps1's own Invoke-GuardStage (with its own Invoke-Native, Invoke-Landing, ConvertTo-Arg and
 * Stop-Tree) in PowerShell, Refuse and Say standing in: what it wrote to the gate log, and whether it refused (and as what).
 */
function runStage({ work, command, seconds = 120, name = 'gate.log' }) {
  const land = read('tools/land.ps1')
  const gateLog = join(work, name)
  writeFileSync(gateLog, 'gate log\r\n')
  const harness = join(work, 'stage.ps1')
  writeFileSync(harness, [
    "$ErrorActionPreference = 'Stop'",
    ...['ConvertTo-Arg', 'Stop-Tree', 'Invoke-Native', 'Invoke-Landing', 'Invoke-GuardStage'].map((name) => functionOf(land, name)),
    `$script:work = '${ROOT.replace(/'/g, "''")}'`,
    `$node = '${process.execPath.replace(/'/g, "''")}'`,
    '$script:node = $node',
    'function Refuse([string]$Why) { $script:refusedWhy = $Why; $script:refusedKind = [string]$args[0]; throw "land-refused" }',
    'function Say([string]$Text) { [Console]::Out.WriteLine("SAY: $Text") }',
    `try { Invoke-GuardStage '${work}' '${gateLog}' '${command.replace(/'/g, "''")}' ${seconds} 'abc1234'; 'NO REFUSAL' } catch { if ($_.Exception.Message -eq 'land-refused') { "REFUSED [$($script:refusedKind)]: $($script:refusedWhy)" } else { throw } }`,
  ].join('\r\n'))
  const { NODE_TEST_CONTEXT: _context, ...env } = process.env
  const ran = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', harness], { env, encoding: 'utf8', windowsHide: true, timeout: 180_000 })
  return { out: ran.stdout + ran.stderr, log: readFileSync(gateLog, 'utf8'), gateLog }
}

test('F89, chat 1\'s core review, real: land.ps1\'s own guard stage: green is one pointer line, red refuses as own-gate naming the file, no verdict is a note and no refusal; the guard output never enters the gate log, so a full run with no summary still refuses', { skip: process.platform !== 'win32' && 'land.ps1 is PowerShell on Windows' }, () => {
  const work = mkdtempSync(join(tmpdir(), 'guard-stage-'))
  try {
    mkdirSync(join(work, 'test'))
    writeFileSync(join(work, 'test', 'a.test.mjs'), "import test from 'node:test'\ntest('a holds', () => {})\n")
    writeFileSync(join(work, 'test', 'b.test.mjs'), "import test from 'node:test'\nimport assert from 'node:assert/strict'\ntest('b breaks its rule', () => assert.equal(1, 2))\n")
    const guards = `node "${TEST_TOOL}" --guards`
    writeFileSync(join(work, 'test', 'guard-files.json'), JSON.stringify({ files: ['test/a.test.mjs'] }))
    // B1662: a gate log named as land.ps1 names one (`<stamp>-<branch>.log`), so the guard log's real name is read below.
    const green = runStage({ work, command: guards, name: '20261130-204012-b1629-owed-check-stays.log' })
    assert.match(green.out, /^NO REFUSAL\r?$/m, green.out)
    assert.match(green.log, /^guards: green in \d+ s \(their output: .*b1629-owed-check-stays\.log\.guards\.log\)\r?$/m)
    // B1662: the file land.ps1's own guard stage wrote is a guard log, and beside its ended go-live's gate log no go-live runs.
    const written = readdirSync(work).filter(one => one.startsWith('20261130-204012-') && one !== basename(green.gateLog))
    assert.deepEqual(written.map(isGuardLog), [true], written.join(', '))
    const data = join(work, 'data')
    mkdirSync(join(data, 'landings'), { recursive: true })
    for (const one of [basename(green.gateLog), ...written]) copyFileSync(join(work, one), join(data, 'landings', one))
    writeFileSync(join(data, 'landings.jsonl'), `${JSON.stringify({ at: new Date().toISOString(), by: 'Worker 1', branch: 'b1629-owed-check-stays', result: 'landed', gateLog: green.gateLog })}\n`)
    assert.equal(runningLanding({ dir: data }), null, 'the guard log is no running go-live')
    assert.doesNotMatch(green.log, /ℹ (tests|pass|fail)/, 'no summary of the guard run in the gate log')
    assert.match(readFileSync(`${green.gateLog}.guards.log`, 'utf8'), /ℹ fail 0/, 'it stands in its own file')
    // A full run that wrote no summary after it, exit 0 or 1: the gate's verdict still refuses (the guard's summary is not there).
    for (const exit of ['0', '1']) {
      writeFileSync(green.gateLog, `${green.log}gate: npm test -- --gate\r\nsome output, then the run was cut\r\n`)
      const verdict = JSON.parse(spawnSync(process.execPath, [join(ROOT, 'tools', 'landing.mjs'), 'gate-check', '--kind', 'board', '--file', green.gateLog, '--exit', exit], { encoding: 'utf8', windowsHide: true }).stdout)
      assert.equal(verdict.ok, false, `exit ${exit}: ${JSON.stringify(verdict)}`)
    }
    writeFileSync(join(work, 'test', 'guard-files.json'), JSON.stringify({ files: ['test/a.test.mjs', 'test/b.test.mjs'] }))
    const red = runStage({ work, command: guards })
    assert.match(red.out, /^REFUSED \[own-gate\]: the guard tests failed on abc1234 in \d+ s, before the test slot: test[\\/]b\.test\.mjs \(run /m, red.out)
    assert.match(red.log, /^guards: 1 file\(s\) red in \d+ s: test[\\/]b\.test\.mjs/m)
    // No verdict: a command that ends without a summary (the PC, a cut). A note, and the gate goes on (a mutant that refuses dies here).
    const none = runStage({ work, command: 'node -e "process.exit(1)"' })
    assert.match(none.out, /^SAY: note: the guard tests gave no verdict in \d+ s \(no summary line in the output .*\): the gate runs them with the rest\r?$/m, none.out)
    assert.match(none.out, /^NO REFUSAL\r?$/m)
    assert.match(none.log, /^guards: no verdict in \d+ s: no summary/m)
    // Its errors are told too, after the reason. Mutants: only its errors, or only the reason.
    const said = runStage({ work, command: 'node -e "console.error(7); process.exit(1)"' })
    assert.match(said.out, /^SAY: note: the guard tests gave no verdict in \d+ s \(no summary line in the output .*; its errors begin with: 7\): the gate runs them with the rest\r?$/m, said.out)
    // F117: a run of 0 tests is never green. One that names no file is a note with that reason, and the gate runs the files with the rest.
    writeFileSync(join(work, 'zero.mjs'), "console.log('# tests 0\\n# suites 1\\n# pass 0\\n# fail 0')\n")
    const zero = runStage({ work, command: 'node zero.mjs' })
    assert.match(zero.out, /^SAY: note: the guard tests gave no verdict in \d+ s \(the summary says tests 0\): the gate runs them with the rest\r?$/m, zero.out)
    assert.match(zero.out, /^NO REFUSAL\r?$/m)
    assert.match(zero.log, /^guards: no verdict in \d+ s: the summary says tests 0/m)
    // The core review: a run that was cut off names no file, whatever it lists, so it is a note. A made-up one, then a real one: a file ends badly, and
    // the next one ends the runner once that file's process is gone: its own parent, and only while that still is the run with this very file.
    writeFileSync(join(work, 'cut.mjs'), "console.log('test files that failed as a whole: 1\\ntest at test/a.test.mjs:1:1\\nx test/a.test.mjs')\nprocess.exit(1)\n")
    writeFileSync(join(work, 'test', 'ends.test.mjs'), "import { writeFileSync } from 'node:fs'\nimport test from 'node:test'\ntest('a', () => { writeFileSync('ends-ended', ''); process.exit(3) })\n")
    writeFileSync(join(work, 'test', 'cuts.test.mjs'), [
      "import { execFileSync } from 'node:child_process'",
      "import { existsSync } from 'node:fs'",
      "for (let looks = 0; looks < 400 && !existsSync('ends-ended'); looks += 1) await new Promise(done => setTimeout(done, 50))",
      'await new Promise(done => setTimeout(done, 1000))',
      "const parent = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `(Get-CimInstance Win32_Process -Filter 'ProcessId=${process.ppid}').CommandLine`], { encoding: 'utf8', windowsHide: true })",
      "if (existsSync('ends-ended') && parent.includes('--test') && parent.includes('cuts.test.mjs')) process.kill(process.ppid, 'SIGKILL')",
      'process.exit(0)', '',
    ].join('\n'))
    writeFileSync(join(work, 'test', 'guard-files.json'), JSON.stringify({ files: ['test/ends.test.mjs', 'test/cuts.test.mjs'] }))
    // Both are run before either is looked at, so a failure shows what each of them did.
    const cuts = ['node cut.mjs', guards].map(command => runStage({ work, command }))
    const asNote = cut => [cut.out.includes('SAY: note: the guard tests gave no verdict in '), cut.out.includes('(no summary line in the output '), /^NO REFUSAL/m.test(cut.out)]
    assert.deepEqual(cuts.map(asNote), [[true, true, true], [true, true, true]], cuts.map(cut => cut.out).join('-----'))
    // A guard file that sends no test of its own is named, so it refuses as a failed one does, also beside a green one.
    writeFileSync(join(work, 'test', 'empty.test.mjs'), "import { describe } from 'node:test'\ndescribe('a group', () => {})\n")
    writeFileSync(join(work, 'test', 'guard-files.json'), JSON.stringify({ files: ['test/a.test.mjs', 'test/empty.test.mjs'] }))
    const empty = runStage({ work, command: guards })
    assert.match(empty.out, /^REFUSED \[own-gate\]: the guard tests failed on abc1234 in \d+ s, before the test slot: test[\\/]empty\.test\.mjs \(run /m, empty.out)
    assert.match(empty.log, /^guards: 1 file\(s\) red in \d+ s: test[\\/]empty\.test\.mjs/m)
    // No list in the worktree (a branch before F89): nothing at all.
    rmSync(join(work, 'test', 'guard-files.json'))
    const without = runStage({ work, command: guards })
    assert.match(without.out, /^NO REFUSAL\r?$/m)
    assert.equal(without.log, 'gate log\r\n')
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
})
