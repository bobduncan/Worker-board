// B1619 (the person, 2026-11-30: "worker 7,8,9,10 need to finish their current work but dont pick up new things so i can remove
// them"): a worker the person marks "Finish its step, then remove" (Remove's warning, or the limit box when "Workers at most" drops
// below the workers) gets nothing new, keeps its LAST step through its check and the fix rounds a failed check makes, and then the
// board files today's remove word for it. This is the ONE rule every reader goes by (DESIGN.md, "Finish its step, then remove"): what
// a marked worker may still get (`mayGet`), when it is due to leave (`leaveDue`), when the word is filed (`fileDue`) and when the
// mark ends (`hasLeft`, `isVoided`). The mark is `<work>/leaving.json`, beside pause.json, written only by the work API in the
// store's one queue. PURE: it imports neither handOut.mjs nor handover.mjs (chat 1's review of the design, finding 85).

import { backStepsOf } from '../clearOwed.mjs'
import { valueOf } from './item.mjs'
import { plainName } from './names.mjs'
import { fixRootsOf, isCheckFix, waitsForPerson } from './resultCheck.mjs'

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

/** Whether the mark's chat still owns its last step (the store's Owner, by plain name). A give-back, a drop or a move ends that. */
export function ownsLastStep(mark, items, prefix = '') {
  const item = mark?.lastStep ? items?.get(mark.lastStep) : undefined
  return item !== undefined && plainName(valueOf(item, 'Owner'), prefix) === plainName(mark.chat, prefix)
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
  const owner = valueOf(item, 'Owner')
  return owner === null || plainName(owner, prefix) === plainName(mark.chat, prefix)
}

/** The fix rounds of the last step mayGet allows that are still open (not done or dropped). */
function openRounds(mark, items, prefix) {
  const found = []
  for (const item of items?.values?.() ?? []) {
    if ((valueOf(item, 'Kind') ?? 'step') !== 'step' || !OPEN_STATES(item)) continue
    if (isRoundOf(mark, item, items) && mayGet(mark, item, items, { prefix })) found.push(item)
  }
  return found
}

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
  const item = items?.get(mark.lastStep)
  if (item === undefined) return { due: true, why: `${mark.lastStep} is not in the store` }
  if (!ownsLastStep(mark, items, prefix)) return { due: true, why: `${mark.lastStep} is no longer its` }
  const rounds = openRounds(mark, items, prefix)
  const state = stateOf(item)
  if (['done', 'dropped'].includes(state)) return rounds.length === 0 ? { due: true, why: `${mark.lastStep} is ${state}` } : { due: false, why: `fix ${rounds.map(one => valueOf(one, 'Id')).join(', ')} is open` }
  if (state !== 'review') return { due: false, why: `${mark.lastStep} is ${state}` }
  if (backStepsOf(items, mark.chat, prefix).some(one => one.id === mark.lastStep)) return { due: false, why: `${mark.lastStep} is back with it` }
  if (rounds.length > 0) return { due: false, why: `fix ${rounds.map(one => valueOf(one, 'Id')).join(', ')} is open` }
  if (waitsForPerson(item, items, held, now, recaps)) return { due: true, why: `${mark.lastStep} waits only for your answer` }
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
    if (keep !== undefined && !unwakeable.has(laneOf(keep.chat)?.name)) return { ...one, keptFor: laneOf(keep.chat).name, keptUntil: null, prefers: null, leaving: true }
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
 * Whether the mark belongs to another chat than the lane now shown under its name: once its last step has ended or moved, a lane of
 * that name whose own app chat id differs from the mark's (both known) is a new worker; its mark is ended.
 */
export function isVoided(mark, lane, items, prefix = '') {
  if (mark === null || lane === undefined || lane === null) return false
  if (mark.appSession === null || typeof lane.appSession !== 'string' || lane.appSession === '' || lane.appSession === mark.appSession) return false
  return !ownsLastStep(mark, items, prefix)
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
  if (lane.isRunning === false) return { file: true, restSince: null }
  if (rest === null || rest === undefined || !Number.isFinite(rest.since)) return { file: false, why: 'its turn runs' }
  return { file: true, restSince: rest.since }
}

/**
 * The page's copy of a lane's mark (state.mjs `lane.leaving`; never read by the hand-over): `{ chat, lastStep, at, origin, filed, due,
 * waits }`, `waits` what its last step waits for in a few words (leaveDue's why), or null for no mark.
 */
export function rowOf(mark, items, prefix = '', now = null) {
  if (mark === null || mark === undefined) return null
  const due = leaveDue(mark, items, { prefix, now })
  // The row names the step already ("Last step: B1601"): its words go on without it ("in progress", "waits for its check").
  const waits = mark.lastStep === null ? due.why : due.why.replace(new RegExp(`^${mark.lastStep} (?:is )?`), '')
  return { chat: mark.chat, lastStep: mark.lastStep, at: mark.at, origin: mark.origin, filed: mark.filed, due: due.due, waits }
}
