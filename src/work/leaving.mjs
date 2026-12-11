// B1619 (the person, 2026-11-30: "worker 7,8,9,10 need to finish their current work but dont pick up new things so i can remove
// them"): a worker the person marks "Finish its task, then remove" (Remove's warning, or the limit box when "Workers at most" drops
// below the workers) gets nothing new, keeps its LAST step through its check and the fix rounds a failed check makes, and then the
// board files today's remove word for it. This is the ONE rule every reader goes by (DESIGN.md, "Finish its task, then remove"): what
// a marked worker may still get (`mayGet`), when it is due to leave (`leaveDue`), when the word is filed (`fileDue`) and when the
// mark ends (`hasLeft`, `isVoided`). The mark is `<work>/leaving.json`, beside pause.json, written only by the work API in the
// store's one queue. PURE: it imports neither handOut.mjs nor handover.mjs (chat 1's review of the design, finding 85).

import { backStepsOf } from '../clearOwed.mjs'
import { wakeIdsOf } from '../ownChat.mjs'
import { isReturned, lineBuilderOf } from './goliveLine.mjs'
import { sinceMs, valueOf } from './item.mjs'
import { plainName } from './names.mjs'
import { notOfferedAgain } from './offerBars.mjs'
import { fixRootsOf, isCheckFix, onlyPersonLeft } from './resultCheck.mjs'

export const LEAVING_FILE = 'leaving.json'
/** Where a mark came from: the lane's Remove warning, or the limit box. */
export const ORIGINS = ['button', 'limit']
/** A leave word that ended without the worker leaving is filed again only this long after it ended (askOpen.mjs REMOVE_OPEN_MS's span). */
export const REFILE_MS = 15 * 60_000
/** No leave word in the board's first minutes: the byCode rule needs the mods heard first (server.mjs `modOf`, 2 min). */
export const START_HOLD_MS = 2 * 60_000

const MARK_FIELDS = ['chat', 'lastStep', 'at', 'by', 'origin', 'appSession']
const isStepId = value => typeof value === 'string' && /^(?:B\d+|L-[0-9a-f]{8})$/.test(value)
const stateOf = item => valueOf(item, 'State')
const OPEN_STATES = item => !['done', 'dropped'].includes(stateOf(item))

/**
 * leaving.json's record: `{ marks, broken }`. No file (null): no marks. A file that is no JSON, or no `{ marks: [...] }`: `broken` says
 * why, and the marks are not known (the hand-out holds, the work API refuses to write over it: never "no marks"). A mark without a
 * chat name is left out.
 */
export function parseLeaving(text) {
  if (text === null || text === undefined) return { marks: [], broken: null }
  let raw
  try {
    raw = JSON.parse(text)
  } catch (error) {
    return { marks: [], broken: `leaving.json is no JSON (${error.message}): the marks of leaving workers can't be read` }
  }
  if (raw === null || typeof raw !== 'object' || !Array.isArray(raw.marks)) return { marks: [], broken: 'leaving.json holds no list of marks: the marks of leaving workers can\'t be read' }
  const marks = raw.marks.filter(one => one !== null && typeof one === 'object' && typeof one.chat === 'string' && one.chat.trim() !== '')
    .map(one => ({
      chat: one.chat.trim(), lastStep: isStepId(one.lastStep) ? one.lastStep : null, at: Number.isFinite(one.at) ? one.at : null,
      by: typeof one.by === 'string' ? one.by : null, origin: ORIGINS.includes(one.origin) ? one.origin : 'button',
      appSession: typeof one.appSession === 'string' && one.appSession !== '' ? one.appSession : null,
      filed: one.filed !== null && typeof one.filed === 'object' && typeof one.filed.id === 'string' ? { id: one.filed.id, at: Number.isFinite(one.filed.at) ? one.filed.at : null } : null,
    }))
  return { marks, broken: null }
}

/** The text leaving.json is written with: the marks' own fields only. */
export const leavingText = marks => `${JSON.stringify({ marks: marks.map(one => ({ ...Object.fromEntries(MARK_FIELDS.map(key => [key, one[key] ?? null])), filed: one.filed ?? null })) }, null, 2)}\n`

/** The mark of the chat `name` (by its plain name: the name owns lastStep in the store), or null. `leaving` the parsed record, or its marks. */
export function markOf(leaving, name, prefix = '') {
  const marks = Array.isArray(leaving) ? leaving : leaving?.marks ?? []
  const want = plainName(name, prefix)
  if (want === '') return null
  return marks.find(one => plainName(one.chat, prefix) === want) ?? null
}

/** The row's and the hand-over's words for a marked worker. */
export const leavesWords = mark => (mark?.lastStep ? `leaves after ${mark.lastStep}` : 'leaves: being removed')

/** Whether a remove of the lane is under way (askOpen.mjs `removalAsk`, the lane's `removal`): it then gets nothing at all. */
export const isRemovalOpen = lane => lane?.removal?.isOpen === true

/**
 * Whether the mark's chat still owns its last step: its Owner (by plain name), or (chat 1's review, finding 2) a step the go-live line
 * returned, whose Owner the line clears, when the line's builder is the mark's chat. A give-back, a take-back ("not taken" or "did not go
 * on": offerBars.mjs `notOfferedAgain`), a drop or another Owner ends that.
 */
export function ownsLastStep(mark, items, prefix = '') {
  const item = mark?.lastStep ? items?.get(mark.lastStep) : undefined
  if (item === undefined) return false
  const owner = valueOf(item, 'Owner')
  if (owner !== null) return plainName(owner, prefix) === plainName(mark.chat, prefix)
  return stateOf(item) === 'refined' && isReturned(item) && plainName(lineBuilderOf(item), prefix) === plainName(mark.chat, prefix)
    && !notOfferedAgain(items, mark.chat, prefix).has(mark.lastStep)
}

/** A fix round of the mark's last step: made by a failed result check (resultCheck.mjs `isCheckFix`), down the chain from lastStep. */
const isRoundOf = (mark, item, items) => mark?.lastStep !== null && isCheckFix(item, items) && fixRootsOf(valueOf(item, 'Id'), items).includes(mark.lastStep)

/**
 * The one rule: may a marked worker still get (be given, take, hold) `item`? `null` mark: yes (not marked). Once a removal is open
 * (`removalOpen`: its leave word filed, or the person's Remove): nothing at all. Else only:
 * (a) its last step while it still owns it: held, in the go-live line, returned by the line (refined, Owner kept), back with it after a
 *     failed report check; any other move of the step (give-back, drop, Owner changed) ends its claim;
 * (b) a fix round of its last step that a failed RESULT check made (never the person's Send back: that goes to any worker), not owned
 *     by another worker.
 * Never a pin, a follow-up or a Quality Assurance task.
 */
export function mayGet(mark, item, items, { prefix = '', removalOpen = false } = {}) {
  if (removalOpen) return false
  if (mark === null || mark === undefined) return true
  if (item === undefined || item === null) return false
  const id = valueOf(item, 'Id')
  if (id === mark.lastStep) return ownsLastStep(mark, items, prefix)
  if (!isRoundOf(mark, item, items) || !OPEN_STATES(item)) return false
  // Chat 1's review, finding 1: a round taken back from it (not taken in its turn) or given back from it (it did not go on) has moved away.
  if (notOfferedAgain(items, mark.chat, prefix).has(id)) return false
  const owner = valueOf(item, 'Owner')
  return owner === null || plainName(owner, prefix) === plainName(mark.chat, prefix)
}

/** The open fix rounds of the last step: `{ kept }` those mayGet allows, `{ gone }` those that moved away (taken back, given back, another's). */
function roundsOf(mark, items, prefix) {
  const kept = []
  const gone = []
  for (const item of items?.values?.() ?? []) {
    if ((valueOf(item, 'Kind') ?? 'step') !== 'step' || !OPEN_STATES(item) || !isRoundOf(mark, item, items)) continue
    ;(mayGet(mark, item, items, { prefix }) ? kept : gone).push(item)
  }
  return { kept, gone }
}

/** States in which a step is still its chat's work (lastStepAt's own reading of "held"). */
const HELD_STATES = ['taken', 'in progress', 'waiting on you', 'in line']

/**
 * Whether the marked worker is due to leave: `{ due, why }`. Due when its last step no longer holds it: done or dropped with no open fix
 * round mayGet allows; moved away (given back by the timers, a Stop, not taken in its turn, Owner changed: "it has none left"); or in
 * review where only the person's answer is left (resultCheck.mjs `waitsForPerson`: an answer to an ask, an Accept card, a recap). Never
 * while it holds the step or a round, the step is in the go-live line or returned, back with it, or in review waiting for a check, a
 * Quality Assurance task, a fix round of its own or a report again. A mark with no last step (none at the click) is due at once.
 */
export function leaveDue(mark, items, { prefix = '', held = null, now = null, recaps = null } = {}) {
  if (mark === null || mark === undefined) return { due: false, why: 'not marked' }
  if (mark.lastStep === null) return { due: true, why: 'no last step' }
  // Chat 1's review, finding 5: never while the chat holds any other step (one waiting on you, one in progress), or one is back with it.
  const { kept: rounds, gone } = roundsOf(mark, items, prefix)
  const roundIds = new Set(rounds.map(one => valueOf(one, 'Id')))
  const other = [...(items?.values?.() ?? [])].find(one => (valueOf(one, 'Kind') ?? 'step') === 'step' && valueOf(one, 'Id') !== mark.lastStep && !roundIds.has(valueOf(one, 'Id'))
    && HELD_STATES.includes(stateOf(one)) && plainName(valueOf(one, 'Owner'), prefix) === plainName(mark.chat, prefix))
    ?? backStepsOf(items, mark.chat, prefix).map(one => items.get(one.id)).find(one => one !== undefined && valueOf(one, 'Id') !== mark.lastStep)
  if (other !== undefined) return { due: false, why: `${valueOf(other, 'Id')} is still its (${stateOf(other)})` }
  const item = items?.get(mark.lastStep)
  if (item === undefined) return { due: true, why: `${mark.lastStep} is not in the store` }
  if (!ownsLastStep(mark, items, prefix)) return { due: true, why: `${mark.lastStep} is no longer its: it has none left` }
  // A fix round that moved away (taken back, given back, another worker's): it has none left (chat 1's review, finding 105: due at once).
  if (gone.length > 0 && rounds.length === 0) return { due: true, why: `fix ${gone.map(one => valueOf(one, 'Id')).join(', ')} went to the list: it has none left` }
  const state = stateOf(item)
  if (['done', 'dropped'].includes(state)) return rounds.length === 0 ? { due: true, why: `${mark.lastStep} is ${state}` } : { due: false, why: `fix ${rounds.map(one => valueOf(one, 'Id')).join(', ')} is open` }
  if (state !== 'review') return { due: false, why: `${mark.lastStep} is ${state}` }
  if (backStepsOf(items, mark.chat, prefix).some(one => one.id === mark.lastStep)) return { due: false, why: `${mark.lastStep} is back with it` }
  if (rounds.length > 0) return { due: false, why: `fix ${rounds.map(one => valueOf(one, 'Id')).join(', ')} is open` }
  if (onlyPersonLeft(item, items, held, now, recaps)) return { due: true, why: `${mark.lastStep} waits only for your answer` }
  return { due: false, why: `${mark.lastStep} waits for its check` }
}

/**
 * Whether a lane takes nothing new: a leaving mark, or a removal under way. Such a lane is never a peer of the hand-over, never an
 * idle worker that stops a start, never in "N free", never started for new work.
 */
export const takesNothing = (lane, leaving, prefix = '') => markOf(leaving, lane?.name, prefix) !== null || isRemovalOpen(lane)

/**
 * The ready list as the hand-over gives it while workers leave: an entry mayGet allows for a marked worker is kept for that worker
 * (`keptFor`, `leaving: true`), unless that worker can't be woken now (`unwakeable`: then any worker takes it); a follow-up keep or a
 * preference naming a marked worker that mayGet refuses is cleared (so the step goes to another worker at once). One wake input:
 * decide and reconcile both call it. `lanes` the board's chats (for `removal`).
 */
export function keptForLeaving(ready, { leaving, lanes = [], items, prefix = '', unwakeable = new Set() }) {
  const marks = Array.isArray(leaving) ? leaving : leaving?.marks ?? []
  // A keep this rule made from an older read (the kept state's list) is made anew from these marks: one whose mark ended is lifted.
  const fresh = ready.map(one => (one.leaving === true ? (({ leaving: _, ...rest }) => ({ ...rest, keptFor: null, keptUntil: null }))(one) : one))
  if (marks.length === 0) return fresh
  const laneOf = name => lanes.find(one => plainName(one?.name, prefix) === plainName(name, prefix))
  return fresh.map(one => {
    const item = items?.get(one.id)
    const keep = marks.find(mark => mayGet(mark, item, items, { prefix, removalOpen: isRemovalOpen(laneOf(mark.chat)) }) && laneOf(mark.chat) !== undefined && (mark.lastStep === one.id || isRoundOf(mark, item, items)))
    // A person's pin wins over the keep (chat 1's review, finding 1).
    if (keep !== undefined && (one.pinned ?? null) === null && !unwakeable.has(laneOf(keep.chat)?.name)) return { ...one, keptFor: laneOf(keep.chat).name, keptUntil: null, prefers: null, leaving: true }
    const names = [one.keptFor, one.prefers].filter(name => typeof name === 'string')
    if (one.pinned === null && names.some(name => markOf(marks, name, prefix) !== null)) {
      return { ...one, keptFor: markOf(marks, one.keptFor, prefix) !== null ? null : one.keptFor, keptUntil: markOf(marks, one.keptFor, prefix) !== null ? null : one.keptUntil ?? null, prefers: markOf(marks, one.prefers, prefix) !== null ? null : one.prefers ?? null }
    }
    return one
  })
}

/**
 * The click's last step for `name`: the step it holds (taken, in progress, waiting on you), else its step in the go-live line, else its
 * step in review that owes a check or is back with it (the newest by id); null when none (an idle worker: today's Remove).
 */
export function lastStepAt(items, name, prefix = '') {
  const mine = [...(items?.values?.() ?? [])].filter(item => (valueOf(item, 'Kind') ?? 'step') === 'step' && plainName(valueOf(item, 'Owner'), prefix) === plainName(name, prefix))
  const byState = states => mine.filter(item => states.includes(stateOf(item))).map(item => valueOf(item, 'Id')).sort((a, b) => Number(b.slice(1)) - Number(a.slice(1)))[0] ?? null
  return byState(['taken', 'in progress', 'waiting on you']) ?? byState(['in line']) ?? backStepsOf(items, name, prefix).at(-1)?.id
    ?? mine.filter(item => stateOf(item) === 'review' && !leaveDue({ chat: name, lastStep: valueOf(item, 'Id') }, items, { prefix }).due).map(item => valueOf(item, 'Id')).sort((a, b) => Number(b.slice(1)) - Number(a.slice(1)))[0] ?? null
}

/** The remove words about `name` (the outbox), oldest first. */
const removesOf = (sent, name, prefix) => (sent ?? []).filter(one => one?.command === 'remove' && plainName(one.about, prefix) === plainName(name, prefix))
/** A remove word that ended on the lane's mere absence (hands.mjs `stopSettleWhy`: "... is not on the board") proves no leave. */
const isAbsenceClose = word => /\bis not on the board\b/.test(String(word?.why ?? ''))

/**
 * Whether the marked worker has left (positive evidence only; a lane merely missing never ends a mark): its card says left
 * (`lane.removedAt`), or a remove word about it made after the mark was delivered (its hand's or Main's job came back done), but never
 * one closed for the lane's absence.
 */
export function hasLeft(mark, lane, sent, prefix = '') {
  if (mark === null || mark === undefined) return false
  if (Number.isFinite(lane?.removedAt)) return true
  return removesOf(sent, mark.chat, prefix).some(word => word.state === 'delivered' && !isAbsenceClose(word) && Number.isFinite(word.at) && word.at >= (mark.at ?? 0))
}

/**
 * The lane's own app chat id, as the mark records it (server.mjs `ownAppIdOf`): only from the chat's own report and listed by the app
 * (ownChat.mjs `wakeIdsOf`), never the title's; else null.
 */
export const ownAppIdOf = lane => {
  const ids = lane === null || lane === undefined ? null : wakeIdsOf(lane)
  return lane?.own?.by === 'report' && ids?.isListed === true && typeof ids.appSession === 'string' && ids.appSession !== '' ? ids.appSession : null
}

/**
 * Whether the mark belongs to another chat than the lane now shown under its name (chat 1's review, findings 6 and 12): once its last step
 * has ended (done or dropped) or moved away, a lane of that name whose own app chat id (`ownAppIdOf`) differs from the mark's (both known) is
 * a new worker; its mark is ended. A name reused before that is the spawn path's (server.mjs: it ends the mark first).
 */
export function isVoided(mark, lane, items, prefix = '') {
  if (mark === null || mark === undefined || lane === undefined || lane === null) return false
  const own = ownAppIdOf(lane)
  if (mark.appSession === null || own === null || own === mark.appSession) return false
  const step = mark.lastStep === null ? undefined : items?.get(mark.lastStep)
  return step === undefined || ['done', 'dropped'].includes(stateOf(step)) || !ownsLastStep(mark, items, prefix)
}

/**
 * Whether the board files the leave's remove word now: `{ file: true, restSince }` or `{ file: false, why }`. Only when the leave is due,
 * the board ran START_HOLD_MS, nothing holds (`holding`: the pause or a full limit; the FILING waits), the lane is at rest (`rest`, the
 * one test: bridge.mjs `atRest`), no removal is open, and REFILE_MS passed since the newest remove word about it ended (a word that ended
 * without a leave is filed again then, never twice at once). `restSince` is the rest stamped on the word (hands.mjs `stopStep`).
 */
export function fileDue(mark, lane, { items, sent = [], now, startedAt = -Infinity, holding = false, rest = null, prefix = '', held = null, recaps = null }) {
  if (mark === null || lane === undefined || lane === null) return { file: false, why: 'no mark or no lane' }
  if (hasLeft(mark, lane, sent, prefix)) return { file: false, why: 'it has left' }
  const due = leaveDue(mark, items, { prefix, held, now, recaps })
  if (!due.due) return { file: false, why: due.why }
  if (now - startedAt < START_HOLD_MS) return { file: false, why: 'the board started just now' }
  if (holding) return { file: false, why: 'the chats are paused or a limit is full' }
  if (isRemovalOpen(lane)) return { file: false, why: 'its removal is under way' }
  const ended = removesOf(sent, mark.chat, prefix).map(word => [word.closedAt, word.failedAt, word.deliveredAt].find(Number.isFinite)).filter(Number.isFinite)
  if (ended.length > 0 && now - Math.max(...ended) < REFILE_MS) return { file: false, why: 'its last remove word ended just now' }
  if (lane.isRunning === false) return { file: true, restSince: null, why: due.why }
  if (rest === null || rest === undefined || !Number.isFinite(rest.since)) return { file: false, why: notAtRestWhy(lane, now) }
  return { file: true, restSince: rest.since, why: due.why }
}

/** Why a running chat is not at rest (hands.mjs `atRest`), in a few words for its row (chat 1's review, finding 8). */
function notAtRestWhy(lane, now) {
  const report = lane?.report
  if (report === null || report === undefined) return 'waits for its first report'
  if (report.state === 'asking') return 'it asks you a question: it is removed once that is answered'
  if (report.state === 'busy') return 'its turn runs'
  if (report.background === true) return 'background work runs'
  if (Number.isFinite(report.at) && Number.isFinite(now) && now - report.at > 30_000) return 'no fresh report from it'
  return 'it is compacting'
}

/**
 * The page's copy of a lane's mark (state.mjs `lane.leaving`; never read by the hand-over): `{ chat, lastStep, at, origin, filed, due,
 * waits }`, `waits` what its last step waits for in a few words (leaveDue's why), or null for no mark.
 */
export function rowOf(mark, items, prefix = '', now = null, { file = null, recaps = null } = {}) {
  if (mark === null || mark === undefined) return null
  const due = leaveDue(mark, items, { prefix, now, recaps })
  // Chat 1's review, finding 8: once due, the row says why the board has not filed it yet (fileDue's why), never "removes it now" while it waits.
  const words = due.due && file !== null && file.file !== true ? file.why : due.why
  // The row names the step already ("Last task: B1601"): its words go on without it ("in progress", "waits for its check").
  const waits = mark.lastStep === null ? words : words.replace(new RegExp(`^${mark.lastStep} (?:is )?`), '')
  return { chat: mark.chat, lastStep: mark.lastStep, at: mark.at, origin: mark.origin, filed: mark.filed, due: due.due, filing: due.due && file?.file === true, waits }
}

/**
 * Chat 1's review, finding 8: a leave that is due and not filed for LEAVE_LATE_MS (counted from its last step's last move, `Since`) is a
 * Late under Needs your attention, with the why, so the person can Remove anyway. `{ chat, id, who, what, since, minutes, kind, text }`.
 */
export const LEAVE_LATE_MS = 30 * 60_000
export function leaveLateOf(mark, lane, { items, file, now, prefix = '' }) {
  if (mark === null || mark === undefined || lane === undefined || file === null || file.file === true) return null
  if (!leaveDue(mark, items, { prefix, now }).due || isRemovalOpen(lane)) return null
  const at = mark.lastStep === null ? mark.at : sinceMs(valueOf(items?.get(mark.lastStep), 'Since'))
  const since = Math.max(Number.isFinite(at) ? at : -Infinity, mark.at ?? -Infinity)
  if (!Number.isFinite(since) || now - since < LEAVE_LATE_MS) return null
  return { chat: lane.name, id: mark.lastStep, who: lane.name, what: `${lane.name} leaves`, since, minutes: Math.floor((now - since) / 60_000), kind: 'leave',
    text: `${lane.name} should leave (its last task is done) but is not removed: ${file.why}. Remove anyway, or Undo to keep it` }
}
