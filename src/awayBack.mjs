// Away part 6 ("I'm back"): the keeper of data/away-back.json, the summary of the last Away (src/awaySummary.mjs), on the PC's first board
// (the mode writer) only. When the CPU limiter tells an end of Away (`ended`, src/cpu.mjs) whose time differs from the kept summary's, it
// reads the records, builds the summary and saves it (atomically), and only then starts the sleep rule's one read (src/sleepLog.mjs),
// whose answer goes into the same file. A later Away makes a new one: the old summary is replaced. The page reads it (GET /api/away-back)
// and marks it Seen (POST /api/away-back/seen). Every write goes down one chain; the sleep read is outside it, so Seen never waits for it.
// Nothing here holds the switch: `hear` returns at once.

import { readFile } from 'node:fs/promises'

import { awaySummary, keptSummaryOf } from './awaySummary.mjs'
import { pcOf, readSleepLog } from './sleepLog.mjs'
import { writeAtomic } from './write.mjs'

/**
 * `file` data/away-back.json; `now` the clock; `records()` the records as read, `{ items, forYou, landings, history, prefix }` (each null
 * when it could not be read; it may throw, then every line is "not known"); `readPc(from)` the sleep log's read (`readSleepLog`); `log` one
 * line for what failed.
 */
export function awayBackKeeper({ file, now = Date.now, records, readPc = from => readSleepLog({ from }), read = path => readFile(path, 'utf8'), write = writeAtomic, log = () => {} }) {
  // undefined: not read yet; null: none kept (not there, or broken).
  let kept
  let chain = Promise.resolve()
  const queue = job => {
    const turn = chain.then(job)
    chain = turn.then(() => {}, error => log(`Away's summary: ${error instanceof Error ? error.message : String(error)}`))
    return turn
  }
  const load = async () => {
    if (kept !== undefined) return kept
    try {
      kept = keptSummaryOf(await read(file))
    } catch (error) {
      if (error?.code !== 'ENOENT') log(`Away's summary could not be read (${error?.code ?? error?.message}): it is made anew at the next end of Away.`)
      kept = null
    }
    return kept
  }
  // What is kept in memory is what the file holds: a write that failed changes neither.
  const save = async summary => {
    await write(file, `${JSON.stringify(summary)}\n`)
    kept = summary
  }
  const gather = async () => {
    try {
      return await records()
    } catch (error) {
      log(`Away's summary: the records could not be read (${error instanceof Error ? error.message : String(error)}).`)
      return {}
    }
  }

  /**
   * Hears the limiter's `ended`; builds a summary once for each end. Answers when its PC line is in too (true), or false when there was
   * nothing to build; it never rejects (what failed is logged). The board does not wait for it.
   */
  async function hear(ended) {
    if (ended === null || ended === undefined || !Number.isFinite(ended.at)) return false
    try {
      const summary = await queue(async () => {
        const before = await load()
        if (before !== null && before.to === ended.at) return null
        const made = awaySummary(ended, await gather(), now())
        await save(made)
        return made
      })
      if (summary === null) return false
      // Only after the summary is saved: the PC's line. A failure or timeout is "not known" (pcOf) and changes nothing else.
      const from = summary.from ?? ended.at
      let read
      try {
        read = await readPc(from)
      } catch (error) {
        read = { ok: false, why: `Windows' log did not answer (${error instanceof Error ? error.message : String(error)})` }
      }
      const pc = pcOf(read, { from, to: ended.at, readAt: now() })
      return await queue(async () => {
        // A later end replaced it meanwhile: its own read fills that one.
        if (kept?.to !== summary.to) return false
        await save({ ...kept, pc })
        return true
      })
    } catch {
      // Logged by the chain already (queue); the switch never hears of it, and the next end of Away tries anew.
      return false
    }
  }

  return {
    hear,
    /** The kept summary, or null. */
    view: () => queue(load),
    /** The person's Seen: `seen` set to now, kept. */
    seen: () => queue(async () => {
      const summary = await load()
      if (summary === null) return { ok: false, status: 404, why: 'No summary of an Away is kept.' }
      await save({ ...summary, seen: now() })
      return { ok: true, result: kept }
    }),
  }
}
