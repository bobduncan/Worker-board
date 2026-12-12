// B1302 (the fix of X211): a read-only look at the PC's one-heavy-run-at-a-time queue (tools/one-at-a-time.mjs), so a rule can
// tell a worker that waits its turn for a test run from one that is stuck. The tool's lock file, its slot files and its
// `.queue` folder of tickets are read as they are (its own lockPath, slotPath, slotCountOf, whyStale and aheadOf: never a
// copy of them), and nothing is written or removed here: the runs themselves clean up what is stale. The tool is handed in
// (`tool`, the module of tools/one-at-a-time.mjs): the server imports it when it reads the queue, so a board folder made
// without tools/ (the tests' copies) simply has no queue to read.

import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { performance } from 'node:perf_hooks'

import { valueOf } from './work/item.mjs'
import { namesStep } from './work/stepNames.mjs'

/** What a lock or a ticket file says, `{ pid, label, cwd, startedAt, first }` with a live pid, or null (unreadable, not a run, gone). */
function readRun(file, read) {
  try {
    const info = JSON.parse(read(file, 'utf8'))
    if (Number.isInteger(info?.pid) && info.pid > 0 && Number.isFinite(Date.parse(info.startedAt))) return info
  } catch {
    // gone or not a run's file
  }
  return null
}

/**
 * The runs of the queue now, in the order they go: first the ones that hold a slot (`state: 'running'`), then the tickets
 * (`state: 'waiting'`) in the order the tool serves them. `{ cwd, label, state, since, ahead }` each: `since` the time it
 * began (ms; a ticket's is when it came), `ahead` how many runs go before it (the ones running and the tickets served
 * first; 0 for a run that runs). Only runs whose process lives (a lock the tool calls stale is none); an empty list when
 * there is no queue or it cannot be read. `tool` the tool's module; `env`, `now`, `runs` (pidRuns), `read` and `list` are the tests' seams.
 * F56: `landing`, the landing lock as `lockHolder` reads it (or null): a run of a landing gate's folder (`<temp>/land-gate-xxxxxxxx`,
 * tools/land.ps1) is read as the lock's branch (`asLandingRun`), so a worker that waits for its own landing gate is no stale checkpoint.
 */
export function readTestQueue({ tool, env = process.env, now = Date.now(), runs = tool.pidRuns, read = readFileSync, list = readdirSync, landing = null }) {
  return collectTestQueue({ tool, env, now, runs, read, list }).map(run => asLandingRun(run, landing))
}

function collectTestQueue({ tool, env, now, runs, read, list }) {
  const { BEAT_STALE_MS, TICKET_MAX_AGE_MS, lineFolders, lockPath, orderEntry, queueOrder, settleRoomOf, slotCountOf, slotPath, slotsOf, ticketsIn, whyStale } = tool
  const file = lockPath(env)
  const found = []
  const running = []
  for (let n = 1, count = slotCountOf(file, slotsOf(env)); n <= count; n += 1) {
    const info = readRun(slotPath(file, n), read)
    if (info !== null && whyStale(info, now, runs) === null) running.push(info)
  }
  // F39: a holder's `startedAt` moves with every beat; `since` keeps when it took the slot.
  for (const info of running) found.push({ cwd: info.cwd ?? '', label: info.label ?? '', state: 'running', since: Date.parse(info.since ?? info.startedAt), ahead: 0 })
  // F39: a ticket whose process is gone, whose beat is older than 5 minutes, or an old copy's (no beat) older than 3 hours is dropped by the
  // runs themselves; here it is only left out, never removed.
  const live = info => {
    const beat = Date.parse(info.beat)
    return runs(info.pid) && (Number.isFinite(beat) ? now - beat <= BEAT_STALE_MS : now - Date.parse(info.startedAt) <= TICKET_MAX_AGE_MS)
  }
  // Ticket order (2026-11-30): the tool's own reader (each ticket once), so a run that moves between the queue and the settle room is
  // never missing here and never twice. One that cannot be read now has nothing to show and is left out.
  const ticketsOf = folders => ticketsIn(folders, { read, list }).filter(one => one.copies.some(copy => copy.info !== null && live(copy.info)))
    .map(one => ({ ...one, info: one.copies.find(copy => copy.info !== null && live(copy.info)).info }))
  const line = ticketsOf(lineFolders(file))
  // A ticket in both is on its way: it counts in the queue.
  const settlesOnly = one => one.copies.every(copy => path.dirname(copy.file) === path.normalize(settleRoomOf(file)))
  const tickets = line.filter(one => !settlesOnly(one))
  // Chat 1's deadlock of 2026-11-28: a run that gave way and settles waits in the tool's settle room, never in the queue. One whose
  // run holds a slot or has a ticket in the queue is counted there.
  const settling = line.filter(settlesOnly).filter(one => !running.some(run => run.pid === one.info.pid) && !tickets.some(ticket => ticket.info.pid === one.info.pid))
  // P4: each ticket as the helper itself reads it (its orderEntry: a settling run goes after every gate), so the view shows the order
  // runs go in. B1772: the settle room's tickets are ranked with the queue's, as the helper's own line counts them: a run that gave
  // way keeps its first moment, so it may well go before runs that wait in the queue.
  const ranked = [...tickets, ...settling]
  const order = queueOrder(ranked.map(one => orderEntry(one.name, one.info)))
  // In the order they go (F39's queueOrder), not the order of the file names.
  for (const [index, entry] of order.entries()) {
    const one = ranked.find(ticket => ticket.name === entry.name)
    const { info } = one
    // A run that already holds a slot has left the queue (its ticket goes when it takes its turn): not counted twice.
    if (running.some(run => run.pid === info.pid)) continue
    // P4, core review 4: a run that gave way to a gate waits since it first came, and says how often it gave way.
    found.push({ cwd: info.cwd ?? '', label: info.label ?? '', state: 'waiting', ...(settling.includes(one) ? { settles: true } : {}), since: Date.parse(info.gaveWaySince ?? info.startedAt), ahead: running.length + index, ...gaveWayOf(info) })
  }
  // S3: the runs that wait for an idle PC (the tool's idle room), after every ticket, oldest first: `idle` marks them, and `since` is
  // when they came, so the board can say "waiting for an idle PC since 14:02". One that holds a slot or stands in the queue for its
  // one look is counted there.
  if (typeof tool.idleRoomOf === 'function') {
    const idle = ticketsOf([tool.idleRoomOf(file)]).filter(one => !running.some(run => run.pid === one.info.pid) && !tickets.some(ticket => ticket.info.pid === one.info.pid))
    idle.forEach(({ info }, index) => {
      found.push({ cwd: info.cwd ?? '', label: info.label ?? '', state: 'waiting', idle: true, since: Date.parse(info.gaveWaySince ?? info.startedAt), ahead: running.length + order.length + index, ...gaveWayOf(info) })
    })
  }
  return found
}

/** P4: how often a waiting run gave way to a gate in a row (its ticket's `gaveWay`), as `{ gaveWay }`, or nothing. */
const gaveWayOf = info => (Number.isInteger(info?.gaveWay) && info.gaveWay > 0 ? { gaveWay: info.gaveWay } : {})

/** F56: the folder of a landing's gate, as tools/land.ps1 names it in the temp folder: `land-gate-` and 8 hex characters. */
export const LAND_GATE = /^land-gate-[0-9a-f]{8}$/

/**
 * F56: a run whose folder is a landing gate's (no step's folder matches it) is read as the landing lock's `branch` (`landing`, as
 * src/landing.mjs `lockHolder` gives it): its `cwd` becomes the branch, so `isFolderOf` finds the step id in it (b1442-sandbox is
 * B1442's), and `gate` keeps the folder. Without a lock, or a lock whose branch is not known, the run is as it was; a branch without a
 * step id stays unmatched. Its mod check runs in that folder's mods\workers and is read the same way. Any other run is as it was. PURE.
 */
export function asLandingRun(run, landing) {
  const gate = String(run?.cwd ?? '').replace(/[\\/]mods[\\/]workers[\\/]?$/i, '')
  if (!LAND_GATE.test(baseOf(gate))) return run
  const branch = typeof landing?.branch === 'string' ? landing.branch.trim() : ''
  if (branch === '' || branch === 'unknown') return run
  return { ...run, cwd: branch, gate }
}

/** A folder's key for the memory of when it was last seen in the queue: its path, lower case, with "/" (Windows paths match whatever their case or slash). */
export const folderKey = cwd => String(cwd ?? '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()

/** The last part of a folder's path, lower case: `check-b1279`, `worker-board-b1297`. */
const baseOf = cwd => folderKey(cwd).split('/').at(-1) ?? ''

/**
 * Whether a folder is a step's own, by the board's one rule (`namesStep`, src/work/stepNames.mjs: `worker-board-b1302`, `check-b1279`,
 * `check-b1279-before`, `wt-b917b`; b12 is not b123's), for each of `ids` (the step's own and the one a Quality Assurance task checks). PURE.
 */
export function isFolderOf(cwd, ids) {
  const base = baseOf(cwd)
  return ids.some(id => namesStep(base, id))
}

/** B1593 (X268): the seen memory's key of a run's label, beside its folder's: `label:` and the label, lower case. */
const LABEL_KEY = 'label:'
const labelKey = label => `${LABEL_KEY}${String(label ?? '').trim().toLowerCase()}`

/**
 * B1593 (X268: Worker 8's runs for B1582 were started from the project folder, labelled b1582-mutant2): whether a run of the queue
 * is a step's, by its folder (`isFolderOf`) OR its label (`namesStep`: b1582-mutant2 is B1582's, b15820 is not). PURE.
 */
export function isRunOf(run, ids) {
  const label = String(run?.label ?? '').trim()
  return isFolderOf(run?.cwd, ids) || (label !== '' && ids.some(id => namesStep(label, id)))
}

/**
 * B1916 (B1643's check: one matching, never a copy): the ids a step's runs are known by: its own id and, for a Quality Assurance task,
 * the id of the step it checks (`Checks`). The Supervisor's `testQueueOf` (watch.mjs) and the worker rows (state.mjs) both match by it.
 */
export const runIdsOf = item => [valueOf(item, 'Id'), valueOf(item, 'Checks')]

/** B1643: how a step's runs rank: one that holds a slot, then one in the line, then one that waits for an idle PC (S3). */
const runRank = one => (one.state === 'running' ? 0 : one.idle === true ? 2 : 1)
const aheadOf = one => (Number.isFinite(one?.ahead) ? one.ahead : 0)

/**
 * B1643: the run a worker's row shows of its step (`runs`, as `readTestQueue` gives them), matched as the Supervisor's `testQueueOf` matches
 * them (`isRunOf`, `ids`: the step's own id and the one its Quality Assurance task checks), or null: one that holds a slot first, then the
 * first in the line (the fewest runs ahead of it, so its place is the one it has), then one that waits for an idle PC; the oldest of equals.
 * The Supervisor keeps its own pick (the oldest waiting run, chat 1's review: an alarm's behaviour does not change for a display step);
 * the two differ wherever the line's order is not the order the runs came in: a run that gave way and came back, a gate's ticket of the
 * same step that goes first within its lead (FIRST_LEAD_MS), an old copy's ticket (not fair). PURE.
 */
export function stepRunOf(runs, ids) {
  const named = (ids ?? []).filter(id => typeof id === 'string' && id.trim() !== '')
  if (named.length === 0) return null
  const lineOrder = (a, b) => (a.state === 'waiting' && b.state === 'waiting' && a.idle !== true && b.idle !== true ? aheadOf(a) - aheadOf(b) : 0)
  return (runs ?? []).filter(one => isRunOf(one, named)).sort((a, b) => runRank(a) - runRank(b) || lineOrder(a, b) || a.since - b.since)[0] ?? null
}

/**
 * B1643: a waiting run's place in the line, counted over the runs that wait in it alone (never the ones running, never the idle room's):
 * 1 is the next to start, with any number of slots. Null for a run that runs or waits for an idle PC. PURE.
 */
export function placeOf(run, runs) {
  if (run?.state !== 'waiting' || run.idle === true) return null
  return 1 + (runs ?? []).filter(one => one !== run && one.state === 'waiting' && one.idle !== true && aheadOf(one) < aheadOf(run)).length
}

/**
 * B1643: each worker's run of the queue, for its row's status: `workers` `[{ name, ids }]`, `runs` as `readTestQueue` gives them. A run
 * that fits no worker (a chat's own run, the big suite) or more than one (a label that names two steps) shows on no row. Answers a Map
 * of the worker's name to `{ run, place }`, for the workers that have a run. PURE.
 */
export function workerRunsOf(workers, runs) {
  const list = Array.isArray(runs) ? runs : []
  const ones = list.filter(run => (workers ?? []).filter(worker => isRunOf(run, (worker.ids ?? []).filter(id => typeof id === 'string' && id !== ''))).length === 1)
  const out = new Map()
  for (const worker of workers ?? []) {
    const run = stepRunOf(ones, worker.ids)
    if (run !== null) out.set(worker.name, { run, place: placeOf(run, list) })
  }
  return out
}

/** B1593: the seen memory's keys of a run: its folder's (`folderKey`) and, with a label, its label's. */
export const seenKeysOf = run => [folderKey(run?.cwd), ...(String(run?.label ?? '').trim() === '' ? [] : [labelKey(run.label)])]

/** B1593: whether a key of the seen memory (a folder's, or a label's) is a step's, as `isRunOf` reads a run. PURE. */
export function isSeenKeyOf(key, ids) {
  const text = String(key ?? '')
  return text.startsWith(LABEL_KEY) ? ids.some(id => namesStep(text.slice(LABEL_KEY.length), id)) : isFolderOf(text, ids)
}

/** B1643: how often the board reads the test queue for the worker rows (one read took 54 to 71 ms on this PC). */
export const TEST_READ_EVERY_MS = 15_000
/** B1643: the stall log's job and the marks' job of that read: a stall it held says "held by the test queue's read 0.4 s". */
export const TEST_READ_JOB = 'test queue'
export const TEST_READ_WORDS = 'test queue read'
/** B1643: how many read times are kept for the measure (`times()`). */
const TIMES_KEPT = 20
/** B1916: a read over this many ms on the main thread is too long: past it the read should leave the board's main thread. */
export const TEST_READ_SLOW_MS = 300

/** B1916: the median and the longest of read times, `{ count, median, longest }` in ms (rounded to 0.1), or null for none. PURE. */
export function readMeasure(times) {
  const sorted = (times ?? []).filter(Number.isFinite).sort((a, b) => a - b)
  if (sorted.length === 0) return null
  const mid = sorted.length >> 1
  const median = sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
  const round = ms => Math.round(ms * 10) / 10
  return { count: sorted.length, median: round(median), longest: round(sorted.at(-1)) }
}

/** B1916: the board log's line of the measure: "B1916: the test queue's first 20 reads in this board: median 61.2 ms, longest 88.0 ms (read every 15 s)". */
export function measureWords(times) {
  const measure = readMeasure(times)
  return measure === null ? 'B1916: no read of the test queue was timed yet.' : `B1916: the test queue's first ${measure.count} reads in this board: median ${measure.median} ms, longest ${measure.longest} ms (read every ${TEST_READ_EVERY_MS / 1000} s).`
}

/**
 * B1643: the board's one kept read of the test queue, for the worker rows' test status. `look()` reads it (`read`, synchronous:
 * `readTestQueue`) as a job of the stall log (`begin('job', TEST_READ_WORDS)`) whose time on the main thread is that job's block
 * (`block('read', ms)`, rebuildMarks `job(TEST_READ_JOB)`), and keeps `{ runs, at }`; a read that fails keeps null, so no row shows a test
 * status on a guess. `view()` answers the kept read (never reads); `times()` the last 20 reads' ms. The server calls `look()` on a timer
 * of its own every TEST_READ_EVERY_MS, never inside a state build or a work call. The clocks are the tests' seams.
 */
export function testQueueKeeper({ read, now = Date.now, clock = () => performance.now(), begin = () => () => {}, block = () => {}, log = () => {} }) {
  let kept = null
  let failed = false
  let reads = 0
  const times = []
  return {
    look() {
      const end = begin('job', TEST_READ_WORDS)
      const at = clock()
      try {
        const runs = read()
        kept = { runs: Array.isArray(runs) ? runs : [], at: now() }
        failed = false
      } catch (error) {
        kept = null
        // Said once per spell of failures, not every 15 s.
        if (!failed) log(`B1643: the test queue could not be read (${error?.message ?? error}): the worker rows show no test status until it can.`)
        failed = true
      } finally {
        const ms = clock() - at
        block('read', ms)
        times.push(ms)
        if (times.length > TIMES_KEPT) times.shift()
        reads += 1
        // B1916 (B1643's check: the measure in the running board): the board's own log says the median and longest of its first 20
        // reads once per start, and every read over TEST_READ_SLOW_MS (the line past which the read would leave the main thread).
        if (reads === TIMES_KEPT) log(measureWords(times))
        if (ms > TEST_READ_SLOW_MS) log(`B1916: a read of the test queue took ${Math.round(ms)} ms, over ${TEST_READ_SLOW_MS} ms: it should leave the board's main thread.`)
        end()
      }
      return kept
    },
    view: () => kept,
    times: () => [...times],
  }
}
