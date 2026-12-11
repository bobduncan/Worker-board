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
// One check (2026-11-30): `GOLIVE_EVENTS=<file>` (land.ps1) keeps the reporter's lines in that file, and how long no test or test
// file has ended in <file>.quiet; `--stopped=<file>` reads both after a stop (src/runStop.mjs says what they mean). land.ps1 writes the time of
// its stop to <file>.stopat (B1768), so how old the last look was is measured at the stop, not at the read (lookAge). Any other stop, also the
// test queue's cap, writes none: the age is then measured at the read.
// F135 (B422's go-live, 2026-12-01): whoever stops a run decides that it was stopped, never its lines: while a stop ends the test files, node's
// runner may go on, to its whole summary. So what was open is written down before, in <file>.open (writeOpen), and --stopped goes by that.
// F95 (2026-11-30): the 15 minutes are time awake (src/awakeClock.mjs): a run that spans a sleep of the PC goes on after it. Two full
// runs (2026-11-28 23:00Z, 2026-11-30 08:41Z) were ended as stalled seconds after the wake.
//
// F68 (chat 1, 2026-11-25): a gate refusal names the priority of each run. The full run stays low; land.ps1's rerun alone of a failed
// file asks for its priority by name (`--priority=below-normal` for now: the PC plan keeps Full free of lag until the core fence, S5,
// which may raise it to `--priority=normal`). The run sets itself and node --test to the asked priority (so a run that inherited
// another from its parent gets the asked one) and writes the priority node --test has as its first line,
// "test run: priority <word>", which land.ps1 names in its refusal.
//
// One check (2026-11-30, the person's yes): `--gate` is land.ps1's gate and runs every test file. It leaves out only
// landScriptFull.test.mjs when the go-live code did not change (src/goliveFiles.mjs; its daily run goes by itself, after the rest:
// src/goliveDaily.mjs). Its first lines say so. It replaced S9's light check, which chose the slow files to run. Before
// the run it times small program starts, and after it says how long the run took (src/pcSpeed.mjs).
// B1736: it starts nothing and ends with 2, with a line naming the cause, when its environment can leave tests out: NODE_TEST_CONTEXT is set
// (node would skip every test file), or NODE_OPTIONS holds an option of node's test runner (--test-name-pattern, --test-shard, ...). Options
// on its own command line work as before; --stopped only reads and is never refused (leftOutBy).
import '../src/gitEnv.mjs' // first (F125)
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, globSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { awakeClock } from '../src/awakeClock.mjs'
import { heavyRoot } from '../src/heavyRoot.mjs'
import { quietTime } from '../src/runStop.mjs'
import { WHOLE_WHY, endings, ownFailures, readRun } from '../src/testEvents.mjs'
import { fencePriority } from '../src/fencePriority.mjs'
import { changedFiles, goliveFiles, testFiles } from '../src/goliveFiles.mjs'
import { levelOf, mainRunLine, startsLine, timeStarts } from '../src/pcSpeed.mjs'
import { HOLD_MAX_MS, pidRuns, startedDirectly } from './one-at-a-time.mjs'

/** Half the cores, at least one. */
export function halfTheCores(cores) {
  return Math.max(1, Math.floor(cores / 2))
}
/** S6: the most test files at once, whatever the threads (12 of a 24-thread PC, as since B351). */
export const MOST_AT_ONCE = 12
/**
 * S6 (PC plan; chat 1, 2026-12-06): the threads a run's test files share. Inside a heavy run's fence, the fence's (HEAVY_RUN_CORES of
 * tools/one-at-a-time.mjs): Full's work cores, a lane's 8 (S11) or Low's 2 E-cores, where 12 files at once packed onto 2 cores. Outside
 * one, half the PC's `cores` (B351, 2026-11-11). PURE.
 */
export function threadsOf(env, cores) {
  return fencedRun(env) ? Number(env.HEAVY_RUN_CORES) : halfTheCores(cores)
}
/**
 * Test-slots (chat 1, 2026-11-30): how many test files go at once: the run's threads (threadsOf), at most MOST_AT_ONCE, shared out over the
 * runs that may go at once when this one started (HEAVY_RUN_AT_ONCE, of tools/one-at-a-time.mjs; a go-live's check runs alone, so 1): with
 * 12, 6 with two and 4 with three.
 */
export function filesAtOnce(threads, atOnce) {
  const runs = Number(atOnce)
  return Math.max(1, Math.floor(Math.min(MOST_AT_ONCE, threads) / (Number.isInteger(runs) && runs >= 1 ? runs : 1)))
}

/** A run's slots, its --test-concurrency: filesAtOnce of the run's threads and its runs at once (the sleep pool's K comes from it too). */
export const slotsOf = (env, cores) => filesAtOnce(threadsOf(env, cores), env.HEAVY_RUN_AT_ONCE)
/** Whether the run is inside the queue's fence: the queue gives HEAVY_RUN_CORES only to a fenced run (threadsOf's test too). PURE. */
export const fencedRun = (env) => Number.isInteger(Number(env?.HEAVY_RUN_CORES)) && Number(env?.HEAVY_RUN_CORES) >= 1

export const LOW = os.constants.priority.PRIORITY_BELOW_NORMAL
/** F68: the priority of land.ps1's rerun alone of a failed file. */
export const NORMAL = os.constants.priority.PRIORITY_NORMAL
const { PRIORITY_LOW, PRIORITY_ABOVE_NORMAL, PRIORITY_HIGH, PRIORITY_HIGHEST } = os.constants.priority
const PRIORITY_WORDS = new Map([[PRIORITY_LOW, 'idle'], [LOW, 'below normal'], [NORMAL, 'normal'], [PRIORITY_ABOVE_NORMAL, 'above normal'], [PRIORITY_HIGH, 'high'], [PRIORITY_HIGHEST, 'realtime']])
/** F68: a priority in words ("below normal"), as Windows names its classes. PURE. */
export const priorityWord = value => PRIORITY_WORDS.get(value) ?? `nice ${value}`

/**
 * F68: the command line's words: `--priority=below-normal` (the default; land.ps1's rerun alone names it) or `--priority=normal`, and the
 * test files (all of them when none is named). An unknown priority throws. `--gate` asks for a go-live's files (`gate` true). PURE.
 * F89: `--guards` asks for the repo-wide guard tests of test/guard-files.json (`guards` true; src/guardFiles.mjs).
 */
export function cliOf(argv) {
  let priority = LOW
  let gate = false
  let guards = false
  let stopped = null
  let allowEmpty = false
  const files = []
  for (const arg of argv) {
    const asked = /^--priority=(.*)$/.exec(arg)
    if (arg.startsWith('--stopped=')) stopped = arg.slice('--stopped='.length)
    else if (arg === '--gate') gate = true
    else if (arg === '--guards') guards = true
    else if (arg === '--allow-empty') allowEmpty = true
    else if (asked === null) files.push(arg)
    else if (asked[1] === 'normal') priority = NORMAL
    else if (asked[1] === 'below-normal') priority = LOW
    else throw new Error(`tools/test.mjs: unknown priority "${asked[1]}" (normal or below-normal)`)
  }
  return { priority, gate, guards, stopped, allowEmpty, files: files.length > 0 ? files : ['test/**/*.test.mjs'] }
}

/**
 * F162 (chat 1's remark on F161): node's options that take a value, read from node's own `--help` (the one place: a line's names before
 * `=...`, aliases too, as `-r, --require=...` and `--experimental-test-isolation, --test-isolation=...`), so `--env-file x` makes `x`
 * no file in any node. A help that cannot be read gives none: a value word is then read as a file and refused, loud, never a green. PURE.
 */
export function valueOptions(help) {
  const names = new Set()
  for (const line of String(help ?? '').split(/\r?\n/)) {
    const found = /^\s+((?:--?[A-Za-z][\w-]*, )*--?[A-Za-z][\w-]*)=\.\.\./.exec(line)
    if (found !== null) for (const name of found[1].split(', ')) names.add(name)
  }
  return names
}
let helpOptions = null
/** F162: valueOptions of this node, read once and only when a run names an option without its `=`. */
const nodeValueOptions = () => (helpOptions ??= valueOptions(spawnSync(process.execPath, ['--help'], { encoding: 'utf8', windowsHide: true }).stdout))
/** F161: a word node --test reads as a glob pattern rather than one path. */
const GLOB_CHARS = /[*?[\]{}]/

/**
 * F161 (chat 4's work/doneDays and perf/perfProbes, 2026-12-10: a wrong path, and the run looked green without running them): the named
 * test files that are not there. node --test reads every file word as a pattern from the working folder and says nothing of one that
 * matches no file (alone it prints "Could not find" and exits 0), so this run names them and starts nothing. Only file words count: an
 * option (`--x`, `--x=y`) and the value word after one that takes a value (`valueNext`: node's own help, F162) are node's. A plain path must exist (`exists`, from `cwd`); a
 * glob must match a file (`glob`, as given and with \\ as /, so nothing node would run is refused), unless `allowEmpty` (--allow-empty).
 * PURE but for its two lookups.
 */
export function missingNamed(files, { cwd = process.cwd(), allowEmpty = false, exists = existsSync, glob = globSync, valueNext = nodeValueOptions } = {}) {
  const missing = []
  let isValue = false
  for (const word of files) {
    if (isValue) {
      isValue = false
      continue
    }
    if (word.startsWith('-')) {
      isValue = !word.includes('=') && valueNext().has(word)
      continue
    }
    if (!GLOB_CHARS.test(word)) {
      if (!exists(resolve(cwd, word))) missing.push(word)
      continue
    }
    if (allowEmpty) continue
    const forms = [...new Set([word, word.replaceAll('\\', '/')])]
    if (!forms.some((form) => glob(form, { cwd }).length > 0)) missing.push(word)
  }
  return missing
}

/** F39: a test that runs longer than this fails (node --test's own timeout). */
export const TEST_TIMEOUT_MS = 10 * 60 * 1000
/** F39: no output of the run for this long ends it (F95: time awake). */
export const STALL_MS = 15 * 60 * 1000
const WATCH_MS = 30 * 1000
const REPORTER = pathToFileURL(fileURLToPath(new URL('./openFilesReporter.mjs', import.meta.url))).href
/** F129: the runner that keeps the files in the order given (node --test sorts them), started with the same words (tools/orderedRun.mjs). */
export const ORDERED_RUN = fileURLToPath(new URL('./orderedRun.mjs', import.meta.url))
/**
 * F149: the preload that gives each test file a temporary folder of its own (tools/fileTemp.mjs), and the name of the run's root in
 * its environment (fileTemp.mjs ROOT_ENV; test/fileTemp.test.mjs holds the two equal: no import, so a copy of this tool without that
 * file runs as before, with no line).
 */
export const FILE_TEMP = fileURLToPath(new URL('./fileTemp.mjs', import.meta.url))
export const FILE_TEMP_ENV = 'TEST_FILE_TEMP_ROOT'
const FILE_NAME_END = '.file'
/** F149, review 1: a run's root by its name (mkdtemp's six characters), and the file in it that names the run's process. */
const ROOT_NAME = /^files-[A-Za-z0-9]{6}$/
const RUN_FILE = 'run.json'
/** F149, review 1: a root this old, whose run's process is gone, belongs to a run that is over (one the queue or land.ps1 killed). */
export const OLD_ROOT_MS = 60 * 60 * 1000

/**
 * F149, round 2: the one rule of a run that is over, for every root in `temp`: named as a run's root, not `own` (this run's), not kept
 * (KEEP_TEST_TEMP=1 marks its run.json `kept`), and its run's process (run.json `pid`, asked through one-at-a-time.mjs pidRuns) gone or not
 * named. F149b: a root whose run.json is missing, cannot be read or cannot be parsed (one being written) counts as over only once it is
 * older than a run may hold the queue's slot (HOLD_MAX_MS), since every run writes one right after making its root. The start-of-run
 * sweep adds its own age; test/cpuStartIdle.test.mjs stops what a killed run of its CPU job left in exactly these roots, never in a live
 * run's (both test slots share the temp folder). The paths, in the listing's order; none when `temp` cannot be read.
 */
export function finishedRoots(temp, { list = readdirSync, read = readFileSync, stat = statSync, alive = pidRuns, own = null, now = Date.now() } = {}) {
  let names = []
  try {
    names = list(temp)
  } catch {
    return []
  }
  const ownPath = own === null ? null : resolve(own).toLowerCase()
  return names.filter((name) => ROOT_NAME.test(name)).map((name) => join(temp, name)).filter((path) => {
    if (resolve(path).toLowerCase() === ownPath) return false
    let run = {}
    try {
      run = JSON.parse(read(join(path, RUN_FILE), 'utf8')) ?? {}
    } catch {
      // No run.json to go by (none, held, or half written): over only once past any run's hold.
      try {
        return now - stat(path).mtimeMs >= HOLD_MAX_MS
      } catch {
        return false
      }
    }
    if (run.kept === true) return false
    return !(Number.isInteger(run.pid) && run.pid > 0 && alive(run.pid))
  })
}

/**
 * F149, review 1 and 3: the roots in `temp` of runs that are over (finishedRoots), untouched for OLD_ROOT_MS, taken away at a run's
 * start. A run that was killed left its whole root (and a leaked Edge's profile in it); nothing else sweeps them. Resolves
 * `{ removed, held }`: how many went, and the paths that could not (EBUSY: a process still holds them; the next run tries again).
 */
export function sweepOldRoots(temp, { list = readdirSync, stat = statSync, read = readFileSync, remove = rmSync, now = Date.now(), alive = pidRuns } = {}) {
  const result = { removed: 0, held: [] }
  for (const path of finishedRoots(temp, { list, read, stat, alive, now })) {
    try {
      if (now - stat(path).mtimeMs < OLD_ROOT_MS) continue
    } catch {
      continue
    }
    try {
      remove(path, { recursive: true, force: true, maxRetries: 2, retryDelay: 100 })
      result.removed += 1
    } catch {
      result.held.push(path)
    }
  }
  return result
}

/** F149, review 1: the end of the run's line for the roots its start swept; empty when none. PURE. */
export const sweptWords = (removed) => (removed === 0 ? '' : `; old run roots swept: ${removed}`)

/**
 * F149: what each test file left in its folder of `root`: `[{ file, n }]`, n the entries at its folder's top, one per `<name>.file`
 * beside a folder (a folder already gone counts 0). Reads only.
 */
export function leftCounts(root, { list = readdirSync, read = readFileSync } = {}) {
  const counts = []
  for (const entry of list(root)) {
    if (!entry.endsWith(FILE_NAME_END)) continue
    const name = entry.slice(0, -FILE_NAME_END.length)
    let n = 0
    try {
      n = list(join(root, name)).length
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
    counts.push({ file: read(join(root, entry), 'utf8').trim(), n })
  }
  return counts
}

/** F149: the run's line of what its test files left, the most first, then by name. PURE. */
export function leftLine(counts) {
  const left = counts.filter((one) => one.n > 0).sort((a, b) => b.n - a.n || a.file.localeCompare(b.file))
  const total = left.reduce((sum, one) => sum + one.n, 0)
  if (total === 0) return 'temp left by test files: 0'
  return `temp left by test files: ${total} ${total === 1 ? 'entry' : 'entries'} in ${left.length} ${left.length === 1 ? 'file' : 'files'}: ${left.map((one) => `${one.file} ${one.n}`).join(', ')}`
}

/**
 * B1736: NODE_OPTIONS read as node reads it: words split at spaces, what is in double quotes belongs together (a backslash in quotes keeps
 * the next character), and the quotes fall away. PURE.
 */
export function nodeOptionWords(text) {
  const words = []
  let word = ''
  let inWord = false
  let quoted = false
  const chars = [...String(text ?? '')]
  for (let at = 0; at < chars.length; at++) {
    const char = chars[at]
    if (quoted && char === '\\' && at + 1 < chars.length) {
      word += chars[++at]
    } else if (char === '"') {
      quoted = !quoted
      inWord = true
    } else if (char === ' ' && !quoted) {
      if (inWord) words.push(word)
      word = ''
      inWord = false
    } else {
      word += char
      inWord = true
    }
  }
  if (inWord) words.push(word)
  return words
}

/**
 * B1736: why a run with this environment could leave tests out, or null. NODE_TEST_CONTEXT (any letters, also empty): this runs inside a test
 * file, and node would skip every test file (it also keeps a test that starts this tool again from running away). And any option of node's
 * test runner in NODE_OPTIONS, known by how it begins (--test- or --experimental-test-, also with no- in front; _ is -), so a newer node's
 * options count with no list. PURE.
 */
export function leftOutBy(env) {
  const value = (name) => Object.entries(env ?? {}).find(([one]) => one.toUpperCase() === name)?.[1]
  if (value('NODE_TEST_CONTEXT') !== undefined) return 'NODE_TEST_CONTEXT is set, so this runs inside a test file, and node would skip every test file'
  const names = nodeOptionWords(value('NODE_OPTIONS')).map((word) => word.split('=')[0].replaceAll('_', '-'))
  const options = [...new Set(names.filter((name) => /^--(?:no-)?(?:experimental-)?test(?:-|$)/.test(name)))]
  return options.length === 0 ? null : `NODE_OPTIONS has ${options.join(', ')}, which can leave tests out`
}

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
    const file = relative(cwd, resolve(cwd, read.file)).replace(/\\/g, '/')
    times.set(file, (times.get(file) ?? 0) + read.ms / 1000)
  }
  return [...times].map(([file, seconds]) => ({ file, seconds })).sort((a, b) => b.seconds - a.seconds || (a.file < b.file ? -1 : 1))
}

/**
 * P4: the lines at a run's end: every test file with its seconds (the longest first), and with `changed` (a go-live: the
 * branch's files) the new or changed test files over SLOW_NEW_S seconds, which need one line of reason in the step's report (a report,
 * not a gate: land.ps1 says it, the go-live goes on). PURE.
 */
export function timeLines(times, changed = undefined, slowS = SLOW_NEW_S) {
  const lines = [`test files by time (seconds), ${times.length} files:`, ...times.map(one => `${one.seconds.toFixed(1).padStart(7)}  ${one.file}`)]
  if (changed !== undefined && changed !== null) {
    const mine = new Set(changed.map(one => String(one).replace(/\\/g, '/').toLowerCase()))
    const slow = times.filter(one => one.seconds > slowS && mine.has(one.file.toLowerCase()))
    lines.push(`slow new or changed test files (over ${slowS} s): ${slow.length === 0 ? 'none' : slow.map(one => `${one.file} (${one.seconds.toFixed(1)} s)`).join(', ')}`)
  }
  return lines
}

/** F135: the files that a reporter's lines say were taken up, once each. PURE. */
export function startedFiles(text) {
  return [...new Set(String(text ?? '').split('\n').flatMap((line) => {
    try {
      const one = JSON.parse(line)
      return one?.at === 'start' && typeof one.file === 'string' && (one.test ?? null) === null ? [one.file] : []
    } catch {
      return []
    }
  }))]
}

/**
 * F39: the line a stalled run ends with: what happened and the files still open (paths from `cwd`, with /). A stalled run is a
 * refusal (chat 1's review, blocker 2): node --test holds back the output of the files after the earliest unfinished one, so their
 * failures are lost and a rerun of the open files alone proves nothing; src/landing.mjs gatePassed reads this line as the verdict.
 */
export function stallLines(open, stallMs, cwd = process.cwd()) {
  const span = stallMs >= 60000 ? `${Math.round(stallMs / 60000)} minutes` : `${Math.round(stallMs / 1000)} seconds`
  const shown = file => relative(cwd, file).replace(/\\/g, '/')
  const named = open.map(one => `${shown(one.file)}${one.tests.length === 0 ? ' (at its top level)' : ` (${one.tests.join('; ')})`}`)
  return [
    `stalled: no test output for ${span}; files still open: ${named.length === 0 ? 'none named' : named.join(', ')}`,
  ]
}

const hashOf = bytes => createHash('sha256').update(bytes).digest('hex')
/** F135: a record of a look that is older than this many looks tells nothing of how long nothing has ended: the looks had stopped. */
const OLD_LOOKS = 3
/**
 * F135: writes down what is open now, by `lines` (the bytes of the reporter's lines so far), beside them in `<eventsFile>.open`: the time (`at`),
 * how often that is looked at, whether the run itself is about to stop itself (`stopping`), and the hash of the lines it goes by, which makes it
 * this run's. It replaces the one before in one move. Without a whole line there is nothing to write down. May throw.
 */
export function writeOpen(eventsFile, lines, { stopping, everyMs, at = Date.now() }) {
  const whole = lines.subarray(0, lines.lastIndexOf('\n') + 1)
  if (whole.length === 0) return
  writeFileSync(`${eventsFile}.open.new`, JSON.stringify({ at, everyMs, stopping, bytes: whole.length, hash: hashOf(whole), open: openFiles(whole) }))
  renameSync(`${eventsFile}.open.new`, `${eventsFile}.open`)
}
/** What writeOpen wrote for the run of `lines`, or null: there is none, it cannot be read, it is not whole, or it is another run's. */
function writtenOpen(eventsFile, lines) {
  try {
    const one = JSON.parse(readFileSync(`${eventsFile}.open`, 'utf8'))
    const files = one.open.every(each => typeof each?.file === 'string' && Array.isArray(each.tests))
    const whole = files && Number.isFinite(one.at) && Number.isFinite(one.everyMs) && one.everyMs > 0 && typeof one.stopping === 'boolean' && Number.isInteger(one.bytes) && one.bytes > 0
    return whole && hashOf(lines.subarray(0, one.bytes)) === one.hash ? one : null
  } catch {
    return null
  }
}

/**
 * B1768: how old a look (`written`, writeOpen) was when the run was stopped, and whether it still tells how long nothing had ended. The one
 * place of this rule. `stopAt` is the PC's clock at the stop (land.ps1 writes it to <file>.stopat): a slow teardown or a sleep of the PC between
 * the stop and this read does not age the look. A look written up to one look after the stop (the run was being stopped) is a fresh one.
 * Without a stop time (an older caller) the age is measured at `now`, the read. PURE.
 */
export function lookAge(written, stopAt, now) {
  if (written === null) return { lookMs: null, known: true, oldLook: null }
  const stopped = Number.isFinite(stopAt) && stopAt > 0
  const since = (stopped ? stopAt : now) - written.at
  const lookMs = stopped && since < 0 && since >= -written.everyMs ? 0 : since
  const known = written.stopping || (lookMs >= 0 && lookMs <= OLD_LOOKS * written.everyMs)
  return { lookMs, known, oldLook: !known && !stopped ? 'read' : null }
}

/**
 * One check: what a stopped run left in `eventsFile` (its reporter's lines) and beside it: `{ open, quietMs, lookMs }`, the files still open
 * with their tests, as paths from `cwd` with /, how long awake no test or file had ended at its last look (src/runStop.mjs stopKind reads
 * both), and how long before the stop (lookAge) what was open was written down, null when it was not. Nothing that can be read: no file, and null.
 * F135: ask it only of a run that was stopped. Its lines may go on after the stop, so it goes by what was written down before (writeOpen):
 * - by the run itself, right before it stopped itself: exactly that;
 * - at a look (something else stopped it): that, and every file that started after it. So none that was open is missing, though one that ended
 *   since may be named. That can only keep a stop from being the change's own fault (that needs every open file to be the change's). So one or
 *   two looks more change nothing. Older than OLD_LOOKS looks at the stop (lookAge): the looks had stopped (the PC slept, the tool was held
 *   up), so how long nothing had ended is not known either (null), and a stop at the limit is never the change's own fault. Without a stop
 *   time the age is the one at the read, and an old look that way is marked `oldLook: 'read'`.
 * Without it: by the lines alone.
 */
export function stoppedRun(eventsFile, cwd = process.cwd(), now = Date.now()) {
  const read = (file) => {
    try {
      return readFileSync(file)
    } catch {
      // the run was stopped before its first line or look
      return Buffer.alloc(0)
    }
  }
  const lines = read(eventsFile)
  const written = writtenOpen(eventsFile, lines)
  const open = written === null ? openFiles(lines) : written.open
  if (written !== null && !written.stopping) {
    for (const file of startedFiles(lines.subarray(written.bytes))) if (!open.some(one => one.file === file)) open.push({ file, tests: [] })
  }
  const stopText = read(`${eventsFile}.stopat`).toString().trim()
  const stopAt = /^\d+$/.test(stopText) ? Number(stopText) : null
  const { lookMs, known, oldLook } = lookAge(written, stopAt, now)
  const quiet = read(`${eventsFile}.quiet`).toString()
  return {
    open: open.map(one => ({ file: relative(cwd, resolve(cwd, one.file)).replace(/\\/g, '/'), tests: one.tests })),
    quietMs: known && /^\d+$/.test(quiet) ? Number(quiet) : null,
    lookMs,
    ...(oldLook === null ? {} : { oldLook }),
  }
}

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
 * F117 (2026-12-01): what a run says, after its summary, of the test files that failed as a whole, with each file as node's own list has
 * it, so a go-live runs it again alone (src/landing.mjs failingFiles); gatePassed reads the first line. PURE.
 */
export function wholeLines(failed, cwd) {
  return [`test files that failed as a whole: ${failed.length}`, ...failed.flatMap(({ file, why }) => {
    const name = relative(cwd, resolve(cwd, file))
    return [`test at ${name}:1:1`, `✖ ${name}`, `  ${WHOLE_WHY[why] ?? why}`]
  })]
}

/**
 * Runs node --test on `files` at `priority` (below normal unless asked), on the fence's threads or half of `cores` (threadsOf); resolves to its exit code. `start`,
 * `setPriority` and `getPriority` are child_process.spawn, os.setPriority and os.getPriority (the tests give stand-ins). F39:
 * `timeoutMs` is node --test's per-test timeout, `stallMs` how long the run may write nothing before it is ended, `watchMs` how
 * often that is looked at. F68: its first line says the priority node --test has.
 */
export function runTests({
  files, priority = LOW, cores = os.cpus().length, start = spawn, setPriority = os.setPriority, getPriority = os.getPriority, node = process.execPath,
  timeoutMs = positive(process.env.TEST_TIMEOUT_MS, TEST_TIMEOUT_MS), stallMs = positive(process.env.TEST_STALL_MS, STALL_MS),
  watchMs = positive(process.env.TEST_WATCH_MS, WATCH_MS), out = process.stdout, err = process.stderr, cwd = process.cwd(), env = process.env,
  // P4: the branch's files on a go-live (the slow new or changed test files are named), undefined elsewhere.
  changed = undefined,
  // F95: the wall clock the stall watchdog reads (the tests' seam for a sleep of the PC).
  now = Date.now,
  // One check: the run's last line, from how long it took awake (ms); none unless asked (a go-live's main run).
  lastLine = null,
  // One check: where the reporter's lines go, and stay when the run ends or is stopped (stoppedRun); a temporary file unless given.
  eventsFile = null,
  // F129: the files start in the order given (a go-live's main run: the longest first), through ORDERED_RUN in place of node --test.
  ordered = false,
  // B1789: how the run's folders are taken away at its end (the tests' seam for one that cannot be).
  remove = rmSync,
  // The sleep pool (src/sleepPool.mjs): an ordered run's sleep files, run beside `files` at `sleepAt` at once (tools/orderedRun.mjs), and
  // the line after the file times (`sleepLine(times)`, times as fileTimes gives them). None elsewhere.
  sleep = [],
  sleepAt = 0,
  sleepLine = null,
  // S12: where its temporary folders go, and the TMP and TEMP of what it starts (src/heavyRoot.mjs, the one rule); the queue's lock stays this PC's
  // (HEAVY_RUN_LOCK_DIR: tools/one-at-a-time.mjs lockDirOf).
  temp = heavyRoot(cwd),
  // F149: the preload that gives each test file a folder of its own (null: none, as before it; also when the file is not there).
  fileTemp = FILE_TEMP,
  // F149: how that root is taken away (the tests' seam for one that cannot be; apart from `remove`, whose stand-ins keep what they are given).
  removeFiles = rmSync,
}) {
  // S5 (chat 1's review): inside a heavy run's fence (HEAVY_RUN_PRIORITY, given by tools/one-at-a-time.mjs) the run never goes
  // above the fence's level: a Low fence's idle stays idle, and F68's normal is below normal in a Full fence. Node's numbers
  // grow as the priority falls (S6: the one table of the words is src/fencePriority.mjs).
  const fenceCap = fencePriority(env.HEAVY_RUN_PRIORITY)?.nice ?? null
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
  const folder = eventsFile === null ? mkdtempSync(join(temp, 'test-run-')) : null
  const events = eventsFile ?? join(folder, 'open-files.jsonl')
  // F135: once in this run's output, also when it happens at every look. It never stops the run.
  let told = false
  const keep = (work) => {
    try {
      work()
    } catch (error) {
      if (!told) out.write(`\nnote: the open files could not be written down (${error.code ?? error.message}): a stop of this run may go by its lines\n`)
      told = true
    }
  }
  // What an earlier run of the same name left.
  if (eventsFile !== null) keep(() => ['.open', '.open.new'].forEach(end => rmSync(`${eventsFile}${end}`, { force: true })))
  // The sleep pool only through the ordered runner; anywhere else its files run with the rest, so none is ever left out.
  const pooled = ordered && sleep.length > 0 && sleepAt >= 1
  // F149: the run's root of the test files' own folders, in the run's temp (S12), gone with the run unless KEEP_TEST_TEMP=1.
  const preloaded = fileTemp !== null && existsSync(fileTemp)
  // F149, review 1: first the roots of runs that are over (never this run's: it is made after).
  const swept = preloaded ? sweepOldRoots(temp, { remove: removeFiles }) : { removed: 0, held: [] }
  const fileRoot = preloaded ? mkdtempSync(join(temp, 'files-')) : null
  if (fileRoot !== null) {
    try {
      writeFileSync(join(fileRoot, RUN_FILE), JSON.stringify({ pid: process.pid, at: new Date().toISOString(), ...(env.KEEP_TEST_TEMP === '1' ? { kept: true } : {}) }))
    } catch {
      // unnamed, the root is swept by age alone once the run is over
    }
  }
  if (swept.held.length > 0) out.write(`note: ${swept.held.length} old run root(s) held (a process still uses them), kept for the next run: ${swept.held.join(', ')}\n`)
  const args = [
    // Never --test-force-exit (the first F39 gate, 2026-11-23): it ends a file while its tests still wait, and 13 good tests failed.
    // A test past the timeout that leaves a timer running keeps its file open: the stall watchdog ends that run.
    '--test', `--test-concurrency=${slotsOf(env, cores)}`, `--test-timeout=${timeoutMs}`,
    '--test-reporter=spec', '--test-reporter-destination=stdout', `--test-reporter=${REPORTER}`, `--test-reporter-destination=${events}`,
    ...(pooled ? [`--sleep-concurrency=${sleepAt}`, ...sleep.map((file) => `--sleep-file=${file}`)] : []),
    // F149: right before the files, so the words before it stay as they were; node runs it in each test file's process.
    ...(fileRoot === null ? [] : [`--import=${pathToFileURL(fileTemp).href}`]),
    ...files,
    ...(pooled ? [] : sleep),
  ]
  // B1789: the boards of this run keep their app folders in a folder of its own in the run's temp (S12: .heavy, else Temp), never in the person's; gone with the run. The
  // name is src/testApps.mjs TEST_APPS (test/testApps.test.mjs holds them equal): no import, so the copies of this tool need no more files.
  const apps = mkdtempSync(join(temp, 'test-apps-'))
  // S6: and no CPU limiter in the boards the test files start (src/testApps.mjs CPU_SWITCH; the same name, held equal by its test).
  const child = start(node, ordered ? [ORDERED_RUN, ...args] : args, { cwd, stdio: ['inherit', 'pipe', 'pipe'], windowsHide: true, env: { ...process.env, WORKER_BOARD_TEST_APPS: apps, WORKER_BOARD_CPU: 'off', TMP: temp, TEMP: temp, HEAVY_RUN_LOCK_DIR: process.env.HEAVY_RUN_LOCK_DIR || os.tmpdir(), [FILE_TEMP_ENV]: fileRoot ?? undefined } })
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
    const quiet = quietTime()
    const linesSoFar = () => {
      try {
        return readFileSync(events)
      } catch {
        // nothing reported yet
        return Buffer.alloc(0)
      }
    }
    const watch = setInterval(() => {
      const at = awake.read()
      stalled = at - lastOutput >= stallMs
      if (eventsFile === null && !stalled) return
      const lines = linesSoFar()
      if (eventsFile !== null) {
        try {
          writeFileSync(`${eventsFile}.quiet`, String(quiet(endings(lines), at)))
        } catch {
          // the file is held: the next look writes it
        }
      }
      // F135: at each look, and right before this stops the run. From then on its lines may be of the stop.
      if (eventsFile !== null) keep(() => writeOpen(eventsFile, lines, { stopping: stalled, everyMs: watchMs }))
      if (!stalled) return
      clearInterval(watch)
      out.write(`\n${stallLines(openFiles(lines), stallMs, cwd).join('\n')}\n`)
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
      // F117: node calls a file green when its process ended with 0 before its tests did, or when it sent no test at all, and hides a file's
      // own failure after a failed case. Only of a run that ended by itself: one that stalled or was cut off names no file (the core review). Not
      // by its summary alone: node's runner may still write one after this stopped the run (F135).
      const said = linesSoFar()
      const failed = !stalled && readRun(said).ended ? ownFailures(said) : []
      if (failed.length > 0) out.write(`\n${wholeLines(failed, cwd).join('\n')}\n`)
      // P4: every test file's seconds, and on a go-live the slow new or changed ones, after the run's own summary.
      try {
        const times = fileTimes(readFileSync(events, 'utf8'), cwd)
        out.write(`\n${timeLines(times, changed, positive(env.TEST_SLOW_NEW_S, SLOW_NEW_S)).join('\n')}\n`)
        if (sleepLine !== null) out.write(`${sleepLine(times)}\n`)
      } catch {
        // no reporter's lines: no times
      }
      try {
        remove(apps, { recursive: true, force: true })
      } catch {
        // a file still held: Temp keeps it
      }
      try {
        if (folder !== null) remove(folder, { recursive: true, force: true })
      } catch {
        // a file still held: the temporary folder stays
      }
      // F149: what each test file left, then its folders go (best effort: a file still held is one line, never the run's code). No line when no
      // test file took a folder (a run whose start is a stand-in).
      if (fileRoot !== null) {
        try {
          const counts = leftCounts(fileRoot)
          if (counts.length > 0) out.write(`${leftLine(counts)}${sweptWords(swept.removed)}\n`)
          else if (swept.removed > 0) out.write(`old run roots swept: ${swept.removed}\n`)
        } catch (error) {
          out.write(`temp left by test files: not counted (${error.code ?? error.message})\n`)
        }
        if (env.KEEP_TEST_TEMP === '1') out.write(`temp of the test files kept (KEEP_TEST_TEMP=1): ${fileRoot}\n`)
        else {
          try {
            removeFiles(fileRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
          } catch (error) {
            out.write(`note: the test files' temp could not be removed (${error.code ?? error.message}): ${fileRoot}\n`)
          }
        }
      }
      if (lastLine !== null) out.write(`${lastLine(awake.read())}\n`)
      resolve(stalled || (code === 0 && failed.length > 0) ? 1 : code)
    }
    child.on('error', () => done(1))
    // F39, review 10: on 'close' when the output is piped, so the tail of the run (its summary) is written before it counts.
    child.on(child.stdout ? 'close' : 'exit', (code) => done(code ?? 1))
  })
}

// F120: through a folder link, this run started no test and ended with 0. The queue tool's rule, with this file's own two values:
// with that tool's, a normal start would be taken for an import.
let direct = false
try {
  direct = startedDirectly({ self: fileURLToPath(import.meta.url), main: import.meta.main })
} catch (error) {
  process.stderr.write(`tools/test.mjs: cannot tell whether it was started itself, so nothing was started: ${error.message}\n`)
  process.exit(1)
}
if (direct) {
  const { priority, gate, guards, stopped, allowEmpty, files } = cliOf(process.argv.slice(2))
  // One check: where land.ps1 wants the reporter's lines of this run. Out of the environment: a test that starts a run has its own.
  // B1736: before anything starts, but never for --stopped, which only reads (land.ps1 starts it after a stopped run, also inside a test).
  const leftOut = stopped === null ? leftOutBy(process.env) : null
  if (leftOut !== null) {
    process.stderr.write(`tools/test.mjs: ${leftOut}: nothing was started\n`)
    process.exit(2)
  }
  const eventsFile = process.env.GOLIVE_EVENTS || null
  delete process.env.GOLIVE_EVENTS
  if (stopped !== null) process.stdout.write(`${JSON.stringify(stoppedRun(stopped))}\n`)
  else if (guards) {
    // F89: the guard set alone, outside the test slot (about 10 s): land.ps1's first stage, and a builder's look before land.ps1.
    // Loaded here, not at the top: the copies of this tool that goliveFiles.test.mjs makes need no more files.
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
    // B1752: `--guards <file>...` runs only those files of the set (land.ps1's rerun alone of a guard file that failed as a whole): one that is
    // not on the list ends the run with 2, so a rerun can never run what the list does not hold.
    const asked = files.length === 1 && files[0] === 'test/**/*.test.mjs' ? [] : files.map((one) => one.replace(/\\/g, '/').replace(/^\.\//, ''))
    const off = asked.filter((one) => !listed.includes(one))
    if (off.length > 0) {
      process.stderr.write(`tools/test.mjs: not on ${GUARD_LIST}: ${off.join(', ')}\n`)
      process.exit(2)
    }
    const run = asked.length > 0 ? asked : listed
    process.stdout.write(`guard set: ${run.length} files of ${GUARD_LIST}: ${run.join(', ')}\n`)
    runTests({ files: run, priority, eventsFile }).then((code) => process.exit(code))
  } else if (gate) {
    const git = (args) => {
      const run = spawnSync('git', args, { cwd: process.cwd(), encoding: 'utf8', windowsHide: true })
      return run.status === 0 ? run.stdout : null
    }
    const changed = changedFiles(git)
    const all = testFiles(process.cwd())
    const picked = goliveFiles({ all, changed })
    // F129: the longest files first, by the newest landed go-live's times (src/testOrder.mjs), unless the main checkout's switch is off.
    // Loaded here, as the guards' list is: the copies of this tool that only read a stopped run (landScriptFull.test.mjs) need no more files.
    const { orderHere } = await import('../src/testOrder.mjs')
    const order = orderHere({ files: picked.files, all, git })
    // The sleep pool: only an ordered main run inside the queue's fence has one, its K from the same slots as the run's (filesAtOnce); Low's 2
    // give none. Every ordered main run says the CPU files' slowdown after its file times (the gates without a pool are the baseline).
    const { mediansHere, sleepPlanHere, slowdownLine } = await import('../src/sleepPool.mjs')
    const slots = slotsOf(process.env, os.cpus().length)
    const pool = order.ordered ? sleepPlanHere({ files: order.files, times: order.times, slots, fenced: fencedRun(process.env), git }) : { cpu: order.files, sleep: [], k: 0, lines: [] }
    for (const line of [...picked.lines, ...order.lines, ...pool.lines, startsLine(timeStarts(), levelOf(process.env))]) process.stdout.write(`${line}\n`)
    const sleepLine = order.ordered ? (times) => slowdownLine({ times, sleep: pool.sleep, medians: mediansHere({ git }) }) : null
    runTests({ files: pool.cpu, sleep: pool.sleep, sleepAt: pool.k, sleepLine, ordered: order.ordered, priority, changed, eventsFile, lastLine: mainRunLine }).then((code) => process.exit(code))
  } else {
    // F161: every named file there (a glob: a file it matches) before anything starts; else 2, as for this tool's other refusals.
    const missing = missingNamed(files, { allowEmpty })
    if (missing.length > 0) {
      process.stderr.write(`tools/test.mjs: no test file at: ${missing.join(', ')} (nothing was started)\n`)
      process.exit(2)
    }
    runTests({ files, priority, eventsFile }).then((code) => process.exit(code))
  }
}
