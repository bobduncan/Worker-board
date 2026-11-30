// B1638 (X93): what each sync run held the event loop for, read live. The stall log keeps stalls over 2 s only (stalls.mjs STALL_MS),
// so it never showed which part of a run was the longest, nor a delay of 1 to 2 s during it. Each run writes one line to a small
// file (`data/sync-runs.jsonl`): `{ from, to, parts, delays }`, `parts` each of its synchronous parts with its longest block in ms
// (src/rebuildMarks.mjs SYNC_PART_WORDS; a rule by its kind and id, 'watch rule stale-checkpoint'), `delays` each delay of the loop
// over 1 s that fell in the run (stalls.mjs `delaysDuring`): `{ at, ms, held, jobs }`, `held` the timed part that held the loop (null:
// none did) and `jobs` the board's jobs in flight then. A run goes from its begin to the end of what follows it in the same job (its
// incidents filed), so a delay there is in its line too.
// It never holds a run or grows (chat 1's review): the line is made beside the run, from what the marks and the stall log hold in
// memory (no read of the store or the state); the lines are capped by number and by size, in the file and in memory; one write goes
// at a time and takes every line made meanwhile, so nothing piles up behind a write that is slow or never ends. A line that cannot
// be made is lost, one that cannot be written goes with the next. PURE but for the file and the timer, which are handed in.

import { mkdir, readFile } from 'node:fs/promises'
import { dirname } from 'node:path'

import { ranIn } from '../rebuildMarks.mjs'
import { TICK_MS } from '../stalls.mjs'
import { writeUnflushed } from '../write.mjs'

/** How many runs the file keeps, the newest (one every 3 minutes: 5 hours). */
export const MOST_RUNS = 100
/** How large the file may grow (characters): the oldest lines go first. A line of a live run is 2 to 3 KB. */
export const MOST_SIZE = 512 * 1024
/** A delay is known once the loop's timer ran again (stalls.mjs TICK_MS): the line is made this long after the run. */
export const SETTLE_MS = 2 * TICK_MS

/** The parts of sync's of which a block ran in `from` to `to` (rebuildMarks.mjs `ranIn`), each with its longest block in ms. PURE. */
export function partsOf(blocks, from, to) {
  const parts = {}
  for (const one of blocks) {
    if (one.job !== 'sync' || !ranIn(one, from, to)) continue
    parts[one.part] = Math.max(parts[one.part] ?? 0, one.ms)
  }
  return parts
}

/** The newest of `all` lines: at most `most`, and at most `size` characters with their line ends (a line too long for that is left out). PURE. */
export function newestOf(all, most = MOST_RUNS, size = MOST_SIZE) {
  const lines = all.filter(line => line.length < size)
  let left = size
  let first = lines.length
  while (first > 0 && lines.length - first < most && lines[first - 1].length + 1 <= left) {
    first -= 1
    left -= lines[first].length + 1
  }
  return lines.slice(first)
}

/**
 * The runs' file. `begin()` starts a run's line and answers its `end()`, which never throws and never waits: the line is made
 * SETTLE_MS later and written beside the runs. `blocks()` the marks' blocks (rebuildMarks.mjs), `delays(from, to)` the loop's delays
 * (stalls.mjs `delaysDuring`). `saved()`: the newest line made and the write under way ended. `read`, `write` and `settle` are the tests'.
 */
export function syncRuns({
  file, blocks, delays, now = Date.now, most = MOST_RUNS, size = MOST_SIZE, read = readFile, write = writeUnflushed,
  settle = () => new Promise(done => { setTimeout(done, SETTLE_MS).unref() }),
}) {
  // The lines as the file should hold them; until the file was read (`isRead`), only those made since the start.
  let lines = []
  let isRead = false
  let isDirty = false
  let writing = null
  let making = Promise.resolve()

  const put = async () => {
    if (!isRead) {
      const text = await read(file, 'utf8').catch(error => {
        if (error?.code === 'ENOENT') return ''
        throw error
      })
      lines = newestOf([...text.split('\n').filter(line => line !== ''), ...lines], most, size)
      isRead = true
    }
    await mkdir(dirname(file), { recursive: true })
    await write(file, lines.map(line => `${line}\n`).join(''))
  }

  /** One write at a time; a line made during one is written by the next, which takes them all. */
  const writeAll = async () => {
    while (isDirty) {
      isDirty = false
      await put().catch(() => { /* the lines stay in memory and go with the next run's write */ })
    }
    writing = null
  }

  const make = async (from, to) => {
    await settle()
    const line = JSON.stringify({ from, to, parts: partsOf(blocks(), from, to), delays: delays(from, to) })
    lines = newestOf([...lines, line], most, size)
    isDirty = true
    writing ??= writeAll()
  }

  return {
    begin() {
      const from = now()
      return () => {
        making = make(from, now()).catch(() => { /* a line that cannot be made is lost: never sync's trouble */ })
      }
    },
    saved: async () => {
      await making
      await writing
    },
  }
}
