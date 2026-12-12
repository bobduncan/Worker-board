// B285: every step is refined before it goes into a queue. PURE.
// The person, on goal G17: "every item on the backlog automatically Before it gets put in the queue. if main wants to
// put it in the queue automatically/directly, refine it first". The board sends a step to the Advisor by itself, one
// at a time and in the words of the Refine button: a step the person asked to queue, a step the main chat queued before
// it was refined (or asked to queue before it, B303: the store's "Queue when refined"), a step the person answered on
// since its block was last written (B312, also an old one), one on the ready list that waits for the Advisor (B1659, also
// an old one: it came back with its round open), and a new step, each until it is refined (answers folded in once more). B1691: no word for a
// round that was only just written, for 5 minutes (`justWrittenUntil`). Old steps are refined when
// they are about to be queued, not all at once. What "refined" means is backlog.mjs `isRefined`: a head that says
// "; ready" (approved by the person on 2026-10-17).

import { isRefined, refinedAt, refinedKey, refineStateOf } from './backlog.mjs'
import { refineWords } from './say.mjs'
import { isRoundWritten, moveOf, roundOf, saysOf } from './work/reportLines.mjs'
import { TOOK_ADVICE } from './work/autopilot.mjs'

export { isRefined, refineStateOf } from './backlog.mjs'

const numberOf = id => Number(String(id).slice(1))

/** The board's own asks to the Advisor per step, at most this many that arrived, and this many that did not. */
export const BOARD_TRIES = 3
/** After an ask that did not arrive (failed, or waited too long), the board waits this long before it asks again. */
export const RETRY_MS = 15 * 60_000
/**
 * B667 (B664's check: an open fix the partner never refines had no follow-up): a fix's refine word that arrived but got
 * no round is typed again after this long, up to BOARD_TRIES; the watch rule open-fix names it meanwhile.
 */
export const FIX_RETRY_MS = 60 * 60_000

/**
 * What the board keeps (data/refine-gate.json): `since`, the highest step number at its first look (a step above it is
 * new); `queuedBefore`, the steps queued then without being refined, which go as before (roles/main.md, point 0); and
 * `waiting`, the steps it saw queued while not refined, whose refine it says to the main chat. Taken from `kept` when
 * that holds them; else made now, or null while the backlog shows no step yet (it may not have been read).
 */
export function firstLook(kept, state) {
  if (kept !== null && kept !== undefined && Number.isInteger(kept.since) && Array.isArray(kept.queuedBefore)) {
    return { since: kept.since, queuedBefore: kept.queuedBefore, waiting: Array.isArray(kept.waiting) ? kept.waiting : [] }
  }
  const steps = (state.backlog ?? []).flatMap(activity => activity.steps ?? []).filter(step => typeof step.id === 'string')
  if (steps.length === 0) return null
  return {
    since: Math.max(...steps.map(step => numberOf(step.id))),
    queuedBefore: steps.filter(step => step.status === 'queued' && !isRefined(step.refined)).map(step => step.id),
    waiting: [],
  }
}

/** A word that did not arrive. B1659: one that was dropped too (its step moved on, a newer word took its place), so it goes again. */
const isGone = message => message.state === 'failed' || message.state === 'expired' || message.state === 'dropped'
/**
 * B1885 (B1687's remark 8): a board word the sweep dropped while it waited because its round was written since (outboxSweep.mjs, mark
 * `written`, kept on file): it did its job without being typed, so it is no failed try (`refineStop`) and starts no RETRY_MS
 * (`needsRefine`): a round left open after it gets its one word after B1691's wait, as any round. Failing would look like: a round left
 * open after such a drop waits 15 minutes for its word, or none after three of them.
 */
export const isWrittenDrop = message => message.state === 'dropped' && message.written === true

const MIN = 60_000
/**
 * B1691: how long no word goes for a round that was only just written: the Advisor writes it with two calls, refine and refined
 * (at most 58 s apart in the 190 rounds from 2026-11-20 to 12-01), and a state read between them shows it open.
 */
export const JUST_WRITTEN_MS = 5 * MIN
const STAMP = /^(\d{4}-\d\d-\d\d \d\d:\d\d)\s+[^:]+:\s+/
/** B312: a line of a step's History that says the person answered: an ask under it, the refine questions, or accepted. */
const ANSWERED = /^\d{4}-\d\d-\d\d \d\d:\d\d\s+[^:]+:\s+(?:Q\d+ answered|answered the refine questions|accepted the refine)\b/
/** B1715: a History line as reportLines.mjs reads it, with its "- " (`historyOf` takes it off; a line given whole keeps one). */
const full = one => `- ${String(one).replace(/^[-*]\s+/, '')}`
/**
 * B312: a line of a step's History that says the Advisor wrote its refine block (as work/stepAsks.mjs reads it). B1715 (Worker 3's
 * remark on B1714): the one rule, work/reportLines.mjs `isRoundWritten` (its round words with no why, to the end), no copy of its own.
 * The lines here come without their "- " (`historyOf`), so it gets them back. Failing would look like: a refine word for nothing, or
 * none, as the board misreads when the block was last written.
 */
export const isWritten = one => isRoundWritten(full(one))
/**
 * B1691: a line of a step's History that says a round was written (`refine`), not that it was made ready (`refined`). B1715: the same
 * rule (`roundOf`), with its round number.
 */
export const isRound = one => { const round = roundOf(full(one)); return round !== null && round.why === null && round.round !== null }
const msOf = line => {
  const at = Date.parse((line.match(STAMP)?.[1] ?? '').replace(' ', 'T'))
  return Number.isFinite(at) ? at : null
}
/**
 * B1659: a line of a step's History that says it came back to the ready list: a move to refined, but not its first one
 * (from new) nor a hand-out that was taken back (from queued), after which nobody had begun on it.
 */
// B1715 (chat 1's line on the patterns called strict: "→ refined" could stand after the board's first words): the move as the line's
// own words (work/reportLines.mjs `moveOf`), never a why or other words after the new state. Failing would look like: a step's rounds
// counted from a return that never was (a word goes again too soon), or a real return not seen (no word after it).
export const isReturned = one => { const move = moveOf(full(one)); return move?.to === 'refined' && !['new', 'queued'].includes(move.from) }
const endOfMinute = at => (Number.isFinite(at) ? at + MIN - 1 : null)
const closedTimes = step => (step.refined?.closed ?? []).map(ask => Date.parse(String(ask.since ?? '').replace(' ', 'T')))
/** B1666: the minutes the open asks under the step stopped holding it (`refined.freed`), as ms; only `countsFrom` reads them. */
const freedTimes = step => (step.refined?.freed ?? []).map(ask => Date.parse(String(ask.since ?? '').replace(' ', 'T')))
const historyOf = step => (Array.isArray(step.item?.history) ? step.item.history.map(line => String(line).replace(/^[-*]\s+/, '').trim()) : [])

/**
 * B312: when the person last answered on a step, by its History (an ask under it answered, its refine questions
 * answered, the refine accepted), as the end of the minute written there: a round sent within that minute may have
 * gone before the answer. Null when it says none.
 */
export function lastAnswerAt(step) {
  return endOfMinute(msOf(historyOf(step).findLast(one => ANSWERED.test(one)) ?? ''))
}

/**
 * B1659: from when the board's own rounds for a step count (`refineStop`): the newest of the person's last answer on it, its
 * last return to the ready list and its last closed ask (`refined.closed`), each as the end of its minute; 0 for none. B1666: and
 * the last time an open ask under it stopped holding it (`refined.freed`). So a
 * step whose rounds were used up gets its word once it is back, or once its ask closed.
 */
function countsFrom(step) {
  const returned = endOfMinute(msOf(historyOf(step).findLast(isReturned) ?? ''))
  // B1666: and the last time an open ask under it stopped holding it (`refined.freed`), as a close; B1691's wait reads only the closed.
  const closed = [...closedTimes(step), ...freedTimes(step)].map(endOfMinute)
  return Math.max(0, ...[lastAnswerAt(step), returned, ...closed].filter(Number.isFinite))
}

/**
 * B1691: until when no word goes for a step whose round was only just written: JUST_WRITTEN_MS from the end of the minute of
 * its newest "refined, round N" line. Null without such a line (a fix the board made), and when something happened after it:
 * an answer or a return further down in the History, or an ask under the step that closed in a later minute (the times are
 * to the minute, so one closed in the line's own minute counts as before it).
 */
export function justWrittenUntil(step) {
  const history = historyOf(step)
  const written = history.findLastIndex(isRound)
  const at = written < 0 ? null : msOf(history[written])
  if (at === null) return null
  // B1885 (B1687's remark 9): an answer by Autopilot's advice ("autopilot: took the advice", autopilot.mjs TOOK_ADVICE, by any writer)
  // after the round ends the wait too, so the gate's word goes at once when Autopilot's own word did not. ANSWERED stays the person's.
  if (history.slice(written + 1).some(one => ANSWERED.test(one) || isReturned(one) || saysOf(full(one), TOOK_ADVICE))) return null
  if (closedTimes(step).some(closed => closed > at)) return null
  return endOfMinute(at) + JUST_WRITTEN_MS
}
/**
 * Whether that wait is on: from the start of the line's own minute, never before it. A line stamped later than now holds no word,
 * or a round left open would wait for that time too. That happens only when the PC's clock itself is set back. When summer time
 * ends, a time in the repeated hour reads as the first one: in the second one a line looks an hour old, never ahead, so in that
 * one hour a year the wait is off, and a word can come between the two calls, as before.
 */
function isJustWritten(step, now) {
  const until = justWrittenUntil(step)
  return until !== null && now < until && now > until - JUST_WRITTEN_MS - MIN
}

/**
 * B312: whether the person answered on a step after its refine block was last written, so a round folds that in: the
 * answer's line comes after the Advisor's last "refined" line in its History, or, without one, the answer is not older
 * than the block's head (to the minute). A step without a block has nothing to fold.
 */
function hasNewAnswer(step) {
  if ((step.refined ?? null) === null) return false
  const history = historyOf(step)
  const answer = history.findLastIndex(one => ANSWERED.test(one))
  if (answer < 0) return false
  const written = history.findLastIndex(isWritten)
  if (written >= 0) return answer > written
  const block = refinedAt(step.refined)
  const at = msOf(history[answer])
  return block === null || (at !== null && at >= block)
}

/**
 * B312: the board's own refine rounds for a step that count towards BOARD_TRIES: those sent since the person last
 * answered on it, or (B1659) since its last return or its last closed ask (`countsFrom`). `{ rounds, at }` (how many, and
 * when the last went) once either those that arrived or those that did not reach BOARD_TRIES: the board stopped on it,
 * until a new answer, return or closed ask, or the person's own round; else null. B1659: a word carries what it counted
 * from (`countsFrom`), as the times are to the minute: one sent in the minute of such an event counts only when it went
 * after it. A word from before that field counts when it was sent after that minute. `step` holds `id`, `refined` (with
 * its closed asks) and `item.history`.
 */
export function refineStop(step, outbox) {
  const since = countsFrom(step)
  const counts = message => (Number.isFinite(message.countsFrom) ? message.countsFrom >= since : message.at > since)
  const board = (outbox ?? []).filter(message => message.command === 'refine' && message.about === step.id && message.board === true && !isWrittenDrop(message) && counts(message))
  if (board.filter(isGone).length < BOARD_TRIES && board.filter(message => !isGone(message)).length < BOARD_TRIES) return null
  return { rounds: board.length, at: Math.max(...board.map(message => message.at)) }
}

/** Whether a step's block waits for the Advisor: it is not refined, and no question of it is open. */
function isForAdvisor(step) {
  const refined = step.refined ?? null
  return !isRefined(refined) && (refined === null || refineStateOf({ refined }) === 'answered')
}

/**
 * Whether the board asks the Advisor about this step now: it is not refined, its block does not wait for the person
 * (questions open), and nobody asked about the block as it stands (`before`, the block's key when asked; an older ask
 * without it counts for a block written before it). The board's own asks stop after BOARD_TRIES that arrived (an
 * Advisor that keeps writing a block that is not ready: the person sees the step as answered and refines it), or that
 * did not; B312, B1659: only those since the person last answered on the step, its last return and its last closed ask
 * count (`refineStop`). After one that did not arrive (B1659: also a dropped one, but for one that a newer word replaced),
 * it waits RETRY_MS. B1659: the block's key holds the asks under the step that closed, so one more word goes as one closes. B667: with `again` (a fix), an ask that arrived counts only for that long: then it asks
 * again. B1691: none while its round was only just written (`justWrittenUntil`); left open after that, it gets its one word.
 */
function needsRefine(step, outbox, now, again = Infinity) {
  const refined = step.refined ?? null
  if (!isForAdvisor(step) || isJustWritten(step, now)) return false
  const asks = outbox.filter(message => message.command === 'refine' && message.about === step.id)
  if (refineStop(step, outbox) !== null) return false
  // B1885: a word dropped as its round was written starts no RETRY_MS (`isWrittenDrop`).
  const last = asks.filter(message => !isWrittenDrop(message)).at(-1)
  if (last !== undefined && isGone(last) && now - last.at < RETRY_MS) return false
  const key = refinedKey(refined)
  const written = refinedAt(refined)
  const aboutThis = message => (message.before !== undefined ? message.before === key : refined === null || (written !== null && written <= message.at))
  // B1659: a dropped word that a newer one replaced never goes again beside it: it counts as sent while that one stands, from its time.
  const standing = asks.findLast(message => !isGone(message))
  const sentAt = message => (!isGone(message) ? message.at : message.state === 'dropped' && standing?.at > message.at ? standing.at : -Infinity)
  return !asks.some(message => aboutThis(message) && now - sentAt(message) < again)
}

/** The steps of each row of the gate's table, `[{ step, why }]`, in the order the board asks (`refineQueue`); a step can be in several rows. */
function rowsOf(state, kept) {
  // B985 (X139): a fix whose goal has the person's pick on a rebuild open waits for it, as the evaluate word does (B791):
  // no refine word, the gate stays free for the next step (state.rebuildHolds, goalGuard.mjs `rebuildHoldsOf`).
  // refine-stop-tone (chat 1, 2026-11-11): a new step with a hold in words (its `Waits for`: its status `where` held) gets no board
  // round until the hold is cleared, or the hold is only half true.
  const steps = (state.backlog ?? []).flatMap(activity => activity.steps ?? []).filter(step => typeof step.id === 'string' && (state.rebuildHolds?.[step.id]?.ask ?? null) === null && step.stepStatus?.where !== 'held')
  if ((state.advisor?.name ?? null) === null) return []
  // B1659: a step the store holds in any other state than new or refined gets no word, in no row: its status alone does not say
  // so (without a Branch or a card it reads open or queued, also in progress or in review). Without a stored state, the status decides.
  const isWithNobody = step => typeof step.item?.state !== 'string' || ['new', 'refined'].includes(step.item.state)
  const isOpen = step => (step.status === 'open' || step.status === 'queued') && isWithNobody(step)
  const order = [
    // A step queued while not refined (from before the redesign) is refined first; B1659: only where no store holds its state.
    ['queued', step => isOpen(step) && step.status === 'queued' && !kept.queuedBefore.includes(step.id)],
    // B664: a fix the board made open (a chain's third try: another way) holds its step in review: it goes next.
    ['fix', step => isOpen(step) && typeof step.item?.fixOf === 'string'],
    // B312: an answer since the block was last written waits for a round, also on an old step.
    ['answer', step => isOpen(step) && hasNewAnswer(step)],
    // B1659: a step on the ready list that waits for the Advisor, however it came back (its round open, or an ask under it closed
    // since): before every new step, as its finished work waits behind them, and also one from before the board refined by itself.
    ['back', step => isOpen(step) && step.item?.state === 'refined'],
    ['new', step => isOpen(step) && numberOf(step.id) > kept.since],
  ]
  return order.flatMap(([why, wants]) => steps.filter(wants).map(step => ({ step, why })))
}

/**
 * The steps the board will ask the Advisor to refine, in the order it asks: `[{ step, why }]`, each step once (the first `why`
 * wins), by the `order` of the board's own table: `queued` (the main chat queued it while not refined; not one of
 * `queuedBefore`), `fix` (a fix the board made open), `answer` (the person answered since its block was last written),
 * `back` (B1659: a step the store holds as refined, whatever its number), then `new` (a step above `since`), each that
 * `needsRefine`. It lists what comes after, so it ignores that a refine is open
 * now (`refineWhenDue` asks for the first only while none is). Empty without an Advisor. The Advisor's "Next for it" shows it.
 */
export function refineQueue(state, outbox, kept, now) {
  const queue = []
  for (const { step, why } of rowsOf(state, kept)) {
    if (!queue.some(one => one.step.id === step.id) && needsRefine(step, outbox, now, why === 'fix' ? FIX_RETRY_MS : Infinity)) queue.push({ step, why })
  }
  return queue
}

/**
 * B1691: the steps of the gate's table that the Advisor has, so they are not in its line (`refineQueue`): `[{ id, why }]`, each whose
 * round was only just written (`justWrittenUntil`), or with a refine word open (`refineAsk`). The none-ready signal leaves them out
 * (state.mjs `skip`): the status of a step on the ready list reads "held" in both, whatever word is on its way.
 */
export function withAdvisor(state, kept, now) {
  return rowsOf(state, kept).filter(({ step }) => isForAdvisor(step)).flatMap(({ step }) => {
    if (isJustWritten(step, now)) return [{ id: step.id, why: 'its round was just written' }]
    return step.refineAsk?.isOpen === true ? [{ id: step.id, why: 'a word to the Advisor is in flight' }] : []
  })
}

/**
 * What the board does by itself at one look (the board that delivers). `outbox` is everything it sent, also long ago,
 * with what waited too long marked `expired`; `kept` is `firstLook`'s. Answers:
 * - `release`: the held queue asks (say.mjs, `held`) whose step is refined now, or all of them when there is no
 *   Advisor to refine them; they go to the main chat;
 * - `drop`: the held asks whose step is no longer open for a queue (finished, queued, in progress, gone);
 * - `refine`: one ask to the Advisor, or null: only while no refine is open (the person's neither), the first step
 *   that needs one (`needsRefine`), by `why`: `queue` (the person asked to queue it), `queued` (the main chat queued
 *   it; not one of `queuedBefore`), then `answer` (B312: an open step, also an old one, the person answered on after
 *   its block was last written: the round folds the answer in), `back` (B1659: a step on the ready list that waits for the
 *   Advisor), then `new` (a step above `since`); never the person's steps, finished ones or steps in progress; B1691: none for a
 *   round that was only just written;
 * - `notice`: one word to the main chat, or null: a step it queued while not refined is refined now;
 * - `kept`: what to keep for the next look.
 */
export function refineWhenDue(state, outbox, kept, now) {
  const steps = (state.backlog ?? []).flatMap(activity => activity.steps ?? []).filter(step => typeof step.id === 'string')
  const advisor = state.advisor?.name ?? null
  // Redesign Part 2 (2026-10-25): the person's queue ask is gone (the board hands out every task from its ready list):
  // an ask still held from before is dropped.
  const release = []
  const drop = outbox.filter(one => one.command === 'queue' && one.state === 'held').map(one => one.id)
  // Redesign Part 2: a refined task goes on the ready list by itself; the main chat is told of no refine any more.
  const notice = null

  let refine = null
  if (advisor !== null && !steps.some(step => step.refineAsk?.isOpen === true)) {
    const first = refineQueue(state, outbox, kept, now)[0]
    if (first !== undefined) refine = { ...refineWords(advisor, first.step, (first.step.refined?.round ?? 0) + 1), why: first.why, board: true, before: refinedKey(first.step.refined), countsFrom: countsFrom(first.step) }
  }
  return { release, drop, refine, notice, kept: { ...kept, waiting: [] } }
}
