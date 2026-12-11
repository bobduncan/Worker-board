// Redesign Part 2 (2026-10-24 spec, "The board hands out all work"; plan 2026-10-25): one ordered list of the tasks
// that are ready, and the board gives the first suitable one to a worker the moment it reports idle (principle 1: code
// before chat). This is the pure part: the list (`readyList`), who gets what (`match`) and when the board asks for a
// worker (`workerStart`). Since T8.5 step 6 the give itself is the hand-over's one decision at the worker's turn end
// (handover.mjs `decide`, which calls `match` for that one worker); the take-back and stuck clocks are gone. The code
// says "step"; the person reads "task".

import { heardTimeOf } from '../chatReport.mjs'
import { chatEffort, effortOf, familyOf, modelOf } from './effort.mjs'
import { UNDER_WAY, overlapIn, readyHold } from './guards.mjs'
import { putDownOf } from './holderTimers.mjs'
import { isFix, sinceMs, valueOf } from './item.mjs'
import { barredFrom, isQaTask, notDueWhy } from './qaTask.mjs'
import { isReturned, lineBuilderOf } from './goliveLine.mjs'
import { givenToOf, moveOf, ownWordsOf } from './reportLines.mjs'
import { isRemovalOpen, markOf, mayGet, takesNothing } from './leaving.mjs'
import { isCheckFix, isSendBackLine } from './resultCheck.mjs'

/**
 * The settings' defaults (config.mjs): minutes a follow-up is kept for its worker (0: a preference only, the review of
 * 2026-10-25: the builder is mostly busy again by then); 5 workers at most (B-max, the person, 2026-10-28: "default is 5").
 */
export const HAND_OUT_DEFAULTS = Object.freeze({ followUpMinutes: 0, maxWorkers: 5, handOutBeyondFocus: false })
/** How long a worker the board asked the main chat to start counts as on its way (it has not reported yet). */
export const START_WAIT_MS = 10 * 60_000

const kindOf = item => valueOf(item, 'Kind') ?? 'step'
const stateOf = item => valueOf(item, 'State')
const idOf = item => valueOf(item, 'Id')
const byId = (a, b) => String(a).localeCompare(String(b), 'en', { numeric: true })
/** A chat's name as written, without the list's prefix. */
const bare = (name, prefix = '') => {
  const words = String(name ?? '').trim()
  return (prefix !== '' && words.toLowerCase().startsWith(prefix.toLowerCase()) ? words.slice(prefix.length) : words).trim()
}
/** A chat's name for comparing: without the prefix, in lower case. */
const plain = (name, prefix = '') => bare(name, prefix).toLowerCase()

const HISTORY_AT = /^-\s+(\d{4}-\d{2}-\d{2} \d{2}:\d{2}(?::\d{2})?)\s/
/**
 * The board's sync check took a Blocked by off (api.mjs `blockOn`): the ids it named still count for the follow-up. B1715 (entry 23):
 * from the start of the line's words (reportLines.mjs `ownWordsOf`), by any writer (a chat's own unblock, the board's at a take or its
 * sync check), never the words quoted in a checkpoint, a plan or a why. Failing would look like: a quote names one more step this one
 * follows, so it is kept for that step's worker; or a real unblock's step no longer counts.
 */
const UNBLOCKED = /^no longer (?:blocked by|waits for:) ([^(]*)/
const historyOf = item => item.sections?.get('History') ?? []
const idsIn = words => String(words ?? '').match(/\bB\d+\b/g) ?? []

/**
 * When the step was last finished by its worker: its newest History move to review or to done; NaN when none says. B1714 (entry 4 of
 * logs/b1642-other-patterns.md, an eleventh reader of a report): a move is the line's own words (reportLines.mjs `moveOf`), never a
 * checkpoint "... → review" on a blocker in review or done. Failing would look like: a follow-up kept for its worker too long or again
 * (with `followUpMinutes` above 0), or another of several blockers counted as the newest.
 */
function finishedAt(item) {
  const found = historyOf(item).filter(line => ['review', 'done'].includes(moveOf(line)?.to)).at(-1)
  return found === undefined ? Number.NaN : sinceMs(found.match(HISTORY_AT)?.[1])
}

/**
 * Who a step is a follow-up of, and until when: `{ worker, until, at }`, or null. A step named in its `Blocked by` or
 * `Waits for` (or one the board's sync check took off them since) that is in review or done now, with an Owner, whose
 * last move to review or done is less than `followUpMs` ago: the newest such. Or the step its `Fix of` names (its
 * Owner, the builder), counted from the fix's first History line. `followUpMs` 0: none (Infinity: any time ago).
 */
export function followUpOf(item, items, { now, followUpMs, prefix = '' }) {
  if (!(followUpMs > 0)) return null
  const named = new Set([...idsIn(valueOf(item, 'Blocked by')), ...idsIn(valueOf(item, 'Waits for'))])
  for (const line of historyOf(item)) for (const id of idsIn(ownWordsOf(line, UNBLOCKED)?.[1])) named.add(id)
  const found = []
  for (const id of named) {
    const other = items.get(id)
    if (other === undefined || !['review', 'done'].includes(stateOf(other)) || valueOf(other, 'Owner') === null) continue
    const at = finishedAt(other)
    if (Number.isFinite(at) && now - at < followUpMs) found.push({ worker: bare(valueOf(other, 'Owner'), prefix), until: at + followUpMs, at })
  }
  const origin = valueOf(item, 'Fix of') === null ? undefined : items.get(valueOf(item, 'Fix of'))
  if (origin !== undefined && valueOf(origin, 'Owner') !== null) {
    const made = sinceMs(historyOf(item).map(line => line.match(HISTORY_AT)?.[1]).find(Boolean) ?? valueOf(item, 'Since'))
    if (Number.isFinite(made) && now - made < followUpMs) found.push({ worker: bare(valueOf(origin, 'Owner'), prefix), until: made + followUpMs, at: made })
  }
  return found.sort((a, b) => b.at - a.at)[0] ?? null
}

/** The ready list's rank of a task of the backup focus: after the focus goal's (1), before the rest (2). */
export const BACKUP_RANK = 1.5

/** The Backlog tab's blocks (2026-10-25): why a refined task outside the focus goal waits, until the person adds it. */
export const CHOICE_WHY = 'outside the focus goal: waits until you add it to the queue or switch the focus'

/**
 * When the person added a step to the queue (its `Queued by: person, <stamp>`, the work API's `add-to-queue`), in ms;
 * NaN when it was not added (or the stamp cannot be read).
 */
export function addedAt(item) {
  const found = String(valueOf(item, 'Queued by') ?? '').match(/^person,\s*(\d{4}-\d{2}-\d{2} \d{2}:\d{2}(?::\d{2})?)$/)
  return found === null ? Number.NaN : sinceMs(found[1])
}
/** The stamp of the person's add to the queue, as written (its whole value when it has none), or null when not added. */
function addedStamp(item) {
  const value = valueOf(item, 'Queued by')
  return value === null ? null : value.replace(/^person,?\s*/, '').trim() || value
}

/** A step and the steps it fixes, down its fix chain (`Fix of`), itself first; a chain that loops stops at the repeat. */
function fixChain(item, items) {
  const chain = []
  for (let one = item; one !== undefined && !chain.includes(one); one = valueOf(one, 'Fix of') === null ? undefined : items.get(valueOf(one, 'Fix of'))) chain.push(one)
  return chain
}

/**
 * T9.1.1: why a QA task has nothing to check now, in one line; null for any other task. The step it checks is not in review, or
 * it is but waits for something else than a result check (the person's answer to an ask point, an open fix): the check
 * the task would make is not due. (The repair `unchecked` drops such a task nobody took.)
 */
function staleQaWhy(item, items, now) {
  if (!isQaTask(item)) return null
  const checks = valueOf(item, 'Checks')
  const step = items.get(checks)
  if (step === undefined) return `${checks} is not in the store: nothing to check`
  if (stateOf(step) !== 'review') return `${checks} is ${stateOf(step)}, not in review: nothing to check`
  const notDue = notDueWhy(step, items, now)
  return notDue === null ? null : `${checks} ${notDue}: nothing to check`
}

/**
 * The ready list: `{ ready, held }`. Every step in state refined; ready when nothing holds it (guards.mjs `readyHold`),
 * its kind's standard does not hold it (`standardHold(item)`, a why or null) and its routing record does not
 * (`routingHeld`, ids); else held, `{ id, why }` in one line. `ready` in the board's order: a Quality Assurance task first
 * (rank -1, T9.1.1: the person, 2026-10-27, "checks go before new steps"), then a fix (rank 0), then a
 * task of the focus goal (1), then a task of the backup focus (1.5: `backup` and the goals under it, `backupGoals`; the person,
 * 2026-11-24, "i prefer to pick up fix items from the backlog before focusing on the backup focus"), then the rest (2): the tasks the person added to the queue (`added`, its stamp) in the
 * order they were added, then the others by id; ranks -1, -0.5 (F74: nearly finished work, a step put down while it waited or a fix round of
 * a built step, NEARLY_RANK), 0, 1 and 1.5 each by id. With the worker it is kept for (`keptFor`: its
 * pin, else, with `followUpMs` above 0, the worker it is a follow-up of, until `keptUntil`), its pin (`pinned`), and
 * (`followUpMs` 0, the default: a preference only) the worker it goes to when that one is idle at the give (`prefers`).
 * A task of rank 2 neither pinned nor added is held for the person's choice (`choice: true`, CHOICE_WHY) unless
 * `beyondFocus`.
 * A QA task (qaTask.mjs) is never held for the person's pick (the step it checks was started already), is a follow-up of
 * nobody, and carries `notBy`, the chats it is never given to (its stored `Not by` joined with the builders of the step it
 * checks and of its fix chain now: qaTask.mjs `barredFrom`). It is held, saying so, while the step it checks is not in review
 * (the person marked it done, dropped it: no worker checks a closed step) or waits for something else than a result check (the
 * person's answer to an ask point, an open fix); the supervisor's repair `unchecked` drops the task.
 * Which steps go out by themselves (B691, B694, B697; the one place that states it): the focus is the goal `focus` and the
 * goals under it (`focusGoals`): a step of one is the focus's, rank 1. A fix goes out as its root does (its chain,
 * `fixChain`): it is the focus's when any step down its chain belongs to the focus, and picked when any step down its chain
 * was added to the queue or pinned by the person and is not dropped. A dropped step's pick does not count: it has nothing
 * left to make pass, so its fix waits like an unpicked step. Only a step of an unrelated goal that nobody picked waits
 * for "Add to queue" (CHOICE_WHY).
 */
export function readyList(items, { now, focus = null, focusGoals = [], backup = null, backupGoals = [], followUpMs = HAND_OUT_DEFAULTS.followUpMinutes * 60_000, standardHold = null, routingHeld = new Set(), prefix = '', beyondFocus = true }) {
  const ready = []
  const held = []
  const ctx = { store: { items } }
  const inFocus = new Set([...(focus === null ? [] : [focus]), ...focusGoals])
  const inBackup = new Set([...(backup === null ? [] : [backup]), ...backupGoals].filter(one => !inFocus.has(one)))
  const steps = [...items.values()].filter(item => kindOf(item) === 'step' && stateOf(item) === 'refined' && typeof idOf(item) === 'string')
  for (const item of steps.sort((a, b) => byId(idOf(a), idOf(b)))) {
    const id = idOf(item)
    const why = staleQaWhy(item, items, now) ?? readyHold(item, ctx) ?? standardHold?.(item) ?? (routingHeld.has(id) ? 'held by its routing record' : null)
    if (why !== null) {
      held.push({ id, why })
      continue
    }
    // B1160 part 2 (chat 1, the live G95 case: nine unit steps 'Ready for a worker (9)' with three workers free, none handed out: their
    // Touches overlap B1149, under way): a step whose Touches overlap a step given or under way waits, and says so; it is not ready.
    const overlap = overlapIn(items, item, COUNTS_FOR_TOUCHES)
    if (overlap !== null) {
      // F5 review 12: the words say where that step stands: given, waiting on the person, or under way.
      held.push({ id, why: `waits: same files as ${overlap.id}, ${overlap.state === 'queued' ? 'given' : overlap.state === 'waiting on you' ? 'which waits for you' : overlap.state === 'put down' ? 'put down (nearly finished: it comes first)' : overlap.state === 'returned' ? 'returned by the go-live line (nearly finished: it comes first)' : overlap.state === 'in line' ? 'in the go-live line' : 'under way'}`, overlap: overlap.id })
      continue
    }
    const pinned = valueOf(item, 'Pinned') === null ? null : bare(valueOf(item, 'Pinned'), prefix)
    const isKept = followUpMs > 0
    const isQa = isQaTask(item)
    const follow = pinned === null && !isQa ? followUpOf(item, items, { now, followUpMs: isKept ? followUpMs : Infinity, prefix }) : null
    const chain = fixChain(item, items)
    // P3 (the go-live line, 2026-11-28): a step the line gave back is nearly finished work: first of all (finishing beats starting),
    // to its builder when that one is free (a preference, never a wait), else to the next free worker.
    const returned = !isQa && isReturned(item)
    const lineBuilder = returned ? lineBuilderOf(item) : null
    const base = isQa ? -1 : isFix(item) ? 0 : chain.some(one => inFocus.has(valueOf(one, 'Goal'))) ? 1 : chain.some(one => inBackup.has(valueOf(one, 'Goal'))) ? BACKUP_RANK : 2
    const added = addedStamp(item)
    // B691: a fix goes out as its root does: the person's pick (added or pinned) of any step down its chain is its own.
    // A dropped root has nothing left to make pass: its pick does not carry the fix.
    const picked = chain.some(one => stateOf(one) !== 'dropped' && (addedStamp(one) !== null || valueOf(one, 'Pinned') !== null))
    // 2026-10-25, the controller in the person's place (principle 8): a task that is no fix, not of the focus goal and
    // not pinned waits for the person's pick, unless the settings' `handOutBeyondFocus` is true. The whole backlog is
    // not the board's to start. The Backlog tab's blocks: the person picks it with "Add to queue" (`Queued by`).
    if (base === 2 && !returned && pinned === null && !picked && !beyondFocus) {
      held.push({ id, why: CHOICE_WHY, choice: true })
      continue
    }
    // F74 (the person, 2026-11-26: "give priority to work that's almost completed"; 2026-11-27: "Yes, simplify"): after the pick rule, nearly
    // finished work goes before the board's repairs: a step put down while it waited (holderTimers.mjs `putDownOf`), or a fix round of a built
    // step (`isNearlyFinished`). A put-down step prefers its builder when that one is idle at the give, else the first idle worker: never kept.
    const putDown = putDownOf(item)
    const rank = returned ? RETURNED_RANK : base >= 0 && (putDown !== null || isNearlyFinished(item, items)) ? NEARLY_RANK : base
    const builder = lineBuilder !== null ? bare(lineBuilder, prefix) : putDown === null || putDown.builder === '' ? null : bare(putDown.builder, prefix)
    ready.push({ id, rank, keptFor: pinned ?? (isKept && putDown === null ? follow?.worker ?? null : null), keptUntil: isKept && putDown === null ? follow?.until ?? null : null, pinned, prefers: builder ?? (isKept ? null : follow?.worker ?? null), ...(added === null ? {} : { added }), ...(isQa ? { notBy: barredFrom(item, items) } : {}) })
  }
  // Within rank 2 the person's additions come first, in the order they were added (one without a readable stamp last of them).
  const addedOrder = one => (one.rank !== 2 || one.added === undefined ? Infinity : Number.isFinite(addedAt(items.get(one.id))) ? addedAt(items.get(one.id)) : Number.MAX_SAFE_INTEGER)
  return { ready: ready.sort((a, b) => a.rank - b.rank || addedOrder(a) - addedOrder(b) || byId(a.id, b.id)), held }
}

/** P3: the rank of a step the go-live line returned: first of all, before a QA task (-1), the nearly finished band (-0.5) and a fix (0). */
export const RETURNED_RANK = -2
/** F74: the band of nearly finished work: after the checks of finished work (-1), before the board's repairs (0). */
export const NEARLY_RANK = -0.5
/**
 * F74: a fix ROUND of a built step is nearly finished work: `Fix of` a root in review or done whose History says the result check failed and made
 * this fix (api.mjs `checked`), or that the person sent it back for this next try (`acceptAnswer`). A next try of a step never built, or of a
 * dropped root, is new work and ranks as its chain does (chat 1's review of 2026-11-27). B1715 (entry 22): the root's failed result check
 * by its whole line, as resultCheck.mjs reads the fix it made (`failedFixesOf`, B1727's strict form), and the fix's Send back line by its
 * own first words (`isSendBackLine`); never those words quoted in a checkpoint, a hold or inside a checker's score. Failing would look
 * like: a quote ranks a fix as nearly finished (before the board's repairs); or a real fix round ranks as new work.
 */
export const isNearlyFinished = (item, items) => {
  const rootId = String(valueOf(item, 'Fix of') ?? '').match(/\bB\d+\b/)?.[0] ?? null
  const root = rootId === null ? undefined : items.get(rootId)
  if (root === undefined || !['review', 'done'].includes(stateOf(root))) return false
  // The person's Send back writes its words on the FIX (api.mjs `acceptAnswer`: "made by your Send back in Q<n>"), the check's on the root.
  // B1619: the check's half is the one rule resultCheck.mjs `isCheckFix` (leaving.mjs reads it without the Send back).
  return isCheckFix(item, items) || historyOf(item).some(isSendBackLine)
}

/**
 * The History line of the board's give (api.mjs `give`: "refined → queued (given by the board to <chat>)"). B1715 (entries 16 and 29):
 * the board's whole move (reportLines.mjs `givenToOf`, B1727), never the words quoted in a checkpoint or another line of the board's;
 * a move to queued as the line's own words (`moveOf`). Failing would look like: a quote after an old placement reads as the board's give
 * (an old queue never put back on the list), or after a give as its newest move to queued (`strandedGives`), and counts one give more
 * (an envelope tied to a give that never was); or a real give not seen.
 */
const isGiveLine = line => givenToOf(line) !== null
/** B1703: how many times the board gave this step (its give lines): a number unique per give, which ties an envelope to its give. */
export const giveCountOf = item => (item === undefined || item === null ? 0 : historyOf(item).filter(isGiveLine).length)
const isQueuedLine = line => moveOf(line)?.to === 'queued'

/**
 * A History line that placed a step with a worker before the redesign: Main's or the person's queue and requeue, a
 * queue kept until the refine, the board's queue of an incident fix, a result check's fix, the sync check's requeue.
 */
const PLACED_LINE = /^-\s+\S+ \S+ [^:]+: (?:queued for |requeued for |queued by the board for )/

/** A queued step whose newest placement is one of before the redesign, not the board's give. */
export function isPlacedBefore(item) {
  if (stateOf(item) !== 'queued') return false
  const last = historyOf(item).findLast(line => PLACED_LINE.test(line) || isGiveLine(line))
  return last !== undefined && !isGiveLine(last)
}

/**
 * Redesign Part 2, at rollout (plan Question 2): the tasks queued before the board handed out all work: every step
 * queued whose newest placement is such a line, not the board's give, and every step that keeps a queue asked before its
 * refine (`Queue when refined`). `[{ id }]` by id; the board puts them back on the list once (api.mjs `retire-queue`), so
 * it finds none after. A queued step with neither line (one the backlog's migration made queued) is left as it is.
 */
export function oldQueued(items) {
  return [...items.values()].filter(item => kindOf(item) === 'step' && typeof idOf(item) === 'string' && (
    isPlacedBefore(item)
    || (valueOf(item, 'Queue when refined') !== null && !['done', 'dropped'].includes(stateOf(item)))))
    .map(item => ({ id: idOf(item) }))
    .sort((a, b) => byId(a.id, b.id))
}

/** The states in which a step holds its worker for the hand-out: given (queued) or under way. */
const HOLDS_WORKER = ['queued', 'taken', 'in progress']
/** A step given (queued) or under way: its Touches count against a task to give. */
// P3: a step in the go-live line still holds its files until it is live: a second step on them would come back with a merge conflict.
const COUNTS_FOR_TOUCHES = ['queued', ...UNDER_WAY, 'in line']
const holdsOf = (items, name, prefix) => [...items.values()].some(item => kindOf(item) === 'step' && HOLDS_WORKER.includes(stateOf(item))
  && plain(valueOf(item, 'Owner'), prefix) === plain(name, prefix))
const isWorkerLane = lane => lane.isMain !== true && lane.isLeftover !== true

/** The outbox's command of a hand-over envelope (handover.mjs `HANDOVER_COMMAND`; kept here because handover.mjs imports this file). */
const ENVELOPE_COMMAND = 'handover'

/**
 * Fix 0.31.0: whether an outbox message is a hand-over envelope with a task that is still in flight: waiting or taken, no
 * outcome, and the net not fired for it (handover.mjs `decide` takes the task of one the net fired for back itself, again at each
 * pass while it is still queued: B1703).
 */
export const isEnvelopeInFlight = message => message?.command === ENVELOPE_COMMAND && typeof message.step === 'string' && ['waiting', 'taken'].includes(message.state)
  && (message.outcome ?? null) === null && message.netAt === undefined

/** Whether a lane's Workers mod is a known version ("0.31.0"); a lane the board has heard no version of (null) is unknown. */
const isKnownMod = mod => typeof mod === 'string' && /^\d+(?:\.\d+)*$/.test(mod)

/**
 * T8.5 step 6: the tasks the board gave that no hand-over will ever carry on (principle 2: nothing waits for ever), back
 * on the list: `[{ id, chat, why }]`. A step queued by the board's give (its newest move to queued is the give) whose Owner
 * is a worker of the list not on the sequence (the setting turned to "timers", its mod older than the sequence's) goes
 * back at once; one whose Owner is no worker of the list (dropped from the app's list, gone) goes back `waitMs` after the
 * give (the list may lose a chat for a while). A worker on the sequence is its hand-over's (its net). A board that reads
 * no worker at all (the app's list of chats could not be read) takes nothing back.
 * Fix 0.31.0 (the double give after a lazy clear, 2026-11-04): two things hold a step on a worker that is off the sequence, each
 * for `waitMs` after the give at most: a hand-over envelope of that step to that worker still in flight (`sent`, the outbox:
 * waiting or taken, no outcome: its decision, not this pass, ends it), and a Workers mod the board has no version of yet (null:
 * a worker just after its clear, whose one call of that moment said none) - unknown is not "off the sequence". Only a KNOWN
 * mod older than the hand-over's, or the setting "timers", takes the give back at once.
 */
export function strandedGives({ items, lanes = [], now, waitMs, prefix = '', sent = [] }) {
  const backs = []
  const workers = lanes.filter(isWorkerLane)
  if (workers.length === 0) return backs
  const inFlight = sent.filter(isEnvelopeInFlight)
  const queued = [...items.values()].filter(item => kindOf(item) === 'step' && stateOf(item) === 'queued' && valueOf(item, 'Owner') !== null
    && isGiveLine(historyOf(item).findLast(isQueuedLine) ?? ''))
  for (const item of queued.sort((a, b) => byId(idOf(a), idOf(b)))) {
    const owner = bare(valueOf(item, 'Owner'), prefix)
    const lane = workers.find(one => plain(one.name, prefix) === plain(owner, prefix))
    if (lane?.onSequence === true) continue
    const givenAt = sinceMs(valueOf(item, 'Since'))
    if (lane !== undefined) {
      // Held for the net's time only: after it the old rule stands (an envelope no mod answers, a mod never heard).
      const isHeld = Number.isFinite(givenAt) && now - givenAt < waitMs
      if (isHeld && (!isKnownMod(lane.mod) || inFlight.some(one => one.step === idOf(item) && plain(one.to, prefix) === plain(owner, prefix)))) continue
      backs.push({ id: idOf(item), chat: lane.name, why: `${lane.name} is not on the hand-over` })
      continue
    }
    if (Number.isFinite(givenAt) && now - givenAt >= waitMs) backs.push({ id: idOf(item), chat: owner, why: `${owner} is no worker of the list` })
  }
  return backs
}

/**
 * The workers that get a task now (principle 3: only what a chat told the board): a worker lane (not the main chat, not
 * a leftover) whose chat reports (`lane.report`, the Workers mod's own word), idle and free (or, B567, named in
 * `restFree`: it rests while its task waits on the person), running, holding no step given or under way, not in `stuck`
 * (the reconciler's: a worker its failed report check was handed back to).
 * Free by the board's older reading of a chat, unknown, off, suspended or busy: none. The one idle longest first, then
 * by name. T13 part 3: an asleep one (its process ended after it said idle: state.mjs `asleep`) is free too: its task's
 * line wakes it (the board's start word beside it, deliver.mjs `sendOnce`).
 */
export function idleWorkers(lanes, { items, prefix = '', restFree = [], stuck = new Set(), leaving = null }) {
  // T13 part 3: or asleep after its session ended (a routine chat ends it after its idle turn).
  return lanes.filter(lane => isWorkerLane(lane) && lane.report !== null && lane.report !== undefined && (lane.report.state === 'idle' || (lane.asleep === true && lane.report.state === 'ended'))
    && (lane.state === 'free' || restFree.includes(lane.name)) && (lane.isRunning === true || lane.asleep === true)
    && !stuck.has(lane.name) && !holdsOf(items, lane.name, prefix)
    // B1619: a worker that leaves (its mark, or its removal under way) takes nothing new: never the idle worker that stops a start, never "free".
    && !takesNothing(lane, leaving, prefix))
    .sort((a, b) => (a.report.since ?? 0) - (b.report.since ?? 0) || byId(a.name, b.name))
}

/**
 * T9.1.1: whether a ready entry is never given to this worker: a Quality Assurance task (its `notBy`, joined with the builders of
 * the step it checks and of its fix chain as the store has them now: `barredFrom`) to a chat that built the step, whatever the
 * list's prefix and the letters of the name.
 */
export const isBarred = (one, worker, prefix = '', items = null) => {
  const task = items?.get(one.id)
  const names = [...(one.notBy ?? []), ...(task !== undefined && isQaTask(task) ? barredFrom(task, items) : [])]
  return names.some(name => plain(name, prefix) === plain(worker.name, prefix))
}

/**
 * B1619: whether a ready entry may go to this worker as far as its leave goes: a worker that is not marked and whose removal is not under
 * way may get anything; else only what leaving.mjs `mayGet` allows (its last step back, a fix round of it), nothing once its removal is open.
 */
export const leaverMay = (one, worker, { items, prefix = '', leaving = null }) => {
  const mark = markOf(leaving, worker?.name, prefix)
  const removalOpen = isRemovalOpen(worker)
  return (mark === null && !removalOpen) || mayGet(mark, items?.get(one.id), items, { prefix, removalOpen })
}

/**
 * Who gets what now: `[{ id, chat, why }]`, each worker and each task at most once. First each kept task (its pin, its
 * follow-up) to its worker when that worker is idle; a kept task whose worker is not idle waits. Then the rest in the
 * list's order, each to the worker it prefers (a follow-up's builder) when that one is idle, else to an idle worker
 * already on its model family, else to the first idle one. A task whose Touches overlap a step given or under way, or
 * one given in this pass, is skipped. T9.1.1: a QA task is never given to a worker in its `notBy`; with only such workers
 * idle it waits for another, and the next task of the list goes on to them. (T8.5 step 6: the hand-over's `decide` calls
 * it for one worker at a time; what it may not offer that worker it leaves out of `ready` itself.)
 */
export function match({ ready = [], idle = [], items, prefix = '', mayTake = () => true, leaving = null }) {
  const scratch = new Map(items)
  // Signals change 4, D.5 (decision 13): running lanes before asleep ones, each in their given order (a stable sort).
  const free = [...idle].sort((a, b) => (a?.isRunning === true ? 0 : 1) - (b?.isRunning === true ? 0 : 1))
  const given = []
  const give = (one, lane, why) => {
    const item = items.get(one.id)
    scratch.set(one.id, { ...item, head: new Map(item.head).set('State', 'queued').set('Owner', lane.name) })
    free.splice(free.indexOf(lane), 1)
    given.push({ id: one.id, chat: lane.name, why })
  }
  const overlaps = one => overlapIn(scratch, items.get(one.id), COUNTS_FOR_TOUCHES) !== null
  // T9.1.1: a QA task is never given to a chat that built the step it checks, pinned or not.
  // B1160 review 1-3: `mayTake(task, worker)`, the caller's own word on whether that worker could be given the task (a peer's bars).
  // B1619 (chat 1's review, finding 87): the one bar for a worker that leaves (leaving.mjs `mayGet`): decide, its peers, stability's minute
  // and every other caller of match share it.
  const may = (one, worker) => !isBarred(one, worker, prefix, items) && mayTake(one, worker) !== false && leaverMay(one, worker, { items, prefix, leaving })
  for (const one of ready.filter(task => task.keptFor !== null && items.has(task.id))) {
    const lane = free.find(worker => plain(worker.name, prefix) === plain(one.keptFor, prefix) && may(one, worker))
    if (lane === undefined || overlaps(one)) continue
    give(one, lane, one.pinned !== null ? `${one.id} is pinned to ${lane.name}` : `${one.id} follows up what ${lane.name} just finished`)
  }
  for (const one of ready.filter(task => task.keptFor === null && items.has(task.id))) {
    if (free.length === 0) break
    if (overlaps(one)) continue
    const family = modelOf(items.get(one.id)).family
    const open = free.filter(worker => may(one, worker))
    const preferred = (one.prefers ?? null) === null ? undefined : open.find(worker => plain(worker.name, prefix) === plain(one.prefers, prefix))
    // B1160 (chat 1's decision 3, 2026-11-11: the app refuses the board's set calls since 22:43): the worker closest to the step's
    // run first, so most hand-overs need no set: already on its model and effort, then on its model, then on its effort.
    const effort = effortOf(items.get(one.id)).level
    const distance = worker => (familyOf(worker.model) === family ? 0 : 2) + (chatEffort(worker) === effort ? 0 : 1)
    const closest = [...open].sort((a, b) => distance(a) - distance(b))[0]
    const onIt = closest !== undefined && familyOf(closest.model) === family ? closest : undefined
    const lane = preferred ?? closest
    if (lane === undefined) continue
    give(one, lane, preferred !== undefined ? `${one.id} follows up what ${lane.name} finished` : `${one.id} is the first ready task${onIt === undefined ? '' : ` for a worker on ${family}`}; ${lane.name} is free`)
  }
  return given
}

/** A start or spawn word of the last START_WAIT_MS that did not fail. */
const isStartOpen = (word, now) => Number.isFinite(word.at) && now - word.at < START_WAIT_MS && !['failed', 'expired', 'dropped'].includes(word.state)
const isSpawnWord = word => word.command === 'spawn' && Number.isFinite(word.reported)
/** How many of a spawn word's new workers have not reported yet, by how many workers had reported when it went (`word.reported`). */
const spawnsLeft = (word, reported) => Math.max(0, (Number(word.count) || 1) - Math.max(0, reported - word.reported))

/**
 * The workers on their way (the review of 2026-10-25: one ready task made two spawns): a worker of the list the main
 * chat was asked to start in the last START_WAIT_MS that has not reported since, and the board's own asks for new
 * workers of that time, each less the workers that reported since it went (its `reported`, how many had then).
 */
function startsPending({ workers, sent = [], now, prefix = '' }) {
  const reported = workers.filter(lane => lane.report != null).length
  let pending = 0
  for (const word of sent) {
    if (!isStartOpen(word, now)) continue
    if (isSpawnWord(word)) pending += spawnsLeft(word, reported)
    if (word.command === 'start') {
      const lane = workers.find(one => plain(one.name, prefix) === plain(word.about, prefix))
      // T13 part 3: an asleep worker's start (its task's line wakes it) is counted as the worker it is already, not twice.
      // F48: answered by a report really heard after the word; a board start moves a kept report's `at`, not its `heardAt`.
      if (lane !== undefined && lane.asleep !== true && !(heardTimeOf(lane.report) > word.at)) pending += 1
    }
  }
  return pending
}

/**
 * Whether the board asks for one more worker now: `{ start: name }` (a worker of the list whose chat is off: first one that may
 * take the first waiting task that counts, then the one off longest), `{ spawn: 1 }` (a new one; B1304: in place of workers it cannot wake only when the wake record's last launch did not fail), or null. `maxWorkers` left out is 5 (B-max); null when it is given as no
 * number (the board starts none),
 * while held (the person pauses, a limit is full), while an idle worker is left after this pass's gives, or when the
 * workers not off are `maxWorkers` already. Only tasks a new worker could take count: ready, kept for nobody (a pinned
 * task waits for its worker only: Review Focus 5), not given in this pass, their Touches overlapping no step given or
 * under way (as `match`); less the workers on their way (`startsPending`).
 * Gap 2 (principle 2: never wait for ever): a ready task pinned to a worker whose chat is off, or unknown for longer than
 * `offAfterMs` by its last report, has that worker started first (`{ start: name, pinned: id }`: a start word, never a
 * spawn; also while another worker is idle), once per START_WAIT_MS, and counted toward `maxWorkers` as any start.
 */
export function workerStart({ ready = [], gives = [], idle = [], lanes = [], maxWorkers = HAND_OUT_DEFAULTS.maxWorkers, isHeld = false, items = new Map(), sent = [], now = Date.now(), prefix = '', refused = [], offAfterMs = Infinity, wakeable = null, leaving = null }) {
  if (!Number.isFinite(maxWorkers) || isHeld) return null
  // B1279 (X205): with the wake record (`wakeable`, wake.mjs `wakeableOf`) the one wake procedure starts the worker (`byWake`), and the
  // hand-out never asks for one it cannot wake (every path failed in its spell) nor counts one it is waking as off (it is on its way).
  const start = wakeable === null ? startFor : args => withWake(startFor(args))
  return start({ ready, gives, idle, lanes, maxWorkers, items, sent, now, prefix, refused, offAfterMs, unwakeable: wakeable?.unwakeable ?? new Set(), waking: wakeable?.waking ?? new Set(), lastLaunch: wakeable?.lastLaunch ?? null, leaving })
}

const withWake = start => (start !== null && typeof start.start === 'string' ? { ...start, byWake: true } : start)

/** The workers' places, the one reading of them: who is off, how many are on their way, how many places are taken, whether `maxWorkers` is reached. */
function placesOf({ lanes, maxWorkers, sent, now, prefix, unwakeable, waking, leaving = null }) {
  const workers = lanes.filter(isWorkerLane)
  // T13 part 3: an asleep worker is no closed one: it counts toward `maxWorkers`, and its task's line or its resume word wakes it.
  const isOff = lane => (lane.state === 'off' || lane.isRunning === false) && lane.asleep !== true
  // B1279: an off worker the wake procedure is waking is on its way, as a start word not yet answered.
  const pending = startsPending({ workers, sent, now, prefix }) + workers.filter(lane => isOff(lane) && waking.has(lane.name)).length
  // The person, 2026-10-25: "ensure the board can't make more than the allowed limit": the workers on their way count
  // toward `maxWorkers` too, so a start word sent before the last one reported never makes one too many. A worker on
  // its way may already show as a lane with no report yet: those and the pending starts are the same chats, counted once.
  // B1304 (chat 1's review 3): an off worker the board cannot wake now still holds its place under `maxWorkers`: it may run again (the app's
  // return, the person opening it as the notice says), and a replacement beside it would then make one too many.
  // Counted apart (chat 1's re-check 1): one with no report of its own is never "the same chat" as a new worker on its way.
  const taken = (others = workers) => {
    // B1619 (chat 1's review, finding 92): an off worker that leaves holds its place too, until it has left: no replacement above the limit.
    const held = others.filter(lane => isOff(lane) && (unwakeable.has(lane.name) || takesNothing(lane, leaving, prefix))).length
    const running = others.filter(lane => !isOff(lane))
    const reporting = running.filter(lane => lane.report != null).length
    return held + reporting + Math.max(running.length - reporting, pending)
  }
  return { workers, isOff, pending, taken, isFull: others => taken(others) >= maxWorkers }
}

/**
 * The ONE rule for a check that no worker may do: `[{ id, checks, workers, limit, needed }]`, each ready check (a QA task, pinned to nobody) that
 * bars every worker the board may use (`isBarred`), while it may start no other: `maxWorkers` is reached and nobody is on the way. A
 * worker counts when it isn't off (busy, asleep or stuck: it may get the check later), or is off and can't be woken (the notice "could
 * not wake ...; open its chat" names it already). One that's off and has no place to start in doesn't count. `needed`: the limit at
 * which the board would start one more worker. (B1619: a worker that leaves, `takesNothing`, is not usable.)
 */
export function nobodyMay({ ready = [], lanes = [], maxWorkers = HAND_OUT_DEFAULTS.maxWorkers, items = new Map(), sent = [], now = Date.now(), prefix = '', wakeable = null, leaving = null }) {
  if (!Number.isFinite(maxWorkers)) return []
  const unwakeable = wakeable?.unwakeable ?? new Set()
  const { workers, isOff, pending, taken, isFull } = placesOf({ lanes, maxWorkers, sent, now, prefix, unwakeable, waking: wakeable?.waking ?? new Set(), leaving })
  if (pending > 0 || !isFull()) return []
  // B1619: a worker that leaves may do no check.
  const usable = workers.filter(lane => (!isOff(lane) || unwakeable.has(lane.name)) && !takesNothing(lane, leaving, prefix))
  if (usable.length === 0) return []
  return ready.filter(one => one.keptFor === null && items.has(one.id) && isQaTask(items.get(one.id)) && usable.every(lane => isBarred(one, lane, prefix, items)))
    .map(one => ({ id: one.id, checks: valueOf(items.get(one.id), 'Checks'), workers: usable.map(lane => bare(lane.name, prefix)), limit: maxWorkers, needed: taken() + 1 }))
}

function startFor({ ready, gives, idle, lanes, maxWorkers, items, sent, now, prefix, refused, offAfterMs, unwakeable, waking, lastLaunch = null, leaving = null }) {
  const handed = new Set(gives.map(one => one.id))
  const scratch = new Map(items)
  for (const one of gives) {
    const item = items.get(one.id)
    if (item !== undefined) scratch.set(one.id, { ...item, head: new Map(item.head).set('State', 'queued') })
  }
  // The recheck: a task the work API refused lately waits for that refusal, not for a worker: it counts for none.
  const refusedIds = new Set(refused.map(one => one.id))
  const { workers, isOff, pending, isFull } = placesOf({ lanes, maxWorkers, sent, now, prefix, unwakeable, waking, leaving })
  const mayWake = lane => !unwakeable.has(lane.name) && !waking.has(lane.name)
  // B1619: a worker that leaves is never started for new work; only for its own kept step (below).
  const mayStart = lane => mayWake(lane) && !takesNothing(lane, leaving, prefix)
  // Chat 1's review, finding 3/4: a leaving worker's own kept step first (it needs no free place); a plain pin never starts a leaving worker.
  const pinnedTo = pinnedStart({ ready, handed, refusedIds, workers: workers.filter(mayWake), scratch, items, sent, now, prefix, offAfterMs, isOff, leaves: lane => takesNothing(lane, leaving, prefix) })
  // B1619 (chat 1's review, finding 92): a leaving worker started for its own kept step holds a place already (placesOf counts it): no isFull.
  if (pinnedTo !== null && pinnedTo.leaving) return { start: pinnedTo.lane.name, pinned: pinnedTo.id }
  if (pinnedTo !== null) return isFull(workers.filter(lane => lane !== pinnedTo.lane)) ? null : { start: pinnedTo.lane.name, pinned: pinnedTo.id }
  const given = new Set(gives.map(one => one.chat))
  // T9.1.1: an idle worker that may take none of the tasks still waiting (it built the step of every QA task left) holds no
  // start back: the task waits for another worker, so one is asked for.
  const waiting = ready.filter(one => one.keptFor === null && !handed.has(one.id) && !refusedIds.has(one.id))
  if (idle.some(lane => !given.has(lane.name) && (waiting.length === 0 || waiting.some(one => !isBarred(one, lane, prefix, items))))) return null
  let givable = 0
  let first = null
  for (const one of ready) {
    if (one.keptFor !== null || handed.has(one.id) || refusedIds.has(one.id)) continue
    const item = items.get(one.id)
    if (item !== undefined && overlapIn(scratch, item, COUNTS_FOR_TOUCHES) !== null) continue
    givable += 1
    first ??= one
    if (item !== undefined) scratch.set(one.id, { ...item, head: new Map(item.head).set('State', 'queued') })
  }
  if (givable <= 0) return null
  const offs = workers.filter(isOff)
  // B1279: off workers that cannot be woken now are named (`passedOver`), so the board's notice "could not wake ...; open its chat"
  // stands for them for as long as the ready work waits (never "nothing waits for it"); B1304 (chat 1's review 2): also while a start
  // or a new worker is on its way, or the workers are full.
  // B1619: never a worker that leaves: no new worker is asked for in its place.
  const passedOver = offs.filter(lane => unwakeable.has(lane.name) && !takesNothing(lane, leaving, prefix)).map(lane => lane.name)
  // B1304 (chat 1's re-check 2): while the new worker asked for in their place is on its way, the notice keeps saying so.
  const reportedNow = workers.filter(lane => lane.report != null).length
  const isReplacing = sent.some(word => isStartOpen(word, now) && isSpawnWord(word) && spawnsLeft(word, reportedNow) > 0)
  const none = passedOver.length === 0 ? null : isReplacing ? { passedOver, replaces: true } : { passedOver }
  if (givable - pending <= 0 || isFull()) return none
  // A worker that may take the first task that waits, before one that's barred from it.
  const off = offs.filter(mayStart).sort((a, b) => isBarred(first, a, prefix, items) - isBarred(first, b, prefix, items) || (a.offSince ?? 0) - (b.offSince ?? 0) || byId(a.name, b.name))[0]
  if (off !== undefined) return { start: off.name }
  if (passedOver.length === 0) return { spawn: 1 }
  // B1304 (B1279's point 2, chat 1's review 1): a new worker in place of the ones it cannot wake only when the last launch did start a
  // chat (wake.mjs `lastLaunchOf`: recent, after the app's return): while launches start nothing it would be one more chat that never
  // runs. Held, the notice says so (`held`); it holds the replacement only, never the plain new worker above.
  return lastLaunch?.verdict === 'failed' ? { passedOver, held: { at: lastLaunch.at } } : { spawn: 1, passedOver, replaces: true }
}

/**
 * Gap 2: `{ lane, id }`, the worker lane a ready pinned task (`id`) waits for whose chat is off (or unknown past `offAfterMs` since its last
 * report) and that the main chat was not asked to start in the last START_WAIT_MS, the first by the list's order; or
 * null. A task given in this pass, refused lately, or whose Touches overlap a step given or under way does not count.
 */
function pinnedStart({ ready, handed, refusedIds, workers, scratch, items, sent, now, prefix, offAfterMs, isOff, leaves = () => false }) {
  const isLongUnknown = lane => lane.state === 'unknown' && Number.isFinite(lane.report?.at) && now - lane.report.at > offAfterMs
  const askedLately = lane => sent.some(word => word.command === 'start' && plain(word.about, prefix) === plain(lane.name, prefix) && Number.isFinite(word.at) && now - word.at < START_WAIT_MS)
  // B1619: the steps kept for a leaving worker first: at the limit an earlier plain pin must not keep it from its own round.
  for (const one of [...ready.filter(entry => entry.leaving === true), ...ready.filter(entry => entry.leaving !== true)]) {
    // B1619: a step kept for a worker that leaves (leaving.mjs `keptForLeaving`) waits for that worker as a pinned one does.
    const to = one.leaving === true ? one.keptFor ?? null : one.pinned ?? null
    if (to === null || handed.has(one.id) || refusedIds.has(one.id)) continue
    const lane = workers.find(worker => plain(worker.name, prefix) === plain(to, prefix))
    if (lane === undefined || !(isOff(lane) || isLongUnknown(lane)) || askedLately(lane) || (one.leaving !== true && leaves(lane))) continue
    const item = items.get(one.id)
    if (item !== undefined && overlapIn(scratch, item, COUNTS_FOR_TOUCHES) !== null) continue
    return { lane, id: one.id, leaving: one.leaving === true }
  }
  return null
}
