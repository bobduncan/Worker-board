/**
 * Rule 15 (the person, 2026-11-09: "when we redesign/discuss things, the signals on the board aint updated with the new
 * information"): words the person said in any chat hold the open asks they may change. A held ask has `Route: asker`: it stands on
 * no list of the person's, asks the partner and the main chat nothing, and blocks nobody, until the asking chat re-asks it,
 * withdraws it or says it still stands. Nobody answers in 60 minutes of the board's running time: the ask goes back to
 * its old route (heldAsksDue). Pure: the work API (api.mjs) and the server's pass call these.
 */
import { sinceMs, valueOf } from './item.mjs'
import { wordsOf } from './reportLines.mjs'

export const HOLD_ROUTE = 'asker'
/** How long the asking chat has, in minutes of the board's running time (not wall time: the board off is not the chat's fault). */
export const HOLD_MINUTES = 60

const HELD_LINE = /^held from (\w+): your words at (\d\d:\d\d) may change this \((.*)\)$/

/** Whether the ask is held (open, Route asker). */
export const isHeld = item => valueOf(item, 'Kind') === 'ask' && valueOf(item, 'State') === 'open' && valueOf(item, 'Route') === HOLD_ROUTE

/** The Route-section line a hold writes: the route it came from, the minute of the words, the chat that said them. */
export const holdLine = (route, minute, chat) => `held from ${route ?? 'person'}: your words at ${minute} may change this (${chat})`

/** The History words of a hold. */
export const holdHistory = (minute, goal) => `held: the person's words at ${minute} on ${goal} may change this`
// B1666 (chat 1's checks): the whole of a hold's History line, its words made by `holdHistory` itself and read to the end of the line,
// whatever the writer's name ("Review: lamp colours" too, which the store writes "Review lamp colours"); a line that only quotes part of
// the words never counts. The minute and its seconds apart. B1728 (entry 34): the words are the line's own (reportLines.mjs `wordsOf`,
// right after the writer's name), so words that joined the ask after the hold ("also from <chat>: held: the person's words at ...") no
// longer give a later hold time: before, any words could stand between the writer and the hold's words, and the hold's hour started again.
const escaped = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const [HOLD_HEAD, HOLD_ON, HOLD_TAIL] = holdHistory('\n', '\n').split('\n').map(escaped)
const HELD_WORDS = new RegExp(`^${HOLD_HEAD}\\d{1,2}:\\d{2}${HOLD_ON}[BG]\\d+${HOLD_TAIL}$`)
const HELD_TIME = /^-\s+(\d{4}-\d{2}-\d{2} \d{2}:\d{2})(:\d{2})?\s/
/** B1728: a hold's History line, matched as before (`[line, minute, seconds]`), or null. */
const heldMatch = line => (HELD_WORDS.test(wordsOf(line).trimEnd()) ? HELD_TIME.exec(line) : null)

/** B1728: the History words of a hold that ran out (the board's pass) and of one the asking chat lifted ("still stands"). */
export const holdEndedHistory = chat => `hold ended: ${chat} did not re-check it in ${HOLD_MINUTES} minutes of the board's running time`
export const holdLiftedHistory = chat => `hold lifted: ${chat} says it still stands`

/** The Route line of a hold that ran out: the board's, never a chat's or the person's hand-over. */
export const notRecheckedLine = (chat, minute) => `not re-checked by ${chat} since your words at ${minute}`
/** The Route line of a hold the asking chat lifted ("still stands"). */
export const stillStandsLine = (minute, why) => `still stands (${minute}): ${why || 'no reason given'}`
const RELEASE_LINE = /^(?:not re-checked by .+ since your words at \S+|still stands \(\d\d:\d\d\): .*)$/

/** Whether a Route-section line is a release line (the hold ended; see `notRecheckedLine` and `stillStandsLine`). */
export const isReleaseLine = line => RELEASE_LINE.test(String(line ?? '').trim())
/** Whether a Route-section line is the board's own hold or release line: no word of anyone's hand-over (Autopilot's `isExplicitPerson` skips it). */
export const isHoldLine = line => HELD_LINE.test(String(line ?? '').trim()) || isReleaseLine(line)

/**
 * Whether the ask was held once and released (its History says so, which `escalate` cannot erase): later words never hold it again, nor does Autopilot route it again (a chat that writes words every hour would keep the
 * person's asks off the board for ever); a re-ask makes a new ask, which the next words may hold.
 */
export const wasReleased = item => (item?.sections?.get('History') ?? []).some(isReleasedLine)
/**
 * The History lines of a release (the Route section is no record: `escalate` replaces it; History only grows). B1728 (entry 33): the
 * line's own words (`wordsOf`), whole, as `holdEndedHistory` or `holdLiftedHistory` writes them, by any writer (the board's pass, or the
 * chat that said it still stands). Before, any words before ": hold ended: ": words that joined the ask made it count as released, so
 * the person's later words no longer held it and Autopilot did not route it.
 */
const RELEASED_WORDS = new RegExp(`^(?:${escaped(holdEndedHistory('\n')).replace('\n', '.+')}|${escaped(holdLiftedHistory('\n')).replace('\n', '.+')})$`)
const isReleasedLine = line => RELEASED_WORDS.test(wordsOf(line).trimEnd())

/** The route and minute of the ask's newest hold line, or null for none. */
export function heldFrom(item) {
  const found = (item?.sections?.get('Route') ?? []).map(one => String(one).trim().match(HELD_LINE)).filter(Boolean).at(-1)
  return found === undefined ? null : { route: found[1], minute: found[2], chat: found[3] }
}

/** The ask's newest hold line in its History, matched (`heldMatch`), or null. */
const heldLineOf = item => (item?.sections?.get('History') ?? []).map(one => String(one).trim()).map(heldMatch).findLast(one => one !== null) ?? null

/** When (ms, to the minute) the ask was held last, from its History; NaN for none. */
export function heldAtMs(item) {
  const found = heldLineOf(item)
  return found === null ? Number.NaN : sinceMs(`${found[1]}${found[2] ?? ''}`)
}

/** B1666: the minute ("YYYY-MM-DD HH:MM") the ask was held last, from its History (the line `heldAtMs` reads); null for none. */
export const heldAtMinute = item => heldLineOf(item)?.[1] ?? null

/** Whether a note's words say the ask still stands ("still stands: <why>"). */
export const saysStillStands = text => /^still stands\b/i.test(String(text ?? '').trim())

/**
 * The held asks whose chat did nothing for HOLD_MINUTES of running time: `[{ id, chat, since, route }]`, `since` the minute of the
 * words. `runningMs(from)` is the board's running time since `from` (handoverBoard `offMsOf` leaves the off time out).
 */
export function heldAsksDue({ items, now, runningMs }) {
  const due = []
  for (const item of items.values()) {
    if (!isHeld(item)) continue
    const at = heldAtMs(item)
    if (!Number.isFinite(at) || !(runningMs(at) >= HOLD_MINUTES * 60_000)) continue
    const held = heldFrom(item)
    due.push({ id: valueOf(item, 'Id'), chat: valueOf(item, 'Owner'), since: held?.minute ?? '', route: held?.route ?? 'person' })
  }
  return due.sort((a, b) => Number(a.id.slice(1)) - Number(b.id.slice(1)))
}
