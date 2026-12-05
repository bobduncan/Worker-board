// B1693 (X274): a hold in words, the one reading of it for the watch rule review-held (watch.mjs) and the repair old-hold (repair.mjs). Pure.
import { sinceMs, valueOf } from './item.mjs'
import { waitWords } from './guards.mjs'
import { isRethinkHold } from './rethink.mjs'

/** The states in which a hold in words may stand (api.mjs `holdInWords`: a step nobody holds yet). */
const HOLD_STATES = ['new', 'refined', 'queued']
/** A History line `work block on="<words>"` writes: "- 2026-12-01 09:44 Advisor: held: waits for <words> (<why>)". */
const HELD_LINE = /^-\s+(\d{4}-\d{2}-\d{2} \d{2}:\d{2}(?::\d{2})?)\s+([^:]+): held: waits for /

/**
 * A step's hold in words: `{ words, by, since }`, or null. It goes by the step's own "Waits for" without ids (guards.mjs `waitWords`:
 * one that names ids is a wait on steps, and the person's Stop and rethink is their own wait, `personHold`) on a new, refined or
 * queued step, and by its NEWEST "held: waits for" History line: who set it (`by`, as History names it: "Advisor", "Main", "person")
 * and since when (`since`, ms). New words write a new line, so they start it again; the same words write none (`work block` says so).
 * A hold with no such line has `by` null and `since` NaN: no rule reads it as a wait on purpose.
 */
export function wordsHoldOf(item) {
  if (item === undefined || item === null || !HOLD_STATES.includes(valueOf(item, 'State'))) return null
  const words = waitWords(item)
  if (words === null || words === '-' || words === '' || isRethinkHold(words)) return null
  const line = (item.sections?.get('History') ?? []).map(one => HELD_LINE.exec(String(one).trim())).filter(Boolean).at(-1) ?? null
  return { words, by: line === null ? null : line[2].trim(), since: line === null ? Number.NaN : sinceMs(line[1]) }
}

/** Whether a step's hold in words has its "held:" line, so it is a wait on purpose (review-held) and its setter can be asked (old-hold). */
export const isWordsHold = item => Number.isFinite(wordsHoldOf(item)?.since)
