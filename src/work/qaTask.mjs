// T9.1.1 (the person, 2026-10-27: "feels like the current advisor is a bottleneck ... maybe we can create a queue system
// similar to the workers", and "as long as its a worker who didnt build the task and the task title is clear. e.g.
// B123 Quality Assurance ..."): a result check is a task of the store, made by the board like a fix step, handed out
// like any task (first on the ready list) to a worker that did not build the step it checks, and ended by that worker's
// `work checked`. PURE: the helpers the API, the hand-out, the supervisor and the page share. It reads only the items'
// own fields; nothing of the project's work is named here.

import { noChangeOf } from './check.mjs'
import { modelOf } from './effort.mjs'
import { madeAtMs, newestReportOf, sinceMs, valueOf } from './item.mjs'
import { CLAIM_WORDS, moveOf, takenForOf, wordsOf } from './reportLines.mjs'
import { fixesOf, reviewWaitOf } from './resultCheck.mjs'
import { standardOf } from './standard.mjs'

/** The start of a QA task's title: "Quality Assurance: B701 Show the damage". */
export const QA_PREFIX = 'Quality Assurance: '
/** The most characters of a QA task's title (the store's title limit, api.mjs `make`). */
export const QA_TITLE_CHARS = 200
const CLOSED = ['done', 'dropped']
/** A History line: `- <date time> <who>: <words>`. */
const HISTORY_LINE = /^-\s+\d{4}-\d\d-\d\d \d\d:\d\d(?::\d\d)?\s+(.+?): (.*)$/
/**
 * A History line that says its writer took the step: its own move to taken or in progress, or its claim. B1715 (entry 12): the move as
 * the line's own words (reportLines.mjs `moveOf`) and the claim's whole words (`CLAIM_WORDS`), never "→ taken" in a checkpoint, a plan or
 * a why. Failing would look like: a chat that only wrote such words counts as a builder, so the step's Quality Assurance task is never
 * given to it; or a real builder not counted, so its own step's check is given to it.
 */
const isTook = line => ['taken', 'in progress'].includes(moveOf(line)?.to) || wordsOf(line).trimEnd() === CLAIM_WORDS

/** Whether the item is a Quality Assurance task: its head `Checks` names the step it checks. */
export const isQaTask = item => valueOf(item, 'Checks') !== null

/**
 * Why the board closes an old word that asked the Advisor for a step's result check (the `result-check` word, the sync check's
 * `unchecked` wake), whatever the step's state: the Advisor can no longer file a step check, a worker does.
 */
export const OLD_CHECK_WHY = 'the Advisor can no longer file a step check: a worker checks it (a Quality Assurance task)'

/** The id of the step a QA task checks, or null. */
export const checkedIdOf = item => valueOf(item, 'Checks')

/** The title of the QA task for a step: the form is exact, cut to the store's title limit. */
export const qaTitle = (id, title) => `${QA_PREFIX}${id} ${String(title ?? '').replace(/\s+/g, ' ').trim()}`.slice(0, QA_TITLE_CHARS).trim()

/**
 * The QA task of the step `stepId` that is open (not done, not dropped), or null: the oldest when there are two. `items` is
 * the store's items by id.
 */
export function openQaTaskOf(items, stepId) {
  const open = [...(items?.values() ?? [])].filter(one => isQaTask(one) && valueOf(one, 'Checks') === stepId && !CLOSED.includes(valueOf(one, 'State')))
  return open.sort((a, b) => String(valueOf(a, 'Id')).localeCompare(String(valueOf(b, 'Id')), 'en', { numeric: true }))[0] ?? null
}

/**
 * The chats that built a step: its Owner first, then every chat its History says took it (a move to taken or in progress
 * by the chat itself, the board's take "(for <chat>)", a claim), in the order they did; each once. A chat the step was only
 * given to and taken back from built nothing.
 */
export function buildersOf(item) {
  const names = []
  const add = name => {
    const words = String(name ?? '').trim()
    if (words !== '' && words !== 'server' && words !== 'person' && !names.some(one => one.toLowerCase() === words.toLowerCase())) names.push(words)
  }
  add(valueOf(item, 'Owner'))
  for (const line of item?.sections?.get('History') ?? []) {
    const found = HISTORY_LINE.exec(String(line).trim())
    if (found === null) continue
    // B1727: the board's own take for a chat only as its whole move, "queued → taken (for Worker 3)" (reportLines.mjs `takenForOf`);
    // no other line of the board's names a builder, whatever words it repeats.
    if (found[1] === 'server') add(takenForOf(line))
    else if (isTook(line)) add(found[1])
  }
  return names
}

/** The names a QA task is never given to (its `Not by`, names joined with ", "); [] for none. */
export const notByOf = item => String(valueOf(item, 'Not by') ?? '').split(/\s*,\s*/).map(one => one.trim()).filter(Boolean)

/**
 * Whether the checked step's standard judges art against a reference: it names a kind with a reference picture or a target
 * score ("<kind> · <reference picture> · target <score>"); "none (...)" and no standard do not.
 */
function judgesAgainstReference(checked) {
  const standard = standardOf(checked)
  if (standard === null || /^none\b/i.test(standard)) return false
  const [, picture = '', target = ''] = standard.split(/\s*·\s*/).map(part => part.trim())
  return /^target\s+\S/i.test(target) || /^target\s+\S/i.test(picture) || (picture !== '' && !/^target\b/i.test(picture))
}

/**
 * The model and effort of a QA task, as the work tool writes them ("<family>: <why>"): Opus, high when the checked step's
 * standard judges art against a reference or the checked step runs on Opus; else Sonnet, medium.
 */
export function qaModelEffort(checked) {
  const why = judgesAgainstReference(checked) ? 'judges art against its reference' : modelOf(checked).family === 'opus' ? 'checks an Opus step' : null
  return why === null
    ? { model: 'sonnet: a check of routine work', effort: 'medium: a check of routine work' }
    : { model: `opus: ${why}`, effort: `high: ${why}` }
}

/** When the task was made (item.mjs): for the callers that ask it of a QA task. */
export { madeAtMs }

/**
 * Where a QA task stands, for the step in review it checks (the page's state cell, the board's health lines): `{ kind, since,
 * qa, who }`. Worked on (in progress): kind 'working', since it was taken, `who` its worker; else (refined, given, taken)
 * kind 'queued', since it was made, `who` the worker it was given to or null. Done and dropped tasks stand for nothing.
 */
export function qaStandOf(qa) {
  const state = valueOf(qa, 'State')
  if (CLOSED.includes(state)) return null
  const id = valueOf(qa, 'Id')
  if (state === 'in progress') return { kind: 'working', since: sinceMs(valueOf(qa, 'Since')), qa: id, who: valueOf(qa, 'Owner') }
  return { kind: 'queued', since: madeAtMs(qa), qa: id, who: valueOf(qa, 'Owner') }
}

/** Names once each, in order, whatever the letters (a chat's name is the same in any case). */
const uniqueNames = names => names.reduce((all, name) => (all.some(one => one.toLowerCase() === name.toLowerCase()) ? all : [...all, name]), [])

/**
 * The steps of the fix chain of the step `stepId`, each once, nearest first: the fixes made of it (`Fix of`), the fixes of
 * those, and so on, whatever their state (a dropped fix was built on too); a loop or a long chain ends it. `items` is the store's
 * items by id.
 */
export function fixChainOf(stepId, items) {
  const found = []
  const seen = new Set([stepId])
  const queue = [stepId]
  for (let at = 0; at < queue.length && queue.length < 60; at += 1) {
    for (const fix of fixesOf(queue[at], items)) {
      const id = valueOf(fix, 'Id')
      if (seen.has(id)) continue
      seen.add(id)
      queue.push(id)
      found.push(fix)
    }
  }
  return found
}

/** Every chat that built the step or a step of its fix chain (`fixChainOf`): their builders, each once, the step's first. */
export const buildersWithFixes = (step, items) => uniqueNames([...buildersOf(step), ...fixChainOf(valueOf(step, 'Id'), items).flatMap(buildersOf)])

/** A step id in a report's words. */
const STEP_ID = /\bB\d+\b/g

/**
 * B1299 (B1286 reported "No change: B1279 built all of this"; its check went to B1279's builder): the chats that built the
 * steps a no-change report names, for the step and each step of its fix chain whose newest report says no change (check.mjs
 * `noChangeOf`, its reason before the report's "Details:"). Each named step counts with its own fix chain (`buildersWithFixes`);
 * one level only (a named step's own no-change reason is not followed); the step itself, the reporting step and an id not in
 * the store are skipped. A report with a change, or a reason that names no step, adds no one.
 */
export function namedBuildersOf(step, items) {
  const stepId = valueOf(step, 'Id')
  const names = []
  for (const one of [step, ...fixChainOf(stepId, items)]) {
    const reason = noChangeOf((newestReportOf(one)?.result ?? '').split(/\s+Details:/)[0])?.reason ?? null
    if (reason === null) continue
    for (const id of new Set(reason.match(STEP_ID) ?? [])) {
      const named = id === stepId || id === valueOf(one, 'Id') ? undefined : items?.get(id)
      if (named !== undefined) names.push(...buildersWithFixes(named, items))
    }
  }
  return uniqueNames(names)
}

/**
 * The builders a QA task of `step` bars: those of the step and of its fix chain (`buildersWithFixes`), then those of the
 * steps their no-change reports name (`namedBuildersOf`). The one list the task's stored `Not by` and `barredFrom` read.
 */
export const checkBarredOf = (step, items) => uniqueNames([...buildersWithFixes(step, items), ...namedBuildersOf(step, items)])

/**
 * The chats a QA task is never given to nor filed by: its stored `Not by` (the builders of the checked step when it was
 * made) joined with the builders of that step and of every step of its fix chain as they are now, so a chat that took the
 * step or one of its fixes later is barred too, and (B1299) the builders of the steps a no-change report of those names
 * (`checkBarredOf`). `items` is the store's items by id.
 */
export function barredFrom(qa, items) {
  const checked = items?.get(valueOf(qa, 'Checks'))
  return uniqueNames([...notByOf(qa), ...(checked === undefined ? [] : checkBarredOf(checked, items))])
}

/**
 * Why the step a QA task checks is in review but not waiting for a result check (the person's answer to an ask point, an open
 * fix, a check that passed): the task's check is not due; null while it is due, or when the step is not in review (its own words
 * in the callers). `now` is the clock for resultCheck.mjs `reviewWaitOf`.
 */
export function notDueWhy(step, items, now = null) {
  if (valueOf(step, 'State') !== 'review') return null
  const wait = reviewWaitOf(step, items, null, now)
  return wait?.kind === 'check' ? null : wait === null ? 'waits for no result check' : `${wait.text}, not for a check`
}
