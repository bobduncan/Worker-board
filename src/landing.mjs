// 2026-11-04: the plain logic of the go-live script (tools/land.ps1): whether a gate run passed, the one-landing-at-a-time
// lock, whether a debugger holds a board, and the landings line. The script calls it through `node tools/landing.mjs`.
// Node's own modules only, so the script can copy this file and its caller aside at its start and run them from there
// (the landing moves the checkout the script came from).

import { execFile, spawnSync } from 'node:child_process'
import { existsSync, linkSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { constants as osConstants, setPriority } from 'node:os'
import { basename, join } from 'node:path'

/** F39: whether a process runs (EPERM: it runs, but is not ours). */
export function pidRuns(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error?.code !== 'ESRCH'
  }
}

/**
 * F170 (2026-12-12): how far apart two start times of one process may be and still name the same process (ms). The lock's `started`
 * and the OS's both come from the process's creation time (exact to the ms); only a holder that writes its own start time
 * (`ownStart`: now minus node's uptime) is off by a few ms. A pid taken again starts after its holder ended, and a land.ps1 lives
 * far longer than this before it takes the lock (worktree, guards, gate start), so a reused pid is never within it.
 */
export const START_TOLERANCE_MS = 2000
/** F170: the bound of one read of a start time by tools/landing.mjs lock-take and the one-shot tools (programs of their own: they may wait). */
export const START_READ_MS = 10_000
/** F170: the bound of a background read (`startSoon`), and how long a live answer is kept before it is read again. */
const START_SOON_READ_MS = 5000
const START_KEEP_MS = 30_000

/** F170: this process's own start time (ms), from node's uptime: within a few ms of the OS's. */
export const ownStart = () => Math.round(Date.now() - process.uptime() * 1000)

// Windows only. Win32_Process's CreationDate, not Process.StartTime: StartTime needs a handle, which a protected or system process refuses
// ("access denied", the EPERM case of F169 (c)), while WMI reads every process without elevation. Get-WmiObject (Windows PowerShell 5.1)
// gives the raw DMTF text with its own offset ("20261212102233.123456+060"), which node turns into UTC ms (`dmtfMs`): no local zone or
// DST rule of PowerShell is in the answer. Review L1 (as src/supervisor/browsers.mjs F8): a query that fails is exit 4, never "gone";
// "gone" only after a query that answered with nothing. A process with no CreationDate is exit 3. Measured 2026-12-12: about 450 ms a read.
const startScript = pid => `$ErrorActionPreference = 'Stop'; try { $p = Get-WmiObject Win32_Process -Filter 'ProcessId=${pid}' } catch { exit 4 }; if (-not $p) { 'gone'; exit 0 }; if (-not $p.CreationDate) { exit 3 }; [string]$p.CreationDate`
const startArgs = pid => ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', startScript(pid)]

/** F170, review L6: a WMI DMTF time ("yyyymmddHHMMSS.mmmmmm+UUU", UUU the offset from UTC in minutes) as UTC ms, or null. PURE. */
export function dmtfMs(text) {
  const found = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})\.(\d{6})([+-])(\d{3})$/.exec(String(text ?? '').trim())
  if (found === null) return null
  const [, year, month, day, hour, minute, second, micro, sign, offset] = found
  const local = Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute), Number(second), Math.floor(Number(micro) / 1000))
  return local - (sign === '-' ? -1 : 1) * Number(offset) * 60_000
}

/** F170: what a read of a start time said: `{ state: 'started', ms }`, `{ state: 'gone' }` or `{ state: 'unread', why }`. PURE. */
export function startOfOutput({ error = null, status = 0, stdout = '' } = {}) {
  if (error) return { state: 'unread', why: String(error?.code ?? error?.message ?? error) }
  const said = String(stdout ?? '').trim()
  if (status === 0 && said === 'gone') return { state: 'gone' }
  const ms = status === 0 ? dmtfMs(said) : null
  if (ms !== null) return { state: 'started', ms }
  return { state: 'unread', why: `ended with ${status}: ${said.slice(0, 80)}` }
}

/** F170: the programs a read starts: the tests' seam (`startReadersForTests`). */
let readers = { spawn: spawnSync, exec: execFile }
/** F170: for tests only: the read's `spawn` (sync) and `exec` (background) replaced; gives back a function that puts them back and forgets every kept answer. */
export function startReadersForTests({ spawn = readers.spawn, exec = readers.exec } = {}) {
  const before = readers
  readers = { spawn, exec }
  startsKept.clear()
  return () => {
    readers = before
    startsKept.clear()
  }
}

/**
 * F170: the OS's start time of process `pid` (see `startOfOutput`), read at once. Windows: one PowerShell with a WMI query (about 450 ms),
 * hidden, bounded by `timeoutMs`, its whole output read. Any other platform, or a pid that is no number: unread. For lock-take and the
 * one-shot tools (`landingRestartsOnce`), whose single look has nothing kept to go by.
 */
export function processStart(pid, { timeoutMs = START_READ_MS, spawn = readers.spawn, platform = process.platform } = {}) {
  if (platform !== 'win32' || !Number.isInteger(pid) || pid <= 0) return { state: 'unread', why: 'no start time on this platform' }
  const ran = spawn('powershell.exe', startArgs(pid), { encoding: 'utf8', windowsHide: true, timeout: timeoutMs, maxBuffer: 1024 * 1024 })
  return startOfOutput(ran)
}

/** F170: the background reads' answers by lock (`<pid>|<started>`): `{ read, at, final, readingSince }`. */
const startsKept = new Map()
const KEPT_MOST = 64
const definite = read => read?.state === 'started' || read?.state === 'gone'

/**
 * F170: the start time of `pid` for the lock that says `started`, for the board's own readers of the lock (server.mjs: the go-live
 * banner, the line, the pause's Safe), which must never wait ~450 ms in a sync read. Kept by pid AND the lock's start (review P4):
 * - an answer that settles it for good is kept for good: the pid's process gone, or started at another time than the lock's (a pid
 *   never runs its old process again);
 * - a live answer (the same start) is read again after START_KEEP_MS, in the background, and stays the answer meanwhile (review P3);
 * - a failed read never replaces an older definite answer; with none, it is unread (the pid alone), read again after START_KEEP_MS;
 * - before the first answer: unread, and one background read (hidden, bounded, below normal priority as src/cpu.mjs's queries, its
 *   whole output read, never holding the process open).
 */
export function startSoon(pid, { started = null, now = Date.now(), run = readers.exec, platform = process.platform } = {}) {
  if (platform !== 'win32' || !Number.isInteger(pid) || pid <= 0) return { state: 'unread', why: 'no start time on this platform' }
  const key = `${pid}|${started}`
  const kept = startsKept.get(key) ?? { read: null, at: -Infinity, final: false, readingSince: null }
  if (kept.final) return kept.read
  const fresh = kept.read !== null && now - kept.at < START_KEEP_MS
  const reading = kept.readingSince !== null && now - kept.readingSince < 2 * START_SOON_READ_MS
  if (!fresh && !reading) {
    if (startsKept.size >= KEPT_MOST && !startsKept.has(key)) startsKept.delete(startsKept.keys().next().value)
    kept.readingSince = now
    startsKept.set(key, kept)
    const done = read => {
      kept.readingSince = null
      kept.at = Date.now()
      if (definite(read)) {
        kept.read = read
        kept.final = read.state === 'gone' || (Number.isFinite(started) && Math.abs(read.ms - started) > START_TOLERANCE_MS)
      } else if (!definite(kept.read)) kept.read = read
    }
    try {
      const child = run('powershell.exe', startArgs(pid), { encoding: 'utf8', windowsHide: true, timeout: START_SOON_READ_MS, maxBuffer: 1024 * 1024 }, (error, stdout) => done(startOfOutput({ error, status: error ? (error.code ?? 1) : 0, stdout })))
      try {
        if (Number.isInteger(child?.pid)) setPriority(child.pid, osConstants.priority.PRIORITY_BELOW_NORMAL)
      } catch {
        // Ended already, or not ours to change: it runs at the board's own priority.
      }
      child?.unref?.()
      child?.stdout?.unref?.()
      child?.stderr?.unref?.()
    } catch (error) {
      done(startOfOutput({ error }))
    }
  }
  return kept.read ?? { state: 'unread', why: 'reading' }
}

/**
 * F39, F170: whether the process of a landing lock (`lockHolder`) is still the one that took it. No pid: yes (today's rule). Its pid
 * runs no process (`runs`): no. A lock with no start time (before F170, or written where none could be read) counts by the pid alone,
 * so does a start time that cannot be read now (`startOf` unread, or none given: never a live holder called dead for a slow read).
 * Else only when the pid's process is gone (no) or started within START_TOLERANCE_MS of the lock's `started`: a pid taken again by
 * another process after a killed landing (F169 (c), live 2026-12-12) is no longer its holder. `startOf(pid, { started })`.
 */
export function holderRuns(holder, { runs = pidRuns, startOf = null } = {}) {
  if (!Number.isInteger(holder.pid)) return true
  if (!runs(holder.pid)) return false
  if (!Number.isFinite(holder.started) || typeof startOf !== 'function') return true
  const read = startOf(holder.pid, { started: holder.started })
  if (read?.state === 'gone') return false
  if (read?.state !== 'started') return true
  return Math.abs(read.ms - holder.started) <= START_TOLERANCE_MS
}

/**
 * Whether a landing lock (`lockHolder`) is a landing that runs, in any phase: not older than `staleMs`, and its process still runs
 * (`holderRuns`). The board's one rule for it: goLiveNow, landingRestarts and the go-live line's lockBusy (server.mjs). `startOf`: the
 * board's kept background reads (`startSoon`) by default; a one-shot tool gives `processStart` (`landingRestartsOnce`).
 */
export function landingRuns(holder, { staleMs = STALE_LOCK_MS, runs = pidRuns, startOf = startSoon } = {}) {
  if (holder === null || holder === undefined || holder.ageMs >= staleMs) return false
  return holderRuns(holder, { runs, startOf })
}

/**
 * F39, review 7: whether a landing lock (`lockHolder`) is a landing that restarts the boards itself: one that runs (`landingRuns`),
 * in its 'land' phase (not while its gate runs, which can take an hour). The board watcher, the leaked-browser closer, faults-gone
 * and the carry guards leave a board alone only then.
 */
export const landingRestarts = (holder, options = {}) => landingRuns(holder, options) && holder.phase !== 'gate'

/**
 * F170, review P1: `landingRestarts` for a one-shot tool (tools/watch-boards.mjs, tools/carry.mjs): a fresh process has no kept answer,
 * so `startSoon` would always say unread and leave it on the pid alone. It reads the start time at once instead (`processStart`, bounded).
 */
export const landingRestartsOnce = (holder, options = {}) => landingRestarts(holder, { ...options, startOf: processStart })

/**
 * B1612: the go-live that runs now by the lock in the data folder `dir`, as `{ branch, phase }` (`branch` null when the lock does
 * not say), or null. Its gate counts too: a PC restart cuts it off all the same, so it holds the pause's Safe (work/pause.mjs).
 */
export function goLiveNow(dir, now = Date.now()) {
  const holder = lockHolder(join(dir, 'landing.lock'), now)
  return landingRuns(holder) ? { branch: holder.branch === 'unknown' ? null : holder.branch, phase: holder.phase } : null
}

/** A landing lock older than this is a crashed landing's: it is broken. */
export const STALE_LOCK_MS = 15 * 60_000
/**
 * Review 9 (part B, 2026-12-01): the pid a landing lock stands for, by the same rule as `landingRuns`: a lock not refreshed for
 * `staleMs` is nobody's (a dead landing's pid may be another program's after a restart), so null; else its pid, null for none.
 * F170, review P2: and null when the pid runs another process than the lock's (its start time, `holderRuns` with `startOf`, the
 * board's kept reads by default): the go-live line (src/goliveRunner.mjs, src/work/goliveLine.mjs landingResult) then never counts a
 * killed landing's reused pid as its landing. Whether the pid runs at all stays the line's own `runs` check, as before.
 */
export const lockPidOf = (holder, { staleMs = STALE_LOCK_MS, startOf = startSoon } = {}) => {
  if (holder === null || holder === undefined || !(holder.ageMs < staleMs) || !Number.isInteger(holder.pid)) return null
  return holderRuns(holder, { runs: () => true, startOf }) ? holder.pid : null
}
/**
 * F170, review P2: whether the land.ps1 of a go-live line item (its `pid`) still runs, for src/work/goliveLine.mjs `landingResult`
 * (src/goliveRunner.mjs): when the lock (`holder`, any age) names this pid, by the board's one rule (`holderRuns` with the lock's
 * `started`), so a killed landing's pid that another process took again is no landing, also in the line's start-up grace; else (no
 * lock yet, another's, or none) by the pid alone, as before.
 */
export function landingPidRuns(pid, holder, { runs = pidRuns, startOf = startSoon } = {}) {
  if (holder !== null && holder !== undefined && Number.isInteger(pid) && holder.pid === pid) return holderRuns(holder, { runs, startOf })
  return runs(pid)
}
/** What a landings line's `result` says. */
export const RESULTS = ['landed', 'refused', 'rolled-back', 'rollback-failed']
/**
 * P3 (chat 1's third look at the go-live line): what a landing line's `kind` says, for a reader that must not parse `why`: landed,
 * slot-busy (another landing holds the lock), own-gate (a test file of the change failed again alone, or the mod gate's tests failed),
 * own-merge (the branch does not contain main), could-not-check (one check: a test run of the gate hung or ran out of time, so nobody
 * can say whether the change is good; the line's `stop` has which run and its open files), rolled-back, rollback-failed (main or a board
 * may be broken), pc-fault (everything else).
 */
export const KINDS = ['landed', 'slot-busy', 'own-gate', 'own-merge', 'could-not-check', 'rolled-back', 'rollback-failed', 'pc-fault']
/** The stages land.ps1's `Refuse` names that are kinds of their own (any other stage, or none, is `pc-fault`). */
const STAGES = ['slot-busy', 'own-gate', 'own-merge', 'could-not-check']
/** A landing line's `kind` from its `result` and the `stage` land.ps1's refusal named (`Refuse <why> <stage>`). Never from `why`. */
export function landingKind({ result, stage = null } = {}) {
  if (result === 'landed') return 'landed'
  if (result === 'rolled-back') return 'rolled-back'
  if (result === 'rollback-failed') return 'rollback-failed'
  return result === 'refused' && STAGES.includes(stage) ? stage : 'pc-fault'
}

const pad = number => String(number).padStart(2, '0')

/** The local time of an ISO time as HH:MM, "??:??" for a text that is no time. */
export function hhmm(at) {
  const date = new Date(at)
  return Number.isNaN(date.getTime()) ? '??:??' : `${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/** JSON on one line with every character above ASCII escaped: Windows PowerShell reads a program's words in the console's code page. */
export const asciiJson = value => JSON.stringify(value).replace(/[\u0080-￿]/g, char => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`)

// The gate.

/** The text without terminal colour and cursor codes (`ESC [ ... letter`): with FORCE_COLOR a summary line starts with one. */
export const stripAnsi = text => String(text ?? '').replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '')

/**
 * The test files a gate run names as failing, once each, in order: the runner's "failing tests" list ("test at <file>:<line>:<col>")
 * and the `location:` of a "not ok" in the tap reporter. A chat may rerun one of them alone (a known flake) and never retries by itself.
 */
export function failingFiles(output) {
  const found = []
  for (const line of stripAnsi(output).split(/\r?\n/)) {
    const file = /^test at (.+?):\d+:\d+\s*$/.exec(line)?.[1] ?? /^\s*location: ['"]?(?:file:\/\/\/)?(.+?):\d+:\d+['"]?\s*$/.exec(line)?.[1]
    if (file !== undefined && !found.includes(file)) found.push(file)
  }
  return found
}

/** node's own types of a failure that says nothing of the code: its timeout of that very case, or the case cancelled (with what it is in, or never settled). */
const LATE_TYPES = ['testTimeoutFailure', 'cancelledByParent']
/** Words of a failure that may be a time limit of the test's own (or a hook that timed out), or only words: an assertion that prints "cancelled 0". */
const LIMIT_WORDS = /\bTimeoutError\b|\btimed out\b|\bcancelledByParent\b|\btestTimeoutFailure\b|\bcancelled\b/i
/**
 * F132 (2026-12-01): what node's type and words alone say of a failed case, the one rule for both (the go-live, the reporter and tools/pieces.mjs):
 * - `late`: it says nothing of the code. Only by node's own type of that case's failure, never by words (a test may throw the same words).
 * - `unsure`: nobody can tell. Not late, but its error (`text`) has words of a time limit.
 * - `real`: neither. These words never are all that a slow PC may say ("Not within 90 s: ..."), so this alone excuses nothing: main excuses only
 *   what surely is the very same failure (src/failureMark.mjs, src/compareWithMain.mjs). PURE.
 */
export const failureKind = ({ failureType, text }) => (LATE_TYPES.includes(failureType) ? 'late' : LIMIT_WORDS.test(String(text ?? '')) ? 'unsure' : 'real')

/**
 * The failures a node test run lists, each as its text: the spec reporter's "✖ failing tests:" list (one "test at <file>:<line>:<col>"
 * line, its "✖ <name>" and its error lines each), else the tap reporter's "not ok" entries with their YAML. Empty: none listed.
 */
export function failuresOf(output) {
  const lines = stripAnsi(output).split(/\r?\n/)
  const at = lines.findIndex(line => /^✖ failing tests:\s*$/.test(line))
  if (at >= 0) {
    const blocks = []
    for (const line of lines.slice(at + 1)) {
      if (/^test at /.test(line)) blocks.push([line])
      else if (blocks.length > 0) blocks.at(-1).push(line)
    }
    return blocks.map(block => block.join('\n'))
  }
  // B1768: a block also ends at a plan line of the top level (`1..N`) and at a column-0 `# ` line (the summary), or the last failing case would take in
  // the summary's `# cancelled 0`, which reads as a word of a time limit. A case's own lines are indented.
  const tap = []
  for (const line of lines) {
    if (/^\s*not ok \d+/.test(line)) tap.push([line])
    else if (tap.length > 0 && /^(?:\s*(?:ok \d+|# Subtest)|\d+\.\.\d+\s*$|# )/.test(line)) tap.push(null)
    else if (tap.length > 0 && tap.at(-1) !== null) tap.at(-1).push(line)
  }
  // B1768: tap prints the parent of a failing subtest as a failure of its own (`subtestsFailed`), which the spec list leaves out; its
  // children are listed themselves. Counted, it would read 'real' beside only unsure ones.
  return tap.filter(block => block !== null).map(block => block.join('\n')).filter(text => !/^\s*failureType: 'subtestsFailed'/m.test(text))
}

/** Whether every failure a run lists is `unsure` by its text alone (which cannot tell node's own timeout from a test that says so); false when it lists none. */
const unsureOnly = output => {
  const failures = failuresOf(output)
  return failures.length > 0 && failures.every(text => failureKind({ text }) === 'unsure')
}

/** A run's own summary line, with its number of failed tests ("ℹ fail N", "# fail N" in tap, " N fail" for the mod's). */
const summaryLine = kind => (kind === 'mod' ? /^\s*(\d+) fail\s*$/ : /^(?:ℹ|#) fail (\d+)\s*$/)

/** `gatePassed`, and for a run that did not pass the failing test files it names (`files`, only when it names some). */
export function gateVerdict(output, kind = 'board', exitCode = undefined) {
  const verdict = gatePassed(output, kind, exitCode)
  // F39: a run that was stopped names no files to run again alone: a rerun of the open ones would prove nothing (the refusal stands).
  // F117, the core review: neither does one without its summary, whatever its tool wrote. It was cut off, so most of its files may never
  // have run, and a green rerun of those it names would make the whole run count as passed.
  const cut = !stripAnsi(output).split(/\r?\n/).some(line => summaryLine(kind).test(line))
  const files = verdict.ok || verdict.stop !== undefined || cut ? [] : failingFiles(output)
  return files.length > 0 ? { ...verdict, files } : verdict
}

/**
 * Whether a gate run passed, from the WHOLE output of its command: `{ ok, why }`. Only the run's own summary line counts,
 * at the start of a line: "ℹ fail N" (the board's tests; "# fail N" in the tap reporter) or " N fail" (the mod's). A name
 * of a test that says "fail 0" is no summary; a nested run's summary is indented; a missing summary is a failure (a grep
 * under `set -e` once let a red merge through). Every summary of the run must say 0, and the command must have ended
 * with 0 when `exitCode` is given. A run that says it ran 0 tests (F117) proves nothing, so it never passes. A run that was stopped also has `stop`: `limit` (its time was up), `stall` (no output for too
 * long) or `queue` (it never got its slot).
 */
export function gatePassed(output, kind = 'board', exitCode = undefined) {
  // F14: a gate land.ps1 stopped at its clock (or at the queue's bound) says so in its log: that line is the verdict, not "no summary".
  const stopped = /^the gate (?:command )?(ran|waited) longer than .+? and was stopped\s*$/m.exec(stripAnsi(output))
  if (stopped !== null) return { ok: false, why: stopped[0].trim(), stop: stopped[1] === 'ran' ? 'limit' : 'queue', cause: 'pc' }
  // F39 (chat 1's review, blocker 2): a run tools/test.mjs ended at its stall watchdog is refused, whatever else it printed: node
  // --test held back the results of the files after the open one, so a failure there would be lost.
  const stalled = /^stalled: no test output for .+$/m.exec(stripAnsi(output))
  if (stalled !== null) return { ok: false, why: `the test run stalled (${stalled[0].trim()})`, stop: 'stall', cause: 'pc' }
  // F39, the re-check: the same for a run the one-at-a-time helper stopped at its cap (its results are cut off as well).
  const capped = /^one-at-a-time: .+ ran longer than \d+ minutes and was stopped\s*$/m.exec(stripAnsi(output))
  if (capped !== null) return { ok: false, why: `the test run was stopped at its cap (${capped[0].trim()})`, stop: 'limit', cause: 'pc' }
  const pattern = summaryLine(kind)
  const fails = stripAnsi(output).split(/\r?\n/).map(line => pattern.exec(line)?.[1]).filter(found => found !== undefined).map(Number)
  // F117: test files that failed as a whole, as tools/test.mjs wholeLines says them after the run's summary (a test may print the words
  // before it). They are the tests' failure, also beside cases that only timed out, and also when the summary says fail 0.
  const lines = stripAnsi(output).split(/\r?\n/)
  const after = lines.slice(lines.findLastIndex(line => pattern.test(line)) + 1)
  const whole = kind === 'board' ? Number(after.map(line => /^test files that failed as a whole: (\d+)\s*$/.exec(line)?.[1]).find(one => one !== undefined) ?? 0) : 0
  if (fails.length === 0) return { ok: false, why: `no summary line in the output (a line "${kind === 'mod' ? 'N fail' : 'fail N'}" is missing)`, cause: 'pc' }
  const bad = fails.find(count => count !== 0)
  // P3 (chat 1's third look): `cause` 'tests' only when the run's own summary counts failing tests; every other failure (stopped,
  // stalled, capped, no summary, an exit code over a summary of fail 0) is the PC's ('pc'), never the change's.
  // F132: the log's text never makes a failed test the PC's, whatever its words (until then it did, also when an assertion printed "cancelled 0").
  // node counts its own timeouts and cancelled cases apart, and a failed hook in neither count. So with only those the code is all the text
  // has (`code`), and a go-live takes the cause of such a run from its reporter's lines (src/compareWithMain.mjs runResult). `unsure`: every
  // failure it lists has words of a time limit. That is for tools/pieces.mjs alone, which has only text; never for a go-live.
  if (whole > 0) return { ok: false, why: `${bad === undefined ? '' : `the summary says fail ${bad}; `}${whole} test file(s) failed as a whole`, cause: 'tests' }
  if (bad !== undefined) return { ok: false, why: `the summary says fail ${bad}`, cause: 'tests', ...(kind === 'board' && unsureOnly(output) ? { unsure: true } : {}) }
  if (exitCode !== undefined && exitCode !== null && Number(exitCode) !== 0) return { ok: false, why: `the command ended with code ${exitCode}`, cause: 'pc', code: Number(exitCode) }
  // F117 (2026-12-01, found by chat 4 by reading): no slow PC is known to do this, so it is the tests' failure. A skipped test counts as one.
  // Not for the mod: its test run itself fails a test file without tests ("it declares no test(): nothing ran", " 1 fail", code 1).
  if (kind === 'board' && lines.some(line => /^(?:ℹ|#) tests 0\s*$/.test(line))) return { ok: false, why: 'the summary says tests 0', cause: 'tests' }
  return { ok: true, why: null }
}

// The lock: one file, made by an exclusive create (a hard link of a finished file: it either exists whole or not at all).

const LOCKED_NOW = ['EEXIST', 'EPERM', 'EBUSY', 'EACCES']
const nap = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)

/** Makes `file` with `info` in it unless it exists; true when this call made it. */
function createWhole(file, info) {
  const temp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
  writeFileSync(temp, JSON.stringify(info))
  try {
    linkSync(temp, file)
    return true
  } catch (error) {
    if (LOCKED_NOW.includes(error?.code)) return false
    throw error
  } finally {
    try {
      unlinkSync(temp)
    } catch {
      // The temporary name is only ours.
    }
  }
}

/**
 * Who holds the lock and for how long: `{ by, branch, at, since, phase, pid, ageMs }` and, since F170, `started` when the lock has it;
 * null when there is none. A file nobody can read
 * (torn, empty) is held by "unknown" and as old as the file.
 */
export function lockHolder(file, now = Date.now()) {
  let text
  let modified
  try {
    text = readFileSync(file, 'utf8')
    modified = statSync(file).mtimeMs
  } catch {
    return null
  }
  let read = null
  try {
    read = JSON.parse(text.replace(/^﻿/, ''))
  } catch {
    read = null
  }
  const at = typeof read?.at === 'string' && Number.isFinite(Date.parse(read.at)) ? read.at : null
  if (at === null) return { by: 'unknown', branch: 'unknown', at: new Date(modified).toISOString(), since: new Date(modified).toISOString(), phase: 'land', pid: null, ageMs: now - modified }
  // F39: `since` is when the landing took the lock (its beats move `at`); a lock of before F39 has none: its `at`.
  const since = typeof read.since === 'string' && Number.isFinite(Date.parse(read.since)) ? read.since : at
  // F39, review 7: the phase, 'gate' (the tests run) or 'land' (main moves, the boards restart); a lock of before F39 has none: 'land'.
  const phase = read.phase === 'gate' ? 'gate' : 'land'
  const holder = { by: typeof read.by === 'string' ? read.by : 'unknown', branch: typeof read.branch === 'string' ? read.branch : 'unknown', at, since, phase, pid: Number.isInteger(read.pid) ? read.pid : null, ageMs: now - Date.parse(at) }
  // F170: the holder's process start time (Unix ms), only when the lock has one (a lock of before F170 has none: `holderRuns`).
  if (Number.isFinite(read.started)) holder.started = read.started
  return holder
}

/** A gate log older than this with no landings line is a cut landing's (the gate takes 10 to 60 minutes): no landing runs for it. */
export const RUNNING_LOG_MS = 90 * 60_000
/** A branch as the gate log's name carries it (tools/land.ps1: every other character becomes "-"), lower case: "qa/b866-x" is "qa-b866-x". */
export const logBranchName = branch => String(branch ?? '').trim().replace(/[^A-Za-z0-9._-]/g, '-').toLowerCase()
/** A gate log's name, `<stamp>-<branch>.log`; it also fits the guard log beside it (GUARD_LOG_SUFFIX), which `isGuardLog` leaves out. */
const LOG_NAME = /^\d{8}-\d{6}-(.+)\.log$/
/**
 * B1662 (chat 1's F108): tools/land.ps1's guard stage (Invoke-GuardStage) writes the guard tests' output to `<gate log>.guards.log`. That
 * name fits LOG_NAME too, and no landings line names it (the line names the gate log), so it read as a running go-live for 90 minutes
 * after its go-live ended (live 2026-11-30 20:58: "b1629-owed-check-stays.log.guards"), and as the newest file it could hide a real one.
 * Only a name ending in `.log.guards.log` is left out: a branch such as "fix.log" (gate log `<stamp>-fix.log.log`) is still found.
 */
export const GUARD_LOG_SUFFIX = '.guards.log'
export const isGuardLog = name => String(name).endsWith(`.log${GUARD_LOG_SUFFIX}`)

/**
 * The landed lines of `<dir>/landings.jsonl`, oldest first: `[{ branch, at (ms), result, gateLog, by, head, boards (how many), remote
 * (the landed branch on the remote: "removed", "kept: <why>" or null) }]`; a line that cannot be read is
 * left out; no file, none. P1 of the one wait system (2026-11-09): a landed line for a step's branch is its holder's progress
 * (holderTimers.mjs), so no give-back fires right after the release.
 */
export function landedLines({ dir }) {
  const file = join(dir, 'landings.jsonl')
  if (!existsSync(file)) return []
  const lines = []
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (line.trim() === '') continue
    try {
      const read = JSON.parse(line)
      const at = Date.parse(read?.at)
      if (!Number.isFinite(at) || typeof read.branch !== 'string') continue
      // F33 (B1256): and who landed it, its head, how many boards came back on it and what became of the branch (src/work/landedWait.mjs).
      const landed = read.branches?.landed ?? null
      lines.push({
        branch: read.branch, at, result: typeof read.result === 'string' ? read.result : 'unknown', gateLog: typeof read.gateLog === 'string' ? basename(read.gateLog) : null,
        by: typeof read.by === 'string' ? read.by : null, head: typeof read.head === 'string' ? read.head : null, boards: Array.isArray(read.boards) ? read.boards.length : 0,
        remote: typeof landed?.remote === 'string' ? landed.remote : null,
      })
    } catch {
      // a torn line: left out
    }
  }
  return lines
}

/**
 * The branch a landing (tools/land.ps1) runs for now, or null. The lock while it stands and is younger than its stale limit (since
 * F39 the script takes it BEFORE the gate and beats during it), else the newest gate log `<dir>/landings/<stamp>-<branch>.log` younger than RUNNING_LOG_MS
 * that no landings line names yet (`gateLog`): the gate of a landing in progress. Its guard log (`isGuardLog`, B1662) and its
 * `.daily` file are no gate logs: never counted. P1 (2026-11-09, the double hold guard): the
 * hand-over gives no step back whose branch this names.
 */
export function runningLanding({ dir, now = Date.now(), staleMs = STALE_LOCK_MS, logMaxMs = RUNNING_LOG_MS }) {
  const held = lockHolder(join(dir, 'landing.lock'), now)
  if (held !== null && held.ageMs < staleMs && typeof held.branch === 'string' && held.branch !== 'unknown') return held.branch
  const logs = join(dir, 'landings')
  if (!existsSync(logs)) return null
  const named = new Set(landedLines({ dir }).map(one => one.gateLog).filter(one => one !== null))
  const open = readdirSync(logs).filter(name => LOG_NAME.test(name) && !isGuardLog(name) && !named.has(name)).map(name => {
    let modified = Number.NaN
    try {
      modified = statSync(join(logs, name)).mtimeMs
    } catch {
      modified = Number.NaN
    }
    return { name, branch: LOG_NAME.exec(name)[1], modified }
  }).filter(one => Number.isFinite(one.modified) && now - one.modified < logMaxMs).sort((a, b) => b.modified - a.modified)
  return open.length === 0 ? null : open[0].branch
}

/**
 * Takes the landing lock: `{ ok: true, token, broke }` (`broke` the line about a stale lock that was broken, else null) or
 * `{ ok: false, why }`. Held by another and not older than `staleMs`: refused, naming who, the branch and since when. Older:
 * broken and taken. Two that find a stale lock at once break it one after the other (a guard file), and the second sees the
 * first's fresh lock. `started` (F170): the holder's process start time, kept in the lock for `holderRuns`.
 */
export function takeLock(file, { by, branch, pid, started = null, now = Date.now(), staleMs = STALE_LOCK_MS, runs = null, startOf = null }) {
  const info = { by, branch, at: new Date(now).toISOString(), since: new Date(now).toISOString(), phase: 'gate', pid, ...(Number.isFinite(started) ? { started } : {}) }
  const guard = `${file}.breaking`
  let broke = null
  const gone = new Map()
  for (let tries = 0; tries < 40; tries += 1) {
    if (createWhole(file, info)) return { ok: true, token: { pid, at: info.at }, broke }
    const holder = lockHolder(file, now)
    // It went away while we looked: try again.
    if (holder === null) {
      nap(20)
      continue
    }
    // F39: the words a second landing gets at once, before any gate.
    // F39: with `runs` (land.ps1 asks for it), a lock whose landing process is gone is stale at once: a land.ps1 killed mid-gate (the
    // lock is held through the whole gate) frees it for the next one, long before the age rule.
    // F170: with `startOf` too, a pid that runs another process now (its start time is not the lock's `started`) is gone as well.
    // Review P7/L5: read once per holder (its `at` and pid), not on each of the tries.
    const seen = `${holder.at}|${holder.pid}`
    if (!gone.has(seen)) gone.set(seen, typeof runs === 'function' && Number.isInteger(holder.pid) && !holderRuns(holder, { runs, startOf }))
    const isGone = gone.get(seen)
    if (holder.ageMs <= staleMs && !isGone) return { ok: false, why: `${holder.by} lands ${holder.branch} since ${hhmm(holder.since)}: land after it` }
    // Stale: one breaker at a time; a guard a crashed breaker left is removed once it is a minute old.
    if (!createWhole(guard, { pid, at: new Date().toISOString() })) {
      const left = lockHolder(guard)
      if (left !== null && left.ageMs > 60_000) {
        try {
          unlinkSync(guard)
        } catch {
          // Someone else removed it.
        }
      }
      nap(50)
      continue
    }
    try {
      const again = lockHolder(file, now)
      if (again !== null && again.at === holder.at && again.pid === holder.pid && (again.ageMs > staleMs || isGone)) {
        unlinkSync(file)
        broke = `broke a stale landing lock of ${holder.by} (${holder.branch}, since ${hhmm(holder.since)}${isGone ? ': its landing is gone' : ''})`
      }
    } finally {
      try {
        unlinkSync(guard)
      } catch {
        // Gone already.
      }
    }
  }
  return { ok: false, why: 'the landing lock could not be taken: it stays busy' }
}

/**
 * F156 (a), chat 1's review of 2026-12-10: the one retry of a change to the lock file that Windows refuses (EPERM, EACCES, EBUSY) while
 * another process holds the lock open for a read (the board's watcher, a test polling the phase). `act()` runs up to six times with
 * `wait(25 * n)` ms between; before each try after the first, `stillOurs()` must hold, else the answer is `lost()`: a landing that broke
 * the lock during the wait keeps it, never overwritten or removed by an old holder's retry. Another error, or the sixth refusal, throws.
 */
function whileHeld(act, { stillOurs, lost, wait = nap }) {
  for (let tries = 0; ; tries += 1) {
    if (tries > 0 && !stillOurs()) return lost()
    try {
      return act()
    } catch (error) {
      if (!LOCKED_NOW.includes(error?.code) || tries === 5) throw error
      wait(25 * (tries + 1))
    }
  }
}

/** True when `holder` (lockHolder's) is the lock `token` (`{ pid, at }`) names. */
const holds = (holder, token) => holder !== null && holder.pid === token.pid && holder.at === token.at

/** Why the lock is no longer the holder's of `token`, from what the lock file says now. */
const lostWhy = holder => (holder === null ? 'the landing lock is gone' : `the landing lock was taken over by ${holder.by} (${holder.branch}, since ${hhmm(holder.at)})`)

/**
 * The lock's heartbeat: gives the lock a new time (`at`) at each phase of a landing, so a live landing never looks stale. Only the
 * holder refreshes: `{ ok: true, token }` with the new token, or `{ ok: false, why }` when the lock is gone or another landing took it.
 * F156 (a): the new time goes in by a rename over the lock, tried again while a reader holds it open (whileHeld), and a temp file the
 * rename did not take is removed. `rename` and `wait` are the tests' seams.
 */
export function refreshLock(file, token, now = Date.now(), phase = null, { rename = renameSync, wait = nap } = {}) {
  const holder = lockHolder(file, now)
  if (!holds(holder, token)) return { ok: false, why: lostWhy(holder) }
  const next = { by: holder.by, branch: holder.branch, at: new Date(now).toISOString(), since: holder.since, phase: phase === 'land' || phase === 'gate' ? phase : holder.phase, pid: token.pid, ...(Number.isFinite(holder.started) ? { started: holder.started } : {}) }
  const temp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
  writeFileSync(temp, JSON.stringify(next))
  let moved = false
  try {
    return whileHeld(() => {
      rename(temp, file)
      moved = true
      return { ok: true, token: { pid: token.pid, at: next.at } }
    }, { stillOurs: () => holds(lockHolder(file, now), token), lost: () => ({ ok: false, why: lostWhy(lockHolder(file, now)) }), wait })
  } finally {
    if (!moved) {
      try {
        unlinkSync(temp)
      } catch {
        // Gone already.
      }
    }
  }
}

/** Gives the lock back, only when it is still the one `token` (`{ pid, at }`) took; true when it was removed. `unlink` and `wait` are the tests' seams. */
export function releaseLock(file, token, { unlink = unlinkSync, wait = nap } = {}) {
  if (!holds(lockHolder(file), token)) return false
  return whileHeld(() => {
    try {
      unlink(file)
      return true
    } catch (error) {
      if (error?.code === 'ENOENT') return false
      throw error
    }
  }, { stillOurs: () => holds(lockHolder(file), token), lost: () => false, wait })
}

// The debugger check.

const normal = text => String(text ?? '').replace(/\//g, '\\').toLowerCase()
const isListen = connection => String(connection.state).toLowerCase() === 'listen'
const isLinked = connection => String(connection.state).toLowerCase() === 'established'

/**
 * The processes of each board, from the PC's processes (`{ pid, ppid, name, commandLine }`) and TCP connections
 * (`{ state, localPort, remotePort, pid }`): the node processes that run the folder's `server.mjs`, the one that listens on
 * the board's port (the child) and its parent when that runs a server.mjs too (the keeper, which may have been started as
 * a bare `node server.mjs`). `[{ port, dir, pid, ppid, role, commandLine }]`, each board's keeper first.
 */
export function boardProcesses({ boards, processes = [], connections = [] }) {
  const byPid = new Map(processes.map(one => [one.pid, one]))
  const found = []
  for (const board of boards) {
    const marker = `${normal(board.dir).replace(/\\+$/, '')}\\server.mjs`
    const picked = new Map()
    for (const one of processes) if (normal(one.commandLine).includes(marker)) picked.set(one.pid, one)
    const owners = [...new Set(connections.filter(one => isListen(one) && one.localPort === board.port && Number.isInteger(one.pid) && one.pid > 0).map(one => one.pid))]
    for (const pid of owners) {
      const owner = byPid.get(pid) ?? { pid, ppid: null, commandLine: '' }
      picked.set(pid, owner)
      const parent = byPid.get(owner.ppid)
      if (parent !== undefined && /node/i.test(parent.name ?? '') && /server\.mjs/i.test(parent.commandLine ?? '')) picked.set(parent.pid, parent)
    }
    const these = [...picked.values()].map(one => ({
      port: board.port, dir: board.dir, pid: one.pid, ppid: one.ppid ?? null, commandLine: one.commandLine ?? '',
      role: owners.includes(one.pid) || picked.has(one.ppid) ? 'child' : 'keeper',
    }))
    found.push(...these.sort((one, other) => (one.role === other.role ? one.pid - other.pid : one.role === 'keeper' ? -1 : 1)))
  }
  return found
}

/**
 * Whether a debugger holds a board: `{ verdict, refusal, notes, processes }`. For each process of each board, a port it listens on
 * that is no board's own is an inspector (usually 9229). A client connected to it is a refusal, the first one named
 * ("stop it first"); an inspector nobody is connected to is a note, the warm restart replaces such a process fine.
 * Verdict: "refuse", "note" or "ok".
 */
export function inspectorDecision({ boards, processes = [], connections = [] }) {
  const own = new Set(boards.map(board => board.port))
  const byPid = new Map(processes.map(one => [one.pid, one]))
  const found = boardProcesses({ boards, processes, connections })
  const notes = []
  let refusal = null
  for (const proc of found) {
    const ports = [...new Set(connections.filter(one => isListen(one) && one.pid === proc.pid && !own.has(one.localPort)).map(one => one.localPort))]
    for (const port of ports) {
      const served = connections.find(one => isLinked(one) && one.pid === proc.pid && one.localPort === port)
      if (served === undefined) {
        notes.push(`an inspector listens on ${port} at the ${proc.port} board's ${proc.role} (pid ${proc.pid}); no client is attached, going on`)
        continue
      }
      if (refusal !== null) continue
      const client = connections.find(one => isLinked(one) && one.localPort === served.remotePort && one.remotePort === port && one.pid !== proc.pid)
      const words = client === undefined ? 'client pid unknown' : `client pid ${client.pid}${byPid.get(client.pid)?.commandLine ? ` ${String(byPid.get(client.pid).commandLine).slice(0, 140)}` : ''}`
      refusal = `a debugger is attached to the ${proc.port} board's ${proc.role} (pid ${proc.pid}, inspector port ${port}, ${words}): stop it first`
    }
  }
  return { verdict: refusal !== null ? 'refuse' : notes.length > 0 ? 'note' : 'ok', refusal, notes, processes: found }
}

// The landings log.

/**
 * One line of data/landings.jsonl: the fields in a fixed order, plain ASCII. `after` is null for a refusal. `result` is one of
 * RESULTS. `boards` is `[{ port, commit, since }]` as they answered after the restart. `branches` (2026-11-09, workers clean up after
 * themselves): `{ swept, kept, landed }`: the landed branches the sweep at the start deleted on the remote, those it kept with why
 * ("<name> (<why>)"), and what became of the landed branch after the landing (`{ remote, local }`, each "removed" or "kept: <why>";
 * null before that point). One check: `check` is checkOf's, or null; `stop`, for a refusal because a run of the gate was stopped, is
 * `{ run, by, file, open, quietMin }` (tools/landing.mjs stop-kind), else null; `daily` is the daily run's, `{ day, file, own, result,
 * why, cases, open, log }` (src/goliveDaily.mjs), or null when this go-live has none. `excused` is the red test files that did not
 * refuse it, as each case that failed also fails on main: `[{ file, cases, main }]`, `main` the commit. `lastTry` is each file that had a
 * last try on the change, `[{ file, ok }]` (src/compareWithMain.mjs; both empty when none). `failing` is the red test files that did
 * refuse it, or null when no file was run again.
 */
export function landingLine({ at, by, branch, head, before, after = null, trial = null, result, stage = null, why = null, boards = [], cold = false, gateLog = null, branches = null, check = null, stop = null, daily = null, excused = [], lastTry = [], failing = null }) {
  if (!RESULTS.includes(result)) throw new Error(`result must be one of ${RESULTS.join(', ')}, not ${result}`)
  const cleaned = { swept: Array.isArray(branches?.swept) ? branches.swept : [], kept: Array.isArray(branches?.kept) ? branches.kept : [], landed: branches?.landed ?? null }
  return asciiJson({ at, by, branch, head, before, after: result === 'refused' ? null : after, trial, result, kind: landingKind({ result, stage }), why, boards, cold: cold === true, gateLog, branches: cleaned, check, stop, daily, excused, lastTry, failing })
}

/**
 * One check (2026-11-30): what a go-live's main run says of the PC in its output (src/pcSpeed.mjs), for the landing line's `check`:
 * `{ starts: { of, failed, medianMs, highestMs } | null, level, mainMin, slow }`. `starts` and `level` come from its first "pc speed"
 * line (right before the tests), `mainMin` (minutes awake) and `slow` from its last "main run" line (a test may quote one before); each
 * is null where there is no such line (a run that was stopped, or an older one). PURE.
 */
export function checkOf(output) {
  const text = stripAnsi(output)
  const said = /^pc speed: (\d+) program starts, (?:none worked|median (\d+) ms, highest (\d+) ms), (\d+) failed; CPU level (\w+)\s*$/m.exec(text)
  const main = [...text.matchAll(/^main run: (\d+\.\d) min awake(, slow: .+?)?\s*$/gm)].at(-1)
  // B1791: land.ps1's own line after the main run (Write-LimitLine), the last one: the limit the run had and the level it went by.
  const limit = [...text.matchAll(/^main run limit: (\d+(?:\.\d+)?) min, CPU level (full|low|unknown)\s*$/gm)].at(-1)
  const number = word => (word === undefined ? null : Number(word))
  return {
    starts: said === null ? null : { of: Number(said[1]), failed: Number(said[4]), medianMs: number(said[2]), highestMs: number(said[3]) },
    level: said === null || said[5] === 'unknown' ? null : said[5],
    mainMin: main === undefined ? null : Number(main[1]), slow: main === undefined ? null : main[2] !== undefined,
    limit: limit === undefined ? null : { minutes: Number(limit[1]), level: limit[2] === 'unknown' ? null : limit[2] },
  }
}

/**
 * B1791 (Q992, 2026-12-06): how many times its Full limit a go-live's main run and its reruns get once the PC was on Low. Low runs
 * the tests on 2 cores at Idle beside the person's game: the three Low go-lives of the logs needed about 3.6, 3.6 and 7.7 times the
 * main run's 20 minutes (logs/b1791/factor.mjs), and each was stopped at 20 with nothing red. A test's -Config may set less, never more.
 */
export const LOW_FACTOR_MAX = 6

/**
 * B1791 (chat 1's review): land.ps1's limits in minutes (awake, from a run's slot), as its top lines set them (a test holds the two the
 * same): the main run, the reruns together, the daily run, the mod check, the hand-off place's spare, and the wait for the slot.
 */
export const GATE_LIMITS = Object.freeze({ gateMinutes: 20, rerunMinutes: 20, dailyMinutes: 10, modMinutes: 20, handOffSpareMinutes: 30, gateQueueMinutes: 120 })
/** B1791: the rest of a landing beside its runs (the worktree, the guards, the pushes, the boards' restart): what 4 hours left before. */
export const LANDING_REST_MINUTES = 20

/**
 * B1791: the longest a landing runs (ms): the wait for its slot, the runs that can refuse it as Low makes them (`factor`), the daily
 * run, the hand-off place's spare and the rest. With factor 1 it is the 4 hours the go-live line had before. PURE.
 */
export function landingCapMs(limits = GATE_LIMITS, factor = LOW_FACTOR_MAX) {
  const { gateMinutes, rerunMinutes, dailyMinutes, modMinutes, handOffSpareMinutes, gateQueueMinutes } = limits
  return (gateQueueMinutes + (gateMinutes + rerunMinutes + modMinutes) * factor + dailyMinutes + handOffSpareMinutes + LANDING_REST_MINUTES) * 60_000
}

/**
 * B1791: the levels a go-live has seen (`seen`, in order, each once) with `level` added: they only grow, so a switch back to Full
 * never takes Low's longer limit away, and a switch to Low gives it at once. `level` null (the file unread) adds nothing. PURE.
 */
export function levelsSeen(seen, level) {
  const known = (Array.isArray(seen) ? seen : []).filter(one => one === 'full' || one === 'low')
  const all = level === 'full' || level === 'low' ? [...known, level] : known
  return [...new Set(all)]
}

/**
 * B1791: the factor of a run's limit: once 'low' is among the levels seen, `factor` (LOW_FACTOR_MAX when none is given or it is no
 * number of at least 1), cut to LOW_FACTOR_MAX; else 1. PURE.
 */
export function gateFactor(levels, factor = LOW_FACTOR_MAX) {
  if (!Array.isArray(levels) || !levels.includes('low')) return 1
  const asked = Number(factor)
  return Number.isFinite(asked) && asked >= 1 ? Math.min(asked, LOW_FACTOR_MAX) : LOW_FACTOR_MAX
}
