// B404: the board's background loops (the look, the reconciler, approve-recaps, the check after a report, ...) used to
// swallow their errors: one that kept failing stopped delivery while the page looked healthy. Each loop now runs
// through `loops.run(name, fn)`, which keeps its last success, its last error and how many runs failed in a row, and
// writes each new error to a log file; `loops.failing()` is what the page shows in its head ("delivery failing since
// 23:10"). A loop that throws is never stopped: its next run goes on as before.

import { appendFile, mkdir, stat, rename } from 'node:fs/promises'
import { dirname } from 'node:path'

import { holderLine } from './work/holders.mjs'

/** The words the page uses for each loop. A loop without one is shown by its name. */
export const LOOP_WORDS = {
  look: 'the board\'s look',
  'golive-line': 'the go-live line\'s look',
  'golive-coverage': 'the go-live line\'s check of a go',
  reconcile: 'delivery',
  'approve-recaps': 'approving recaps',
  check: 'the check after a report',
  'stuck-checks': 'running a stuck check again',
  measure: 'measuring the tasks',
  cpu: 'CPU for Claude',
  // S4 (PC plan): the core map read at start, and the mode file the heavy-run queue reads.
  'cpu-topology': 'reading the PC\'s core map',
  'cpu-mode': 'writing the heavy-run queue\'s mode file',
  request: 'answering the page',
  // B446: after a chat's checked, and the pictures of an idea.
  guard: 'the goal guard',
  // B528: an evaluation that has not ended, asked of the partner again.
  'evaluate-again': 'asking an evaluation again',
  // B1669: the goals whose guard could not run while the partner's chat was missing (src/guardWaiting.mjs).
  'guard-waiting': 'the goal guards that waited for the partner\'s chat',
  'goal-demo': 'asking the partner for the goal demo',
  // T17.1: a next try of the recap's round that turned done, told to the partner.
  'recap-round': 'telling the partner a next try of the recap is done',
  picture: 'making a picture',
  // B467: reads that were taken for "nothing there" when they failed. `evaluations` runs on a move on the Focus page
  // and shows until the next move reads them; the last three are read once, at the start, and show until the board
  // starts again.
  evaluations: 'reading the evaluations that run',
  'chat-list': 'reading the list of chats for the CPU',
  // B465: the board's list of stuck states (the supervisor's repair rules, src/supervisor).
  sync: 'the board\'s sync check',
  // B1708: a failed save of one of the sync check's two files (supervisor/loop.mjs `keep`), until that file's next good save.
  'sync-file': 'keeping what the sync check told',
  'supervisor-file': 'keeping what the supervisor saw',
  // The supervisor (spec 2026-10-24): its findings filed as incidents, and the incidents whose fix is done.
  incidents: 'filing the supervisor\'s incidents',
  'incidents-fixed': 'marking the fixed incidents',
  // Part 2: the sweep of the supervisor's chat, its schedule and Check now.
  sweep: 'the supervisor\'s sweep',
  'app-folder': 'following the app\'s folder',
  'design-kinds': 'reading the kinds of idea',
  history: 'reading the other board\'s task times',
  'bridge-note': 'telling the chats where the board is',
  // T5.2 A6b (chat 1's review of B467): the chat home's rules files, read for the note on top; shown until a read goes well again.
  'home-files': 'reading the chat home\'s rules files',
  // P3 (chat 3's merge, 2026-11-30, B467): the go-live line's runner reads the pause file and a step's own file each round; a read that
  // fails is logged here, a missing file counts as none.
  'golive-pause': 'reading the pause file for the go-live line',
  'golive-step': 'reading a go-live step\'s own file',
  'line-git': 'asking git whether a branch for the go-live line is on origin at its head, with no worktree left',
  'golive-line': 'the go-live line\'s look',
  'golive-line-read': 'reading the go-live line for the page',
  // F74: the put-down's push check, asked of git before a `step` or `block` call enters the store's queue (server.mjs `pushedAheadOf`).
  'put-down-push': 'asking git whether a put-down step\'s commit is on the remote',
  // B640: the newest limit readings of the chats, kept with the project.
  'limit-readings': 'keeping the limit readings',
  // T13: the chats' last reports, kept in data/reports.json so a restart keeps each chat's state.
  'reports-file': 'keeping the chats\' last reports',
  // T9.3 part 1: whether each kind of asset's provider can work.
  providers: 'checking the asset providers',
  // Part C: the board's queue of the chats' asset requests (src/assetQueue.mjs).
  assets: 'making the asked assets',
  // B454: the board's look at its own new version.
  'self-update': 'starting the new version by itself',
  // T13 part 4: the board opens a chat when none runs and work waits for one.
  opener: 'opening a chat when none runs',
  // B1668: the words no sender sends again whose write failed, written again at each look (store.mjs `writeKept`).
  'kept-words': 'saving the words for the chats',
  // B1502: the read of the board's state in the background after a chat's first calls following its clear.
  'state-revalidate': 'reading the board again after a chat\'s clear',
}

/** The page's words for a loop; `check:<id>` is the check after the report of that step. */
export const wordsOf = name => LOOP_WORDS[name] ?? (String(name).startsWith('check:') ? `the check of ${String(name).slice(6)}` : name)

/** B826: a loop run through `single` that runs longer than this is shown as failing, and the next tick runs again. */
export const STALE_MS = 10 * 60_000

/** B1049: a loop failing with a busy file this long in a row gets its file's holders looked up. */
export const HOLDER_AFTER_MS = 2 * 60_000
/** Round 3: the second busy failure of a file, at least this long after the first, gets the lookup (the real 11-04 pairs came 113 to 120 s apart). */
export const HOLDER_FIRST_MS = 60_000
/** B1049: the holders of one file are looked up at most this often. */
export const HOLDER_EVERY_MS = 60_000
const BUSY_WORDS = /^(EPERM|EBUSY|EACCES)\b/

/**
 * B1049: the files an error of a busy file names ("EPERM: operation not permitted, rename 'a.json.57736.deadbeef.tmp' ->
 * 'a.json'"): the quoted paths, without the board's own temp files (write.mjs besideOf). Empty for any other error.
 */
export function pathsOf(message) {
  const text = String(message ?? '')
  if (!BUSY_WORDS.test(text)) return []
  return [...text.matchAll(/'([^']+)'/g)].map(one => one[1]).filter(file => !/\.\d+\.[0-9a-f]{8}\.tmp$/.test(file))
}

/** At most this many bytes in the log file; a larger one is moved to `<file>.1` (one older file is kept). */
export const LOG_MAX_BYTES = 1_000_000

const messageOf = error => (error instanceof Error ? error.message : String(error))
const firstLine = error => messageOf(error).split('\n')[0].trim()

/** One line of the log file: the time (UTC), the loop, the error's first line. */
export function logLine(at, name, error) {
  return `${new Date(at).toISOString()} ${name}: ${firstLine(error).slice(0, 500)}\n`
}

/**
 * B446: an error's words without their random part, to tell a new error from the same one again: the name of a file
 * written beside its place (`<file>.<pid>.<random>.tmp`, write.mjs `besideOf`) differs on every run.
 */
export const errorKey = message => String(message).replace(/\.\d+\.[0-9a-f]{8}\.tmp\b/g, '.tmp')

/** B446: one error for a failure and the failure of what was done after it (`what`), in both their words. */
export const afterError = (error, later, what) => new Error(`${firstLine(error)}; ${what}: ${firstLine(later)}`, { cause: error })

/** B446: an error with what it was about first (a step's id), for a loop that runs for many. */
export const aboutError = (about, error) => new Error(`${about}: ${firstLine(error)}`, { cause: error })

/** Writes a line to the log file, moving a full one aside first; never throws. */
export function fileLog(file, { maxBytes = LOG_MAX_BYTES } = {}) {
  let queue = Promise.resolve()
  return line => {
    queue = queue.then(async () => {
      await mkdir(dirname(file), { recursive: true })
      const size = await stat(file).then(one => one.size, () => 0)
      if (size + line.length > maxBytes) await rename(file, `${file}.1`).catch(() => {})
      await appendFile(file, line)
    }).catch(() => {})
    return queue
  }
}

/**
 * The record of the loops. `now` is the clock; `write(line)` takes a log line (fileLog, or a test's list). A failing
 * loop's line is written when its error is new (another message than the last, its random part aside: `errorKey`), so
 * a loop failing every refresh writes once, not every few seconds; after a success, its next failure is new again.
 * B934: `track(name, fn)` runs each run, so the stall log (stalls.mjs) names the loops that ran during a stall.
 */
export function loopRecord({ now = Date.now, write = () => {}, track = (name, fn) => fn(), holders = null } = {}) {
  const loops = new Map()
  // B446: the words (without their random part) of each loop's last line in the log, until it succeeds again.
  const logged = new Map()
  const of = name => {
    if (!loops.has(name)) loops.set(name, { name, lastOk: null, lastError: null, errorAt: null, failingSince: null, busySince: null, busyAt: null, failures: 0, runs: 0, ended: 0, okRun: 0 })
    return loops.get(name)
  }

  /**
   * B1907: counts a pass of `name` without judging its health (the reconcile pass keeps its own succeeded/failed): `runs` counts it
   * when it begins, and the answer, called when the pass ends (`ok` true when it ran through), counts it ended and, when ok, makes
   * it the newest ok run (`okRun`, the highest index of a run that ended ok, also when an older run ends after it).
   */
  function pass(name) {
    const one = of(name)
    const index = ++one.runs
    return ok => {
      one.ended += 1
      if (ok === true) one.okRun = Math.max(one.okRun, index)
    }
  }

  // B1049: `holders(files)` (holders.mjs fileHolders: read-only) names what holds the files a busy loop fails on. The lookups
  // that run now, and when each file was last looked up.
  const looking = new Set()
  const lookedAt = new Map()
  // Round 2: the busy streak (`busySince`) is apart from `failingSince`: a no-op success between two failures (measure returns at
  // once while a measure runs) ends the failing, not the streak, so a file busy every few minutes still reaches the lookup.
  function lookUp(one, message, at) {
    if (holders === null || one.busySince === null || at - one.busySince < HOLDER_FIRST_MS) return
    if (looking.size > 0) return // one lookup in flight at a time (each starts a PowerShell)
    const files = pathsOf(message).filter(file => !(at - (lookedAt.get(file) ?? -Infinity) < HOLDER_EVERY_MS))
    if (files.length === 0) return
    for (const file of files) lookedAt.set(file, at)
    const lookup = Promise.resolve().then(() => holders(files)).then(
      list => { if (one.failures > 0 && one.busySince !== null) one.holders = Array.isArray(list) && list.length > 0 ? list : undefined },
      () => {},
    ).finally(() => looking.delete(lookup))
    looking.add(lookup)
  }

  /** Notes a failure of `name` (also for a loop that does not run through run()); `at` is when it began failing. */
  function failed(name, error, at = now()) {
    const one = of(name)
    const whole = firstLine(error)
    const message = whole.slice(0, 300) || 'unknown error'
    if (BUSY_WORDS.test(whole)) {
      one.busySince ??= at
      one.busyAt = at
    } else {
      // Round 2 (the review): a failure of another kind (EPERM turned ENOENT) ends the busy streak, so the line never keeps
      // "held by …" beside an error that no program causes.
      one.busySince = null
      one.busyAt = null
      delete one.holders
    }
    if (one.failures === 0) one.failingSince = at
    one.failures += 1
    if (logged.get(name) !== errorKey(message)) write(logLine(at, name, message))
    logged.set(name, errorKey(message))
    one.lastError = message
    one.errorAt = at
    lookUp(one, whole, now()) // the whole line: a long path would lose its file name in the cut message
  }

  /** Notes a success of `name`: the loop is healthy again. */
  function succeeded(name) {
    const one = of(name)
    one.lastOk = now()
    one.failures = 0
    one.failingSince = null
    // The busy streak ends, with its names, once the file has been free for over HOLDER_AFTER_MS (a no-op success between two busy failures does not end it).
    if (one.busySince === null || now() - one.busyAt > HOLDER_AFTER_MS) {
      one.busySince = null
      one.busyAt = null
      delete one.holders
    }
    // B446: the same error after a success is a new failure, and logged again.
    logged.delete(name)
  }

  /** Runs `fn` as loop `name`: its outcome is recorded; it never throws. Answers fn's value, or undefined on an error. */
  async function run(name, fn) {
    const end = pass(name)
    try {
      const value = await track(name, fn)
      succeeded(name)
      end(true)
      return value
    } catch (error) {
      failed(name, error)
      end(false)
      return undefined
    }
  }

  // B826: the run of each `single` loop that runs now, and the runs it gave up waiting for (hung), each with when it began.
  const running = new Map()
  const hung = new Map()

  /**
   * B826 (X109): runs `fn` as loop `name` as run() does, but one at a time: a call while the last run still runs starts
   * none (so two looks never say the same word). A run older than `staleMs` is hung: the loop shows as failing since it
   * began until it ends, also when a later run succeeds, and the call runs `fn` again, so a hung run never stops the
   * loop; the hung run ending late frees no call while a newer one runs.
   */
  async function single(name, fn, { staleMs = STALE_MS } = {}) {
    const last = running.get(name)
    if (last !== undefined) {
      if (now() - last.since < staleMs) return undefined
      last.error = `still running after ${Math.round(staleMs / 60_000)} min`
      if (!hung.has(name)) hung.set(name, new Set())
      hung.get(name).add(last)
      failed(name, last.error, last.since)
    }
    const mine = { since: now() }
    running.set(name, mine)
    try {
      return await run(name, fn)
    } finally {
      if (running.get(name) === mine) running.delete(name)
      hung.get(name)?.delete(mine)
      if (hung.get(name)?.size === 0) hung.delete(name)
    }
  }

  /** B826: the oldest hung run of `name`, or null. */
  const oldestHung = name => [...(hung.get(name) ?? [])].sort((a, b) => a.since - b.since)[0] ?? null

  /** Every loop, as kept. */
  const all = () => [...loops.values()].map(one => ({ ...one }))

  /**
   * The loops whose last run failed, for the page: `{ name, words, since, error, failures }` each, oldest first. B826: a
   * loop with a hung run is failing since that run began, with its words, until it ends.
   */
  const failing = () => all().filter(one => one.failures > 0 || oldestHung(one.name) !== null)
    .map(one => {
      const stuck = oldestHung(one.name)
      return stuck === null
        ? { name: one.name, words: wordsOf(one.name), since: one.failingSince, error: one.lastError, failures: one.failures, ...(one.holders ? { holders: one.holders } : {}) }
        : { name: one.name, words: wordsOf(one.name), since: stuck.since, error: stuck.error, failures: Math.max(1, one.failures) }
    })
    .sort((a, b) => a.since - b.since)

  /**
   * B1907: what a test's wait for a pass reads (the state's `loops.passes`): per loop `{ started, ended, okRun, lastOk, lastError }`.
   * `started` counts a run when it begins (loops.run does that before its function), so a wait must never read it as "ran":
   * a run began after a mark when its index is above the `started` read at the mark, and it counts once `okRun` (the highest
   * index of a run that ended ok) is above that. The check after a report (`check:<id>`, one loop per step) is left out.
   */
  const passes = () => Object.fromEntries([...loops.values()].filter(one => !one.name.startsWith('check:')).map(one => [one.name, {
    started: one.runs, ended: one.ended, okRun: one.okRun, lastOk: one.lastOk, lastError: one.lastError,
  }]))

  /** B1049: the holder lookups that run now settle (a test awaits it). */
  const lookups = () => Promise.allSettled([...looking]).then(() => undefined)

  return { run, single, pass, failed, succeeded, all, failing, passes, lookups }
}

/** The head's one line for the failing loops, or null when none fails: "Delivery failing since 23:10 (…)". */
export function failingLine(failing, timeOf) {
  if (!Array.isArray(failing) || failing.length === 0) return null
  const [first, ...more] = failing
  const words = String(first.words ?? first.name)
  const lead = `${words.charAt(0).toUpperCase()}${words.slice(1)} failing since ${timeOf(first.since)}`
  const held = holderLine(first.holders, timeOf)
  return `${lead}${first.error ? ` (${first.error})` : ''}${held === '' ? '' : `; ${held}`}${more.length === 0 ? '' : `; also ${more.map(one => one.words ?? one.name).join(', ')}`}`
}

/**
 * B404: waits for `pending` (the reconciler's pass, the running checks) to settle, at most `ms`; answers whether they
 * all did in time. A restart waits on it before the board ends. `sleep` is the clock's wait (a test's own).
 */
export async function settleWithin(pending, ms, sleep = wait => new Promise(done => setTimeout(done, wait))) {
  const all = Promise.allSettled(pending.filter(Boolean)).then(() => true)
  return Promise.race([all, sleep(ms).then(() => false)])
}

/**
 * B1726: waits until `pending()` (the names of what still runs or is not on file) is empty and `notBefore` ms have passed
 * since `from`, `limitMs` after `from` at the latest (`notBefore` when that is longer). It asks anew each time, because the
 * end of a call can start a run, and a run can keep a word. Adds what it saw open to `waited` (a Set); answers `{ ms, cut }`:
 * how long something was open, and what is still open at the end.
 */
export async function restWork({ pending, from, notBefore, limitMs, now, waited = new Set(), pollMs = 100, sleep = wait => new Promise(done => setTimeout(done, wait)) }) {
  const end = from + Math.max(limitMs, notBefore)
  let emptyAt = null
  for (;;) {
    const open = pending()
    for (const name of open) waited.add(name)
    const at = now()
    if (open.length > 0) emptyAt = null
    else emptyAt ??= at
    if ((open.length === 0 && at - from >= notBefore) || at >= end) return { ms: (emptyAt ?? at) - from, cut: open }
    await sleep(Math.min(pollMs, end - at))
  }
}

/**
 * B1726: the end of a planned restart or a shutdown, up to the exit: waits for the open work (`restWork`), then `flush()`es
 * what the work changed, and waits again when something started during that and time is left. `before()` (a shutdown ends
 * Away) is started at once, as the board decides to leave, runs once and has ended before the first flush. Answers `{ ms, waited, cut }`.
 * The caller ends the process right after, without another wait, so nothing starts between the last look and the end.
 */
export async function restBeforeEnd({ pending, flush, before = null, from, notBefore, limitMs, now, sleep, pollMs }) {
  const started = before?.()
  let isStartedAwaited = false
  const waited = new Set()
  let ms = 0
  for (;;) {
    const rest = await restWork({ pending, from, notBefore, limitMs, now, sleep, pollMs, waited })
    // What was open for the longest: a look that finds nothing open keeps the time of the one before.
    ms = Math.max(ms, rest.ms)
    if (!isStartedAwaited) {
      isStartedAwaited = true
      await started
    }
    await flush()
    const open = pending()
    for (const name of open) waited.add(name)
    if (open.length === 0 || now() - from >= Math.max(limitMs, notBefore)) return { ms: open.length === 0 ? ms : now() - from, waited: [...waited], cut: [...new Set(open)] }
  }
}
