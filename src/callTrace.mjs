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
//   with the action, the chat, the status, whether it was a repeat, the rebuilds that started during it, the calls in flight at
//   its arrival, and from its send to its answer the jobs that ran and two probes: the event loop's delay and the file system's (a tiny `stat` timed
//   every PROBE_MS, which waits in libuv's threadpool behind every other file read: a full threadpool keeps a call waiting while
//   the loop itself runs free, which the stall log cannot see), and the PC's CPU share.
// Measure only: it changes no order and no answer. PURE but for the clock, the probes and the file, which are handed in.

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
} = {}) {
  const loop = []
  const files = []
  const cpu = []
  let fsPending = null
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
      let asked
      try {
        asked = Promise.resolve(statProbe())
      } catch {
        asked = Promise.resolve()
      }
      asked.catch(() => null).finally(() => {
        push(files, { at: now(), ms: now() - begun })
        fsPending = null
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
    let isEnded = false
    return {
      mark(name) {
        if (!isEnded && marks[name] === undefined) marks[name] = now() - arrived
      },
      set(more) {
        if (!isEnded && more !== null && typeof more === 'object') Object.assign(fields, more)
      },
      end({ isCut = false } = {}) {
        if (isEnded) return null
        isEnded = true
        inFlight -= 1
        const at = now()
        marks.answered ??= at - arrived
        const sent = sentOf(id)
        // The probes and the jobs from the chat's send on (a block that held the call before the board took it counts too).
        const from = sent !== null && sent <= arrived ? sent : arrived
        const used = typeof boardCpu === 'function' && cpuBefore !== null ? boardCpu() : null
        const line = {
          request: id, attempt, sent, arrived, ...(isCut && rebuildsBefore !== null ? { rebuilds: rebuildsNow() - rebuildsBefore } : {}), ...fields, ...(isCut ? { cut: true } : {}), marks,
          total: sent === null ? null : at - sent, beforeBoard: sent === null ? null : arrived - sent,
          inFlight: flight,
          loopMax: probeMax(loop, from, at), fsMax: probeMax(files, from, at, fsPending), cpuMax: probeMax(cpu, from, at),
          boardCpuMs: used === null ? null : Math.round(((used.user - cpuBefore.user) + (used.system - cpuBefore.system)) / 1000),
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
    action: worked.action ?? last.action, decideWhy: worked.decideWhy, stateWhy: worked.stateWhy, rebuilds: mostOf(arrivals, 'rebuilds'), arrivals: arrivals.length }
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
  const calls = slowCalls(Array.isArray(lines) ? lines : [], { overMs, from })
  if (calls.length === 0) return null
  const shares = sharesOf(calls)
  const whole = Object.values(shares).reduce((a, b) => a + b, 0)
  const parts = whole <= 0 ? [] : Object.entries(shares).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([part, ms]) => [part, Math.round((ms / whole) * 100)])
  const timed = calls.filter(call => Number.isFinite(call.boardCpuMs) && Number.isFinite(call.total) && call.total > 0)
  const boardShare = timed.length === 0 ? null : Math.round((timed.reduce((a, call) => a + call.boardCpuMs, 0) / timed.reduce((a, call) => a + call.total, 0)) * 100)
  const first = calls[0].arrived
  const reading = pc !== null && typeof pc === 'object' && Number.isFinite(pc.at) && pc.at >= first - PC_TOP_EVERY_MS && Array.isArray(pc.top) ? pc : null
  return { calls: calls.length, from: first, parts, boardShare, cpuMax: mostOf(calls, 'cpuMax'), loopMax: mostOf(calls, 'loopMax'), pc: reading, holders: holdersOf(stalls, first),
    slow: slowActionsOf(calls), decideWhys: decideWhysOf(calls) }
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
    const part = largestOf(sharesOf([call]))
    const key = JSON.stringify([action, part])
    const one = groups.get(key) ?? { action, part, ms: 0, list: [] }
    one.ms += ms
    one.list.push(call)
    groups.set(key, one)
  }
  return [...groups.values()].sort((a, b) => b.ms - a.ms).map(({ action, part, list }) => {
    const shares = sharesOf(list)
    const whole = Object.values(shares).reduce((a, b) => a + b, 0)
    return { action, part, pct: part !== null && whole > 0 ? Math.round((shares[part] / whole) * 100) : null, calls: list.length,
      inFlight: mostOf(list, 'inFlight'), rebuilds: mostOf(list, 'rebuilds'), afterWrite: list.filter(call => call.stateWhy === 'dirty').length }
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
