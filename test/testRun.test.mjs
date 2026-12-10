// B351: npm test runs the tests on at most half the PC's cores, so the PC stays usable while a chat tests.
// 2026-11-11, the person: "too often claude slows down my pc very often ... the test suite", then "lets do A": the tests
// run at low priority (below normal), on half of all the PC's cores, one run at a time (test/oneAtATime.test.mjs).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import os from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { nextStep, runResult } from '../src/compareWithMain.mjs'
import { dailyOf } from '../src/goliveDaily.mjs'
import { failingFiles, gateVerdict } from '../src/landing.mjs'
import { LOW, NORMAL, SLOW_NEW_S, STALL_MS, TEST_TIMEOUT_MS, boardFolders, cliOf, fileTimes, filesAtOnce, halfTheCores, MOST_AT_ONCE, threadsOf, holdsBoard, insidePattern, openFiles, priorityWord, runTests, stallLines, stopInside, timeLines } from '../tools/test.mjs'
import { ownFailures } from '../src/testEvents.mjs'
import openFilesReporter, { leavesCasesOut } from '../tools/openFilesReporter.mjs'

// F117 (2026-12-01): see the cases at the end.
// Hotfix (2026-11-27): these tests judge runTests on its own, never inside the fence of the run around them. A gate inside the live
// fence (S5) gives them HEAVY_RUN_PRIORITY, HEAVY_RUN_MASK and HEAVY_RUN_CORES, and runTests reads process.env by default: F68's
// "asked normal" was then capped to below normal and every go-live was refused.
// Test-slots' core review: so does HEAVY_RUN_AT_ONCE, in every run that is not alone (it would be red at 2 slots).
for (const name of ['HEAVY_RUN_PRIORITY', 'HEAVY_RUN_MASK', 'HEAVY_RUN_CORES', 'HEAVY_RUN_AT_ONCE']) delete process.env[name]

test('B351: npm test runs the tests through tools/test.mjs, on half the cores, at least one', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  // 2026-10-25: through the helper that lets one heavy run happen at a time on the PC (test/oneAtATime.test.mjs).
  assert.equal(pkg.scripts.test, 'node tools/one-at-a-time.mjs test -- node tools/test.mjs')
  assert.equal(halfTheCores(24), 12)
  assert.equal(halfTheCores(5), 2)
  assert.equal(halfTheCores(1), 1)
  // Test-slots: shared out over the runs that may go at once; a number that is not right is one run.
  assert.deepEqual([1, 2, 3].map(runs => filesAtOnce(24, String(runs))), [12, 6, 4])
  for (const wrong of [undefined, '', '0', '-2', '1.5', 'x']) assert.equal(filesAtOnce(24, wrong), 12, String(wrong))
  assert.equal(filesAtOnce(2, '3'), 1)
})

/** A stand-in for spawn: records what it was asked and ends with `code` on the next tick. */
function standIn(code = 0) {
  const calls = []
  const start = (program, args, options) => {
    const child = new EventEmitter()
    child.pid = 4242
    calls.push({ program, args, options })
    setImmediate(() => child.emit('exit', code))
    return child
  }
  return { calls, start }
}

test('2026-11-11: the run lowers itself to below normal before node --test starts, then node --test by its id', async () => {
  const { calls, start } = standIn(0)
  const lowered = []
  const setPriority = (...args) => {
    // what was started by then: this process must be low before node --test exists, so it inherits it
    lowered.push({ args, started: calls.length })
  }
  const code = await runTests({ files: ['test/a.test.mjs'], cores: 24, start, setPriority, node: 'node.exe', env: {} })
  assert.equal(code, 0)
  assert.equal(LOW, os.constants.priority.PRIORITY_BELOW_NORMAL)
  assert.deepEqual(lowered, [{ args: [LOW], started: 0 }, { args: [4242, LOW], started: 1 }])
  assert.deepEqual([calls[0].args.slice(0, 2), calls[0].args.at(-1)], [['--test', '--test-concurrency=12'], 'test/a.test.mjs'])
  assert.equal(calls[0].program, 'node.exe')
  assert.equal(calls[0].options.windowsHide, true)
})

test('test-slots: the run takes the files its share of the cores gives, from the number its queue gave it', async () => {
  for (const [atOnce, files] of [['2', 6], ['3', 4], ['1', 12], [undefined, 12]]) {
    const { calls, start } = standIn(0)
    await runTests({ files: ['x'], cores: 24, start, setPriority: () => {}, env: { HEAVY_RUN_AT_ONCE: atOnce } })
    assert.equal(calls[0].args[1], `--test-concurrency=${files}`)
  }
})

// S6 (PC plan; chat 1, 2026-12-06): inside the fence a run's files follow the fence's threads (HEAVY_RUN_CORES, tools/one-at-a-time.mjs),
// at most 12: Full's work cores give 12 as before, Low's 2 E-cores give 2 (it packed 12 files onto them), a lane's 8 gives 8. Outside a
// fence nothing changes: half the PC's (B351, 2026-11-11).
test('S6: inside a fence the files at once follow its threads, at most 12, shared out by the runs at once; outside one, half the PC\'s as before', async () => {
  assert.equal(MOST_AT_ONCE, 12)
  assert.deepEqual([[{ HEAVY_RUN_CORES: '20' }, 24], [{ HEAVY_RUN_CORES: '2' }, 24], [{ HEAVY_RUN_CORES: '8' }, 24], [{}, 24], [{}, 5]].map(([env, cores]) => threadsOf(env, cores)), [20, 2, 8, 12, 2])
  for (const wrong of ['0', '-2', '1.5', 'x', '']) assert.equal(threadsOf({ HEAVY_RUN_CORES: wrong }, 24), 12, wrong)
  for (const [env, files] of [[{ HEAVY_RUN_CORES: '20' }, 12], [{ HEAVY_RUN_CORES: '2' }, 2], [{ HEAVY_RUN_CORES: '8' }, 8], [{ HEAVY_RUN_CORES: '20', HEAVY_RUN_AT_ONCE: '2' }, 6], [{ HEAVY_RUN_CORES: '2', HEAVY_RUN_AT_ONCE: '2' }, 1], [{}, 12]]) {
    const { calls, start } = standIn(0)
    await runTests({ files: ['x'], cores: 24, start, setPriority: () => {}, env })
    assert.equal(calls[0].args[1], `--test-concurrency=${files}`, JSON.stringify(env))
  }
})

// S6: the boards a run's test files start run no CPU limiter (it lists the PC's processes with PowerShell every few seconds, in every
// test board): server.mjs reads WORKER_BOARD_CPU=off. The limiter's own board tests set it back on.
test('S6: node --test and its test files get WORKER_BOARD_CPU=off, also when the run was given another value', async () => {
  for (const outer of [undefined, 'on']) {
    const { calls, start } = standIn(0)
    const was = process.env.WORKER_BOARD_CPU
    if (outer === undefined) delete process.env.WORKER_BOARD_CPU
    else process.env.WORKER_BOARD_CPU = outer
    try {
      await runTests({ files: ['x'], cores: 24, start, setPriority: () => {}, env: {} })
    } finally {
      if (was === undefined) delete process.env.WORKER_BOARD_CPU
      else process.env.WORKER_BOARD_CPU = was
    }
    assert.equal(calls[0].options.env.WORKER_BOARD_CPU, 'off', String(outer))
  }
})

test('2026-11-11: a priority that cannot be set does not stop the run; its exit code is the run\'s', async () => {
  const { start } = standIn(3)
  const code = await runTests({ files: ['x'], cores: 4, start, setPriority: () => { throw new Error('EACCES') } })
  assert.equal(code, 3)
})

test('2026-11-11: the cores are all the PC\'s (os.cpus), not what this process may use under CPU Low', async (t) => {
  const { calls, start } = standIn(0)
  const cpus = os.cpus
  const available = os.availableParallelism
  t.after(() => {
    os.cpus = cpus
    os.availableParallelism = available
  })
  os.cpus = () => Array.from({ length: 24 }, () => ({}))
  // the board's "CPU for Claude: Low" gives a chat's process tree two cores
  os.availableParallelism = () => 2
  await runTests({ files: ['x'], start, setPriority: () => {}, env: {} })
  assert.equal(calls[0].args[1], '--test-concurrency=12')
})

test('2026-11-11, the real case: a test file of the run reports below-normal priority', async (t) => {
  // This process back to normal first, so the check does not pass only because npm test already runs low.
  try {
    os.setPriority(os.constants.priority.PRIORITY_NORMAL)
  } catch {
    t.skip('this process may not raise its priority back to normal here')
    return
  }
  const folder = mkdtempSync(join(os.tmpdir(), 'test-run-priority-'))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  const seen = join(folder, 'seen.txt')
  const file = join(folder, 'priority.test.mjs')
  writeFileSync(file, `import os from 'node:os'\nimport { writeFileSync } from 'node:fs'\nimport { test } from 'node:test'\ntest('priority', () => writeFileSync(${JSON.stringify(seen)}, String(os.getPriority())))\n`)
  // The real spawn and the real setPriority, quiet, and without this run's NODE_TEST_CONTEXT (a nested node --test that
  // has it reports to us instead of running the file).
  const { NODE_TEST_CONTEXT: _context, ...env } = process.env
  const start = (program, args, options) => spawn(program, args, { ...options, stdio: 'ignore', env })
  // node --test reads its arguments as patterns, where a backslash escapes: forward slashes.
  const code = await runTests({ files: [file.replace(/\\/g, '/')], cores: 2, start })
  assert.equal(code, 0)
  assert.equal(Number(readFileSync(seen, 'utf8')), os.constants.priority.PRIORITY_BELOW_NORMAL)
})

// F39 (2026-11-21): a hung test file costs minutes, not the gate's hour.
const sink = () => { const seen = { text: '' }; return { seen, stream: { write: chunk => { seen.text += String(chunk) } } } }
const realStart = () => {
  const { NODE_TEST_CONTEXT: _context, ...env } = process.env
  return (program, args, options) => spawn(program, args, { ...options, env })
}
const hangFolder = (t, name, body) => {
  const folder = mkdtempSync(join(os.tmpdir(), 'test-run-hang-'))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  const file = join(folder, name)
  writeFileSync(file, body)
  return { folder, file: file.replace(/\\/g, '/') }
}

test('F39: node --test gets a per-test timeout and a second reporter that writes the files it takes up and ends', async () => {
  const { calls, start } = standIn(0)
  await runTests({ files: ['test/a.test.mjs'], cores: 8, start, setPriority: () => {} })
  const args = calls[0].args
  assert.deepEqual(args.slice(0, 3), ['--test', '--test-concurrency=4', `--test-timeout=${TEST_TIMEOUT_MS}`])
  assert.equal(args.includes('--test-force-exit'), false, 'it ended files while their tests still waited (the first F39 gate)')
  assert.equal(TEST_TIMEOUT_MS, 10 * 60 * 1000)
  assert.equal(STALL_MS, 15 * 60 * 1000)
  assert.ok(args.includes('--test-reporter=spec') && args.includes('--test-reporter-destination=stdout'), 'the usual output still on stdout')
  assert.ok(args.some(arg => /^--test-reporter=file:.*openFilesReporter\.mjs$/.test(arg)))
  assert.equal(args.at(-1), 'test/a.test.mjs')
})

test('F39: the files still open, from the reporter\'s lines, and the lines a stalled run ends with', () => {
  const lines = [
    { at: 'start', file: 'C:/b/test/a.test.mjs', test: null }, { at: 'start', file: 'C:/b/test/a.test.mjs', test: 'one' }, { at: 'end', file: 'C:/b/test/a.test.mjs', test: 'one' },
    { at: 'start', file: 'C:/b/test/a.test.mjs', test: 'two' }, { at: 'start', file: 'C:/b/test/b.test.mjs', test: null }, { at: 'start', file: 'C:/b/test/c.test.mjs', test: null },
    { at: 'end', file: 'C:/b/test/c.test.mjs', test: null },
  ].map(one => JSON.stringify(one)).join('\n') + '\n{ torn'
  const open = openFiles(lines)
  assert.deepEqual(open, [{ file: 'C:/b/test/a.test.mjs', tests: ['two'] }, { file: 'C:/b/test/b.test.mjs', tests: [] }])
  assert.deepEqual(stallLines(open, 15 * 60 * 1000, 'C:/b'), [
    'stalled: no test output for 15 minutes; files still open: test/a.test.mjs (two), test/b.test.mjs (at its top level)',
  ])
  // Review, blocker 2: a stalled run is a refusal and names no file to run again alone (the held-back files' failures are lost).
  const verdict = gateVerdict(['✔ one (1ms)', 'test at test/c.test.mjs:3:1', ...stallLines(open, 15 * 60 * 1000, 'C:/b')].join('\n'), 'board', 1)
  assert.equal(verdict.ok, false)
  assert.match(verdict.why, /^the test run stalled \(stalled: no test output for 15 minutes; files still open: test\/a\.test\.mjs/)
  assert.equal(verdict.files, undefined)
})

test('F39, the real case: a test that hangs inside itself and leaves a timer (taskWindowPage, 2026-11-21) ends the run at the watchdog, naming its file', { timeout: 200_000 }, async t => {
  const { folder, file } = hangFolder(t, 'hangs-inside.test.mjs', "import { test } from 'node:test'\ntest('waits for a page that never draws', () => new Promise(() => setInterval(() => {}, 1000)))\n")
  const { seen, stream } = sink()
  const began = Date.now()
  const code = await runTests({ files: [file], cores: 2, start: realStart(), setPriority: () => {}, timeoutMs: 2000, stallMs: 6000, watchMs: 250, out: stream, err: stream, cwd: folder })
  assert.equal(code, 1)
  assert.ok(Date.now() - began < 150_000, 'ended within the bound, also on a busy PC')
  assert.match(seen.text, /stalled: no test output for 6 seconds; files still open: .*hangs-inside\.test\.mjs/)
  assert.equal(gateVerdict(seen.text, 'board', code).ok, false, 'refused')
})

test('F39: a file that hangs at its top level ends the run at the stall watchdog with its whole tree, naming the file', { timeout: 200_000 }, async t => {
  // F39 (part 6): the file also starts a process outside the run's tree that names the run's folder (a WMI-started board's way).
  const sleeperCode = [
    "import { spawn } from 'node:child_process'",
    "import { writeFileSync } from 'node:fs'",
    // A launcher that starts the sleeper and ends at once: the sleeper's parent is gone, so it is in no tree (a WMI start's way).
    "const launcher = \"const { spawn } = require('node:child_process'); const one = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 120000)', process.cwd()], { detached: true, stdio: 'ignore', windowsHide: true }); one.unref(); require('node:fs').writeFileSync('sleeper.pid', String(one.pid))\"",
    "spawn(process.execPath, ['-e', launcher], { stdio: 'ignore', windowsHide: true })",
    'setInterval(() => {}, 1000)',
    'await new Promise(() => {})',
    '',
  ].join('\n')
  const { folder, file } = hangFolder(t, 'hangs-on-top.test.mjs', sleeperCode)
  const { seen, stream } = sink()
  const began = Date.now()
  // A list of boards of its own: without a readable list the sweep does nothing.
  const home = mkdtempSync(join(os.tmpdir(), 'boards-home-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  writeFileSync(join(home, 'boards.json'), JSON.stringify({ boards: [] }))
  const code = await runTests({ files: [file], cores: 2, start: realStart(), setPriority: () => {}, timeoutMs: 600_000, stallMs: 3000, watchMs: 250, out: stream, err: stream, cwd: folder, env: { ...process.env, WORKER_BOARD_HOME: home } })
  assert.equal(code, 1)
  assert.ok(Date.now() - began < 150_000, 'ended at the watchdog, also on a busy PC')
  assert.match(seen.text, /stalled: no test output for 3 seconds; files still open: .*hangs-on-top\.test\.mjs \(at its top level\)/)
  assert.equal(gateVerdict(seen.text, 'board', code).ok, false, 'refused')
  if (process.platform === 'win32') {
    const sleeper = Number(readFileSync(join(folder, 'sleeper.pid'), 'utf8'))
    let alive = true
    try {
      process.kill(sleeper, 0)
    } catch {
      alive = false
    }
    assert.equal(alive, false, 'the process it left outside its tree is ended too')
  }
})

test('F39 review 9: the sweep names a folder only on a path boundary, and never sweeps a board\'s own folder', () => {
  const re = new RegExp(insidePattern('D:/boards/x/worker-board'))
  assert.equal(re.test('node d:\\boards\\x\\worker-board\\server.mjs'), true)
  assert.equal(re.test('node "d:\\boards\\x\\worker-board" --demo'), true)
  assert.equal(re.test('node d:\\boards\\x\\worker-board-t5-a6\\server.mjs'), false, 'another worktree beside it is not inside')
  const calls = []
  const run = (...args) => calls.push(args)
  stopInside('D:/boards/x/worker-board', Date.now(), run, ['D:\\boards\\x\\worker-board'])
  assert.equal(calls.length, 0, 'a board folder is never swept')
  // The re-check: a folder that holds a board (the project folder around it) is never swept either, and nothing is swept when
  // the list of boards cannot be read.
  stopInside('D:/boards/x', Date.now(), run, ['D:\\boards\\x\\worker-board'])
  stopInside('D:/temp/run-2', Date.now(), run, null)
  assert.equal(calls.length, 0, 'a folder holding a board, or no readable list: no sweep')
  assert.equal(holdsBoard('D:/boards', ['D:\\boards\\x\\worker-board']), true)
  assert.equal(holdsBoard('D:/boards/x/worker-board-t5', ['D:\\boards\\x\\worker-board']), false)
  if (process.platform === 'win32') {
    stopInside('D:/temp/run-1', Date.now(), run, ['D:\\boards\\x\\worker-board'])
    assert.equal(calls.length, 1)
    assert.match(calls[0][1].at(-1), /\$_\.ProcessId -ne \$PID/, 'never the sweep\'s own powershell')
  }
})

test('F39 review 10: with piped output the run counts on close, after the tail of its output', async () => {
  const { seen, stream } = sink()
  const start = () => {
    const child = new EventEmitter()
    child.pid = 4243
    child.stdout = new EventEmitter()
    child.stderr = new EventEmitter()
    setImmediate(() => {
      child.emit('exit', 0)
      // The pipe's tail comes a moment after the process ended.
      setTimeout(() => {
        child.stdout.emit('data', 'ℹ fail 0\n')
        child.emit('close', 0)
      }, 30)
    })
    return child
  }
  const code = await runTests({ files: ['x'], cores: 2, start, setPriority: () => {}, out: stream, err: stream })
  assert.equal(code, 0)
  assert.match(seen.text, /ℹ fail 0/)
})

test('F39, the re-check: the list of boards fails closed: a broken boards.json gives null, a missing one no boards', t => {
  const home = mkdtempSync(join(os.tmpdir(), 'boards-home-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  assert.equal(boardFolders({ WORKER_BOARD_HOME: home }), null, 'no list: no sweep')
  writeFileSync(join(home, 'boards.json'), '{ torn')
  assert.equal(boardFolders({ WORKER_BOARD_HOME: home }), null)
  writeFileSync(join(home, 'boards.json'), '{}')
  assert.equal(boardFolders({ WORKER_BOARD_HOME: home }), null, 'no list of boards in it: unreadable too')
  writeFileSync(join(home, 'boards.json'), JSON.stringify({ boards: [{ folder: 'D:\\boards\\x\\worker-board' }] }))
  assert.deepEqual(boardFolders({ WORKER_BOARD_HOME: home }), ['D:\\boards\\x\\worker-board'])
})

// F68 (chat 1, 2026-11-25): land.ps1's rerun alone of a failed file goes through the one-at-a-time queue and asks its priority by
// name (below normal until the PC plan's core fence, S5, may raise it to normal); every run's first line says its priority.
test('F68: a run asked for normal priority sets itself and node --test to normal, and its first line says the priority node --test has', async () => {
  const { start } = standIn(0)
  const set = []
  const { seen, stream } = sink()
  const code = await runTests({ files: ['test/a.test.mjs'], priority: NORMAL, cores: 4, start, setPriority: (...args) => set.push(args), getPriority: pid => (pid === 4242 ? NORMAL : LOW), out: stream, err: stream })
  assert.equal(code, 0)
  assert.equal(NORMAL, os.constants.priority.PRIORITY_NORMAL)
  assert.deepEqual(set, [[NORMAL], [4242, NORMAL]])
  assert.equal(seen.text, 'test run: priority normal\n')
})

test('S5: inside a heavy run\'s fence the run never goes above the fence\'s priority: idle stays idle, F68\'s normal is below normal', async () => {
  for (const [fence, asked, want] of [['Idle', LOW, os.constants.priority.PRIORITY_LOW], ['Idle', NORMAL, os.constants.priority.PRIORITY_LOW], ['BelowNormal', NORMAL, LOW], [undefined, NORMAL, NORMAL]]) {
    const set = []
    const { stream } = sink()
    await runTests({ files: ['x'], priority: asked, cores: 4, start: standIn(0).start, setPriority: (...args) => set.push(args), getPriority: () => want, out: stream, err: stream, env: fence ? { HEAVY_RUN_PRIORITY: fence } : {} })
    assert.deepEqual(set, [[want], [4242, want]], `${fence} fence, asked ${asked}`)
  }
})

test('F68: the full run says below normal; a priority that cannot be read says the asked one', async () => {
  const low = sink()
  await runTests({ files: ['x'], cores: 4, start: standIn(0).start, setPriority: () => {}, getPriority: () => LOW, out: low.stream, err: low.stream })
  assert.equal(low.seen.text, 'test run: priority below normal\n')
  const unread = sink()
  await runTests({ files: ['x'], priority: NORMAL, cores: 4, start: standIn(0).start, setPriority: () => {}, getPriority: () => { throw new Error('ESRCH') }, out: unread.stream, err: unread.stream })
  assert.equal(unread.seen.text, 'test run: priority normal\n')
  assert.deepEqual([LOW, NORMAL, os.constants.priority.PRIORITY_LOW, 3].map(priorityWord), ['below normal', 'normal', 'idle', 'nice 3'])
})

test('F68: the command line takes --priority=normal or below-normal beside the files; below normal and all files when not named', () => {
  assert.deepEqual(cliOf(['--priority=normal', 'test\\carryGit.test.mjs']), { priority: NORMAL, gate: false, guards: false, stopped: null, allowEmpty: false, files: ['test\\carryGit.test.mjs'] })
  assert.deepEqual(cliOf(['test/a.test.mjs', '--priority=below-normal']), { priority: LOW, gate: false, guards: false, stopped: null, allowEmpty: false, files: ['test/a.test.mjs'] })
  assert.deepEqual(cliOf([]), { priority: LOW, gate: false, guards: false, stopped: null, allowEmpty: false, files: ['test/**/*.test.mjs'] })
  // --gate asks for a go-live's files (land.ps1's gate: npm test -- --gate)
  assert.deepEqual(cliOf(['--gate']), { priority: LOW, gate: true, guards: false, stopped: null, allowEmpty: false, files: ['test/**/*.test.mjs'] })
  assert.throws(() => cliOf(['--priority=high', 'x']), /unknown priority "high"/)
})

test('F68: land.ps1 reruns a failed file through the one-at-a-time queue, asking below normal by name; the full run stays npm test, low', () => {
  const script = readFileSync(new URL('../tools/land.ps1', import.meta.url), 'utf8')
  const rerun = 'node tools/one-at-a-time.mjs rerun -- node tools/test.mjs --priority=below-normal {file}'
  assert.equal(script.match(/^\$gateFileCommand = '(.*)'\s*$/m)?.[1], rerun)
  assert.equal(script.match(/Get-Setting 'gateFile' '(.*)'\)\s*$/m)?.[1], rerun)
  assert.equal(script.match(/Get-Setting 'gateBoard' '(.*)'\)\s*$/m)?.[1], 'npm test -- --gate')
  assert.doesNotMatch(JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).scripts.test, /--priority/)
})

test('F68, the real case: land.ps1\'s own rerun command, started from a normal parent (a chat in Full), waits its turn in the queue and runs its test file at below normal priority',{ timeout: 180_000, skip: process.platform !== 'win32' && 'priority classes are Windows\' (land.ps1 runs there only)' }, t => {
  const root = fileURLToPath(new URL('..', import.meta.url))
  const folder = mkdtempSync(join(os.tmpdir(), 'test-run-rerun-'))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  const seen = join(folder, 'seen.txt')
  const file = join(folder, 'priority.test.mjs')
  writeFileSync(file, `import os from 'node:os'\nimport { writeFileSync } from 'node:fs'\nimport { test } from 'node:test'\ntest('priority', () => writeFileSync(${JSON.stringify(seen)}, String(os.getPriority())))\n`)
  // The command exactly as land.ps1 has it (its default), the file in its place.
  const command = readFileSync(join(root, 'tools', 'land.ps1'), 'utf8').match(/^\$gateFileCommand = '(.*)'\s*$/m)[1].replace('{file}', `"${file.replace(/\\/g, '/')}"`)
  // A parent at normal (a landing started from a chat in Full): its children inherit normal unless the rerun lowers itself.
  const parent = join(folder, 'normal-parent.mjs')
  writeFileSync(parent, [
    "import os from 'node:os'",
    "import { spawnSync } from 'node:child_process'",
    'os.setPriority(os.constants.priority.PRIORITY_NORMAL)',
    "const run = spawnSync(process.argv[2], { shell: true, cwd: process.argv[3], encoding: 'utf8', windowsHide: true })",
    "process.stdout.write(`parent priority ${os.getPriority()}\\n${run.stdout ?? ''}`)",
    "process.stderr.write(run.stderr ?? '')",
    'process.exitCode = run.status ?? 1',
  ].join('\n'))
  // This test's own lock (never the PC's), no held slot and no first-class word from the run around it, and no NODE_TEST_CONTEXT.
  const { NODE_TEST_CONTEXT: _context, HEAVY_RUN_HELD: _held, HEAVY_RUN_PID: _pid, HEAVY_RUN_FIRST: _first, ...plain } = process.env
  const env = { ...plain, HEAVY_RUN_LOCK: join(folder, 'heavy.lock'), HEAVY_RUN_FIRST: '1', HEAVY_RUN_POLL_MS: '50', HEAVY_RUN_SAY_MS: '200' }
  const run = spawnSync(process.execPath, [parent, command, root], { env, encoding: 'utf8', windowsHide: true, timeout: 150_000 })
  const said = `${run.stdout}\n${run.stderr}`
  assert.equal(run.status, 0, said)
  assert.match(said, new RegExp(`^parent priority ${os.constants.priority.PRIORITY_NORMAL}$`, 'm'), 'the parent really is normal')
  assert.match(said, /one-at-a-time: rerun runs now/, 'through the queue')
  assert.match(said, /^test run: priority below normal$/m)
  assert.equal(Number(readFileSync(seen, 'utf8')), os.constants.priority.PRIORITY_BELOW_NORMAL, 'the test file ran at below normal')
})

// P4 (keep the tests fast, the person's yes of 2026-11-26): each run lists every test file's seconds, and a go-live names
// the new or changed test files over 5 s (a report, not a gate).
test('P4: the reporter gives a file\'s end its time; a test\'s end gets none', async () => {
  const events = async function * () {
    yield { type: 'test:dequeue', data: { file: 'C:/r/test/a.test.mjs', nesting: 0, name: 'a.test.mjs' } }
    yield { type: 'test:complete', data: { file: 'C:/r/test/a.test.mjs', nesting: 1, name: 'a case', details: { duration_ms: 40 } } }
    yield { type: 'test:complete', data: { file: 'C:/r/test/a.test.mjs', nesting: 0, name: 'a.test.mjs', details: { duration_ms: 1234.5 } } }
  }
  const lines = []
  for await (const line of openFilesReporter(events())) lines.push(JSON.parse(line))
  assert.deepEqual(lines, [
    { at: 'start', file: 'C:/r/test/a.test.mjs', test: null },
    { at: 'end', file: 'C:/r/test/a.test.mjs', test: 'a case' },
    { at: 'end', file: 'C:/r/test/a.test.mjs', test: null, ms: 1234.5 },
  ])
})

test('P4: every test file with its seconds, the longest first; on a go-live the branch\'s test files over 5 s are named, else "none"', () => {
  const cwd = 'C:/r'
  const text = [
    { at: 'start', file: 'C:/r/test/a.test.mjs', test: null },
    { at: 'end', file: 'C:/r/test/a.test.mjs', test: 'a case' },
    { at: 'end', file: 'C:/r/test/a.test.mjs', test: null, ms: 6200 },
    { at: 'end', file: String.raw`C:\r\test\work\b.test.mjs`, test: null, ms: 7400 },
    { at: 'end', file: 'C:/r/test/c.test.mjs', test: null, ms: 300 },
  ].map(one => JSON.stringify(one)).join('\n')
  const times = fileTimes(text, cwd)
  assert.deepEqual(times.map(one => [one.file, one.seconds]), [['test/work/b.test.mjs', 7.4], ['test/a.test.mjs', 6.2], ['test/c.test.mjs', 0.3]])
  assert.deepEqual(timeLines(times), ['test files by time (seconds), 3 files:', '    7.4  test/work/b.test.mjs', '    6.2  test/a.test.mjs', '    0.3  test/c.test.mjs'])
  // a go-live: the branch changed a (slow) and c (fast); b is slow but not the branch's
  assert.equal(timeLines(times, [String.raw`test\a.test.mjs`, 'test/c.test.mjs', 'src/x.mjs']).at(-1), 'slow new or changed test files (over 5 s): test/a.test.mjs (6.2 s)')
  assert.equal(timeLines(times, ['src/x.mjs']).at(-1), 'slow new or changed test files (over 5 s): none')
  assert.equal(timeLines(times, null).length, 4, 'not a go-live: no such line')
  assert.equal(SLOW_NEW_S, 5)
})

// F117 (2026-12-01): a file that called process.exit(0) halfway was green in a main run, and its tests after that never ran. Mutants: the run stays
// green, the file is not named, its name is another one than node gives, another file is named, why it failed left out, the run's own code lost, a run
// that stalled says it too.
const playRun = async (t, files, { alone = false, start = realStart() } = {}) => {
  const { folder } = hangFolder(t, 'green.test.mjs', "import { test } from 'node:test'\ntest('passes', () => {})\n")
  for (const [name, body] of Object.entries(files)) writeFileSync(join(folder, name), body)
  const { seen, stream } = sink()
  const names = [...(alone ? [] : ['green.test.mjs']), ...Object.keys(files)]
  const eventsFile = join(folder, 'events.jsonl')
  const code = await runTests({ files: names, cores: 4, start, setPriority: () => {}, out: stream, err: stream, cwd: folder, eventsFile })
  return { code, text: seen.text, events: readFileSync(eventsFile, 'utf8'), folder }
}
const IMPORT = "import { before, describe, it, test } from 'node:test'\n"
/** A run of one file alone, for real: its verdict, its reporter's lines, its output and its result as the go-live compares it. */
const aloneRun = async (t, body) => {
  const { code, text, events } = await playRun(t, { 'x.test.mjs': body }, { alone: true })
  const verdict = gateVerdict(text, 'board', code)
  return { code, text, events, verdict, result: runResult({ verdict, events, file: 'x.test.mjs', open: [], changed: [] }) }
}
// It waits first: a process that ends before it sent anything looks the same as a file without tests, so its reason is `none` (below).
const EARLY = "import { test } from 'node:test'\ntest('a', () => new Promise(done => setTimeout(done, 300)))\ntest('b', () => { process.exit(0) })\ntest('c', () => {})\n"

test('F117, the real case: a file whose process ends early makes the run red and is named as failed, so a go-live runs it again alone, where it is red for its tests too', { timeout: 60_000 }, async t => {
  const { code, text } = await playRun(t, { 'early.test.mjs': EARLY })
  assert.equal(code, 1, text)
  assert.match(text, /^ℹ fail 0$/m, 'node itself calls it green')
  assert.ok(text.includes('test files that failed as a whole: 1\ntest at early.test.mjs:1:1\n✖ early.test.mjs\n  its process ended before its tests did (it sent no summary of its own)\n'), text)
  assert.deepEqual(gateVerdict(text, 'board', code), { ok: false, why: '1 test file(s) failed as a whole', cause: 'tests', files: ['early.test.mjs'] })
})

// F117, chat 1's rule: a test file that sends no test of its own is red (the run of all 702 files on 2026-12-01 had none, so there is no list of
// exceptions). Mutants: such a file stays green, a group counts as a test, a skipped or a todo test does not, the green file beside it is named too, its
// reason left out or another one, a file that node itself calls failed told again.
const NONE = 'it sent no test of its own (it has none, or only groups without any, or its process ended before it sent one)'
for (const [name, body, failed] of [
  ['an empty file', '', 'none'],
  ['a file with only an empty group', `${IMPORT}describe('a group', () => {})\n`, 'none'],
  ['a file with only empty groups, also one in another', `${IMPORT}describe('one', () => {})\ndescribe('two', () => { describe('in it', () => {}); describe('in it too', () => {}) })\n`, 'none'],
  ['a file with only a skipped group, whose cases node never sees', `${IMPORT}describe.skip('a group', () => { it('a case', () => {}) })\n`, 'none'],
  ['a file with only a todo group that fails', `${IMPORT}describe('a group', { todo: true }, () => { throw new Error('not yet') })\n`, 'none'],
  ['a file whose process ends with 0 before it sends anything', `${IMPORT}process.exit(0)\ntest('never', () => {})\n`, 'none'],
  ['a file whose process ends with 1 before it sends anything (node itself calls it failed)', `${IMPORT}process.exit(1)\ntest('never', () => {})\n`, 'node'],
  ['a file whose every case is skipped', `${IMPORT}test('a', { skip: 'not here' }, () => {})\ntest.skip('b', () => {})\n`, null],
  ['a file whose only cases are in a group in a group, after an empty one', `${IMPORT}describe('one', () => {})\ndescribe('two', () => { describe('in it', () => { it('a', () => {}); it('b', () => {}) }) })\n`, null],
  ['a file whose every case is todo', `${IMPORT}test('a', { todo: true }, () => { throw new Error('not yet') })\ntest.todo('b')\n`, null],
]) {
  const says = { none: 'makes the run red and is the only one named, beside a green one', node: 'is red and named once', null: 'stays green' }[failed]
  test(`F117, the real case: ${name} ${says}`, { timeout: 60_000 }, async t => {
    const { code, text } = await playRun(t, { 'x.test.mjs': body })
    const verdict = gateVerdict(text, 'board', code)
    if (failed === null) {
      assert.deepEqual([code, verdict], [0, { ok: true, why: null }], text)
      assert.doesNotMatch(text, /failed as a whole/)
    } else if (failed === 'node') {
      assert.deepEqual([code, verdict], [1, { ok: false, why: 'the summary says fail 1', cause: 'tests', files: ['x.test.mjs'] }], text)
      assert.doesNotMatch(text, /failed as a whole/)
    } else {
      assert.match(text, /^ℹ fail 0$/m, 'node itself calls it green')
      assert.ok(text.includes(`test files that failed as a whole: 1\ntest at x.test.mjs:1:1\n✖ x.test.mjs\n  ${NONE}\n`), text)
      assert.deepEqual([code, verdict], [1, { ok: false, why: '1 test file(s) failed as a whole', cause: 'tests', files: ['x.test.mjs'] }], text)
    }
  })
}

// The core review, big point 1: node puts a group's cases in its queue only after the group's before hooks, so when such a hook or the group's body
// fails, a file with only that group sends no test:enqueue of a test, though node calls it failed and names its cases. `none` is only for a file that
// node would call green. Mutants: `none` is told all the same, only a failed test (not a group) rules it out, or a failed todo does too.
const FAULT = "throw new Error('old fault')"
for (const [name, body, late] of [
  ["a group's hook that throws", `describe('g', () => { before(() => { ${FAULT} }); it('a', () => {}); it('b', () => {}) })`, false],
  ["a group's hook that times out", "describe('g', () => { before(() => new Promise(done => setTimeout(done, 400)), { timeout: 40 }); it('a', () => {}); it('b', () => {}) })", true],
  ["the file's own hook that throws", `before(() => { ${FAULT} })\ndescribe('g', () => { it('a', () => {}) })`, false],
  ["a group's body that throws before its cases", `describe('g', () => { ${FAULT}; it('a', () => {}) })`, false],
  ["a group's body that throws after its cases", `describe('g', () => { it('a', () => {}); ${FAULT} })`, false],
]) {
  test(`F117, the real case: ${name}, in a file with nothing else, is no file without tests: it is compared with main, which excuses no failure but an assertion of a case`, { timeout: 60_000 }, async t => {
    const { code, text, events, verdict, result } = await aloneRun(t, `${IMPORT}${body}\n`)
    assert.deepEqual([code, verdict.ok, verdict.files, result.run.fileFailed, ownFailures(events)], [1, false, ['x.test.mjs'], false, []], text)
    assert.doesNotMatch(text, /failed as a whole/)
    assert.ok(result.run.cases.some(one => one.at(-1) === 'g'), JSON.stringify(result.run.cases))
    // F132: the cause is of its lines, as the log's summary counts no failed hook. Nobody can tell whether a hook or a group's body failed the same way.
    const g = result.run.cases.findIndex(one => one.at(-1) === 'g')
    assert.deepEqual([result.cause, result.run.late[g], result.run.unsure[g]], ['tests', false, late ? 'limit' : 'other'], JSON.stringify(result.run))
    assert.equal(nextStep({ alone: result }).step, 'run-main')
    assert.equal(nextStep({ alone: result, main: result }).step, 'last-try')
  })
}

// F132: the cause of a run alone as a go-live makes it, by tools/test.mjs: the PC's only when node itself timed out or cancelled all that failed. Each
// failure outside a case must not get lost: node's summary counts no failed hook of a group, and some have no line of their own. Mutants: each of them
// the PC's again (the cause from the log, only the late ones looked at, the code not looked at, a file that failed as a whole left out).
const WAIT = 'const wait = ms => new Promise(done => setTimeout(done, ms))\n'
const BAD = "() => { throw new Error('real') }"
const ALONE = [
  ['a test that times out', "test('a', { timeout: 40 }, () => wait(400))", 'pc'],
  ['a parent that times out with a subtest that waits', "test('a', { timeout: 100 }, async t => { await t.test('b', () => wait(500)) })", 'pc'],
  // Its price (F132's review): node counts the parent as a failed test, and the log cannot tell that only its subtest failed. Under describe() it is the PC's.
  ['a subtest that times out in a parent test() (fail 1, cancelled 1)', "test('a', async t => { await t.test('b', { timeout: 40 }, () => wait(400)) })", 'tests', 1],
  ['a case that times out in a group (fail 0, cancelled 1)', "describe('g', () => { it('b', { timeout: 40 }, () => wait(400)) })", 'pc', 0],
  ['a test that never settles after one that ended', "await test('a', () => {})\ntest('b', () => new Promise(() => {}))", 'pc'],
  ['a parent that times out after a subtest that really failed', `test('a', { timeout: 100 }, async t => { await t.test('c', ${BAD}); await t.test('b', () => wait(500)) })`, 'tests'],
  ['one that times out beside one that really failed', `test('a', { timeout: 40 }, () => wait(400))\ntest('b', ${BAD})`, 'tests'],
  ['an assertion that prints "cancelled 0"', "test('a', () => { throw new Error('ℹ fail 0\\nℹ cancelled 0') })", 'tests'],
  ["node's own sentence, thrown", "test('a', () => { throw 'test timed out after 40ms' })", 'tests'],
  ["a time limit of the test's own", "test('a', async () => { await new Promise((_, no) => { const s = AbortSignal.timeout(30); s.onabort = () => no(s.reason) }) })", 'tests'],
  ["a group's before hook that really fails (fail 0, cancelled 1)", `describe('g', () => { before(${BAD}); it('a', () => {}) })`, 'tests', 0],
  ["a group's before hook that times out (fail 0, cancelled 1)", "describe('g', () => { before(() => wait(400), { timeout: 40 }); it('a', () => {}) })", 'tests', 0],
  ["a group's after hook that really fails (fail 0, cancelled 0)", `describe('g', () => { after(${BAD}); it('a', () => {}) })`, 'tests', 0],
  ["a group's after hook that times out (fail 0, cancelled 0)", "describe('g', () => { after(() => wait(400), { timeout: 40 }); it('a', () => {}) })", 'tests', 0],
  ["a group's beforeEach hook that times out", "describe('g', () => { beforeEach(() => wait(400), { timeout: 40 }); it('a', () => {}) })", 'tests'],
  ["the file's own after hook that really fails", `after(${BAD})\ntest('a', () => {})`, 'tests'],
  ['an error after the last test', "test('a', () => {})\nsetTimeout(() => { throw new Error('late') }, 200)", 'tests'],
  ['an error after the last test, beside one that times out', "test('a', { timeout: 40 }, () => wait(100))\nsetTimeout(() => { throw new Error('late') }, 300)", 'tests'],
  ['a promise of nobody that is refused', "test('a', () => wait(100))\nPromise.reject(new Error('nobody'))", 'tests'],
  ['an error at the top of the file', "test('a', () => {})\nthrow new Error('top')", 'tests'],
  ['a file that cannot be loaded', "import './gone.mjs'", 'tests'],
  ['a process that ends with 0 before its tests do', "test('a', () => wait(300))\ntest('b', () => { process.exit(0) })\ntest('c', () => {})", 'tests', 0],
  ['a process that ends with 0 after one that timed out', "test('a', { timeout: 40 }, () => wait(100))\ntest('b', async () => { await wait(300); process.exit(0) })\ntest('c', () => {})", 'tests'],
  ['a process that ends with 7', "test('a', () => wait(300))\ntest('b', () => { process.exit(7) })", 'tests'],
  ['a process that is killed', "test('a', () => wait(300))\ntest('b', () => { process.kill(process.pid, 'SIGKILL') })", 'tests'],
  ['a file without a test', '', 'tests', 0],
]
// Side by side, as each waits for a run of its own.
test('F132, the real run of a file alone, for each kind of failure: the PC\'s only when node timed out or cancelled all that failed', { concurrency: 6, timeout: 120_000 }, async (all) => {
  await Promise.all(ALONE.map(([name, body, cause, fails]) => all.test(`${name}: it failed for ${cause === 'pc' ? 'the PC' : 'its tests'}`, { timeout: 60_000 }, async (t) => {
    const { code, text, events, verdict, result } = await aloneRun(t, `import { after, beforeEach } from 'node:test'\n${IMPORT}${WAIT}${body}\n`)
    assert.deepEqual([code, verdict.ok, verdict.stop], [1, false, undefined], text)
    if (fails !== undefined) assert.match(text, new RegExp(`^ℹ fail ${fails}$`, 'm'), 'what node itself counts as failed')
    assert.deepEqual([result.cause, result.run.ended, result.run.whole], [cause, true, true], `${text}\n${events}`)
    assert.equal(nextStep({ alone: result, never: 'it is a guard test' }).kind, cause === 'pc' ? 'pc-fault' : 'own-gate')
    // The daily check goes by the same: red for each of them, no verdict for what only timed out or got cancelled.
    const daily = dailyOf({ day: '2026-12-01', output: text, verdict, events })
    assert.equal(daily.result, cause === 'pc' ? 'none' : 'red', `${JSON.stringify(daily)}\n${text}`)
    const hook = /^a group's (\w+) hook/.exec(name)?.[1]
    if (hook !== undefined) assert.match(daily.why, new RegExp(`the ${hook} hook of 'g`))
    // The same lines with one of them cut off, without any, or with another run's: never the PC's.
    const lines = events.split('\n')
    const other = events.replaceAll(/"run":"[0-9a-f]+"/g, '"run":"other"').split('\n').filter(line => line.includes('"at":"fail"'))
    for (const broken of ['', undefined, lines.slice(0, -2).join('\n'), [lines[0].slice(0, -5), ...lines.slice(1)].join('\n'), ...(other.length > 0 ? [[other[0], ...lines].join('\n')] : [])]) {
      assert.equal(runResult({ verdict, events: broken, file: 'x.test.mjs', open: [], changed: [] }).cause, 'tests', String(broken))
    }
  })))
})

// The core review, big point 2: one file ends badly (its line is written at once), then the runner itself dies. Named, that one file would be run
// again alone, and if it passed, the whole run would count as passed. Mutant: the files are told without the run's own summary.
test('F117, the real case: a run that was cut off before its summary says nothing of files that failed as a whole, so it names none and stays refused', { timeout: 60_000 }, async t => {
  // Ends the runner alone (by its own handle) once it has written that line. A file is still open then, until this test is over.
  const start = (program, args, options) => {
    const child = realStart()(program, args, options)
    const look = setInterval(() => {
      const file = join(options.cwd, 'events.jsonl')
      if (existsSync(file) && readFileSync(file, 'utf8').includes('"why":"end"')) child.kill('SIGKILL')
    }, 50)
    child.on('exit', () => clearInterval(look))
    return child
  }
  const { text, events, code, folder } = await playRun(t, {
    'a-ends.test.mjs': `${IMPORT}test('a', () => { process.exit(3) })\n`,
    'b-open.test.mjs': "import { existsSync } from 'node:fs'\nfor (let looks = 0; looks < 400 && !existsSync('over'); looks += 1) await new Promise(done => setTimeout(done, 50))\nprocess.exit(0)\n",
    'c-fails.test.mjs': `${IMPORT}test('c', () => { throw new Error('a real failure') })\n`,
  }, { start })
  writeFileSync(join(folder, 'over'), '')
  // The open file's process stands in the folder until it has seen that.
  await rm(folder, { recursive: true, force: true, maxRetries: 50, retryDelay: 100 })
  assert.deepEqual([ownFailures(events).map(one => one.why), events.includes('"at":"summary"')], [['end'], false], events)
  assert.doesNotMatch(text, /failed as a whole/)
  assert.deepEqual(gateVerdict(text, 'board', code), { ok: false, why: 'no summary line in the output (a line "fail N" is missing)', cause: 'pc' }, text)
})

// Its other files may not have been run, or their results were held back. Mutant: a run that stalled says it too.
test('F117, the real case: a run that stalled says nothing of files that failed as a whole, also when one did before; it stays a stall', { timeout: 120_000 }, async t => {
  const { folder } = hangFolder(t, 'a-ended.test.mjs', `${IMPORT}test('a', () => { process.exit(3) })\n`)
  writeFileSync(join(folder, 'b-hangs.test.mjs'), 'setInterval(() => {}, 1000)\nawait new Promise(() => {})\n')
  const { seen, stream } = sink()
  const eventsFile = join(folder, 'events.jsonl')
  const code = await runTests({
    files: ['a-ended.test.mjs', 'b-hangs.test.mjs'], cores: 4, start: realStart(), setPriority: () => {}, timeoutMs: 600_000, stallMs: 5000, watchMs: 250, out: stream, err: stream, cwd: folder, eventsFile,
  })
  assert.deepEqual([code, gateVerdict(seen.text, 'board', code).stop], [1, 'stall'], seen.text)
  assert.ok(ownFailures(readFileSync(eventsFile, 'utf8')).some(one => one.why === 'end'), 'the first had failed as a whole')
  assert.doesNotMatch(seen.text, /failed as a whole/)
})

// The same way as for any failure outside a case (notComparable), no second rule. Mutants: such a run can be compared, main's counts as a run that
// passed, and the other reasons left out of the words.
test('F117, the real case: a file that sends no test is never excused, also when main says the same: alone, then the last try, then refused and named; on main it excuses nothing', { timeout: 60_000 }, async t => {
  const OUTSIDE = 'failed outside any case (it could not be loaded, its process ended early, it had an error after its tests, or it sent no test)'
  const [none, red, green] = [await aloneRun(t, ''), await aloneRun(t, `${IMPORT}test('a', () => { throw new Error('no') })\n`), await aloneRun(t, `${IMPORT}test('a', () => {})\n`)]
  assert.deepEqual(none.verdict, { ok: false, why: '1 test file(s) failed as a whole', cause: 'tests', files: ['x.test.mjs'] })
  assert.deepEqual([red.verdict.cause, red.result.run.cases, green.verdict.ok], ['tests', [['a']], true])
  for (const main of [null, none.result]) {
    const asked = nextStep({ alone: none.result, main })
    assert.deepEqual([asked.step, asked.why], ['last-try', `not compared with main: the rerun alone ${OUTSIDE}`])
    const refused = nextStep({ alone: none.result, main, last: none.result })
    assert.deepEqual([refused.step, refused.kind, refused.why], ['refused', 'own-gate', `it failed again alone and in the last try; not compared with main: the rerun alone ${OUTSIDE}`])
    assert.equal(nextStep({ alone: none.result, main, last: green.result }).step, 'pass')
  }
  assert.equal(nextStep({ alone: red.result }).step, 'run-main')
  const onMain = nextStep({ alone: red.result, main: none.result })
  assert.deepEqual([onMain.step, onMain.why], ['last-try', `it could not be compared with main: main's run ${OUTSIDE}`])
})

// Mutants: a filter in one of land.ps1's commands, or one that tools/test.mjs adds by itself.
test('F117: none of land.ps1\'s runs can leave cases out, by their real command lines: the main run, the guards, a file alone (also on main and as the last try) and the daily run', async () => {
  const land = readFileSync(new URL('../tools/land.ps1', import.meta.url), 'utf8')
  const script = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).scripts.test
  // Each command is there as a value and as its setting's default.
  const commands = [...new Set([...land.matchAll(/'(npm test -- [^']*|node tools\/[^']*tools\/test\.mjs[^']*|node tools\/test\.mjs[^']*)'/g)].map(one => one[1]))]
  for (const word of ['npm test -- --gate', 'node tools/test.mjs --guards', '-- node tools/test.mjs --priority=below-normal {file}']) assert.ok(commands.some(one => one.includes(word)), `${word}: ${commands.join(' | ')}`)
  const argsOf = async (words) => {
    const { files, priority } = cliOf(words)
    const { calls, start } = standIn(0)
    await runTests({ files, priority, cores: 4, start, setPriority: () => {}, out: sink().stream, err: sink().stream })
    return calls[0].args
  }
  for (const command of commands) {
    const full = command.replace(/^npm test -- /, `${script} `)
    const words = full.slice(full.indexOf('tools/test.mjs') + 'tools/test.mjs'.length).trim().split(/\s+/).map(word => word.replace('{file}', 'test/a.test.mjs'))
    assert.equal(leavesCasesOut(await argsOf(words)), false, command)
    assert.equal(leavesCasesOut(await argsOf(['--test-name-pattern=x', ...words])), true, `${command}, with a filter`)
  }
})

test('F117, the real case: a green run says nothing of it; a late error beside an old failed case is named once, with what node says of it', { timeout: 60_000 }, async t => {
  const green = await playRun(t, {})
  assert.equal(green.code, 0)
  assert.doesNotMatch(green.text, /failed as a whole/)
  assert.deepEqual(gateVerdict(green.text, 'board', 0), { ok: true, why: null })
  const late = await playRun(t, { 'late.test.mjs': "import { test } from 'node:test'\ntest('old', () => { throw new Error('old') })\nsetTimeout(() => { throw new Error('after all') }, 300)\n" })
  assert.equal(late.code, 1)
  assert.ok(late.text.includes('✖ late.test.mjs\n  an error after its test, or after all its tests\n'), late.text)
  assert.deepEqual(gateVerdict(late.text, 'board', 1), { ok: false, why: 'the summary says fail 1; 1 test file(s) failed as a whole', cause: 'tests', files: ['late.test.mjs'] })
  // A file that cannot be loaded is in node's own list: it is not told again.
  const load = await playRun(t, { 'load.test.mjs': "import './gone.mjs'\n" })
  assert.equal(load.code, 1)
  assert.doesNotMatch(load.text, /failed as a whole/)
})
