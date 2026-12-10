// B547 (X13, X14): every reported step ends in a cleared chat. The Workers mod decides a worker's clear once, at the end
// of the turn that reported its step (list.json "afterStep": "clear"); on 2026-10-24 that moment failed three times and
// nothing tried again: Workers 4 and 1 (an older mod, 18:22 and 18:23) left no clear and no reason, Worker 2 (19:10) was
// refused the log while its background work ran. Each then took its next step on the old conversation. So the board,
// which sees both ends, keeps the account: a worker whose last report is newer than its last clear owes a clear. Since
// T8.5 step 6 that clear is the first field of the worker's hand-over envelope (handover.mjs `decide`): the line of its
// next step follows the clear in the same envelope. The lazy clear (Workers mod 0.31.0, 2026-11-03): no clear goes alone,
// and a clear that cannot run never holds the worker: its line goes anyway and the clear stays owed for the next task.
// B1228 (X201, Workers mod 0.33.0): one refused for a turn or a prompt first waits for that turn's end and is tried again
// there; a line whose step the worker took meanwhile is not typed, and the clear stays owed all the same.
// B737 (X86, 2026-10-27): a report whose board check failed counts for none of this:
// the board hands the step back, its worker rightly stays in its turn to fix it (Worker 3 and B727, 21:02-21:28), so it
// owes no clear and is given no new step (handedBackOf) until it reports again and that check passes. PURE.

import { sinceMs, valueOf } from './work/item.mjs'
import { givenBackOf } from './work/holderTimers.mjs'
import { boardCheckOf, isHandedIn } from './work/reportLines.mjs'
import { backStandOf } from './work/resultCheck.mjs'

/** The Workers mod that can run a clear the board names (`canClear` of the state's `clearOwed`). */
export const CLEAR_MOD = '0.17.0'

/**
 * P3 × F74 (chat 1's core review and re-check of the combo, 2026-11-30): the one rule for when a worker's steps ended FOR THAT WORKER,
 * for every reader that asks (the Supervisor's health summary first), over every step (an earlier holder's report or put-down is never
 * the next holder's): its own report lines (reportLines.mjs `isHandedIn`, written by the worker: its move to review or into the go-live
 * line, a report again; the landing's own "in line → review" is the board's), and the board's put-downs that name it (holderTimers.mjs
 * `givenBackOf` with putDown: "<chat> put it down"). `[{ id, at }]`, newest first. B1642: a checkpoint of its own with "→ review" in it
 * ended its step here, and the summary named that minute as its last report.
 */
export function endedByOf(items, chat, prefix = '') {
  return endedOfChat(endedByAll(items, prefix), chat, prefix)
}
/** B1640: one chat's list from `endedByAll`'s Map. */
export const endedOfChat = (byChat, chat, prefix = '') => byChat.get(plain(chat, prefix)) ?? []

/**
 * B1640 (remark 5): `endedByOf` for every chat at once, in one pass over the steps: a Map from the chat's plain name (no prefix, small
 * letters) to its `[{ id, at }]`, newest first. The health summary reads it once for all chats; before, each chat read every step anew.
 * The one rule stays here: `endedByOf` is this Map's entry. What failing would look like: a worker's "last report" in the health
 * summary that names another holder's report or put-down of the same step.
 */
export function endedByAll(items, prefix = '') {
  const byChat = new Map()
  const add = (chat, one) => {
    if (!Number.isFinite(one.at)) return
    const who = plain(chat, prefix)
    if (!byChat.has(who)) byChat.set(who, [])
    byChat.get(who).push(one)
  }
  for (const item of items?.values?.() ?? []) {
    const id = valueOf(item, 'Id')
    for (const line of item.sections?.get('History') ?? []) {
      const hit = LINE.exec(String(line))
      if (hit !== null && isHandedIn(line)) add(hit[2], { id, at: sinceMs(hit[1]) })
    }
    for (const back of givenBackOf(item)) if (back.putDown) add(back.chat, { id, at: back.at })
  }
  for (const list of byChat.values()) list.sort((a, b) => b.at - a.at)
  return byChat
}
/** "- 2026-10-24 18:21 Worker 4: in progress → review": when, and who wrote it. */
const LINE = /^-\s+(\d{4}-\d\d-\d\d \d\d:\d\d) ([^:]{1,80}):/

const plain = (name, prefix = '') => {
  const words = String(name ?? '').trim()
  return (prefix !== '' && words.toLowerCase().startsWith(prefix.toLowerCase()) ? words.slice(prefix.length) : words).trim().toLowerCase()
}

/** Whether version `a` ("0.16.1") is `b` or newer; false for no version. */
export function modAtLeast(a, b = CLEAR_MOD) {
  if (typeof a !== 'string' || !/^\d+(?:\.\d+)*$/.test(a)) return false
  const [x, y] = [a.split('.').map(Number), b.split('.').map(Number)]
  for (let i = 0; i < Math.max(x.length, y.length); i += 1) {
    if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0)
  }
  return true
}

/**
 * Every report of the chat (`chat`, its name with or without the titles' `prefix`), oldest first: `{ id, at, failed,
 * dropped }`, one per History line of its own that hands a step in (reportLines.mjs `isHandedIn`). P3 (chat 1's review, 6): its move
 * into the go-live line too, the moment its step ends for it (the landing's own move to review later is the board's, and owes no
 * second clear); a board check that fails after the landing so goes back to the builder (`handedBackOf`), never to nobody.
 * B737 (X86): `failed` when the board's check of that report failed (and no later check of the step passed; only the board's own
 * lines, `boardCheckOf`). B1642: free words are neither. A checkpoint with "→ review" once counted as a report here: the step handed
 * back was none any more, so its worker got no "back to you" line, its row lost the step, and it could be told to stop its tests.
 */
function reportsOf(items, chat, prefix = '') {
  const me = plain(chat, prefix)
  const reports = []
  for (const item of items instanceof Map ? items.values() : items ?? []) {
    if ((valueOf(item, 'Kind') ?? 'step') !== 'step') continue
    let current = null
    for (const line of item.sections?.get('History') ?? []) {
      const check = boardCheckOf(line)
      if (isHandedIn(line)) {
        const found = LINE.exec(line)
        const at = found === null ? Number.NaN : sinceMs(found[1])
        current = Number.isFinite(at) && plain(found[2], prefix) === me ? { id: valueOf(item, 'Id'), at, failed: false, dropped: valueOf(item, 'State') === 'dropped' } : null
        if (current !== null) reports.push(current)
      } else if (current !== null && check !== null) current.failed = check === 'failed'
    }
  }
  return reports.sort((a, b) => a.at - b.at)
}

/**
 * The chat's last report: the newest History line of any step written by that chat that moves it to review or reports it
 * again, whose board check did not fail. B737 (X86): a report whose check failed is handed back to the worker (see
 * handedBackOf): it is no report that ends the turn, so it owes no clear. `{ id, at }`, at to the minute; null for none.
 */
export function lastReportOf(items, chat, prefix = '') {
  const last = lastPassedReport(items, chat, prefix)
  return last === null ? null : { id: last.id, at: last.at }
}

const lastPassedReport = (items, chat, prefix) => reportsOf(items, chat, prefix).filter(one => !one.failed).at(-1) ?? null

/** Signals change 3: the newest give-back of a step from the chat, `{ id, at }` (at to the minute), or null. */
function lastGivenBack(items, chat, prefix) {
  let newest = null
  for (const item of items instanceof Map ? items.values() : items ?? []) {
    if ((valueOf(item, 'Kind') ?? 'step') !== 'step') continue
    for (const one of givenBackOf(item)) {
      if (plain(one.chat, prefix) === plain(chat, prefix) && Number.isFinite(one.at) && (newest === null || one.at >= newest.at)) newest = { id: valueOf(item, 'Id'), at: one.at }
    }
  }
  return newest
}

/**
 * B1657 (chat 1's must 1, 2026-12-05): the chat's steps that are back with it, by the one rule per step (resultCheck.mjs `backCheckOf`:
 * in review, its newest board check of a report failed, no report, pending check or re-run since) and its Owner that chat. Oldest failed
 * check first, the one order for every reader. `[{ id, at, checkAt, failed }]`: `at` the report the check failed (its hand-in line, to
 * the minute; the check's own time when none is found), `checkAt` when the check failed, `failed` the check (reportCheckFailedOf's).
 * Until B1657 the chat's NEWEST report decided: a step that came back while its worker held another, or one the go-live line landed while
 * its builder reported another step, was lost once that other report passed (the B1615 stall, never ended).
 */
export function backStepsOf(items, chat, prefix = '') {
  return standingOf(items, chat, prefix, 'back')
}

/**
 * B1657 (chat 1's review, finding 1): the chat's steps whose failed check is being checked again (resultCheck.mjs `backStandOf`
 * `checking`: Check again, a stuck re-run, the board's own faults-gone re-run), its Owner that chat, oldest failed check first, in
 * `backStepsOf`'s shape. Its worker is held by such a step: the hand-over says Checking and gives it nothing new meanwhile.
 */
export function checkingStepsOf(items, chat, prefix = '') {
  return standingOf(items, chat, prefix, 'checking')
}

/** backStepsOf and checkingStepsOf: the chat's own steps whose one-rule stand (`backStandOf`) is `kind`. */
function standingOf(items, chat, prefix, kind) {
  const me = plain(chat, prefix)
  const found = []
  for (const item of items instanceof Map ? items.values() : items ?? []) {
    if ((valueOf(item, 'Kind') ?? 'step') !== 'step' || plain(valueOf(item, 'Owner'), prefix) !== me || me === '') continue
    const stand = backStandOf(item)
    const failed = stand?.kind === kind ? stand.failed : null
    if (failed === null || !Number.isFinite(failed.at)) continue
    const handedIn = (item.sections?.get('History') ?? []).filter(line => isHandedIn(line)).map(line => sinceMs(LINE.exec(line)?.[1])).filter(at => Number.isFinite(at) && at <= failed.at)
    found.push({ id: valueOf(item, 'Id'), at: handedIn.length > 0 ? Math.max(...handedIn) : failed.at, checkAt: failed.at, failed })
  }
  return found.sort((a, b) => a.checkAt - b.checkAt || String(a.id).localeCompare(String(b.id), 'en', { numeric: true }))
}

/**
 * B737 (X86), B1657: the step the board's check handed back to the chat, the first of `backStepsOf` (oldest failed check first):
 * `{ id, at, checkAt, failed }`, else null. The worker fixes it and reports it again; the board gives it no new step meanwhile.
 */
export function handedBackOf(items, chat, prefix = '') {
  return backStepsOf(items, chat, prefix)[0] ?? null
}

/**
 * The lazy clear (Workers mod 0.31.0, the brief's D1): the newest `cleared` stage on a worker's hand-over envelopes (the
 * outbox's messages, its own: handover.mjs `envelopesOf`), `{ at, step, session }` (the step its envelope cleared after,
 * the new session's id), or null. Derived, never written: the card stays the fallback (clearOwed).
 */
export function clearedStageOf(envelopes) {
  let newest = null
  for (const envelope of envelopes ?? []) {
    for (const stage of Array.isArray(envelope?.stages) ? envelope.stages : []) {
      if (stage?.stage !== 'cleared' || !Number.isFinite(stage.at) || (newest !== null && stage.at <= newest.at)) continue
      newest = { at: stage.at, step: envelope.clear?.step ?? null, session: typeof stage.session === 'string' ? stage.session : null }
    }
  }
  return newest
}

/**
 * The clear a worker owes (`lane`: the board's chat, state.mjs, with its card's `compaction`): its last report is newer
 * than its last clear, with "afterStep": "clear" in the list of chats. `{ step, reportedAt, clearedAt, why, isDropped }`: the step
 * reported (`isDropped`: it was dropped since), when, the last clear (null for none), and the Workers mod's last word why it did not clear when that word
 * came after the report (else null). Null when nothing is owed: no clear after steps, no worker, no report, or a clear
 * since. B547 (X48, X49, X61-X64): or its conversation began since (`conversationAt`, its transcript's start): the card's
 * mark of a clear is written anew every few seconds while the chat works, and a crash of the PC left such cards
 * unreadable; the mod wrote them anew without the mark, and the board held the next step of a worker cleared before it.
 * The lazy clear (D1): `clearedStage`, the newest `cleared` stage of its envelopes (clearedStageOf), counts as its last clear.
 */
export function clearOwed({ lane, items, prefix = '', afterStep = null, conversationAt = null, clearedStage = null }) {
  if (afterStep !== 'clear' || lane === null || lane === undefined || lane.isMain === true || lane.isLeftover === true) return null
  // Signals change 3: a step the board gave back from it ends its work on that step as a report does: it owes a clear too,
  // as of the give-back's time (its History line, read whole by holderTimers.mjs `givenBackLine` through `givenBackOf`, B1727).
  const reported = lastPassedReport(items, lane.name, prefix)
  const back = lastGivenBack(items, lane.name, prefix)
  const report = back !== null && (reported === null || back.at > reported.at) ? back : reported
  if (report === null) return null
  const compaction = lane.compaction ?? null
  const card = compaction?.lastCleared ?? (compaction?.kind === 'cleared' ? { at: compaction.at, step: compaction.step ?? null } : null)
  // The lazy clear (D1): the newest `cleared` stage the Workers mod posted on its envelopes (`clearedStage`, clearedStageOf),
  // the card as the fallback; the newer of the two stands (the person's own /clear after it moves only the card).
  const cleared = [clearedStage, card].filter(one => Number.isFinite(one?.at)).sort((a, b) => b.at - a.at)[0] ?? null
  const clearedAt = Number.isFinite(cleared?.at) ? cleared.at : null
  if (clearedAt !== null && clearedAt >= report.at) return null
  // A conversation that began at or after the report (to the minute, as the card's clear) is not that report's.
  if (Number.isFinite(conversationAt) && conversationAt >= report.at) return null
  const note = compaction?.notCleared ?? null
  const why = note !== null && Number.isFinite(note.at) && note.at >= report.at && typeof note.why === 'string' ? note.why : null
  return { step: report.id, reportedAt: report.at, clearedAt, why, ...(report.dropped === true ? { isDropped: true } : {}) }
}
