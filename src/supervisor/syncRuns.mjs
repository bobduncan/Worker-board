// B1638 (X93): what each sync run held the event loop for, read live. The stall log keeps stalls over 2 s only (stalls.mjs STALL_MS),
// so it never showed which part of a run was the longest, nor a delay of 1 to 2 s during it. Each run writes one line to a small
// file (`data/sync-runs.jsonl`, the newest MOST_RUNS): `{ from, to, parts, delays }`, `parts` each of its synchronous parts with its
// longest block in ms (src/rebuildMarks.mjs SYNC_PART_WORDS; a rule by its kind and id, 'watch rule stale-checkpoint'), `delays` each
// delay of the loop over 1 s that fell in the run (stalls.mjs `delaysDuring`): `{ at, ms, held, jobs }`, `held` the timed part that
// held the loop (null: none did) and `jobs` the board's jobs in flight then. A run goes from its begin to the end of what follows
// it in the same job (its incidents filed), so a delay there is in its line too. A line that cannot be made or written never
// stops a run. PURE but for the file and the timer, which are handed in.

import { mkdir, readFile } from 'node:fs/promises'
import { dirname } from 'node:path'

import { TICK_MS } from '../stalls.mjs'
import { writeUnflushed } from '../write.mjs'

/** How many runs the file keeps, the newest (one every 3 minutes: 5 hours). */
export const MOST_RUNS = 100
/** A delay is known once the loop's timer ran again (stalls.mjs TICK_MS): the line is made this long after the run. */
export const SETTLE_MS = 2 * TICK_MS

/** The parts of sync's of which a block ended in `from` to `to`, each with its longest block in ms. PURE. */
export function partsOf(blocks, from, to) {
  const parts = {}
  for (const one of blocks) {
    if (one.job !== 'sync' || one.at + one.ms < from || one.at > to) continue
    parts[one.part] = Math.max(parts[one.part] ?? 0, one.ms)
  }
  return parts
}

/**
 * The runs' file. `begin()` starts a run's line and answers its `end()`, which never throws and never holds the run: the line is
 * made and written SETTLE_MS later. `blocks()` the marks' blocks (rebuildMarks.mjs), `delays(from, to)` the loop's delays
 * (stalls.mjs `delaysDuring`). `saved()` is the last write. `settle` and `write` are the tests'.
 */
export function syncRuns({
  file, blocks, delays, now = Date.now, most = MOST_RUNS, read = readFile, write = writeUnflushed,
  settle = () => new Promise(done => { setTimeout(done, SETTLE_MS).unref() }),
}) {
  let lines = null
  let saving = Promise.resolve()

  const readLines = async () => {
    const text = await read(file, 'utf8').catch(error => {
      if (error?.code === 'ENOENT') return ''
      throw error
    })
    return text.split('\n').filter(line => line !== '')
  }

  const save = async run => {
    await settle()
    const line = JSON.stringify({ ...run, delays: delays(run.from, run.to) })
    lines = [...lines ?? await readLines(), line].slice(-most)
    await mkdir(dirname(file), { recursive: true })
    await write(file, `${lines.join('\n')}\n`)
  }

  return {
    begin() {
      const from = now()
      return () => {
        const to = now()
        saving = saving
          .then(() => save({ from, to, parts: partsOf(blocks(), from, to) }))
          .catch(() => { /* a line not written is written with the next run's, or lost when it could not be made: never sync's trouble */ })
      }
    },
    saved: () => saving,
  }
}
