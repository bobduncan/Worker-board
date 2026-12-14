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
//   its beat is older than 5 minutes (a reused process id). A lock without a beat (an older copy's) keeps the age rule, now 125
//   minutes, longer than land.ps1's longest gate clock (on 2026-11-21 the 45-minute rule removed a live gate's lock at 12:05
//   and a second gate started beside it; B1791: 20 minutes x src/landing.mjs LOW_FACTOR_MAX on Low, and spare).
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
//   room, or the queue, under the moment it first came, B1772, or its HEAVY_RUN_CAME_AT: right behind the latest waiting gate, before
//   later runs that rank after that gate; runs that waited 30+ minutes before a gate came still go first, F39; never behind its own
//   ticket of before), taking no slot until no gate was seen for a minute (the
//   gaps of a landing); at its next turn its command starts over. A first-class run, and a run under another (HEAVY_RUN_HELD), never
//   gives way. From the third time in a row its lines say how often and since when (its ticket and the log say it too), and its next
//   turn with no gate in the line is its own: a gate that comes then waits. A caller's HEAVY_RUN_MARK ends its "runs now" and
//   "gives way" lines, so a caller tells them from a test's output that quotes such words.
// - B1806 (6 Dec: a go-live's gate would have waited an hour behind a pieces job in such a turn): only give-ways in which the run's pieces
//   job kept no piece count towards a turn of its own, and in such a turn a pieces job is asked to give way between its pieces. The
//   signal and what a gate waits for then: roles/protocol.md, the row "`<lock>.pieces-<pid>-<turn>`".
// - B1901 (11 Dec: B1864's go-live gate waited 21 min behind yield:f163-round, a kept turn with no pieces job): any other command in
//   such a turn gives way too, once a gate has waited KEPT_WAIT_MS (about 5 min) for it. So that it still ends, its next kept turn is
//   whole: a gate that comes in that one waits for the whole run (at worst up to the 120-minute cap).
// - F168 P4 (12 Dec, chat 2): a pieces job asked to give way in such a turn whose piece still runs KEPT_WAIT_MS after a gate began to wait
//   is stopped too, unless the gate could not start anyway; the rule and its limits: roles/protocol.md, the row "`<lock>.pieces-<pid>-<turn>`".
// - F168 P1 (12 Dec, chat 2; B1643's gate waited 23 min behind a worktree's own copy from before B1901): real queue runs use the main
//   checkout's copy. A worktree's copy started as `<label> -- <command>` on the PC's default lock (no HEAVY_RUN_LOCK), that is no gate
//   (HEAVY_RUN_FIRST: land.ps1 checks out the head in its gate worktree, and a gate, its reruns, the daily run and the hold-place holder run
//   that branch's own copy there) and no run under another (HEAVY_RUN_HELD), and whose lock folder is the temp folder, imports the main checkout's copy
//   and runs its `cli` in this same process, so a stop by command line or TaskStop reaches the lock holder. HEAVY_RUN_OWN_COPY=1 keeps its
//   own copy (a branch trying queue rules on the real lock) and says so; a main checkout's copy from before this rule (no cli), or one that
//   cannot be loaded, leaves its own copy to run, with a line why. `cli` refuses an unknown argument and never reads a flag as a value.
// - Ticket order (2026-11-30, chat 1; B1582's refused go-live: a run that came later went before one that settles). A run that moves
//   between the queue and the settle room makes its new ticket first, then removes the old one; a ticket is written beside its folder
//   (`<lock>.new`) and renamed into place, so it appears whole; and one reader (ticketsIn, also the board's view) reads queue, room,
//   queue and gives each ticket once. A ticket that cannot be read keeps its place until its run has ended (the process its name
//   says) or it was not written for 5 minutes.
// - Test-slots (2026-11-30, the person's wish; chat 1's plan): as many runs go at once as the mode file of the PC's first board says
//   (slotsOf; its setting `testSlots`), read again at every look; Low, or no good mode file, is one, and HEAVY_RUN_SLOTS counts only on a
//   lock of a test's own. One rule (mayStart) decides every start. A run that must be alone (besideOf: a gate and what belongs to it, a
//   measurement, an old copy's run without `lanes: 2`) starts only when nothing runs, nothing starts beside it, and while it waits in
//   the queue only the runs the order puts before it start. Two runs of one checkout, or of the same work
//   outside one (workOf), never go at once, and an idle run still waits
//   until nothing runs. A run makes its slot's lock with `taking`, looks again, and starts only once its lock says it decided.
// - F120 (2026-12-01): started itself or only imported (startedDirectly): the real paths of argv[1] and of this file (in lowercase on
//   Windows) match: started. They differ, or argv[1] is not found, while `import.meta.main` is true: an error. Otherwise: an import.
//   A path that cannot be read otherwise, or this file's own that is not found: an import when `import.meta.main` is false (an import
//   never ends the program that imports it, such as the live board), else an error. Never a start that ends with 0 and starts nothing.
// - F125 (2026-12-01): the command gets no variable that names a git repository (GIT_PLACE): a git in it would work there.
// - F165 (chat 1, 2026-12-11; at 10:22 f163-round held slot 1, yield:b1884-measure was first in line, and slot 2 stood empty about an
//   hour while four yield: runs waited behind it): no slot idles behind a measurement, and the measurement still runs alone. A run may
//   take a free slot ahead of its turn, as a backfill (mayBackfill, its lock says `backfill`), only when it gives way (givesWay), is not
//   idle or first-class and need not be alone itself; every ticket before it is a measurement of this copy (lanes 2, not first-class: never
//   behind an old copy's ticket, an unread one or a gate); no gate is in the line; at least one holder is no backfill (the PC is never left
//   to backfills); and there is room under the slots, backfills counted, with the sameWork rule as ever. mayStart is unchanged: it counts
//   a backfill as any holder, so a measurement never starts beside one. A backfill gives way through P4's path (its whole tree stopped,
//   the slot given back, its command started over; a pieces job keeps its pieces) as soon as a run that must be alone waits and only
//   backfills hold a slot (aloneWaits), in a kept turn too. Chat 1's conditions: (1) the slot goes back only once every process the
//   stop named has ended (or the run ends, NOT_STOPPED), so the measurement starts after the whole tree; (2) such a give-way counts
//   toward no turn of its own and starts no settle time, and the run queues again under the moment it first came: right behind the
//   measurement, before every run that came after it. Old copies see only a held slot. A backfill's give-way to a gate counts in gaveWay
//   (settle room, words) but not toward its turn of its own (bare): a run that only started ahead of its turn earns no B1806 kept turn
//   (chat 1's core review). A backfill in a kept turn still gives way to the run that must be alone before it.
// - B1920 (2026-12-12): ONE FILE, TWO PLACES. The game holds a byte copy of this file (its tools/sync-queue.mjs writes it, a game test fails when
//   they differ), so a board step that changes it owes the game's sync, and it imports only node: modules (a test holds it). Two rules of the
//   game's own are here behind switches (the environment, else tools/one-at-a-time.switches.json, which the game has and the board does not), off for the board: HEAVY_RUN_STRIP_FENCE=1 (a run of its own never passes on a fence it
//   did not set: FENCE_ENV) and HEAVY_RUN_LOW_START=1 (an unfenced run starts its command at below normal).

import { execFile, spawn, spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, statSync, mkdirSync, openSync, closeSync, readFileSync, readdirSync, realpathSync, renameSync, unlinkSync, writeFileSync, writeSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'

export const LOCK_NAME = 'one-heavy-run.lock'
/** F125: the variables that say which repository git works on. The board's src/gitEnv.mjs has the same list, and says why; a test there compares them. */
export const GIT_PLACE = [
  'GIT_DIR', 'GIT_WORK_TREE', 'GIT_IMPLICIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE', 'GIT_PREFIX', 'GIT_NAMESPACE',
  'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_SHALLOW_FILE', 'GIT_GRAFT_FILE', 'GIT_NO_REPLACE_OBJECTS', 'GIT_REPLACE_REF_BASE',
  'GIT_CONFIG', 'GIT_CONFIG_PARAMETERS', 'GIT_CONFIG_COUNT',
]
/** Whether `name` is one of them, in any letter case, or a setting GIT_CONFIG_COUNT counts. */
export const isGitPlace = (name) => GIT_PLACE.includes(name.toUpperCase()) || /^GIT_CONFIG_(?:KEY|VALUE)_\d+$/i.test(name)
/**
 * F39: the age rule for a lock without a beat (an older copy's): longer than land.ps1's longest gate clock. B1791: that is the main
 * run's on Low, gateMinutes (20) x src/landing.mjs LOW_FACTOR_MAX (6), and 5 minutes to spare; under the hold cap's 130 (HOLD_MAX_MS
 * and HOLD_MARGIN_MS, which whyStale asks first and which would end such a lock anyway).
 */
export const MAX_AGE_MS = 125 * 60 * 1000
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
/** Ticket order (2026-11-30): the one pause before a run reads its unread tickets again (Windows' timer makes it about 15 ms). */
const TICKET_READ_PAUSE_MS = 2
/** Ticket order: how soon a run looks again while its own ticket is not in its place. */
const NO_TICKET_LOOK_MS = 50
/** Test-slots: how long a run that just made its slot waits for one behind it that is still deciding, and how often it looks. */
const TAKE_WAIT_MS = 5000
const TAKE_LOOK_MS = 20
/** Test-slots: how long a run tries to write into its lock that it has decided (a reader may hold the file open a moment). */
const TAKE_DECIDE_MS = 1000
/** Ticket order: how long a run's ticket stays in the settle room after its queue ticket is made, for copies that read each folder once. */
export const MOVE_LINGER_MS = 1000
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

/**
 * The folder of this PC's lock: HEAVY_RUN_LOCK_DIR, else the temp folder. S12: tools/test.mjs gives the files it runs their own
 * TMP/TEMP (the project's .heavy folder) and this PC's temp as HEAVY_RUN_LOCK_DIR, so a test or a nested run still meets the real lock.
 */
export const lockDirOf = (env = process.env) => env.HEAVY_RUN_LOCK_DIR || os.tmpdir()

/** The lock file of this PC. */
export function lockPath(env = process.env) {
  return env.HEAVY_RUN_LOCK || path.join(lockDirOf(env), LOCK_NAME)
}

/** How many heavy runs may go at once when nothing says more. */
export const DEFAULT_SLOTS = 1
/**
 * Test-slots (the person, 2026-11-30: "2-3 tests at once if you meassure that it wont lag and that its not the case in low mode"): the
 * slots now, read again at every look. Only the mode file of a live board with a fresh beat allows more than one (readMode): in Full
 * its `slots.full` (the board's setting `testSlots`, the one place of the number). Low, no file, one that is old or cannot be read, and one
 * without a right number: one. HEAVY_RUN_SLOTS counts only on a lock of a test's own, never on this PC's real one.
 */
export function slotsOf(env = process.env, seams = {}) {
  const number = Math.floor(Number(env.HEAVY_RUN_SLOTS))
  if (number >= 1 && Number.isFinite(number) && !isRealLock(env)) return number
  const mode = readMode(env, seams)
  return mode.level === 'full' && Number.isInteger(mode.slots?.full) && mode.slots.full >= 1 ? mode.slots.full : DEFAULT_SLOTS
}
/** Whether `env` names this PC's real lock (by default, or written out). */
function isRealLock(env) {
  const plain = (file) => path.resolve(file).toLowerCase()
  return plain(lockPath(env)) === plain(path.join(lockDirOf(env), LOCK_NAME))
}

/** The mark of a ticket and a lock of a copy that knows the rules below; one without it is an old copy's (1: away-slots, never live). */
export const LANES_MARK = 2
/**
 * F168: the rules mark, in one place. A holder's lock and a run-log line of this copy carry it (`rules`) with the copy's own path
 * (`script`), so a waiter tells a holder run by an older copy (no mark, or a lower one: a worktree's or the game's copy from before these
 * rules) and says so in its "waiting for" line (2026-12-12: B1643's gate waited 23 minutes behind a worktree's copy from before B1901's
 * bound). 1: B1901's bound of a kept turn (KEPT_WAIT_MS). 2: F168 P4, the bound of a pieces job's running piece after the ask. Raise it with
 * every change of the rules a holder plays by.
 */
export const RULES_MARK = 2
/** F168: this copy's own path, which its locks and run-log lines name. */
const SCRIPT = fileURLToPath(import.meta.url)
/** A label without its leading `yield:` and `idle:`. */
const plainLabel = (label) => String(label ?? '').replace(/^(?:(?:yield|idle):)+/i, '')
/**
 * Chat 1, 2026-11-30: how many runs may go beside a landing's gate (and its reruns alone, its mod check and the hand-off holder's
 * place). 0: refused go-lives are the person's first question, and load from other runs is suspected, not proven; so a gate is as
 * quiet as with one slot. Raise it only once the measurement shows that gates can take the load (then also look at gateWaits,
 * which counts the hand-off holder's ticket as a waiting gate).
 * B1772: and first make a run that gave way settle only while a gate waits for a slot (gateWaits, not gateInLine, in takeTurn).
 */
export const RUNS_BESIDE_GATE = 0
/** Labels (plainLabel) of runs that measure: their numbers prove nothing beside another run. (The big suite, slow tier, draw and trial jobs are none.) */
export const MEASURE_LABEL = /^(?:perf-|b\d+-measure\d*$|measure)/i
/**
 * The one check "this run must be alone": how many runs may go beside the run of a lock or a ticket. A gate and a measurement: none.
 * So for an old copy's: its ticket starts only when nothing runs (slots that always refill would keep it waiting for good), and its
 * lock may be a gate's without saying so (copies from before P4). So for one that cannot be read.
 */
export function besideOf(info) {
  if (info?.lanes !== LANES_MARK) return 0 // ends with the game's copy of this change, and main merged into the open worktrees
  if (info.first === true) return RUNS_BESIDE_GATE
  return MEASURE_LABEL.test(plainLabel(info.label)) ? 0 : Infinity
}

/** The checkout or worktree a folder lies in (the nearest folder up with a .git), as one spelling, or null. */
export function checkoutOf(cwd) {
  if (typeof cwd !== 'string' || cwd === '') return null
  for (let at = path.resolve(cwd); ; at = path.dirname(at)) {
    if (existsSync(path.join(at, '.git'))) return at.toLowerCase()
    if (at === path.dirname(at)) return null
  }
}

/**
 * The step a label names (the first one), as `b1629`, or null: check-b1629, yield:b1629-mutant1 and b1629-r2, not b16290. The board's
 * rule is namesStep (src/work/stepNames.mjs); this file is also copied alone, so it has its own: a test says that both agree.
 */
export function stepInLabel(label) {
  return /(?:^|[^a-z0-9])(b\d+)/i.exec(String(label ?? ''))?.[1].toLowerCase() ?? null
}

/**
 * What a run works on, from its folder and label; null without a folder. Two runs of the same work never go at once: runs of one
 * worktree share its node_modules link and build output, and a stalled run's sweep (the board's tools/test.mjs) ends every process of
 * its folder. In a checkout it is the checkout alone, whatever the label. Elsewhere (many runs start in the project folder) it is the
 * folder and the step its label names (stepInLabel), or else the label's first part, up to the first `-` (yield:ticket-side is
 * ticket). It cannot see jobs for other work, by their labels, that work in the same worktree from outside it.
 */
export function workOf({ cwd, label } = {}) {
  if (typeof cwd !== 'string' || cwd === '') return null
  const part = stepInLabel(label) ?? plainLabel(label).split('-')[0].toLowerCase()
  return checkoutOf(cwd) ?? `${path.resolve(cwd).toLowerCase()}|${part}`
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
/**
 * P4: from this many give-ways in a row a run's lines say how often and since when, and its next turn without a gate in line is its own.
 * B1806: only give-ways in which its job kept no piece count towards that turn (piecesOf).
 */
export const GAVE_WAY_SAID = 3
/**
 * B1806: the queue's side of the signal with a pieces job (roles/protocol.md, the row "`<lock>.pieces-<pid>-<turn>`"): the file it names in
 * HEAVY_RUN_PIECES for the command of a run that gives way, new for each turn, beside the lock (a test's lock has its own). In a kept turn it
 * makes `<file>.give-way` while a gate waits; it removes both when the turn ends.
 */
export const piecesFileOf = (file, turn, pid = process.pid) => `${file}.pieces-${pid}-${turn}`
/** B1901: how long a gate waits behind a kept turn of a run that is no pieces job before that run gives way (HEAVY_RUN_KEPT_MS: tests). */
export const KEPT_WAIT_MS = 5 * 60 * 1000
/** F168 (chat 1): what a run owed a whole turn is told, on its ticket and in its whole turn's line: a gate then waits for its whole run. */
export const PIECES_HINT = 'make it a pieces job (tools/pieces.mjs), so a gate never waits for its whole run'
/** B1806: the exit code of a pieces job that gave way as asked (tools/pieces.mjs's GAVE_WAY_CODE; a test says that both agree). */
export const PIECES_GAVE_WAY_CODE = 75
/** B1806: what the job said in its signal file: whether it took it, how many results it kept in this turn, and whether it gave way itself. */
export function piecesOf(file) {
  let lines = null
  try {
    lines = readFileSync(file, 'utf8').split(/\r?\n/)
  } catch {
    // no pieces job, or none that took the file
  }
  return { taken: lines !== null, kept: (lines ?? []).filter((line) => line.startsWith('kept ')).length, gaveWay: (lines ?? []).includes('gave way') }
}
/**
 * P4, core review (nit): after a give-way a run takes no slot until no gate was seen for this long (waiting in the queue or holding a
 * slot), so it does not start in the second between a landing's gate and its reruns only to be stopped again.
 */
export const GATE_SETTLE_MS = 60 * 1000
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
  } catch (error) {
    return error.code !== 'ESRCH'
  }
  return !uncollected(pid)
}

/**
 * Linux: a process that has ended but was not collected yet (state Z in /proc). Signals still reach it, so it looked as if it ran;
 * one whose parent is gone waits for the system's first process, which in a cloud container may never collect it.
 */
function uncollected(pid) {
  if (process.platform !== 'linux') return false
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8')
    return stat[stat.lastIndexOf(')') + 2] === 'Z'
  } catch {
    return false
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
  if (now - Date.parse(info.startedAt) > MAX_AGE_MS) return `it is older than ${MAX_AGE_MS / 60000} minutes and does not beat`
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
  return { raw, info: runInfo(raw) }
}

/** What the text of a lock or a ticket says, or null when it is none. */
function runInfo(raw) {
  try {
    const info = JSON.parse(raw)
    if (Number.isInteger(info?.pid) && info.pid > 0 && Number.isFinite(Date.parse(info.startedAt))) return info
  } catch {
    // not JSON: stale
  }
  return null
}

const standStill = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)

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
    // A reader may hold the lock: nothing stays beside it (chat 1's review: three .beat files in the live queue).
    removeFile(`${file}.${process.pid}.beat`)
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
/** F168: the words for a holder run by an older copy of the queue (its lock has no rules mark, or a lower one); '' for one of these rules. */
const olderCopyOf = (info) =>
  Number.isInteger(info?.rules) && info.rules >= RULES_MARK ? '' : `; an older copy of the queue: rules mark ${Number.isInteger(info?.rules) ? info.rules : 'none'}, this copy's ${RULES_MARK}`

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

/** Ticket order: the folder beside the lock where a ticket is written before it is renamed into its place; nobody reads it as tickets. */
export function newTicketsOf(file) {
  return `${file}.new`
}

/**
 * Ticket order (2026-11-30, chat 1): the folders of the line, in the order every reader reads them. A run that gave way moves between the
 * queue and the settle room. It makes its new ticket before it removes the old one, so a ticket that is missing from both
 * the queue and the room as they were read had moved into the queue meanwhile: the second read of the queue finds it.
 */
export const lineFolders = (file) => [`${file}.queue`, settleRoomOf(file), `${file}.queue`]

/**
 * Ticket order: the one reader of tickets, for this helper and the board's view (src/testQueue.mjs). Reads `folders` one after the
 * other and gives every ticket once, oldest first: `{ name, info, copies }`. `copies` has a `{ file, raw, info }` for each folder
 * that holds it, and `info` is the first that can be read (null: none can). With `pause` (a run's look) the files that could not be
 * read, or were gone after they were listed, are read once more after one pause for all of them; the board's view never
 * pauses. It removes nothing. `read` and `list` are the board's and the tests' seams.
 */
export function ticketsIn(folders, { read = readFileSync, list = readdirSync, pause = false } = {}) {
  const copies = new Map()
  const look = (file) => {
    try {
      const raw = read(file, 'utf8')
      copies.set(file, { file, raw, info: runInfo(raw) })
    } catch (error) {
      copies.set(file, error?.code === 'ENOENT' ? null : { file, raw: null, info: null })
    }
  }
  for (const folder of folders) {
    try {
      for (const name of list(folder)) if (name.endsWith('.json') && !copies.get(path.join(folder, name))?.info) look(path.join(folder, name))
    } catch {
      // no such folder
    }
  }
  const unread = [...copies].filter(([, copy]) => !copy?.info).map(([file]) => file)
  if (pause && unread.length > 0) {
    standStill(TICKET_READ_PAUSE_MS)
    unread.forEach(look)
  }
  const found = new Map()
  for (const copy of copies.values()) if (copy) found.set(path.basename(copy.file), [...(found.get(path.basename(copy.file)) ?? []), copy])
  return [...found].sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([name, all]) => ({ name, info: all.find((copy) => copy.info)?.info ?? null, copies: all }))
}

/** The process a ticket's name says it is of (`<ms>-<pid, 8 digits>.json`), or null. */
const pidOfTicket = (name) => Number(/-(\d{8})\.json$/.exec(name)?.[1] ?? 0) || null

/** Whether the process of a ticket has ended: by what it says, or by its name when it cannot be read. */
const ticketEnded = (name, info) => {
  const pid = info?.pid ?? pidOfTicket(name)
  return pid !== null && !pidRuns(pid)
}

/**
 * Whether a ticket's copy is over: its process is gone, its beat is older than 5 minutes (an old copy's without a beat: older than
 * 3 hours), or it cannot be read and its file was not written for 5 minutes (its run writes it at every look).
 */
function ticketOver(name, { file, info }, now) {
  if (ticketEnded(name, info)) return true
  if (!info) {
    try {
      return now - statSync(file).mtimeMs > BEAT_STALE_MS
    } catch {
      return false
    }
  }
  const beat = Date.parse(info.beat)
  return Number.isFinite(beat) ? now - beat > BEAT_STALE_MS : now - Date.parse(info.startedAt) > TICKET_MAX_AGE_MS
}

/** Whether a ticket's copy stands. One that is over (ticketOver) is removed, unless its run has written it since it was read. */
export function copyStands(name, copy, now = Date.now()) {
  if (!ticketOver(name, copy, now)) return true
  const again = readLock(copy.file)
  if (again !== null && again.raw !== copy.raw && !ticketEnded(name, copy.info)) return true
  if (again !== null) removeFile(copy.file)
  return false
}

/**
 * The live tickets of `folders` as queueOrder reads them (orderEntry), without the copies that are over (copyStands). Ticket order:
 * one that only cannot be read is never removed for that; its run keeps its place (orderEntry's `unknown`).
 */
function queueOf(folders, now = Date.now()) {
  const live = []
  for (const { name, copies } of ticketsIn(folders, { pause: true })) {
    const standing = copies.filter((copy) => copyStands(name, copy, now))
    if (standing.length > 0) live.push(orderEntry(name, standing.find((copy) => copy.info)?.info ?? null))
  }
  return live
}

/**
 * Ticket order: the line as the run of `mine` (its own orderEntry) counts it, its own place always in it as the run itself knows it.
 * P4, core review 3: a leftover ticket of this very run never stands ahead of it.
 * Chat 1's review of the settle room: the room's tickets are in this order too (they carry `settles`, so they go after every gate
 * in the line and nothing cycles), so an ordinary run that came later never takes the slot before a run that settles. Copies from
 * before the room never read it.
 */
function lineOf(file, mine) {
  return [...queueOf(lineFolders(file)).filter((one) => one.name !== mine.name && !one.name.endsWith(ownTicketEnd())), mine]
}

/**
 * P4: whether a run that holds a slot must give way now: a first-class ticket waits in the queue (a landing's gate or its rerun, of
 * any copy), also behind older ordinary tickets that go first in the queue's order, and no slot of `slots` is free. Chat 1,
 * 2026-11-27, in place of core review 2's "only when the gate is next": a gate waited 50 minutes behind a yield run that kept its
 * slot for one ordinary run ahead of the gate; stopping a background run costs its restart, keeping it costs the gate the whole run.
 */
export function gateWaits(file, slots = 1) {
  const order = queueOf([`${file}.queue`])
  // Test-slots: a gate has no room by takeTurn's own rule (mayStart), counting every held slot, also one beyond `slots`.
  let held = 0
  for (let n = 1, count = slotCountOf(file, slots); n <= count; n += 1) if (existsSync(slotPath(file, n))) held += 1
  return order.some((one) => one.first && !one.unknown && held >= Math.min(slots, 1 + one.beside))
}

/**
 * F168 P4: whether a pieces job's piece is stopped for a gate (the cut): a gate waits (gateWaits' rule: a first-class ticket, and no room for
 * it while every slot that is there counts), and (chat 1's review 4) it finds room once the runs that give way have: only the slots of
 * runs that do not give way stay held (a lock without `yields`, or one that cannot be read; never this run's own, nor one whose process is
 * gone). Beside a run that holds on, a cut would throw the piece away and the gate still could not start. One check for both, so the cut
 * has one condition.
 */
export function cutHelps(file, slots = 1, pid = process.pid) {
  let held = 0
  let holding = 0
  for (let n = 1, count = slotCountOf(file, slots); n <= count; n += 1) {
    const lock = readLock(slotPath(file, n))
    if (lock === null) continue
    held += 1
    if (lock.info && (lock.info.pid === pid || !pidRuns(lock.info.pid))) continue
    if (lock.info?.yields !== true) holding += 1
  }
  return queueOf([`${file}.queue`]).some((one) => {
    const need = Math.min(slots, 1 + one.beside)
    return one.first && !one.unknown && held >= need && holding < need
  })
}

/**
 * F165: whether a backfill must give way now: a ticket of a run that must be alone (besideOf 0, read) waits in the queue, and every live
 * holder of a slot, of any number, is a backfill (its lock says `backfill`). A lock that cannot be read is no backfill; one whose process is
 * gone counts for nothing.
 */
export function aloneWaits(file, slots = 1) {
  if (!queueOf([`${file}.queue`]).some((one) => !one.unknown && one.beside === 0)) return false
  let held = 0
  for (let n = 1, count = slotCountOf(file, slots); n <= count; n += 1) {
    const lock = readLock(slotPath(file, n))
    if (lock === null || (lock.info && !pidRuns(lock.info.pid))) continue
    if (lock.info?.backfill !== true) return false
    held += 1
  }
  return held > 0
}

/** P4: whether a gate is in the line at all: a first-class ticket waits, or a first-class run of this copy holds a slot (its lock says so). */
export function gateInLine(file, slots = 1) {
  if (queueOf([`${file}.queue`]).some((one) => one.first && !one.unknown)) return true
  for (let n = 1, count = slotCountOf(file, slots); n <= count; n += 1) if (readLock(slotPath(file, n))?.info?.first === true) return true
  return false
}

/** Ticket order: removes what ended processes left of a ticket or a beat they were writing (`....<pid>[-<n>].new` or `.beat`). */
function dropDeadWrites(file) {
  for (const folder of [newTicketsOf(file), `${file}.queue`, idleRoomOf(file), settleRoomOf(file)]) {
    let names = []
    try {
      names = readdirSync(folder)
    } catch {
      continue
    }
    for (const name of names) {
      const pid = Number(/\.(\d+)(?:-\d+)?\.(?:new|beat)$/.exec(name)?.[1] ?? 0)
      if (pid > 0 && !pidRuns(pid)) removeFile(path.join(folder, name))
    }
  }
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
 * would. A ticket whose process is gone is removed at once (by its name when it cannot be read). So after a sleep no idle run takes
 * the slot before a gate or check that waited, nor before an older idle run.
 */
function ticketsSeen(folders, watched, beatMs, now = Date.now()) {
  const seen = []
  for (const { name, info: said, copies } of ticketsIn(folders, { pause: true })) {
    const standing = copies.filter(({ file, raw, info }) => {
      if (ticketEnded(name, info)) {
        removeFile(file)
        return false
      }
      const beat = Date.parse(info?.beat)
      const fresh = info && (Number.isFinite(beat) ? now - beat <= BEAT_STALE_MS : now - Date.parse(info.startedAt) <= TICKET_MAX_AGE_MS)
      if (fresh) {
        watched.delete(file)
        return true
      }
      const first = watched.get(file)
      if (first === undefined || first.raw !== raw) watched.set(file, { raw, at: performance.now() })
      else if (performance.now() - first.at >= 2 * beatMs) {
        watched.delete(file)
        if (readLock(file)?.raw === raw) removeFile(file)
        return false
      }
      return true
    })
    if (standing.length > 0) seen.push({ name, pid: said?.pid ?? pidOfTicket(name) })
  }
  return seen
}

/**
 * A queue ticket as queueOrder reads it, from its file name and its JSON: one place for every reader (this helper, the board's view
 * src/testQueue.mjs). `settles`: a run that gave way to a gate (its ticket's `gaveWay`), which takes no slot while a gate is in the line.
 * Ticket order: a ticket that cannot be read now (`info` null) is `unknown`. It may be a gate's or not, so linesOf gives it both ways;
 * it stops no yield run and settles nobody (gateWaits, gateInLine).
 */
export function orderEntry(name, info) {
  if (!info) return { name, first: true, fair: true, settles: false, unknown: true, beside: 0 }
  // F165: `measure`, only on a measurement of this copy (lanes 2, not first-class): the one ticket a backfill may go ahead of (mayBackfill).
  return { name, first: info?.first === true, fair: info?.order === ORDER_MARK, settles: Number.isInteger(info?.gaveWay) && info.gaveWay > 0, beside: besideOf(info), ...(isMeasure(info) ? { measure: true } : {}) }
}
/** F165: whether a lock or a ticket is a measurement of this copy: lanes 2, not first-class, a MEASURE_LABEL label. */
const isMeasure = (info) => info?.lanes === LANES_MARK && info.first !== true && MEASURE_LABEL.test(plainLabel(info.label))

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

/**
 * The lines a run must go by when some tickets in it are unread (`unknown`): each may be a gate's or not. A run starts only when it
 * may in every one of them, so an unread ticket only ever makes it wait longer.
 * Only the LATEST gate moves a settling run back, so n + 1 lines stand for every mix of n: for each number of the unread tickets,
 * oldest first, those as gates and the later ones as ordinary. (An older one as a gate too comes earlier itself and moves no other;
 * one that settles, or an old copy's, only comes later than an ordinary one.) test/aheadOfMixes.test.mjs compares with every mix.
 */
export function linesOf(order) {
  const unknown = order.filter((one) => one.unknown).sort((a, b) => (a.name < b.name ? -1 : 1))
  return Array.from({ length: unknown.length + 1 }, (_, gates) => {
    const asGate = new Set(unknown.slice(0, gates))
    return order.map((one) => (one.unknown ? { ...one, first: asGate.has(one) } : one))
  })
}

/** The tickets before `ticketName` in one line (`first` is kept for the callers of before F39: the ticket says it). */
function ticketsAhead(line, ticketName, first) {
  const sorted = queueOrder(line.some((one) => one.name === ticketName) ? line : [...line, { name: ticketName, first: first === true, fair: true }])
  return sorted.slice(0, sorted.findIndex((one) => one.name === ticketName))
}

/** How many tickets go before `ticketName` in the queue's order: the most in any line of linesOf. */
export function aheadOf(order, ticketName, first) {
  return Math.max(...linesOf(order).map((line) => ticketsAhead(line, ticketName, first).length))
}

/**
 * Test-slots, the one rule: whether the run of `ticketName` may start beside `holders` (the locks of the runs that hold a slot), in every
 * line of linesOf. The limit is how many may hold a slot once it has started: `slots`, or less when the run itself (`own`, its
 * besideOf), a holder or a ticket before it must be alone; it starts when fewer tickets go before it than there is room under that
 * limit. With a limit of one this is exactly the one-slot queue, so whoever waits behind such a ticket lets the line drain.
 */
export function mayStart(order, ticketName, first, { slots, own = Infinity, holders = [] }) {
  return linesOf(order).every((line) => {
    const ahead = ticketsAhead(line, ticketName, first)
    const limit = Math.min(slots, 1 + own, ...holders.map((one) => 1 + besideOf(one)), ...ahead.map((one) => 1 + (one.beside ?? Infinity)))
    return ahead.length < limit - holders.length
  })
}

/**
 * F165 (chat 1, 2026-12-11), the backfill start: whether the run of `ticketName`, which mayStart holds back, may take a free slot ahead of
 * its turn. Only a run that gives way (`yields`), is not idle, not first-class and need not be alone itself (`own`, its besideOf, over 0);
 * only when every ticket before it, in every line of linesOf, is a measurement of this copy (orderEntry's `measure`), and there is one;
 * never with a gate or an unread ticket in the line, or a gate holding a slot (gateInLine, as the order and the holders show it); only
 * beside at least one holder that is no backfill (the PC is never left to backfills alone), and only while there is room under `slots`
 * and every holder's besideOf, counting the backfills that hold a slot. The sameWork rule is takeTurn's, as for mayStart.
 */
export function mayBackfill(order, ticketName, { slots, own = Infinity, holders = [], yields = false, idle = false, first = false }) {
  if (!yields || idle || first || !(own > 0)) return false
  if (!holders.some((one) => one?.backfill !== true)) return false
  if (order.some((one) => one.first || one.unknown) || holders.some((one) => one?.first === true)) return false
  const limit = Math.min(slots, 1 + own, ...holders.map((one) => 1 + besideOf(one)))
  if (holders.length >= limit) return false
  return linesOf(order).every((line) => {
    const ahead = ticketsAhead(line, ticketName, first)
    return ahead.length > 0 && ahead.every((one) => one.measure === true)
  })
}

/** Ticket order: how many files this process wrote beside the folders: each try has a name of its own, so a held one is never in the way. */
let newTickets = 0

/**
 * A ticket of this run in `folder` (the queue, or a room), named by `at`: `{ name, there, beat, leave }`. `beat` writes it with a new
 * beat time (F39, review: at every look), `there` says whether it is in its place, and `leave` removes it. Ticket order, chat 1's
 * review: only this run uses its name (the moment it came and its live process), so it may always write over what is there. That
 * mends a damaged ticket at the next look, and makes one again that was dropped.
 */
function ticketIn(folder, at, { label, cwd, first = false, idle = false, gaveWay = null, atTicket = () => {} }) {
  // Beside the folder, so also a reader that takes every file of it for a ticket never sees one half written.
  const newFolder = newTicketsOf(folder.replace(/\.(?:queue|idle|settle)$/, ''))
  const name = `${String(at).padStart(15, '0')}-${String(process.pid).padStart(8, '0')}.json`
  const file = path.join(folder, name)
  // P4: a run that gave way to a gate carries how often in a row and since when, for whoever reads the queue.
  const gave = gaveWay !== null && gaveWay.times > 0 ? { gaveWay: gaveWay.times, gaveWaySince: gaveWay.since, ...(gaveWay.owedWhole ? { hint: PIECES_HINT } : {}) } : {}
  /**
   * Puts the ticket in its place: written beside and renamed, whole. It never throws. Where that is refused, the ticket is made
   * directly, as before, if none is there (readers of this copy keep its place while it is half written), and the next look tries again.
   * P4 follow-up, chat 1's review: the beat is now, also for a ticket that keeps an older place (HEAVY_RUN_CAME_AT): a beat as old
   * as its gate read as stale. startedAt stays when it came.
   */
  const beat = () => {
    const text = JSON.stringify({ pid: process.pid, label, cwd, startedAt: new Date(at).toISOString(), ...(first ? { first: true } : {}), ...(idle ? { idle: true } : {}), ...gave, order: ORDER_MARK, lanes: LANES_MARK, beat: new Date().toISOString() })
    newTickets += 1
    const beside = path.join(newFolder, `${path.basename(folder)}.${name}.${process.pid}-${newTickets}.new`)
    try {
      mkdirSync(folder, { recursive: true })
      mkdirSync(newFolder, { recursive: true })
      writeFileSync(beside, text)
      atTicket('written', folder)
      renameSync(beside, file)
    } catch {
      removeFile(beside)
      try {
        // F39, the re-check: the folder itself may be gone (a clean-up of the temporary folder): made again.
        mkdirSync(folder, { recursive: true })
        createLock(file, text)
      } catch {
        // not now: the next look tries again
      }
    }
  }
  beat()
  return {
    name,
    beat,
    there() {
      try {
        return statSync(file).isFile()
      } catch {
        return false
      }
    },
    // True when the ticket is gone; false when Windows would not remove it yet (S3, review).
    leave: () => removeFile(file),
  }
}

/**
 * Waits for a slot and takes it, first come first served. Resolves to the function that gives it back, or to null when
 * `stop` aborted the wait. The poll and say intervals are in `timing`; `slotsNow` says how many may run at once, asked at every look. S3: an `idle` run waits
 * in the idle room until the queue holds no ticket, then takes a free slot at once or goes back to the room.
 */
async function takeTurn({ file, label, cwd, timing, say, stop, slotsNow = () => 1, first = false, idle = false, holdMaxMs = HOLD_MAX_MS, gaveWay = null, mark = '', yields = false, refilled = false }) {
  mkdirSync(path.dirname(file), { recursive: true })
  const queue = `${file}.queue`
  mkdirSync(queue, { recursive: true })
  // HEAVY_RUN_CAME_AT (ms): the moment its ticket says it came. A test's seam (a run that came long before), and land.ps1's (P4 follow-up,
  // B1579, 2026-11-28): a landing's rerun and mod check keep the place of its gate. Never passed on to the command (see below).
  // B1772: without it, runOneAtATime gives the moment the run first came, so a run that gave way queues again under that moment and
  // not under its give-way's (2026-12-05: a replay waited 1.5 h behind runs queued after it). It then stands right behind the latest
  // waiting gate, before later runs that rank after that gate; runs that waited 30+ minutes before a gate came still go first (F39).
  const came = timing.cameAt ?? Date.now()
  // B1772: when this turn began, for the words "waited": a run's earlier run time is never called waiting. F165: so too after a
  // backfill's give-way (`refilled`). F168: nor the time before it came at all: a first turn that keeps an earlier place (a landing's
  // rerun at its gate's, HEAVY_RUN_CAME_AT) counts from its own start and says the place beside it (F166's rerun "waited 367 s": its gate's run).
  const turnBegan = Date.now()
  const placeKept = !(gaveWay?.times > 0) && !refilled && turnBegan - came >= 1000 ? `; it kept the place of ${clock(new Date(came).toISOString())} in the line` : ''
  // P4: the words of a run that gave way three times or more in a row, in every waiting line.
  const gaveSaid = gaveWay === null ? '' : gaveWayWords(gaveWay.times, gaveWay.since)
  // P4, core review 3: a run that gave way and queues again never waits behind its own ticket of before (Windows may refuse a removal).
  dropOwnTickets(queue)
  dropOwnTickets(idleRoomOf(file))
  dropOwnTickets(settleRoomOf(file))
  dropDeadWrites(file)
  // P4 (nit of the core review): after a give-way, no slot until no gate was seen for the settle time (the gaps of a landing).
  const settles = gaveWay !== null && gaveWay.times > 0
  // F165: a backfill that gave way to a run that must be alone saw no gate: it settles only while one is in the line (and a minute after).
  let gateSeenAt = refilled ? -Infinity : Date.now()
  // S3: an idle run's ticket stays in the room; it is in the queue only for the one look at which it takes its slot.
  // Chat 1's deadlock of 2026-11-28: a settling run's ticket waits in the settle room while it settles, and stands in the queue (same
  // name, same moment) only once it may take a slot; back to the room when a gate comes first (moveTicket, at every look).
  let ticketFolder = idle ? idleRoomOf(file) : settles && !refilled ? settleRoomOf(file) : queue
  const { atTicket } = timing
  let ticket = ticketIn(ticketFolder, came, { label, cwd, first, idle, gaveWay, atTicket })
  // Ticket order (chat 1, 2026-11-30): the ticket was out of both folders between leaving one and entering the other, and a later run
  // could go first. Now the new one is made before the old one goes. A copy of before reads the queue and then the room, once each:
  // it may read the queue before the move and the room after it, so the room's ticket stays MOVE_LINGER_MS longer (the queue's
  // goes at once: a copy from before the room waits for it). `oldPlaces`: the tickets still to go, by folder; tried at every look.
  const oldPlaces = new Map()
  const moveTicket = (folder) => {
    if (folder !== ticketFolder) {
      const back = oldPlaces.get(folder)?.ticket
      back?.beat()
      const next = back ?? ticketIn(folder, came, { label, cwd, first, idle, gaveWay, atTicket })
      // Not in its place: the run stays where it is, and the new one is forgotten only once it is really gone (chat 1's review:
      // a forgotten queue ticket brought the deadlock of 2026-11-28 back).
      const moves = next.there()
      const [place, old] = moves ? [ticketFolder, { ticket, until: performance.now() + (ticketFolder === queue ? 0 : timing.linger) }] : [folder, { ticket: next, until: 0 }]
      if (moves) {
        atTicket?.('moving', folder)
        oldPlaces.delete(folder)
        ticket = next
        ticketFolder = folder
      }
      oldPlaces.set(place, old)
    }
    // Only while its own ticket is in its place: the old one is then all that others see of it.
    if (ticket.there()) for (const [place, old] of oldPlaces) if (performance.now() >= old.until && old.ticket.leave()) oldPlaces.delete(place)
    atTicket?.('moved', folder)
  }
  let placed = null
  const watched = new Map()
  const watchedTickets = new Map()
  const leave = () => {
    ticket.leave()
    for (const old of oldPlaces.values()) old.ticket.leave()
    placed?.leave()
  }
  process.on('exit', leave)
  let saidAt = 0
  // Ticket order: nobody sees a run without its ticket, so it looks again soon until it has one.
  const lookAfter = (ms) => (ticket.there() ? ms : Math.min(NO_TICKET_LOOK_MS, ms))
  const nap = async (ms) => {
    try {
      await sleep(ms, undefined, { signal: stop.signal })
    } catch {
      // stopped
    }
  }
  const own = besideOf({ first, label, lanes: LANES_MARK })
  const work = workOf({ cwd, label })
  const sameWork = (one) => work !== null && workOf(one ?? {}) === work
  /** Whether this run may hold a slot beside `holders`: `most` slots at most, `mine` its own orderEntry, `more` runs that take one now. */
  const mayHold = (holders, mine, most, more = []) => {
    // A run that just took its slot still has its ticket for a moment (its lock says which): it counts once, as a holder.
    const held = new Set(holders.map((one) => one?.ticket).filter(Boolean))
    const line = lineOf(file, mine).filter((one) => !held.has(one.name))
    const order = [...line, ...more.filter((one) => !line.some((ticket) => ticket.name === one.name))]
    return !holders.some(sameWork) && mayStart(order, mine.name, first, { slots: most, own, holders })
  }
  /** F165: whether this run may take a free slot beside `holders` as a backfill (mayBackfill), ahead of the measurements before it. */
  const mayFill = (holders, mine, most) => {
    if (!yields || idle || first) return false
    const held = new Set(holders.map((one) => one?.ticket).filter(Boolean))
    const order = lineOf(file, mine).filter((one) => !held.has(one.name))
    return !holders.some(sameWork) && mayBackfill(order, mine.name, { slots: most, own, holders, yields, idle, first })
  }
  /**
   * Test-slots: whether this run keeps `slot`, which it just made (its lock says `taking`: its ticket's name). With one slot the lock
   * file itself decided who was first; with more, two runs that both saw room can each make a slot of their own. Each makes its
   * lock, then looks, so at least one sees the other. Chat 1's fixed rule, so never both give theirs back: a run that has decided
   * (no `taking`) keeps its slot; of two that still decide, the one the queue's order puts first. So this run gives its slot
   * back when it is not its turn beside the decided runs and the runs ahead of it. A taking run's place comes from its lock, so it
   * counts also when its ticket was dropped meanwhile (a pause of over 5 minutes) and every run sees the same order.
   * It waits for a taking run behind it (or a lock just being written) only when the two may not go together, at most the take wait,
   * then gives its slot back. That ends: takeTurn's look counts a taking lock as a run that holds a slot, under the same rule, so
   * this run, its ticket still in line, makes no slot again until that very lock has decided or is gone (DESIGN.md says why it
   * always is). It also gives up when `slot` is no longer its own: freed while this run was paused, perhaps another's by now.
   */
  const keeps = async (slot, text, mine, most, backfill = false) => {
    for (const end = Date.now() + timing.takeWait; !stop.signal.aborted; await nap(TAKE_LOOK_MS)) {
      if (readLock(slot)?.raw !== text) return false
      const slots = Math.min(most, slotsNow())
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
      // F165: a backfill keeps its slot only while the backfill rule still holds beside every other run that holds or takes one; it never
      // waits for a taking run (a taking run ahead of it, or one that must be alone, makes the rule fail at once).
      if (backfill) {
        if (!mayFill([...decided, ...taking], mine, slots)) return false
        if (!unread) return true
        if (Date.now() >= end) return false
        continue
      }
      const entries = taking.map((one) => orderEntry(one.taking, one))
      if (!mayHold(decided, mine, slots, entries)) return false
      // The taking runs the order puts behind this one, in any of its lines (an unread ticket may move a settling one).
      const order = [...lineOf(file, mine), ...entries]
      const before = new Set(linesOf(order).flatMap((line) => ticketsAhead(line, mine.name, first).map((one) => one.name)))
      if (taking.some((one) => before.has(one.taking) && sameWork(one))) return false
      if (!unread && mayHold([...decided, ...taking.filter((one) => !before.has(one.taking))], mine, slots, entries.filter((one) => before.has(one.name)))) return true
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
  const takeFree = async (free, mine, most, backfill = false) => {
    // A run that must be alone takes slot 1 alone, as an old copy does: there the file itself decides between the two.
    for (const slot of free.filter((n) => n <= Math.min(most, 1 + own)).map((n) => slotPath(file, n))) {
      const taken = new Date().toISOString()
      // P4: a first-class run's lock says so, so a run that gave way sees a gate that holds the slot too (its settle time).
      // F165: a backfill's lock says so, so it gives way when only backfills hold a slot and a run that must be alone waits (aloneWaits).
      const held = { pid: process.pid, label, cwd, since: taken, ticket: mine.name, ...(first ? { first: true } : {}), ...(yields ? { yields: true } : {}), ...(backfill ? { backfill: true } : {}), order: ORDER_MARK, lanes: LANES_MARK, rules: RULES_MARK, script: SCRIPT }
      // F39, review: `startedAt` moves with every beat (old copies judge a lock by it alone); `since` stays.
      // While it decides it also says how often it gave way, which its place in the line goes by (orderEntry).
      let text = JSON.stringify({ ...held, taking: mine.name, ...(gaveWay?.times > 0 ? { gaveWay: gaveWay.times } : {}), startedAt: taken, beat: taken })
      await timing.atTake?.('before', slot)
      if (createLock(slot, text)) {
        await timing.atTake?.('after', slot)
        const kept = await keeps(slot, text, mine, most, backfill)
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
        say(`one-at-a-time: ${label} runs now (waited ${Math.round((Date.now() - turnBegan) / 1000)} s${placeKept}${backfill ? ', in a free slot ahead of a run that must be alone: it gives way when that one may start' : ''})${mark}`)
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
        const giveSlotBack = () => {
          clearInterval(beat)
          return giveBack(slot, text)
        }
        // F165: the run's give-way watch reads it.
        giveSlotBack.backfill = backfill
        return giveSlotBack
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
      const running = () => holders.map((one) => `${one.label} in ${one.cwd} (since ${clock(one.since ?? one.startedAt)}${olderCopyOf(one)})`).join('; ')
      if (idle) {
        // S3, review: a ticket of ours that could not be removed after a look (Windows holds a file just made) goes at the next one.
        if (placed !== null && placed.leave()) placed = null
        // S3: only when no ticket waits in the queue (a gate, a check, an old copy's run) and this run is the oldest in the room; read
        // with the grace of ticketsSeen, so a ticket that only slept still counts. Our own leftover in the queue does not.
        // Chat 1's review of the settle room: a run that settles waits too, so an idle run that came later never goes before it.
        const others = ticketsSeen(lineFolders(file), watchedTickets, timing.beat).filter((one) => one.pid !== process.pid)
        // P4, core review 3: a leftover room ticket of this very run is never older than itself.
        const oldest = ticketsSeen([idleRoomOf(file)], watchedTickets, timing.beat).filter((one) => one.pid !== process.pid || one.name === ticket.name)[0]
        if (!settling && placed === null && holders.length === 0 && free.length > 0 && others.length === 0 && (oldest === undefined || oldest.name === ticket.name)) {
          // Its room ticket stays meanwhile (another name): it is never out of sight, and an ordinary run never reads that room.
          placed = ticketIn(queue, Date.now(), { label, cwd, atTicket })
          // One look in the queue's own order: a run that came a moment before goes first, and this one goes back to the room. An idle PC
          // is one where nothing runs, not one with a free slot: one slot at most, whatever the number.
          const mine = orderEntry(placed.name, { label, order: ORDER_MARK, lanes: LANES_MARK })
          const giveBackSlot = mayHold(holders, mine, 1) ? await takeFree(free, mine, 1) : null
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
        await nap(lookAfter(timing.poll))
        continue
      }
      const mine = orderEntry(ticket.name, { first, label, order: ORDER_MARK, lanes: LANES_MARK, gaveWay: gaveWay?.times })
      // F14: a first-class run (a landing's gate) counts only the first-class tickets before it; an ordinary run counts every ticket
      // before it and every first-class one.
      const ahead = () => aheadOf(lineOf(file, mine), mine.name, first)
      // Our turn when the one rule says so (mayStart) and a slot is free.
      // F165: or, held back only by measurements before it, as a backfill (mayFill).
      const turn = !settling && free.length > 0 ? (mayHold(holders, mine, slots) ? 'turn' : mayFill(holders, mine, slots) ? 'backfill' : null) : null
      if (turn !== null) {
        const giveBackSlot = await takeFree(free, mine, slots, turn === 'backfill')
        if (giveBackSlot) return giveBackSlot
        await nap(50)
        continue
      }
      if (Date.now() - saidAt >= timing.say) {
        const before = ahead() > 0 ? `, ${ahead()} ahead of this run` : ''
        say(`waiting for ${settling ? `the gates to settle (${running() || 'no run'})` : running() || 'a free slot'}${before}${gaveSaid}`)
        saidAt = Date.now()
      }
      // P4: a first-class run looks every quarter poll while a run that gives way holds a slot (its lock says `yields`), so it takes
      // the slot it is given within a quarter poll, not a whole one.
      // Test-slots: a run that only just takes its slot may give it back within the moment.
      await nap(lookAfter(holders.some((one) => typeof one.taking === 'string') ? Math.min(250, timing.poll) : first && holders.some((one) => one.yields === true) ? giveWayLookOf(timing.poll) : timing.poll))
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

/**
 * Stops the command's whole tree. F165: gives back the processes it stopped (the command's, and on Windows each one taskkill names, never
 * this process), so a give-way gives the slot back only once none of them runs (chat 1's condition: a measurement starts only once the tree
 * of the run that gave way has ended).
 */
function stopTree(child, name) {
  const pids = [child.pid]
  try {
    if (process.platform === 'win32') {
      const done = spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: ['ignore', 'pipe', 'ignore'], encoding: 'latin1', windowsHide: true })
      for (const [, pid] of String(done.stdout ?? '').matchAll(/\bPID\s+(\d+)/gi)) pids.push(Number(pid))
    } else {
      // Off Windows the command is its own process group (the spawn in runOneAtATime: detached): the signal goes to the whole group, as taskkill /T does, or the
      // shell's children ran on (dash does not hand its process over to the one command it starts).
      try {
        process.kill(-child.pid, name)
      } catch {
        child.kill(name)
      }
    }
  } catch {
    // already gone
  }
  return [...new Set(pids)].filter((pid) => Number.isInteger(pid) && pid > 0 && pid !== process.pid)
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
/** B1920 (the game's S5 fix of 2026-11-27, behind HEAVY_RUN_STRIP_FENCE=1): the words a fenced run gives its command, and only a run under it may pass on. */
export const FENCE_ENV = Object.freeze(['HEAVY_RUN_MASK', 'HEAVY_RUN_CORES', 'HEAVY_RUN_PRIORITY'])

/**
 * B1920: whether a switch of the game's own rules is on: the environment's word ('1' on, anything else off) where it has one, else the
 * switches file beside this file (`one-at-a-time.switches.json`, `{ "HEAVY_RUN_LOW_START": "1" }`). The game ships one, the board none, so
 * the same bytes act as each place needs and no call site has to set anything. `file` is the tests' seam.
 */
const SWITCH_FILES_SAID = new Set()
/** B1920: the switches file beside this copy (the game ships one, the board none). */
const SWITCH_FILE = fileURLToPath(new URL('one-at-a-time.switches.json', import.meta.url))
export function switchOn(name, env = process.env, file = SWITCH_FILE, say = line => process.stderr.write(`${line}\n`)) {
  if (env[name] !== undefined) return env[name] === '1'
  try {
    return JSON.parse(readFileSync(file, 'utf8'))?.[name] === '1'
  } catch (error) {
    // no file is the board's normal; a file that is there but cannot be read turns both switches off, said once per file
    if (error?.code !== 'ENOENT' && !SWITCH_FILES_SAID.has(file)) {
      SWITCH_FILES_SAID.add(file)
      say(`one-at-a-time: ${file} cannot be read, so the game's two rules (HEAVY_RUN_STRIP_FENCE, HEAVY_RUN_LOW_START) are off`)
    }
    return false
  }
}
/** How old the mode file's beat may be (the board beats on every CPU pass, every few seconds). */
export const MODE_STALE_MS = 2 * 60 * 1000

/** The mode file beside the lock: `{ level, mask, cores }` for the level (and its `slots` when it has them), or `{ why }` when there is none to go by. */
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
  return { level, mask: BigInt(hex), cores, ...(typeof mode.slots === 'object' && mode.slots !== null ? { slots: mode.slots } : {}) }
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
  // Ticket order: called once a ticket is written but not in its place ('written'), between a move's two steps ('moving') and at the
  // end of every look's move ('moved') (the tests' seam for a run that stands still there).
  atTicket = undefined,
  // Test-slots: awaited before ('before') and after ('after') a slot's lock is made, and between its last look and its decision
  // ('decide') (the tests' seam for two runs that take at once).
  atTake = undefined,
  // F165: how a give-way stops the command's tree, to the processes it stopped (the tests' seam for a process that ends late).
  stopTreeWith = stopTree,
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
  // Test-slots: the slots the log names are those when the run took its slot (or now, for one that never did).
  let slotsThen = null
  let code = null
  let fenceSaid = null
  // P4: a background run gives way to a gate while it holds the slot; how often in a row, and since when it came.
  const mayGiveWay = givesWay(label, env)
  // B1806: `bare`, the give-ways in a row in which its job kept no piece (piecesOf): only they count towards a turn of its own.
  // B1901: `owedWhole`, its next kept turn is whole (it gave way at the bound); F168: kept here, so its ticket says so too.
  // F168 P4, chat 1's review 1: `owedUncut`, its pieces job was cut in a kept turn before it kept a piece, so its next kept turn is not cut.
  const gaveWay = { times: 0, since: new Date(came).toISOString(), bare: 0, owedWhole: false, owedUncut: false }
  // B1901: set by a give-way at the bound; the next turn the run keeps is whole.
  // F168 (chat 1): when a gate waited behind a whole turn, from when it was first seen to when last; its run-log line says it in seconds.
  const wholeGate = { since: null, until: null }
  let givingWay = false
  // F165: to whom this hold gives way ('gate', or 'alone': a backfill to a run that must be alone), the processes its stop named, and
  // whether the turn awaited next follows a backfill's give-way.
  let gaveTo = null
  let stoppedPids = []
  let refilled = false
  // B1806: the signal file of this turn for a pieces job (piecesFileOf), and whether this run asked it to give way.
  let turns = 0
  let pieces = null
  let asked = false
  const dropPieces = () => {
    for (const one of pieces === null ? [] : [pieces, `${pieces}.give-way`]) {
      try {
        unlinkSync(one)
      } catch {
        // not there, or gone at the next turn's start
      }
    }
  }
  const mark = markOf(env)
  /** P4: one record in the run log per give-way (core review 4: a run that never finishes still shows in the log). */
  const logGaveWay = (kept, to = 'a gate') => logRun(env, {
    at: new Date(came).toISOString(), label, cwd, first: false, ...(idle ? { idle: true } : {}), slots: slotsThen ?? slotsOf(env),
    waitedS: Math.round(((began ?? Date.now()) - came) / 1000), ranS: began === null ? 0 : Math.round((Date.now() - began) / 1000),
    exit: null, fence: fenceSaid, stopped: `gave way to ${to}`, ...(gaveWay.times > 0 ? { gaveWay: gaveWay.times } : {}), ...(kept > 0 ? { kept } : {}),
    rules: RULES_MARK, script: SCRIPT,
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
        const timing = { poll: positive(env.HEAVY_RUN_POLL_MS, POLL_MS), say: positive(env.HEAVY_RUN_SAY_MS, SAY_MS), beat: positive(env.HEAVY_RUN_BEAT_MS, BEAT_MS), settle: positive(env.HEAVY_RUN_SETTLE_MS, GATE_SETTLE_MS), cameAt: positive(env.HEAVY_RUN_CAME_AT, came), now, atTicket, atTake, takeWait: positive(env.HEAVY_RUN_TAKE_MS, TAKE_WAIT_MS), linger: positive(env.HEAVY_RUN_LINGER_MS, MOVE_LINGER_MS) }
        giveLockBack = await takeTurn({ file: lockPath(env), label, cwd, timing, say, stop, slotsNow: () => slotsOf(env), first: env.HEAVY_RUN_FIRST === '1', idle, holdMaxMs: positive(env.HEAVY_RUN_MAX_MS, HOLD_MAX_MS), gaveWay: mayGiveWay ? gaveWay : null, mark, yields: mayGiveWay, refilled })
        if (!giveLockBack || signalled) {
          code = signalExit(signalled)
          return code
        }
        began = Date.now()
        slotsThen = slotsOf(env)
      }
      // P4, core review 4: a run that gave way GAVE_WAY_SAID times in a row keeps the turn it takes with no gate in the line, so a gate
      // can never starve it; a gate that comes meanwhile waits for it (said here, so the log shows why).
      // B1806: only give-ways in which its job kept no piece count (gaveWay.bare), and in a turn it keeps a pieces job is asked to give way
      // (below; what a gate then waits for: roles/protocol.md, the row "`<lock>.pieces-<pid>-<turn>`").
      const keepsTurn = mayGiveWay && gaveWay.bare >= GAVE_WAY_SAID && !gateInLine(lockPath(env), slotsOf(env))
      // F165: a backfill keeps its turn against gates only; it still gives way to the run that must be alone before it.
      const fillsIn = giveLockBack?.backfill === true
      const whole = keepsTurn && gaveWay.owedWhole
      if (whole) gaveWay.owedWhole = false
      const uncutTurn = keepsTurn && gaveWay.owedUncut
      if (uncutTurn) gaveWay.owedUncut = false
      let atBound = false
      let cutBare = false
      const keptMs = positive(env.HEAVY_RUN_KEPT_MS, KEPT_WAIT_MS)
      if (keepsTurn) say(`one-at-a-time: ${label} keeps this turn: it gave way to a gate ${gaveWay.bare} times in a row without keeping a piece, so a gate that comes now waits for it (a pieces job that took its signal gives way when asked, roles/protocol.md's rule; ${whole ? `any other run keeps this one whole, as it gave way at the bound last time: ${PIECES_HINT}` : `any other run gives way once a gate waited ${Math.round(keptMs / 60000)} min`})${fillsIn ? '; it took a free slot ahead of a run that must be alone, and still gives way to that run' : ''}`)
      pieces = mayGiveWay ? piecesFileOf(lockPath(env), (turns += 1)) : null
      dropPieces()
      asked = false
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
      // Test-slots: how many runs may go at once, for a command that shares its work out by it (the board's tools/test.mjs): the slots when
      // this run took its own, and one for a run that is alone. A run under another keeps the outer run's number, and a run of its own
      // never passes on one it was started with.
      const atOnce = env.HEAVY_RUN_HELD === '1' ? env.HEAVY_RUN_AT_ONCE : String(Math.min(slotsThen ?? DEFAULT_SLOTS, 1 + besideOf({ first: env.HEAVY_RUN_FIRST === '1', label, lanes: LANES_MARK })))
      const ownerPid = env.HEAVY_RUN_HELD === '1' && env.HEAVY_RUN_PID ? env.HEAVY_RUN_PID : String(process.pid)
      const exited = new Promise((resolve) => {
        forceExit = () => resolve(signalExit(signalled))
        // P4 (nit of the core review): nor HEAVY_RUN_YIELD or the caller's mark: the runs the command starts are its own. P4 follow-up: nor
        // HEAVY_RUN_CAME_AT (a rerun's tests would queue their own runs at the gate's place, as the 11-27 fence leaked). B1791: nor
        // HEAVY_RUN_MAX_MS, a go-live's cap on Low (125 minutes): a run its tests start keeps the cap it was given, else the queue's own.
        // B1806: nor another run's HEAVY_RUN_PIECES: only this run's own, for a run that gives way.
        const { HEAVY_RUN_FIRST: _first, HEAVY_RUN_IDLE: _idle, HEAVY_RUN_YIELD: _yield, HEAVY_RUN_MARK: _mark, HEAVY_RUN_CAME_AT: _came, HEAVY_RUN_AT_ONCE: _atOnce, HEAVY_RUN_MAX_MS: _maxMs, HEAVY_RUN_PIECES: _pieces, ...kept } = env
        // B1920 (the game's S5 fix of 2026-11-27), only with HEAVY_RUN_STRIP_FENCE=1 (on in the game by its switches file; the board's tests read the
        // inherited fence words, so it is off here): a run of its own (not under another) never passes on a fence it did not set.
        const strips = switchOn('HEAVY_RUN_STRIP_FENCE', env) && env.HEAVY_RUN_HELD !== '1'
        const plain = Object.fromEntries(Object.entries(kept).filter(([name]) => !isGitPlace(name) && !(strips && FENCE_ENV.includes(name))))
        // S5: the fence's priority; a run under another keeps the one it was born with (an idle fence is never lifted).
        // B1920 (the game's B1520): with HEAVY_RUN_LOW_START=1 (the game's switches file) an unfenced run (also one under another run) starts its command at below normal, so the
        // person's programs go first; the board leaves it at its own priority (its tools/test.mjs lowers its node --test).
        const priority = fence.fenced ? fence.priority : switchOn('HEAVY_RUN_LOW_START', env) ? 'BelowNormal' : null
        child = startWith(priority, () => spawn(commandLine(command), { shell: true, stdio: 'inherit', windowsHide: true, detached: process.platform !== 'win32', cwd, env: { ...plain, ...fenceEnv, ...(atOnce === undefined ? {} : { HEAVY_RUN_AT_ONCE: atOnce }), ...(pieces === null ? {} : { HEAVY_RUN_PIECES: pieces }), HEAVY_RUN_HELD: '1', HEAVY_RUN_PID: ownerPid } }))
        child.on('error', (error) => {
          say(`one-at-a-time: could not start the command: ${error.message}`)
          resolve(127)
        })
        // B1806: a pieces job that this run asked to give way, and that says it did (its line, or its code if the line was lost), gave way as
        // one this run stopped.
        const gaveWayAsked = (code) => asked && (code === PIECES_GAVE_WAY_CODE || piecesOf(pieces).gaveWay)
        // F165 (chat 1's condition 1): a hold that gives way ends once every process its stop named has ended too, not only the command's
        // own (a process of its tree may outlive the shell a moment); one that outlives GIVE_WAY_STOP_MS ends the run (NOT_STOPPED).
        const treeEnded = () => (stoppedPids.some(pidRuns) ? setTimeout(treeEnded, 25) : resolve(GAVE_WAY))
        child.on('exit', (code, signal) => (givingWay ? treeEnded() : resolve(capped ? 124 : signalled ? signalExit(signalled) : gaveWayAsked(code) ? GAVE_WAY : (code ?? signalExit(signal)))))
        // P4: a gate waits in the line and no slot is free: the whole tree stops and the hold ends as "gave way" once the command
        // has ended (its exit event, within ms of taskkill /T /F); never at the cap, after a stop signal, or in a kept turn. A command that
        // does not end within GIVE_WAY_STOP_MS ends the run instead of starting a second copy (core review, nit).
        // F165: a backfill also gives way, through the same path, once only backfills hold a slot and a run that must be alone waits
        // (aloneWaits). In a kept turn it gives way to that run only: a gate that comes then waits for it, as for any kept turn.
        const backfilled = fillsIn
        // P4: stops the whole tree; the hold ends as "gave way" once the command has ended.
        const giveWayTo = (to) => {
          givingWay = true
          gaveTo = to
          stoppedPids = stopTreeWith(child, 'SIGTERM')
          setTimeout(() => resolve(NOT_STOPPED), GIVE_WAY_STOP_MS).unref()
        }
        if (mayGiveWay && (!keepsTurn || backfilled)) {
          const file = lockPath(env)
          const look = setInterval(() => {
            if (givingWay || capped || signalled) return
            const to = !keepsTurn && gateWaits(file, slotsOf(env)) ? 'gate' : backfilled && aloneWaits(file, slotsOf(env)) ? 'alone' : null
            if (to === null) return
            clearInterval(look)
            giveWayTo(to)
          }, giveWayLookOf(positive(env.HEAVY_RUN_POLL_MS, POLL_MS)))
          look.unref()
          const unlook = () => clearInterval(look)
          child.on('exit', unlook)
          child.on('error', unlook)
        }
        // B1806: in a turn it keeps, a pieces job that took this turn's signal is asked to give way while a gate waits. A command that took
        // none (no pieces job, or one not yet that far) is not asked.
        // B1901: such a command gives way once a gate waited keptMs for it, unless this turn is whole.
        if (mayGiveWay && keepsTurn) {
          const file = lockPath(env)
          let saidUntaken = false
          let gateSince = null
          const look = setInterval(() => {
            if (asked || givingWay || capped || signalled) return
            if (!gateWaits(file, slotsOf(env))) {
              gateSince = null
              return
            }
            gateSince ??= now()
            if (!piecesOf(pieces).taken) {
              if (!saidUntaken) say(`one-at-a-time: ${label} keeps its turn while a gate waits: its command took no pieces signal (it is no pieces job, or not one that far)`)
              saidUntaken = true
              if (whole) {
                wholeGate.since ??= gateSince
                wholeGate.until = now()
                return
              }
              if (now() - gateSince < keptMs) return
              atBound = true
              clearInterval(look)
              say(`one-at-a-time: ${label} ends its kept turn: a gate waited ${Math.round(keptMs / 60000)} min and its command is no pieces job (its next kept turn is whole)`)
              giveWayTo('gate')
              return
            }
            asked = true
            clearInterval(look)
            try {
              writeFileSync(`${pieces}.give-way`, '')
              say(`one-at-a-time: ${label} asks its pieces job to give way to a gate in its kept turn: it stops before its next piece, once it kept one in this start`)
            } catch (error) {
              say(`one-at-a-time: ${label} could not ask its pieces job to give way (${error.message}): it keeps its turn`)
              return
            }
            // F168 P4: a piece that still runs keptMs after the gate began to wait (chat 1's review 2: not from the ask, which a job that
            // took its signal late makes later), while that gate still waits and could start once it is stopped (review 4, cutHelps), is
            // stopped too: the pieces it finished stay kept, and this one runs again at its next turn. A turn that is whole is no exception:
            // a pieces job is no command that must end. Review 1: a cut before the job kept a piece in this start owes its next kept turn
            // uncut, so a pieces job always gets on (B1806).
            if (uncutTurn) {
              say(`one-at-a-time: ${label} lets its pieces job's piece end in this kept turn: it was cut last time before it kept a piece`)
              return
            }
            const since = gateSince // set by the look that saw the gate, before the ask
            const cut = setInterval(() => {
              if (givingWay || capped || signalled) return
              if (now() - since < keptMs || !cutHelps(file, slotsOf(env))) return
              clearInterval(cut)
              cutBare = piecesOf(pieces).kept === 0
              say(`one-at-a-time: ${label} stops its pieces job: its piece still ran ${Math.round(keptMs / 60000)} min after a gate began to wait (${cutBare ? 'it kept no piece in this start, so its next kept turn is not cut' : 'the pieces it finished are kept; this one runs again at its next turn'})`)
              giveWayTo('gate')
            }, giveWayLookOf(positive(env.HEAVY_RUN_POLL_MS, POLL_MS)))
            cut.unref()
            const endCut = () => clearInterval(cut)
            child.on('exit', endCut)
            child.on('error', endCut)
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
        say(`one-at-a-time: ${label} gave way to ${gaveTo === 'alone' ? 'a run that must be alone' : 'a gate'}, but its command did not end within ${GIVE_WAY_STOP_MS / 1000} s: the run ends here`)
        code = 125
        return code
      }
      if (code !== GAVE_WAY) return code
      // P4: gave way: the slot back at once (core review 1: until its file is gone, a reader may hold it a moment), the line and the
      // log's record, and the next turn awaited where this run came from.
      quiet()
      for (const end = Date.now() + GIVE_BACK_TRIES_MS; giveLockBack?.() === false && Date.now() < end;) await sleep(100)
      // F165 (core review, 1): whether this hold was a backfill, read before its give-back is forgotten.
      const wasBackfill = giveLockBack?.backfill === true
      giveLockBack = null
      // B1806: a give-way in which its job kept a piece starts the count towards a turn of its own over.
      const { kept } = piecesOf(pieces)
      dropPieces()
      // F165: a backfill's give-way to a run that must be alone counts nowhere (gaveWay and its turn of its own are against gates); its
      // next turn keeps the moment it first came, so it waits right behind that run and before every run that came after it.
      refilled = gaveTo === 'alone'
      // B1901: a whole turn lost to a run that must be alone is still owed.
      if (atBound || (whole && refilled)) gaveWay.owedWhole = true
      if (cutBare) gaveWay.owedUncut = true
      if (refilled) {
        say(`one-at-a-time: ${label} gives way to a run that must be alone (it took a free slot ahead of it; its command starts over at its next turn)${mark}`)
        logGaveWay(kept, 'a run that must be alone')
      } else {
        // F165 (core review, 1): a backfill's give-way to a gate counts (its settle room, its words) but earns no turn of its own: it only
        // started ahead of its turn. A kept piece still starts that count over.
        gaveWay.times += 1
        gaveWay.bare = kept > 0 ? 0 : wasBackfill ? gaveWay.bare : gaveWay.bare + 1
        say(gaveWayLine(label, gaveWay.times, gaveWay.since, mark))
        logGaveWay(kept)
      }
      child = null
      capped = false
      givingWay = false
      gaveTo = null
      stoppedPids = []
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
        ...(gaveWay.times > 0 ? { gaveWay: gaveWay.times } : {}), rules: RULES_MARK, script: SCRIPT,
        ...(wholeGate.since !== null ? { gateBehindWholeS: Math.round((wholeGate.until - wholeGate.since) / 1000) } : {}),
      })
    }
    quiet()
    dropPieces()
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
  // Ticket order: it says it holds the place only once its ticket is there, and tries again at every look until then.
  let said = false
  const sayHeld = () => {
    if (said || !ticket.there()) return
    said = true
    say(`one-at-a-time: ${label} holds the landing's place in the queue (${ticket.name})`)
  }
  sayHeld()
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
      if (Date.now() - beatAt >= beatMs || !ticket.there()) {
        ticket.beat()
        beatAt = Date.now()
      }
      sayHeld()
    }, lookMs)
    for (const name of SIGNALS) signals.on?.(name, onSignal)
    process.on('exit', onExit)
  })
}

/**
 * Whether this file itself was started (an import starts nothing). F120: by the real paths, as Node gives an imported file's own path
 * with every folder link resolved and argv[1] as typed: through a junction the two differed, so the tool started nothing and ended
 * with 0 (a whole check was "green" in 15 s without one test). argv[1] that is no file (`-e` with a word, standard input, a worker
 * made from text) is an import. The rule (chat 1): the paths match: started. `import.meta.main` is true but they differ, or argv[1]
 * is not found (`--entry-url`): an error. Otherwise: an import. Any other failure to read either path, or not finding this file's
 * own: an import when `import.meta.main` is false, else (true, or a Node without it) an error. The live board imports this file
 * while it runs, so a path held for a moment (a virus scanner) must never end it: an import never ends the program that imports it.
 */
export function startedDirectly({ argv1 = process.argv[1], self = fileURLToPath(import.meta.url), main = import.meta.main, real = realpathSync } = {}) {
  if (!argv1) return false
  const whole = (one) => (process.platform === 'win32' ? real(one).toLowerCase() : real(one))
  let own
  let typed = null
  try {
    own = whole(self)
    try {
      typed = whole(path.resolve(argv1))
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
  } catch (error) {
    if (main === false) return false
    throw error
  }
  if (typed === own) return true
  if (main === true) throw new Error(`started as ${argv1}, which is ${typed === null ? 'no file path' : 'another file'}; start it by its path`)
  return false
}

/** F168 P1: the words of a run that keeps its own copy because HEAVY_RUN_OWN_COPY=1 (it says so). */
export const OWN_COPY_WHY = 'HEAVY_RUN_OWN_COPY=1'

/**
 * F168 P1: why a copy started here runs itself and not the main checkout's, or null when it may run the main checkout's: a gate, its
 * reruns, the daily run and the hold-place holder (HEAVY_RUN_FIRST: the branch's own copy, which land.ps1 checks out at the head in its
 * gate worktree), a run under another (HEAVY_RUN_HELD), a lock of its own (HEAVY_RUN_LOCK, the tests'), a lock folder other than the temp
 * folder (HEAVY_RUN_LOCK_DIR, a test's; chat 1's review, P1-4), or HEAVY_RUN_OWN_COPY=1. PURE but for the temp folder's name.
 */
export function ownCopyWhy(env = process.env, temp = os.tmpdir()) {
  if (env.HEAVY_RUN_FIRST === '1') return 'a gate (HEAVY_RUN_FIRST)'
  if (env.HEAVY_RUN_HELD === '1') return 'a run under another (HEAVY_RUN_HELD)'
  if (env.HEAVY_RUN_LOCK) return 'a lock of its own (HEAVY_RUN_LOCK)'
  const plain = (folder) => path.resolve(folder).toLowerCase().replace(/[\\/]+$/, '')
  if (env.HEAVY_RUN_LOCK_DIR && plain(env.HEAVY_RUN_LOCK_DIR) !== plain(temp)) return 'a lock folder of its own (HEAVY_RUN_LOCK_DIR)'
  if (env.HEAVY_RUN_OWN_COPY === '1') return OWN_COPY_WHY
  return null
}

/**
 * F168 P1: the main checkout's copy of the file `self` (in a checkout's tools folder) when that checkout is a worktree: `{ copy }`, or
 * `{ copy: null, why }` when the main checkout has none; null when it is the main checkout itself, a clone or no git checkout. It reads the
 * worktree's .git file and its commondir (no git program: this runs at every start).
 */
export function mainCopyOf(self = SCRIPT) {
  const checkout = path.dirname(path.dirname(self))
  let common
  try {
    // A main checkout's (and a clone's) .git is a folder, which cannot be read as a file; a worktree's is a file naming its gitdir.
    const found = /^gitdir:\s*(.+?)\s*$/m.exec(readFileSync(path.join(checkout, '.git'), 'utf8'))
    if (found === null) return null
    const gitdir = path.resolve(checkout, found[1])
    // Only a worktree's gitdir has a commondir (a submodule's or a separate git folder's has none).
    common = path.resolve(gitdir, readFileSync(path.join(gitdir, 'commondir'), 'utf8').trim())
  } catch {
    return null
  }
  // A bare repository's worktree has no main checkout.
  if (path.basename(common).toLowerCase() !== '.git') return null
  const main = path.dirname(common)
  const copy = path.join(main, 'tools', path.basename(self))
  return existsSync(copy) ? { copy } : { copy: null, why: `the main checkout (${main}) has no tools/${path.basename(self)}` }
}

const HOLD_FLAGS = ['--watch', '--until', '--lock', '--max-ms']
const USAGE = 'Usage: node tools/one-at-a-time.mjs <label> -- <command and its arguments>'
const HOLD_USAGE = 'Usage: node tools/one-at-a-time.mjs --hold-place <ms> [--watch <pid>] [--until <file>] [--lock <file>] [--max-ms <ms>]'

/** B1920's switches: the only names a switches file may hold (F168 P1, chat 1: a name this copy does not know is refused). */
export const SWITCHES = Object.freeze(['HEAVY_RUN_STRIP_FENCE', 'HEAVY_RUN_LOW_START'])

/** The names in the switches file `file` that are no switch of this copy; none when there is no file or one switchOn cannot read. */
export function unknownSwitches(file = SWITCH_FILE) {
  let words
  try {
    words = JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return []
  }
  if (words === null || typeof words !== 'object' || Array.isArray(words)) return []
  return Object.keys(words).filter((name) => !SWITCHES.includes(name))
}

/**
 * F168 P1: the command line, as one entry another copy can run in its own process: `<label> -- <command...>`, or land.ps1's
 * `--hold-place <ms>` with its flags. Its exit code. An unknown argument, a flag given twice, or a flag whose value is missing or is
 * another flag is refused (2) and named: a newer copy's words are never misread here; so is a switches file beside this copy that names a
 * switch it does not know.
 */
export async function cli(argv, { say = (line) => process.stderr.write(`${line}\n`), switches = SWITCH_FILE } = {}) {
  const words = [...argv]
  const unknown = unknownSwitches(switches)
  if (unknown.length > 0) {
    say(`one-at-a-time: ${switches} names a switch this copy does not know (${unknown.join(', ')}): nothing was started`)
    return 2
  }
  if (words[0] === '--hold-place') {
    const at = Number(words[1])
    if (!Number.isInteger(at) || at <= 0) {
      say(HOLD_USAGE)
      return 2
    }
    const given = {}
    for (let place = 2; place < words.length; place += 2) {
      const [flag, value] = [words[place], words[place + 1]]
      if (!HOLD_FLAGS.includes(flag)) {
        say(`one-at-a-time: unknown argument ${JSON.stringify(flag)}: nothing was started\n${HOLD_USAGE}`)
        return 2
      }
      if (flag in given) {
        say(`one-at-a-time: ${flag} is given twice: nothing was started\n${HOLD_USAGE}`)
        return 2
      }
      if (value === undefined || value.startsWith('--')) {
        say(`one-at-a-time: ${flag} has no value: nothing was started\n${HOLD_USAGE}`)
        return 2
      }
      given[flag] = value
    }
    const watch = Number(given['--watch'])
    const maxMs = Number(given['--max-ms'])
    await holdPlace({ at, watch: Number.isInteger(watch) && watch > 0 ? watch : null, until: given['--until'] ?? null, lock: given['--lock'] || null, maxMs: Number.isFinite(maxMs) && maxMs > 0 ? maxMs : null })
    return 0
  }
  if (typeof words[0] === 'string' && words[0].startsWith('-')) {
    say(`one-at-a-time: unknown argument ${JSON.stringify(words[0])}: nothing was started\n${USAGE}`)
    return 2
  }
  const [label, dashes, ...command] = words
  if (!label || dashes !== '--' || command.length === 0) {
    say(USAGE)
    return 2
  }
  return runOneAtATime({ label, command })
}

/**
 * F168 P1: a start of this file: the main checkout's copy's `cli` when this is a worktree's copy and ownCopyWhy has no reason against it,
 * else this copy's own. `load(file)` imports a copy (the tests' seam). Its exit code.
 */
export async function startHere(argv, { env = process.env, self = SCRIPT, say = (line) => process.stderr.write(`${line}\n`), load = (file) => import(pathToFileURL(file).href) } = {}) {
  const label = argv[0]
  const runs = typeof label === 'string' && !label.startsWith('-') && argv[1] === '--'
  const here = runs ? mainCopyOf(self) : null
  if (here !== null) {
    const why = ownCopyWhy(env)
    if (why === OWN_COPY_WHY) say(`one-at-a-time: ${label} runs this worktree's own copy of the queue (${OWN_COPY_WHY}), not the main checkout's${here.copy ? ` (${here.copy})` : ''}`)
    else if (why === null && here.copy === null) say(`one-at-a-time: ${label} runs this worktree's own copy of the queue: ${here.why}`)
    else if (why === null) {
      let main = null
      try {
        main = await load(here.copy)
      } catch (error) {
        say(`one-at-a-time: ${label} could not load the main checkout's copy (${here.copy}: ${String(error.message).split('\n')[0]}), so it runs this worktree's own copy`)
      }
      if (main !== null && typeof main.cli !== 'function') {
        say(`one-at-a-time: ${label} runs this worktree's own copy of the queue: the main checkout's copy is older (it has no cli): ${here.copy}`)
        main = null
      }
      if (main !== null) {
        say(`one-at-a-time: ${label} runs the main checkout's copy of the queue (${here.copy})`)
        return main.cli(argv)
      }
    }
  }
  return cli(argv)
}

let direct = false
try {
  direct = startedDirectly()
} catch (error) {
  process.stderr.write(`one-at-a-time: cannot tell whether it was started itself, so nothing was started: ${error.message}\n`)
  process.exit(1)
}
if (direct) {
  startHere(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error) => {
      process.stderr.write(`one-at-a-time: ${error.stack ?? error}\n`)
      process.exit(1)
    },
  )
}
