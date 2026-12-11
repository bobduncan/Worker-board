// B1619 (chat 1's review, finding 1 and 105): which steps a worker is not offered again: the ones the board took back from it (not taken in
// its turn) or gave back from it (it did not go on) since its last take. Moved here from handover.mjs unchanged, so the hand-over's give
// and the leaving rule (leaving.mjs: a fix round so barred has moved away from a leaving worker) read one rule. PURE.

import { givenBackLine } from './holderTimers.mjs'
import { sinceMs, valueOf } from './item.mjs'
import { boardMoveOf, queuedTakeOf } from './reportLines.mjs'

/** The History words of the take-backs (spec part 3: "the take-back with a new why"). */
export const NOT_TAKEN_WHY = 'did not take it in its turn'

const kindOf = item => valueOf(item, 'Kind') ?? 'step'
const historyOf = item => item?.sections?.get('History') ?? []
const plain = (name, prefix = '') => {
  const words = String(name ?? '').trim()
  return (prefix !== '' && words.toLowerCase().startsWith(prefix.toLowerCase()) ? words.slice(prefix.length) : words).trim().toLowerCase()
}
const escaped = text => String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * When the worker last took a step (a History line of its own moving one from queued to taken or in progress), or -Infinity. B1715
 * (entry 13): the move as the line's own words, the one rule reportLines.mjs `queuedTakeOf` (with its cheap look first), never ": queued
 * → taken" quoted in a checkpoint or a why. Failing would look like: a quote reads as a newer take, so a task the worker did not take is
 * offered to it again; or a real take not seen, so a task taken back from it before that take stays barred. B1854: the board's own take FOR
 * the worker ("server: queued → taken (for <worker>)") is its take too (`queuedTakeOf` reads it as the worker's), so a task taken back from
 * it before that line is offered to it again.
 */
export function lastTakeAt(items, name, prefix) {
  let newest = -Infinity
  for (const item of items.values()) {
    if (kindOf(item) !== 'step') continue
    for (const line of historyOf(item)) {
      const take = queuedTakeOf(line)
      if (take !== null && plain(take.who, prefix) === plain(name, prefix)) newest = Math.max(newest, sinceMs(take.at))
    }
  }
  return newest
}

/**
 * The person's answer to the spec's open question 2 (2026-10-31: yes): a task the worker did not take in the turn its line
 * started is not offered to it again until it takes another task. The ids taken back from it so since its last take.
 * Signals change 3: so is a step the board gave back from it because it did not go on (holderTimers.mjs `givenBackLine`, the
 * words the give-back's move writes), until it takes another task. B1727: each only as the board's own move, read whole
 * (reportLines.mjs `boardMoveOf`), so the same words inside another line of the board's or a chat's never count.
 */
export function notOfferedAgain(items, name, prefix = '') {
  const since = lastTakeAt(items, name, prefix)
  const ids = new Set()
  for (const item of items.values()) {
    if (kindOf(item) !== 'step') continue
    for (const line of historyOf(item)) {
      // F74: a put-down bars nobody: its builder is the one we want back on it (holderTimers.mjs `givenBackLine`, `putDown`).
      const back = takenBackLine(line) ?? givenBackLine(line)
      if (back !== null && back.putDown !== true && plain(back.chat, prefix) === plain(name, prefix) && sinceMs(back.stamp) >= since) ids.add(valueOf(item, 'Id'))
    }
  }
  return ids
}

/** B1727: the take-back's why for a task not taken in its turn (`takeBack` with NOT_TAKEN_WHY, "; stuck" after it when the line was stuck), whole. */
const NOT_TAKEN_BACK = new RegExp(`^taken back from ([^()]+?): ${escaped(NOT_TAKEN_WHY)}(?:; stuck)?$`)
/** That move of the board's (queued → refined), read back: `{ stamp, chat }`, or null. */
export function takenBackLine(line) {
  const move = boardMoveOf(line, ['queued'], ['refined'])
  const hit = move === null || move.why === null ? null : NOT_TAKEN_BACK.exec(move.why)
  return hit === null ? null : { stamp: move.at, chat: hit[1].trim() }
}
