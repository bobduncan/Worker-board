// B1669: the goals whose goal guard waits for the partner's chat. The guard (server.mjs `guardNow`) runs after a failed check and
// after an answer, and starts the partner's evaluation of a goal that keeps failing. With the partner's chat missing from the app's
// list (the settings name one, config.mjs `namesPartner`) it has nobody to ask, and until then it stopped there: no evaluation started
// before another check failed or another ask was answered, which could be never. Now a goal that trips the guard at that moment
// (`keepTripped`) is kept in a small file of the board's own (`data/guard-waiting.json`, `{ "goals": ["G3"] }`), once per goal and
// over a restart. A look at every pass (`waitingGuardsNow`), once the chat is there and the person does not pause, runs the
// guard for each. The guard decides anew then, so nothing starts for a goal that is done, trips no more or has its evaluation. Only
// such a goal is looked at, never every open one, nor one whose failed check tripped nothing: after the person's No reopens a how,
// failed checks from before its Go count again, and a look would start an evaluation right after that No.
//
// What failing would look like: a goal that trips the guard, with no "Evaluation asked" line, minutes after the partner's chat is
// back. The look's own failures show on the page as "the goal guards that waited for the partner's chat failing since ...".

import { readFile } from 'node:fs/promises'
import { basename } from 'node:path'

import { hhmm } from './clicks.mjs'
import { absentAs, writeAtomic } from './write.mjs'

/** The ids a file's text holds. Throws for anything but that: a file that can't be read is never an empty one. */
function idsOf(text, file) {
  let found = null
  try {
    found = JSON.parse(text)?.goals
  } catch (error) {
    throw new Error(`${basename(file)} can't be read: ${error.message}`, { cause: error })
  }
  if (!Array.isArray(found) || !found.every(isGoal)) throw new Error(`${basename(file)} can't be read: it holds no list of goals`)
  return found
}
const isGoal = id => /^G\d+$/.test(String(id))

/** Nobody waits longer than this for the file. What runs on it goes on, and counts when it ends (as B1668's KEPT_WRITE_MS). */
export const FILE_WAIT_MS = 5000

/** The clock: `after(ms, run)` runs `run` once and answers what cancels it; a test makes its own. */
const CLOCK = {
  now: Date.now,
  after: (ms, run) => {
    const timer = setTimeout(run, ms)
    return () => clearTimeout(timer)
  },
}

/**
 * The goals kept in `file`. Memory holds what is not on file yet: the goals to add and the ones that ran. One update at a time
 * brings the file up to date with both (it reads, then writes when something changed), and the calls made meanwhile share the next
 * one. So no second write ever starts beside one that hangs, whose late end could put back older content. A call waits
 * FILE_WAIT_MS at most, then throws "still writing since 12:40" (or reading); while an update is that late, a new call throws at
 * once. The update goes on, and what it wrote counts when it ends.
 * - `keep(id)`: once per goal. Throws when it is not on file; it then stands in memory, and every later call here writes it.
 * - `write()`: what is not on file yet is written; nothing is read when there is none. Each pass of the board calls it, also while
 *   the partner's chat is missing or the person pauses, so a restart then keeps the goal.
 * - `waiting()`: `{ list, error }`: each goal as `{ id, mark }`. A file that can't be read or written (in time) is the `error`,
 *   beside the goals this board knows itself; one that can't be read stays as it is.
 * - `done(one)`: one of that list ran. It stays when its goal was kept again since (`mark`): the chat went missing anew. One that
 *   can't be taken out of the file doesn't run again here; after a restart its guard decides anew.
 */
export function guardWaiting({ file, read = () => readFile(file, 'utf8'), write = text => writeAtomic(file, text), clock = CLOCK }) {
  /** Kept, but not on file yet. */
  const unwritten = new Set()
  /** Ran, but still on file. */
  const ran = new Set()
  /** How often each goal was kept by this board. */
  const marks = new Map()
  const markOf = id => marks.get(id) ?? 0
  const known = ids => ids.map(id => ({ id, mark: markOf(id) }))
  /** The update that runs now (`{ since, doing, over }`), and the result of the one that starts after it, or null. */
  let running = null
  let next = null
  const update = async turn => {
    const text = await read().catch(absentAs(null))
    const before = text === null ? [] : idsOf(text, file)
    const out = [...ran]
    const after = [...new Set([...before, ...unwritten])].filter(id => !out.includes(id))
    if (after.length !== before.length || after.some(id => !before.includes(id))) {
      turn.doing = 'writing'
      await write(`${JSON.stringify({ goals: after })}\n`)
    }
    // Only what is on file now, or out of it: a goal kept (or run) during the write is the next update's.
    for (const id of after) unwritten.delete(id)
    for (const id of out) ran.delete(id)
    return after
  }
  const begin = () => {
    const turn = { since: clock.now(), doing: 'reading' }
    running = turn
    const result = update(turn).finally(() => { running = null })
    turn.over = result.catch(() => {}) // its callers get the error
    return result
  }
  /** An update that starts after this call: at once, or when the running one is over. */
  const soon = () => {
    if (running === null && next === null) return begin()
    if (next === null) {
      next = (running?.over ?? Promise.resolve()).then(() => {
        next = null
        return begin()
      })
      next.catch(() => {}) // the callers that still wait get the error
    }
    return next
  }
  /** The goals on file after such an update, or an error at the limit. */
  const onFile = async () => {
    const since = clock.now()
    const late = () => new Error(`${basename(file)}: still ${running?.doing ?? 'waiting'} since ${hhmm(running?.since ?? since)}`)
    const isLate = running !== null && since - running.since >= FILE_WAIT_MS
    const result = soon()
    if (isLate) throw late()
    let cancel = () => {}
    const limit = new Promise((_, fail) => { cancel = clock.after(FILE_WAIT_MS, () => fail(late())) })
    return Promise.race([result, limit]).finally(() => cancel())
  }
  return {
    keep: async id => {
      if (!isGoal(id)) return
      marks.set(id, markOf(id) + 1)
      ran.delete(id)
      unwritten.add(id)
      await onFile()
    },
    write: async () => {
      if (unwritten.size + ran.size > 0) await onFile()
    },
    waiting: async () => {
      try {
        const goals = await onFile()
        return { list: known([...new Set([...goals, ...unwritten])].filter(id => !ran.has(id))), error: null }
      } catch (error) {
        return { list: known([...unwritten]), error }
      }
    },
    done: async ({ id, mark }) => {
      if (markOf(id) !== mark) return
      unwritten.delete(id)
      ran.add(id)
      await onFile()
    },
  }
}

/**
 * The guard of goal `id` could not run: keeps it when it trips now (`trips()`, focus.mjs `guardTrips`). When that can't be told (the
 * goal map or the store can't be read) it is kept too, so nothing is lost, and the error is thrown, for the loop's record.
 */
export async function keepTripped(goals, id, trips) {
  let failed = null
  const isTripped = await trips().catch(error => {
    failed = error
    return true
  })
  if (isTripped) await goals.keep(id)
  if (failed !== null) throw failed
}

/**
 * Runs the guard (`run(id)`, true when it ran to its end) of each goal that waits. A goal leaves the file only after a run that
 * answered true: after an error, or with the chat missing again, it stays for the next look. One goal's failure stops no other; the
 * last error is thrown at the end, for the loop's record.
 */
export async function runWaiting(goals, run) {
  const found = await goals.waiting()
  let failed = found.error
  for (const one of found.list) {
    if (await run(one.id) !== true) continue
    await goals.done(one).catch(error => { failed = error })
  }
  if (failed !== null) throw failed
}

/**
 * A pass's look at the goals that wait: their guards run (`run`) when they can (`canRun`: the partner's chat is there and the person
 * does not pause), else only what is not on file yet is written. It answers nothing, so no pass ever waits for it: a hung
 * write here would hold every later pass. One look at a time (`loops.single`), which shows as failing once it runs for 10 minutes.
 */
export function lookAtWaiting({ goals, loops, canRun, run }) {
  void loops.single('guard-waiting', () => (canRun ? runWaiting(goals, id => loops.run('guard', () => run(id))) : goals.write()))
}
