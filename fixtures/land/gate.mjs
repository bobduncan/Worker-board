// The made-up gate of the landing tests (test/landScript.test.mjs, test/landScriptFull.test.mjs; the world: test/landWorld.mjs): prints where it ran (the script runs it in a worktree of the branch's head,
// with the junction to node_modules) and a summary the way the real gates do.
//   node gate.mjs board-pass | board-fail | board-fail-files | no-summary | print-env | mod-pass | mod-fail | board-pass-then-copy <from> <to>
//     | board-pass-then-empty (a gate that empties node_modules through the junction) | board-pass-then-block (a gate that leaves a
//     real folder where the junction was, so rmdir cannot remove it) | board-queued-then-pass (F14: waits in the one-at-a-time queue
//     for 2.5 s, then runs now and passes) | board-hang-after-start <pid file> (F14: runs now, starts a child that writes its pid there,
//     then hangs) | board-hang-after-noisy-start <pid file> (the same, with 64 KB of output right after the runs-now line)
//     | compare <plan> <file> (a test that also fails on main: see below)
//     | board-hang-open | board-hang-late | board-stall-open | board-pass-own | board-fail-own | daily-red | mod-in-queue | mod-hang (one check: see each below)
import { spawn, spawnSync } from 'node:child_process'
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, writeFileSync } from 'node:fs'
import { getPriority, tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

// F68: `--priority=<word>` (anywhere) makes it write tools/test.mjs's first line, "test run: priority <word>" (- as a space).
const words = process.argv.slice(2)
const asked = words.find(word => word.startsWith('--priority='))
const [mode, from, to] = words.filter(word => !word.startsWith('--priority='))
console.log(`gate cwd: ${process.cwd()}`)
if (asked !== undefined) console.log(`test run: priority ${asked.slice('--priority='.length).replace(/-/g, ' ')}`)
console.log(`node_modules marker: ${existsSync('node_modules/marker.txt') ? 'present' : 'missing'}`)
const board = (fails, cancelled = 0) => {
  console.log('✔ a made-up test (0.1ms)')
  console.log('✔ a test that prints fail 0 in its name (0.1ms)')
  console.log('ℹ tests 2')
  console.log(`ℹ pass ${2 - fails - cancelled}`)
  console.log(`ℹ fail ${fails}`)
  console.log(`ℹ cancelled ${cancelled}`)
}
if (mode === 'board-pass') {
  // One check: what tools/test.mjs --gate says of the PC before and after the tests (src/pcSpeed.mjs).
  console.log('pc speed: 12 program starts, median 22 ms, highest 274 ms, 1 failed; CPU level full')
  board(0)
  console.log('main run: 9.4 min awake, slow: over 9 min (1.5 times the normal 6)')
}
// P4: the gate's last line, with slow new or changed test files (board-pass-slow-new) or with none (board-pass-slow-none).
else if (mode === 'board-pass-slow-new' || mode === 'board-pass-slow-none') {
  board(0)
  console.log('test files by time (seconds), 2 files:\n    7.2  test/alpha.test.mjs\n    0.3  test/beta.test.mjs')
  // The threshold is not 5 here, so a landing that says it says the gate's own number (P4, core review nit).
  console.log(`slow new or changed test files (over 6 s): ${mode === 'board-pass-slow-new' ? 'test/alpha.test.mjs (7.2 s)' : 'none'}`)
}
// F39: a gate that takes a while, so a second landing can start beside it.
// F39 (a): what tools/test.mjs writes when its stall watchdog ends a run: no summary, the open files as `test at` lines.
else if (mode === 'board-stalled') {
  console.error('one-at-a-time: test runs now (waited 1 s)')
  console.log('✔ a made-up test (0.1ms)')
  console.log('\nstalled: no test output for 15 minutes; files still open: test/alpha.test.mjs (waits for a page)')
  process.exitCode = 1
}
// One check: a run that hangs (board-hang-open) or stalls (board-stall-open) with files open, as tools/test.mjs leaves it for land.ps1
// (GOLIVE_EVENTS and its .quiet): `from` how long no file had ended (ms), `to` the open files (a comma between them).
else if (mode === 'board-hang-open' || mode === 'board-stall-open') {
  const at = (what, file) => JSON.stringify({ at: what, file: join(process.cwd(), file), test: null })
  writeFileSync(process.env.GOLIVE_EVENTS, [at('start', 'test/other.test.mjs'), at('end', 'test/other.test.mjs'), ...to.split(',').map(file => at('start', file))].join('\n'))
  writeFileSync(`${process.env.GOLIVE_EVENTS}.quiet`, from)
  console.error('one-at-a-time: test runs now (waited 0 s)')
  if (mode === 'board-hang-open') setTimeout(() => {}, 120000)
  else {
    console.log(`\nstalled: no test output for 15 minutes; files still open: ${to}`)
    process.exitCode = 1
  }
}
// F135: a main run with the files `to` open that the script stops at its limit, while node's own runner still writes that the first of them ended. What is
// open was written down at its last look, by the worktree's own tools/test.mjs (one that can). That last line is written by a program outside
// the stopped tree, as soon as this one is gone; it then makes the file `GATE_LATE_FILE`. Its folder and its command line name no worktree.
else if (mode === 'board-hang-late') {
  const events = process.env.GOLIVE_EVENTS
  const at = (what, file) => `${JSON.stringify({ at: what, file: join(process.cwd(), file), test: null })}\n`
  const [first] = to.split(',')
  writeFileSync(events, to.split(',').map(file => at('start', file)).join(''))
  writeFileSync(`${events}.quiet`, from)
  const tool = await import(pathToFileURL(join(process.cwd(), 'tools', 'test.mjs')).href)
  tool.writeOpen?.(events, readFileSync(events), { stopping: false, everyMs: 30_000 })
  const late = `const { appendFileSync, writeFileSync } = require('node:fs'); const { E, L, P, D } = process.env; const end = Date.now() + 60000
    const look = setInterval(() => { let runs = true; try { process.kill(Number(P), 0) } catch { runs = false } if (runs && Date.now() < end) return; clearInterval(look); if (!runs) { appendFileSync(E, L); writeFileSync(D, 'late') } }, 5)`
  const starts = `require('node:child_process').spawn(process.execPath, ['-e', process.env.CODE], { detached: true, stdio: 'ignore', windowsHide: true }).unref()`
  spawnSync(process.execPath, ['-e', starts], { cwd: tmpdir(), windowsHide: true, env: { ...process.env, CODE: late, E: events, L: at('end', first), P: String(process.pid), D: process.env.GATE_LATE_FILE } })
  console.error('one-at-a-time: test runs now (waited 0 s)')
  setTimeout(() => {}, 120000)
}
// A test that also fails on main: one file (`to`) alone. `from` is the plan: `change`, a file that only the change has, and
// for each of `files` what its run `alone`, on `main` and its `last` try do: the cases that fail (none: it passes; one whose name starts
// with "late" times out), 'hang' or 'stall'. Those two leave their file open, as tools/test.mjs does. Each run is noted in `from`.log.
else if (mode === 'compare') {
  const log = `${from}.log`
  const plan = JSON.parse(readFileSync(from, 'utf8'))
  const seen = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : []
  const which = !existsSync(plan.change) ? 'main' : seen.some(one => one.file === to && one.which === 'alone') ? 'last' : 'alone'
  const { HEAVY_RUN_FIRST: first, HEAVY_RUN_CAME_AT: cameAt } = process.env
  appendFileSync(log, `${JSON.stringify({ file: to, which, cwd: process.cwd(), owner: existsSync(`${process.cwd()}.owner`), linked: existsSync('node_modules/marker.txt'), first, cameAt })}\n`)
  const does = plan.files[to][which]
  if (does === 'hang' || does === 'stall') {
    writeFileSync(process.env.GOLIVE_EVENTS, JSON.stringify({ at: 'start', file: join(process.cwd(), to), test: null }))
    console.error('one-at-a-time: rerun runs now (waited 0 s)')
    if (does === 'hang') setTimeout(() => {}, 120000)
    else {
      console.log(`\nstalled: no test output for 15 minutes; files still open: ${to}`)
      process.exitCode = 1
    }
  } else {
    // A timeout of node's own is no failed test for its summary, and each failure has the name of its run (F132). Any other one of a case is the same
    // failure in each run (its place and the hash of its values).
    const late = name => name.startsWith('late')
    const cases = does.map(name => ({ at: 'fail', run: 'made-up', file: join(process.cwd(), to), case: ['group', name], ...(late(name) ? { late: true } : { place: '12:1', same: 'a'.repeat(64) }) }))
    writeFileSync(process.env.GOLIVE_EVENTS, [...cases, { at: 'summary', run: 'made-up', tests: 2 }].map(one => JSON.stringify(one)).join('\n'))
    // As node --test says it: the counts first, then the failures (a failure's text goes on to the end of what is read).
    board(does.filter(name => !late(name)).length, does.filter(late).length)
    if (does.length > 0) console.log(`✖ failing tests:\n${does.map(name => `\ntest at ${to.replace(/\//g, '\\')}:12:1\n✖ ${name} (2ms)\n  ${late(name) ? "'test timed out after 5ms'" : 'AssertionError: no'}\n`).join('')}`)
    process.exitCode = does.length > 0 ? 1 : 0
  }
}
// One check: a main run that has the go-live script's own test in it, as tools/test.mjs --gate says it for a change of what that tests.
else if (mode === 'board-pass-own') {
  console.log('go-live check: runs test/landScriptFull.test.mjs (fixtures/land/x.txt changed)')
  board(0)
}
// The same, but that test file is the one that fails.
else if (mode === 'board-fail-own') {
  console.log('go-live check: runs test/landScriptFull.test.mjs (tools/remove-task-folder.mjs changed)')
  board(1)
  console.log('✖ failing tests:\n\ntest at test/landScriptFull.test.mjs:12:1\n✖ c (2ms)\n  AssertionError: no\n')
  process.exitCode = 1
}
// One check: the daily run by itself. It fails, with a failed case in its reporter's lines and its file in the list of failures.
else if (mode === 'daily-red') {
  writeFileSync(process.env.GOLIVE_EVENTS, [{ at: 'fail', run: 'made-up', file: join(process.cwd(), from), case: ['group', 'a made-up case'] }, { at: 'summary', run: 'made-up', tests: 2 }].map(one => JSON.stringify(one)).join('\n'))
  console.log(`✖ failing tests:\n\ntest at ${from.replace(/\//g, '\\')}:12:1\n✖ a made-up case (2ms)\n  AssertionError: no\n`)
  board(1)
  process.exitCode = 1
}
// One check: the mod check in the test queue. It writes what it sees to `from`.json (its folder, environment, priority, who holds the
// slot and who waits), waits for the file `from`.go, and writes who waits at its end to `from`.ended. It ends by itself after a minute.
else if (mode === 'mod-in-queue') {
  const label = file => JSON.parse(readFileSync(file, 'utf8')).label
  const waiting = () => readdirSync(`${process.env.HEAVY_RUN_LOCK}.queue`).filter(name => name.endsWith('.json')).sort().map(name => label(join(`${process.env.HEAVY_RUN_LOCK}.queue`, name)))
  const saw = { cwd: process.cwd(), priority: getPriority(), holder: label(process.env.HEAVY_RUN_LOCK), waiting: waiting(), env: process.env }
  writeFileSync(`${from}.new`, JSON.stringify(saw))
  // F156 (b): a rename, not a copy: a copy makes the target first and holds it while it writes, so the test that waits for it to exist
  // read it half written (EBUSY). The target is absent (the test removes it before each run), so the rename is whole at once.
  renameSync(`${from}.new`, `${from}.json`)
  const until = Date.now() + 60_000
  const look = setInterval(() => {
    if (!existsSync(`${from}.go`) && Date.now() < until) return
    clearInterval(look)
    writeFileSync(`${from}.ended`, JSON.stringify(waiting()))
    console.log('(pass) a made-up mod test [0.4ms]\n\n 2 pass\n 0 fail\nRan 2 tests across 1 files. [10ms]')
    process.exitCode = Number(to ?? 0)
  }, 50)
}
else if (mode === 'mod-hang') setTimeout(() => {}, 120000)
// F156: with GATE_HOLD (a file path) it passes once the test writes that file, not on its timer (a loaded PC outran the timer); after
// GATE_HOLD_CAP_MS (60 s) without it the gate fails, so the landing and its test fail loudly. Without GATE_HOLD the timer, as before.
else if (mode === 'board-slow-pass' && process.env.GATE_HOLD) {
  const end = Date.now() + Number(process.env.GATE_HOLD_CAP_MS ?? 60_000)
  const look = setInterval(() => {
    if (existsSync(process.env.GATE_HOLD)) {
      clearInterval(look)
      board(0)
    } else if (Date.now() >= end) {
      clearInterval(look)
      console.error('F156: GATE_HOLD never came')
      board(1)
      process.exitCode = 1
    }
  }, 100)
}
else if (mode === 'board-slow-pass') setTimeout(() => board(0), Number(process.env.GATE_SLOW_MS ?? 8000))
// F39 (part 6): a gate that leaves a process behind outside its tree, its folder in its command line (a WMI-started board's way).
else if (mode === 'board-pass-leave-sleeper') {
  const sleeper = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 120000)', process.cwd()], { detached: true, stdio: 'ignore', windowsHide: true })
  sleeper.unref()
  // The time after the number: a process that has the number later started after it (test/landWorld.mjs stillRuns).
  writeFileSync(process.env.GATE_PID_FILE, `${sleeper.pid} ${Date.now()}`)
  board(0)
}
else if (mode === 'print-env') {
  console.log(`env NO_COLOR=${process.env.NO_COLOR ?? 'unset'} FORCE_COLOR=${process.env.FORCE_COLOR ?? 'unset'}`)
  board(0)
} else if (mode === 'board-fail-files') {
  console.log('✖ a made-up failing test (2ms)')
  console.log('✖ failing tests:')
  console.log('test at test/alpha.test.mjs:12:1')
  console.log('test at test/beta.test.mjs:3:1')
  board(2)
  process.exitCode = 1
}
else if (mode === 'board-pass-then-copy') {
  // A debugger comes during the gate: the list of connections the script reads changes before the gate ends.
  copyFileSync(from, to)
  board(0)
} else if (mode === 'board-pass-then-empty') {
  // The harm of 2026-11-07: the target of the junction is emptied while the gate passes.
  rmSync('node_modules/marker.txt')
  board(0)
} else if (mode === 'board-pass-then-block') {
  // The junction is gone and a real folder with a file stands in its place: `rmdir` of it fails, and a recursive delete would be wrong.
  rmdirSync('node_modules')
  mkdirSync('node_modules')
  writeFileSync('node_modules/held.txt', 'a real folder where the junction was')
  board(0)
} else if (mode === 'board-fail') {
  board(2)
  process.exitCode = 1
} else if (mode === 'board-queued-then-pass') {
  // F14: the one-at-a-time helper's words while the run waits, then the moment it runs; the gate's clock must start at the second.
  console.error('waiting for test in C:/elsewhere (since 10:00)')
  setTimeout(() => {
    console.error(`one-at-a-time: test runs now (waited 2 s) first=${process.env.HEAVY_RUN_FIRST ?? 'unset'}`)
    setTimeout(() => board(0), 300)
  }, 2500)
} else if (mode === 'board-hang-after-start' || mode === 'board-hang-after-noisy-start') {
  // F14: the run holds its slot and hangs; a child of its own too, its pid written to `from` so the test can see it gone. The noisy
  // one writes 64 KB right after the runs-now line (more than a tail): the script must read all that is new, not a tail.
  console.error('one-at-a-time: test runs now (waited 0 s)')
  if (mode === 'board-hang-after-noisy-start') process.stderr.write(`${'a test line that says nothing, repeated\n'.repeat(1700)}`)
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 120000)'], { stdio: 'ignore', windowsHide: true })
  writeFileSync(from, `${child.pid} ${Date.now()}`)
  setTimeout(() => {}, 120000)
}
else if (mode === 'no-summary') console.log('everything looked fine, and no summary was printed')
else if (mode === 'mod-pass') console.log('(pass) a made-up mod test [0.4ms]\n\n 2 pass\n 0 fail\nRan 2 tests across 1 files. [10ms]')
else if (mode === 'mod-fail') {
  console.log('(fail) a made-up mod test [0.4ms]\n\n 0 pass\n 3 fail\nRan 3 tests across 1 files. [10ms]')
  process.exitCode = 1
} else {
  console.error(`a made-up gate mode: ${mode}`)
  process.exitCode = 2
}
