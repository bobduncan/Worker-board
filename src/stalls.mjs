// B934 (X93 on 2026-11-02: after B917 the board answered fast, but stalled 6 to 13 s around the workers' hand-overs, and
// nothing named what it was doing then): the board's own stall log. A timer measures how late the event loop runs it; a
// delay over 2 s is a stall, and a work call answered after 2 s is one too (it waited on something while the loop ran).
// Each is written with the requests and the board's own jobs that ran during it (a chat log being written, a state rebuild,
// the supervisor's sweep, a hand-over, ...), to a small data file (`data/stalls.json`, the newest 50); the rule board-slow
// cites the newest. What runs is told with `track(kind, words, fn)` (or `begin` and its `end`). PURE but for the timer and
// the file, which are handed in.
// B1638 (X93): a loop stall is written with its holder too: the timed part that held the loop (rebuildMarks.mjs `heldBy`, the one rule),
// or null when none did. It is found once, when the stall is noted (a part is kept as a block the moment it ends, so before the timer
// runs), and stays as it was saved: the blocks are gone after 10 minutes and at a restart. A stall of before that has none: not known.
// Delays of the loop over DELAY_MS (1 s) are kept in memory only (`delaysDuring`), for the line each sync run writes
// (supervisor/syncRuns.mjs); what counts as a stall stays STALL_MS.

import { mkdir, readFile } from 'node:fs/promises'
import { dirname } from 'node:path'

import { withHolds } from './rebuildMarks.mjs'
import { JUMP_MS, MOST_NAMED, SLEEP_MS, stallOf } from './stallWords.mjs'
import { writeUnflushed } from './write.mjs'
import { outsideCall } from './callTrace.mjs'

/** A delay of the event loop, or a work call's wait, longer than this is a stall. */
export const STALL_MS = 2000
/** B1638: a delay of the event loop longer than this is kept for `delaysDuring`, also one too short to be a stall. */
export const DELAY_MS = 1000
/** B1638: how long, and how many of, such delays are kept (a sync run takes seconds, at most a few minutes). */
const DELAYS_KEEP_MS = 30 * 60_000
const MOST_DELAYS = 500
/** How often the timer looks at the loop. */
export const TICK_MS = 500
/** How many stalls the file keeps (the newest). */
export const MOST_STALLS = 50
/** How long the words of one request or job may be. */
const MOST_WORDS = 100
/** How long a request or job that ended is kept, so a stall noticed after it ended still names it. */
const ENDED_KEEP_MS = 60_000

const wordsOf = words => String(words ?? '').replace(/\s+/g, ' ').trim().slice(0, MOST_WORDS) || 'unnamed'

/**
 * The log: `track(kind, words, fn)` runs `fn` as a request (`kind` 'request') or a job of the board ('job') and answers
 * its value; `begin(kind, words)` answers its `end()`. `tick(from, to, every)`: the timer ran at `from` and next at `to`,
 * `every` ms apart when the loop is free; a delay over `overMs` is a loop stall. `slowCall(words, from, to)`: a work call that took over `overMs` is a call stall.
 * Each stall names what ran between its `from` and `to`. `recent()` the stalls, oldest first; `saved()` the last write.
 * `file` null keeps them in memory only. B1638: `blocks()` (rebuildMarks.mjs) gives each loop stall its holder (`held`, null for
 * none) when it is noted; without it a stall has none. `delaysDuring(from, to)`: the loop's delays over DELAY_MS in that time,
 * `[{ at, ms, held, jobs }]`, oldest first (no sleep is one).
 * B1049: a stall of the loop (`tick`) is written as a sleep of the PC (`kind: 'sleep'`, naming no request or job) when it lasts over
 * SLEEP_MS (10 min), spans a clock jump (`tick`'s monotonic time and the wall time disagree by over JUMP_MS) or began before the
 * board did (`startedAt`): a sleep is kept and shown, never counted as a slow board. A work call (`slowCall`) is a sleep only when it
 * was sent before the board began: however long it waited, the loop kept ticking, so the PC was awake (round 2).
 */
export function stallLog({ now = Date.now, overMs = STALL_MS, most = MOST_STALLS, file = null, fs = { readFile, mkdir }, startedAt = now(), blocks = null } = {}) {
  const open = new Map()
  let delays = []
  const ended = []
  let stalls = []
  let seq = 0
  let saving = Promise.resolve()
  let loaded = null

  const load = () => {
    loaded ??= (async () => {
      if (file === null) return
      try {
        const raw = JSON.parse(await fs.readFile(file, 'utf8'))
        const read = (Array.isArray(raw?.stalls) ? raw.stalls : []).map(stallOf).filter(one => one !== null)
        stalls = [...read, ...stalls].slice(-most)
      } catch {
        // no file yet, or a torn one: the log starts empty
      }
    })()
    return loaded
  }

  const save = () => {
    if (file === null) return saving
    saving = saving.then(async () => {
      await load()
      try {
        await fs.mkdir(dirname(file), { recursive: true })
        await writeUnflushed(file, `${JSON.stringify({ stalls }, null, 1)}\n`)
      } catch {
        // kept in memory all the same
      }
    })
    return saving
  }

  /** One request or job begins: answers its `end()`; `end.as(words)` names it anew (a call's chat, once it is known). */
  function begin(kind, words) {
    const id = ++seq
    open.set(id, { kind, words: wordsOf(words), since: now() })
    const end = () => {
      const one = open.get(id)
      if (one === undefined) return
      open.delete(id)
      const at = now()
      ended.push({ ...one, end: at })
      while (ended.length > 0 && at - ended[0].end > ENDED_KEEP_MS) ended.shift()
      if (ended.length > 500) ended.shift()
    }
    end.as = later => {
      if (open.has(id)) open.get(id).words = wordsOf(later)
    }
    return end
  }

  async function track(kind, words, fn) {
    const end = begin(kind, words)
    try {
      return await fn()
    } finally {
      end()
    }
  }

  /** What ran between `from` and `to`: the open ones begun before `to`, and the ended ones that ended at `from` or later. */
  const during = (from, to, kind, but = null) => [...[...open.values()].filter(one => one.since <= to), ...ended.filter(one => one.end >= from && one.since <= to)]
    .filter(one => one.kind === kind && one !== but)
    .map(one => one.words)
    .filter((words, index, all) => all.indexOf(words) === index)
    .slice(0, MOST_NAMED)

  const keep = stall => {
    stalls.push(stall)
    if (stalls.length > most) stalls = stalls.slice(-most)
    // B1718 (chat 1's short check, R5): its file calls are no work call's own.
    outsideCall(() => void save())
    return stall
  }

  /**
   * The timer ran last at `from`, was due `every` ms later and ran at `to`: a delay over `overMs` is a stall of the loop,
   * with what ran from `from` to `to` (the block began after `from`) and the timed part that held the loop then. A delay over
   * DELAY_MS is kept for `delaysDuring`, a stall or not.
   */
  function tick(from, to, every = 0, monoMs = null) {
    if (!Number.isFinite(from) || !Number.isFinite(to) || to - from - every <= Math.min(overMs, DELAY_MS)) return null
    const ms = to - from - every
    if (ms > SLEEP_MS || from < startedAt || (Number.isFinite(monoMs) && Math.abs(to - from - monoMs) > JUMP_MS)) {
      return ms > overMs ? keep({ at: to, ms, kind: 'sleep', requests: [], jobs: [] }) : null
    }
    const late = { at: to, ms, kind: 'loop', requests: during(from, to, 'request'), jobs: during(from, to, 'job') }
    const [held] = blocks === null ? [late] : withHolds([late], blocks())
    if (ms > DELAY_MS) delays = [...delays.filter(one => to - one.at <= DELAYS_KEEP_MS), { ...held, from }].slice(-MOST_DELAYS)
    return ms > overMs ? keep(held) : null
  }

  /** A work call (`words`) begun at `from` and answered at `to`: one over `overMs` is a stall, with what ran beside it. */
  function slowCall(words, from, to) {
    if (!Number.isFinite(from) || !Number.isFinite(to) || to - from <= overMs) return null
    // Round 2: a call that waited long is not a sleep by its length: the loop kept ticking, so the PC was awake (a real sleep is
    // logged by tick() from the timer's gap). Only a call sent before the board began is no case of this board.
    // Round 3: a call sent before a sleep the timer logged began and answered after it ended is that sleep, not a call of 8.5 h.
    const spans = stalls.some(one => one.kind === 'sleep' && from <= one.at - one.ms + JUMP_MS && to >= one.at)
    if (from < startedAt || spans) return keep({ at: to, ms: to - from, kind: 'sleep', requests: [], jobs: [] })
    const call = wordsOf(words)
    return keep({ at: to, ms: to - from, kind: 'call', call, requests: during(from, to, 'request').filter(one => one !== call), jobs: during(from, to, 'job') })
  }

  return {
    begin,
    track,
    tick,
    slowCall,
    /** B1139: the board's jobs that ran between `from` and `to` (a work call's trace names them). */
    jobsDuring: (from, to) => during(from, to, 'job'),
    /**
     * B1638: see above; a delay is of the time when the timer's last run before it came before `to` and it ended after `from`. Not in the
     * same millisecond: after a hold the timer and sync's own are due together, so sync begins as a delay that was not its own ends.
     */
    delaysDuring: (from, to) => delays.filter(one => one.from < to && one.at > from)
      .map(({ at, ms, held, jobs }) => ({ at, ms, ...(held === undefined ? {} : { held }), jobs: [...jobs] })),
    load,
    recent: () => stalls.map(one => ({ ...one, requests: [...one.requests], jobs: [...one.jobs] })),
    saved: () => saving,
  }
}

/**
 * Starts the timer that measures the loop's delay: every `every` ms it notes when it ran; a run later than its due time
 * by over the log's limit is a stall (`log.tick`). Answers the stop. `setTimer`/`clearTimer` are the clock's (the tests').
 */
export function watchLoop(log, { every = TICK_MS, now = Date.now, mono = () => performance.now(), setTimer = setInterval, clearTimer = clearInterval } = {}) {
  let last = now()
  let lastMono = mono()
  const timer = setTimer(() => {
    const at = now()
    const atMono = mono()
    log.tick(last, at, every, atMono - lastMono)
    last = at
    lastMono = atMono
  }, every)
  timer?.unref?.()
  return () => clearTimer(timer)
}
