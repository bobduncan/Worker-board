// B1139 (X93, 2026-11-24): where a chat's work call waits. The day record (src/workCalls.mjs) times a call from when its handler
// begins, hearing.mjs from the chat's send (the request id's time): on 2026-11-23 the record's slowest was 6.9 s while X93 saw
// 19 s, and the stall log had no stall then, so the wait between the send and the handler was unmeasured. This trace cuts every
// work call into its parts, one line per arrival in a small local file (`data/call-trace.jsonl`, the newest day):
//   sent      the request id's time: the chat's first send of this call (a repeat of the id keeps it)
//   arrived   the board's HTTP handler began on it (the event loop took the request)
//   marks     ms after `arrived` at each named point: lock (the loop lock's check), body (read), known (a repeat looked up),
//             begin (the handler's clock starts here: callStall), fresh (checkFresh), ctx (the call's context), action (the
//             store's answer), decide and handout (turn-ended's hand-over), answered (the answer sent); B1598: `decideWhy`, how
//             the hand-over's decision read the state (kept, or why it read anew: keptDecide.mjs `keptDecideWhy`)
//   with the action, the chat, the status, whether it was a repeat, the rebuilds that started during it (B1767: and `stateBuilds`, those
//   begun before its context was there), whether it was held in its chat's own process (`held`, B1767), the calls in flight at
//   its arrival, and from its send to its answer the jobs that ran and two probes: the event loop's delay and the file system's (a tiny `stat` timed
//   every PROBE_MS, which waits in libuv's threadpool behind every other file read: a full threadpool keeps a call waiting while
//   the loop itself runs free, which the stall log cannot see), and the PC's CPU share.
// Measure only: it changes no order and no answer. PURE but for the clock, the probes and the file, which are handed in.
//
// B1718 (X93: a turn end with 14.6 s in decide, a partner-answer with 12.3 s in action, and nothing said why): the `action` and
// `decide` parts are cut into what the call waited for, in `waits` (`{ action: { <wait>: ms, rest: ms }, decide: {...} }`):
//   queue       waiting for another call: the store's one-at-a-time queue (work/api.mjs `serial`) or the hand-over's (handoverBoard.mjs
//               `inTurn`), from the ask up to the call's own turn
//   build       waiting for a state build (folders.mjs `cached`, the board's readState: one started by this call, or joined)
//   store       reading the work store (work/store.mjs: its listing, stats and files)
//   transcript  reading a chat's transcript (the hand-over's tail)
//   git         a git command (folders.mjs `gitRunner`; the go-live line's, server.mjs `lineGitIn`)
//   lock        the landing lock's read (the loop lock's check comes before the call's action: only its mark `lock` times it)
//   write       writing a file (its open, its text, its close; an append, a delete; the wait for the outbox's write); flush: its flush to disk; rename: putting it
//               in place, with every try Windows refused and the pauses between them (write.mjs)
//   rest        the time in which none of them was under way (the call's own computing, the loop, and what no part times)
// Each wait is the time in which at least one of its kind was under way, so two reads at once count once; the waits of one part
// can overlap one another (a store read inside a state build counts as both), so they may add up to more than the part. Only the
// call's own work is counted: it is carried through every await by an AsyncLocalStorage (`within`), so a state build several calls
// wait for is the work of the call that started it, and a joiner shows it as `build` alone; what runs after the answer
// (server.mjs `afterAnswer`, a report's check, an asset's start), the loop runs a call launches and forgets (`runLaterOf`, server.mjs
// `runLater`), the savers' timers and saves it arms, and a state thread its build starts run outside it (`outsideCall`) and never
// count. A wait that never ends, throws or is cut off ends with its part. A fault of the measuring never changes or fails a call.
// Also per part `cpuParts` (`{ action: { main, other } }`, ms): the board's CPU time in the main thread (process.threadCpuUsage) and in
// all its other threads (process.cpuUsage less the main thread's: the state thread, node's file threads, the garbage collector),
// which every call in flight then shares; `slowFile`, the slowest single file call of the whole call (`{ op, file, ms, poolMs, why }`:
// open, read, write, flush, close, rename or stat (a folder's listing counts as stat; a transcript tail is one read); item, outbox,
// transcript, state (a .json) or other; never a path or a name), with `poolMs` the longest wait of the thread probe then (one still
// waiting at the end by its age) and `why` from the two as for `fsWhy` below; and
// `poolMax` beside `fsMax`: a job of node's file threads that touches no file (crypto.randomBytes), timed at the same moment as the
// file probe. Both slow: the call waited for a thread (`fsWhy: 'threads'`); only the file probe slow: the disk, Defender or another
// program held the file (`fsWhy: 'disk'`). What it cannot see: which other program held a file, which job filled node's threads,
// and work of the state thread itself (only that it was waited for, and its CPU as `other`); nor these store calls, which fall into
// `rest` (chat 1's review, finding 9): a new id's claim (its folder, listing, claim file and its removal), the folders made before a
// write, and the removal of a file written beside that could not be put in place. A call awaiting a shared promise through a wait
// (a build under way) goes on one turn of the loop after an outside caller of the same promise (finding 15): no answer or order of
// the board's depends on it. Failing would look like a call over 5 s whose largest wait is `rest`, a wait longer than its part, or a
// longer `action` for every call since the go-live.

import { AsyncLocalStorage } from 'node:async_hooks'

/** B1718: the waits a call's `action` and `decide` are cut into, the one list (and `rest`, the time none of them was under way). */
export const WAITS = ['queue', 'build', 'store', 'transcript', 'git', 'lock', 'write', 'flush', 'rename']
/** B1718: the parts that are cut into waits. */
export const WAIT_PARTS = ['action', 'decide']
/** B1718: the kinds of a single file call, and of its file. */
export const FILE_OPS = ['open', 'read', 'write', 'flush', 'close', 'rename', 'stat']
export const FILE_KINDS = ['item', 'outbox', 'transcript', 'state', 'other']
/** B1718: a file probe this long is slow: with the thread probe at least half as long it waited for a thread, else for the file. */
export const FS_SLOW_MS = 300

/** B1718: the waits of the call under way (its `waitsRecorder`), carried through its awaits. */
const current = new AsyncLocalStorage()
const NO_END = () => {}
const isThenable = value => value !== null && (typeof value === 'object' || typeof value === 'function') && typeof value.then === 'function'

/** B1718: what kind of file a path is, by its name alone (never the path itself). PURE. */
export function fileKindOf(path) {
  const name = String(path ?? '').split(/[\\/]/).at(-1).replace(/\.\d{1,10}\.[0-9a-f]{8}\.tmp$/, '')
  if (/^([A-Z]\d+|L-[0-9a-f]{8})\.(md|claim)$/.test(name)) return 'item'
  if (name === 'outbox.jsonl') return 'outbox'
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.jsonl$/i.test(name)) return 'transcript'
  if (/\.json$/i.test(name)) return 'state'
  return 'other'
}

/** B1718: whether a slow file call waited for one of node's file threads or for the file itself, from the two probes. PURE. */
export function fsWhyOf(fileMs, poolMs) {
  if (!finite(fileMs) || fileMs < FS_SLOW_MS || !finite(poolMs)) return null
  return poolMs >= fileMs / 2 ? 'threads' : 'disk'
}

/**
 * B1718: one call's waits. `now` its clock for lengths (performance.now: a read of a small file shows too), `wall` the trace's own clock
 * (Date.now: when a file call ended, for the probes), `cpu()` `{ main, all }` in µs (or null). `open(part)` starts timing a part (and ends the
 * one before), `close()` ends it, `begin(wait)` answers the end of one wait, `file(op, path, ms)` notes a file call, `finish({ drop })`
 * ends it all and answers `{ waits, cpuParts, slowFile }` (the parts in `drop` left out). After `finish` nothing counts. Clean-up 2 (B1718
 * point 12): none of them ever throws, also on a clock that does: the measuring never fails a call.
 */
export function waitsRecorder({ now = () => performance.now(), wall = Date.now, cpu = null } = {}) {
  const active = new Map()
  let anyActive = 0
  let part = null
  const waits = {}
  const cpuParts = {}
  let slowest = null
  let isOver = false
  const cpuNow = () => {
    try {
      const one = typeof cpu === 'function' ? cpu() : null
      return finite(one?.main) && finite(one?.all) ? one : null
    } catch {
      return null // no CPU reading this time: the measuring never fails a call
    }
  }
  const tenths = ms => Math.round(ms * 10) / 10
  const add = (wait, at) => {
    const since = part.since.get(wait)
    if (since === undefined) return
    part.ms[wait] = (part.ms[wait] ?? 0) + Math.max(0, at - since)
    part.since.delete(wait)
  }
  function close() {
    if (part === null) return
    const at = now()
    for (const wait of [...part.since.keys()]) add(wait, at)
    if (part.anySince !== null) part.any += Math.max(0, at - part.anySince)
    const whole = Math.max(0, at - part.from)
    // Every wait that was under way in the part, also one under a tenth of a ms (it happened: 0), in tenths of a ms.
    waits[part.name] = { ...Object.fromEntries(WAITS.filter(wait => part.ms[wait] !== undefined).map(wait => [wait, tenths(part.ms[wait])])), rest: tenths(Math.max(0, whole - part.any)) }
    const used = part.cpu === null ? null : cpuNow()
    if (used !== null) {
      const main = (used.main - part.cpu.main) / 1000
      cpuParts[part.name] = { main: Math.round(Math.max(0, main)), other: Math.round(Math.max(0, (used.all - part.cpu.all) / 1000 - main)) }
    }
    part = null
  }
  return {
    clock: now,
    wall,
    isOver: () => isOver,
    open(name) {
      if (isOver || !WAIT_PARTS.includes(name)) return
      try {
        close()
        const at = now()
        part = { name, from: at, ms: {}, since: new Map(), any: 0, anySince: anyActive > 0 ? at : null, cpu: cpuNow() }
        for (const [wait, count] of active) {
          if (count <= 0) continue
          part.since.set(wait, at)
          part.ms[wait] ??= 0
        }
      } catch {
        part = null // this part goes unmeasured: the measuring never fails a call
      }
    },
    close() {
      if (isOver) return
      try {
        close()
      } catch {
        part = null // the measuring never fails a call
      }
    },
    begin(wait) {
      if (isOver || !WAITS.includes(wait)) return NO_END
      const at = now()
      active.set(wait, (active.get(wait) ?? 0) + 1)
      anyActive += 1
      if (part !== null) {
        part.ms[wait] ??= 0
        if (!part.since.has(wait)) part.since.set(wait, at)
        if (part.anySince === null) part.anySince = at
      }
      let isEnded = false
      return () => {
        if (isEnded || isOver) return
        isEnded = true
        const left = active.get(wait) - 1
        active.set(wait, left)
        anyActive -= 1
        if (part === null) return
        try {
          const end = now()
          if (left === 0) add(wait, end)
          if (anyActive === 0 && part.anySince !== null) {
            part.any += Math.max(0, end - part.anySince)
            part.anySince = null
          }
        } catch {
          part = null // the measuring never fails a call (a queue's turn, serial's go: work/api.mjs)
        }
      }
    },
    file(op, path, ms) {
      if (isOver || !FILE_OPS.includes(op) || !finite(ms)) return
      // Clean-up 2 (B1718 point 7): only a new slowest works out its kind (from the path, never kept) and when it ended.
      if (slowest !== null && ms <= slowest.ms) return
      try {
        slowest = { op, file: fileKindOf(path), ms: tenths(ms), at: wall() }
      } catch {
        // the measuring never fails a call
      }
    },
    finish({ drop = [] } = {}) {
      if (isOver) return { waits: {}, cpuParts: {}, slowFile: null }
      try {
        close()
      } catch {
        part = null // the measuring never fails a call
      }
      isOver = true
      for (const name of drop) {
        delete waits[name]
        delete cpuParts[name]
      }
      return { waits, cpuParts, slowFile: slowest }
    },
  }
}

/**
 * B1718: `work()` timed for the call under way: as the wait `wait` (one of WAITS), and as one file call (`op` of FILE_OPS on `file`, a
 * path read for its kind only). Outside a call it is `work()` and nothing else; inside, its answer and its throw are `work()`'s.
 */
export function timed(work, { wait = null, op = null, file = null } = {}) {
  const call = current.getStore()
  // A call that ended (work it started that runs on, such as a read in the background) is timed for nobody.
  if (call === undefined || call.isOver()) return work()
  let stop = NO_END
  try {
    const end = wait === null ? NO_END : call.begin(wait)
    const from = call.clock()
    stop = () => {
      try {
        end()
        if (op !== null) call.file(op, file, call.clock() - from)
      } catch {
        // the measuring never fails a call
      }
    }
  } catch {
    stop = NO_END // the measuring never fails a call
  }
  let out
  try {
    out = work()
  } catch (error) {
    stop()
    throw error
  }
  if (!isThenable(out)) {
    stop()
    return out
  }
  return Promise.resolve(out).then(value => {
    stop()
    return value
  }, error => {
    stop()
    throw error
  })
}

/** B1718: `work()` timed as the wait `wait` for the call under way. */
export const waitPart = (wait, work) => timed(work, { wait })

/** B1718: the end of a wait that begins now, for the call under way (a queue's: it ends when the call's turn comes). */
export function waitBegin(wait) {
  try {
    return current.getStore()?.begin(wait) ?? NO_END
  } catch {
    return NO_END // the measuring never fails a call
  }
}

/**
 * B1718: for many file calls at once (a store read's stats, timed without a promise of their own): null outside a call, else
 * `{ now(), done(op, file, from) }`.
 */
export function fileClock() {
  const call = current.getStore()
  if (call === undefined || call.isOver()) return null
  return {
    // Clean-up 2 (B1718 point 12): a clock that throws gives no time, so that file call is not counted (store.mjs statOf).
    now() {
      try {
        return call.clock()
      } catch {
        return Number.NaN
      }
    },
    done(op, file, from) {
      try {
        call.file(op, file, call.clock() - from)
      } catch {
        // the measuring never fails a call
      }
    },
  }
}

/** B1718: `work()` outside every call's waits: work a call starts that goes on after its answer is no part of it. */
export const outsideCall = work => current.exit(work)

/**
 * B1718 (chat 1's review, findings 2 and 5; short check R2): the one way to launch a loop run nobody waits for (`loops.run` of
 * src/loops.mjs, fire and forget): outside every work call's measure, so a call that starts one is never charged for its reads, its
 * queue or its writes. Answers `runLater(name, run)`.
 */
export const runLaterOf = loops => (name, run) => outsideCall(() => void loops.run(name, run))

/** How long the file keeps a line. */
export const TRACE_KEEP_MS = 24 * 60 * 60_000
/** How often the probes look (the loop's delay, the file system's, the CPU). */
export const PROBE_MS = 500
/** How many probe readings are kept in memory (about 10 minutes at PROBE_MS). */
export const MOST_PROBES = 1200
/** How long after a line it is appended (many calls in a second are one write). */
export const APPEND_MS = 2000
/** After this many appended lines the file is cut to the newest TRACE_KEEP_MS. */
export const TRIM_EVERY = 4000
/** B1535: a work call over this long from its send is a slow one (the rule board-slow's cause, the X93 count). */
export const SLOW_CALL_MS = 5000

const finite = value => Number.isFinite(value)

/** The time a Workers mod sent a work call, from its request id (`<session>-<ms>-<count>`), or null (hearing.mjs's rule). */
export function sentOf(request) {
  const found = /-(\d{12,14})-\d+$/.exec(typeof request === 'string' ? request : '')
  return found === null ? null : Number(found[1])
}

/** B1767: a call's count in its chat's session, from its request id (`<session>-<ms>-<count>`): 1 is the mod's first call after its start. */
export function countOf(request) {
  const found = /-\d{12,14}-(\d+)$/.exec(typeof request === 'string' ? request : '')
  return found === null ? null : Number(found[1])
}

/** B1767 (chat 1's condition a): the chat session of a request id (`<session>-<ms>-<count>`), or null. */
export function sessionOf(request) {
  const found = /^(.+)-\d{12,14}-\d+$/.exec(typeof request === 'string' ? request : '')
  return found === null ? null : found[1]
}

/** B1767: the board took another call this soon after its send meanwhile: it was taking calls. */
export const QUICK_TAKE_MS = 100
/** B1767: the loop held under this meanwhile: it was free. */
export const FREE_LOOP_MS = 1000
/** B1767: the board's own part of a held call (from taking it to its answer) is at most this: all its time was before the board took it. */
export const HELD_OWN_MS = 1000

/**
 * B1767 (X93 after Resume all, 2026-12-05: Worker 5's first `next` waited 27 s, all of it before the board took it, while the board took
 * Main's calls within 11 ms and its loop held at most 0.2 s; Worker 6's 5.5 s alike): whether a work call was held in the chat's own
 * process, never by the board. Held when all its time was before the board took it (`beforeBoard` over its own part, and its own part, from
 * `arrived` to `answered`, at most HELD_OWN_MS), while the board took another chat's call within QUICK_TAKE_MS of that call's send
 * (`arrivals`: `[{ arrived, beforeBoard, request }]` of the calls; one that arrived between this call's send and its arrival, from another
 * session than `request`'s: chat 1's condition, a chat's own next call proves nothing of the board) and the loop
 * held under FREE_LOOP_MS (`loopMax` over that time). A blocked loop, or a held call with no quick arrival meanwhile (the board took
 * nothing: its process gone or hung), is the board's. 'first' when it was the chat's first call after its start (`count` 1), 'chat'
 * otherwise, null when the board held it. A repeat of a call (`attempt` over 1, the same request id again: chat 1's review, finding 1)
 * is never held: its time before the board holds its earlier tries, which the board had. The one test of board-slow (server.mjs: a held call is no late call), slowCause and its words. PURE.
 */
export function heldInChat({ request = null, attempt = 1, sent, arrived, answered, loopMax = null, arrivals = [] }) {
  const session = sessionOf(request)
  const count = countOf(request)
  if (attempt !== 1 || session === null || !finite(sent) || !finite(arrived) || !finite(answered) || arrived < sent) return null
  const before = arrived - sent
  const own = answered - arrived
  if (own > HELD_OWN_MS || before <= own) return null
  if (!finite(loopMax) || loopMax >= FREE_LOOP_MS) return null
  const isQuick = one => sessionOf(one?.request) !== null && sessionOf(one.request) !== session && finite(one?.arrived) && finite(one?.beforeBoard) && one.arrived > sent && one.arrived < arrived && one.beforeBoard <= QUICK_TAKE_MS
  if (!(Array.isArray(arrivals) ? arrivals : []).some(isQuick)) return null
  return count === 1 ? 'first' : 'chat'
}

/**
 * B1767: whether a trace line's call was held in its chat: the line's own verdict (`held`, written by the tracer at its answer with its
 * loop probes from its send to its arrival: chat 1's review, finding 5), else, for a line written before B1767, `heldInChat` among the
 * lines of its time (its `loopMax` spans its whole call: a hold after its arrival counts too). PURE.
 */
export const heldOfLine = (line, lines) => (line !== null && typeof line === 'object' && Object.hasOwn(line, 'held') ? (line.held === 'first' || line.held === 'chat' ? line.held : null) : heldInChat({
  request: line?.request, attempt: finite(line?.attempt) ? line.attempt : 1, sent: line?.sent, arrived: line?.arrived, answered: finite(line?.total) && finite(line?.sent) ? line.sent + line.total : null,
  loopMax: line?.loopMax, arrivals: Array.isArray(lines) ? lines : [],
}))

/** B1767: the words of a held call, the one place board-slow and the cause name it with. */
export const HELD_WORDS = { chat: "held in the chat's own process", first: 'its first call after its start' }

/**
 * The largest reading of `probes` (`[{ at, ms }]`, `at` the probe's end) that overlaps `from`..`to`, with a probe still running at
 * `to` (`pending`: its start) counted as its age then. Null for none.
 */
export function probeMax(probes, from, to, pending = null) {
  let most = null
  for (const one of probes) {
    if (!finite(one?.at) || !finite(one?.ms)) continue
    if (one.at < from || one.at - one.ms > to) continue
    if (most === null || one.ms > most) most = one.ms
  }
  if (finite(pending) && pending <= to) {
    const age = to - pending
    if (most === null || age > most) most = age
  }
  return most === null ? null : Math.round(most)
}

/**
 * Clean-up 2 (B1718 point 6): `{ fsMax, fsWhy }` of `from`..`to`: the slowest file probe (`[{ at, ms, tick }]`, one still running at `to`,
 * begun at `fsPending` on tick `fsTick`, by its age), and fsWhy from the thread probe of that same moment: the one begun on its tick, or one
 * still running when its tick began (a running one by its age at `to`). Never a thread probe of another moment: a held file at one tick
 * and full threads at a later one is the disk. PURE.
 */
export function fileProbesOf(files, pool, from, to, { fsPending = null, fsTick = null, poolPending = null, poolTick = null } = {}) {
  let worst = null
  for (const one of files) {
    if (!finite(one?.at) || !finite(one?.ms) || one.at < from || one.at - one.ms > to) continue
    if (worst === null || one.ms > worst.ms) worst = { ms: one.ms, tick: finite(one.tick) ? one.tick : one.at - one.ms }
  }
  if (finite(fsPending) && fsPending <= to && (worst === null || to - fsPending > worst.ms)) worst = { ms: to - fsPending, tick: finite(fsTick) ? fsTick : fsPending }
  if (worst === null) return { fsMax: null, fsWhy: null }
  let poolMs = null
  const keep = ms => {
    if (poolMs === null || ms > poolMs) poolMs = ms
  }
  for (const one of pool) {
    if (!finite(one?.at) || !finite(one?.ms)) continue
    if (one.tick === worst.tick || (one.at - one.ms <= worst.tick && one.at >= worst.tick)) keep(one.ms)
  }
  if (finite(poolPending) && poolPending <= to && (poolTick === worst.tick || poolPending <= worst.tick)) keep(to - poolPending)
  const fsMax = Math.round(worst.ms)
  return { fsMax, fsWhy: fsWhyOf(fsMax, poolMs === null ? null : Math.round(poolMs)) }
}

/** The PC's busy share (0-100) between two `os.cpus()` readings, or null. */
export function cpuShare(before, after) {
  if (!Array.isArray(before) || !Array.isArray(after) || before.length !== after.length || before.length === 0) return null
  let busy = 0
  let all = 0
  for (let i = 0; i < before.length; i += 1) {
    const a = before[i]?.times
    const b = after[i]?.times
    if (a === undefined || b === undefined) return null
    const total = (b.user - a.user) + (b.nice - a.nice) + (b.sys - a.sys) + (b.irq - a.irq) + (b.idle - a.idle)
    busy += total - (b.idle - a.idle)
    all += total
  }
  return all <= 0 ? null : Math.round((busy / all) * 100)
}

/**
 * The tracer. `open({ request, arrived })` answers one call's trace (or null when tracing is off): `mark(name)` notes a point,
 * `set(fields)` adds the action, chat, status, repeat, `end({ isCut })` writes its line once (`isCut`: its connection closed before its
 * answer was out, B1631, as when the mod gave up: the line says `cut`). `probe()` is the probes' timer
 * body (`start()` runs it every PROBE_MS). `lines()` the lines kept in memory (the tests'), `flush()` appends now.
 * Ports: `now`, `statProbe()` (a promise: one tiny file-system call), `cpus()` (os.cpus), `boardCpu()` (process.cpuUsage, µs),
 * `rebuildsNow()` (the state rebuilds begun so far: a cut call's are counted from its arrival to its end, as its handler, which says a
 * finished call's, is still at work; a finished call's own answer may start one after it, which is not its), `jobsDuring(from, to)` (the stall log's jobs that ran then), `append(text)`, `read()` and `rewrite(text)` (the file).
 */
export function callTracer({
  now = Date.now, statProbe = null, cpus = null, boardCpu = null, jobsDuring = () => [], append = null, read = null, rewrite = null,
  keepMs = TRACE_KEEP_MS, appendMs = APPEND_MS, trimEvery = TRIM_EVERY, mostProbes = MOST_PROBES, onSlow = null, slowMs = SLOW_CALL_MS, rebuildsNow = null,
  poolProbe = null, threadCpu = null, fine = () => performance.now(),
} = {}) {
  const loop = []
  const files = []
  const pool = []
  const cpu = []
  let fsPending = null
  let poolPending = null
  // Clean-up 2 (B1718 point 6): the tick each running probe began at, to pair a file probe with the thread probe of its moment.
  let fsTick = null
  let poolTick = null
  let lastTick = null
  let lastCpus = null
  let inFlight = 0
  let waiting = []
  let timer = null
  let appended = 0
  let writing = Promise.resolve()
  const kept = []
  /** Per request id: how many arrivals were seen (a repeat of the mod is the second). */
  const arrivals = new Map()
  /** B1767: every arrival of the last minutes as `{ arrived, beforeBoard, request }`, also of calls still in flight (heldInChat's quick arrivals). */
  const taken = []

  const push = (list, one) => {
    list.push(one)
    if (list.length > mostProbes) list.splice(0, list.length - mostProbes)
  }

  function probe() {
    const at = now()
    if (lastTick !== null) push(loop, { at, ms: Math.max(0, at - lastTick - PROBE_MS) })
    lastTick = at
    if (typeof cpus === 'function') {
      try {
        const reading = cpus()
        const share = cpuShare(lastCpus, reading)
        if (share !== null) push(cpu, { at, ms: share })
        lastCpus = reading
      } catch {
        // no reading this time
      }
    }
    if (typeof statProbe === 'function' && fsPending === null) {
      const begun = now()
      fsPending = begun
      fsTick = at
      let asked
      try {
        asked = Promise.resolve(statProbe())
      } catch {
        asked = Promise.resolve()
      }
      asked.catch(() => null).finally(() => {
        push(files, { at: now(), ms: now() - begun, tick: at })
        fsPending = null
        fsTick = null
      })
    }
    // B1718: at the same moment a job of node's file threads that touches no file: both slow, the threads were full.
    if (typeof poolProbe === 'function' && poolPending === null) {
      const begun = now()
      poolPending = begun
      poolTick = at
      let asked
      try {
        asked = Promise.resolve(poolProbe())
      } catch {
        asked = Promise.resolve()
      }
      asked.catch(() => null).finally(() => {
        push(pool, { at: now(), ms: now() - begun, tick: at })
        poolPending = null
        poolTick = null
      })
    }
  }

  const write = () => {
    if (append === null || waiting.length === 0) return writing
    const text = waiting.join('')
    waiting = []
    writing = writing.then(async () => {
      try {
        await append(text)
        appended += text.split('\n').length - 1
        if (appended >= trimEvery && read !== null && rewrite !== null) {
          appended = 0
          await trim()
        }
      } catch {
        // the trace is no reason to fail anything
      }
    })
    return writing
  }
  const writeSoon = () => {
    if (append === null || timer !== null) return
    timer = setTimeout(() => {
      timer = null
      void write()
    }, appendMs)
    timer.unref?.()
  }
  async function trim() {
    if (read === null || rewrite === null) return
    let text = ''
    try {
      text = await read()
    } catch {
      return
    }
    const from = now() - keepMs
    const fresh = String(text).split('\n').filter(line => {
      if (line.trim() === '') return false
      try {
        return JSON.parse(line).arrived >= from
      } catch {
        return false
      }
    })
    try {
      await rewrite(fresh.length === 0 ? '' : `${fresh.join('\n')}\n`)
    } catch {
      // cut at the next trim; the trace is no reason to fail anything
    }
  }

  function open({ request = null, arrived = now() } = {}) {
    inFlight += 1
    const id = typeof request === 'string' ? request.slice(0, 100) : null
    const attempt = id === null ? 1 : (arrivals.get(id) ?? 0) + 1
    if (id !== null) {
      arrivals.set(id, attempt)
      if (arrivals.size > 2000) arrivals.delete(arrivals.keys().next().value)
    }
    const marks = {}
    const fields = {}
    const cpuBefore = typeof boardCpu === 'function' ? boardCpu() : null
    const rebuildsBefore = typeof rebuildsNow === 'function' ? rebuildsNow() : null
    const flight = inFlight
    const sentAt = sentOf(id)
    push(taken, { arrived, beforeBoard: sentAt !== null && sentAt <= arrived ? arrived - sentAt : null, request: id })
    /** B1767: whether this call was held in its chat's own process, answered at `at` (heldInChat, its loop probes from its send to its arrival). */
    const heldAt = at => (sentAt === null || sentAt > arrived ? null : heldInChat({ request: id, attempt, sent: sentAt, arrived, answered: at, loopMax: probeMax(loop, sentAt, arrived), arrivals: taken }))
    let isEnded = false
    // B1718: what the call's action and decide waited for (the head of this file).
    const waits = waitsRecorder({
      now: fine,
      wall: now,
      cpu: typeof threadCpu !== 'function' || typeof boardCpu !== 'function' ? null : () => {
        const main = threadCpu()
        const all = boardCpu()
        return { main: main.user + main.system, all: all.user + all.system }
      },
    })
    return {
      mark(name) {
        if (isEnded || marks[name] !== undefined) return
        marks[name] = now() - arrived
        // B1767 (chat 1's condition): `stateBuilds`, the state builds begun from its arrival to its context (the ones it could have waited
        // for), beside `rebuilds` as B1631 defined it (to its handler's end, which counts builds others begin during its action too).
        if (name === 'ctx' && rebuildsBefore !== null) fields.stateBuilds = rebuildsNow() - rebuildsBefore
        // B1718: `action` is timed from the call's context on, `decide` from the store's answer on, up to the decision.
        if (name === 'ctx') waits.open('action')
        else if (name === 'action') waits.open('decide')
        else if (name === 'decide') waits.close()
      },
      set(more) {
        if (!isEnded && more !== null && typeof more === 'object') Object.assign(fields, more)
      },
      /** B1767: whether the call, answered now, was held in its chat's own process (first, chat) or by the board (null). */
      held: () => heldAt(now()),
      /** B1718: `work()` as this call: every wait it awaits counts for it. */
      within: work => current.run(waits, work),
      end({ isCut = false } = {}) {
        if (isEnded) return null
        isEnded = true
        inFlight -= 1
        const at = now()
        marks.answered ??= at - arrived
        // B1718: a `decide` part is only a turn end's that decided, or one cut off while it decided (partsOf names it so).
        const keepsDecide = marks.decide !== undefined || (isCut && marks.action !== undefined && fields.action === 'turn-ended')
        const waited = waits.finish({ drop: keepsDecide ? [] : ['decide'] })
        const slowFile = waited.slowFile === null ? null : (() => {
          // Chat 1's review, finding 1: a thread probe still waiting at the end counts by its age, as the line's poolMax does. Clean-up 2
          // (B1718 point 16): a file call under FS_SLOW_MS names no cause, so the probes are not looked at.
          const poolMs = waited.slowFile.ms < FS_SLOW_MS ? null : probeMax(pool, waited.slowFile.at - waited.slowFile.ms, waited.slowFile.at, poolPending)
          return { op: waited.slowFile.op, file: waited.slowFile.file, ms: waited.slowFile.ms, poolMs, why: fsWhyOf(waited.slowFile.ms, poolMs) }
        })()
        const sent = sentOf(id)
        // The probes and the jobs from the chat's send on (a block that held the call before the board took it counts too).
        const from = sent !== null && sent <= arrived ? sent : arrived
        const used = typeof boardCpu === 'function' && cpuBefore !== null ? boardCpu() : null
        // Clean-up 2 (B1718 points 6 and 16): the file probes looked at once, for fsMax and for fsWhy.
        const fileProbes = fileProbesOf(files, pool, from, at, { fsPending, fsTick, poolPending, poolTick })
        const line = {
          request: id, attempt, sent, arrived, ...(isCut && rebuildsBefore !== null ? { rebuilds: rebuildsNow() - rebuildsBefore } : {}), ...fields, ...(isCut ? { cut: true } : {}), marks,
          total: sent === null ? null : at - sent, beforeBoard: sent === null ? null : arrived - sent,
          inFlight: flight,
          // B1767: whether the call was held in its chat's own process (heldInChat: 'first', 'chat', or null for the board's), on every line.
          ...(() => {
            return { held: heldAt(at) }
          })(),
          loopMax: probeMax(loop, from, at), fsMax: fileProbes.fsMax, cpuMax: probeMax(cpu, from, at),
          ...(typeof poolProbe === 'function' ? { poolMax: probeMax(pool, from, at, poolPending), fsWhy: fileProbes.fsWhy } : {}),
          boardCpuMs: used === null ? null : Math.round(((used.user - cpuBefore.user) + (used.system - cpuBefore.system)) / 1000),
          ...(Object.keys(waited.waits).length === 0 ? {} : { waits: waited.waits }),
          ...(Object.keys(waited.cpuParts).length === 0 ? {} : { cpuParts: waited.cpuParts }),
          ...(slowFile === null ? {} : { slowFile }),
          jobs: (() => {
            try {
              return jobsDuring(from, at)
            } catch {
              return []
            }
          })(),
        }
        kept.push(line)
        if (kept.length > 500) kept.shift()
        // B1535: a slow call has the PC's busiest programs looked up (`pcTop`), so the rule board-slow tells a full PC from a busy board.
        if (typeof onSlow === 'function' && (waitedOf(line) ?? 0) > slowMs) {
          try {
            onSlow(line)
          } catch {
            // the trace is no reason to fail anything
          }
        }
        waiting.push(`${JSON.stringify(line)}\n`)
        writeSoon()
        return line
      },
    }
  }

  return {
    open,
    probe,
    trim,
    /** Starts the probes' timer; answers its stop. */
    start({ setTimer = setInterval, clearTimer = clearInterval } = {}) {
      const handle = setTimer(probe, PROBE_MS)
      handle?.unref?.()
      return () => clearTimer(handle)
    },
    lines: () => kept.map(one => ({ ...one })),
    flush() {
      if (timer !== null) {
        clearTimeout(timer)
        timer = null
      }
      return write()
    },
  }
}

/** B1139 (tools/call-trace-read.mjs before B1535): the parts of a call in the order they happen, each the time from the mark before it. */
export const PARTS = ['lock', 'body', 'known', 'begin', 'fresh', 'ctx', 'action', 'decide', 'handout', 'answered']

/**
 * B1631: the part a call was in when it was cut off, from its last mark: the next one of `PARTS` (only a turn end has a decide and a
 * hand-out). Until then that time read as 'answered': the 11 turn ends of 2026-11-29 and 30 cut at 30 s were named by their answer. PURE.
 */
function partUnderWay(line) {
  const last = PARTS.findLastIndex(part => part !== 'answered' && Number.isFinite(line.marks?.[part]))
  const next = PARTS[last + 1]
  return ['decide', 'handout'].includes(next) && line.action !== 'turn-ended' ? 'answered' : next
}

/** One line's parts in ms: `{ beforeBoard, lock, body, ... }` (a part without its mark is left out; a cut line's last time is `partUnderWay`'s). PURE. */
export function partsOf(line) {
  const out = {}
  if (Number.isFinite(line?.beforeBoard)) out.beforeBoard = line.beforeBoard
  let last = 0
  for (const part of PARTS) {
    const at = line?.marks?.[part]
    if (!Number.isFinite(at)) continue
    out[part === 'answered' && line.cut === true ? partUnderWay(line) : part] = at - last
    last = at
  }
  return out
}

/** How long a call's chat waited for it in ms: from its send, else from the board's take of it; null when neither is known. PURE. */
export function waitedOf(line) {
  const ms = Number.isFinite(line?.total) ? line.total : line?.marks?.answered
  return Number.isFinite(ms) ? ms : null
}

/** B1535: a part of a call in words (`PARTS`; the rule board-slow's and the tool's). B1718: here, the one place. */
export const PART_WORDS = { beforeBoard: 'before the board took it', lock: 'the loop lock', body: 'reading the call', known: 'the repeat check', begin: 'the call\'s start', decide: 'the hand-over\'s decide', ctx: 'the state it read', action: 'the store', fresh: 'the check of its chat', answered: 'the answer', handout: 'the hand-out' }
/** B1718: a wait inside `action` or `decide` in words (`WAITS`, and `rest`). */
export const WAIT_WORDS = { queue: 'waited for another call', build: 'waited for a state build', store: 'reading the store', transcript: 'reading a transcript', git: 'git', lock: 'the lock', write: 'write', flush: 'flush', rename: 'rename', rest: 'cause not known' }

/** A line's waits of `part` that are whole: `[[wait, ms]]` (a name off the list, or no number, is left out). PURE. */
const waitsIn = (line, part) => {
  const one = WAIT_PARTS.includes(part) ? line?.waits?.[part] : undefined
  if (one === null || typeof one !== 'object') return []
  return Object.entries(one).filter(([wait, ms]) => (WAITS.includes(wait) || wait === 'rest') && finite(ms))
}

/**
 * B1718: what one call waited for most: `{ part, wait, ms, of }`: its largest part (`partsOf`), and inside `action` or `decide` the
 * largest of that part's waits (`rest` when none of them was under way most of it); `wait` null for a line without waits (written
 * before B1718, or another part). Null for a line with no part. PURE.
 */
export function callCause(line) {
  const parts = partsOf(line)
  const part = largestOf(parts)
  if (part === null) return null
  const of = waitedOf(line)
  const inPart = waitsIn(line, part)
  if (inPart.length === 0) return { part, wait: null, ms: parts[part], of }
  const [wait, ms] = inPart.sort((a, b) => b[1] - a[1])[0]
  return { part, wait, ms, of }
}

const seconds = ms => `${(ms / 1000).toFixed(1)} s`

/**
 * B1718 (chat 1's review, finding 11; short check R9, R10): a call's wait in words, with its share when given: "waited for a state build 82%
 * of it", "cause not known, no timed wait". The one place for board-slow's words and the tool's (callCauseWords). PURE.
 */
export function callWaitWords(wait, pct = null) {
  const words = wait === 'rest' ? `${WAIT_WORDS.rest}, no timed wait` : WAIT_WORDS[wait] ?? String(wait)
  return finite(pct) ? `${words} ${pct}% of it` : words
}

/** B1718: one call's cause in words: "the store: flush, 3.1 s of 6.7 s", "the hand-over's decide: cause not known, no timed wait, 10.2 s of 14.6 s". PURE. */
export function callCauseWords(cause) {
  if (cause === null || cause === undefined) return 'no part marked'
  const of = finite(cause.of) ? ` of ${seconds(cause.of)}` : ''
  const where = PART_WORDS[cause.part] ?? cause.part
  if (cause.wait === null) return `${where}, ${seconds(cause.ms)}${of}`
  return `${where}: ${callWaitWords(cause.wait)}, ${seconds(cause.ms)}${of}`
}

/**
 * B1631: one call of a chat from its arrivals at the board (`arrivals`, in the order they ended): the wait of the last, which carries the
 * answer the chat got; when it first arrived and what it waited before that; and where it waited (its marks, the calls in flight) from
 * the arrival that did the work: the one the board held longest, a repeat that only got the kept answer left out. A later arrival's own
 * `beforeBoard` holds the earlier ones, so it would name the chat's repeat as the cause. The rebuilds are the most in one arrival. PURE.
 */
function callOf(arrivals) {
  const last = arrivals.at(-1)
  if (arrivals.length === 1) return { ...last, arrivals: 1 }
  const first = arrivals.reduce((a, b) => (b.arrived < a.arrived ? b : a))
  const own = arrivals.filter(one => one.repeat !== true)
  const worked = (own.length === 0 ? arrivals : own).reduce((a, b) => ((b.marks?.answered ?? 0) > (a.marks?.answered ?? 0) ? b : a))
  return { ...last, arrived: first.arrived, beforeBoard: first.beforeBoard, marks: worked.marks, cut: worked.cut, inFlight: worked.inFlight,
    action: worked.action ?? last.action, decideWhy: worked.decideWhy, stateWhy: worked.stateWhy, rebuilds: mostOf(arrivals, 'rebuilds'), arrivals: arrivals.length,
    // B1718: the waits of the arrival that did the work, as its marks.
    ...Object.fromEntries(['waits', 'cpuParts', 'slowFile'].map(key => [key, worked[key]]).filter(([, value]) => value !== undefined)) }
}

/**
 * The calls of `lines` taking over `overMs` from their send, answered at `from` or later, the first arrived first. One per request id
 * (`callOf`); B1631: one per id and action, as two calls a chat's mod starts together could get the same id before mod 0.38.1 (2026-11-29 and 30: a `next` and a
 * `pause-state`, 10 times, and 3 slow ones stood behind the other). An arrival with no action (refused before it was read) is the first's. PURE.
 */
export function slowCalls(lines, { overMs = SLOW_CALL_MS, from = -Infinity } = {}) {
  const byRequest = new Map()
  const calls = []
  for (const line of lines) {
    if (!Number.isFinite(line?.arrived)) continue
    if (typeof line.request === 'string') byRequest.set(line.request, [...(byRequest.get(line.request) ?? []), line])
    else calls.push([line])
  }
  for (const all of byRequest.values()) {
    const actions = [...new Set(all.map(one => one.action).filter(action => typeof action === 'string'))]
    if (actions.length < 2) calls.push(all)
    else for (const [index, action] of actions.entries()) calls.push(all.filter(one => one.action === action || (index === 0 && typeof one.action !== 'string')))
  }
  return calls
    .filter(all => all.at(-1).arrived + (all.at(-1).marks?.answered ?? 0) >= from)
    .map(callOf)
    .filter(line => (waitedOf(line) ?? 0) > overMs)
    .sort((a, b) => a.arrived - b.arrived)
}

/** The share of each part over the calls: `{ part: ms }` summed. PURE. */
export function sharesOf(calls) {
  const sum = {}
  for (const call of calls) for (const [part, ms] of Object.entries(partsOf(call))) sum[part] = (sum[part] ?? 0) + ms
  return sum
}

/** The part with the largest share, or null without one. PURE. */
const largestOf = shares => Object.entries(shares).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null

/** The most of a number field over the calls, or null when none has it. PURE. */
function mostOf(calls, key) {
  const all = calls.map(call => call[key]).filter(Number.isFinite)
  return all.length === 0 ? null : Math.max(...all)
}

/**
 * B1535 (X93): what the slow work calls of `lines` since `from` waited on, for the rule board-slow, so a full PC and a busy board
 * read apart: `{ calls, from, parts: [[part, percent]] (the largest four), boardShare (the board's own CPU over the calls' time, in
 * percent: near 100 the board computed, low it waited on the PC or the disk), cpuMax (the PC's CPU share, the most then), loopMax (ms,
 * the loop's longest hold then), pc (`pcTop`'s reading of then, or null), and since B1598 slow (`slowActionsOf`, since B1631 every slow
 * action: each by its calls' own largest part, with the most calls in flight at one's arrival and the most state rebuilds during one),
 * decideWhys (`decideWhysOf`: hand-over decisions that read the state anew, and why) }`; null with no slow call. PURE.
 */
export function slowCause(lines, { from = -Infinity, overMs = SLOW_CALL_MS, pc = null, stalls = [] } = {}) {
  const all = Array.isArray(lines) ? lines : []
  const slow = slowCalls(all, { overMs, from })
  if (slow.length === 0) return null
  // B1767: a call held in its chat's own process (heldInChat) is no call of the board's: it is counted apart (`held`, and `first`: its
  // chat's first call after its start), never in the calls, their parts or shares.
  const heldOf = slow.map(call => heldOfLine(call, all))
  const calls = slow.filter((call, index) => heldOf[index] === null)
  const held = { calls: heldOf.filter(one => one !== null).length, first: heldOf.filter(one => one === 'first').length }
  if (calls.length === 0) return { calls: 0, from: slow[0].arrived, parts: [], boardShare: null, cpuMax: null, loopMax: null, pc: null, holders: [], slow: [], decideWhys: [], fsWhys: { threads: 0, disk: 0 }, held }
  const shares = sharesOf(calls)
  const whole = Object.values(shares).reduce((a, b) => a + b, 0)
  const parts = whole <= 0 ? [] : Object.entries(shares).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([part, ms]) => [part, Math.round((ms / whole) * 100)])
  const timed = calls.filter(call => Number.isFinite(call.boardCpuMs) && Number.isFinite(call.total) && call.total > 0)
  const boardShare = timed.length === 0 ? null : Math.round((timed.reduce((a, call) => a + call.boardCpuMs, 0) / timed.reduce((a, call) => a + call.total, 0)) * 100)
  const first = calls[0].arrived
  const reading = pc !== null && typeof pc === 'object' && Number.isFinite(pc.at) && pc.at >= first - PC_TOP_EVERY_MS && Array.isArray(pc.top) ? pc : null
  return { calls: calls.length, from: first, parts, boardShare, cpuMax: mostOf(calls, 'cpuMax'), loopMax: mostOf(calls, 'loopMax'), pc: reading, holders: holdersOf(stalls, first),
    slow: slowActionsOf(calls), decideWhys: decideWhysOf(calls),
    // B1718: how many of them saw node's file threads full, and how many a file held, by the two probes (fsWhyOf).
    fsWhys: { threads: calls.filter(call => call.fsWhy === 'threads').length, disk: calls.filter(call => call.fsWhy === 'disk').length }, held }
}

/** B1767: the held calls of a cause in words, or '' with none: "2 more held in the chat's own process (2 its first call after its start)". PURE. */
export function heldCallWords(held, { more = true } = {}) {
  if (!(held?.calls > 0)) return ''
  const first = held.first > 0 ? ` (${held.first === held.calls && held.calls === 1 ? HELD_WORDS.first : `${held.first} ${HELD_WORDS.first}`})` : ''
  return `${held.calls}${more ? ' more' : ''} slow call${held.calls === 1 ? '' : 's'} ${HELD_WORDS.chat}${first}, not the board's`
}

/**
 * B1598 (X93, its fifth return), B1631: every slow action of `calls`, named by where each of its calls waited most, so the rule names
 * each slow call by code (until B1631 only the slowest action's largest part: a call behind a slower one was never named): the calls
 * grouped by their action and their own largest part (null without a marked part), `[{ action, part, pct, calls, inFlight, rebuilds }]`,
 * the longest waited in all first and none left out: that part's share of the group's time, its calls' count, the most calls in flight
 * at one's arrival and the most state rebuilds during one (null where the trace does not say). B1749 (X93): and `afterWrite`, how many of
 * its calls read the state anew because a write came since the last read (their `stateWhy` 'dirty', server.mjs `keptStateFor`): a whole
 * rebuild the call waited for after a write somewhere. PURE.
 */
export function slowActionsOf(calls) {
  const groups = new Map()
  for (const call of Array.isArray(calls) ? calls : []) {
    const ms = waitedOf(call)
    if (ms === null) continue
    const action = typeof call.action === 'string' && call.action !== '' ? call.action : '?'
    // B1718: and by what it waited for most inside that part (callCause), so each group names one cause.
    const cause = callCause(call)
    const part = cause?.part ?? null
    const wait = cause?.wait ?? null
    const key = JSON.stringify([action, part, wait])
    const one = groups.get(key) ?? { action, part, wait, ms: 0, list: [] }
    one.ms += ms
    one.list.push(call)
    groups.set(key, one)
  }
  return [...groups.values()].sort((a, b) => b.ms - a.ms).map(({ action, part, wait, list }) => {
    const shares = sharesOf(list)
    const whole = Object.values(shares).reduce((a, b) => a + b, 0)
    // B1718: the wait's share of that part over the group's calls.
    const waitMs = wait === null ? 0 : list.reduce((sum, call) => sum + (waitsIn(call, part).find(([name]) => name === wait)?.[1] ?? 0), 0)
    const partMs = shares[part] ?? 0
    return { action, part, pct: part !== null && whole > 0 ? Math.round((shares[part] / whole) * 100) : null, calls: list.length,
      inFlight: mostOf(list, 'inFlight'), rebuilds: mostOf(list, 'rebuilds'), afterWrite: list.filter(call => call.stateWhy === 'dirty').length,
      // A group of lines written before B1718 (no waits) reads as before.
      ...(wait === null ? {} : { wait, waitPct: partMs <= 0 ? null : Math.min(100, Math.round((waitMs / partMs) * 100)) }) }
  })
}

/**
 * B1598: how the slow calls' hand-over decisions read the state (`decideWhy` of their trace, server.mjs `decideFor`), every reason other
 * than 'kept' counted: `[[why, count]]`, most first (a decision that waited for a whole rebuild names why). PURE.
 */
export function decideWhysOf(calls) {
  const counts = new Map()
  for (const call of Array.isArray(calls) ? calls : []) {
    if (typeof call?.decideWhy !== 'string' || call.decideWhy === 'kept') continue
    counts.set(call.decideWhy, (counts.get(call.decideWhy) ?? 0) + 1)
  }
  return [...counts].sort((a, b) => b[1] - a[1])
}

/**
 * B1579 (X93): who held the loop in the loop stalls from `from` on (`stalls` with `held`, rebuildMarks.mjs `withHolds`):
 * `[[holder, count]]`, most first, the holder a rebuild part ('sources', 'copyIn', ...), B1603: another job's part ('sync:watch rules'), or, for a stall no part held, the stall's first
 * other job ('job:<words>', a state job only when it names no other; 'job:' when it names none). PURE.
 */
export function holdersOf(stalls, from = -Infinity) {
  const counts = new Map()
  for (const one of Array.isArray(stalls) ? stalls : []) {
    if (one?.kind !== 'loop' || !Number.isFinite(one.at) || one.at < from) continue
    const all = (Array.isArray(one.jobs) ? one.jobs : []).filter(job => typeof job === 'string')
    // A state job beside others is named last: its blocks were marked, so another job held the loop; alone, it is the rebuild's own
    // unmarked part (review lens 2).
    const jobs = [...all.filter(job => !job.startsWith('state ')), ...all.filter(job => job.startsWith('state '))]
    // B1603: a part of another job's marks (sync's) is '<job>:<part>' ('sync:watch rules'); a rebuild part stays its own key.
    const holder = typeof one.held?.part === 'string' ? (typeof one.held.job === 'string' ? `${one.held.job}:${one.held.part}` : one.held.part) : `job:${jobs[0] ?? ''}`
    counts.set(holder, (counts.get(holder) ?? 0) + 1)
  }
  return [...counts].sort((a, b) => b[1] - a[1])
}

/** B1535: how often the PC's busiest programs are looked up at most, and the gap between the two listings that time them. */
export const PC_TOP_EVERY_MS = 2 * 60_000
export const PC_TOP_GAP_MS = 3000
/** How many programs a reading names. */
const PC_TOP_MOST = 5

/**
 * B1535: the PC's busiest programs from two process listings `gapMs` apart (cpu.mjs `windowsProcesses.list`: `[{ pid, name, cpuMs,
 * created }]`): `[{ name, cores }]` by program name, the CPU they used between the two in cores (1.0 a whole core), busiest first. PURE.
 */
export function busiestOf(before, after, gapMs) {
  if (!Array.isArray(before) || !Array.isArray(after) || !(gapMs > 0)) return []
  const was = new Map(before.filter(one => Number.isFinite(one?.cpuMs)).map(one => [`${one.pid}@${one.created ?? ''}`, one.cpuMs]))
  const byName = new Map()
  for (const one of after) {
    const old = was.get(`${one?.pid}@${one?.created ?? ''}`)
    if (!Number.isFinite(one?.cpuMs) || old === undefined || typeof one.name !== 'string' || one.pid === 0) continue
    byName.set(one.name, (byName.get(one.name) ?? 0) + Math.max(0, one.cpuMs - old))
  }
  return [...byName].map(([name, ms]) => ({ name, cores: Math.round((ms / gapMs) * 10) / 10 })).filter(one => one.cores >= 0.1)
    .sort((a, b) => b.cores - a.cores).slice(0, PC_TOP_MOST)
}

/**
 * B1535: the keeper of the PC's busiest programs: `look()` (on a slow call) lists the processes twice, `gapMs` apart, at most once
 * per `everyMs`, and keeps `{ at, top }`; `latest()` that reading or null. `list` null (not Windows, the demo): it never looks.
 */
export function pcTop({ list = null, now = Date.now, everyMs = PC_TOP_EVERY_MS, gapMs = PC_TOP_GAP_MS, wait = ms => new Promise(done => setTimeout(done, ms)) } = {}) {
  let latest = null
  let lastLook = -Infinity
  let looking = false
  return {
    async look() {
      if (typeof list !== 'function' || looking || now() - lastLook < everyMs) return
      looking = true
      lastLook = now()
      try {
        const before = await list()
        const from = now()
        await wait(gapMs)
        const after = await list()
        // Lens 2: the time between the two listings as it was (a listing takes seconds on a full PC), not the wait alone.
        const at = now()
        latest = { at, top: busiestOf(before, after, Math.max(gapMs, at - from)) }
      } catch {
        // no reading this time
      } finally {
        looking = false
      }
    },
    latest: () => latest,
  }
}
