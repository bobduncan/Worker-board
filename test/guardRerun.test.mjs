// B1752: a guard file that failed only as a whole (every case green, its process ended badly) runs once more alone before the go-live's
// guard stage refuses. The rule is src/testEvents.mjs wholeOnly; land.ps1's Invoke-GuardStage runs it (tools/landing.mjs guard-rerun) with
// the stage's own command and the file (`<gateGuards> "<file>"`, tools/test.mjs --guards <file>). Real runs of the stage in PowerShell, as
// test/guardFiles.test.mjs does, with made-up guard files that count their own runs in a file of their own.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { wholeOnly } from '../src/testEvents.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const TEST_TOOL = join(ROOT, 'tools', 'test.mjs')
const windows = { skip: process.platform !== 'win32' && 'land.ps1 is PowerShell on Windows' }

/** A function's whole text in land.ps1, from its `function` line to the first line that is `}` alone. */
const functionOf = (land, name) => {
  const from = land.indexOf(`\nfunction ${name}(`)
  const to = land.indexOf('\n}\n', from)
  assert.ok(from >= 0 && to > from, `land.ps1 has function ${name}`)
  return land.slice(from + 1, to + 3)
}

/** land.ps1's own Invoke-GuardStage in PowerShell (Refuse and Say stand in): what it wrote to the gate log, and whether it refused. */
function runStage({ work, command, seconds = 120 }) {
  const land = readFileSync(join(ROOT, 'tools', 'land.ps1'), 'utf8')
  const gateLog = join(work, 'gate.log')
  writeFileSync(gateLog, 'gate log\r\n')
  const harness = join(work, 'stage.ps1')
  writeFileSync(harness, [
    "$ErrorActionPreference = 'Stop'",
    ...['ConvertTo-Arg', 'Stop-Tree', 'Invoke-Native', 'Invoke-Landing', 'Invoke-GuardStage'].map((name) => functionOf(land, name)),
    `$script:work = '${ROOT.replace(/'/g, "''")}'`,
    `$script:node = '${process.execPath.replace(/'/g, "''")}'`,
    'function Refuse([string]$Why) { $script:refusedWhy = $Why; $script:refusedKind = [string]$args[0]; throw "land-refused" }',
    'function Say([string]$Text) { [Console]::Out.WriteLine("SAY: $Text") }',
    `try { Invoke-GuardStage '${work}' '${gateLog}' '${command.replace(/'/g, "''")}' ${seconds} 'abc1234'; 'NO REFUSAL' } catch { if ($_.Exception.Message -eq 'land-refused') { "REFUSED [$($script:refusedKind)]: $($script:refusedWhy)" } else { throw } }`,
  ].join('\r\n'))
  const { NODE_TEST_CONTEXT: _context, ...env } = process.env
  const ran = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', harness], { env, encoding: 'utf8', windowsHide: true, timeout: 180_000 })
  return { out: ran.stdout + ran.stderr, log: readFileSync(gateLog, 'utf8'), guardLog: readFileSync(`${gateLog}.guards.log`, 'utf8'), gateLog }
}

/** A made-up guard file that counts its runs in `<name>.runs` (one letter each): its process ends badly (after its green cases) on the runs `bad` names, and a case fails from run `caseFrom` on. */
const guardFile = (name, { bad = [], caseFrom = Infinity, code = 3 } = {}) => [
  "import { appendFileSync, existsSync, readFileSync } from 'node:fs'",
  "import assert from 'node:assert/strict'",
  "import test, { after } from 'node:test'",
  `const runs = existsSync('${name}.runs') ? readFileSync('${name}.runs', 'utf8').length : 0`,
  `appendFileSync('${name}.runs', 'x')`,
  "test('holds one', () => {})",
  "test('holds two', () => {})",
  `if (${JSON.stringify(bad)}.includes(runs)) after(() => { setTimeout(() => process.exit(${code}), 50) })`,
  `if (runs >= ${caseFrom}) test('then a case fails', () => assert.equal(1, 2))`, '',
].join('\n')

/** A folder with made-up guard files (name → text) and their list; `runs` says how often each ran. */
function scenario(files) {
  const work = mkdtempSync(join(tmpdir(), 'guard-rerun-'))
  mkdirSync(join(work, 'test'))
  for (const [name, text] of Object.entries(files)) writeFileSync(join(work, 'test', `${name}.test.mjs`), text)
  writeFileSync(join(work, 'test', 'guard-files.json'), JSON.stringify({ files: Object.keys(files).map((name) => `test/${name}.test.mjs`) }))
  const runs = (name) => (existsSync(join(work, `${name}.runs`)) ? readFileSync(join(work, `${name}.runs`), 'utf8').length : 0)
  return { work, runs, drop: () => rmSync(work, { recursive: true, force: true }) }
}
const guards = `node "${TEST_TOOL}" --guards`
const line = (one) => JSON.stringify(one)
const WHOLE_A = line({ at: 'fail', file: 'test/a.test.mjs', case: null, why: 'end' })
const WHOLE = line({ at: 'fail', file: 'C:\\w\\test\\a.test.mjs', case: null, why: 'end' })
const SUMMARY = line({ at: 'summary', tests: 3 })

// Mutants (each one caught below): no rerun; a rerun of a file with a failing case; the whole set again, not the file alone; a second
// whole failure that passes; a file that runs twice more; a log line without the file; a rerun without a verdict that refuses; a stalled
// or cut first run that gets a rerun.
test('B1752, real: a guard file whose process ended badly once with every case green passes on its rerun alone, the gate log says so; the rest of the set ran once', windows, () => {
  const s = scenario({ a: guardFile('a'), flaky: guardFile('flaky', { bad: [0] }) })
  try {
    const stage = runStage({ work: s.work, command: guards })
    assert.match(stage.out, /^NO REFUSAL\r?$/m, stage.out)
    assert.match(stage.log, /^guards: test\/flaky\.test\.mjs failed as a whole in the first run \(its process ended by a signal, or with another code than a failed test has\), ran again alone and passed \(their output: .*gate\.log\.guards\.log\)\r?$/m, stage.log)
    assert.equal(s.runs('flaky'), 2, 'the file ran once more, no more')
    assert.equal(s.runs('a'), 1, 'the other file did not run again: the rerun is the file alone')
    assert.match(stage.guardLog, /=== test\/flaky\.test\.mjs again alone \(code 0\) ===/, 'the rerun has a heading of its own in the guard log')
    assert.equal(existsSync(`${stage.gateLog}.guards.events`), false, 'the reporter lines are gone')
  } finally {
    s.drop()
  }
})

test('B1752, real: a process that ended with code 1 after its summary (a failed test own code, no reason of its own) runs once more alone too: once passes, twice refuses', windows, () => {
  const once = scenario({ a: guardFile('a'), flaky: guardFile('flaky', { bad: [0], code: 1 }) })
  const twice = scenario({ a: guardFile('a'), flaky: guardFile('flaky', { bad: [0, 1], code: 1 }) })
  try {
    const passed = runStage({ work: once.work, command: guards })
    assert.match(passed.out, /^NO REFUSAL\r?$/m, passed.out)
    assert.match(passed.log, /^guards: test\/flaky\.test\.mjs failed as a whole in the first run \(.*\), ran again alone and passed/m, passed.log)
    assert.equal(once.runs('flaky'), 2)
    const refused = runStage({ work: twice.work, command: guards })
    assert.match(refused.out, /^REFUSED \[own-gate\]: .* test\/flaky\.test\.mjs \(run /m, refused.out)
    assert.equal(twice.runs('flaky'), 2, 'one rerun, not two')
  } finally {
    once.drop()
    twice.drop()
  }
})

test('B1752, real: a second whole-file failure refuses as own-gate naming the file, after exactly one rerun', windows, () => {
  const s = scenario({ a: guardFile('a'), flaky: guardFile('flaky', { bad: [0, 1, 2] }) })
  try {
    const stage = runStage({ work: s.work, command: guards })
    assert.match(stage.out, /^REFUSED \[own-gate\]: the guard tests failed on abc1234 in \d+ s, before the test slot: test\/flaky\.test\.mjs \(run /m, stage.out)
    assert.match(stage.log, /^guards: test\/flaky\.test\.mjs failed as a whole in the first run \(.*\), ran again alone and failed again/m, stage.log)
    assert.match(stage.log, /^guards: 1 file\(s\) red in \d+ s: test\/flaky\.test\.mjs/m)
    assert.equal(s.runs('flaky'), 2, 'one rerun, not two')
  } finally {
    s.drop()
  }
})

test('B1752, real: a rerun that fails a case refuses; a failing case in the first run refuses at once with no rerun, also beside a file that ended badly', windows, () => {
  const again = scenario({ a: guardFile('a'), flaky: guardFile('flaky', { bad: [0], caseFrom: 1 }) })
  const both = scenario({ a: guardFile('a'), both: guardFile('both', { bad: [0], caseFrom: 0 }) })
  const broken = scenario({
    flaky: guardFile('flaky', { bad: [0] }),
    broken: "import test from 'node:test'\nimport assert from 'node:assert/strict'\ntest('b breaks its rule', () => assert.equal(1, 2))\n",
  })
  try {
    const second = runStage({ work: again.work, command: guards })
    assert.match(second.out, /^REFUSED \[own-gate\]: .* test\/flaky\.test\.mjs \(run /m, second.out)
    assert.equal(again.runs('flaky'), 2)
    const first = runStage({ work: broken.work, command: guards })
    assert.match(first.out, /^REFUSED \[own-gate\]: .*(?:test[\\/]broken\.test\.mjs)/m, first.out)
    assert.equal(broken.runs('flaky'), 1, 'no rerun beside a failing case')
    assert.doesNotMatch(first.log, /ran again alone/)
    assert.doesNotMatch(first.guardLog, /again alone/)
    const same = runStage({ work: both.work, command: guards })
    assert.match(same.out, /^REFUSED \[own-gate\]: .*test[\\/]both\.test\.mjs \(run /m, same.out)
    assert.equal(both.runs('both'), 1, 'a file with a failing case that then ended badly gets no rerun either')
  } finally {
    again.drop()
    broken.drop()
    both.drop()
  }
})

test('B1752, real: a green run has no rerun and no new line; two files that ended badly each run once alone, all must pass', windows, () => {
  const green = scenario({ a: guardFile('a'), b: guardFile('b') })
  const two = scenario({ a: guardFile('a'), one: guardFile('one', { bad: [0] }), two: guardFile('two', { bad: [0] }) })
  const mixed = scenario({ one: guardFile('one', { bad: [0] }), two: guardFile('two', { bad: [0, 1] }) })
  try {
    const plain = runStage({ work: green.work, command: guards })
    assert.match(plain.log, /^guards: green in \d+ s \(their output: /m)
    assert.doesNotMatch(plain.log, /ran again alone/)
    assert.equal(green.runs('b'), 1)
    const both = runStage({ work: two.work, command: guards })
    assert.match(both.out, /^NO REFUSAL\r?$/m, both.out)
    assert.equal((both.log.match(/ran again alone and passed/g) ?? []).length, 2, both.log)
    assert.deepEqual([two.runs('one'), two.runs('two'), two.runs('a')], [2, 2, 1])
    const one = runStage({ work: mixed.work, command: guards })
    assert.match(one.out, /^REFUSED \[own-gate\]: .* test\/two\.test\.mjs \(run /m, one.out)
    assert.doesNotMatch(one.out, /REFUSED[^\n]*test\/one\.test\.mjs/, 'only the file that failed again is named')
    assert.match(one.log, /test\/one\.test\.mjs failed as a whole .* ran again alone and passed/)
  } finally {
    green.drop()
    two.drop()
    mixed.drop()
  }
})

test('B1752, real: a rerun with no verdict is a note and the stage goes on; a first run that stalled or was cut off gets no rerun', windows, () => {
  const s = scenario({ a: guardFile('a'), flaky: guardFile('flaky', { bad: [0] }) })
  try {
    // The first run is the real one; its rerun (a file named after --guards) says nothing: no summary.
    writeFileSync(join(s.work, 'wrap.mjs'), [
      "import { spawnSync } from 'node:child_process'",
      "if (process.argv.length > 3) { console.error('cut'); process.exit(1) }",
      `const run = spawnSync(process.execPath, [${JSON.stringify(TEST_TOOL)}, '--guards'], { stdio: 'inherit', env: process.env })`,
      'process.exit(run.status ?? 1)', '',
    ].join('\n'))
    const quiet = runStage({ work: s.work, command: 'node wrap.mjs --guards' })
    assert.match(quiet.out, /^SAY: note: the guard tests gave no verdict for a file that ran again alone: the gate runs it with the rest\r?$/m, quiet.out)
    assert.match(quiet.out, /^NO REFUSAL\r?$/m)
    assert.match(quiet.log, /ran again alone and gave no verdict/)
    // A first run that was cut off or stalled: whole-file lines in its output, but no summary, or a stall line: no rerun.
    // Their reporter's lines are those of a file that failed as a whole in a run that ended, so only the log's own words (no summary, a stall) can stop a rerun.
    const lines = (extra) => `console.log('test files that failed as a whole: 1\\ntest at test/a.test.mjs:1:1\\nx test/a.test.mjs\\n${extra}')`
    const events = `writeFileSync(process.env.GOLIVE_EVENTS, ${JSON.stringify(`${WHOLE_A}\n${SUMMARY}\n`)})`
    for (const [name, extra] of [['cut', ''], ['stalled', 'stalled: no test output for 5 minutes']]) {
      writeFileSync(join(s.work, `${name}.mjs`), `import { appendFileSync, writeFileSync } from 'node:fs'\nappendFileSync('${name}.runs', 'x')\n${events}\n${lines(extra)}\nprocess.exit(1)\n`)
      const stage = runStage({ work: s.work, command: `node ${name}.mjs` })
      assert.match(stage.out, /^NO REFUSAL\r?$/m, `${name}: ${stage.out}`)
      assert.equal(s.runs(name), 1, `${name}: no rerun`)
    }
  } finally {
    s.drop()
  }
})

test('B1752, real: `tools/test.mjs --guards <file>` runs that file of the set alone; a file that is not on the list ends it with 2 and runs nothing', () => {
  const s = scenario({ a: guardFile('a'), b: guardFile('b') })
  try {
    const { NODE_TEST_CONTEXT: _context, ...env } = process.env
    const run = (...args) => spawnSync(process.execPath, [TEST_TOOL, '--guards', ...args], { cwd: s.work, env, encoding: 'utf8', windowsHide: true, timeout: 120_000 })
    const one = run('test/b.test.mjs')
    assert.equal(one.status, 0, one.stdout + one.stderr)
    assert.match(one.stdout, /^guard set: 1 files of test\/guard-files\.json: test\/b\.test\.mjs$/m)
    assert.deepEqual([s.runs('a'), s.runs('b')], [0, 1])
    const off = run('test/not-listed.test.mjs')
    assert.equal(off.status, 2)
    assert.match(off.stderr, /not on test\/guard-files\.json: test\/not-listed\.test\.mjs/)
    assert.deepEqual([s.runs('a'), s.runs('b')], [0, 1], 'it ran nothing')
    assert.equal(run().status, 0)
    assert.deepEqual([s.runs('a'), s.runs('b')], [1, 2], 'without a file: the whole set')
  } finally {
    s.drop()
  }
})


test('B1752: wholeOnly names the files that failed only as a whole, in a run that ended by itself with no failing case, and no other', () => {
  const named = ['test\\a.test.mjs']
  assert.deepEqual(wholeOnly(`${WHOLE}\n${SUMMARY}\n`, named), [{ file: 'test/a.test.mjs', why: 'its process ended by a signal, or with another code than a failed test has' }])
  assert.deepEqual(wholeOnly(`${WHOLE}\n`, named), [], 'no summary: the run did not end')
  assert.deepEqual(wholeOnly(`${line({ at: 'fail', file: 'C:\\w\\test\\b.test.mjs', case: ['holds'] })}\n${WHOLE}\n${SUMMARY}\n`, named), [], 'a failing case anywhere')
  assert.deepEqual(wholeOnly(`${SUMMARY}\n`, named), [], 'nothing failed as a whole')
  assert.deepEqual(wholeOnly(`${WHOLE}\n${SUMMARY}\n`, ['test/b.test.mjs']), [], 'the log names another file than the reporter')
  assert.deepEqual(wholeOnly(`${WHOLE}\n${SUMMARY}\n`, ['test/a.test.mjs', 'test/c.test.mjs']), [], 'the log names a file that did not fail as a whole')
  assert.deepEqual(wholeOnly(`${WHOLE}\n${SUMMARY}\n`, []), [])
  assert.deepEqual(wholeOnly(`${WHOLE}\n${SUMMARY}\n`, undefined), [])
  assert.deepEqual(wholeOnly(`${WHOLE}\n${line({ at: 'fail', file: 'C:\\w\\test\\a.test.mjs', case: null, why: 'late' })}\n${SUMMARY}\n`, named).map((one) => one.file), ['test/a.test.mjs'], 'once per file')
  const CODE = line({ at: 'fail', file: 'C:\\w\\test\\a.test.mjs', case: null })
  assert.deepEqual(wholeOnly(`${CODE}
${SUMMARY}
`, named).map((one) => one.file), ['test/a.test.mjs'], 'a failure of the file with no reason of its own (code 1)')
  assert.deepEqual(wholeOnly(`${CODE}
`, named), [], 'still only in a run that ended')
  assert.deepEqual(wholeOnly('', named), [])
})

test('B1752: one rule, one place: land.ps1 runs the rerun with the stage\'s own command and the file, and holds no copy of the rule', () => {
  const land = readFileSync(join(ROOT, 'tools', 'land.ps1'), 'utf8')
  const body = functionOf(land, 'Invoke-GuardStage')
  assert.match(body, /Invoke-Landing @\('guard-rerun', '--file', \$guardLog, '--events', \$events, /, 'which file may run again is landing.mjs\'s answer')
  assert.match(body, /"\/s \/c `"\$Command `"\$file`"`""/, 'the rerun is the stage\'s own command and the file')
  assert.doesNotMatch(body, /test\.mjs|ownFailures/, 'no second copy of the command or the rule')
})
