// B1722: a step in review that waits for its ask point in vain. Its checkers twice filed no ask point (or named an answered one), so
// the board sends the partner a word, three at most per wait (unaskedWord.mjs, B1669). Nobody heard when those words never arrived,
// or when one arrived and nothing followed: the step stood in review for good, and only a late line of the health summary showed it.
//
// One decision here, for the watch rule `unasked-stuck` (the incident), the repair `unasked-note` (the one note to the main chat) and
// the health summary (who owns the late line): for each wait (the step and the start of its wait) that is
//   (a) 'lost': all three words ended and none arrived (at once), or
//   (b) 'silent': a word arrived and the step still waits the same way after UNASKED_ACT_MS of running time from when it was typed;
//       a word only taken (its chat's turn may still run before it types it) counts from the take, UNASKED_TAKEN_MS.
// Paused time and the board's off time don't count, and nothing is judged while the person pauses. A word that still waits is
// `undelivered`'s, and while the partner's chat is missing no word is made (B1634): neither is this rule's.
//
// Who acts is in the words: the Supervisor can only close an incident or file a fix step, and neither ends the wait; the main chat can
// (it can file the look itself). The incident says so, and the main chat gets the same words in a note, because an incident never reaches it.
//
// What failing would look like: a step reads "its checker filed no ask point" for over 2 hours of running time after its word was typed,
// with no incident of this rule; or a wait with two incidents or two notes. PURE.

import { offBetween } from '../stepStatus.mjs'
import { stamp } from './migrate.mjs'
import { afterPause, isHolding } from './pause.mjs'
import { valueOf } from './item.mjs'
import { reviewWaitOf } from './resultCheck.mjs'
import { unaskedKey, unaskedStand } from './unaskedWord.mjs'

/** The key of a wait's one note to the main chat (the repair `unasked-note`); the loop's `noted` holds it once the note was filed. */
export const unaskedNoteKey = (id, since) => `unasked-note ${id} ${since}`

const MIN = 60_000
const HOUR = 60 * MIN

/** How long a step may go on waiting once its word was typed (chat 1's fixed running time; 90% of the refine words got a round in 35 min). */
export const UNASKED_ACT_MS = 60 * MIN
/** The same for a word only taken: its chat types it at the end of a long turn (the longest of 321 words: 185 min). */
export const UNASKED_TAKEN_MS = 4 * HOUR

const isPaused = view => isHolding(view.pause) || view.pause?.state === 'resuming'

/**
 * Every step in review that waits for its ask point (`reviewWaitOf` kind 'unasked'), with how its words stand: `{ id, since, key,
 * wait, stand }` (`since` the start of the wait as a stamp, `key` the wait's, `stand` unaskedWord.mjs `unaskedStand`), by id.
 */
export function unaskedWaitsOf(view) {
  const found = []
  for (const item of [...view.items.values()]) {
    const id = valueOf(item, 'Id')
    if ((valueOf(item, 'Kind') ?? 'step') !== 'step' || typeof id !== 'string' || valueOf(item, 'State') !== 'review') continue
    const wait = reviewWaitOf(item, view.items, null, view.now, view.recaps)
    if (wait?.kind !== 'unasked') continue
    const since = stamp(wait.since)
    found.push({ id, since, key: unaskedKey(id, since), wait, stand: unaskedStand(unaskedKey(id, since), view.outbox ?? []) })
  }
  return found.sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }))
}

/**
 * The waits to act on now: `{ id, since, kind: 'lost' | 'silent', ms, stand, wait }` (`ms` the running time since the word
 * was typed, or taken; 0 for lost). Nothing while the person pauses. `noted` the loop's keys the main chat was told of: a wait whose
 * note was filed was stuck before any pause since, and stands on (the record keeps only the last pause, so the time before it cannot be
 * added up: two pauses would count the first as running time).
 */
export function unaskedStuckOf(view, noted = new Set()) {
  if (isPaused(view)) return []
  const found = []
  for (const one of unaskedWaitsOf(view)) {
    if (one.stand?.is === 'spent') found.push({ ...one, kind: 'lost', ms: 0 })
    if (one.stand?.is !== 'arrived') continue
    const limit = one.stand.typed ? UNASKED_ACT_MS : UNASKED_TAKEN_MS
    const from = afterPause(view.pause, one.stand.at)
    const ms = view.now - from - offBetween(view.gaps, from, view.now)
    // The hour begins again when a pause ends, unless the wait was stuck before it (its note was filed): then it stands on, or its
    // incident would go gone (an hour unseen) and come back inside one wait. It reads at least the hour then, not the minutes since the pause.
    const wasStuck = noted.has(unaskedNoteKey(one.id, one.since))
    if (ms > limit || wasStuck) found.push({ ...one, kind: 'silent', ms: wasStuck ? Math.max(ms, limit) : ms })
  }
  return found
}

/**
 * Whether the rule can still act on step `id`'s wait: a word arrived, or all three are spent. The health summary gives its late line
 * to the rule then; otherwise (no word yet, the partner's chat missing, a word that waits) the line stays as it was and starts a sweep.
 */
export const canActOn = (view, id) => ['arrived', 'spent'].includes(unaskedWaitsOf(view).find(one => one.id === id)?.stand?.is)

const clockOf = ms => { const d = new Date(ms); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` }
const plural = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`

/** The one line of the incident and of the note: what is wrong. */
export function unaskedStuckText({ id, kind, ms, wait }) {
  return kind === 'lost'
    ? `${id}: ${wait.text}, and none of the three words to the partner arrived`
    : `${id}: ${wait.text}; the partner got its word ${plural(Math.floor(ms / MIN), 'running minute')} ago, and the step still waits`
}

/** Who acts and how, the same for the incident (its evidence) and the note to the main chat; one text per kind of wait and of case. */
export function unaskedStuckHow({ id, kind, wait }) {
  const supervisor = `The Supervisor: ${kind === 'lost' ? 'the words got lost: file a fix step' : `no fix step, ${id} is the main chat's to act on`}; never close the incident while ${id} still waits (it closes by itself once the wait is over).`
  const main = wait.answered === true
    ? `The answer in ${wait.asks.join(' and ')} judges this point, and nothing the board allows without a new question ends this wait: the main chat tells chat 1.`
    : `The main chat: see whether the partner has already taken it up; if not, file a look of ${id} with its check's evidence (work ask of ${id}, kind look: it ends the wait), or name the open ask that already asks it (work note of ${id} "its ask points are carried by Q<n>").`
  return `${main} ${supervisor}`
}

/** The incident's evidence: the wait, how its words stood, who acts. */
export function unaskedStuckEvidence(one) {
  const stand = one.stand.is === 'spent' ? `all three words ended without arriving (the last at ${clockOf(one.stand.at)})` : `its word was ${one.stand.typed ? 'typed' : 'taken, not yet typed,'} at ${clockOf(one.stand.at)}`
  return `${one.id}'s wait began at ${one.since}; ${stand}. ${unaskedStuckHow(one)}`
}
