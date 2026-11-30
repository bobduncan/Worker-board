// One heavy run at a time on this PC (the person's yes, 2026-10-25). The PC hard-crashed five times in two days while
// several chats each ran a full test suite, a build or a screen check at the same moment. A heavy command (the gate,
// the build, the board's tests) runs through this helper, which lets one of them run across every worktree of both
// repositories; the others wait their turn instead of failing.
//
//   node tools/one-at-a-time.mjs <label> -- <command and its arguments>
//
// The same file lives in each repository of the project that runs heavy commands (its tools folder); keep them alike.
//
// - The lock is one file for the whole PC, in the temporary folder (HEAVY_RUN_LOCK names another one, for the tests),
//   made by an exclusive create and holding { pid, label, cwd, startedAt }.
// - Held by another run: wait, look every 5 s (HEAVY_RUN_POLL_MS), say once a minute (HEAVY_RUN_SAY_MS) who holds it.
// - A lock is stale, and removed, when its process no longer runs, when it is older than 45 minutes, or when it cannot
//   be read (a crash zero-fills what was being written).
// - The command runs through the shell with this process's stdio and its exit code is ours. The lock is given back on
//   every way out; a lock that another run has taken over since is never removed.
// - HEAVY_RUN_HELD=1 is set for the command: a heavy command that starts another one (the gate runs the screen checks)
//   runs it at once, without the lock.
// - One argument after the dashes is taken as a whole command line for the shell ("tsc && vite build"); more than one
//   are quoted one by one (an argument with a double quote in it only works that way on Linux and the Mac; on Windows
//   give the whole command line as one argument).
// - Two at a time, first come first served (the person, 2026-10-31: "my pc hasnt crashed so far since the BIOS upgrade.
//   so maybe we allow more?" and "yes do 2 at a time"; a test run waited 40 minutes because whoever looked first went
//   next). HEAVY_RUN_SLOTS (default 2) runs may go at once: slot 1 is the lock file, slot n its `.n.lock` beside it.
//   A waiting run leaves a ticket in the queue folder beside the lock (`<lock>.queue`, named by when it came); it takes
//   a free slot only when fewer runs came before it than there are free slots, so the one that waited longest goes
//   first. A ticket whose process is gone is removed.
// - One at a time again (the person, 2026-11-11: "too often claude slows down my pc very often ... the test suite", then
//   "lets do A": one run at a time across all chats, at low priority, see tools/test.mjs). HEAVY_RUN_SLOTS now defaults to
//   1, and every slot file a run holds counts, also one beyond this run's own slots: a copy of this helper that still
//   allows two (the game's) never makes this one start beside it. A landing's gate is `npm test` too, so it waits in the
//   same queue.
// - F14 (2026-11-14): a run with HEAVY_RUN_FIRST=1 (a landing's gate, tools/land.ps1) goes ahead of the ordinary runs in the
//   queue: its ticket carries `first`, and an ordinary run counts every first-class ticket as ahead of it, also one that came
//   later. When a run takes its slot it says "one-at-a-time: <label> runs now (waited N s)", so a log of the run shows the
//   moment its work began (land.ps1 starts the gate's clock there, not while the run queues). The word stays with this
//   helper: the command runs without HEAVY_RUN_FIRST, so the runs the command starts in turn (a test of this helper under
//   the gate) are ordinary ones (chat 1's check, 2026-11-14: with the word passed on, every gate after F14 refused itself).
// - B1302 (X211): the board reads the lock, the slot files and the queue folder, read only (src/testQueue.mjs `readTestQueue`, with
//   this file's lockPath, slotPath, slotCountOf, whyStale and aheadOf), so the watch rule stale-checkpoint knows a worker whose run
//   waits its turn here is not stuck. A change to the files' shape ({ pid, label, cwd, startedAt }) or names changes that reader too.
// - F39 (2026-11-21, the person's yes): a run at work keeps its slot. The holder beats: it writes a new `beat` time into its slot
//   file every minute (HEAVY_RUN_BEAT_MS) while its command runs. A lock is stale when its process is gone, it cannot be read, or
//   its beat is older than 5 minutes (a reused process id). A lock without a beat (an older copy's) keeps the age rule, now 75
//   minutes, longer than land.ps1's 60-minute gate clock (on 2026-11-21 the 45-minute rule removed a live gate's lock at 12:05
//   and a second gate started beside it).
// - F39: fair order (queueOrder, one pure function, so two runs never both think it is their turn): a first-class ticket counts as
//   if it came 30 minutes earlier than it did. A landing jumps at most 30 minutes ahead; a worker that has waited 30 minutes or
//   more goes before a landing that came after that (on 2026-11-21 workers sat 50-100 minutes behind four landings). An old
//   copy's ordinary ticket is the one exception: it goes after every other ticket (see the next point).
// - F39, chat 1's review: copies of before F39 run beside this one (open worktrees, the game) until they merge main. A ticket of this
//   copy says `order: 2`; an unmarked ordinary ticket (an old copy's) is ranked by the old rule, after every first-class ticket,
//   as the old copy ranks itself, so the two never both wait for each other. Each beat also moves `startedAt` (old copies judge a
//   lock by it alone) and `since` keeps when the slot was taken. A live holder whose beat is old (the PC slept) is freed only after
//   its lock has stayed the same for two beats of the waiter's own clock. A holder is stopped after 120 minutes (HEAVY_RUN_MAX_MS:
//   its command ends with code 124), and its lock is stale past that with a margin. Waiters beat their ticket at every look; a ticket
//   with an old beat, or an old copy's ticket older than 3 hours, is dropped.
// - Away, part 3 (2026-11-30): while the board's mode file (`<lock>.mode.json`) gives the slots, that many runs go at once: its `slots`
//   has one number for Full and one for Away (the board's settings `testSlots` and `testSlotsAway`); HEAVY_RUN_SLOTS does nothing
//   then, and Low is one. Every look reads it again: after Away off or Low the runs at work go on and nothing new starts until none
//   holds a slot. One check (besideOf, limitFor) says which runs must be alone: a gate and what belongs to it (RUNS_BESIDE_GATE), a
//   measurement, and an old copy's run (a ticket or lock without `lanes: 1`). Such a run starts only when nothing runs, nothing starts
//   beside it, and while it waits in the queue only the runs the order puts before it start. Two runs of one folder never go at once,
//   and an idle run still waits until nothing runs.
// - S3 (chat 1, 2026-11-25, the PC plan's queue hygiene): work on no step's critical path waits for an idle PC (isIdleRun: the slow
//   tier, a step's measure, draw and trial jobs, `perf-` runs, the `idle:` prefix, HEAVY_RUN_IDLE=1). Such a run waits in the idle
//   room beside the lock (`<lock>.idle`, beating tickets as in the queue), oldest first, and goes only when no ticket waits in the
//   queue and a slot is free: it puts a ticket in the queue for one look, takes the slot, or goes back to the room. The queue's order
//   and the old copies' rules do not change, and an old copy never sees an idle run waiting ahead of it (no two runs wait for each
//   other). An idle run that took the slot keeps it (unless it is safe to kill and rerun: P4, below). The hold
//   cap is the hold's time awake, read against the wall clock at every beat, less the time the PC slept (a gap between beats well
//   over the beat, sleepGapOf): a sleep is no hang (chat 1's review). No timer: libuv's timers count the time asleep here. The
//   holder's beats move its lock's `since` on by the time slept, so no waiter, old copies too, frees a holder that only slept.
// - P4 (chat 1, 2026-11-27, after a mutant run held the slot 28 minutes while a go-live's rerun waited): background work gives way
//   to a gate. A run whose command is safe to kill and run again says so: the `yield:` prefix (it waits in the queue as an ordinary
//   run) or HEAVY_RUN_YIELD=1 (an idle run may set it: the big suite); a plain idle run keeps the slot. While it holds the slot it
//   looks every quarter poll (1.25 s at the default poll) whether the next ticket in the queue's own order is first-class (a
//   landing's gate or its rerun) and no slot is free for it. Then it stops its command's whole tree, gives the slot back once the
//   command ended (its file removed, tried again while a reader holds it), says so, logs it, and waits again where it came from (the
//   room, or the back of the queue, never behind its own ticket of before), taking no slot until no gate was seen for a minute (the
//   gaps of a landing); at its next turn its command starts over. A first-class run, and a run under another (HEAVY_RUN_HELD), never
//   gives way. From the third time in a row its lines say how often and since when (its ticket and the log say it too), and its next
//   turn with no gate in the line is its own: a gate that comes then waits. A caller's HEAVY_RUN_MARK ends its "runs now" and
//   "gives way" lines, so a caller tells them from a test's output that quotes such words.
import { execFile, spawn, spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, statSync, mkdirSync, openSync, closeSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync, writeSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

export const LOCK_NAME = 'one-heavy-run.lock'
/** F39: the age rule for a lock without a beat (an older copy's): above land.ps1's gate clock (gateMinutes, 60). */
export const MAX_AGE_MS = 75 * 60 * 1000
/** F39: how often the holder beats, and how old its beat may be before the lock is stale. */
export const BEAT_MS = 60 * 1000
export const BEAT_STALE_MS = 5 * 60 * 1000
/** F39: how much earlier a first-class ticket counts (a landing jumps at most this far ahead). */
export const FIRST_LEAD_MS = 30 * 60 * 1000
/** F39, review: how long one run may hold the slot (its command is stopped then), and how long past that its lock is stale. */
export const HOLD_MAX_MS = 120 * 60 * 1000
const HOLD_MARGIN_MS = 10 * 60 * 1000
/** F39, review: an old copy's ticket (no beat) older than this is dropped. */
export const TICKET_MAX_AGE_MS = 3 * 60 * 60 * 1000
/** F39, review: the mark of a ticket and a lock of this copy (fair order, beats). */
export const ORDER_MARK = 2
const POLL_MS = 5000
const SAY_MS = 60 * 1000
// A lock that cannot be read may only be the moment between its creation and its content: look once more before
// calling it stale.
const UNREADABLE_LOOK_MS = 250
const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP']
// After a signal the command gets this long to end before we give the lock back anyway.
const STOP_WAIT_MS = 5000

/**
 * The run log (the person, 2026-11-23: "log every wait"): one JSON line per heavy run that queued here, PC-wide, beside the
 * lock (`<lock>.runs.jsonl`), so the waits and the run times of every chat in both repositories can be counted
 * (`node tools/run-stats.mjs` in the game). A run started under another one (HEAVY_RUN_HELD) is part of it and not logged.
 * A log that cannot be written never stops a run. The same lines in both repositories' copies of this helper.
 */
export function runLogPath(env = process.env) {
  return `${lockPath(env)}.runs.jsonl`
}
export function logRun(env, record) {
  try {
    appendFileSync(runLogPath(env), `${JSON.stringify(record)}\n`)
  } catch {
    // no log today
  }
}

/** The lock file of this PC. */
export function lockPath(env = process.env) {
  return env.HEAVY_RUN_LOCK || path.join(os.tmpdir(), LOCK_NAME)
}

/** How many heavy runs may go at once (HEAVY_RUN_SLOTS, default 1). */
export const DEFAULT_SLOTS = 1
/** The mark of a ticket and a lock of a copy that knows the rules below; one without it is an old copy's. */
export const LANES_MARK = 1
/**
 * Chat 1, 2026-11-30: how many runs may go beside a landing's gate (and its reruns alone, and the hand-off holder's place). 0: refused
 * go-lives are the person's first question, 63 of that week's 105 checks reran a failed test, and load from other runs is suspected,
 * not proven; so a gate is as quiet as with one slot. Raise it once the lag recorder shows that gates can take the load (then also
 * look at gateWaits, which counts the hand-off holder's ticket as a waiting gate).
 */
export const RUNS_BESIDE_GATE = 0
/** Labels of runs that measure: their numbers prove nothing beside another run. (The big suite, slow tier, draw and trial jobs are none.) */
export const MEASURE_LABEL = /^(?:perf-|b\d+-measure\d*$)/i
/**
 * The one check "this run must be alone": how many runs may go beside the run of a lock or a ticket. A gate and a measurement: none.
 * So for an old copy's: its ticket starts only when nothing runs (three slots kept busy would keep it waiting for good), and its
 * lock may be a gate's without saying so (copies from before P4). So for a lock that cannot be read.
 */
export function besideOf(info) {
  if (info?.lanes !== LANES_MARK) return 0 // ends with the game's copy of this change, and main merged into the open worktrees
  if (info.first === true) return RUNS_BESIDE_GATE
  return MEASURE_LABEL.test(String(info.label ?? '')) ? 0 : Infinity
}
/**
 * The slots now, read again at every look. Low: one. Else the number the board's mode file gives for Full or for Away (its settings
 * `testSlots` and `testSlotsAway` are the only place of both; this tool has no number of its own, and no env changes them); one when
 * that number is not right. Without a mode file to go by, or with one that gives no numbers (a board of before): HEAVY_RUN_SLOTS.
 */
export function slotsOf(env = process.env, seams = {}) {
  const mode = readMode(env, seams)
  if (mode.level === 'low') return DEFAULT_SLOTS
  if (mode.slots) {
    const set = mode.away === true ? mode.slots.away : mode.slots.full
    return Number.isInteger(set) && set >= 1 ? set : DEFAULT_SLOTS
  }
  const number = Math.floor(Number(env.HEAVY_RUN_SLOTS))
  return Number.isFinite(number) && number >= 1 ? number : DEFAULT_SLOTS
}

/**
 * S3 (chat 1, 2026-11-25): the labels of work on no step's critical path, which waits for an idle PC: the slow tier, a step's
 * measure, draw and trial jobs (`b1517-measure2`: at most a number after the word), `perf-` runs and any label with the `idle:` prefix. A builder's own proof
 * (related tests, mutants, carry runs) is no such work.
 */
export const IDLE_LABEL = /^(?:slow-tier$|idle:|perf-|b\d+-(?:measure|draw|trial)\d*$)/i
/** S3: whether a run waits for an idle PC: HEAVY_RUN_IDLE=1, or a label of IDLE_LABEL. */
export function isIdleRun(label, env = process.env) {
  return env.HEAVY_RUN_IDLE === '1' || IDLE_LABEL.test(String(label ?? ''))
}
/** S3: the idle room beside the lock, where idle runs wait (`<lock>.idle`, tickets as in the queue). */
export function idleRoomOf(file) {
  return `${file}.idle`
}
/**
 * Chat 1's deadlock of 2026-11-28 (18:33-18:55): where a run that gave way waits while it settles. Its ticket stood in the queue,
 * named when it gave way; the new order put it after every gate, but a worker's old copy (before that order) ranked it by its moment,
 * ahead of itself, and waited for it; it waited for the gate, and the gate for the old copy's run. Out of the queue, no copy counts it.
 */
export function settleRoomOf(file) {
  return `${file}.settle`
}
/**
 * P4: the label prefix of a run that waits in the queue as an ordinary run but gives way to a gate. Its command must be safe to kill
 * and run again from the start (mutants in a scratch copy, or put back at their start; a whole test suite).
 */
export const YIELD_LABEL = /^yield:/i
/**
 * P4: whether a run gives way to a gate while it holds the slot: one that says it is safe to kill and rerun (the `yield:` prefix, or
 * HEAVY_RUN_YIELD=1, which an idle run may set too: the big suite), never a first-class one or one under another. A plain idle run
 * keeps the slot as before (core review 7: its command was never asked to survive a kill).
 */
export function givesWay(label, env = process.env) {
  if (env.HEAVY_RUN_FIRST === '1' || env.HEAVY_RUN_HELD === '1') return false
  return env.HEAVY_RUN_YIELD === '1' || YIELD_LABEL.test(String(label ?? ''))
}
/** P4: how often a run that gives way looks for a waiting gate: every quarter poll (1.25 s at the default 5 s poll), never more often than every 250 ms. */
export const giveWayLookOf = (pollMs) => Math.max(250, Math.floor(pollMs / 4))
/** P4: from this many give-ways in a row a run's lines say how often and since when, and its next turn without a gate in line is its own. */
export const GAVE_WAY_SAID = 3
/**
 * P4, core review (nit): after a give-way a run takes no slot until no gate was seen for this long (waiting in the queue or holding a
 * slot), so it does not start in the second between a landing's gate and its reruns only to be stopped again.
 */
export const GATE_SETTLE_MS = 60 * 1000
/** Away, part 3: how long a run that just made its slot waits for one behind it that is still deciding, and how often it looks. */
const TAKE_WAIT_MS = 5000
const TAKE_LOOK_MS = 20
/** Away, part 3: how long a run tries to write into its lock that it has decided (a reader may hold the file open a moment). */
const TAKE_DECIDE_MS = 1000
/** P4, core review 1: how long a run that gave way tries to remove its slot file (a reader may hold it open a moment). */
const GIVE_BACK_TRIES_MS = 10 * 1000
/** P4, core review (nit): how long a stopped command may take to end; then the run ends instead of starting it over beside a gate. */
const GIVE_WAY_STOP_MS = 5000
/** P4, core review 5: a caller's mark (HEAVY_RUN_MARK, hex), put at the end of the "runs now" and "gives way" lines; '' without one. */
export const markOf = (env = process.env) => (/^[0-9a-f]{8,64}$/i.test(String(env.HEAVY_RUN_MARK ?? '')) ? ` [${env.HEAVY_RUN_MARK}]` : '')
/** P4: the line a run says when it gives way (big-suite.mjs reads it by its mark, so its output starts over with the command). */
export const gaveWayLine = (label, times, since, mark = '') => `one-at-a-time: ${label} gives way to a gate (its command starts over at its next turn${gaveWayWords(times, since)})${mark}`
/** P4: the words a run that gave way adds to its lines from the third time in a row (`since` when it came, ISO), or ''. */
const gaveWayWords = (times, since) => (times >= GAVE_WAY_SAID ? `; gave way to a gate ${times} times in a row, not finished since ${clock(since)}` : '')
/** P4: the end of a hold whose command was stopped to give way (never an exit code), and of one whose command did not end in time. */
const GAVE_WAY = Symbol('gave way')
const NOT_STOPPED = Symbol('not stopped')
/** P4, core review 3: the end of a ticket's name that is this process's (`<ms>-<pid, 8 digits>.json`). */
const ownTicketEnd = (pid = process.pid) => `-${String(pid).padStart(8, '0')}.json`

/** The file of slot `n` (from 1): slot 1 is the lock file itself, slot n is `<name>.n.lock` beside it. */
export function slotPath(file, n) {
  if (n === 1) return file
  return /\.lock$/i.test(file) ? file.replace(/\.lock$/i, `.${n}.lock`) : `${file}.${n}`
}

const positive = (value, fallback) => {
  const number = Number(value)
  return Number.isFinite(number) && number > 0 ? number : fallback
}

/** Does a process with this id run? (EPERM: it runs, but is not ours.) */
export function pidRuns(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error.code !== 'ESRCH'
  }
}

/**
 * S3, chat 1's review: a gap of the wall clock between two beats this much over the beat is a sleep of the PC, not a hang (a holder
 * waits on its command, so its own timers are never held up by work).
 */
export function sleepGapOf(beatMs) {
  return Math.max(3 * beatMs, beatMs + 2 * 60 * 1000)
}

/** Why a lock is stale (a sentence), or null when its holder is at work. `info` is null for a lock that cannot be read. */
export function whyStale(info, now = Date.now(), runs = pidRuns, holdMaxMs = HOLD_MAX_MS) {
  if (!info) return 'it cannot be read'
  if (!runs(info.pid)) return 'its process is gone'
  // F39, review: no holder keeps the slot for good (its own copy stops its command at the cap; this is the margin past it). S3, chat 1's
  // review: a holder's beats move `since` on by the time the PC slept, so this is its time awake.
  const since = Date.parse(info.since ?? info.startedAt)
  if (Number.isFinite(since) && now - since > holdMaxMs + HOLD_MARGIN_MS) return `it has held the slot for over ${Math.round((holdMaxMs + HOLD_MARGIN_MS) / 60000)} minutes`
  // F39: a holder that beats keeps its slot however long it runs; one whose beat stopped (a reused process id) does not.
  const beat = Date.parse(info.beat)
  if (Number.isFinite(beat)) return now - beat > BEAT_STALE_MS ? 'its beat is older than 5 minutes' : null
  if (now - Date.parse(info.startedAt) > MAX_AGE_MS) return 'it is older than 75 minutes and does not beat'
  return null
}

/** null: no lock. Otherwise the file's text and what it says (`info` null when that is not a lock). */
function readLock(file) {
  let raw
  try {
    raw = readFileSync(file, 'utf8')
  } catch (error) {
    return error.code === 'ENOENT' ? null : { raw: null, info: null }
  }
  try {
    const info = JSON.parse(raw)
    if (Number.isInteger(info?.pid) && info.pid > 0 && Number.isFinite(Date.parse(info.startedAt))) return { raw, info }
  } catch {
    // not JSON: stale
  }
  return { raw, info: null }
}

/** Makes the lock file with `text`; false when it is there already. */
function createLock(file, text) {
  let fd
  try {
    fd = openSync(file, 'wx')
  } catch (error) {
    // EEXIST: held. EPERM / EBUSY / EACCES: on Windows, a file that is being deleted.
    if (['EEXIST', 'EPERM', 'EBUSY', 'EACCES'].includes(error.code)) return false
    throw error
  }
  try {
    writeSync(fd, text)
  } finally {
    closeSync(fd)
  }
  return true
}

function removeFile(file) {
  try {
    unlinkSync(file)
    return true
  } catch (error) {
    return error.code === 'ENOENT'
  }
}

/** F39: writes `next` into the lock while it still holds `text` (ours): beside it, then over it. True when written. */
function rewriteLock(file, text, next) {
  try {
    if (readFileSync(file, 'utf8') !== text) return false
    const beside = `${file}.${process.pid}.beat`
    writeFileSync(beside, next)
    renameSync(beside, file)
    return true
  } catch {
    return false
  }
}

/** Removes the lock only while it is still the one we made. */
function giveBack(file, text) {
  try {
    if (readFileSync(file, 'utf8') === text) unlinkSync(file)
  } catch {
    // gone already, or not ours to read
  }
  // P4, core review 1: true once it is gone or no longer ours; false while it is still there with our text (a reader held it open).
  try {
    return readFileSync(file, 'utf8') !== text
  } catch (error) {
    return error.code === 'ENOENT'
  }
}

const clock = (iso) => {
  const at = new Date(iso)
  return `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`
}

/**
 * The holder of a slot as it stands now: `{ info }` for a run at work, null for a free slot. A stale lock (its process
 * gone, too old, unreadable) is removed on the way, so its slot counts as free.
 */
async function holderOf(file, nap, watched = new Map(), beatMs = BEAT_MS, holdMaxMs = HOLD_MAX_MS) {
  let seen = readLock(file)
  if (seen && !seen.info) {
    await nap(UNREADABLE_LOOK_MS)
    seen = readLock(file)
  }
  if (!seen) return null
  const why = whyStale(seen.info, Date.now(), pidRuns, holdMaxMs)
  // F39, review: a live holder whose beat is only old (the PC slept, the clock jumped) gets two beats of this waiter's own clock to
  // beat again; its lock is freed only when it stayed the same all that time.
  if (why === 'its beat is older than 5 minutes') {
    const first = watched.get(file)
    if (first === undefined || first.raw !== seen.raw) {
      watched.set(file, { raw: seen.raw, at: performance.now() })
      return seen
    }
    if (performance.now() - first.at < 2 * beatMs) return seen
  }
  // S3, review: a live holder past the hold cap by the wall clock (the PC slept past it) moves its `since` on by the time slept at its
  // first beat after the wake, and is then no longer past the cap; two beats of this waiter's own clock give it that beat (an old copy
  // that does not move it is freed after them all the same). Keyed on its process and `since`.
  if (why?.startsWith('it has held the slot for over')) {
    const key = `${file}#since`
    const mark = `${seen.info.pid} ${seen.info.since ?? seen.info.startedAt}`
    const first = watched.get(key)
    if (first === undefined || first.mark !== mark) {
      watched.set(key, { mark, at: performance.now() })
      return seen
    }
    if (performance.now() - first.at < 2 * beatMs) return seen
  }
  watched.delete(file)
  watched.delete(`${file}#since`)
  if (why) {
    // Take it away only if it is still the lock we judged: another run may have taken it over a moment ago.
    if (readLock(file)?.raw === seen.raw) removeFile(file)
    return null
  }
  return seen
}

/** How many slot files lie beside the lock (slot n is `<name>.n.lock`), at least `slots`: a run with more slots counts too. */
export function slotCountOf(file, slots) {
  const base = path.basename(file)
  const stem = /\.lock$/i.test(base) ? base.replace(/\.lock$/i, '') : null
  let highest = slots
  try {
    for (const name of readdirSync(path.dirname(file))) {
      const n = stem === null
        ? (name.startsWith(`${base}.`) ? Number(name.slice(base.length + 1)) : NaN)
        : (name.toLowerCase().startsWith(`${stem.toLowerCase()}.`) && /\.lock$/i.test(name) ? Number(name.slice(stem.length + 1, -5)) : NaN)
      if (Number.isInteger(n) && n > highest) highest = n
    }
  } catch {
    // no folder yet: only our own slots
  }
  return highest
}

/**
 * The live tickets of the queue folder, oldest first (`{ name, first, fair }` each, `fair` for a ticket of this copy); a ticket whose
 * process is gone is removed, and (F39, review) one whose beat is older than 5 minutes, and an old copy's older than 3 hours.
 */
function queueOf(folder, now = Date.now()) {
  let names = []
  try {
    names = readdirSync(folder).filter((name) => name.endsWith('.json')).sort()
  } catch {
    return []
  }
  const live = []
  for (const name of names) {
    const ticket = readLock(path.join(folder, name))
    const beat = Date.parse(ticket?.info?.beat)
    const old = !ticket?.info ? false : Number.isFinite(beat) ? now - beat > BEAT_STALE_MS : now - Date.parse(ticket.info.startedAt) > TICKET_MAX_AGE_MS
    if (ticket?.info && pidRuns(ticket.info.pid) && !old) live.push(orderEntry(name, ticket.info))
    else if (ticket) removeFile(path.join(folder, name))
  }
  return live
}

/**
 * P4: whether a run that holds a slot must give way now: a first-class ticket waits in the queue (a landing's gate or its rerun, of
 * any copy), also behind older ordinary tickets that go first in the queue's order, and no slot of `slots` is free. Chat 1,
 * 2026-11-27, in place of core review 2's "only when the gate is next": a gate waited 50 minutes behind a yield run that kept its
 * slot for one ordinary run ahead of the gate; stopping a background run costs its restart, keeping it costs the gate the whole run.
 */
export function gateWaits(file, slots = 1) {
  const order = queueOf(`${file}.queue`)
  const gates = order.filter((one) => one.first)
  if (gates.length === 0) return false
  // Away, part 3: no room for a gate by takeTurn's own limit (limitFor), counting every held slot, also one beyond `slots`.
  let held = 0
  for (let n = 1, count = slotCountOf(file, slots); n <= count; n += 1) if (existsSync(slotPath(file, n))) held += 1
  return gates.some((one) => held >= limitFor(order, one.name, true, { slots, own: one.beside }))
}

/** P4: whether a gate is in the line at all: a first-class ticket waits, or a first-class run of this copy holds a slot (its lock says so). */
export function gateInLine(file, slots = 1) {
  if (queueOf(`${file}.queue`).some((one) => one.first)) return true
  for (let n = 1, count = slotCountOf(file, slots); n <= count; n += 1) if (readLock(slotPath(file, n))?.info?.first === true) return true
  return false
}

/** P4, core review 3: removes this process's tickets left in `folder` (Windows refused a removal) but `keep`; true when none is left. */
function dropOwnTickets(folder, keep = null) {
  let names = []
  try {
    names = readdirSync(folder)
  } catch {
    return true
  }
  let clean = true
  for (const name of names) if (name.endsWith(ownTicketEnd()) && name !== keep && !removeFile(path.join(folder, name))) clean = false
  return clean
}

/**
 * S3, review: the tickets of a folder as an idle run reads them, oldest first (`{ name, pid }` each). Unlike queueOf, a ticket whose
 * process runs but whose beat is old (the PC slept: its owner beats again within a look of the wake), or that cannot be read yet,
 * still counts until it has stayed the same for two beats of this run's own clock (`watched`); only then is it removed, as queueOf
 * would. A ticket whose process is gone is removed at once. So after a sleep no idle run takes the slot before a gate or check that
 * waited, nor before an older idle run.
 */
function ticketsSeen(folder, watched, beatMs, now = Date.now()) {
  let names = []
  try {
    names = readdirSync(folder).filter((name) => name.endsWith('.json')).sort()
  } catch {
    return []
  }
  const seen = []
  for (const name of names) {
    const file = path.join(folder, name)
    const ticket = readLock(file)
    if (!ticket) continue
    const info = ticket.info
    if (info && !pidRuns(info.pid)) {
      removeFile(file)
      continue
    }
    const beat = Date.parse(info?.beat)
    const fresh = info && (Number.isFinite(beat) ? now - beat <= BEAT_STALE_MS : now - Date.parse(info.startedAt) <= TICKET_MAX_AGE_MS)
    if (!fresh) {
      const first = watched.get(file)
      if (first === undefined || first.raw !== ticket.raw) watched.set(file, { raw: ticket.raw, at: performance.now() })
      else if (performance.now() - first.at >= 2 * beatMs) {
        watched.delete(file)
        if (readLock(file)?.raw === ticket.raw) removeFile(file)
        continue
      }
    } else watched.delete(file)
    seen.push({ name, pid: info?.pid ?? null })
  }
  return seen
}

/**
 * A queue ticket as queueOrder reads it, from its file name and its JSON: one place for every reader (this helper, the board's view
 * src/testQueue.mjs). `settles`: a run that gave way to a gate (its ticket's `gaveWay`), which takes no slot while a gate is in the line.
 */
export function orderEntry(name, info) {
  return { name, first: info?.first === true, fair: info?.order === ORDER_MARK, settles: Number.isInteger(info?.gaveWay) && info.gaveWay > 0, beside: besideOf(info) }
}

/** When a ticket came, from its name (`<ms, 15 digits>-<pid>.json`). */
const cameOf = (name) => Number(String(name).slice(0, 15))

/**
 * F39: the queue's order, one pure function for every run: oldest first, a first-class ticket counted as if it came
 * FIRST_LEAD_MS (30 minutes) earlier; the same moment goes by the name. Gives back the tickets in that order.
 * P4 (chat 1's re-check, 2026-11-27): a settling ticket (`settles`, a run that gave way) goes after every first-class ticket in the
 * line, and so after every ticket that goes before one: it takes no slot while a gate is in the line, so a gate that came 30 minutes
 * or more after it would wait on it while it waits on the gate, until the landing's queue bound failed the landing.
 */
export function queueOrder(tickets) {
  // F39, review: an old copy's ordinary ticket (`fair` false) goes after every other ticket, as that copy ranks itself.
  const late = (one) => (one.fair === false && !one.first ? 1 : 0)
  const rank = (one) => cameOf(one.name) - (one.first ? FIRST_LEAD_MS : 0)
  const lastGate = Math.max(-Infinity, ...tickets.filter((one) => one.first).map(rank))
  const behind = (one) => (one.settles === true && !one.first && rank(one) <= lastGate ? 1 : 0)
  const place = (one) => (behind(one) === 1 ? lastGate : rank(one))
  return [...tickets].sort((a, b) => late(a) - late(b) || place(a) - place(b) || behind(a) - behind(b) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
}

/** The tickets that go before `ticketName` in the queue's order (`first` is kept for the callers of before F39: the ticket says it). */
function ticketsAhead(order, ticketName, first) {
  const all = order.some((one) => one.name === ticketName) ? order : [...order, { name: ticketName, first: first === true, fair: true }]
  const sorted = queueOrder(all)
  return sorted.slice(0, sorted.findIndex((one) => one.name === ticketName))
}

/** How many tickets go before `ticketName` in the queue's order. */
export function aheadOf(order, ticketName, first) {
  return ticketsAhead(order, ticketName, first).length
}

/**
 * Away, part 3: how many runs may hold a slot once the run of `ticketName` has started, the one rule of takeTurn and gateWaits:
 * `slots`, or less when the run itself (`own`, its besideOf), a run that holds a slot (`holders`, their locks) or a ticket that goes
 * before it must be alone. With 1 the queue is exactly the one-slot queue, so whoever waits behind such a ticket lets the line drain.
 */
export function limitFor(order, ticketName, first, { slots, own = Infinity, holders = [] }) {
  return Math.min(slots, 1 + own, ...holders.map((one) => 1 + besideOf(one)), ...ticketsAhead(order, ticketName, first).map((one) => 1 + (one.beside ?? Infinity)))
}

/** Two runs in one folder never go at once (a stalled run's sweep ends every process of its folder, and builds share their output). */
export const sameFolder = (a, b) => typeof a === 'string' && typeof b === 'string' && path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase()

/**
 * A ticket of this run in `folder` (the queue, or S3's idle room), named by `at`: `{ name, beat, leave }`. `beat` writes a new beat
 * time into it (F39, review: at every look; one dropped meanwhile, an old beat after a PC sleep, is made again), `leave` removes it
 * while it is still ours.
 */
function ticketIn(folder, at, { label, cwd, first = false, idle = false, gaveWay = null }) {
  mkdirSync(folder, { recursive: true })
  const name = `${String(at).padStart(15, '0')}-${String(process.pid).padStart(8, '0')}.json`
  const file = path.join(folder, name)
  // P4: a run that gave way to a gate carries how often in a row and since when, for whoever reads the queue.
  const gave = gaveWay !== null && gaveWay.times > 0 ? { gaveWay: gaveWay.times, gaveWaySince: gaveWay.since } : {}
  const textOf = (beat) => JSON.stringify({ pid: process.pid, label, cwd, startedAt: new Date(at).toISOString(), ...(first ? { first: true } : {}), ...(idle ? { idle: true } : {}), ...gave, order: ORDER_MARK, lanes: LANES_MARK, beat })
  // P4 follow-up, chat 1's review: the first beat is now, also for a ticket that keeps an older place (HEAVY_RUN_CAME_AT): a beat as
  // old as its gate read as stale, and a look before its next beat removed the ticket. startedAt stays when it came.
  let text = textOf(new Date().toISOString())
  createLock(file, text)
  return {
    name,
    beat() {
      const next = textOf(new Date().toISOString())
      if (rewriteLock(file, text, next)) {
        text = next
        return
      }
      // F39, the re-check: the folder itself may be gone (a clean-up of the temporary folder): made again.
      try {
        if (createLock(file, next)) text = next
      } catch (error) {
        if (error?.code !== 'ENOENT') throw error
        mkdirSync(folder, { recursive: true })
        if (createLock(file, next)) text = next
      }
    },
    // True when the ticket is gone (or no longer ours); false when Windows would not remove it yet (S3, review).
    leave() {
      try {
        if (readFileSync(file, 'utf8') === text) unlinkSync(file)
        return true
      } catch (error) {
        return error?.code === 'ENOENT'
      }
    },
  }
}

/**
 * Waits for a slot and takes it, first come first served. Resolves to the function that gives it back, or to null when
 * `stop` aborted the wait. The poll and say intervals are in `timing`; `slotsNow` says how many may run at once, asked at every look. S3: an `idle` run waits
 * in the idle room until the queue holds no ticket, then takes a free slot at once or goes back to the room.
 */
async function takeTurn({ file, label, cwd, timing, say, stop, slotsNow = () => 1, first = false, idle = false, holdMaxMs = HOLD_MAX_MS, gaveWay = null, mark = '', yields = false }) {
  mkdirSync(path.dirname(file), { recursive: true })
  const queue = `${file}.queue`
  mkdirSync(queue, { recursive: true })
  // HEAVY_RUN_CAME_AT (ms): the moment its ticket says it came. A test's seam (a run that came long before), and land.ps1's (P4 follow-up,
  // B1579, 2026-11-28): a landing's rerun and mod check keep the place of its gate. Never passed on to the command (see below).
  const came = timing.cameAt ?? Date.now()
  // P4: the words of a run that gave way three times or more in a row, in every waiting line.
  const gaveSaid = gaveWay === null ? '' : gaveWayWords(gaveWay.times, gaveWay.since)
  // P4, core review 3: a run that gave way and queues again never waits behind its own ticket of before (Windows may refuse a removal).
  dropOwnTickets(queue)
  dropOwnTickets(idleRoomOf(file))
  dropOwnTickets(settleRoomOf(file))
  // P4 (nit of the core review): after a give-way, no slot until no gate was seen for the settle time (the gaps of a landing).
  const settles = gaveWay !== null && gaveWay.times > 0
  let gateSeenAt = Date.now()
  // S3: an idle run's ticket stays in the room; it is in the queue only for the one look at which it takes its slot.
  // Chat 1's deadlock of 2026-11-28: a settling run's ticket waits in the settle room while it settles, and stands in the queue (same
  // name, same moment) only once it may take a slot; back to the room when a gate comes first (moveTicket, at every look).
  let ticketFolder = idle ? idleRoomOf(file) : settles ? settleRoomOf(file) : queue
  let ticket = ticketIn(ticketFolder, came, { label, cwd, first, idle, gaveWay })
  const moveTicket = (folder) => {
    if (folder === ticketFolder || !ticket.leave()) return
    ticket = ticketIn(folder, came, { label, cwd, first, idle, gaveWay })
    ticketFolder = folder
  }
  let placed = null
  const watched = new Map()
  const watchedTickets = new Map()
  const leave = () => {
    ticket.leave()
    placed?.leave()
  }
  process.on('exit', leave)
  let saidAt = 0
  const nap = async (ms) => {
    try {
      await sleep(ms, undefined, { signal: stop.signal })
    } catch {
      // stopped
    }
  }
  const own = besideOf({ first, label, lanes: LANES_MARK })
  // The line as this run counts it. P4, core review 3: a leftover ticket of this very run never stands ahead of it.
  // Chat 1's review of the settle room: the room's tickets are in this order too (they carry `settles`, so they go after every gate
  // in the line and nothing cycles), so an ordinary run that came later never takes the slot before a run that settles. Old copies
  // never read the room. queueOf drops a room ticket whose process is gone or whose beat is stale.
  const lineOf = (name) => [...queueOf(queue), ...queueOf(settleRoomOf(file))].filter((one) => one.name === name || !one.name.endsWith(ownTicketEnd()))
  /**
   * Away, part 3: whether this run keeps `slot`, which it just made (its lock says `taking`: its ticket's name). With one slot the lock
   * file itself decided who was first; with more, two runs that both saw room can each make a slot of their own. Each makes its
   * lock, then looks, so at least one sees the other. Chat 1's fixed rule, so never both give theirs back: a run that has decided
   * (no `taking`) keeps its slot; of two that still decide, the one the queue's order puts first. So this run gives its slot
   * back when it is not its turn beside the decided runs and the runs ahead of it. A taking run's place comes from its lock, so it
   * counts also when its ticket was dropped meanwhile (a pause of over 5 minutes) and every run sees the same order.
   * It waits for a taking run behind it (or a lock just being written) only when the two may not go together, at most the take wait,
   * then gives its slot back. That ends: takeTurn's look counts a taking lock as a run that holds a slot, under the same limit, so
   * this run, its ticket still in line, makes no slot again until that very lock has decided or is gone (DESIGN.md says why it
   * always is). It also gives up when `slot` is no longer its own: freed while this run was paused, perhaps another's by now.
   */
  const keeps = async (slot, text, name, slotsAtMost) => {
    for (const end = Date.now() + timing.takeWait; !stop.signal.aborted; await nap(TAKE_LOOK_MS)) {
      const mine = readLock(slot)
      if (mine?.raw !== text) return false
      const slots = Math.min(slotsAtMost, slotsNow())
      const decided = []
      const taking = []
      let unread = false
      for (let n = 1, count = slotCountOf(file, slots); n <= count; n += 1) {
        const there = slotPath(file, n) === slot ? null : readLock(slotPath(file, n))
        if (there === null || (there.info && !pidRuns(there.info.pid))) continue
        if (there.info?.pid === process.pid && there.info.label === label && there.info.cwd === cwd) continue
        if (there.info === null) unread = true
        else (typeof there.info.taking === 'string' ? taking : decided).push(there.info)
      }
      const tickets = lineOf(name)
      const order = [...tickets, ...[mine.info, ...taking].filter((one) => !tickets.some((ticket) => ticket.name === one.taking)).map((one) => orderEntry(one.taking, one))]
      const ahead = new Set(ticketsAhead(order, name, first).map((one) => one.name))
      const behind = taking.filter((one) => !ahead.has(one.taking))
      const fits = (holders) => !holders.some((one) => sameFolder(one.cwd, cwd)) && holders.length + ahead.size < limitFor(order, name, first, { slots, own, holders })
      if (taking.some((one) => ahead.has(one.taking) && sameFolder(one.cwd, cwd)) || !fits(decided)) return false
      if (!unread && fits([...decided, ...behind])) return true
      if (Date.now() >= end) return false
    }
    return false
  }
  /** Writes into our lock at `slot` that this run has decided: its new text, or null when the lock is not ours any more or will not be written. */
  const decide = async (slot, text, held) => {
    const now = new Date().toISOString()
    const decided = JSON.stringify({ ...held, startedAt: now, beat: now })
    for (const end = Date.now() + TAKE_DECIDE_MS; ; await sleep(10)) {
      if (rewriteLock(slot, text, decided)) return decided
      const there = readLock(slot)
      if (there === null || (there.raw !== null && there.raw !== text) || Date.now() >= end) return null
    }
  }
  /** Takes the first free slot we can make: the function that gives it back, or null when another run was quicker. */
  const takeFree = async (free, limit, name) => {
    for (const slot of free.filter((n) => n <= limit).map((n) => slotPath(file, n))) {
      const taken = new Date().toISOString()
      // P4: a first-class run's lock says so, so a run that gave way sees a gate that holds the slot too (its settle time).
      const held = { pid: process.pid, label, cwd, since: taken, ...(first ? { first: true } : {}), ...(yields ? { yields: true } : {}), order: ORDER_MARK, lanes: LANES_MARK }
      // F39, review: `startedAt` moves with every beat (old copies judge a lock by it alone); `since` stays.
      // While it decides it also says how often it gave way, which its place in the line goes by (orderEntry).
      let text = JSON.stringify({ ...held, taking: name, ...(gaveWay?.times > 0 ? { gaveWay: gaveWay.times } : {}), startedAt: taken, beat: taken })
      await timing.atTake?.('before', slot)
      if (createLock(slot, text)) {
        await timing.atTake?.('after', slot)
        const kept = await keeps(slot, text, name, limit)
        if (kept) await timing.atTake?.('decide', slot)
        // A run starts only once its own lock says that it has decided: every other run goes by that lock.
        const decided = kept ? await decide(slot, text, held) : null
        if (decided === null) {
          // Only our own text is removed; one Windows would not remove now is this run's own leftover, removed at its next look.
          giveBack(slot, text)
          return null
        }
        text = decided
        // F14: the moment the work begins, for a log of the run (land.ps1 starts the gate's clock here). P4: the caller's mark last.
        say(`one-at-a-time: ${label} runs now (waited ${Math.round((Date.now() - came) / 1000)} s)${mark}`)
        // F39: the beat, while the command runs: only into the lock that is still ours. S3, chat 1's review: after a sleep of the PC
        // (a gap between beats well over the beat) `since` moves on by the time slept, so it says the time awake to every waiter, old
        // copies too (they judge the hold by `since` alone).
        const clockNow = timing.now ?? Date.now
        let lastBeat = clockNow()
        let sinceMs = Date.parse(held.since)
        const beat = setInterval(() => {
          const at = clockNow()
          if (at - lastBeat > sleepGapOf(timing.beat)) sinceMs += at - lastBeat - timing.beat
          lastBeat = at
          const now = new Date(at).toISOString()
          const next = JSON.stringify({ ...held, since: new Date(sinceMs).toISOString(), startedAt: now, beat: now })
          if (rewriteLock(slot, text, next)) text = next
        }, timing.beat)
        beat.unref()
        // P4, core review 1: true once the slot file is gone (or no longer ours), so a give-way can try again until it is.
        return () => {
          clearInterval(beat)
          return giveBack(slot, text)
        }
      }
    }
    return null
  }
  try {
    while (!stop.signal.aborted) {
      const slots = slotsNow()
      const holders = []
      const free = []
      for (let n = 1, count = slotCountOf(file, slots); n <= count; n++) {
        const slot = slotPath(file, n)
        let seen = await holderOf(slot, nap, watched, timing.beat, holdMaxMs)
        // P4, core review 1: a slot file that names this very run while it waits (its process, label and folder) is its own of before (a
        // give-way whose removal a reader held up): it is free, never a holder this run waits for. Removed here; if that fails too, the
        // take tries again. (The process alone is not enough: a test that runs the helper in its own process holds slots as "others".)
        if (seen?.info?.pid === process.pid && seen.info.label === label && seen.info.cwd === cwd) {
          removeFile(slot)
          seen = null
        }
        if (seen) holders.push(seen.info)
        else if (n <= slots) free.push(n)
      }
      ticket.beat()
      // P4: the settle time of a run that gave way: no slot while a gate is in the line, nor for GATE_SETTLE_MS after one was.
      if (settles && gateInLine(file, slots)) gateSeenAt = Date.now()
      const settling = settles && Date.now() - gateSeenAt < (timing.settle ?? GATE_SETTLE_MS)
      if (settles && !idle) moveTicket(settling ? settleRoomOf(file) : queue)
      // Room is our limit less every run that holds a slot, ours or beyond (2026-11-11), and a free slot within the limit.
      const roomOf = (limit) => Math.min(free.filter((n) => n <= limit).length, limit - holders.length)
      const running = () => holders.map((one) => `${one.label} in ${one.cwd} (since ${clock(one.since ?? one.startedAt)})`).join('; ')
      if (idle) {
        // S3, review: a ticket of ours that could not be removed after a look (Windows holds a file just made) goes at the next one.
        if (placed !== null && placed.leave()) placed = null
        // S3: only when no ticket waits in the queue (a gate, a check, an old copy's run) and this run is the oldest in the room; read
        // with the grace of ticketsSeen, so a ticket that only slept still counts. Our own leftover in the queue does not.
        // Chat 1's review of the settle room: a run that settles waits too, so an idle run that came later never goes before it.
        const others = [...ticketsSeen(queue, watchedTickets, timing.beat), ...ticketsSeen(settleRoomOf(file), watchedTickets, timing.beat)].filter((one) => one.pid !== process.pid)
        // P4, core review 3: a leftover room ticket of this very run is never older than itself.
        const oldest = ticketsSeen(idleRoomOf(file), watchedTickets, timing.beat).filter((one) => one.pid !== process.pid || one.name === ticket.name)[0]
        // Away, part 3: an idle PC is one where nothing runs, not one with a free slot: its limit is one, whatever the slots.
        const room = roomOf(1)
        if (!settling && placed === null && room > 0 && others.length === 0 && (oldest === undefined || oldest.name === ticket.name)) {
          placed = ticketIn(queue, Date.now(), { label, cwd })
          // One look in the queue's own order: a run that came a moment before goes first, and this one goes back to the room.
          const giveBackSlot = aheadOf(queueOf(queue), placed.name, false) < room ? await takeFree(free, 1, placed.name) : null
          if (placed.leave()) placed = null
          if (giveBackSlot && placed === null) return giveBackSlot
          if (giveBackSlot) {
            // Our ticket would not go yet: tried again every second while we run, so it holds up nobody after us.
            const leftover = placed
            placed = null
            const retry = setInterval(() => {
              if (leftover.leave()) clearInterval(retry)
            }, 1000)
            retry.unref()
            return () => {
              clearInterval(retry)
              leftover.leave()
              return giveBackSlot()
            }
          }
        }
        if (Date.now() - saidAt >= timing.say) {
          const queued = others.length > 0 ? `, ${others.length} in the queue` : ''
          say(`waiting for ${settling ? 'the gates to settle' : 'an idle PC'} (${running() || 'no run'}${queued})${gaveSaid}`)
          saidAt = Date.now()
        }
        await nap(timing.poll)
        continue
      }
      const order = lineOf(ticket.name)
      // F14: a first-class run (a landing's gate) counts only the first-class tickets before it; an ordinary run counts every ticket
      // before it and every first-class one.
      const ahead = aheadOf(order, ticket.name, first)
      const limit = limitFor(order, ticket.name, first, { slots, own, holders })
      const room = holders.some((one) => sameFolder(one.cwd, cwd)) ? 0 : roomOf(limit)
      // Our turn when fewer runs came before us than there is room (a ticket we cannot read: go by the room).
      if (!settling && room > 0 && ahead < room) {
        const giveBackSlot = await takeFree(free, limit, ticket.name)
        if (giveBackSlot) return giveBackSlot
        await nap(50)
        continue
      }
      if (Date.now() - saidAt >= timing.say) {
        const before = ahead > 0 ? `, ${ahead} ahead of this run` : ''
        say(`waiting for ${settling ? `the gates to settle (${running() || 'no run'})` : running() || 'a free slot'}${before}${gaveSaid}`)
        saidAt = Date.now()
      }
      // P4: a first-class run looks every quarter poll while a run that gives way holds a slot (its lock says `yields`), so it takes
      // the slot it is given within a quarter poll, not a whole one.
      // Away, part 3: a run that only just takes its slot may give it back within the moment.
      await nap(holders.some((one) => typeof one.taking === 'string') ? Math.min(250, timing.poll) : first && holders.some((one) => one.yields === true) ? giveWayLookOf(timing.poll) : timing.poll)
    }
    return null
  } finally {
    leave()
    process.off('exit', leave)
  }
}

function quote(arg) {
  if (/^[\w@+=:,./-]+$/.test(arg)) return arg
  if (process.platform === 'win32') return `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`
  return `'${arg.replace(/'/g, `'\\''`)}'`
}

/** The text the shell gets: one argument is a command line already, more are quoted one by one. */
export function commandLine(command) {
  return command.length === 1 ? command[0] : command.map(quote).join(' ')
}

function stopTree(child, name) {
  try {
    if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
    else child.kill(name)
  } catch {
    // already gone
  }
}

/**
 * S5 of the PC plan (chat 1, 2026-11-26; the person, 2026-11-25: "2 performance cores kept free"): the fence. Before it
 * spawns, the run that holds the slot puts itself on the work cores the board's mode file names (`<lock>.mode.json`,
 * written by the board: src/cpuTopology.mjs) with one awaited PowerShell call on its own pid, and starts the command at
 * the level's priority (below normal in Full, idle in Low). Windows hands both to every process the command starts in
 * turn (the shell, node, git, vitest's workers, a browser and its renderers), so they are born fenced, with no race. A
 * run under another (HEAVY_RUN_HELD) is inside its fence already and never fences again. No mode file, another PC, a
 * failed call: the run goes as before, unfenced, and says why. The command gets HEAVY_RUN_MASK (hex) and HEAVY_RUN_CORES.
 * Efficiency mode (EcoQoS) is a process's own and not handed on, so it is left to the board's re-apply pass (S8).
 * The same lines in both repositories' copies of this helper.
 */
export const FENCE_PRIORITY = { full: 'BelowNormal', low: 'Idle' }
/** How old the mode file's beat may be (the board beats on every CPU pass, every few seconds). */
export const MODE_STALE_MS = 2 * 60 * 1000

/** The mode file beside the lock: `{ level, mask, cores }` for the level (and `away: true` while Away is on, `slots` when it gives them), or `{ why }` when there is none to go by. */
export function readMode(env = process.env, { alive = pidRuns, now = Date.now } = {}) {
  let mode
  try {
    mode = JSON.parse(readFileSync(`${lockPath(env)}.mode.json`, 'utf8'))
  } catch (error) {
    return { why: error?.code === 'ENOENT' ? 'no mode file' : 'the mode file cannot be read' }
  }
  // S4's owner and beat (chat 1's review): a board that is gone, or whose beat is old, leaves no level to go by (a crashed
  // board's Low would else pin every later run to its cores, across restarts). A file without a beat goes by its own age.
  if (Number.isInteger(mode?.pid) && mode.pid > 0 && !alive(mode.pid)) return { why: 'the board that wrote the mode file is gone' }
  const beat = Number.isFinite(mode?.beat) ? mode.beat : (() => { try { return statSync(`${lockPath(env)}.mode.json`).mtimeMs } catch { return 0 } })()
  if (now() - beat > MODE_STALE_MS) return { why: 'the mode file is old (its board beats no more)' }
  const level = mode?.level === 'low' ? 'low' : mode?.level === 'full' ? 'full' : null
  const hex = level === null ? null : mode?.masks?.[level === 'low' ? 'low' : 'work']
  const cores = level === null ? null : mode?.threads?.[level === 'low' ? 'low' : 'work']
  if (level === null || typeof hex !== 'string' || !/^0x[0-9a-f]{1,16}$/i.test(hex) || BigInt(hex) === 0n || !Number.isInteger(cores) || cores < 1) {
    return { why: 'the mode file names no level and mask' }
  }
  // The Away switch: on only in Full, as the board writes it (an object), until its `until` if it has one.
  const away = level === 'full' && typeof mode.away === 'object' && mode.away !== null && !(Number.isFinite(mode.away.until) && mode.away.until <= now())
  return { level, mask: BigInt(hex), cores, ...(away ? { away: true } : {}), ...(typeof mode.slots === 'object' && mode.slots !== null ? { slots: mode.slots } : {}) }
}

/** The PowerShell that sets a process's cores and answers the cores it then has (a decimal number). */
export function fenceScript(pid, mask) {
  return `$p = Get-Process -Id ${Number(pid)} -ErrorAction Stop; $p.ProcessorAffinity = [IntPtr][long]${BigInt.asIntN(64, mask)}; $p.Refresh(); [Console]::Out.WriteLine($p.ProcessorAffinity.ToInt64())`
}

function powershellOut(script) {
  return new Promise((resolve, reject) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], { windowsHide: true, timeout: 30_000 }, (error, stdout, stderr) => {
      if (error) reject(Object.assign(new Error(String(stderr || error.message).trim().split('\n')[0]), { timedOut: error.killed === true }))
      else resolve(stdout)
    })
  })
}

/**
 * Fences this process before its command starts: `{ fenced: true, level, mask, cores, priority }`, or `{ fenced: false, why }`.
 * `run` (a script to its output) and `platform` are given otherwise only by tests.
 */
export async function fenceSelf({ env = process.env, platform = process.platform, pid = process.pid, run = powershellOut, alive = pidRuns, now = Date.now } = {}) {
  if (env.HEAVY_RUN_HELD === '1') return { fenced: false, why: 'inside its run\'s fence' }
  if (platform !== 'win32') return { fenced: false, why: 'not Windows' }
  const mode = readMode(env, { alive, now })
  if (mode.why) return { fenced: false, why: mode.why }
  let said
  try {
    said = String(await run(fenceScript(pid, mode.mask))).trim()
  } catch (error) {
    if (error?.timedOut) return { fenced: false, why: 'the fence call did not answer in time (its cores are unknown)' }
    return { fenced: false, why: `the fence call failed (${error instanceof Error ? error.message : 'unknown'})` }
  }
  if (!/^-?\d+$/.test(said) || BigInt.asUintN(64, BigInt(said)) !== mode.mask) return { fenced: false, why: `the cores did not take (${said || 'no answer'})` }
  return { fenced: true, level: mode.level, mask: mode.mask, cores: mode.cores, priority: FENCE_PRIORITY[mode.level] }
}


/**
 * Runs `start` (which spawns a process) with this process at `priority` (BelowNormal or Idle), then puts this process's
 * own priority back (also when `start` throws): on Windows a new process starts in the class of the one that makes it
 * when that is below normal, and so does everything it starts in turn. It only ever lowers: a process already at that
 * priority or below (a run inside an idle fence) starts its command as it is. Elsewhere, with no priority, or when the
 * system refuses, it only runs `start`. `system` and `platform` are given otherwise only by tests.
 */
export function startAt(priority, start, { system = os, platform = process.platform } = {}) {
  const wanted = priority === null || priority === undefined ? null : system.constants.priority[priority === 'Idle' ? 'PRIORITY_LOW' : 'PRIORITY_BELOW_NORMAL']
  if (platform !== 'win32' || wanted === null || wanted === undefined) return start()
  let was = null
  try {
    was = system.getPriority(0)
    // Node's numbers grow as the priority falls (below normal 10, idle 19).
    if (was >= wanted) was = null
    else system.setPriority(0, wanted)
  } catch {
    was = null // not allowed here: the command starts at this process's own priority
  }
  try {
    return start()
  } finally {
    if (was !== null) {
      try { system.setPriority(0, was) } catch { /* keeps the low class */ }
    }
  }
}

const signalExit = (name) => 128 + (os.constants.signals[name] ?? 0)

/**
 * Runs `command` (an array: one command line, or a program and its arguments) when it is this run's turn, and resolves
 * to its exit code. `signals` is where SIGINT / SIGTERM / SIGHUP come from (the process; the tests give their own).
 */
export async function runOneAtATime({
  label,
  command,
  env = process.env,
  cwd = process.cwd(),
  signals = process,
  say = (line) => process.stderr.write(`${line}\n`),
  // S3: the wall clock the hold cap is checked against at every beat (the tests' seam for a PC sleep).
  now = Date.now,
  // S5: the fence and the start of the command (the tests' seams).
  fence: fenceOf = fenceSelf,
  startWith = startAt,
  // Away, part 3: awaited before ('before') and after ('after') a slot's lock is made, and between its last look and its decision ('decide') (the tests' seam for two runs that take at once).
  atTake = () => {},
}) {
  // S3, review: a first-class run (a landing's gate) never waits for an idle PC, whatever its label.
  const idle = env.HEAVY_RUN_FIRST !== '1' && isIdleRun(label, env)
  const stop = new AbortController()
  let child = null
  let signalled = null
  let forceExit = () => {}
  let giveLockBack = null
  let capped = false
  // S3, review: the cap's timer and watch, stopped on every way out (a run ended by a signal whose command never exited too).
  let quiet = () => {}
  const came = Date.now()
  let began = null
  // Away, part 3: the slots the log names are those when the run took its slot (or now, for one that never did).
  let slotsThen = null
  let code = null
  let fenceSaid = null
  // P4: a background run gives way to a gate while it holds the slot; how often in a row, and since when it came.
  const mayGiveWay = givesWay(label, env)
  const gaveWay = { times: 0, since: new Date(came).toISOString() }
  let givingWay = false
  const mark = markOf(env)
  /** P4: one record in the run log per give-way (core review 4: a run that never finishes still shows in the log). */
  const logGaveWay = () => logRun(env, {
    at: new Date(came).toISOString(), label, cwd, first: false, ...(idle ? { idle: true } : {}), slots: slotsThen ?? slotsOf(env),
    waitedS: Math.round(((began ?? Date.now()) - came) / 1000), ranS: began === null ? 0 : Math.round((Date.now() - began) / 1000),
    exit: null, fence: fenceSaid, stopped: 'gave way to a gate', gaveWay: gaveWay.times,
  })

  const onSignal = (name) => {
    const again = signalled !== null
    signalled = name
    stop.abort()
    if (!child) return
    stopTree(child, name)
    if (again) forceExit()
    else setTimeout(() => forceExit(), STOP_WAIT_MS).unref()
  }
  const onExit = () => giveLockBack?.()
  const listeners = SIGNALS.map((name) => [name, () => onSignal(name)])
  for (const [name, listener] of listeners) signals.on(name, listener)
  process.on('exit', onExit)

  try {
    // P4: one pass per hold; a hold that gave way to a gate waits again where it came from, and its command starts over.
    for (;;) {
      if (env.HEAVY_RUN_HELD !== '1') {
        const timing = { poll: positive(env.HEAVY_RUN_POLL_MS, POLL_MS), say: positive(env.HEAVY_RUN_SAY_MS, SAY_MS), beat: positive(env.HEAVY_RUN_BEAT_MS, BEAT_MS), settle: positive(env.HEAVY_RUN_SETTLE_MS, GATE_SETTLE_MS), cameAt: positive(env.HEAVY_RUN_CAME_AT, undefined), now, atTake, takeWait: positive(env.HEAVY_RUN_TAKE_MS, TAKE_WAIT_MS) }
        giveLockBack = await takeTurn({ file: lockPath(env), label, cwd, timing, say, stop, slotsNow: () => slotsOf(env), first: env.HEAVY_RUN_FIRST === '1', idle, holdMaxMs: positive(env.HEAVY_RUN_MAX_MS, HOLD_MAX_MS), gaveWay: mayGiveWay ? gaveWay : null, mark, yields: mayGiveWay })
        if (!giveLockBack || signalled) {
          code = signalExit(signalled)
          return code
        }
        began = Date.now()
        slotsThen = slotsOf(env)
      }
      // P4, core review 4: a run that gave way GAVE_WAY_SAID times in a row keeps the turn it takes with no gate in the line, so a gate
      // can never starve it; a gate that comes meanwhile waits for it (said here, so the log shows why).
      const keepsTurn = mayGiveWay && gaveWay.times >= GAVE_WAY_SAID && !gateInLine(lockPath(env), slotsOf(env))
      if (keepsTurn) say(`one-at-a-time: ${label} keeps this turn: it gave way to a gate ${gaveWay.times} times in a row, so a gate that comes now waits for it`)
      // S5: the fence, once the slot is ours and before the command starts (a run under another is inside its fence already).
      const fence = await fenceOf({ env })
      // Chat 1's review: a stop signal while the fence was set finds no command yet; it must not start one then.
      if (signalled) {
        code = signalExit(signalled)
        return code
      }
      if (env.HEAVY_RUN_HELD !== '1' && !fence.fenced) say(`one-at-a-time: ${label} runs unfenced: ${fence.why}`)
      const fenceEnv = fence.fenced ? { HEAVY_RUN_MASK: `0x${fence.mask.toString(16).toUpperCase()}`, HEAVY_RUN_CORES: String(fence.cores), HEAVY_RUN_PRIORITY: fence.priority } : {}
      fenceSaid = fence.fenced ? `${fence.level} ${fenceEnv.HEAVY_RUN_MASK} ${fence.priority}` : `unfenced: ${fence.why}`
      // The run that holds the slot, for a log under it (tools/vitest-run-log.mjs leaves its own slot out of the PC's other runs).
      const ownerPid = env.HEAVY_RUN_HELD === '1' && env.HEAVY_RUN_PID ? env.HEAVY_RUN_PID : String(process.pid)
      const exited = new Promise((resolve) => {
        forceExit = () => resolve(signalExit(signalled))
        // P4 (nit of the core review): nor HEAVY_RUN_YIELD or the caller's mark: the runs the command starts are its own. P4 follow-up: nor
        // HEAVY_RUN_CAME_AT (a rerun's tests would queue their own runs at the gate's place, as the 11-27 fence leaked).
        const { HEAVY_RUN_FIRST: _first, HEAVY_RUN_IDLE: _idle, HEAVY_RUN_YIELD: _yield, HEAVY_RUN_MARK: _mark, HEAVY_RUN_CAME_AT: _came, ...plain } = env
        // S5: the fence's priority; a run under another keeps the one it was born with (an idle fence is never lifted).
        const priority = env.HEAVY_RUN_HELD === '1' ? null : fence.fenced ? fence.priority : null
        child = startWith(priority, () => spawn(commandLine(command), { shell: true, stdio: 'inherit', windowsHide: true, cwd, env: { ...plain, ...fenceEnv, HEAVY_RUN_HELD: '1', HEAVY_RUN_PID: ownerPid } }))
        child.on('error', (error) => {
          say(`one-at-a-time: could not start the command: ${error.message}`)
          resolve(127)
        })
        child.on('exit', (code, signal) => resolve(givingWay ? GAVE_WAY : capped ? 124 : signalled ? signalExit(signalled) : (code ?? signalExit(signal))))
        // P4: a gate waits in the line and no slot is free: the whole tree stops and the hold ends as "gave way" once the command
        // has ended (its exit event, within ms of taskkill /T /F); never at the cap, after a stop signal, or in a kept turn. A command that
        // does not end within GIVE_WAY_STOP_MS ends the run instead of starting a second copy (core review, nit).
        if (mayGiveWay && !keepsTurn) {
          const file = lockPath(env)
          const look = setInterval(() => {
            if (givingWay || capped || signalled || !gateWaits(file, slotsOf(env))) return
            givingWay = true
            clearInterval(look)
            stopTree(child, 'SIGTERM')
            setTimeout(() => resolve(NOT_STOPPED), GIVE_WAY_STOP_MS).unref()
          }, giveWayLookOf(positive(env.HEAVY_RUN_POLL_MS, POLL_MS)))
          look.unref()
          const unlook = () => clearInterval(look)
          child.on('exit', unlook)
          child.on('error', unlook)
        }
        // F39, review: no run holds the PC's slot for good (a hung check or build): stopped at the cap, code 124.
        if (env.HEAVY_RUN_HELD !== '1') {
          const maxMs = positive(env.HEAVY_RUN_MAX_MS, HOLD_MAX_MS)
          const beganAt = now()
          const stopAtCap = () => {
            if (capped) return
            capped = true
            say(`one-at-a-time: ${label} ran longer than ${Math.round(maxMs / 60000)} minutes and was stopped`)
            stopTree(child, 'SIGTERM')
            setTimeout(() => resolve(124), STOP_WAIT_MS).unref()
          }
          // S3, chat 1's review: the cap is the hold's time awake, read against the wall clock at every beat; the time the PC slept is no
          // hang and does not count (a gap between two beats well over the beat, sleepGapOf). No timer: on this PC libuv's timers count the
          // time asleep, so a timer stopped a run that spanned a sleep at the moment of waking (124 within seconds of a wake, 11-23 to 11-25).
          const beatMs = positive(env.HEAVY_RUN_BEAT_MS, BEAT_MS)
          let lastTick = beganAt
          let slept = 0
          const watch = setInterval(() => {
            const at = now()
            if (at - lastTick > sleepGapOf(beatMs)) slept += at - lastTick - beatMs
            lastTick = at
            if (at - beganAt - slept > maxMs) stopAtCap()
          }, beatMs)
          watch.unref()
          quiet = () => clearInterval(watch)
          child.on('exit', quiet)
          child.on('error', quiet)
        }
      })
      code = await exited
      if (code === NOT_STOPPED) {
        say(`one-at-a-time: ${label} gave way to a gate, but its command did not end within ${GIVE_WAY_STOP_MS / 1000} s: the run ends here`)
        code = 125
        return code
      }
      if (code !== GAVE_WAY) return code
      // P4: gave way: the slot back at once (core review 1: until its file is gone, a reader may hold it a moment), the line and the
      // log's record, and the next turn awaited where this run came from.
      quiet()
      for (const end = Date.now() + GIVE_BACK_TRIES_MS; giveLockBack?.() === false && Date.now() < end;) await sleep(100)
      giveLockBack = null
      gaveWay.times += 1
      say(gaveWayLine(label, gaveWay.times, gaveWay.since, mark))
      logGaveWay()
      child = null
      capped = false
      givingWay = false
      began = null
      code = null
    }
  } finally {
    if (env.HEAVY_RUN_HELD !== '1') {
      const now = Date.now()
      const waited = (began ?? now) - came
      logRun(env, {
        at: new Date(came).toISOString(), label, cwd, first: env.HEAVY_RUN_FIRST === '1', ...(idle ? { idle: true } : {}), slots: slotsThen ?? slotsOf(env),
        waitedS: Math.round(waited / 1000), ranS: began === null ? 0 : Math.round((now - began) / 1000),
        exit: code, fence: fenceSaid, stopped: began === null ? `before its turn${signalled ? ` (${signalled})` : ''}` : signalled,
        ...(gaveWay.times > 0 ? { gaveWay: gaveWay.times } : {}),
      })
    }
    quiet()
    giveLockBack?.()
    process.off('exit', onExit)
    for (const [name, listener] of listeners) signals.off(name, listener)
  }
}

/** The hand-off holder's label in the queue. */
export const HAND_OFF_LABEL = 'landing (hand-off)'

/**
 * Chat 1's follow-up (the hand-off gap, 2026-11-28): a landing's first-class place in the queue while its gate's slot passes to its
 * reruns. Between the end of the gate's run and the rerun's ticket (0.4-4 s) a waiting run took the free slot about one rerun in ten
 * (13:28:05 a game check; 15:39:07 b1568-after3, which held it 7.5 minutes). land.ps1 starts this at its gate's "runs now", at the
 * gate's launch + 1 ms (`at`): a first-class ticket right behind the reruns (which keep the gate's own moment) and before every ticket
 * the gate was before. It never takes a slot. It beats its ticket, and leaves it (and resolves, with why) when the file `until` is
 * there (land.ps1 writes it after the last rerun and in its finally), when the process `watch` ended, or on a signal.
 * Chat 1's review (the net): also once the landing lock `lock` no longer names `watch` (gone, or another landing's: a PowerShell that
 * died without its tree and whose pid came back would otherwise keep a fresh first-class ticket for good, and the next gate behind
 * it), and at `maxMs` after it began. A lock that cannot be read for a moment (a beat being written) counts as still ours.
 */
/** Whether the landing lock `file` names `pid`: false when it is gone or names another; null when it cannot be read just now. */
export function lockNames(file, pid) {
  let text
  try {
    text = readFileSync(file, 'utf8')
  } catch (error) {
    return error?.code === 'ENOENT' ? false : null
  }
  try {
    return Number(JSON.parse(text)?.pid) === pid
  } catch {
    return null
  }
}
export function holdPlace({ at, watch = null, until = null, lock = null, maxMs = null, label = HAND_OFF_LABEL, cwd = process.cwd(), env = process.env, lookMs = 250, beatMs = BEAT_MS, runs = pidRuns, signals = process, say = (line) => process.stderr.write(`${line}\n`) }) {
  const ticket = ticketIn(`${lockPath(env)}.queue`, at, { label, cwd, first: true })
  say(`one-at-a-time: ${label} holds the landing's place in the queue (${ticket.name})`)
  const began = Date.now()
  return new Promise((resolve) => {
    let beatAt = Date.now()
    let ended = false
    const end = async (why) => {
      if (ended) return
      ended = true
      clearInterval(look)
      for (const name of SIGNALS) signals.off?.(name, onSignal)
      process.off('exit', onExit)
      // Windows may refuse the removal while a reader holds the file: tried again for up to 5 s.
      for (let tries = 0; tries < 50 && !ticket.leave(); tries += 1) await sleep(100)
      say(`one-at-a-time: ${label} leaves the landing's place (${why})`)
      resolve(why)
    }
    const onSignal = () => end('a signal')
    const onExit = () => ticket.leave()
    const look = setInterval(() => {
      if (until !== null && existsSync(until)) return end('the landing let go')
      if (watch !== null && !runs(watch)) return end('the landing ended')
      if (lock !== null && watch !== null && lockNames(lock, watch) === false) return end('the landing lock is not its landing\'s')
      if (maxMs !== null && Date.now() - began >= maxMs) return end(`its cap of ${Math.round(maxMs / 60_000)} min`)
      if (Date.now() - beatAt >= beatMs) {
        ticket.beat()
        beatAt = Date.now()
      }
    }, lookMs)
    for (const name of SIGNALS) signals.on?.(name, onSignal)
    process.on('exit', onExit)
  })
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url) && process.argv[2] === '--hold-place') {
  // node tools/one-at-a-time.mjs --hold-place <ms> [--watch <pid>] [--until <file>] [--lock <landing lock>] [--max-ms <ms>]   (land.ps1's)
  const argv = process.argv.slice(2)
  const after = (flag) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : undefined)
  const at = Number(after('--hold-place'))
  const watch = Number(after('--watch'))
  if (!Number.isInteger(at) || at <= 0) {
    process.stderr.write('Usage: node tools/one-at-a-time.mjs --hold-place <ms> [--watch <pid>] [--until <file>] [--lock <file>] [--max-ms <ms>]\n')
    process.exit(2)
  }
  const maxMs = Number(after('--max-ms'))
  holdPlace({ at, watch: Number.isInteger(watch) && watch > 0 ? watch : null, until: after('--until') ?? null, lock: after('--lock') || null, maxMs: Number.isFinite(maxMs) && maxMs > 0 ? maxMs : null }).then(() => process.exit(0))
} else if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [label, dashes, ...command] = process.argv.slice(2)
  if (!label || dashes !== '--' || command.length === 0) {
    process.stderr.write('Usage: node tools/one-at-a-time.mjs <label> -- <command and its arguments>\n')
    process.exit(2)
  }
  runOneAtATime({ label, command }).then(
    (code) => process.exit(code),
    (error) => {
      process.stderr.write(`one-at-a-time: ${error.stack ?? error}\n`)
      process.exit(1)
    },
  )
}
