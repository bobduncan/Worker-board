// B351: the board's tests on at most half the PC's cores (node --test starts one test file per core otherwise, which
// took the whole PC while a chat tested). `npm test` runs this; arguments after it go to node --test.
//
// 2026-11-11, the person: "too often claude slows down my pc very often ... the test suite", then "lets do A": the tests
// run at low priority, so Windows gives games and programs the CPU first, and one run at a time across all chats
// (tools/one-at-a-time.mjs). This process lowers itself to below normal before it starts node --test, which inherits it
// at its start (a below-normal parent's child is below normal on Windows, a nice value is inherited elsewhere), and so do
// its test files; node --test is lowered once more by its id, in case it was not. The cores are the PC's (os.cpus), not
// what this process may use (availableParallelism): under the board's "CPU for Claude: Low" a chat sees two of them,
// which gave one test file at a time and an hour-long gate; the affinity still holds the run to those two then.
//
// F39 (2026-11-21): a hung test file costs minutes, not the hour. node --test gets a per-test timeout (10 minutes,
// TEST_TIMEOUT_MS), which fails a test that hangs inside itself (taskWindowPage.test.mjs hung that way for an hour on 2026-11-21).
// And a stall watchdog: no output of the run for 15 minutes (TEST_STALL_MS) while it is open, a file that hangs at its top
// level, ends the run with its whole tree and a line naming the test files still open (tools/openFilesReporter.mjs writes them
// to a file of their own). A stalled run is a refusal (src/landing.mjs gatePassed), never rerun file by file: node --test held
// back the results of the files after the open one. The watchdog also ends what the run started outside its tree that names its
// folder (on a path boundary; never in a folder that is or holds a board's, nor when the list of boards cannot be read).
// B1575: a second stall line names the files that failed before the stall ("failed before the stall: ..."), which the big suite
// reruns alone; land.ps1's refusal of a stall stays.
// F95 (2026-11-30): the 15 minutes are time awake (src/awakeClock.mjs): a run that spans a sleep of the PC goes on after it. Two full
// runs (2026-11-28 23:00Z, 2026-11-30 08:41Z) were ended as stalled seconds after the wake, with a file on probation for nothing.
//
// F68 (chat 1, 2026-11-25): a gate refusal names the priority of each run. The full run stays low; land.ps1's rerun alone of a failed
// file asks for its priority by name (`--priority=below-normal` for now: the PC plan keeps Full free of lag until the core fence, S5,
// which may raise it to `--priority=normal`). The run sets itself and node --test to the asked priority (so a run that inherited
// another from its parent gets the asked one) and writes the priority node --test has as its first line,
// "test run: priority <word>", which land.ps1 names in its refusal.
//
// S9 (the PC plan, 2026-11-25): `--gate` is the light check of land.ps1's gate: every test file but the slowest ones (test/slow-files.json),
// except a slow file whose area the branch changed or that a red big run put on probation (src/lightCheck.mjs). Its first lines say
// which slow files run and why; the big suite (tools/big-suite.mjs) runs every file when the PC is idle.
import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { awakeClock } from '../src/awakeClock.mjs'
import { readJson, stateFiles } from '../src/bigSuite.mjs'
import { changeBase, changedFiles, lightFiles, lightLines, readSlowFiles, sameCodeFiles, testFiles } from '../src/lightCheck.mjs'
import { lockPath } from './one-at-a-time.mjs'

/** Half the cores, at least one. */
export function halfTheCores(cores) {
  return Math.max(1, Math.floor(cores / 2))
}

export const LOW = os.constants.priority.PRIORITY_BELOW_NORMAL
/** S5: the fence's priority (HEAVY_RUN_PRIORITY) as node's number: the highest a run inside the fence may go. */
export const FENCE_NICE = Object.freeze({ BelowNormal: os.constants.priority.PRIORITY_BELOW_NORMAL, Idle: os.constants.priority.PRIORITY_LOW })
/** F68: the priority of land.ps1's rerun alone of a failed file. */
export const NORMAL = os.constants.priority.PRIORITY_NORMAL
const { PRIORITY_LOW, PRIORITY_ABOVE_NORMAL, PRIORITY_HIGH, PRIORITY_HIGHEST } = os.constants.priority
const PRIORITY_WORDS = new Map([[PRIORITY_LOW, 'idle'], [LOW, 'below normal'], [NORMAL, 'normal'], [PRIORITY_ABOVE_NORMAL, 'above normal'], [PRIORITY_HIGH, 'high'], [PRIORITY_HIGHEST, 'realtime']])
/** F68: a priority in words ("below normal"), as Windows names its classes. PURE. */
export const priorityWord = value => PRIORITY_WORDS.get(value) ?? `nice ${value}`

/**
 * F68: the command line's words: `--priority=below-normal` (the default; land.ps1's rerun alone names it) or `--priority=normal`, and the
 * test files (all of them when none is named). An unknown priority throws. S9: `--gate` asks for the light check (`gate` true). PURE.
 * F89: `--guards` asks for the repo-wide guard tests of test/guard-files.json (`guards` true; src/guardFiles.mjs).
 */
export function cliOf(argv) {
  let priority = LOW
  let gate = false
  let guards = false
  const files = []
  for (const arg of argv) {
    const asked = /^--priority=(.*)$/.exec(arg)
    if (arg === '--gate') gate = true
    else if (arg === '--guards') guards = true
    else if (asked === null) files.push(arg)
    else if (asked[1] === 'normal') priority = NORMAL
    else if (asked[1] === 'below-normal') priority = LOW
    else throw new Error(`tools/test.mjs: unknown priority "${asked[1]}" (normal or below-normal)`)
  }
  return { priority, gate, guards, files: files.length > 0 ? files : ['test/**/*.test.mjs'] }
}

/**
 * S9: the light check's files in `root` (a gate's worktree): `{ files, lines }`, the lines first in the log. Without test/slow-files.json
 * every file runs. `git` runs git in `root` (stdout, or null when it fails); `probation` the big suite's. F90: a light-check tool
 * that counts as unchanged (sameCodeFiles) is left out of the change the slow files are picked by (its own rule and their globs).
 */
export function gateFiles({ root, git, probation = {} }) {
  const all = testFiles(root)
  const spec = readSlowFiles(root)
  const changed = changedFiles(git)
  if (spec === null) return { files: all, changed, lines: ['light check: no test/slow-files.json here: every test file runs'] }
  const base = changeBase(git)
  const show = (commit, file) => (commit === null ? null : git(['show', `${commit}:${file}`]))
  const same = sameCodeFiles({ changed, before: file => show(base, file), after: file => show('HEAD', file) })
  const picked = lightFiles({ all, spec, changed: changed === null ? null : changed.filter(file => !same.includes(file)), probation })
  return { files: picked.files, changed, lines: lightLines({ all, picked, same }) }
}
/** F39: a test that runs longer than this fails (node --test's own timeout). */
export const TEST_TIMEOUT_MS = 10 * 60 * 1000
/** F39: no output of the run for this long ends it (F95: time awake). */
export const STALL_MS = 15 * 60 * 1000
const WATCH_MS = 30 * 1000
const REPORTER = pathToFileURL(fileURLToPath(new URL('./openFilesReporter.mjs', import.meta.url))).href

const positive = (value, fallback) => {
  const number = Number(value)
  return Number.isFinite(number) && number > 0 ? number : fallback
}

/**
 * F39: the files still open in the reporter's lines (`{ at: 'start'|'end', file, test }`, one JSON line each): a file taken up and
 * not ended, with the tests in it taken up and not ended. `[{ file, tests }]`, in the order they were taken up. PURE.
 */
export function openFiles(text) {
  const files = new Map()
  for (const line of String(text ?? '').split('\n')) {
    let read
    try {
      read = JSON.parse(line)
    } catch {
      continue
    }
    // B1575: a fail line says nothing of open or ended (failedFiles reads it).
    if (typeof read?.file !== 'string' || read.at === 'fail') continue
    const one = files.get(read.file) ?? { file: read.file, open: false, tests: new Map() }
    files.set(read.file, one)
    if (read.test === null || read.test === undefined) one.open = read.at === 'start'
    else if (read.at === 'start') one.tests.set(read.test, (one.tests.get(read.test) ?? 0) + 1)
    else one.tests.set(read.test, (one.tests.get(read.test) ?? 1) - 1)
  }
  return [...files.values()].filter(one => one.open).map(one => ({ file: one.file, tests: [...one.tests].filter(([, n]) => n > 0).map(([name]) => name) }))
}

/**
 * P4 (keep the tests fast, the person's yes of 2026-11-26): a new or changed test file over this many seconds is named in the log
 * (TEST_SLOW_NEW_S gives another, for a test that needs no five-second file to prove it).
 */
export const SLOW_NEW_S = 5

/**
 * P4: how long each test file took, from the reporter's lines (a file's end carries `ms`): `[{ file, seconds }]`, the file as a path
 * from `cwd` with /, the longest first. PURE.
 */
export function fileTimes(text, cwd = process.cwd()) {
  const times = new Map()
  for (const line of String(text ?? '').split('\n')) {
    let read
    try {
      read = JSON.parse(line)
    } catch {
      continue
    }
    if (typeof read?.file !== 'string' || read.at !== 'end' || (read.test !== null && read.test !== undefined) || !Number.isFinite(read.ms)) continue
    const file = repoName(read.file, cwd)
    times.set(file, (times.get(file) ?? 0) + read.ms / 1000)
  }
  return [...times].map(([file, seconds]) => ({ file, seconds })).sort((a, b) => b.seconds - a.seconds || (a.file < b.file ? -1 : 1))
}

/**
 * P4: the lines at a run's end: every test file with its seconds (the longest first), and with `changed` (a go-live's light check: the
 * branch's files) the new or changed test files over SLOW_NEW_S seconds, which need one line of reason in the step's report (a report,
 * not a gate: land.ps1 says it, the go-live goes on). PURE.
 */
export function timeLines(times, changed = undefined, slowS = SLOW_NEW_S, failed = []) {
  const lines = [`test files by time (seconds), ${times.length} files:`, ...times.map(one => `${one.seconds.toFixed(1).padStart(7)}  ${one.file}`)]
  // F95: from the reporter's own fail lines, so the big suite knows which of these files passed (src/bigSuite.mjs recordRun). Not
  // after a stall (`failed` null): node --test sends a file's end at once, but holds its failures back behind the open file.
  if (failed !== null) lines.push(`test files that failed: ${failed.length === 0 ? 'none' : failed.join(', ')}`)
  if (changed !== undefined && changed !== null) {
    const mine = new Set(changed.map(one => String(one).replace(/\\/g, '/').toLowerCase()))
    const slow = times.filter(one => one.seconds > slowS && mine.has(one.file.toLowerCase()))
    lines.push(`slow new or changed test files (over ${slowS} s): ${slow.length === 0 ? 'none' : slow.map(one => `${one.file} (${one.seconds.toFixed(1)} s)`).join(', ')}`)
  }
  return lines
}

/**
 * F39: the line a stalled run ends with: what happened and the files still open (paths from `cwd`, with /). A stalled run is a
 * refusal (chat 1's review, blocker 2): node --test holds back the output of the files after the earliest unfinished one, so their
 * failures are lost and a rerun of the open files alone proves nothing; src/landing.mjs gatePassed reads this line as the verdict.
 * B1575: a second line names the files that failed before the stall and are not open (`failed`, from failedFiles): the big suite
 * reruns those alone (the stall hid them in the big run of 2093e58, 2026-11-27); land.ps1 still refuses a stall without a rerun.
 */
export function stallLines(open, stallMs, cwd = process.cwd(), failed = []) {
  const span = stallMs >= 60000 ? `${Math.round(stallMs / 60000)} minutes` : `${Math.round(stallMs / 1000)} seconds`
  const shown = file => relative(cwd, file).replace(/\\/g, '/')
  const openNow = new Set(open.map(one => one.file))
  const before = failed.filter(file => !openNow.has(file)).map(shown)
  return [
    `stalled: no test output for ${span}; files still open: ${openNames(open, cwd)}`,
    ...(before.length > 0 ? [`failed before the stall: ${before.join(', ')}`] : []),
  ]
}

/** B1575: the files the reporter's lines name in a fail line (a failed test, or the file itself), in the order they first failed. PURE. */
export function failedFiles(text) {
  const failed = []
  for (const line of String(text ?? '').split('\n')) {
    let read
    try {
      read = JSON.parse(line)
    } catch {
      continue
    }
    if (read?.at === 'fail' && typeof read.file === 'string' && !failed.includes(read.file)) failed.push(read.file)
  }
  return failed
}

/** The files of openFiles as a line names them, with the tests open in each (the stall line; the big suite's limit, F95). PURE. */
export function openNames(open, cwd = process.cwd()) {
  return open.length === 0 ? 'none named' : open.map(one => `${repoName(one.file, cwd)}${one.tests.length === 0 ? ' (at its top level)' : ` (${one.tests.join('; ')})`}`).join(', ')
}

/** A test file as the log names it: its path from `cwd`, with /. (Here, not in runTests: its promise's `resolve` is another one.) */
const repoName = (file, cwd) => relative(cwd, resolve(cwd, file)).replace(/\\/g, '/')

/** F39, review 9: the folders of the boards on this PC (boards.json): a run there never sweeps them. */
export function boardFolders(env = process.env) {
  let text
  try {
    text = readFileSync(join(env.WORKER_BOARD_HOME || join(os.homedir(), '.worker-board'), 'boards.json'), 'utf8')
  } catch {
    // No list, or one that cannot be read: null, and the sweep fails closed (F39, the re-check). land.ps1's own clean-up of its gate
    // folder does not depend on this.
    return null
  }
  try {
    const read = JSON.parse(text.replace(/^\uFEFF/, ''))
    if (!Array.isArray(read?.boards)) return null
    return read.boards.map(one => one?.folder).filter(one => typeof one === 'string' && one !== '')
  } catch {
    return null
  }
}

/** F39, the re-check: whether `folder` is a board's folder or holds one (a run in the project folder holds the live board's). */
export function holdsBoard(folder, boards) {
  const top = resolve(folder).toLowerCase().replace(/[\\/]+$/, '')
  return boards.some(one => {
    const board = resolve(one).toLowerCase().replace(/[\\/]+$/, '')
    return board === top || board.startsWith(`${top}\\`) || board.startsWith(`${top}/`)
  })
}

/** F39, review 9: the pattern a command line must match to name `folder`: the folder, then a \\, a quote, a space or the end. */
export function insidePattern(folder) {
  const needle = String(folder).replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase()
  return `${needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:[\\\\"' ]|$)`
}

/**
 * F39 (part 6): ends what the run started outside its tree inside `folder` (a board a test started through WMI): every process whose
 * command line names the folder and that was made after `since` (never the chat's own programs there, which are older). Windows only.
 */
export function stopInside(folder, since, run = spawnSync, boards = boardFolders()) {
  if (process.platform !== 'win32') return
  // Never a board's own folder, nor one that holds a board (a run there would end the board itself, restarted after the run
  // began); and never when the list of boards cannot be read (fails closed).
  if (!Array.isArray(boards) || holdsBoard(folder, boards)) return
  const pattern = insidePattern(folder).replace(/'/g, "''")
  const script = [
    `$since = [DateTime]::FromFileTimeUtc(${Math.floor(since * 10000 + 116444736000000000)})`,
    `Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne ${process.pid} -and $_.ProcessId -ne $PID -and $_.CreationDate -and $_.CreationDate.ToUniversalTime() -ge $since -and ([string]$_.CommandLine).Replace('/', '\\').ToLowerInvariant() -match '${pattern}' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`,
  ].join('; ')
  try {
    run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { stdio: 'ignore', windowsHide: true, timeout: 60_000 })
  } catch {
    // the sweep is a help, not a must
  }
}

export function stopTree(child) {
  try {
    if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
    else child.kill('SIGKILL')
  } catch {
    // gone already
  }
}

/**
 * Runs node --test on `files` at `priority` (below normal unless asked), on half of `cores`; resolves to its exit code. `start`,
 * `setPriority` and `getPriority` are child_process.spawn, os.setPriority and os.getPriority (the tests give stand-ins). F39:
 * `timeoutMs` is node --test's per-test timeout, `stallMs` how long the run may write nothing before it is ended, `watchMs` how
 * often that is looked at. F68: its first line says the priority node --test has.
 */
export function runTests({
  files, priority = LOW, cores = os.cpus().length, start = spawn, setPriority = os.setPriority, getPriority = os.getPriority, node = process.execPath,
  timeoutMs = positive(process.env.TEST_TIMEOUT_MS, TEST_TIMEOUT_MS), stallMs = positive(process.env.TEST_STALL_MS, STALL_MS),
  watchMs = positive(process.env.TEST_WATCH_MS, WATCH_MS), out = process.stdout, err = process.stderr, cwd = process.cwd(), env = process.env,
  // P4: the branch's files on a go-live's light check (the slow new or changed test files are named), undefined elsewhere.
  changed = undefined,
  // F95: the wall clock the stall watchdog reads (the tests' seam for a sleep of the PC).
  now = Date.now,
  // F95: the file the reporter's lines go to, for a caller that names the open files itself (the big suite at its limit); it removes it.
  eventsFile = null,
}) {
  // S5 (chat 1's review): inside a heavy run's fence (HEAVY_RUN_PRIORITY, given by tools/one-at-a-time.mjs) the run never goes
  // above the fence's level: a Low fence's idle stays idle, and F68's normal is below normal in a Full fence. Node's numbers
  // grow as the priority falls.
  const fenceCap = FENCE_NICE[env.HEAVY_RUN_PRIORITY] ?? null
  if (fenceCap !== null && fenceCap > priority) priority = fenceCap
  const lower = (...args) => {
    try {
      setPriority(...args)
    } catch {
      // not allowed or gone: the run goes on at the priority it has
    }
  }
  lower(priority)
  const began = Date.now()
  const folder = mkdtempSync(join(os.tmpdir(), 'test-run-'))
  const events = eventsFile ?? join(folder, 'open-files.jsonl')
  const args = [
    // Never --test-force-exit (the first F39 gate, 2026-11-23): it ends a file while its tests still wait, and 13 good tests failed.
    // A test past the timeout that leaves a timer running keeps its file open: the stall watchdog ends that run.
    '--test', `--test-concurrency=${halfTheCores(cores)}`, `--test-timeout=${timeoutMs}`,
    '--test-reporter=spec', '--test-reporter-destination=stdout', `--test-reporter=${REPORTER}`, `--test-reporter-destination=${events}`,
    ...files,
  ]
  const child = start(node, args, { cwd, stdio: ['inherit', 'pipe', 'pipe'], windowsHide: true })
  if (child.pid) {
    lower(child.pid, priority)
    // F68: the priority node --test has (its test files inherit it), the asked one when it cannot be read.
    let had = priority
    try {
      had = getPriority(child.pid)
    } catch {
      // gone already, or not allowed to look
    }
    out.write(`test run: priority ${priorityWord(had)}\n`)
  }
  // F95: read at every look and every output, so an output that comes before the first look after a wake counts as awake time too.
  const awake = awakeClock({ beatMs: watchMs, now })
  let lastOutput = awake.read()
  const pass = (to) => (chunk) => {
    lastOutput = awake.read()
    to.write(chunk)
  }
  child.stdout?.on('data', pass(out))
  child.stderr?.on('data', pass(err))
  return new Promise((resolve) => {
    let stalled = false
    const watch = setInterval(() => {
      if (awake.read() - lastOutput < stallMs) return
      stalled = true
      clearInterval(watch)
      let text = ''
      try {
        text = readFileSync(events, 'utf8')
      } catch {
        // nothing reported yet
      }
      out.write(`\n${stallLines(openFiles(text), stallMs, cwd, failedFiles(text)).join('\n')}\n`)
      stopTree(child)
      stopInside(cwd, began, spawnSync, boardFolders(env))
    }, watchMs)
    let ended = false
    const done = (code) => {
      if (ended) return
      ended = true
      clearInterval(watch)
      awake.read()
      if (awake.slept() > 0) out.write(`\nthe PC slept ${Math.max(1, Math.round(awake.slept() / 60000))} min during this run: the stall watchdog left that out\n`)
      // P4: every test file's seconds, and on a go-live the slow new or changed ones, after the run's own summary.
      try {
        const reported = readFileSync(events, 'utf8')
        const failed = stalled ? null : failedFiles(reported).map(file => repoName(file, cwd))
        out.write(`\n${timeLines(fileTimes(reported, cwd), changed, positive(env.TEST_SLOW_NEW_S, SLOW_NEW_S), failed).join('\n')}\n`)
      } catch {
        // no reporter's lines: no times
      }
      try {
        rmSync(folder, { recursive: true, force: true })
      } catch {
        // a file still held: the temporary folder stays
      }
      resolve(stalled ? 1 : code)
    }
    child.on('error', () => done(1))
    // F39, review 10: on 'close' when the output is piped, so the tail of the run (its summary) is written before it counts.
    child.on(child.stdout ? 'close' : 'exit', (code) => done(code ?? 1))
  })
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { priority, gate, guards, files } = cliOf(process.argv.slice(2))
  // F95: from the big suite (tools/big-suite.mjs runLimited); out of the environment, so no run a test starts writes to it.
  const eventsFile = process.env.TEST_EVENTS_FILE || null
  delete process.env.TEST_EVENTS_FILE
  if (guards) {
    // F89: the guard set alone, outside the test slot (about 10 s): land.ps1's first stage, and a builder's look before land.ps1.
    // Loaded here, not at the top: the copies of this tool that the light check's tests make need no more files.
    const { GUARD_LIST, guardFiles } = await import('../src/guardFiles.mjs')
    let listed = null
    try {
      listed = guardFiles(process.cwd())
    } catch (error) {
      process.stderr.write(`tools/test.mjs: ${error.message}\n`)
      process.exit(2)
    }
    if (listed === null) {
      process.stderr.write(`tools/test.mjs: no ${GUARD_LIST} here\n`)
      process.exit(2)
    }
    process.stdout.write(`guard set: ${listed.length} files of ${GUARD_LIST}: ${listed.join(', ')}\n`)
    runTests({ files: listed, priority }).then((code) => process.exit(code))
  } else if (gate) {
    const git = (args) => {
      const run = spawnSync('git', args, { cwd: process.cwd(), encoding: 'utf8', windowsHide: true })
      return run.status === 0 ? run.stdout : null
    }
    const picked = gateFiles({ root: process.cwd(), git, probation: readJson(stateFiles(lockPath()).results).probation ?? {} })
    for (const line of picked.lines) process.stdout.write(`${line}\n`)
    runTests({ files: picked.files, priority, changed: picked.changed ?? null }).then((code) => process.exit(code))
  } else runTests({ files, priority, eventsFile }).then((code) => process.exit(code))
}
