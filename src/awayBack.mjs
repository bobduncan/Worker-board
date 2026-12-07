// Away part 6 ("I'm back"): the keeper of data/away-back.json, the summary of the last Away (src/awaySummary.mjs), on the PC's first board
// (the mode writer) only. When the CPU limiter tells an end of Away that cpu.json holds (`onEnded`, src/cpu.mjs) whose time differs from the
// kept summary's, it reads the records, builds the summary and saves it (atomically), and only then starts the sleep rule's read
// (src/sleepLog.mjs), whose answer goes into the same file. A later Away makes a new one: the old summary is replaced. The page reads it
// (GET /api/away-back, at once from what is kept) and marks it Seen (POST /api/away-back/seen, naming the summary's `to`). Every write goes
// down one chain; the sleep read is outside it. Nothing here holds the switch: `hear` is never awaited by it.
//
// The early core review's round (2026-12-05, .claude/plans/review-away6-golive1-2026-12-05.md): a held read is tried again and never taken
// for "none kept" (1); a summary whose PC line never came gets its read at the next hearing (2); a sleep without its wake is read once more
// a little later (10); an Away whose start is not known gets "not known" for the PC (12); Seen names its summary (13); GET answers at once
// and the records' read has a time limit (14).
//
// R7 (the page step, 2026-12-06): Seen answers at once. While a build for a newer end is queued or running (`building`, its `to`), a Seen
// of the older summary is refused at once (409, NEWER_BEING_MADE); otherwise it goes down the chain, which then holds only fast saves.
// What memory shows is only what a save wrote: a Seen whose save fails answers 503 and is held (`seenHeld`), and the next save of the same
// summary writes it too. A board stopped before that save forgets it: the card comes back after the restart (written down in DESIGN.md).
//
// The clean-up round (2026-12-06, chat 4): a hearing that saved nothing because something failed answers null, and the CPU limiter tells
// that end again at its next pass (R2); the PC line's read knows when the summary was saved (R4); the sleep read's PowerShell starts in a
// children's thread of its own, never on the board's loop (15); a Seen whose read of the kept file failed says so (D2). Its review: a
// streak of failed hearings of one end logs only its first failure (1); GET says whether a newer build runs (`building`, 3); the sleep
// read's thread marks a start it makes on the loop (`block`, 4).

import { readFile } from 'node:fs/promises'

import { awaySummary, keptSummaryOf } from './awaySummary.mjs'
import { powershell } from './cpu.mjs'
import { SLEEP_WITHOUT_WAKE, pcOf, readSleepLog } from './sleepLog.mjs'
import { spawnThread } from './spawnThread.mjs'
import { again, writeAtomic } from './write.mjs'

/** How long the records' read may take at most before every line is "not known" (ms). */
export const RECORDS_MS = 60_000
/** Review 10: how long after the first read a sleep without its wake is read once more (its wake event comes up to ~30 s after the wake). */
export const WAKE_AGAIN_MS = 2 * 60_000

/** R7: the words of a Seen refused at once while a newer summary is being built. */
export const NEWER_BEING_MADE = 'A newer summary is being made; it shows here in a moment.'
/** C4: the words of a Seen that could not be saved (a failed write or read of the kept file): plain, no path. */
export const NOT_SAVED = 'Not saved: the board could not write the summary just now. Click Seen again.'
/** D2: the words of a Seen whose read of the kept file failed (nothing was written or tried): plain, no path. */
export const NOT_READ = 'Not saved: the board could not read the summary just now. Click Seen again.'

const message = error => (error instanceof Error ? error.message : String(error))
const notKnownPc = (why, readAt) => ({ lines: [], noSleepSeen: false, notKnown: why, readAt })

/**
 * The records an end of Away is summed up from, as the board reads them (the keeper's `records`): `work()` the store's read, `readState()`
 * the board's state, `store` the history store (its `aliveAt()`: the board's last look), `text(name)` a data/ file's text or null. R3: the last look is taken first, before
 * the history, so a look the history does not hold yet is never later than it. Review 3: that look closes an open gap; review 4: only the
 * workers the board lists now, without leftover lanes and Main (an unreadable list: null, "not known").
 */
export async function awayBackRecords({ work, readState, store, text }) {
  const alive = store?.aliveAt?.() ?? null
  const stored = await work()
  const state = await readState()
  const lanes = Array.isArray(state?.chats) ? state.chats : null
  return {
    items: stored?.ok === true ? stored.items : null, forYou: Array.isArray(state?.forYou) ? state.forYou : null, prefix: state?.chatPrefix ?? '',
    landings: await text('landings.jsonl'), history: await text('history.jsonl'), aliveAt: alive,
    workers: lanes === null ? null : lanes.filter(lane => !lane.isLeftover && !lane.isMain).map(lane => lane.name),
  }
}

/**
 * Review 15: the sleep log's read as the keeper makes it: its PowerShell starts in a children's thread (src/spawnThread.mjs, made at the
 * first read and kept), never on the board's loop, where each start holds it 0.4-1.7 s. `thread` makes it (the tests give their own).
 */
export function threadedSleepRead({ thread = spawnThread, block = null } = {}) {
  let children = null
  return from => {
    // The clean-up's review 4: with the board's marks (`block`), as every children's thread is made: a start on the loop (its fallback) is named.
    children ??= thread({ block })
    return readSleepLog({ from, run: (script, timeoutMs) => powershell(script, '', timeoutMs, children.run) })
  }
}

/**
 * `file` data/away-back.json; `now` the clock; `records()` the records as read, `{ items, forYou, landings, history, prefix, aliveAt,
 * workers }` (each null when it could not be read; it may throw or hang, then every line is "not known"); `readPc(from)` the sleep log's
 * read (`threadedSleepRead`, in a children's thread made by `thread`, `block` the board's marks of a start on the loop); `wait(ms)` the
 * pause before a second read; `log` one line for what failed (a streak of failed hearings of one end: its first only).
 */
export function awayBackKeeper({
  file, now = Date.now, records, thread = spawnThread, block = null, readPc = threadedSleepRead({ thread, block }), read = path => readFile(path, 'utf8'), write = writeAtomic,
  log = () => {}, recordsMs = RECORDS_MS, wakeAgainMs = WAKE_AGAIN_MS, wait = ms => new Promise(done => setTimeout(done, ms).unref?.()),
}) {
  // undefined: not read yet (or a read that failed: the next call reads again); null: none kept (not there, or broken).
  let kept
  // Review 2: the summaries (by their `to`) whose PC read runs in this process.
  const reading = new Set()
  let chain = Promise.resolve()
  // R7: the `to` of a build that is queued or running, or null.
  let building = null
  // R7: a Seen whose save failed, `{ to, at }`: written with the next save of that summary (memory never shows it before).
  let seenHeld = null
  // The clean-up's review 1: the end (`to`) whose hearings are failing now; its later failures are not logged again.
  let failing = null
  const queue = (job, quiet = false) => {
    const turn = chain.then(job)
    chain = turn.then(() => {}, error => { if (!quiet) log(`Away's summary: ${message(error)}`) })
    return turn
  }
  /**
   * Review 1: read as readKept reads cpu.json: tried again while Windows holds the file (`again`); only a file that is not there, or
   * broken, is "none kept". Any other error is thrown, and nothing is cached, so the next call reads again.
   */
  const load = async () => {
    if (kept !== undefined) return kept
    let text = null
    try {
      text = await again(() => read(file))
    } catch (error) {
      if (error?.code !== 'ENOENT') throw new Error(`data/away-back.json could not be read (${error?.code ?? message(error)}): it is read again at the next call`)
    }
    // A save that ran meanwhile wins over what this read found.
    if (kept === undefined) kept = text === null ? null : keptSummaryOf(text)
    return kept
  }
  // What is kept in memory is what the file holds: a write that failed changes neither.
  const save = async summary => {
    if (seenHeld !== null && seenHeld.to !== summary.to) seenHeld = null
    const written = seenHeld !== null && (summary.seen === null || summary.seen === undefined) ? { ...summary, seen: seenHeld.at } : summary
    await write(file, `${JSON.stringify(written)}\n`)
    kept = written
    if (written.seen !== null && written.seen !== undefined) seenHeld = null
  }
  // Review 14: the records' read has a time limit; one that fails or hangs gives every line "not known".
  const gather = async () => {
    let timer
    try {
      return await Promise.race([
        Promise.resolve().then(records),
        new Promise((done, fail) => { timer = setTimeout(() => fail(new Error(`no answer in ${Math.round(recordsMs / 1000)} s`)), recordsMs); timer.unref?.() }),
      ])
    } catch (error) {
      log(`Away's summary: the records could not be read (${message(error)}).`)
      return {}
    } finally {
      clearTimeout(timer)
    }
  }
  const readOnce = async from => {
    try {
      return await readPc(from)
    } catch (error) {
      return { ok: false, why: `Windows' log did not answer (${message(error)})` }
    }
  }

  /** The PC's line of a saved summary, and its save; once at a time per summary in this process. */
  async function fillPc(summary, quiet = false) {
    if (reading.has(summary.to)) return false
    reading.add(summary.to)
    try {
      const from = summary.from
      let pc
      // Review 12: an Away whose start is not known has no window: never "no sleep seen".
      if (!Number.isFinite(from) || from > summary.to) pc = notKnownPc('when Away went on is not known', now())
      else {
        pc = pcOf(await readOnce(from), { from, to: summary.to, readAt: now(), builtAt: summary.builtAt })
        // Review 10: woken after its end, the read may come before Windows wrote the wake: once more, a little later.
        if (pc.notKnown === SLEEP_WITHOUT_WAKE) {
          await wait(wakeAgainMs)
          pc = pcOf(await readOnce(from), { from, to: summary.to, readAt: now(), builtAt: summary.builtAt })
        }
      }
      return await queue(async () => {
        // A later end replaced it meanwhile: its own read fills that one.
        if (kept?.to !== summary.to) return false
        await save({ ...kept, pc })
        return true
      }, quiet)
    } finally {
      reading.delete(summary.to)
    }
  }

  /**
   * Hears a kept end of Away; builds a summary once for each end, and fills its PC line (also one a stopped board left null, review 2).
   * Answers true when a PC line was saved, false when there was nothing to do, and R2: null when a read or a save failed, so nothing new
   * was kept (the CPU limiter tells the end again at its next pass); it never rejects (what failed is logged).
   */
  async function hear(ended) {
    if (ended === null || ended === undefined || !Number.isFinite(ended.at)) return false
    // R7: marked before it waits in the queue; a later hearing's mark wins, and only the build that set it clears it.
    building = ended.at
    const done = () => { if (building === ended.at) building = null }
    const quiet = failing === ended.at
    try {
      const summary = await queue(async () => {
        const before = await load()
        if (before !== null && before.to === ended.at) return before.pc === null ? before : null
        const made = awaySummary(ended, await gather(), now())
        await save(made)
        return made
      }, quiet).finally(done)
      if (summary === null) { failing = null; return false }
      // Only after the summary is saved: the PC's line. A failure or timeout is "not known" (pcOf) and changes nothing else.
      const filled = await fillPc(summary, quiet)
      failing = null
      return filled
    } catch {
      // Logged by the chain already (queue), once per streak; the switch never waits for it. R2: null, so the end is told again
      // (src/cpu.mjs `endKept`, backed off).
      failing = ended.at
      return null
    }
  }

  return {
    hear,
    /** The clean-up's review 3: the end (`to`) of a build that is queued or running, or null. */
    building: () => building,
    /** Review 14: the kept summary at once, or null (also while a read of the file fails: logged, and read again at the next call). */
    view: async () => {
      if (kept !== undefined) return kept
      try {
        return await load()
      } catch (error) {
        log(`Away's summary: ${message(error)}`)
        return null
      }
    },
    /** The person's Seen of the summary that ended at `to` (review 13): `seen` set to now, kept; a stale or unnamed one changes nothing. */
    seen: (body = {}) => {
      const to = body?.to
      if (!Number.isFinite(to)) return Promise.resolve({ ok: false, status: 400, why: 'Say which summary was seen: its end time (to).' })
      // R7: never behind a build for a newer end: refused at once.
      if (building !== null && building > to) return Promise.resolve({ ok: false, status: 409, why: NEWER_BEING_MADE })
      // D2: a failure before the save is a failed read of the kept file, and says so.
      let isRead = true
      return queue(async () => {
        const summary = await load()
        isRead = false
        if (summary === null) return { ok: false, status: 404, why: 'No summary of an Away is kept.' }
        if (summary.to !== to) return { ok: false, status: 409, why: 'A newer summary came: look at it first.' }
        const at = now()
        seenHeld = { to, at }
        await save({ ...summary, seen: at })
        return { ok: true, result: kept }
        // C4: plain words for the card; the raw error (with its paths) goes to the log only (queue logs it).
      }).catch(() => ({ ok: false, status: 503, why: isRead ? NOT_READ : NOT_SAVED }))
    },
  }
}
