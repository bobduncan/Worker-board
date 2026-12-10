// B567 (X21: Worker 3 filed Q338 as not blocking and rested on it from 19:55, so B547 stayed in progress with an idle
// chat and three steps queued behind it; X23: Q338 was answered at 21:09 while Worker 3 was on B534, and B547 still
// showed in progress; B522 sat in progress 2 h with its checkpoint "report B522" while its worker did other steps). A
// step its worker holds while it is on another gets a named state and a way back:
// - resting on an open ask: a worker whose turn has ended with nothing running, for REST_MS, while an ask under the step
//   it holds in progress is open: the step moves to waiting on you ("(rests for Q<n>)", the flow's server move
//   REST_GUARD), and the worker counts free for its queued steps (`restsFree`);
// - parked: the step's asks are answered while its worker works on another step: it stays waiting on you, its History
//   says "parked (resumes after B<n>)", and it goes on once that step is reported (`parkedAfter`);
// - anything else (a step in progress while the worker's card names another): named in the health summary and, after an
//   hour, to the main chat (the repair rule held-elsewhere).

import { openBlockersOf, sinceMs, valueOf } from './item.mjs'
import { holdsBack } from './stepAsks.mjs'
import { waitsOnOf } from './waitsOn.mjs'
import { checkpointOf } from './pause.mjs'
import { logBranchName } from '../landing.mjs'
import { moveOf, ownWordsOf } from './reportLines.mjs'

const MIN = 60_000
/** A worker resting this long on an open ask of the step it holds in progress: the step moves to waiting on you. */
export const REST_MS = 15 * MIN
/** The flow's guard of that move (flow.mjs DEFAULT_FLOW, guards.mjs); the reconciler checks the rest itself. */
export const REST_GUARD = 'its worker rests on an open ask'
/** The states of a step its worker works on now. */
export const ACTIVE = ['taken', 'in progress']

/**
 * B1715 (entry 15): the board's park line, its whole words by "server" (reportLines.mjs `ownWordsOf`, as `parkWords` writes them), and a
 * move to waiting on you as the line's own words (`moveOf`). Never the same words in a checkpoint, a plan or a why. Failing would look
 * like: a checkpoint " → waiting on you" after the park makes a parked step not go on by itself; or one that ends ": parked (resumes after
 * B<n>)" makes a step read as parked that never was.
 */
const PARK_WORDS = /^parked \(resumes after (B\d+)\)$/
const parkOf = line => ownWordsOf(line, PARK_WORDS, 'server')?.[1] ?? null
const isWaitLine = line => moveOf(line)?.to === 'waiting on you'

const stateOf = item => valueOf(item, 'State')
const idOf = item => valueOf(item, 'Id')
/** A chat's name without the list's prefix, for comparing. */
const plain = (name, prefix = '') => {
  const words = String(name ?? '').trim()
  return (prefix !== '' && words.toLowerCase().startsWith(prefix.toLowerCase()) ? words.slice(prefix.length) : words).trim().toLowerCase()
}
const sameOwner = (a, b, prefix) => valueOf(a, 'Owner') !== null && plain(valueOf(a, 'Owner'), prefix) === plain(valueOf(b, 'Owner'), prefix)
const stepsIn = items => [...(items?.values?.() ?? items ?? [])].filter(one => (valueOf(one, 'Kind') ?? 'step') === 'step')

/** Whether the flow lets the board move a step whose worker rests on an open ask (a project's own flow.json may not). */
export const flowRests = flow => (flow?.step?.moves ?? []).some(move => move.from === 'in progress' && move.to === 'waiting on you'
  && (Array.isArray(move.by) ? move.by : [move.by]).includes('server') && move.when === REST_GUARD)

/**
 * The open asks under a step, by id: not a look the partner handed over that Autopilot keeps for the goal's recap (it holds no worker, 2026-11-02),
 * and not an ask held for the person's words (rule 15: it asks nobody, so no rest moves its step to waiting on you). B1666: the one rule, stepAsks.mjs `holdsBack`.
 */
export const openAskIds = (items, id) => [...(items?.values?.() ?? [])]
  .filter(one => valueOf(one, 'Kind') === 'ask' && valueOf(one, 'Of') === id && holdsBack(one)).map(idOf)
  .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))

/** The step the owner of `item` works on now (taken or in progress), other than `item`, newest first: its id, or null. */
export function workingOnOther(items, item, prefix = '') {
  const others = stepsIn(items).filter(one => idOf(one) !== idOf(item) && ACTIVE.includes(stateOf(one)) && sameOwner(one, item, prefix))
    .sort((a, b) => (sinceMs(valueOf(b, 'Since')) || 0) - (sinceMs(valueOf(a, 'Since')) || 0))
  return others.length === 0 ? null : idOf(others[0])
}

/**
 * The step a parked step resumes after (its History's last "parked (resumes after B<n>)", written after it last moved to
 * waiting on you), or null: a step not waiting on you, never parked, or with an ask under it open again.
 */
export function parkedAfter(item, items = null) {
  if (stateOf(item) !== 'waiting on you') return null
  const history = item.sections?.get('History') ?? []
  const at = history.findLastIndex(line => parkOf(line) !== null)
  if (at < 0 || history.findLastIndex(isWaitLine) > at) return null
  if (items !== null && openAskIds(items, idOf(item)).length > 0) return null
  return parkOf(history[at])
}

/**
 * F74 (2026-11-27, the simplified design): the RECORD a held step waits on, or null: `blocked` (its `Blocked by` names a step not done or dropped;
 * a blocker the store lacks is gone: no wait) or `chat` (a `Waits on` record, whoever it names). A wait that stands only in a checkpoint's words
 * is none; the landing of its own branch is none (the go-live keeps its worker). `{ kind, words, on | who, what, since }`.
 */
export function waitOf(item, items) {
  if (item === null || item === undefined) return null
  const blockers = (valueOf(item, 'Blocked by') ?? '').match(/\bB\d+\b/g) ?? []
  const open = blockers.filter(id => { const other = items?.get?.(id); return other !== undefined && !['done', 'dropped'].includes(stateOf(other)) })
  if (open.length > 0) return { kind: 'blocked', on: open, words: `waits for ${open.join(', ')}` }
  const wait = waitsOnOf(item)
  if (wait !== null) return { kind: 'chat', who: wait.who, what: wait.what, since: wait.since, words: `waits on ${wait.who} (${wait.what})` }
  return null
}

const RECORD_LINE = /^-\s+(\d{4}-\d\d-\d\d \d\d:\d\d(?::\d\d)?)\s+([^:]{1,80}): (blocked by (B\d+)|waits on )/
/**
 * F74 (chat 1's review): the record a step waits on, from its History: the newest "blocked by B<n>" line of one of its open blockers (or the
 * newest "waits on" line), `{ who, at }`; null when no line says.
 */
export function recordOf(item, wait) {
  if (wait === null || wait === undefined) return null
  const lines = (item?.sections?.get('History') ?? []).map(String)
  for (let at = lines.length - 1; at >= 0; at -= 1) {
    const hit = RECORD_LINE.exec(lines[at])
    if (hit === null) continue
    if ((wait.kind === 'chat' && hit[3] === 'waits on ') || (wait.kind === 'blocked' && hit[4] !== undefined && wait.on.includes(hit[4]))) return { who: hit[2].trim(), at: sinceMs(hit[1]) }
  }
  return null
}
/** Who wrote the record (`recordOf`), or null. */
export const recordWriterOf = (item, wait) => recordOf(item, wait)?.who ?? null

/** F143: a step's Branch that names no branch (no line, empty, `-`, `none`): the one test for put-down and for a branch recorded late. */
export const isNoBranch = branch => typeof branch !== 'string' || branch.trim() === '' || branch.trim() === '-' || branch.trim().toLowerCase() === 'none'

/**
 * F74: whether the board puts the step `who` holds down now: `{ ok: true, wait, branch, commit }`, or `{ ok: false, why, wait }` with why
 * 'none' (no record), 'chat' (chat 1's re-check of 2026-11-27: ONLY a "Blocked by <step>" wait is put down; a wait on a chat keeps its
 * step as before F74, whatever its words, and the Late card handles a long one), 'landing' (its branch holds the landing lock), 'other'
 * (the record is not the holder's own: the main chat's, another chat's), 'checkpoint' (no checkpoint with a commit written after that
 * record and since this holder's take, or a branch of none). The push of the commit is the caller's check (it needs git).
 */
export function putDownCheck(item, items, { who, prefix = '', landing = null } = {}) {
  const wait = waitOf(item, items)
  if (wait === null) return { ok: false, why: 'none', wait: null }
  if (wait.kind !== 'blocked' || waitsOnOf(item) !== null) return { ok: false, why: 'chat', wait }
  const branch = valueOf(item, 'Branch')
  const hasBranch = !isNoBranch(branch)
  if (hasBranch && typeof landing === 'string' && landing !== '' && logBranchName(branch) !== '' && logBranchName(branch) === logBranchName(landing)) return { ok: false, why: 'landing', wait }
  const record = recordOf(item, wait)
  if (record === null || plain(record.who, prefix) !== plain(who, prefix)) return { ok: false, why: 'other', wait }
  const checkpoint = checkpointOf(item)
  // The first checkpoint after the record (never an older one: an earlier holder's record is not this holder's, so its checkpoint never counts), on a branch.
  const fresh = checkpoint !== null && /^[0-9a-f]{4,40}$/i.test(checkpoint.commit ?? '') && Number.isFinite(checkpoint.at) && Number.isFinite(record.at) && checkpoint.at >= record.at
  if (!fresh || !hasBranch) return { ok: false, why: 'checkpoint', wait }
  return { ok: true, wait, branch, commit: checkpoint.commit }
}

/** The History words of a park. */
export const parkWords = other => `parked (resumes after ${other})`

/**
 * Whether a worker counts free for its queued steps while it rests: its turn has ended with nothing running (`resting`),
 * it runs, is not suspended, and every step it holds waits on the person or is parked (at least one; `waiting`: ids
 * moved to waiting on you in this same refresh). A worker holding a step taken or in progress is not.
 */
export function restsFree(lane, items, prefix = '', waiting = []) {
  if (lane === undefined || lane === null || lane.isMain === true || lane.isLeftover === true || lane.state === 'suspended' || lane.isRunning === false
    || !Number.isFinite(lane.resting?.since)) return false
  const mine = stepsIn(items).filter(one => valueOf(one, 'Owner') !== null && plain(valueOf(one, 'Owner'), prefix) === plain(lane.name, prefix))
  const isWaiting = one => stateOf(one) === 'waiting on you' || waiting.includes(idOf(one))
  return mine.some(isWaiting) && !mine.some(one => ACTIVE.includes(stateOf(one)) && !waiting.includes(idOf(one)))
}

/**
 * Why a step its worker holds waits while the worker is on another (`on`): "rests for Q<n>", "resumes after B<n>",
 * "blocked by B<n>", or null when nothing names it.
 */
export function heldReason(item, items) {
  const parked = parkedAfter(item, items)
  if (parked !== null) return `resumes after ${parked}`
  const open = openAskIds(items, idOf(item))
  if (open.length > 0) return `rests for ${open.join(', ')}`
  // B1571: the one rule openBlockersOf (an id the store lacks no longer holds).
  const holding = openBlockersOf(item, items)
  return holding.length > 0 ? `blocked by ${holding.join(', ')}` : null
}
