// B1579 (X93, the rest after B1535): the marks of each state rebuild's parts on the event loop, so a loop stall left over reads which
// part of the rebuild held the loop (or that none did, and another job did). A part that runs in one synchronous block (the copy into
// the thread, the state's copy back, the light rows, the /api/state JSON) is timed by its own clock and kept as a BLOCK: when it ran and
// how long. Only a block can hold a stall (review lens 2): a part that awaits (reading the facts, the assets, the work after the build,
// a build in the loop) is timed by the loop's busy time while it ran (`performance.eventLoopUtilization`), which counts whatever else
// blocked the loop then, so it is kept for the measure only and never named as a holder. The blocks of the last KEEP_MS are kept
// (`blocks()`), each rebuild's sums of the newest MOST_REBUILDS (`recent()`); with a log file (the measure: WORKER_BOARD_PARTS_LOG) each
// rebuild and each page part is written as one JSON line too. PURE but for the clocks and the file, which are handed in.
// B1603 (X93, the sync job): another job's synchronous parts are kept in the same blocks list, each with its job (`job('sync')`), so a
// stall names the job and its part ("held by sync's watch rules 2.1 s"); a block without a job is the state rebuild's.
// B1638 (X93): the sync run's parts that were missing are such blocks too: the store's listing, parse and copy, the carrying out of the
// findings, and the JSON of sync.json and supervisor.json. Work that awaits in between is timed without its awaits (`span`), and work
// that comes in many small pieces (the store's files, over 5,700) as one block per stretch, never one per piece (`pieces`). A stall's
// holder is found once, when the stall log notes the stall, and saved with it (stalls.mjs): the blocks here are kept 10 minutes and are
// gone at a restart, so a later read found none and said "none" of a stall that had one.

import { appendFile } from 'node:fs/promises'
import { performance } from 'node:perf_hooks'

/** How many rebuilds' sums are kept. */
export const MOST_REBUILDS = 30
/** How long the blocks are kept: the rule board-slow looks back 10 minutes. */
export const KEEP_MS = 10 * 60_000
/** At most this many blocks are kept (a rebuild makes about four, a poll two). */
export const MOST_BLOCKS = 5000
/** A block shorter than this holds no stall. */
export const HOLD_MIN_MS = 100
/** The stall log's timer runs every 500 ms (stalls.mjs TICK_MS): a stall began up to this long before `at - ms`. */
export const TICK_SLACK_MS = 500

/** The parts, as the rule board-slow names them after "the state rebuild's". */
export const PART_WORDS = {
  app: 'app folder and account',
  sources: 'fact reading',
  assets: 'asset reading',
  store: 'store read in the loop',
  copyIn: 'copy into the thread',
  build: 'build in the loop',
  copyBack: 'copy back',
  after: 'work after the build',
  light: 'light rows',
  json: 'JSON',
}

/** B1603: the parts of the Supervisor's sync run (src/supervisor/loop.mjs), as a stall names them after "sync's". */
export const SYNC_PART_WORDS = {
  view: 'view',
  // B1638: the store as sync reads it (src/work/store.mjs `readStore`).
  storeList: 'store listing',
  storeParse: 'store parse',
  storeCopy: 'store copy',
  // Its own work in carrying out the findings (`applySync`), without the awaits of its ports.
  apply: 'carrying out of the findings',
  // sync.json: its text parsed at the run's load and made at its save, and the list of what was seen compared.
  syncRead: 'sync.json read',
  syncWrite: 'sync.json write',
  seen: 'sync.json compare',
  // supervisor.json: read at the run's load, its text before the run and after it, the copy before a save and the save's own text.
  memoryRead: 'memory read',
  memoryBefore: 'first memory text',
  memory: 'memory JSON',
  memoryCopy: 'memory copy',
  memoryWrite: 'memory write',
  // A child started on the loop (src/spawnThread.mjs, its fallback); each rule is its own block, named as it is ('watch rule stale-checkpoint').
  'process start': 'process start on the loop',
}

/** B1603: the words a held stall names its holder with, per job (none: the state rebuild), in one table. */
export const HOLD_WORDS = {
  rebuild: { owner: "the state rebuild's", parts: PART_WORDS },
  sync: { owner: "sync's", parts: SYNC_PART_WORDS },
  // B1643: the board's kept read of the test queue for the worker rows (testQueue.mjs `testQueueKeeper`): "held by the test queue's read 0.4 s".
  'test queue': { owner: "the test queue's", parts: { read: 'read' } },
}

/**
 * B1603: who held the loop, in words: `the state rebuild's copy back`, `sync's memory JSON`, `sync's watch rule stale-checkpoint` (a
 * rule's block is `<kind> rule <id>`, 'watch rule stale-checkpoint', and is named as it is). PURE.
 */
export function holderWords(held) {
  const job = typeof held?.job === 'string' ? held.job : 'rebuild'
  const words = Object.hasOwn(HOLD_WORDS, job) ? HOLD_WORDS[job] : { owner: `${job}'s`, parts: {} }
  return `${words.owner} ${Object.hasOwn(words.parts, held.part) ? words.parts[held.part] : held.part}`
}

const UNMARKED_SPAN = Object.freeze({ off: value => value, on: value => value })
/** B1638: the marks of a job that has none: each part runs as it is, and nothing is kept. */
export const UNMARKED = Object.freeze({ sync: (part, fn) => fn(), block: () => {}, span: () => UNMARKED_SPAN, pieces: () => fn => fn() })

/**
 * The marks: `begin()` answers one rebuild's `{ sync(part, fn), async part(part, fn), block(part, ms), busy(part, ms), end() }`;
 * `after(part, ms)` is a block of /api/state (its light rows, its JSON). `recent()`: `[{ from, to, parts: { part: loopMs } }]`, oldest
 * first; `blocks()`: `[{ part, at, ms }]` (`at` when the block began), oldest first.
 */
export function rebuildMarks({ now = Date.now, clock = () => performance.now(), busy = prev => performance.eventLoopUtilization(prev), most = MOST_REBUILDS, keepMs = KEEP_MS, logFile = null, append = appendFile, later = setImmediate } = {}) {
  const kept = []
  let spans = []
  const add = (one, part, ms) => {
    if (!Number.isFinite(ms) || ms < 0) return
    one.parts[part] = Math.round((one.parts[part] ?? 0) + ms)
  }
  const keepSpan = (one, end) => {
    spans.push(one)
    if (spans.length > MOST_BLOCKS || end - spans[0].at > keepMs) spans = spans.filter(span => end - span.at <= keepMs).slice(-MOST_BLOCKS)
  }
  const keepBlock = (part, ms, end = now(), job = null) => {
    if (!Number.isFinite(ms) || ms < 0) return
    keepSpan({ part, at: Math.round(end - ms), ms: Math.round(ms), ...(job === null ? {} : { job }) }, end)
  }
  /** B1638: the pieces of one part (`job`, `pieces`): one block per stretch that can hold a stall, and the longest of the shorter ones. */
  const piecesOf = (part, job) => {
    // The stretch of this turn of the loop (null: none began in it), and the kept one of the stretches too short to hold a stall.
    let stretch = null
    let short = null
    const begin = () => {
      const made = { ms: 0, block: { part, at: 0, ms: 0, job }, isKept: false }
      later(() => {
        if (stretch === made) stretch = null
      })
      return made
    }
    const add = ms => {
      if (!Number.isFinite(ms) || ms < 0) return
      stretch ??= begin()
      const one = stretch
      const end = now()
      one.ms += ms
      // The block grows with each piece, so the stall log's timer sees the whole stretch, whenever it runs.
      Object.assign(one.block, { at: Math.round(end - one.ms), ms: Math.round(one.ms) })
      if (one.ms >= HOLD_MIN_MS) {
        if (short === one) short = null
      } else if (short !== one) {
        if (short !== null && one.ms <= short.ms) return
        const was = short?.block
        spans = spans.filter(span => span !== was)
        short = one
      }
      if (one.isKept) return
      one.isKept = true
      keepSpan(one.block, end)
    }
    return fn => {
      const at = clock()
      try {
        return fn()
      } finally {
        add(clock() - at)
      }
    }
  }
  return {
    begin() {
      const one = { from: now(), to: null, parts: {} }
      return {
        sync(part, fn) {
          const at = clock()
          try {
            return fn()
          } finally {
            const ms = clock() - at
            add(one, part, ms)
            keepBlock(part, ms)
          }
        },
        async part(part, fn) {
          const was = busy()
          try {
            return await fn()
          } finally {
            add(one, part, busy(was).active)
          }
        },
        /** A block of `ms` that just ended (the copy into the thread, the state's copy back). */
        block(part, ms) {
          add(one, part, ms)
          keepBlock(part, ms)
        },
        /** The loop's busy time of a part that awaited (a build in the loop): measured, never a holder. */
        busy: (part, ms) => add(one, part, ms),
        end() {
          if (one.to !== null) return
          one.to = now()
          kept.push(one)
          while (kept.length > most) kept.shift()
          if (logFile !== null) void append(logFile, `${JSON.stringify(one)}\n`).catch(() => {})
        },
      }
    },
    /** A block of /api/state (the light rows, its JSON), kept as one block of its own; written to the log as a line of its own. */
    after(part, ms, at = now()) {
      if (!Number.isFinite(ms)) return
      keepBlock(part, ms, at)
      if (logFile !== null && ms >= 1) void append(logFile, `${JSON.stringify({ at, [part]: Math.round(ms) })}\n`).catch(() => {})
    },
    /**
     * B1603: the marks of another job (`name`: 'sync'): `sync(part, fn)` times one synchronous part and keeps it as a block of that
     * job; `block(part, ms)` keeps a block of `ms` that just ended (a child's start made on the loop).
     * B1638: `span(part)` times work with awaits in it without them: it runs from its call, `off(value)` ends its stretch as a block
     * and `on(value)` begins the next, both answer `value` (`const done = own.on(await own.off(asked))`); `off()` ends it.
     * `pieces(part)` answers `piece(fn)` for work that comes in many small synchronous pieces (the store's files, as each is read):
     * the pieces of one turn of the loop are one stretch, and its block grows with each. A stretch of HOLD_MIN_MS or more is a block of
     * its own; of the shorter ones only the longest is kept: none of them can hold a stall, and on a slow disk each file is a turn of
     * its own. So one read of the store adds a few blocks, never one per file (the list holds MOST_BLOCKS for all jobs).
     */
    job(name) {
      return {
        sync(part, fn) {
          const at = clock()
          try {
            return fn()
          } finally {
            keepBlock(part, clock() - at, now(), name)
          }
        },
        block: (part, ms) => keepBlock(part, ms, now(), name),
        span(part) {
          let at = clock()
          return {
            off(value) {
              if (at !== null) keepBlock(part, clock() - at, now(), name)
              at = null
              return value
            },
            on(value) {
              at ??= clock()
              return value
            },
          }
        },
        pieces: part => piecesOf(part, name),
      }
    },
    recent: () => kept.map(one => ({ ...one, parts: { ...one.parts } })),
    blocks: () => spans.map(one => ({ ...one })),
  }
}

/**
 * Whether a block ran in the time `from` to `to`, where `from` is a moment no block spans (the loop's timer ran, a run began): a
 * synchronous block lies wholly before such a moment or wholly after it, so its middle says which. Its end cannot (B1638, chat 1's
 * review): a block often ends in the very millisecond the timer runs after it (sync's rules run right before the timers), and its `at`
 * and `ms` are rounded, each to a millisecond; its begin cannot either, for a block that began as the timer ran. PURE.
 */
export const ranIn = (block, from, to) => block.at + block.ms / 2 >= from && block.at <= to

/**
 * Which block held the loop during a loop stall `{ at, ms }` (`blocks`: `blocks()`): the longest block of at least HOLD_MIN_MS that
 * ran within the stall (`ranIn`: after the timer's last run, `at - ms - TICK_SLACK_MS`, and begun by `at`); null when none did:
 * another job held the loop. PURE.
 */
export function heldBy(stall, blocks, slackMs = TICK_SLACK_MS) {
  if (!Number.isFinite(stall?.at) || !Number.isFinite(stall?.ms)) return null
  const from = stall.at - stall.ms - slackMs
  let best = null
  for (const one of Array.isArray(blocks) ? blocks : []) {
    if (!Number.isFinite(one?.at) || !Number.isFinite(one?.ms) || one.ms < HOLD_MIN_MS) continue
    if (!ranIn(one, from, stall.at)) continue
    if (best === null || one.ms > best.ms) best = { part: one.part, ms: one.ms, ...(typeof one.job === 'string' ? { job: one.job } : {}) }
  }
  return best
}

/**
 * Each loop stall of `stalls` that has no answer yet with `held` (`heldBy`: the block that held the loop then, or null: none of the
 * timed parts did); the others as they are. B1638: an answer, also the answer "none" (null), is never made anew: the stall log gives
 * each stall its own once, when it notes it (stalls.mjs). PURE.
 */
export function withHolds(stalls, blocks) {
  return (Array.isArray(stalls) ? stalls : []).map(one => (one?.kind === 'loop' && one.held === undefined ? { ...one, held: heldBy(one, blocks) } : one))
}
