// B1669: the goals whose goal guard waits for the partner's chat. The guard (server.mjs `guardNow`) runs after a failed check and
// after an answer, and starts the partner's evaluation of a goal that keeps failing. With the partner's chat missing from the app's
// list (the settings name one, config.mjs `namesPartner`) it has nobody to ask, and until then it stopped there: no evaluation started
// before another check failed or another ask was answered, which could be never. Now the goal's id is kept in a small file of the
// board's own (`data/guard-waiting.json`, `{ "goals": ["G3"] }`), once per goal and over a restart, and the look that asks
// evaluations again (`evaluateAgainNow`: the chat is there, the person does not pause) runs the guard for each. The guard decides
// anew then, so nothing starts for a goal that is done, trips no more or has its evaluation. Only a goal whose guard could not run is
// looked at, never every open goal: after the person's No reopens a how, failed checks from before its Go count again and would
// start an evaluation by themselves.
//
// What failing would look like: a goal that trips the guard, with no "Evaluation asked" line, minutes after the partner's chat is
// back. The look's own failures show on the page as "the goal guards that waited for the partner's chat failing since ...".

import { readFile } from 'node:fs/promises'
import { basename } from 'node:path'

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

/**
 * The goals kept in `file`, one change at a time:
 * - `keep(id)`: once per goal. Throws when it could not be written; the id then stands in memory and is written at the next look.
 * - `waiting()`: `{ list, error }`: each goal as `{ id, mark }`. A file that can't be read (or written) is the `error`, beside the
 *   goals this board knows itself; the file stays as it is.
 * - `done(one)`: one of that list ran. It stays when its goal was kept again since (`mark`): the chat went missing anew.
 */
export function guardWaiting({ file, read = () => readFile(file, 'utf8'), write = text => writeAtomic(file, text) }) {
  /** Kept, but not on file yet. */
  const unwritten = new Set()
  /** How often each goal was kept by this board. */
  const marks = new Map()
  const markOf = id => marks.get(id) ?? 0
  let turn = Promise.resolve()
  const inTurn = run => {
    const now = turn.then(run)
    turn = now.catch(() => {}) // the caller gets the error
    return now
  }
  const onFile = async () => {
    const text = await read().catch(absentAs(null))
    return text === null ? [] : idsOf(text, file)
  }
  const put = goals => write(`${JSON.stringify({ goals })}\n`)
  /** Writes what is not on file yet; the goals on file then. */
  const written = async () => {
    const before = await onFile()
    const missing = [...unwritten].filter(id => !before.includes(id))
    if (missing.length > 0) await put([...before, ...missing])
    unwritten.clear()
    return [...before, ...missing]
  }
  return {
    keep: async id => {
      if (!isGoal(id)) return
      marks.set(id, markOf(id) + 1)
      unwritten.add(id)
      await inTurn(written)
    },
    waiting: () => inTurn(async () => {
      const known = ids => ids.map(id => ({ id, mark: markOf(id) }))
      try {
        return { list: known(await written()), error: null }
      } catch (error) {
        return { list: known([...unwritten]), error }
      }
    }),
    done: ({ id, mark }) => inTurn(async () => {
      if (markOf(id) !== mark) return
      unwritten.delete(id)
      const before = await onFile()
      if (before.includes(id)) await put(before.filter(one => one !== id))
    }),
  }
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
