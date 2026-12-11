// The supervisor's watch rules (spec 2026-10-24, "What it checks"): report only. The person, 2026-10-24: "its goal is to
// periodically check if, e.g. the board is out of sync, if workers are correctly suspended or not, if the system is
// working like intended". That morning the workers stood still for hours (a cleared worker counted as "unknown" and got
// no next step; three workers stayed "suspended" on a limit stop of days before) and the self-check, which only knows
// its own patterns, did not see it. Each rule here is one such pattern, with its threshold in the settings
// (config.mjs SUPERVISOR_DEFAULTS); what it finds becomes an incident (incidents.mjs), never a repair. A new incident no
// rule caught gets a fix step that adds its rule here, so it is caught for free next time.
//
// A rule is `{ id, kind: 'watch', says, check(view, ctx) }`; `check` reads the view (view.mjs) and answers its findings,
// `{ rule, key, subject, text, evidence }`: `key` names the finding for counting (the same key while it lasts, so one
// incident counts up), `subject` the chat or step it is about, `text` one plain line, `evidence` what it saw. `ctx`
// holds the supervisor's own watch: `seen` (since when it first saw what only counts once it lasts) and `observed`
// (what it sees now; the loop keeps those and forgets the rest). PURE.

import { linkGoneNames, wordLanesOf } from '../../modGone.mjs'
import { PART_WORDS as REBUILD_PART_WORDS, holderWords as heldWords } from '../../rebuildMarks.mjs'
import { COURIER_ALIVE_MS, isCarryWord, isHandSend, plainWhy } from '../../wakeCarry.mjs'
import { SIDE_WORD } from '../../work/sideWord.mjs'
import { RETIRED_WATCH_RULES, givenBackFrom, goOnWaitMs, isGoOnWord, putDownOf } from '../../work/holderTimers.mjs'
import { SUPERVISOR_DEFAULTS } from '../../config.mjs'
import { INCIDENT_EVIDENCE_CHARS, askFiledMs, openBlockersOf, sinceMs, valueOf } from '../../work/item.mjs'
import { boardCheckOf, cameBackAt, doneMoveAt, givenToOf, moveOf, queuedTakeOf, wordsOf as lineWordsOf, writerOf } from '../../work/reportLines.mjs'
import { overlapIn } from '../../work/guards.mjs'
import { GO_WAIT_MOVES_MS, goWaitedMs } from '../../work/goliveLine.mjs'
import { isBarred, leaverMay } from '../../work/handOut.mjs'
import { takesNothing } from '../../work/leaving.mjs'
import { afterPause as afterPauseOf, checkpointOf, heldMs, holdEndOf, isHolding, pauseEndOf as pauseEnd } from '../../work/pause.mjs'
import { isFailedForGood, stoppedChats, whyClosed } from '../../work/outboxSweep.mjs'
import { FIRST_SAYING, chatsByRole, oldModFinding } from '../../oldMods.mjs'
import { EFFORTS, chatEffort, effortOf, effortSaid, familyOf, modelOf } from '../../work/effort.mjs'
import { chainTries, chainWaitOf, noTriedBefore, reviewWaitOf, unblockedOf, waitsForPerson } from '../../work/resultCheck.mjs'
import { madeAtMs, openQaTaskOf, qaStandOf } from '../../work/qaTask.mjs'
import { unaskedStuckEvidence, unaskedStuckOf, unaskedStuckText } from '../../work/unaskedStuck.mjs'
import { isWordingOnly } from '../../work/recapWords.mjs'
import { BAN_WHY_MARK, CLEAR_ONLY_CLOSED_WHY, CLEAR_ONLY_TAKEN_WHY, NET_MS, STATES, UNANSWERED_WHY, clearOutcomesOf, envelopesOf, isQueuedFor } from '../../work/handover.mjs'
import { readingAgeMinutes } from '../../limits.mjs'
import { OTHER_ACCOUNT_TAIL, RESTART_WHY } from '../../ownChat.mjs'
import { BOUNDED_RULES, COUNTS_BY_KEY } from './repair.mjs'
import { BOARD_TRIES } from '../../refineGate.mjs'
import { rebuildHoldOf } from '../../goalGuard.mjs'
import { DEAF_KEEP_MS, deafNotOffMs } from '../../hearing.mjs'
import { isSleep, stallWords } from '../../stallWords.mjs'
import { PART_WORDS, callWaitWords, heldCallWords } from '../../callTrace.mjs'
import { STOP_HANDS_MS, isHandTaken, isTaskStopWord } from '../../hands.mjs'
import { triedWords } from '../../wake.mjs'
import { isRethinkHold, rethinkWords } from '../../work/rethink.mjs'
import { isWordsHold, wordsHoldOf } from '../../work/wordsHold.mjs'
import { isSeenKeyOf, stepRunOf } from '../../testQueue.mjs'
import { WAIT_ON_MINUTES, waitsOnOf } from '../../work/waitsOn.mjs'

const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR
/** How far back a word that expired or failed still counts as undelivered. */
const UNDELIVERED_LOOK_MS = 2 * HOUR
/** The window of each limit: a pause older than its limit's window has outlived any stop of it. */
const WINDOW_MS = { fiveHour: 5 * HOUR, week: 7 * DAY }
const LIMIT_WORDS = { fiveHour: 'the 5-hour limit', week: 'the weekly limit' }
/**
 * Reasons a compaction is skipped by design, not by a fault: a small chat, compaction switched off, or more of the same
 * work following (the Workers mod keeps the history for it on purpose).
 */
const BY_DESIGN = ['it is small enough', 'switched off in the list of chats', 'more of the same work follows']
/** The states in which a step is its Owner's work now, and those of a worker with nothing running. */
const HOLDS = ['taken', 'in progress']

const stateOf = item => valueOf(item, 'State')
const idOf = item => valueOf(item, 'Id')
const byId = (a, b) => String(a).localeCompare(String(b), 'en', { numeric: true })
const pad = n => String(n).padStart(2, '0')
const clockOf = ms => `${pad(new Date(ms).getHours())}:${pad(new Date(ms).getMinutes())}`
const minutes = ms => Math.max(0, Math.floor(ms / MIN))
const plain = (name, prefix = '') => {
  const words = String(name ?? '').trim()
  return (prefix !== '' && words.toLowerCase().startsWith(prefix.toLowerCase()) ? words.slice(prefix.length) : words).trim().toLowerCase()
}
const workersOf = view => view.lanes.filter(lane => !lane.isLeftover && lane.isMain !== true)
/** Signals change 4: every board chat with its `wake` (state.mjs `withWakes`): the lanes, the partner, its helper, the supervisor, the owner. */
const wakeLanesOf = view => [...(view.lanes ?? []).filter(lane => !lane.isLeftover), view.partner, view.helper, view.supervisor, view.owner]
  .filter(lane => typeof lane?.name === 'string')
const stepsOf = view => [...view.items.values()].filter(item => (valueOf(item, 'Kind') ?? 'step') === 'step' && typeof idOf(item) === 'string')
const isFull = view => ['fiveHour', 'week'].some(limit => view.limits?.[limit]?.level === 'full')
/**
 * The person's Pause all, and the resume after it: the chats stop at the person's word and the board hands out nothing
 * (the resume wakes them itself), so the rules about chats that do not run or words that wait say nothing meanwhile.
 */
const isPaused = view => isHolding(view.pause) || view.pause?.state === 'resuming'
/** When the last pause ended (the store's pause record, running again since then); -Infinity for none. */
const pauseEndOf = view => pauseEnd(view.pause)
/** A time something began, counted from the end of the last pause at the earliest: the pause's time does not count. */
const afterPause = (view, since) => afterPauseOf(view.pause, since)
/**
 * B1021 (X148): when the last full limit ended, as the limits' reading names it (`resetAt`: its reset has passed and nothing was
 * read since); -Infinity for none. The board hands out nothing while a limit is full, so that time is no one's wait.
 */
const limitEndOf = view => Math.max(-Infinity, ...['fiveHour', 'week'].map(limit => view.limits?.[limit]?.resetAt).filter(Number.isFinite))

/**
 * How long a thing has lasted: since `since` (what the board's data says), or since the supervisor first saw it (`key`
 * in its watch), whichever is earlier. The key is watched from now on, so a lasting thing is timed across runs. The
 * review: never from before the end of the person's last pause (the chats stood still at the person's word then).
 */
function lasted(view, ctx, key, since = null, { heard = false } = {}) {
  return spanOf(view, watchOf(ctx), key, since, { heard })
}

/** B664: since when the rules' watch first saw a key, with every key asked kept watched (the rules' `ctx`). */
const watchOf = ctx => key => {
  if (!ctx.observed.includes(key)) ctx.observed.push(key)
  return ctx.seen.get(key)
}

/**
 * `lasted`'s span, with `seenOf(key)` the time the key was first seen (undefined: now). B736: `heard` (the rules about a
 * chat that does not run) leaves out the stretches the board heard no chat too (`deafMs`, without the off time in them:
 * B1617, a sleep inside such a stretch is taken off once, by `boardOffMs`).
 */
function spanOf(view, seenOf, key, since = null, { heard = false, floor = -Infinity } = {}) {
  const first = Math.min(Number.isFinite(since) ? since : Infinity, seenOf(key) ?? view.now)
  const from = Math.max(first, pauseEndOf(view), floor)
  return view.now - from - boardOffMs(view, from) - (heard ? deafMs(view, from) : 0)
}

/**
 * X80 (the PC slept 17:06 to 21:08, and a step with ten minutes of work read four hours quiet): how long the board itself
 * did not run between `from` and now, a PC sleep or a board stop. B710: read from the history's gap lines over all of it
 * (`view.gaps`, state.mjs), not guessed from holes in today's window, which a gap that began before it escaped. Without
 * gap lines it is 0, and the wall time counts. B1617: board-deaf counts by it too, and `deafMs` leaves this time to it.
 */
export function boardOffMs(view, from) {
  if (!Number.isFinite(from)) return 0
  return (view.gaps ?? []).reduce((sum, gap) => sum + Math.max(0, Math.min(gap.to, view.now) - Math.max(gap.from, from)), 0)
}

/**
 * B736 (X73, X87: from 21:12 to 21:21 the board heard no chat while every chat worked, and three chats were "not running"
 * for 8 minutes): how long between `from` and now the board heard no chat though chats ran (view.mjs `deaf`, the one that
 * lasts now up to now). A stall or a restart of the board is no chat's fault: the rules about a chat that does not run
 * (working-not-running, handover-held) leave it out, as they leave out `boardOffMs`. B1617: without the board's off time in
 * those stretches, which is `boardOffMs`'s (hearing.mjs `deafNotOffMs`, as waitLine.mjs `heardOf`): each minute goes once.
 */
export function deafMs(view, from) {
  if (!Number.isFinite(from)) return 0
  const spans = (view.deaf ?? []).map(span => (view.deafNow !== null && view.deafNow !== undefined && span.from === view.deafNow.from ? { ...span, to: view.now } : span))
  return deafNotOffMs(spans, view.gaps, from, view.now)
}

/**
 * Signals change 3 (the build brief of 2026-11-01, B): the rules unknown-lane (1) and holder-not-running (4) are retired:
 * the hand-over's two timers act on a stopped holder themselves (one "go on" line, then the give-back, src/work/
 * holderTimers.mjs) and leave History lines instead of incidents. Their open incidents are closed by the board's pass
 * over the incidents (src/work/api.mjs `incidentsFixed`), each with one line.
 */
export { RETIRED_WATCH_RULES }

/**
 * 2. A worker "suspended" after its limit came back: its reset time passed (`isBack`), the app stopped it at the limit
 * and a reading since shows room, or its pause is older than its limit's window. Counted from when it came back.
 */
function staleSuspended(view, ctx) {
  const found = []
  if (isPaused(view)) return found
  for (const lane of workersOf(view).filter(one => one.state === 'suspended' && one.suspended !== null && typeof one.suspended === 'object')) {
    const held = lane.suspended
    const limit = view.limits?.[held.limit] ?? null
    const window = WINDOW_MS[held.limit] ?? null
    const isFull = limit?.level === 'full'
    let why = null
    let since = null
    if (held.isBack === true) {
      why = Number.isFinite(held.until) ? `its reset at ${clockOf(held.until)} has passed` : 'its limit is back'
      since = Number.isFinite(held.until) ? held.until : null
    } else if (Number.isFinite(held.since) && window !== null && view.now - held.since > window) {
      why = `its pause began ${Math.floor((view.now - held.since) / HOUR)} h ago, longer than ${LIMIT_WORDS[held.limit]} lasts`
      since = held.since + window
    // B1725 point 7: the app's stop ends below the stop line (one at or over it keeps the stop), as the state lifts it (limits.mjs pauseLifted).
    } else if (held.by === 'app' && limit !== null && !isFull && Number.isFinite(limit.used) && limit.used < (Number.isFinite(limit.stopAt) ? limit.stopAt : 100) && Number.isFinite(limit.at) && limit.at > (held.since ?? Infinity)) {
      why = `${LIMIT_WORDS[held.limit] ?? held.limit} shows ${Math.round(limit.used)}% used`
    }
    if (why === null || isFull) continue
    const key = `stale-suspended ${lane.name}`
    const ms = lasted(view, ctx, key, afterPause(view, since))
    if (ms <= view.settings.suspendedMinutes * MIN) continue
    found.push({
      rule: 'stale-suspended', key, subject: lane.name,
      text: `${lane.name} suspended for the limit, but ${why}`,
      evidence: `suspended by ${held.by ?? 'not known'} for ${held.limit ?? 'a limit'} since ${Number.isFinite(held.since) ? clockOf(held.since) : 'not known'}; until ${Number.isFinite(held.until) ? clockOf(held.until) : 'not known'}; ${held.limit} ${Number.isFinite(limit?.used) ? `${Math.round(limit.used)}%` : 'not read'}`,
    })
  }
  return found
}

/** The states whose Touches hold a ready task back from the hand-out: given, under way, or in the go-live line (work/handOut.mjs `match`). */
const GIVEN_OR_UNDER_WAY = ['queued', 'taken', 'in progress', 'waiting on you', 'in line']

/**
 * 3. Redesign Part 2 (2026-10-25, its Done when: "a task waits while a worker is free"): a ready task (the view's
 * `ready`, the board's own list) waits while a worker is free in its hand-over (T8.5: its lane's `handover` state FREE,
 * the one decision's own reading), both for longer than `idleMinutes`: the board hands a ready task to such a worker at
 * once, so it failed to. Gap 3: only what the board hands out counts: the list's `ready` (a fix, the focus goal's, a
 * pinned one), never its `held` (a task outside the focus goal waits for the person by design); a kept task (its pin, its
 * follow-up) only while its own worker is free. A task whose Touches overlap one given or under way waits by design; a QA
 * task waits by design while only the chats in its `notBy` (the builders) are free. One finding per free worker (key `ready-while-free <worker>`), its waiting tasks in the text and evidence, never one per task. Not while the
 * person pauses or a limit is full.
 */
/** B1619: the marks of the leaving workers as the view's lanes carry them (state.mjs `lane.leaving`, from the same read of the store). */
const marksOfView = view => ({ marks: workersOf(view).map(lane => lane.leaving ?? null).filter(mark => mark !== null && typeof mark.chat === 'string') })

function readyWhileFree(view, ctx) {
  if (isPaused(view) || isFull(view)) return []
  // T8.5 step 6 (R7 for good, X111, X112): free is the hand-over's own FREE, the one place: nothing in flight, not held, not
  // checking, idle by its mod's report and running. A worker not on the sequence is handed nothing, so it is never free here.
  const free = workersOf(view).filter(lane => lane.onSequence === true && lane.handover?.state === STATES.FREE)
  if (free.length === 0) return []
  // B1619 (chat 1's review, finding 87): a worker that leaves could have been given only what the one rule allows (handOut.mjs `leaverMay`).
  const leaving = marksOfView(view)
  const found = []
  for (const lane of free) {
    const mine = plain(lane.name, view.prefix)
    // The tasks this worker could have been given: not one it is named off (notBy), a kept task only for its own worker, no Touches overlap.
    const waiting = view.ready.filter(one => {
      if (isBarred(one, lane, view.prefix)) return false
      if (!leaverMay(one, lane, { items: view.items, prefix: view.prefix, leaving })) return false
      if ((one.keptFor ?? null) !== null && plain(one.keptFor, view.prefix) !== mine) return false
      const item = view.items.get(one.id)
      return item !== undefined && overlapIn(view.items, item, GIVEN_OR_UNDER_WAY) === null
    })
    if (waiting.length === 0) continue
    const freeSince = Number.isFinite(lane.report?.since) ? lane.report.since : view.since.get(lane.name) ?? view.now
    const key = `ready-while-free ${lane.name}`
    const ms = Math.min(lasted(view, ctx, key), view.now - afterPause(view, freeSince))
    if (ms <= view.settings.idleMinutes * MIN) continue
    const ids = waiting.map(task => task.id)
    found.push({
      rule: 'ready-while-free', key, subject: lane.name,
      text: `${lane.name} free for ${minutes(ms)} min while ${ids.length} ready task${ids.length === 1 ? '' : 's'} wait${ids.length === 1 ? 's' : ''}: ${ids.slice(0, 8).join(', ')}${ids.length > 8 ? ', ...' : ''}`,
      evidence: `waiting tasks: ${ids.slice(0, 8).join(', ')}${ids.length > 8 ? ` (and ${ids.length - 8} more)` : ''}; free by its report: ${lane.name} since ${Number.isFinite(lane.report?.since) ? clockOf(lane.report.since) : 'a time not known'} (its hand-over: ${typeof lane.handover?.why === 'string' && lane.handover.why.includes(BAN_WHY_MARK) ? lane.handover.why : 'free'})`,
    })
  }
  return found
}

/** P3: how long a step may stand "in line" with no item in the go-live line before the rule names it (a line call writes both at once). */
export const LINE_LOST_MINUTES = 5

/**
 * P3 (chat 1's core review, 1): a step "in line" whose go-live line holds no item for it, for longer than LINE_LOST_MINUTES: nothing will
 * ever land it, and nothing gives it back. One finding per step (key `line-lost <step>`), for the main chat: take it out (work line-out)
 * or put it in again. Only on a board that runs the line (its view carries the line).
 */
function lineLost(view, ctx) {
  const line = view.goliveLine
  if (line === null || line === undefined) return []
  const kept = new Set(line.items.map(one => one.step))
  const found = []
  for (const item of stepsOf(view).filter(one => stateOf(one) === 'in line')) {
    const id = valueOf(item, 'Id')
    if (kept.has(id)) continue
    const key = `line-lost ${id}`
    // Counted from when the rule first saw the item missing (a line call writes the step, then its item, a moment later).
    const ms = lasted(view, ctx, key)
    if (ms <= LINE_LOST_MINUTES * MIN) continue
    found.push({
      rule: 'line-lost', key, subject: id,
      text: `${id} is in the go-live line by its state, but the line holds no item for it: nothing will land it. Main: work line-out ${id} (back to its builder first)`,
      evidence: `${id} in line since ${valueOf(item, 'Since') ?? 'a time not known'}; the line holds ${line.items.map(one => one.step).join(', ') || 'nothing'}`,
    })
  }
  return found
}

/**
 * P3 (chat 1's third look, D): the go-live line stopped after its faults in a row (its file's `stopped`): one finding for the board (key
 * `line-stopped board`) for as long as it stays stopped, so its incident stands until the main chat's or the person's line-go.
 */
function lineStopped(view) {
  const stopped = view.goliveLine?.stopped ?? null
  if (stopped === null || typeof stopped?.why !== 'string') return []
  return [{
    rule: 'line-stopped', key: 'line-stopped board', subject: 'board',
    text: `the go-live line stopped ${stopped.reason === 'rollback-failed' ? 'after a failed rollback' : 'after its faults in a row'}: ${stopped.why}. Main: work line-go once it is fixed`,
    evidence: `stopped since ${Number.isFinite(stopped.at) ? clockOf(stopped.at) : 'a time not known'}; ${view.goliveLine.items.length} item(s) wait in it`,
  }]
}

/** B1160 part 2: how long free workers may idle while every waiting step is held back by a Touches overlap before the rule names it. */
export const OVERLAP_IDLE_MINUTES = 30

/**
 * B1160 part 2 (chat 1, the live G95 case of 2026-11-13: nine unit steps showed "Ready for a worker (9)" with three workers free, and
 * none could be handed out: their Touches overlapped B1149, under way): a free worker idles while nothing is ready and every step that
 * would be is held back by an overlap (the ready list's `held` with `overlap`), for longer than OVERLAP_IDLE_MINUTES of running time.
 * One finding for the board (key `overlap-idle board`), the held steps and what they wait on in the text. Not while the person pauses
 * or a limit is full.
 */
function overlapIdle(view, ctx) {
  if (isPaused(view) || isFull(view)) return []
  // B1619: a worker that leaves takes no held new step: it idles by design.
  const leaving = marksOfView(view)
  const free = workersOf(view).filter(lane => lane.onSequence === true && lane.handover?.state === STATES.FREE && !takesNothing(lane, leaving, view.prefix))
  const waiting = (view.held ?? []).filter(one => typeof one?.overlap === 'string')
  if (free.length === 0 || waiting.length === 0 || (view.ready ?? []).length > 0) return []
  const key = 'overlap-idle board'
  const ms = lasted(view, ctx, key)
  if (ms <= OVERLAP_IDLE_MINUTES * MIN) return []
  const pairs = waiting.slice(0, 8).map(one => `${one.id} (same files as ${one.overlap})`)
  return [{
    rule: 'overlap-idle', key, subject: 'board',
    // F5 review 11, 12: the span is the board's (workers free behind overlaps), not each worker's; the step it waits on may wait for the person.
    text: `workers free behind Touches overlaps for ${minutes(ms)} min (${free.map(lane => lane.name).join(', ')}): every waiting step shares its files with a step given or at work: ${pairs.join(', ')}${waiting.length > 8 ? ', ...' : ''}`,
    evidence: `held back by an overlap: ${waiting.map(one => `${one.id}: ${one.why}`).join('; ')}; free: ${free.map(lane => lane.name).join(', ')}; ready steps: none. Narrow their Touches, or move the step they wait on along.`,
  }]
}

/**
 * B566 (X22, X21: chats shown not running while they ran, the board's only sign their takes): a worker whose card says
 * it works (or that the board shows off for a card left working) while its chat made no call to the board, took
 * nothing and wrote nothing to its conversation (the board's `isRunning` false) for longer than 5 minutes: one
 * incident per worker. A worker on a step in progress is the hand-over's timers' (signals change 3), never this rule's.
 * B1168 (X72 came back 3 times after its close; Worker 1 stopped mid-turn at 21:20, the timers gave B423 back at 21:23): a stop is
 * answered for, and never counts, once the board gave the worker a step back since the stop began (the timers acted and wrote their
 * line), or once the incident's last close (`fixedAtOf`) came after the stop began; a stop that begins after a close counts anew. The
 * stop began at the card's `offSince`, else when the rules' watch first saw it. B736's lone silent chat (nothing given back) still opens.
 * B1172 (X176 came back 33 times: Worker 5 asked Q782 at 10:23, its step went "waiting on you" and its turn ended, yet its card read working
 * until 10:54): a worker whose step waits on the person is left out as one on a step taken or in progress is; HOLDS stays as it was for the other rules.
 */
const WORKING_NOT_RUNNING_MS = 5 * MIN
function workingNotRunning(view, ctx) {
  const found = []
  if (isPaused(view) || isFull(view)) return found
  const holding = new Set(stepsOf(view).filter(one => HOLDS.includes(stateOf(one))).map(one => plain(valueOf(one, 'Owner'), view.prefix)))
  // B1172 (X176): a worker whose step waits on the person asked and ended its turn: its chat makes no call on purpose.
  const waitingOnYou = new Set(stepsOf(view).filter(one => stateOf(one) === 'waiting on you').map(one => plain(valueOf(one, 'Owner'), view.prefix)))
  for (const lane of workersOf(view)) {
    const isWorkingCard = lane.state === 'working' || (lane.state === 'off' && Number.isFinite(lane.offSince))
    // The asset wait: a worker whose lane works for the provider's pictures makes no call of its own while Codex draws: no fault.
    if (!isWorkingCard || lane.isRunning !== false || holding.has(plain(lane.name, view.prefix)) || waitingOnYou.has(plain(lane.name, view.prefix)) || lane.heldBy === 'asset') continue
    const key = `working-not-running ${lane.name}`
    const stopFrom = Number.isFinite(lane.offSince) ? lane.offSince : ctx.seen.get(key) ?? view.now
    if (givenBackFrom(view.items, lane.name, view.prefix).some(back => back.at >= stopFrom)) continue
    if (stopFrom <= fixedAtOf(view, key)) continue
    const ms = lasted(view, ctx, key, afterPause(view, Number.isFinite(lane.offSince) ? lane.offSince : null), { heard: true })
    if (ms <= WORKING_NOT_RUNNING_MS) continue
    found.push({
      rule: 'working-not-running', key, subject: lane.name,
      text: `${lane.name}'s card says it works, but its chat made no call, took nothing and wrote nothing for ${minutes(ms)} min`,
      evidence: `${lane.name}: state ${lane.state}, running no, since ${clockOf(view.now - ms)}`,
    })
  }
  return found
}

/** 5. An opus step whose line waits for its worker to run on Opus, for longer than `opusWaitMinutes`. */
function opusWait(view, ctx) {
  const found = []
  if (isPaused(view) || isFull(view)) return found
  for (const lane of workersOf(view)) {
    const waits = lane.effortRun?.waitsFor
    if (waits?.model !== 'opus' || typeof lane.effortRun?.step !== 'string') continue
    const step = lane.effortRun.step
    const key = `opus-wait ${step}`
    const ms = lasted(view, ctx, key, afterPause(view, waits.since))
    if (ms <= view.settings.opusWaitMinutes * MIN) continue
    found.push({ rule: 'opus-wait', key, subject: step, text: `${step} waits for Opus for ${minutes(ms)} min (${lane.name})`, evidence: String(waits.text ?? '') })
  }
  return found
}

/**
 * 6. A compaction skipped for the same reason twice in a row (the chat's card keeps only the last one: the supervisor
 * keeps the one before in its watch). A compaction skipped by design (a small chat) is no case. T8.5 step 6: a clear is
 * the hand-over's envelope's: a clear that did not run holds its worker, the rule handover-held's.
 */
function skipRepeats(view, ctx) {
  const found = []
  for (const lane of view.lanes.filter(one => !one.isLeftover)) {
    const compaction = lane.compaction ?? null
    const skips = [
      ...(compaction?.kind === 'skipped' && !BY_DESIGN.includes(compaction.why) ? [{ kind: 'compact', at: compaction.at, why: compaction.why }] : []),
    ].filter(one => Number.isFinite(one.at) && typeof one.why === 'string' && one.why !== '')
    for (const skip of skips) {
      const head = `skip|${lane.name}|${skip.kind}|`
      const key = `${head}${skip.at}|${skip.why}`
      ctx.observed.push(key)
      const before = [...ctx.seen.keys()].filter(one => one.startsWith(head) && one !== key)
        .map(one => ({ key: one, at: Number(one.slice(head.length).split('|')[0]), why: one.slice(head.length).split('|').slice(1).join('|') }))
        .filter(one => Number.isFinite(one.at) && one.at < skip.at)
        .sort((a, b) => b.at - a.at)[0]
      if (before === undefined || before.why !== skip.why) continue
      // Both stay watched while it stands, so the next run finds it again.
      ctx.observed.push(before.key)
      const what = 'compaction'
      found.push({
        rule: 'skip-repeats', key: `skip-repeats ${lane.name} ${skip.kind} ${skip.why}`, subject: lane.name,
        text: `${lane.name}: its ${what} was skipped twice in a row: ${skip.why}`,
        evidence: `skipped at ${clockOf(before.at)} and at ${clockOf(skip.at)}, both: ${skip.why}`,
      })
    }
  }
  return found
}

// B1715 (chat 1's early core review, 2): when a fix went done is reportLines.mjs `doneMoveAt`, the one rule (this file kept a copy, DONE_LINE).
const FIX_LINE = /^-\s+\S+ \S+ [^:]+: fix (B\d+)\s*$/
const CLOSE_LINE = /^-\s+(\d{4}-\d{2}-\d{2} \d{2}:\d{2}(?::\d{2})?)\s+[^:]+: closed: /

/**
 * B551 (X11): when the incident a finding's key files was last fixed: the latest time one of the steps named as its fix
 * (its Fix, and every "fix B<n>" of its History) went done, or (B687) the time the partner closed it (a "closed:" line of
 * its History, also once it came back), at the end of that minute; -Infinity for none. A repair before it is one that
 * fix or close answered for: it never counts again.
 */
export function fixedAtOf(view, key) {
  const incident = [...view.items.values()].find(item => valueOf(item, 'Kind') === 'incident' && valueOf(item, 'Key') === key)
  if (incident === undefined) return -Infinity
  const named = (incident.sections?.get('History') ?? []).map(line => FIX_LINE.exec(line)?.[1]).filter(Boolean)
  let at = -Infinity
  for (const closed of (incident.sections?.get('History') ?? []).map(line => CLOSE_LINE.exec(line)?.[1]).filter(Boolean)) {
    const ms = sinceMs(closed)
    if (Number.isFinite(ms)) at = Math.max(at, ms + (/:\d\d:\d\d$/.test(closed) ? 1000 : MIN) - 1)
  }
  for (const id of new Set([valueOf(incident, 'Fix'), ...named].filter(Boolean))) {
    const fix = view.items.get(id)
    if (fix === undefined || stateOf(fix) !== 'done') continue
    const done = (fix.sections?.get('History') ?? []).map(doneMoveAt).filter(Boolean).at(-1) ?? valueOf(fix, 'Since')
    const ms = sinceMs(done)
    if (Number.isFinite(ms)) at = Math.max(at, ms + (/:\d\d:\d\d$/.test(done) ? 1000 : MIN) - 1)
  }
  return at
}

/** Leaked headless browsers (2026-11-13, chat 1's guard 3): this many closes of one tool's browsers in a day is the tool's own fault. */
export const LEAKS_PER_DAY = 3
/**
 * 7b. One tool's headless browsers (the rule `browsers`, by the profile's prefix: edge-cdp-b1126, board-evidence, lava-shot)
 * closed by the board LEAKS_PER_DAY times or more in a day: the tool leaks, and its fix is a step of its own (the incident
 * names the tool). Repairs from before the incident's fix was done do not count again (`fixedAtOf`, as repair-repeats).
 */
function browserLeaks(view) {
  const byTool = new Map()
  for (const one of view.repairs.filter(repair => repair.rule === 'browsers' && view.now - repair.at < DAY && typeof repair.subject === 'string')) {
    byTool.set(one.subject, [...(byTool.get(one.subject) ?? []), one])
  }
  const found = []
  for (const [tool, all0] of [...byTool].sort(([a], [b]) => byId(a, b))) {
    const all = all0.filter(one => one.at > fixedAtOf(view, `browser-leaks ${tool}`))
    if (all.length < LEAKS_PER_DAY) continue
    found.push({
      rule: 'browser-leaks', key: `browser-leaks ${tool}`, subject: tool,
      text: `The tool "${tool}" leaked ${all.length} headless browsers in a day (their starter gone, the board closed them): its browser handling wants a fix`,
      evidence: `closed at ${all.map(one => clockOf(one.at)).join(', ')}: ${all.at(-1).key}`,
    })
  }
  return found
}

/**
 * 7. The same repair (a repair rule, on the same chat or step) `repairsPerDay` times or more in a day. B546: a repair
 * the app's restart caused (`cause: 'restart'`, a chat stopped because the app started anew) does not count. B551: nor
 * does one from before its incident's fix was done (`fixedAtOf`): X11 came back on the very wakes B546 was made for,
 * recorded before it and so without their cause. B574 (X25: B531 unblocked three times in a day, each time from another
 * finished blocker): an unblock counts by its own key, the step and its blocker, so only the same blocker removed again
 * and again is a repeat. B590 (X37: B531 waited behind three checks in turn): every rule whose table entry counts by key
 * (`COUNTS_BY_KEY`) counts so, review-wait too. T9.4: nor do the Advisor's asks again (`BOUNDED_RULES`): three wakes at most
 * for one wait, and the person is told after them, so their end is no repeat to report.
 */
function repairRepeats(view) {
  const counts = new Map()
  for (const one of view.repairs.filter(repair => view.now - repair.at < DAY && repair.cause !== 'restart' && !BOUNDED_RULES.has(repair.rule))) {
    const id = COUNTS_BY_KEY.has(one.rule) && typeof one.key === 'string' ? one.key : `${one.rule} ${one.subject}`
    counts.set(id, [...(counts.get(id) ?? []), one])
  }
  for (const [id, all] of counts) {
    const after = fixedAtOf(view, `repair-repeats ${id}`)
    counts.set(id, all.filter(one => one.at > after))
  }
  const found = []
  for (const [id, all] of [...counts].sort(([a], [b]) => byId(a, b))) {
    if (all.length < view.settings.repairsPerDay) continue
    const { rule, subject } = all[0]
    found.push({
      rule: 'repair-repeats', key: `repair-repeats ${id}`, subject,
      text: `The board repaired the same ${all.length} times in a day: ${rule} for ${subject}`,
      evidence: `at ${all.map(one => clockOf(one.at)).join(', ')}: ${all.at(-1).key}`,
    })
  }
  return found
}

/**
 * 8. A word to a chat not delivered for longer than `undeliveredMinutes`: still waiting, or expired or failed in the
 * last two hours. One finding per chat. A word the person's pause held counts from its release. B532: the repair of a
 * waiting word is the outbox's own: at every refresh its sweep (src/work/outboxSweep.mjs) closes what no longer matters,
 * with the reason, and a chat's next take hands it the rest however old, with its age (the main chat's start word, kept
 * as long, opens a chat that is not running). So the rule names only what still waits after that: a word the sweep would
 * drop is not named, nor a person's answer past its keep, which waits for its chat on purpose (a step that comes back).
 * B577: a word that went again (`retriedAs`: tried anew, its chat stopped or replaced) is named by the word that stands
 * for it, not twice; a chat whose session was stopped is named once per stop, with whether the main chat was asked to
 * wake it, not word by word.
 */
function undelivered(view) {
  const all = undeliveredWords(view)
  // B1071 (X2): a task stop by code is one finding per stop, keyed by its word, never one per chat that the next stop reopens.
  const stops = all.filter(isTaskStopWord).map(message => stopFinding(view, message))
  const late = all.filter(message => !isTaskStopWord(message))
  const stopped = stoppedOfView(view)
  const byChat = new Map()
  for (const message of late) byChat.set(message.to, [...(byChat.get(message.to) ?? []), message])
  return [...stops, ...[...byChat].sort(([a], [b]) => byId(a, b)).map(([chat, words]) => {
    const oldest = words.reduce((a, b) => (b.at < a.at ? b : a))
    const stop = stopped.get(chat) ?? null
    if (stop !== null) {
      const woken = view.outbox.findLast(one => one.command === 'wake' && one.about === chat && one.stoppedAt === stop.since)
      return {
        // Signals change 6 (Addendum 2): the key is the rule and the chat only, as for a chat not stopped: a stop's time in the
        // key opened the same undelivered words again at every new stop, which made "gone" read a cure that was none.
        // B1170 (X173): the case of a chat that was stopped began at its stop, never before its oldest word: the words keep their own
        // time through every retry, so an incident closed after the first of them would read a stop of later (23:10, closed 22:59) as
        // that old case still standing, and no incident showed words that went on waiting.
        rule: 'undelivered', key: `undelivered ${chat}`, subject: chat, since: Math.max(oldest.at, stop.since),
        text: `${chat} was stopped at ${clockOf(stop.since)}: ${words.length} ${words.length === 1 ? 'word waits' : 'words wait'} for it, the oldest for ${minutes(view.now - oldest.at)} min`,
        evidence: woken === undefined ? 'the main chat is not asked to wake it yet' : `the main chat was asked to wake it at ${clockOf(woken.at)} (${woken.state})`,
      }
    }
    return {
      rule: 'undelivered', key: `undelivered ${chat}`, subject: chat, since: oldest.at,
      text: `${words.length} ${words.length === 1 ? 'word' : 'words'} to ${chat} not delivered, the oldest for ${minutes(view.now - oldest.at)} min`,
      // B813: a failed word with its last why. B880: and the hand that holds a taken word, or failed it. B1174: and a judge word its
      // chat did not take (expired `untaken`), with why: the cause, not only how long it waited.
      evidence: words.map(one => `${clockOf(one.at)} ${one.command ?? 'answer'}${one.about ? ` ${one.about}` : ''} (${one.state}${handOf(one)}${(one.state === 'failed' || one.untaken === true) && typeof one.why === 'string' && one.why.trim() !== '' ? `: ${one.untaken === true ? one.why : shortWhy(one.why)}` : ''})`).join('; '),
    }
  })]
}

/**
 * B1071 (X2): the finding of one task stop by code not settled within STOP_HANDS_MS (rule 8 waits that long for it: `isUndelivered`):
 * its own key (`undelivered stop <worker> <word>`), the step it stops and who holds it now: the main chat it waits for, or the hand
 * that took it, and what the worker's chat shows.
 */
function stopFinding(view, message) {
  const lane = view.lanes.find(one => !one.isLeftover && one.name === message.about)
  const step = typeof message.taskStep === 'string' ? ` on ${message.taskStep}` : ''
  const holder = isHandTaken(message) ? `held by ${message.takenBy}'s mod` : message.state === 'waiting' ? `waits for ${message.to}` : `${message.state}${handOf(message)}`
  const worker = lane === undefined ? `${message.about} is not on the board` : `${message.about} ${lane.isRunning === false ? 'does not run' : `is ${lane.report?.state ?? 'not reported'}${Number.isFinite(lane.report?.since) ? ` since ${clockOf(lane.report.since)}` : ''}`}`
  return {
    rule: 'undelivered', key: `undelivered stop ${message.about} ${message.id}`, subject: message.about, since: message.at,
    text: `the person's ${message.command} of ${message.about}${step} (${clockOf(message.at)}) is not settled after ${minutes(view.now - message.at)} min`,
    evidence: `the word ${message.id} ${holder}; ${worker}`,
  }
}

/**
 * B880: whose mod holds a word a hand took (", held by Worker 2's mod"), or failed it; '' for a chat's own take. B891: a word
 * waiting in doubt names the hand whose call gave no answer.
 */
const handOf = word => (word.state === 'waiting' && Number.isFinite(word.doubtAt) ? `, in doubt: ${word.backFrom}'s mod gave no answer` : !isHandTaken(word) ? '' : word.state === 'taken' ? `, held by ${word.takenBy}'s mod` : word.state === 'failed' ? ` by ${word.takenBy}'s mod` : '')

/** B813: a failure's why on one line, cut to fit the evidence. */
const shortWhy = why => {
  const line = why.replace(/\s+/g, ' ').trim()
  return line.length > 120 ? `${line.slice(0, 119)}…` : line
}

const stoppedOfView = view => stoppedChats(view.outbox, { chats: view.lanes, advisor: view.partner, advisorHelper: view.helper, supervisorChat: view.supervisor })

/**
 * B571: whether a word still matters (the outbox sweep would not drop it), one judgement for rule 8 and the health
 * summary's "Words not delivered" (health.mjs): a word the sweep drops is in neither.
 */
export function wordMatters(view) {
  const ctx = closeCtxOf(view)
  // B1071: a task stop the sweep settles as done (`delivered`) matters to no rule either.
  return message => !['dropped', 'delivered'].includes(whyClosed(message, ctx)?.state)
}

/**
 * P3 (the wait line, no silent end): why the outbox sweep closes (or would close) a word, in its words, or null: the same judgement
 * as `wordMatters`, so a card says "closed: <why>" with the sweep's own reason.
 */
export function wordWhyClosed(view) {
  const ctx = closeCtxOf(view)
  return message => whyClosed(message, ctx)?.why ?? null
}

/** What the outbox sweep judges a word by (`whyClosed`'s ctx), from a view. */
function closeCtxOf(view) {
  const runs = new Map(view.lanes.filter(chat => !chat.isLeftover).map(chat => [chat.name, chat.isRunning === true]))
  // T9.4: the chats known not to run (outboxSweep.mjs): a start word one of them holds is closed, so it matters to no rule.
  const off = new Set([...view.lanes.filter(chat => !chat.isLeftover), view.partner, view.helper, view.supervisor].filter(chat => chat?.isRunning === false).map(chat => chat.name))
  const ctx = { all: view.outbox, items: view.items, assets: view.assets ?? undefined, runs, goals: view.goals ?? [], now: view.now, keep: view.keep, closing: new Map(), stopped: stoppedOfView(view), prefix: view.prefix ?? '', main: view.lanes.find(chat => chat.isMain === true)?.name ?? null, off, handedBack: view.handedBack ?? [], lanes: view.lanes, onBoard: new Set([...view.lanes.filter(chat => !chat.isLeftover), view.partner, view.helper, view.supervisor, view.owner].filter(chat => typeof chat?.name === 'string').map(chat => chat.name)), supervisor: view.supervisor ?? null }
  return ctx
}

/**
 * B571: the words rule 8 names, which the health summary marks "!" (and only those): waiting longer than
 * `undeliveredMinutes`, or expired or failed for good in the last two hours (UNDELIVERED_LOOK_MS), and still mattering.
 * None while the person pauses. The wait line (T22, 2026-11-02): each word is judged by `isUndelivered`, the one judgement
 * the card's "Not picked up" reads too.
 */
export function undeliveredWords(view) {
  const judged = undeliveredJudged(view)
  if (judged === null) return []
  return view.outbox.filter(message => isUndelivered(view, message, judged))
}

/**
 * The wait line (T22, the board-dev chat's answer 4 of 2026-11-02: "Export a per-word isUndelivered(view, message) from
 * watch.mjs, same body as undeliveredWords' filter"): whether rule 8 names this ONE word, so a card's "Not picked up after
 * N min" and the alarm read one function and never two clocks. `judged` what every word of the view shares
 * (`undeliveredJudged`), made once by a caller that asks for many words; false for every word while the person pauses.
 */
/** B1164: how long a set word may be with Main's model before rule 8 names it. */
export const MAIN_MODEL_SET_MS = 10 * 60_000

export function isUndelivered(view, message, judged = undeliveredJudged(view)) {
  // The person pauses: the bridge holds every word until Resume all.
  if (judged === null) return false
  const { stillWaits, waking, gone = new Set() } = judged
  if (!(typeof message?.to === 'string' && Number.isFinite(message.at) && message.command !== 'sweep' && !waking.has(message.to) && !gone.has(message.to))) return false
  // F17: a wake's carry word is the wake record's: its attempt's verdict and the board's "could not wake" name it, never rule 8 too.
  if (isCarryWord(message)) return false
  // B1307 (chat 1's review 4): a side word has its own end: the person's Waits late card says what became of it.
  if (message.command === SIDE_WORD) return false
  // The time the person's pause held it does not count (as for the outbox's own expiry, store.mjs isLate), nor a
  // hold before its release (B285).
  const held = message.at + heldMs(message, view.now, view.pause)
  const since = afterPause(view, Number.isFinite(message.releasedAt) ? Math.max(held, message.releasedAt) : held)
  // B1071 (X2): a task stop by code waits STOP_HANDS_MS for the board to carry it out, then the main chat may take it: late after both.
  // B1294 (X109): a holder's "go on" line waits for its give-back (holderTimers.mjs), which closes it: late only after that and the limit.
  const limit = isTaskStopWord(message) ? STOP_HANDS_MS + judged.limit : isGoOnWord(message) ? goOnWaitMs(message) + judged.limit : judged.limit
  // B1294 review 1: the give-back counts the board's running time (handoverBoard.mjs `runningMs`), so a go-on line's wait leaves
  // the board's off time out too (a stop or PC sleep), or it is named before the give-back that closes it.
  const waited = view.now - since - (isGoOnWord(message) ? boardOffMs(view, since) : 0)
  if (message.state === 'waiting') return waited > limit && stillWaits(message)
  // B880: a word a hand took and still holds (its call gave no answer): named as one that waits, with the hand.
  if (message.state === 'taken' && isHandTaken(message)) return waited > limit && stillWaits(message)
  // B1164 (B1160 part 2): a set word for Main's model (the app refuses the hands' set calls) is with Main once taken or typed: left out
  // while Main's model may still do it, counted once MAIN_MODEL_SET_MS passed and the worker still does not run at it (`stillWaits`).
  if (message.forModel === true && ['taken', 'delivered'].includes(message.state)) {
    // F5 review 1, 2: a partner word Main carried is done: the Focus switch shows what the partner runs on.
    if (message.command !== 'worker-effort') return false
    // F5 review 3, 8: only while its step is still the worker's (given, taken or at work), and within UNDELIVERED_LOOK_MS.
    const step = typeof message.forStep === 'string' ? view.items?.get?.(message.forStep) : undefined
    const isOnIt = step !== undefined && ['queued', 'taken', 'in progress', 'waiting on you'].includes(valueOf(step, 'State')) && plain(valueOf(step, 'Owner'), view.prefix) === plain(message.about, view.prefix)
    return isOnIt && view.now - message.at < UNDELIVERED_LOOK_MS && view.now - since > MAIN_MODEL_SET_MS && stillWaits(message)
  }
  return (message.state === 'expired' || isFailedForGood(message)) && view.now - message.at < UNDELIVERED_LOOK_MS && waited > limit && stillWaits(message)
}

/**
 * What rule 8 judges every word of a view by (`isUndelivered`): its limit, whether a word still waits, the chats in a wake;
 * null while the person pauses. Exported for a caller that judges many words of one view (src/waitLine.mjs `waitsOf`).
 */
export function undeliveredJudged(view) {
  if (isPaused(view)) return null
  const limit = view.settings.undeliveredMinutes * MIN
  // A word that waited too long still counts (the sweep marks it expired, and so does this rule); one that no longer
  // matters (dropped: superseded, its step moved on, its goal evaluated since) does not, waiting or failed (B571).
  // B548: an answer waits for its chat however old (store.mjs isLate); past answerMs it is not named here.
  const matters = wordMatters(view)
  const stillWaits = message => matters(message)
    && !((message.ask ?? null) !== null && view.now - message.at - heldMs(message, view.now, view.pause) > view.keep.answerMs)
  // X43: not the supervisor's own sweep word: it goes stale in ten minutes by design (the next sweep replaces it), so one that
  // expired while the supervisor's chat was off is no lost word (the health summary leaves it out too).
  // Signals change 4 (decision 7): a word whose chat is in a pending or failed wake is not undelivered: it waits for the wake
  // (the rules wake-failed and nobody-answers-wakes name a wake that failed).
  const waking = new Set(wakeLanesOf(view).filter(lane => ['waiting-sender', 'on-its-way', 'sent', 'launched', 'failed'].includes(lane.wake?.state)).map(lane => lane.name))
  // F23: a word for a chat whose board link is gone waits for its restart (src/modGone.mjs): no undelivered word.
  const gone = linkGoneNames(wordLanesOf(view))
  return { limit, stillWaits, waking, gone }
}

/** A History line's stamp. */
const STAMP = /^-\s+(\d{4}-\d{2}-\d{2} \d{2}:\d{2}(?::\d{2})?)\s/

/**
 * 9. A step whose board check failed twice or more in a row since its last pass, and is not done; its case began at the
 * second. B663 (X67): not before that second failure is older than `reportCheckMinutes`: the worker is correcting its
 * report then, and a pass in that time ends the case. 2026-10-25: only a failure for a fact counts; the board no longer
 * refuses a report for its wording (a pass with warnings is a pass), and the lines of the refusals it made before
 * that, for wording only (recapWords.mjs `isWordingOnly`), are left out.
 * B710: the board's off time (boardOffMs) does not count in the wait.
 * B710: left on wall time on purpose, being ages of a word already written and not a quiet stretch: old-mod (the age of the board's
 * restart word), the check words' and refine words' ages in review-stuck and open-fix (a word waits as long while the PC sleeps), and
 * undelivered; a sleep sets them off only as a late word, which is true.
 */
function reportCheckTwice(view) {
  const found = []
  for (const item of stepsOf(view).filter(one => !['done', 'dropped'].includes(stateOf(one)))) {
    // B420, B1714 (entry 6 of logs/b1642-other-patterns.md): the board's own check lines only (reportLines.mjs `boardCheckOf`), never
    // words that quote one further on in a line: a quoted failure made a false incident, a quoted pass hid a real one.
    const checks = (item.sections?.get('History') ?? []).filter(line => boardCheckOf(line) !== null)
    const lastPass = checks.findLastIndex(line => boardCheckOf(line) === 'passed')
    const failed = checks.slice(lastPass + 1).filter(line => !isWordingOnly(line.match(/server: check failed(?::\s*(.*))?$/)?.[1]))
    if (failed.length < 2) continue
    const since = sinceMs(failed[1].match(STAMP)?.[1])
    // B710: the worker corrects its report in running time; a sleep of the board is not time it had.
    if (!(view.now - since - boardOffMs(view, since) > view.settings.reportCheckMinutes * MIN)) continue
    const id = idOf(item)
    const detail = failed.at(-1).match(/server: check failed(?::\s*(.*))?$/)?.[1]?.trim() || 'no reason given'
    found.push({
      rule: 'report-check-twice', key: `report-check-twice ${id}`, subject: id, since,
      text: `${id}: the board's check failed ${failed.length} times in a row (${valueOf(item, 'Owner') ?? 'nobody'}): ${detail}`,
      evidence: failed.map(line => line.replace(/^-\s+/, '')).join(' | '),
    })
  }
  return found
}

export { FIRST_SAYING }

/**
 * 10. Chats on an older Workers mod than the one installed: they get the new one only when their chats start anew. B570:
 * the board has each idle one restarted between its steps, so only one idle on the older mod over 30 minutes trips (its
 * restart did not reach it); for those the way is the same for all (pause all, restart the app, resume all). B541: so one finding for all of
 * them, keyed by the installed version and naming each with what it misses: the main chat, the workers, the partner,
 * its helper and the supervisor's chat (oldMods.mjs). A chat whose version the board does not know (its mod did not ask
 * lately) is no case; one whose mod asked without saying its version (null) runs one older than FIRST_SAYING, a case
 * once that one or a newer one is installed (the review).
 */
function oldMod(view) {
  const found = oldModFinding(view.mods, chatsByRole({ chats: view.lanes, advisor: view.partner, advisorHelper: view.helper, supervisorChat: view.supervisor }), view.now, view.outbox ?? [])
  return found === null ? [] : [found]
}

/**
 * 11. B544 (the rule X9's sweep wanted): a chat whose card says an effort that is not a level (low ... max), as
 * "[object Object]" stood in the health summary. One finding per chat and what it says, so it is an incident once. A
 * chat whose card says no effort is no case.
 */
function oddEffort(view) {
  const chats = [...view.lanes.filter(lane => !lane.isLeftover), view.partner, view.helper, view.supervisor].filter(chat => typeof chat?.name === 'string')
  const found = []
  for (const chat of chats) {
    const said = effortSaid(chat)
    if (said === null || chatEffort(chat) !== null) continue
    const words = typeof said === 'string' ? said : JSON.stringify(said) ?? String(said)
    found.push({
      rule: 'odd-effort', key: `odd-effort ${chat.name} ${words.slice(0, 60)}`, subject: chat.name,
      text: `${chat.name}'s effort reads "${words.slice(0, 60)}", not a level`,
      evidence: `its card says ${words.slice(0, 200)}; a level is one of ${EFFORTS.join(', ')}`,
    })
  }
  return found
}

/**
 * 12. B543 (the fix of X8: a step sat in review for 3 days behind a dropped fix, four more for hours behind a chain of
 * fixes): a step in review says what it waits for (resultCheck.mjs `reviewWaitOf`). Waiting for an open fix, or for the
 * person's answer, is no case. Stuck: no result check filed for longer than `reviewMinutes` (its first, or again after
 * its fix was done or its ask point answered). T9.1.1: counted from its Quality Assurance task (made at once by the check or
 * the repair `unchecked`), which a worker at work on (in progress) clears: that is no case for the Advisor; nor is a task that
 * is ready or given and not taken (go-live gives them one by one; the rules ready-while-free and handover-unanswered watch
 * them). A task taken and not begun, or none, is a case. T8.5 step 6: a report whose check failed and was not reported
 * again is no case here: the hand-over's decision tells its worker at its first turn's end (its rule 3). A dropped fix is
 * the rule `dropped-fix` (B630; its id apart from the repair `fix-dropped`, the supervisor keys rules by id). Counted from the end of the person's last pause.
 */
function reviewStuck(view, ctx) {
  const found = []
  if (isPaused(view)) return found
  for (const item of stepsOf(view).filter(one => stateOf(one) === 'review').sort((a, b) => byId(idOf(a), idOf(b)))) {
    const wait = reviewWaitOf(item, view.items, null, view.now, view.recaps)
    if (wait?.kind !== 'check') continue
    const id = idOf(item)
    // B664: judged by reviewLateOf, as the health summary judges it. T9.1.1: counted from the step's QA task.
    const { late, key, ms } = reviewLateOf(view, item, wait, watchOf(ctx))
    if (!late) continue
    const qa = openQaTaskOf(view.items, id)
    const stand = qa === null ? null : qaStandOf(qa)
    found.push({
      rule: 'review-stuck', key, subject: id,
      text: `${id} in review ${minutes(ms)} min with no result check filed (${wait.text})`,
      evidence: `since ${clockOf(view.now - ms)}; ${stand === null ? 'no QA task (the repair unchecked makes one)' : `its QA task ${stand.qa} is queued since ${clockOf(stand.since)}${stand.who === null ? ', given to nobody' : `, given to ${stand.who}`}`}`,
    })
  }
  return found
}

/** How long a dropped fix may stand with nothing planned for its step before the partner hears of it (B630). */
const FIX_DROPPED_MS = 30 * MIN

/**
 * 12b. B630 (X54: B602, B608 and B609 sat in review for 2 h with their fixes dropped, found only by the sweep): a step
 * in review whose fix was dropped, with no new fix, no new check and no open step blocking it (resultCheck.mjs
 * `reviewWaitOf` kind 'dropped'; a block makes it 'blocked', a plan), for over 30 minutes is an incident for the
 * partner. Counted from the drop, or (B665) from when the last step that blocked it left, and from the end of the person's last pause.
 */
function fixDropped(view, ctx) {
  const found = []
  if (isPaused(view)) return found
  for (const item of stepsOf(view).filter(one => stateOf(one) === 'review').sort((a, b) => byId(idOf(a), idOf(b)))) {
    const wait = reviewWaitOf(item, view.items, null, view.now, view.recaps)
    if (wait?.kind !== 'dropped') continue
    const id = idOf(item)
    const { late, key, ms } = reviewLateOf(view, item, wait, watchOf(ctx))
    if (!late) continue
    found.push({
      rule: 'dropped-fix', key, subject: id,
      text: `${id} in review, but ${wait.text}: nothing will close it`,
      evidence: `${id} owned by ${valueOf(item, 'Owner') ?? 'nobody'}; ${wait.text} ${minutes(ms)} min ago${wait.blockEnded === undefined ? '' : ` (the block by ${wait.blockEnded.id} ended at ${clockOf(wait.blockEnded.at)})`}; no other fix of it is open, no check filed again, no open step blocks it`,
    })
  }
  return found
}

/**
 * 12c. B1722 (chat 1's review of B1669: nobody got an incident when the words to the partner never arrived, or one arrived and nothing
 * followed): a step in review that waits for its ask point (`reviewWaitOf` kind 'unasked') whose words are all lost (three ended, none
 * arrived), or whose word arrived and the step still waits after an hour of running time from when it was typed (a word only taken: 4
 * hours from the take). One incident per wait (the step and the start of the wait); the decision, the times and the words of who acts
 * are work/unaskedStuck.mjs's, which the repair `unasked-note` and the health summary read too. The pause and the board's off time
 * are left out; nothing is filed while the person pauses.
 */
function unaskedStuck(view, ctx = {}) {
  return unaskedStuckOf(view, ctx.noted).map(one => ({
    rule: 'unasked-stuck', key: `unasked-stuck ${one.id} ${one.since}`, subject: one.id,
    text: unaskedStuckText(one), evidence: unaskedStuckEvidence(one),
  }))
}

/** B660: a held why that is the person's open ask (guards.mjs `readyHold`). */
export const PERSON_ASK_HOLD = /^waits for the answer to Q\d/
/** B916: a held why that names the steps it is blocked by (guards.mjs `readyHold`: "blocked by B871 (review), B5 (in progress)"). */
const BLOCKED_HOLD = /^blocked by B\d/

/**
 * B916 (X123): whether a held why is the person's wait: their open ask (B660), or a block by steps that ALL wait for them
 * (resultCheck.mjs `waitsForPerson`: their answer, verdict in a recap or Accept, also at the end of the blocker's chain of
 * fixes). One blocker that waits for a check, a worker or anything else leaves the hold the board's own.
 */
function personHold(view, held) {
  // Stop and rethink: the person asked for the hold ("waits for: the rethink of G60 ..."); it lasts until their pick.
  if (PERSON_ASK_HOLD.test(held) || isRethinkHold(held)) return true
  if (!BLOCKED_HOLD.test(held)) return false
  const ids = [...new Set(held.match(/B[0-9]+/g) ?? [])]
  return ids.length > 0 && ids.every(id => waitsForPerson(view.items.get(id), view.items, view.held, view.now, view.recaps))
}

/** B1295: a held why that is a hold in words (guards.mjs `readyHold`: "waits for: <words>", set by work block, cleared by the partner or Main). */
const WORDS_HOLD = /^waits for: /

/**
 * B1693 (X274: B1583 in review behind its fix B1614, blocked by B1607, which the partner held in words for the person's word; X209 before
 * it, B1295: the fix itself held so), the ONE rule for a held refined step, for the fix itself (`reviewLateOf`) and for each blocker
 * (`refinedMoves`): its hold is a wait on purpose when it is the person's (`personHold`: their open ask or rethink, or a block by steps
 * that all wait for them), a hold in words with its "held:" line (wordsHold.mjs `isWordsHold`: set on purpose by the partner, Main or
 * the person; in every goal and with no time limit, as the Supervisor can neither lift nor confirm it: the repair old-hold asks its
 * setter every 48 running hours instead), or a block by steps that move (`holdMoves`). B1295's 12 h in the focus goal are gone with it.
 */
function waitsOnPurpose(view, id, why, visited = new Set(), of = null) {
  return personHold(view, why) || (WORDS_HOLD.test(why ?? '') && isWordsHold(view.items.get(id))) || holdMoves(view, why, visited, of)
}

/**
 * B1021: the states in which a step is with a worker that was given it or took it. P3 (chat 1's core review of the combo, 2026-11-30):
 * a step in the go-live line moves too while the line can land it (`inLineMoves` below: the line lands one at a time, hours apart at
 * times); a line that really stands still is line-stopped's or line-lost's case, never review-held's.
 */
const MOVING = ['queued', 'taken', 'in progress']
/**
 * Chat 1 (part B, 2026-11-30; its small check of the fixes, 2026-12-01): a step in the go-live line moves while the line can land it.
 * Two things apart (a go is no hold): an item HELD (Main's line-hold, or the hold after a second could-not-check) stands still at once,
 * whatever its go wait says; else an item that waits for chat 1's go moves for the first GO_WAIT_MOVES_MS (two awake hours: the review
 * takes that long), then stands still (the status shows how long it waits); else it moves (waiting free, landing, or an item the line
 * lost: line-lost's case).
 */
function inLineMoves(view, id) {
  const item = (view.goliveLine?.items ?? []).find(one => one.step === id) ?? null
  if (item === null || item.state === 'landing') return true
  if (item.held === true) return false
  // The one function for the times (goliveLine.mjs goWaitedMs), on the view's awake clock when it has one.
  if (item.waitsGo === true) return goWaitedMs(item, view.now, view.awakeMs ?? undefined) < GO_WAIT_MOVES_MS
  return true
}
/** F5 verifier 3, 6: the states of the step a Touches overlap hold waits for in which the hold is a wait. */
const OVERLAP_WAITS = [...MOVING, 'waiting on you']

/**
 * B1021 (X148: B1018 blocked by B1014, which waited for its own ready fix B1020 while the limit held every hand-out): whether a
 * step that blocks a held fix moves: it is with a worker (queued, taken, in progress, in line), or in review behind a chain of open
 * fixes at work (`chainWaitOf` atWork) or ending in a refined fix that moves (`refinedMoves`). B1615 (X274: B1583 behind its fix B1614,
 * blocked on purpose by B1607, a ready step waiting only for a free worker): a refined blocker moves the same way. B1779 (X280): a chain
 * ending in a fix not refined yet moves while open-fix finds that fix not late (`reviewLateOf`), and stands still once late. A step in
 * review for its check, or any other state, stands still. `visited` keeps a loop of blocks from running on.
 */
function stepMoves(view, id, visited) {
  const step = view.items.get(id)
  if (step === undefined || visited.has(id)) return false
  visited.add(id)
  const state = stateOf(step)
  if (MOVING.includes(state)) return true
  if (state === 'in line') return inLineMoves(view, id)
  if (state === 'refined') return refinedMoves(view, id, visited)
  // B1693: no list shows a new step's hold, so its own hold in words is read the same way; a new step without one stands still. Chat 1's
  // review, point 3: its own open blockers still count, read as holdMoves reads them (each with its own copy of `visited`), so a block
  // by a step that stands still, or a loop, is not hidden behind the words.
  if (state === 'new') {
    const blockers = openBlockersOf(step, view.items)
    return isWordsHold(step) && (blockers.length === 0 || holdMoves(view, `blocked by ${blockers.join(', ')}`, visited))
  }
  if (state !== 'review') return false
  const chain = chainWaitOf(id, view.items, view.held, view.now, view.recaps)
  if (chain === null) return false
  if (chain.atWork) return true
  // B1779 (X280): a chain ending in a fix not refined yet is open-fix's own wait: it moves while the one judgement (`reviewLateOf`)
  // finds that fix not late (its minutes, the refine words, the person's pick on a rebuild); late, it stands still.
  const own = reviewWaitOf(step, view.items, view.held, view.now, view.recaps)
  if (own?.kind === 'fix' && (own.unrefined ?? null) !== null) return reviewLateOf(view, step, own)?.late !== true
  return refinedMoves(view, chain.end, visited)
}

/**
 * B1615 (X274) and chat 1's re-check of the combo (2026-11-30), the ONE rule for a refined step: a step the board put down (F74), a fix
 * nobody holds, a chain's last fix: it moves when the ready list lists it (it waits only for a free worker: ready-while-free and
 * handover-unanswered watch that wait); one the ready list holds moves only when its own hold moves: the person's open ask or rethink
 * hold (B660, `personHold`: the person has it on their list already), a hold in words with its "held:" line (B1693, `waitsOnPurpose`),
 * or a block by steps that move or wait for the person (`holdMoves`). Held for anything else (a hold in words without its line, a
 * standard, an answer not folded in yet, its refine open, outside the focus), or on neither list, it stands still (B1021's chain end read
 * "refined" as moving before; the hand-out's own answer decides now).
 */
function refinedMoves(view, id, visited) {
  if (stateOf(view.items.get(id)) !== 'refined') return false
  const why = (view.held ?? []).find(one => one.id === id)?.why ?? null
  if (why !== null) return waitsOnPurpose(view, id, why, visited, id)
  // Not held: listed, it waits only for a free worker; neither (its refine open, a view without the hand-out's lists): it stands still.
  return (view.ready ?? []).some(one => one.id === id)
}

/**
 * Chat 1's re-check (finding 2a): a fix the board put down (F74) that is blocked by a step in review for its check waits as it did while
 * its worker held it: the block moves while review-stuck finds that check not late (a check that really is stuck is review-stuck's case).
 */
function checkMoves(view, blocker, of) {
  if (of === null || of === undefined || putDownOf(view.items.get(of)) === null) return false
  const step = view.items.get(blocker)
  if (step === undefined || stateOf(step) !== 'review') return false
  const wait = reviewWaitOf(step, view.items, view.held, view.now)
  return wait?.kind === 'check' && reviewLateOf(view, step, wait)?.late !== true
}

/**
 * B1021: whether a held why is a block by steps that all move or wait for the person (`stepMoves`, B916's `personHold`). `of` is the
 * held step itself (review-held's fix), for the case of a put-down fix behind a check (`checkMoves`).
 */
export function holdMoves(view, held, visited = new Set(), of = null) {
  // F5 review 7: a step held back by a Touches overlap waits for that step: a wait while it moves.
  const overlap = /^waits: same files as (B[0-9]+)\b/.exec(held ?? '')?.[1] ?? null
  // F5 verifier 3, 6: any overlap hold is a wait while its step is under way, waiting on the person included (the ready list holds
  // it only then; the step itself is the one named). A refined step (put down, F74) moves by the one rule (`stepMoves` → `refinedMoves`).
  if (overlap !== null) return OVERLAP_WAITS.includes(stateOf(view.items.get(overlap))) || stepMoves(view, overlap, visited)
  if (!BLOCKED_HOLD.test(held)) return false
  const ids = [...new Set(held.match(/B[0-9]+/g) ?? [])]
  // Chat 1's last check of the combo: each blocker walks its own copy of `visited` (a step two blockers lead to, B9 behind B11 and B13, is
  // no loop: it moves for both); a real loop (B11 ↔ B13) still ends, as the copy carries the path walked so far.
  return ids.length > 0 && ids.every(id => waitsForPerson(view.items.get(id), view.items, view.held, view.now, view.recaps) || stepMoves(view, id, new Set(visited)) || checkMoves(view, id, of))
}

/**
 * 12c. B656 (X8 again: B603 sat in review behind its fix B614, which the ready list held for the answer to an ask, while
 * its line said only "waits for its fix B614"): a step in review whose chain of open fixes ends in a fix the ready list
 * holds (handOut.mjs `readyList`'s held why: outside the focus goal, a blocker, an ask, a standard) for over
 * `reviewMinutes` is one case per chain, named by its first step, with the fix and why. A chain whose last fix is at work
 * (queued, in progress, in review) is no case, however deep. B660 (X59: B603 behind B614, held for the person's answer to
 * Q408): a hold that is the person's open ask ("waits for the answer to Q<n>") is no case, as in B543; B916 (X123): nor is a
 * block by steps that all wait for the person alone (`personHold`); the time counts from
 * when the board first saw this hold (its key holds the why, so a changed why starts again), not from the fix's Since, and
 * from the end of the person's last pause. No ready list in the view: nothing.
 * B1021 (X148: B923 → B953 → B972 → B991 → B1018, held "blocked by B1014 (review)", B1014 behind its own ready fix B1020, while the
 * 5-hour limit held every hand-out): a block by steps that all move (`holdMoves`: with a worker, or behind a chain at work or
 * ending in a refined fix that moves; B1615, X274: a refined blocker the ready list lists, or holds for the person's open ask or a why that moves; B1779, X280: or behind a chain ending in a fix not refined yet that open-fix finds not late) is a wait, no case; nothing is said while a limit is full (the rule does not run, so the
 * watch forgets the key and the hold counts again from the first run after it, and from the limit's reset at the earliest,
 * `limitEndOf`). A chain that stands still after the reset fires as before.
 * B1693 (X274, after B1295's X209): nor is a hold in words ("waits for: <words>", not the rethink) with its "held:" line, on the fix or on
 * any blocker down the chain, in any goal and for any time (`waitsOnPurpose`): the repair old-hold asks its setter every 48 running
 * hours. Until B1693 it was a wait only on the fix itself, in the focus goal and for 12 h; outside the focus, or past 12 h, it was a case.
 * A case names each blocker's own hold in its evidence (`blockersHeld`).
 */
function reviewHeld(view, ctx) {
  const found = []
  if (isPaused(view) || isFull(view) || !Array.isArray(view.held)) return found
  const seen = new Set()
  // By id: a chain's first step comes before its fixes, so it names the case.
  for (const item of stepsOf(view).filter(one => stateOf(one) === 'review').sort((a, b) => byId(idOf(a), idOf(b)))) {
    const wait = reviewWaitOf(item, view.items, view.held, view.now, view.recaps)
    if (wait?.kind !== 'fix' || wait.held === null || seen.has(wait.end)) continue
    seen.add(wait.end)
    const id = idOf(item)
    // B660: the person's open ask is already with them (B543): no case, and nothing watched meanwhile. B664: judged by
    // reviewLateOf, as the health summary judges it.
    const { late, key, ms } = reviewLateOf(view, item, wait, watchOf(ctx))
    if (!late) continue
    // Signals change 6 (Addendum 2): the incident's key is the rule and the chain's first step only; the hold's why stays in
    // the watch's own key (`key`, which times each why apart) and in the text, so a changed why counts the same incident.
    found.push({
      rule: 'review-held', key: `review-held ${id}`, subject: id,
      text: `${id} in review behind its fix ${wait.end}, held ${minutes(ms)} min: ${wait.held}`,
      evidence: `the chain ${[id, ...wait.chain].join(' → ')}; the ready list has held ${wait.end} since ${clockOf(view.now - ms)}: ${wait.held}${blockersHeld(view, wait.held)}`,
    })
  }
  return found
}

/**
 * B1693, part 4 (X274's case said only "blocked by B1607 (refined)", and the Supervisor had to look up what held B1607): what holds each
 * blocker a held why names, for review-held's evidence: its own held why from the ready list, or its state when the list does not hold it
 * (a new step, with its hold in words if it has one). "" for a why that names no blockers.
 */
function blockersHeld(view, held) {
  if (!BLOCKED_HOLD.test(held ?? '')) return ''
  const ids = [...new Set(held.match(/B[0-9]+/g) ?? [])]
  const said = ids.map(id => {
    const why = (view.held ?? []).find(one => one.id === id)?.why ?? null
    if (why !== null) return `${id} held: ${why}`
    const step = view.items.get(id)
    if (step === undefined) return `${id}: not in the store`
    const words = wordsHoldOf(step)?.words ?? null
    return `${id}: ${stateOf(step)}${words === null ? '' : `, waits for: ${words}`}`
  })
  return `; ${said.join('; ')}`
}

/**
 * B664 (X8 a third time: the health summary marked review odd where the rules stayed quiet, the gap of B660 and B662): how
 * late a step in review is by what it waits for (`wait`, resultCheck.mjs `reviewWaitOf`), one judgement for the rules
 * review-stuck, dropped-fix and review-held and the health summary (health.mjs). `seenOf(key)`: since when the watch
 * first saw the key (the rules' own watch; the health summary reads the supervisor's memory), undefined for not yet. Not
 * late: the person's answer, a hold that is their open ask or a block by steps that all wait for them alone (B916), a hold in words
 * with its "held:" line on the fix or a blocker, in any goal and for any time (B1693, `waitsOnPurpose`), a check whose QA task a worker is at work on or that is ready or
 * given and not taken yet (the hand-over's to move, and the rules ready-while-free and handover-unanswered watch it), a
 * report whose check failed (the hand-over tells its worker), anything while the person pauses. Any other hold counts from when the watch first saw it, a check from when its QA task was made (T9.1.1;
 * from when it was asked, with none), a dropped fix from the drop, each from the end of the last pause at the earliest.
 * `{ late, key, ms, words }` (`words` the refine words, for an open fix), or null for a wait the rules judge another way
 * (an open fix at work, a block).
 */
export function reviewLateOf(view, item, wait, seenOf = () => undefined) {
  const id = idOf(item)
  const not = { late: false, key: null, ms: 0, words: [] }
  if (wait === null || wait === undefined) return null
  // B878: a step whose part waits for the person's verdict in a recap waits for them, as for their answer. B883: and one whose
  // card (Accept or Send back) is open under Needs your attention.
  if (wait.kind === 'answer' || wait.kind === 'recap' || wait.kind === 'accept') return not
  if (wait.kind === 'check') {
    if (isPaused(view)) return not
    const key = `review-stuck ${id} check`
    // T9.1.1: the check is a task of the store: counted from when it was made, and a worker at work on it (in progress) is no case.
    const qa = openQaTaskOf(view.items, id)
    // The task knows when it was made, so the first time the watch saw the wait (the days before it existed) counts for nothing.
    const ms = qa === null ? spanOf(view, seenOf, key, afterPause(view, wait.since)) : spanOf(view, () => undefined, key, afterPause(view, madeAtMs(qa)))
    if (qa !== null && valueOf(qa, 'State') === 'in progress') return { ...not, key, ms }
    // At go-live every waiting step gets its task at once and the hand-out gives them one by one: a task that is ready or given
    // (not taken) is the hand-over's to move, and a task nobody takes is the rules `ready-while-free` and `handover-unanswered`'s.
    if (qa !== null && ['refined', 'queued'].includes(valueOf(qa, 'State'))) return { ...not, key, ms }
    return { ...not, late: ms > view.settings.reviewMinutes * MIN, key, ms }
  }
  // T8.5 step 6: the board's check of the report failed and the worker has not reported again: the hand-over's decision
  // tells it at its first turn's end (its rule 3), so the step waits for its worker by design, never late here.
  if (wait.kind === 'report') return not
  // B1103: a check whose checkers twice filed no ask point waits for the partner's word (the repair `unchecked`), late as a dropped fix.
  if (wait.kind === 'dropped' || wait.kind === 'unasked') {
    if (isPaused(view)) return not
    const key = wait.kind === 'unasked' ? `unasked ${id}` : `fix-dropped ${id}`
    const ms = spanOf(view, seenOf, key, afterPause(view, wait.since))
    return { ...not, late: ms > FIX_DROPPED_MS, key, ms }
  }
  if (wait.kind === 'fix' && (wait.unrefined ?? null) !== null) {
    if (isPaused(view)) return not
    // B667 (B664's check: an open fix the partner never refines had no follow-up): counted from when the fix was made; late
    // past `openFixMinutes` once the newest refine word about it is older than `checkWordMinutes` (the board's retry,
    // refineGate.mjs FIX_RETRY_MS, had its chance), as review-stuck reads the check words.
    const key = `open-fix ${wait.end}`
    // B985 (X139): while the person's pick on a rebuild of the fix's goal is open, the fix waits for it by design (the refine
    // gate types no word, goalGuard.mjs `rebuildHoldOf`); once it closed, the hour counts from the close.
    const hold = rebuildHoldOf(view.items.get(wait.end), view.goals, view.items)
    if (hold?.ask !== null && hold?.ask !== undefined) return not
    const from = afterPause(view, Math.max(wait.unrefined.since, hold?.closedAt ?? 0))
    const ms = view.now - from - boardOffMs(view, from)
    const words = refineWordsOf(view, wait.end, wait.unrefined.since)
    const last = words.at(-1) ?? null
    const late = ms > view.settings.openFixMinutes * MIN && (last === null || view.now - last.at > view.settings.checkWordMinutes * MIN)
    return { late, key, ms, words }
  }
  if (wait.kind === 'fix' && wait.held !== null) {
    // B1021 (X148): nothing is handed out while a limit is full, and a block by steps that move is a wait the board planned.
    if (isPaused(view) || isFull(view) || waitsOnPurpose(view, wait.end, wait.held, new Set(), wait.end)) return not
    // Counted per why, from when the board first saw this hold (the fix's Since is its move to refined, long before a
    // blocker or an ask may have cleared: B614 refined at 16:39, blocked by B623 until 19:56), and from the end of a full limit.
    const key = `review-held ${wait.end} ${wait.held.slice(0, 80)}`
    const ms = spanOf(view, seenOf, key, null, { floor: limitEndOf(view) })
    return { ...not, late: ms > view.settings.reviewMinutes * MIN, key, ms }
  }
  return null
}

/**
 * 12d. B664 (X8 a third time: B618 → B636 → B654 → B659 and B617 → B631 → B641 → B655 → B661, maps patched four and five
 * times the same way at 46 to 71 of 75, until the person dropped them all): a chain of fixes with three tries or more
 * (resultCheck.mjs `chainTries`) whose newest fix is at work (refined, queued, taken, in progress, waiting on you or in
 * review) with no "Tried before:" line in its what is a third patch of the same way: an incident for the partner, one per
 * chain and newest fix. Its fix the board made open (new: the partner refines it another way) is no case yet.
 */
function chainLong(view) {
  const found = []
  const roots = new Set()
  const atWork = ['refined', 'queued', 'taken', 'in progress', 'waiting on you', 'review']
  for (const item of stepsOf(view).filter(one => valueOf(one, 'Fix of') !== null && atWork.includes(stateOf(one))).sort((a, b) => byId(idOf(b), idOf(a)))) {
    const tries = chainTries(idOf(item), view.items)
    const root = tries[0]
    if (roots.has(root) || ['done', 'dropped'].includes(stateOf(view.items.get(root)))) continue
    roots.add(root)
    const newest = tries.at(-1)
    if (noTriedBefore(item, view.items) === null) continue
    found.push({
      rule: 'chain-long', key: `chain-long ${root} ${newest}`, subject: root,
      text: `${root}: ${tries.length} tries in one chain of fixes, and its newest fix ${newest} names no "Tried before:": a patch of the same way again`,
      evidence: `the chain ${tries.join(' → ')}; ${newest} ${stateOf(item)}, ${valueOf(item, 'Owner') ?? 'no owner'}; roles/partner.md "Two rounds, then another way"`,
    })
  }
  return found
}

/**
 * 12e. B667 (B664's result check, principle 2: an open fix the partner never refines had no follow-up; its refine word
 * went once, probed at +3 h and +2 d): a step in review behind a fix that waits for the partner's refine
 * (resultCheck.mjs `unrefinedFixOf`), late as reviewLateOf judges it for the health summary too: an incident, one per
 * fix, naming the refine words typed and whether the board stopped asking (refineGate.mjs BOARD_TRIES).
 */
function openFix(view, ctx) {
  const found = []
  if (isPaused(view)) return found
  const seen = new Set()
  for (const item of stepsOf(view).filter(one => stateOf(one) === 'review').sort((a, b) => byId(idOf(a), idOf(b)))) {
    const wait = reviewWaitOf(item, view.items, view.held, view.now, view.recaps)
    if (wait?.kind !== 'fix' || (wait.unrefined ?? null) === null || seen.has(wait.end)) continue
    seen.add(wait.end)
    const { late, key, ms, words } = reviewLateOf(view, item, wait, watchOf(ctx))
    if (!late) continue
    const id = idOf(item)
    const arrived = words.filter(one => one.state === 'delivered').length
    const stopped = arrived >= BOARD_TRIES || words.filter(one => one.state === 'failed' || one.state === 'expired').length >= BOARD_TRIES
    found.push({
      rule: 'open-fix', key, subject: wait.end,
      text: `${wait.end} waits ${lasting(ms)} for the partner's refine, and ${id} in review behind it${stopped ? `: the board stopped asking after ${words.length} refine words` : ''}`,
      evidence: `the chain ${[id, ...wait.chain].join(' → ')}; ${wait.end} made ${clockOf(wait.unrefined.since)}, no refine round since; refine words ${words.length === 0 ? 'none' : words.map(one => `${clockOf(one.at)} ${one.state}`).join(', ')}; ${gateOf(view)}`,
    })
  }
  return found
}

/** B868 (X115): what holds the board's refine gate now, for the evidence: the refine asks that are open (step, round, state, since), or that none is. */
const gateOf = view => (view.refineHeld.length === 0 ? 'refine gate free'
  : `refine gate held by ${view.refineHeld.map(one => `${one.id} round ${one.round} (${one.state} since ${clockOf(one.at)})`).join(', ')}`)

/** B667: the refine words about the step `id` from `since` on (the board's and the person's), oldest first. */
function refineWordsOf(view, id, since) {
  return (view.outbox ?? []).filter(message => message?.command === 'refine' && message.about === id && Number.isFinite(message.at) && message.at >= since)
    .sort((a, b) => a.at - b.at)
}

/** A span in words: "45 min", "2 h 10 min". */
const lasting = ms => (ms < HOUR ? `${minutes(ms)} min` : `${Math.floor(ms / HOUR)} h${minutes(ms % HOUR) > 0 ? ` ${minutes(ms % HOUR)} min` : ''}`)
/**
 * B572 (the fix of X24: B522 sat in progress 2 h 36 min, its last checkpoint "report B522" of 19:07 never followed by a
 * report): whether a step in progress has a stale checkpoint, as the rule stale-checkpoint and the health summary read it.
 * 'old': in progress over `checkpointMinutes` with no checkpoint within them (`checkpoint` null: none at all), while its
 * worker's lane says it works (state working: busy, background work, a wait for the partner): a chat that may loop, which
 * only a reader can judge. Signals change 3: the 'report' kind (a checkpoint that said to report, `reportMinutes` ago) is
 * gone, and a holder that stopped is the hand-over's timers' (one "go on" line, then the give-back). Times count from the
 * person's last pause at the earliest, less the time its worker stood suspended for the limit (the review: it cannot
 * write a checkpoint meanwhile). A checkpoint from before the step's current stretch in progress (it waited on you
 * since) counts as none: the stretch counts from its start. Null when it is not late, not in progress, the person
 * pauses, a limit is full, or its worker does not work now (paused for the limit, stopped, asleep). B1302 (X211): also null while
 * a run of the step's folder waits or runs in the PC's test queue (`testQueueOf`), and the quiet time counts from the last pass
 * that saw such a run (`queueSeen` in the late record: when, after the checkpoint). B1571 (X263): also null while the step is
 * blocked by a step not yet done or dropped (`openBlockersOf`; one in review still holds), and once its last blocker ended
 * the quiet time counts from then (`blockEndedAt`). B1601 (X271): also null while a wait on a chat (`Waits on`) stands within
 * `waitOnMinutes` of running time, and once it ended (cleared, or past that limit) the quiet time counts from then (`chatWaitOf`).
 * `{ kind, step, checkpoint, quiet, since, waited }`: `step` how long it has been in progress, `quiet` how long since its last
 * checkpoint (or since the stretch began, without one), `since` (B1593) when the case began: that checkpoint's time, or the
 * stretch's start without one, `waited` (B1601) the wait that ended after it, `{ words, until }` ("blocked by B1582", "waited on
 * chat 1 (its go to land)"), or null.
 */
export function checkpointLate(item, view) {
  // Stop and rethink: the person stopped the topic; its worker saves and hands the step back, a quiet checkpoint is no fault.
  if (stateOf(item) !== 'in progress' || isPaused(view) || isFull(view) || rethinkWords(item) !== null) return null
  const owner = workersOf(view).find(lane => plain(lane.name, view.prefix) === plain(valueOf(item, 'Owner'), view.prefix))
  // The asset wait: while the provider draws, the holder runs no turn and writes no checkpoint: a quiet checkpoint is no fault then.
  if (owner?.state !== 'working' || owner.heldBy === 'asset') return null
  // B1571 (X263: B421 blocked by B1535 on purpose, named after 2 h quiet): a step blocked by a step not yet done or dropped
  // waits as planned; the blocker's own rules cover a stuck wait. No cap: such a wait has no Late of its own (that is `Waits on`'s).
  // Chat 1's review: only while every chain of blockers ends at a step that is blocked by nothing open; a loop (A on B, B on A)
  // has no such end, nobody else's rule names it, so it is named here as before.
  if (waitsOnFreeStep(item, view.items)) return null
  const stretch = stretchOf(item, view, owner)
  if (stretch === null) return null
  const { began, checkpoint, written, counted } = stretch
  // B1302 (X211): the holder's test run waits its turn in the PC's one-at-a-time queue (or runs there): it writes no checkpoint
  // meanwhile (a run waited up to 1 h 45 min), so no case; and the quiet time counts from the last pass that saw it there. The cap
  // (queueExcuseOf): past 3 x checkpointMinutes from the last checkpoint the queue excuses nothing, so a chat that loops on test runs is reported.
  const excused = queueExcuseOf(item, view)
  if (excused.run !== null) return null
  // B1601 (X271: B1577's worker recorded its wait on chat 1 with work block, yet its lane read working, as a background poll
  // keeps a chat working, and the rule named it 4 times): a recorded wait on a chat (`Waits on`) within its limit is a wait on
  // purpose; past the limit the board's own Late on the person's list names it, and the quiet time counts from the limit's end.
  /** B1601: a wait on a chat cleared in the step's History ("no longer waits on chat 1 (its go, since 2026-11-28 13:15)", also after a landing's "landed ...: "). */
  const WAIT_CLEARED = /^-\s+(\d{4}-\d{2}-\d{2} \d{2}:\d{2}(?::\d{2})?)\s+[^:]{1,80}: (?:landed \S+ by .{1,80}? at \d\d:\d\d: )?no longer waits on (.+?)(?: \((.*), since (\d{4}-\d{2}-\d{2} \d{2}:\d{2})\)| at its take)?$/

  /**
   * B1601 (X271): the step's wait on a chat (`Waits on`, waitsOn.mjs), as stale-checkpoint reads it: `{ standing: true, words }` while
   * one stands within the limit (`waitOnMinutes` of the board's running time, as the person's Late counts it: the person's pauses and the
   * board's off spells left out), else `{ standing: false, words, until }`: one still standing past its limit (`until` the limit's end), or
   * the newest that ended (`until` the limit's end or the clear, whichever came first); null for none. `words` for the evidence.
   */
  function chatWaitOf(item, view) {
    const limit = (Number.isInteger(view.settings.waitOnMinutes) && view.settings.waitOnMinutes >= 1 ? view.settings.waitOnMinutes : WAIT_ON_MINUTES) * MIN
    const running = at => view.now - afterPause(view, at) - boardOffMs(view, afterPause(view, at))
    // The wall time at which a wait from `since` reached its limit of running time (the board's off spells and pauses stretch it).
    const limitEnd = since => {
      let low = since
      let high = view.now
      for (let i = 0; i < 32 && high - low > 1000; i += 1) {
        const middle = Math.floor((low + high) / 2)
        if (running(since) - running(middle) >= limit) high = middle
        else low = middle
      }
      return high
    }
    const named = (who, what) => `${who}${what ? ` (${what})` : ''}`
    const standing = waitsOnOf(item)
    if (standing !== null) {
      const words = `waits on ${named(standing.who, standing.what)} since ${clockOf(standing.since)}`
      if (running(standing.since) < limit) return { standing: true, words }
      // Chat 1's review: a wait that still stands past its limit reads as standing, not as ended.
      const until = limitEnd(standing.since)
      return { standing: false, words: `${words}, past its limit at ${clockOf(until)}`, until }
    }
    const cleared = (item.sections?.get('History') ?? []).map(line => WAIT_CLEARED.exec(line)).filter(Boolean).at(-1)
    if (cleared === undefined) return null
    const at = sinceMs(cleared[1])
    if (!Number.isFinite(at)) return null
    const since = sinceMs(cleared[4])
    const until = Number.isFinite(since) && since <= at && running(since) - running(at) >= limit ? limitEnd(since) : at
    return { standing: false, words: `waited on ${named(cleared[2], cleared[3])} until ${clockOf(until)}`, until }
  }
  const chatWait = chatWaitOf(item, view)
  // Chat 1's review: capped like the queue (queueExcuseOf): a wait renewed again and again (unblocked and blocked anew, another chat, a
  // new why) would restart its excuse each time; past QUEUE_EXCUSE_TIMES x checkpointMinutes of running time from the last checkpoint
  // (or the stretch's start) a wait on a chat excuses nothing, neither its standing nor its end, so a chat that loops on waits is named.
  const waitCap = QUEUE_EXCUSE_TIMES * view.settings.checkpointMinutes * MIN
  const waitCapped = chatWait !== null && counted(written ?? began) > waitCap
  if (chatWait?.standing === true && !waitCapped) return null
  // B1571: once its last blocker ended, the quiet time counts from then (its done or dropped Since while still named, or
  // the step's own "no longer blocked by B<n>" line: a done blocker leaves its Blocked by, B574), like the queue's seenAt.
  // B1601: so does a wait on a chat, from its end ("no longer waits on", or its limit), and the case names the wait it had.
  const block = blockEndedAt(item, view.items)
  const ended = [block === null ? null : { words: `blocked by ${block.id} until ${clockOf(block.at)}`, until: block.at }, waitCapped ? null : chatWait]
    .filter(one => one !== null && one.until > (written ?? began)).sort((a, b) => b.until - a.until)[0] ?? null
  const waited = waitCapped ? { words: `${chatWait.words} (a wait excuses at most ${lasting(waitCap)} after the last checkpoint)`, until: null } : ended
  const from = Math.max(written ?? began, excused.seenAt ?? 0, ended?.until ?? 0)
  const quiet = counted(from)
  // B1175 (X196): `stopped` is the time its lane stood stopped since the checkpoint (the quiet time already leaves it out).
  const late = { step: view.now - began, since: written ?? began, checkpoint, quiet, stopped: standingStillMs(view, owner.name, afterPause(view, from)), queueSeen: excused.seenAt !== null && excused.seenAt > (written ?? began) ? excused.seenAt : null, waited }
  return counted(began) > view.settings.checkpointMinutes * MIN && quiet > view.settings.checkpointMinutes * MIN ? { kind: 'old', ...late } : null
}

/** B1571: how deep a chain of open blockers is followed; deeper counts as a loop. */
const BLOCK_CHAIN_DEPTH = 20

/**
 * B1571 (chat 1's review of 3f04f410): whether the step is blocked by open steps (`openBlockersOf`) and every chain of them
 * ends at a step blocked by nothing open, whose own rules watch it. False with no open blocker, or for a loop (the step
 * itself or a step seen before on the same chain comes back, or the chain runs past BLOCK_CHAIN_DEPTH).
 */
function waitsOnFreeStep(item, items) {
  const first = openBlockersOf(item, items)
  if (first.length === 0) return false
  const ends = (id, chain) => {
    if (chain.has(id) || chain.size > BLOCK_CHAIN_DEPTH) return false
    const next = openBlockersOf(items.get(id), items)
    return next.every(one => ends(one, new Set([...chain, id])))
  }
  return first.every(id => ends(id, new Set([valueOf(item, 'Id')])))
}

/**
 * B1571: when the step's last blocker ended: `{ id, at }` (ms), a named one done or dropped (its Since), or its newest "no longer
 * blocked by" line; null for none.
 */
function blockEndedAt(item, items) {
  const named = String(valueOf(item, 'Blocked by') ?? '').match(/\bB\d+\b/g) ?? []
  const ended = named.map(id => items?.get(id)).filter(one => one !== undefined && ['done', 'dropped'].includes(valueOf(one, 'State')))
    .map(one => ({ id: valueOf(one, 'Id'), at: sinceMs(valueOf(one, 'Since')) }))
  const all = [...ended, unblockedOf(item) ?? null].filter(one => one !== null && Number.isFinite(one.at))
  return all.length === 0 ? null : all.reduce((last, one) => (one.at > last.at ? one : last))
}

/**
 * B1302: where a step's stretch in progress stands, for the quiet-time rule and the queue's cap: `began` (its Since), `checkpoint`, `written`
 * (the checkpoint's time when it is from this stretch, else null) and `counted(at)` (the running time since `at`: the person's pauses, the
 * board off and the worker's stopped time left out). Null when its Since is not a time. `owner` the worker's lane, or undefined.
 */
function stretchOf(item, view, owner) {
  const began = sinceMs(valueOf(item, 'Since'))
  if (!Number.isFinite(began)) return null
  const checkpoint = checkpointOf(item)
  const written = Number.isFinite(checkpoint?.at) && checkpoint.at >= began ? checkpoint.at : null
  const counted = at => view.now - afterPause(view, at) - boardOffMs(view, afterPause(view, at)) - (owner === undefined ? 0 : standingStillMs(view, owner.name, afterPause(view, at)))
  return { began, checkpoint, written, counted }
}

/** B1302 (the review of c055ddd2): the queue excuses a quiet step for at most this many times the checkpoint limit, from its last checkpoint (or the start of its stretch). */
const QUEUE_EXCUSE_TIMES = 3

/**
 * B1302 (X211): what the PC's test queue excuses of a step in progress: `{ run, seenAt }` (`testQueueOf`), or none (`{ run: null, seenAt: null }`)
 * once more than QUEUE_EXCUSE_TIMES x checkpointMinutes of running time passed since its last checkpoint: a chat that runs tests again
 * and again without a checkpoint is the loop the rule is for (the longest honest wait, 105 min in the line and 120 min of run, stays
 * under 360 min; X211's 2 h 15 too). Capped, the queue is neither used nor shown, also while a run still goes.
 */
export function queueExcuseOf(item, view) {
  const none = { run: null, seenAt: null }
  const owner = workersOf(view).find(lane => plain(lane.name, view.prefix) === plain(valueOf(item, 'Owner'), view.prefix))
  const stretch = stretchOf(item, view, owner)
  if (stretch === null) return none
  if (stretch.counted(stretch.written ?? stretch.began) > QUEUE_EXCUSE_TIMES * view.settings.checkpointMinutes * MIN) return none
  return testQueueOf(item, view)
}

/**
 * B1302 (X211): a step's place in the PC's test queue (tools/one-at-a-time.mjs, src/testQueue.mjs), from `view.testQueue`
 * (`{ runs, seen }`; none without a look): `run` its run that waits or runs there now (the oldest, or null), the folder being
 * the step's own or its Quality Assurance task's checked step's (`-b<id>`, `isFolderOf`: another step's folder is not it) or, B1593
 * (X268: runs started from the project folder), its label naming the step (`isRunOf`: b1582-mutant2 is B1582's, b15820 not),
 * and `seenAt` the last pass that saw such a run (the supervisor's memory per folder and per label; null never).
 */
export function testQueueOf(item, view) {
  const ids = [idOf(item), valueOf(item, 'Checks')]
  const queue = view.testQueue
  if (queue === undefined || queue === null) return { run: null, seenAt: null }
  // S3, review: a run that goes, then one that waits its turn, before one that waits for an idle PC. B1643: the one rule the worker rows
  // use too (testQueue.mjs `stepRunOf`): of the runs in the line the first in it, no longer the oldest (they differ only for a run that
  // gave way and came back), so a stale-checkpoint line names the run the row shows.
  const run = stepRunOf(queue.runs ?? [], ids)
  const seen = [...(queue.seen ?? new Map())].filter(([key, at]) => Number.isFinite(at) && isSeenKeyOf(key, ids)).map(([, at]) => at)
  return { run, seenAt: seen.length === 0 ? null : Math.max(...seen) }
}

/**
 * B1302: how a step's test run reads in a line of words: "waits in the test queue since 10:58, 1 ahead" or "runs in the test queue since
 * 12:25"; S3: a run of the idle room "waits for an idle PC since 14:02".
 */
export function testQueueWords(run) {
  if (run.state === 'running') return `its test run goes since ${clockOf(run.since)}`
  // P4, core review 4: a run that gave way to a gate says how often, so one that never finishes shows.
  const gave = Number.isInteger(run.gaveWay) && run.gaveWay > 0 ? `, gave way to a gate ${run.gaveWay} time${run.gaveWay === 1 ? '' : 's'}` : ''
  // Chat 1's deadlock of 2026-11-28: a run that gave way settles out of the queue (the tool's settle room) until no gate was seen.
  if (run.settles === true) return `waits for the gates to settle since ${clockOf(run.since)}${gave}`
  return run.idle === true ? `waits for an idle PC since ${clockOf(run.since)}${gave}` : `waits in the test queue since ${clockOf(run.since)}, ${run.ahead} ahead${gave}`
}

/**
 * B572, X80: how long the chat stood suspended for the limit, or was off (not running), between `from` and now, by its
 * timeline's spans: it can write no checkpoint meanwhile. The board's own stops are boardOffMs's.
 */
const STOPPED_STATES = new Set(['suspended', 'off', 'interrupted', 'unknown', 'waiting', 'free'])
function standingStillMs(view, name, from) {
  const spans = view.timeline.find(one => plain(one.chat, view.prefix) === plain(name, view.prefix))?.spans ?? []
  // B1175 (X196): a stopped spell (interrupted, unknown, waiting, free) counts out like suspended and off: only the time the
  // worker's lane read working counts toward a stale checkpoint. A time with no span (before the window) still counts.
  return spans.filter(span => STOPPED_STATES.has(span.state))
    .reduce((sum, span) => sum + Math.max(0, Math.min(span.to ?? view.now, view.now) - Math.max(span.from, from)), 0)
}

/**
 * 13. B572: a step in progress with a stale checkpoint (checkpointLate): one finding per step, so a lasting one counts up as
 * one incident (signals change 6: a newer stale checkpoint of the same step counts the same one).
 */
function staleCheckpoint(view) {
  const found = []
  for (const item of stepsOf(view).sort((a, b) => byId(idOf(a), idOf(b)))) {
    const late = checkpointLate(item, view)
    if (late === null) continue
    const id = idOf(item)
    const { checkpoint } = late
    const who = `${id} in progress for ${lasting(late.step)} (${valueOf(item, 'Owner') ?? 'nobody'})`
    const text = checkpoint === null ? `${who} with no checkpoint` : `${who} with no checkpoint for ${lasting(late.quiet)}`
    found.push({
      // Signals change 6 (Addendum 2; X75 'stale-checkpoint B670 none', X84): the key is the rule and the step only: a newer
      // stale checkpoint of the same step is the same case, which must not read as gone and open again.
      // B1593 (X268: closed at 14:15 as no fault, back at 14:17): its case began at the checkpoint it stands on (or its stretch's
      // start without one), so a close holds while that checkpoint stands (the old case, 2 h); a newer one gone quiet is a new case.
      rule: 'stale-checkpoint', key: `stale-checkpoint ${id}`, subject: id, text, since: late.since,
      evidence: `in progress since ${clockOf(sinceMs(valueOf(item, 'Since')))}; ${checkpoint === null ? 'no checkpoint in its record'
        : `checkpoint ${checkpoint.commit ?? 'none'} · ${checkpoint.next} at ${Number.isFinite(checkpoint.at) ? clockOf(checkpoint.at) : 'a time not known'}`}; worked ${lasting(late.quiet)} since then, stopped ${lasting(late.stopped)} meanwhile${late.queueSeen === null ? '' : `; its test run left the test queue at ${clockOf(late.queueSeen)}`}${late.waited === null ? '' : `; ${late.waited.words}`}`,
    })
  }
  return found
}

// Redesign Part 2: `familyOf` lives in effort.mjs (the hand-out reads it too); kept here for those who import it from here.
export { familyOf }
/** A step's take: its newest History line that took it from the queue (reportLines.mjs `queuedTakeOf`, B1854: the one rule, no pattern of its own). */
function takenAtOf(item) {
  const found = (item.sections?.get('History') ?? []).map(queuedTakeOf).filter(Boolean).at(-1)
  const at = found === undefined ? Number.NaN : sinceMs(found.at)
  return Number.isFinite(at) ? at : sinceMs(valueOf(item, 'Since'))
}

/**
 * B576 (the fix of X26: Worker 5 ran medium while B568 wanted low, 0 min after it took B568, before the main chat could
 * switch it): how the switch of a chat to its step's setting stands, as the rule effort-mismatch and the health summary
 * read it. `runs` and `wants` ("sonnet · medium"), `mismatch` (the effort differs, or the model where the board sets
 * models: `effortRun.model`; a chat whose effort the board does not know is none), `state` from the board's switch
 * (`effortRun` of this step): 'switched' (read back), 'asked' (`askedAt`, `askState`) or 'none'; `takenAt`, and `late`:
 * a mismatch not switched over `switchMinutes` after the take, counted from the end of the person's last pause, while
 * nothing holds the switch (the pause, a full limit). Null for a lane or step it cannot judge.
 */
export function switchOf(lane, item, view) {
  if (lane === undefined || lane === null || item === undefined || item === null) return null
  const id = idOf(item)
  const own = lane.effortRun?.step === id ? lane.effortRun : null
  const effort = chatEffort(lane)
  const family = familyOf(lane.model)
  const want = { family: modelOf(item).family, level: effortOf(item).level }
  const isModelSet = typeof own?.model === 'string'
  const mismatch = effort !== null && (effort !== want.level || (isModelSet && family !== null && family !== want.family))
  // B1160 review 8: a run the app's refusal left unset (`refused`, effort.mjs) is known and quiet: the board decided it runs on.
  // B1282 (X207): a setting read back and lost since (`lost`, effort.mjs): its own state, counted from the loss.
  const lost = own?.isSet !== true && Number.isFinite(own?.lost?.at) && Number.isFinite(own?.lost?.setAt) ? own.lost : null
  const state = own?.isSet === true ? 'switched' : lost !== null ? 'lost' : own?.refused === true ? 'refused' : own?.asked != null ? 'asked' : 'none'
  const takenAt = takenAtOf(item)
  // B1207 (X26 back: B1196 changed to high at 16:12, 22 min after its take, and the rule fired 1 min later): a step whose setting
  // changed after its hand-over (`changed`, effort.mjs) counts its minutes from that change, never from the take.
  const changed = Number.isFinite(own?.changed?.at) ? own.changed : null
  const began = lost !== null ? lost.at : changed === null || !Number.isFinite(takenAt) ? takenAt : Math.max(takenAt, changed.at)
  const from = afterPause(view, began)
  const since = view.now - from - boardOffMs(view, from)
  // B1282: quiet while the loss's set word is being written or is open (waiting, taken).
  const isLostAsking = lost !== null && (lost.asking === true || ['waiting', 'taken'].includes(lost.word?.state))
  const late = mismatch && state !== 'switched' && state !== 'refused' && !isLostAsking && !isPaused(view) && !isFull(view) && Number.isFinite(since) && since > view.settings.switchMinutes * MIN
  return {
    runs: `${family ?? 'a model not known'} · ${effort ?? 'effort not known'}`, wants: `${want.family} · ${want.level}`, mismatch, state,
    askedAt: own?.asked?.at ?? null, askState: own?.asked?.state ?? null, takenAt, since, late,
    changedAt: changed === null || lost !== null || !Number.isFinite(began) ? null : began, handedAs: changed?.fromWords ?? null,
    thenAs: changed?.then ?? null, thenAt: changed?.thenAt ?? null,
    setAt: lost?.setAt ?? null, lostAt: lost?.at ?? null, lostWord: lost?.word ?? null,
  }
}

/**
 * 14. B576: a worker whose model or effort differs from its step's over `switchMinutes` after it took the step, with no
 * switch read back (switchOf): one finding per chat (signals change 6: its step in the text, not the key), which counts up while it lasts.
 */
function effortMismatch(view) {
  const found = []
  for (const lane of workersOf(view)) {
    const item = stepsOf(view).filter(one => ['taken', 'in progress', 'waiting on you'].includes(stateOf(one)) && plain(valueOf(one, 'Owner'), view.prefix) === plain(lane.name, view.prefix))
      .sort((a, b) => byId(idOf(a), idOf(b)))[0]
    const at = switchOf(lane, item, view)
    if (at === null || !at.late) continue
    const id = idOf(item)
    found.push({
      // Signals change 6 (Addendum 2; X110 'effort-mismatch Worker 4 B810'): the key is the rule and the chat only; the step is in the text.
      rule: 'effort-mismatch', key: `effort-mismatch ${lane.name}`, subject: lane.name,
      // B1282 (X207): a setting lost after its read-back says so, with the minutes since the loss.
      text: at.state === 'lost' ? `${lane.name} runs ${at.runs} again since ${clockOf(at.lostAt)} (${minutes(at.since)} min): ${id} was switched to ${at.wants} at ${clockOf(at.setAt)} (read back)`
        : at.changedAt === null ? `${lane.name} runs ${at.runs} ${minutes(at.since)} min after it took ${id}, which wants ${at.wants}`
        : `${lane.name} runs ${at.runs} ${minutes(at.since)} min after ${id} changed to ${at.wants} at ${clockOf(at.changedAt)} (its hand-over asked ${at.handedAs ?? 'another setting'}${at.thenAs === null ? '' : `, then ${at.thenAs} at ${clockOf(at.thenAt)}`})`,
      evidence: at.state === 'lost' ? `took ${id} at ${clockOf(at.takenAt)}; switched to ${at.wants} at ${clockOf(at.setAt)} (read back), runs ${at.runs} again since ${clockOf(at.lostAt)}; ${at.lostWord === null ? 'no set word asked for the loss (no main chat)' : `set word for the loss asked ${clockOf(at.lostWord.at)} (${at.lostWord.state ?? 'not known'})`}; the app's file says ${at.runs}`
        : `took ${id} at ${clockOf(at.takenAt)}${at.changedAt === null ? '' : `; its setting changed at ${clockOf(at.changedAt)}`}; ${at.state === 'asked' ? `switch asked ${clockOf(at.askedAt)} (${at.askState ?? 'not known'}), not read back` : 'no switch asked'}; the app's file says ${at.runs}`,
    })
  }
  return found
}

/**
 * X47, X55, X56: the percent from which a limit's last reading counts as near a stop (the 5-hour limit at
 * `oldReadingFiveHourPercent`, the weekly at `oldReadingWeekPercent`); `settings` may hold only some of the supervisor's
 * settings, the defaults fill the rest. An old reading below it changes no decision: neither the rule old-limit-reading nor
 * the sweep's lookup (index.mjs `limitsOld`) is worth it then.
 */
export const stopLevelOf = (key, settings = {}) => ({ ...SUPERVISOR_DEFAULTS, ...settings })[key === 'fiveHour' ? 'oldReadingFiveHourPercent' : 'oldReadingWeekPercent']
/** Whether a limit's last reading (`limit.used`) is at or over its stop level (`stopLevelOf`). */
export const isNearStop = (limit, key, settings = {}) => Number.isFinite(limit?.used) && limit.used >= stopLevelOf(key, settings)

/**
 * 17. B601 (the fix of X47: at 15:32 both limits showed "read at 14:35" while the pause ran): a limit whose newest
 * reading is older than `oldReadingIncidentMinutes` (60) while a worker works (B645: not while the person pauses; B649: the age counts from the pause's end), when the app's file or a chat
 * should have given a newer one (B632, the fix of X55 and X56: past `oldReadingMinutes` (30) the supervisor chat looks the limits
 * up once with get_usage, which the board reads as a chat reading; under 60 only the health line shows the age). One finding per limit; it clears when a newer reading comes. A limit nothing is
 * known of is the health summary's "not known", not this rule's. X47, X55, X56 (false alarms: readings of 2% and 64%): an old
 * reading changes no decision unless it stands near a stop, so only a last reading of the 5-hour limit at
 * `oldReadingFiveHourPercent` (80) or more, or of the weekly limit at `oldReadingWeekPercent` (90) or more, raises it.
 */
function oldLimitReading(view) {
  const found = []
  // The asset wait: a lane working for the provider's pictures spends nothing of the limits.
  const works = workersOf(view).some(lane => lane.state === 'working' && lane.heldBy !== 'asset')
  // B645: quiet while the person pauses: nothing spends then, a reset is known by its time, and no sweep word is delivered until the resume.
  if (isPaused(view) || !works) return found
  for (const [key, name] of [['fiveHour', '5-hour limit'], ['week', 'weekly limit']]) {
    // B649: counted from the end of the last pause at the earliest, as the other rules: the figure was not stale while nothing spent, and the supervisor's lookup after the resume has its time to land.
    const limit = view.limits?.[key]
    // B727 (X56 reopened 3 min after a 20 h sleep): the board's off time does not count either, as in the other rules; after a wake the supervisor's next lookup comes first.
    const from = Number.isFinite(limit?.at) ? afterPause(view, limit.at) : null
    const counted = from === null ? null : readingAgeMinutes({ at: from + boardOffMs(view, from) }, view.now)
    if (counted === null || counted <= view.settings.oldReadingIncidentMinutes) continue
    // X47, X55, X56: an old low reading changes no decision; only one near a stop matters.
    if (!isNearStop(limit, key, view.settings)) continue
    const stopAt = stopLevelOf(key, view.settings)
    const age = readingAgeMinutes(limit, view.now)
    found.push({
      rule: 'old-limit-reading', key: `old-limit-reading ${key}`, subject: 'board',
      text: `the ${name} was last read ${age} min ago (${clockOf(view.limits[key].at)}), the board steers by an old figure`,
      evidence: `${key} ${Math.round(view.limits[key].used)}% at ${clockOf(view.limits[key].at)}, near a stop (${stopAt}% or more); now ${clockOf(view.now)}; a worker works; threshold ${view.settings.oldReadingIncidentMinutes} min (the supervisor looks the limits up with get_usage past ${view.settings.oldReadingMinutes} min); the app's usage file is written only while the app is in use`,
    })
  }
  return found
}

/**
 * 18. B736 (the limit of X73's fix): the board heard no chat for longer than DEAF_KEEP_MS while chats wrote their
 * conversations (view.mjs `deafNow`): from then on its lanes are read as before (unknown, then off), and this one finding
 * says the board is what is stuck, so a hung board is never hidden behind lanes that keep their last state. B1617 (X258:
 * "heard no chat for 535 min" after a night in which the PC slept 8 h 55 min of it): it counts and prints the board's
 * RUNNING time only (`boardOffMs`, also a gap still open right after a wake, before its gap line is written).
 */
function boardDeaf(view) {
  const open = view.deafNow ?? null
  if (open === null || isPaused(view)) return []
  const off = boardOffMs(view, open.from)
  const ms = view.now - open.from - off
  if (ms <= DEAF_KEEP_MS) return []
  return [{
    rule: 'board-deaf', key: 'board-deaf board', subject: 'board',
    text: `the board heard no chat for ${minutes(ms)} min (since ${clockOf(open.from)}) while chats wrote their conversations`,
    evidence: `no take or report reached the board since ${clockOf(open.from)}; chats wrote their conversations since; the lanes kept their last state for ${minutes(DEAF_KEEP_MS)} min, then read as before${off > 0 ? `; the ${minutes(off)} min the board itself was off are left out` : ''}`,
  }]
}

/** B736: two late answers this close together are a board that does not answer, not one slow call. */
const SLOW_PAIR_MS = 2 * MIN
/** B736: how far back a late answer still counts. */
const SLOW_LOOK_MS = 10 * MIN
/** F9's review: a late answer this long before a popup ask's filing (the call had waited a minute then) is that popup's own call. */
const POPUP_BEFORE_MS = MIN
/** B1891: how far a held call's send and answer may stand off its popup ask's minute and filing (the mod's tick and the filing's write). */
const POPUP_SLACK_MS = 5000
/** A call sent this close after a sleep began (or before) still counts as sent before it. */
const SLEEP_SLACK_MS = 5000
/** Round 3: a stall of the loop can be a hang with the PC awake only under this long, and only for a call sent this long before its end. */
const HANG_MAX_MS = 60 * MIN
const HANG_END_MS = MIN

/** B934: how many of the board's newest stalls the finding cites. */
const SLOW_CITES = 3
const secondsOf = ms => `${clockOf(ms)}:${pad(new Date(ms).getSeconds())}`

/**
 * 19. B736 (X89, the rule the sweep wanted: work health timed out twice in a row): two work calls within 2 minutes that the
 * board answered after the chat's Workers mod had given up on them (view.mjs `lateCalls`, from each call's request id):
 * one finding, naming the longest wait. B934 (X93): its evidence cites the board's newest stalls in that time (the stall
 * log, stalls.mjs: what the board ran while it did not answer), or says the log names none. B1049: a sleep of the PC is no
 * slow board: a call its chat sent before a sleep began and that was answered after it began is not counted (a call sent inside the window proves the PC was awake), and
 * the evidence names the sleep in its own words ("slept: ..."). Round 2: a "sleep" that a counted call was sent inside was a hang with the PC awake: cited under stalls as such, never as slept.
 */
function boardSlow(view) {
  const sleeps = (view.stalls ?? []).filter(isSleep)
  // A call counts unless its chat sent it before a sleep began: the chats sleep with the PC, so a call sent inside the window
  // proves the PC was awake (a hang of the board), however long it waited.
  const duringSleep = call => sleeps.some(sleep => call.at - call.ms <= sleep.at - sleep.ms + SLEEP_SLACK_MS && call.at > sleep.at - sleep.ms)
  // F9's review: a popup ask for a slow board call (state.mjs, work/lists.mjs `boardCallPopups`) and the late answer of that same call are
  // one slow call: a popup counts only when no call was answered late from a minute before its filing to 10 minutes after.
  const answered = (view.lateCalls ?? []).filter(one => typeof one.popup !== 'string')
  const isTwice = popup => answered.some(call => call.at >= popup.at - POPUP_BEFORE_MS && call.at <= popup.at + SLOW_LOOK_MS)
  // B1891 (the result check of B1767, chat 1's review): a call held in its chat's own process (view `heldCalls`) is no late call, and the popup
  // ask its chat filed for it once it waited a minute is its own too. Tied to its own call: the same chat, sent by the popup's minute
  // (`popup.at - popup.ms`, give or take POPUP_SLACK_MS), still waiting at the filing (answered from POPUP_SLACK_MS before it to 10 min after);
  // one held call takes away at most one popup, the oldest it fits.
  const heldLeft = [...(view.heldCalls ?? [])]
  const ownHeld = new Set((view.lateCalls ?? []).filter(one => typeof one.popup === 'string').sort((a, b) => a.at - b.at).filter(popup => {
    const index = heldLeft.findIndex(call => typeof popup.chat === 'string' && call.chat === popup.chat && call.sent <= popup.at - popup.ms + POPUP_SLACK_MS
      && call.at >= popup.at - POPUP_SLACK_MS && call.at <= popup.at + SLOW_LOOK_MS)
    if (index === -1) return false
    heldLeft.splice(index, 1)
    return true
  }))
  const recent = (view.lateCalls ?? []).filter(one => view.now - one.at <= SLOW_LOOK_MS && !duringSleep(one) && !(typeof one.popup === 'string' && (isTwice(one) || ownHeld.has(one)))).sort((a, b) => a.at - b.at)
  if (!recent.some((one, index) => index > 0 && one.at - recent[index - 1].at <= SLOW_PAIR_MS)) return []
  const worst = Math.max(...recent.map(one => one.ms))
  const inLook = (view.stalls ?? []).filter(one => view.now - one.at <= SLOW_LOOK_MS).sort((a, b) => a.at - b.at)
  // Round 2: a "sleep" that a counted call was sent inside was a hang with the PC awake: cited as a hang, never as slept.
  // Round 3: only a window under an hour can be a hang, and a call proves it only when sent over a minute before its end (a call sent
  // at the wake tick of a real night proves nothing).
  const awake = sleep => sleep.ms < HANG_MAX_MS && recent.some(call => call.at - call.ms > sleep.at - sleep.ms + SLEEP_SLACK_MS && call.at - call.ms < sleep.at - HANG_END_MS)
  const hangs = inLook.filter(one => isSleep(one) && awake(one))
  const stalls = inLook.filter(one => !isSleep(one) || awake(one)).slice(-SLOW_CITES)
  const slept = inLook.filter(one => isSleep(one) && !awake(one)).slice(-SLOW_CITES)
  const stallLine = one => (hangs.includes(one) ? `the loop blocked ${minutes(one.ms)} min to ${secondsOf(one.at)}; calls were sent inside it: not a sleep` : stallWords(one, secondsOf))
  return [{
    rule: 'board-slow', key: 'board-slow board', subject: 'board',
    text: `the board did not answer for ${Math.round(worst / 1000)} s: ${recent.length} work calls in ${minutes(SLOW_LOOK_MS)} min ${recent.some(one => typeof one.popup === 'string') ? 'stuck over a minute or answered' : 'answered'} after the chat gave up`,
    // B1631: the cause first: the record keeps INCIDENT_EVIDENCE_CHARS and its readers less, and the stalls' words may be long.
    evidence: [
      causeWords(view.slowCause ?? null),
      recent.slice(-6).map(one => (typeof one.popup === 'string' ? `a popup ask for a slow board call (${one.popup}) at ${clockOf(one.at)}` : `answered ${clockOf(one.at)} after ${Math.round(one.ms / 1000)} s`)).join('; '),
      stalls.length === 0 ? `the stall log names no stall in ${minutes(SLOW_LOOK_MS)} min` : `stalls: ${stalls.map(stallLine).join('; ')}`,
      slept.length === 0 ? null : `slept: ${slept.map(one => stallWords(one, secondsOf)).join('; ')}`,
    ].filter(Boolean).join('. '),
  }]
}

// B1535: a part of a call as the evidence names it (callTrace.mjs `PARTS`); B1718: its words and a wait's live in callTrace.mjs.

/**
 * B1535 (X93): the cause of the slow calls, so a full PC and a busy board read apart: where they waited, the board's own CPU over
 * their time (near 100% the board computed; low, it waited for the PC or the disk), the loop's longest hold, the PC's CPU and its
 * busiest programs then, and where the state was built. Null without slow calls in the trace.
 */
function causeWords(cause) {
  if (cause === null || cause === undefined) return null
  // B1767: the slow calls held in the chats' own processes (callTrace.mjs heldInChat) are named apart, never as the board's. Chat 1's review,
  // finding 4: the trace knows only the calls the board finished (a popup's call, or one never answered, has no line), so the words claim
  // nothing of the others.
  if (!(cause.calls > 0)) return cause.held?.calls > 0 ? `cause: of the slow calls the board finished since ${secondsOf(cause.from)}, none waited in the board; ${heldCallWords(cause.held, { more: false })}` : null
  const held = cause.held?.calls > 0 ? `; ${heldCallWords(cause.held)}` : ''
  const share = cause.boardShare
  const verdict = !Number.isFinite(share) ? null : share >= 70 ? 'the board computed' : share <= 30 ? 'the board waited for the PC or the disk' : 'the board computed part of it'
  return `cause: ${cause.calls} slow call${cause.calls === 1 ? '' : 's'} since ${secondsOf(cause.from)}`
    + (cause.parts.length === 0 ? '' : ` waited in ${cause.parts.map(([part, pct]) => `${PART_WORDS[part] ?? part} ${pct}%`).join(', ')}`)
    + slowWords(cause)
    + (Number.isFinite(share) ? `; the board's own CPU${cause.build === 'thread' ? ' (its build thread included)' : ''} was ${share}% of their time (${verdict})` : '')
    + (Number.isFinite(cause.loopMax) ? `; the loop held up to ${(cause.loopMax / 1000).toFixed(1)} s` : '')
    + (Number.isFinite(cause.cpuMax) ? `; the PC's CPU up to ${cause.cpuMax}%` : '')
    + (cause.pc !== null && cause.pc !== undefined && cause.pc.top.length > 0 ? `; busiest at ${secondsOf(cause.pc.at)}: ${cause.pc.top.map(one => `${one.name} ${one.cores} cores`).join(', ')}` : '')
    + (cause.build === 'loop' ? '; the newest state was built in the loop (its thread failed)' : cause.build === 'thread' ? '; the state is built in its thread' : '')
    + holderWords(cause.holders)
    // B1718: the two probes: node's file threads full, or a file held (callTrace.mjs `fsWhyOf`).
    + fsWhyWords(cause.fsWhys)
    + held
}

/** B1718: how many slow calls saw node's file threads full, and how many a held file, by the two probes. */
function fsWhyWords(whys) {
  const said = [whys?.threads > 0 ? `${whys.threads} waited for node's file threads` : null, whys?.disk > 0 ? `${whys.disk} for a file the disk or another program held` : null].filter(Boolean)
  return said.length === 0 ? '' : `; by the file probes ${said.join(', ')}`
}

/** B1718: what the group's calls waited for most inside that part (callTrace.mjs `callCause`, its words `callWaitWords`); nothing for calls traced before B1718. */
const groupWaitWords = one => (typeof one.wait !== 'string' ? '' : ` (${callWaitWords(one.wait, one.waitPct)})`)

/** B1631: the most characters of the named slow actions; the rest of what the incident keeps is for the cause's other words. */
const SLOW_WORDS_CHARS = INCIDENT_EVIDENCE_CHARS - 700

/**
 * B1598 (X93, its fifth return), B1631: every slow action by where its calls waited most, the longest waited first ("slow turn-ended:
 * the hand-over's decide 78% of 16 calls, 6 in flight at most, up to 9 state rebuilds in one call; slow take: ..."), and the hand-over
 * decisions that read the state anew with why (callTrace.mjs `slowCause`), so every slow call is named by code. Past SLOW_WORDS_CHARS
 * the last ones are named by their action and part alone (B1718: and the wait, "also slow: take (the store: git), ..."), so none is left out; only when
 * even those do not fit, the rest is counted ("and 3 more").
 */
function slowWords(cause) {
  const slow = Array.isArray(cause.slow) ? cause.slow : []
  const full = slow.map(one => [
    `slow ${one.action}: ${one.part === null || !Number.isFinite(one.pct) ? 'no part marked' : `${PART_WORDS[one.part] ?? one.part} ${one.pct}%`}${groupWaitWords(one)} of ${one.calls} call${one.calls === 1 ? '' : 's'}`
      // B1749 (X93): how many of them waited for a whole read because a write came since the last one (callTrace.mjs `slowActionsOf`).
      + (one.afterWrite > 0 ? `, ${one.afterWrite} after a write` : ''),
    Number.isFinite(one.inFlight) ? `${one.inFlight} in flight at most` : null,
    !Number.isFinite(one.rebuilds) ? null : one.rebuilds === 0 ? 'no state rebuild' : `up to ${one.rebuilds} state rebuild${one.rebuilds === 1 ? '' : 's'} in one call`,
  ].filter(Boolean).join(', '))
  // B1718 (chat 1's review, finding 11): with the wait, so two groups of one action and part never read alike.
  const short = slow.map(one => `${one.action} (${one.part === null ? 'no part marked' : PART_WORDS[one.part] ?? one.part}${typeof one.wait === 'string' ? `: ${callWaitWords(one.wait)}` : ''})`)
  // The first `count` in full, the others up to `named` by action, part and wait alone, the rest counted.
  const wordsOf = (count, named) => {
    const rest = [...short.slice(count, named), ...(named < slow.length ? [`and ${slow.length - named} more`] : [])]
    return [...full.slice(0, count), ...(rest.length === 0 ? [] : [`also slow: ${rest.join(', ')}`])]
  }
  const fits = list => list.join('; ').length <= SLOW_WORDS_CHARS
  let count = slow.length
  while (count > 0 && !fits(wordsOf(count, slow.length))) count -= 1
  let named = slow.length
  while (named > count && !fits(wordsOf(count, named))) named -= 1
  const words = wordsOf(count, named)
  if (Array.isArray(cause.decideWhys) && cause.decideWhys.length > 0) words.push(`hand-overs decided after a whole read: ${cause.decideWhys.map(([why, count]) => `${why} ${count}`).join(', ')}`)
  return words.length === 0 ? '' : `; ${words.join('; ')}`
}

/**
 * B1579 (X93): who held the loop in the loop stalls since the first slow call (callTrace.mjs `holdersOf`): a part of the state rebuild
 * by its marks, or another job of the board (sync, self-update, accept-cards, check:<step>, ...).
 */
function holderWords(holders) {
  if (!Array.isArray(holders) || holders.length === 0) return ''
  const named = holders.map(([holder, count]) => {
    // B1603: a part of another job's marks is '<job>:<part>' (callTrace.mjs `holdersOf`), named by the marks' one table of words.
    const [job, part] = holder.includes(':') ? [holder.slice(0, holder.indexOf(':')), holder.slice(holder.indexOf(':') + 1)] : [null, holder]
    const who = holder.startsWith('job:') ? (holder === 'job:' ? 'nothing named' : `the job ${holder.slice(4)}`) : heldWords({ job: job ?? undefined, part })
    return `${who} ${count}`
  })
  return `; the loop stalls then were held by ${named.join(', ')}`
}

/** B742, B984: how long a worker may keep working after the board's week-stop word reached it before the rule opens. */
const WEEK_STOP_WAIT_MS = 20 * MIN

/**
 * 20. B742 (X95, X96, the rule the sweep wanted: at 98% of the week Workers 2, 3 and 5 worked on from 22:20 to 22:32 with no
 * lane suspended): the week stands at the person's stop line (view.limits.week: `level` full, `used` from `stopAt`), the board
 * told a working worker to stop (the word `week-stop` in the outbox), and it still works 20 min of running time after that
 * word reached it (the pause and the board's off time do not count). B984 (X138: Worker 4 paused at once when its word
 * arrived, but an expired word of the week before timed it from 09:56): the word that counts is the worker's newest word of
 * this week's reset that was delivered (`deliveredAt`); an older week's word or one not delivered is no case (rule
 * `undelivered` watches those). Timed from the delivery alone, a key for each word. A lane that works is no pause, so another
 * lane being suspended silences nobody. One finding for each late worker; the word is never typed twice (a safe point takes minutes).
 */
function weekStopIgnored(view, ctx) {
  const week = view.limits?.week ?? null
  if (isPaused(view) || week === null || week.level !== 'full' || !Number.isFinite(week.used) || !Number.isFinite(week.stopAt) || week.used < week.stopAt) return []
  const resets = Number.isFinite(week.resetsAt) ? week.resetsAt : null
  const found = []
  for (const lane of workersOf(view).filter(one => one.state === 'working' && one.heldBy !== 'asset')) {
    const word = (view.outbox ?? [])
      .filter(sent => sent.command === 'week-stop' && sent.to === lane.name && (sent.weekResets ?? null) === resets && sent.state === 'delivered' && Number.isFinite(sent.deliveredAt))
      .reduce((a, b) => (a === null || b.deliveredAt > a.deliveredAt ? b : a), null)
    if (word === null) continue
    const ms = lasted(view, ctx, `week-stop-ignored ${lane.name} ${word.id}`, afterPause(view, word.deliveredAt))
    if (ms <= WEEK_STOP_WAIT_MS) continue
    found.push({
      rule: 'week-stop-ignored', key: `week-stop-ignored ${lane.name} ${word.id}`, subject: lane.name,
      text: `the week is at ${Math.round(week.used)}%, its stop line is ${week.stopAt}%, and ${lane.name} still works ${minutes(ms)} min after the board's word to stop`,
      evidence: `week ${Math.round(week.used)}% (stop line ${week.stopAt}%); the board's word to stop reached ${lane.name} at ${clockOf(word.deliveredAt)}, ${minutes(ms)} min ago; no pause note since; threshold ${minutes(WEEK_STOP_WAIT_MS)} min`,
    })
  }
  return found
}

/**
 * B758: how long the board may take to read a figure the app wrote: a give or a start sent this soon after the figure's own
 * time may have gone before the board saw it, which is no fault of the stop line.
 */
const FIVE_HOUR_READ_MS = 2 * MIN

/**
 * B758: the time of the board's give (api.mjs `give`), from its History line, or undefined. B1727 (entry 27): only that move, read whole
 * (reportLines.mjs `givenToOf`), so a landing's or a sync check's line that repeats "→ queued (given by the board to " is no give.
 */
const givenAtOf = line => givenToOf(line)?.at

/**
 * 21. B758 (X99, the rule the sweep wanted: at 99% of the 5-hour limit with its reset 25 min off, B744, B743 and B746 were given
 * at 12:25 to 12:28 and Workers 1 to 3 started): the 5-hour limit stands at its stop line (view.limits.fiveHour: `level` full,
 * `used` from `stopAt`; limits.mjs holds it only while the reset is over 10 min off, or at 100), and the board gave a step (the
 * step's History line "refined → queued (given by the board to <chat>)", not the later line that tells the chat) or started a
 * worker (a `start` or `spawn` word of the hand-out, which carries `reported`) after the figure was read. One finding naming
 * them; it clears when the limit leaves its stop line.
 */
function fiveHourStopIgnored(view) {
  const five = view.limits?.fiveHour ?? null
  if (isPaused(view) || five === null || five.level !== 'full' || !Number.isFinite(five.used) || !Number.isFinite(five.stopAt) || five.used < five.stopAt || !Number.isFinite(five.at)) return []
  const after = afterPause(view, five.at + FIVE_HOUR_READ_MS)
  const sent = (view.outbox ?? []).filter(word => Number.isFinite(word.at) && word.at > after && ['failed', 'expired', 'dropped'].includes(word.state) === false)
  const gives = stepsOf(view).flatMap(item => (item.sections?.get('History') ?? []).map(givenAtOf)
    .filter(stamp => stamp !== undefined && sinceMs(stamp) >= after).map(stamp => ({ about: idOf(item), at: sinceMs(stamp) })))
  const starts = sent.filter(word => (word.command === 'start' || word.command === 'spawn') && Number.isFinite(word.reported))
  if (gives.length === 0 && starts.length === 0) return []
  const names = [...gives.map(word => `${word.about} at ${clockOf(word.at)}`), ...starts.map(word => `${word.command === 'start' ? `start of ${word.about}` : 'a new worker'} at ${clockOf(word.at)}`)]
  return [{
    rule: 'five-hour-stop-ignored', key: 'five-hour-stop-ignored board', subject: 'board',
    text: `the 5-hour limit is at ${Math.round(five.used)}%, its stop line is ${five.stopAt}%, and the board still gave or started: ${names.join(', ')}`,
    evidence: `5-hour ${Math.round(five.used)}% read at ${clockOf(five.at)} (stop line ${five.stopAt}%${Number.isFinite(five.resetsAt) ? `, resets ${clockOf(five.resetsAt)}` : ', reset not known'}); sent after that: ${names.join('; ')}`,
  }]
}

/** T8.5 step 4: an envelope's outcome in a few words, for the evidence. */
const outcomeWords = outcome => (outcome === null || outcome === undefined ? 'no outcome'
  : ['cleared', 'set', 'typed', 'restarted'].filter(one => outcome[one] === true || outcome[one] === false).map(one => `${one} ${outcome[one] ? 'yes' : 'no'}`).join(', ') + (outcome.background === true ? ', background work ran' : ''))

/**
 * 29. T8.5 step 4 (the spec 2026-10-31-handover-design.md, "What the Supervisor rules become"; in place of not-cleared and
 * the clear part of skip-repeats for a worker on the sequence): a worker on the sequence HELD (its lane's `handover`: its
 * last envelope failed, its clear, its set or its restart did not run; its task went back at once) for longer than
 * `notClearedMinutes` of the board's running time (the pause, the board off and the stretches it heard no chat left out),
 * from the envelope's failure. One finding per worker and report, with the Workers mod's why. Only workers on the sequence.
 */
function handoverHeld(view, ctx) {
  const found = []
  if (isPaused(view)) return found
  for (const lane of workersOf(view).filter(one => one.onSequence === true)) {
    if (lane.handover?.state !== STATES.HELD) continue
    // The lazy clear (Task 4, D4; the Task 4 review): never on a clear outcome, by decide itself: it holds only on a failed
    // envelope (failedOf), and a clear owed while its line went in is none (isClearOwedOnly): the lane's HELD is the fact.
    const failed = envelopesOf(view.outbox, lane.name, view.prefix).filter(one => one.state === 'failed').at(-1) ?? null
    const since = [failed?.settledAt, failed?.failedAt, failed?.at].find(Number.isFinite) ?? null
    const report = lane.clearOwed?.step ?? failed?.clear?.step ?? failed?.step ?? failed?.id ?? 'its last report'
    // The lead's live check (2026-11-02, order C): the key is the rule and the chat, not the step: the same fault (a worker
    // that cannot clear) reopens its one alarm; keyed per step, X132 and X133 read fixed while Workers 3 and 4 were held
    // anew. The report stays in the evidence.
    const key = `handover-held ${lane.name}`
    const ms = lasted(view, ctx, key, since === null ? null : afterPause(view, since), { heard: true })
    if (ms <= view.settings.notClearedMinutes * MIN) continue
    const why = lane.handover.why ?? 'no reason given'
    const told = failed === null ? 'no failed envelope in the outbox'
      : `envelope ${failed.id} (${failed.kind ?? 'task'}${typeof failed.step === 'string' ? ` ${failed.step}` : ''}) out at ${clockOf(failed.at)}, failed at ${since === null ? 'a time not known' : clockOf(since)}: ${outcomeWords(failed.outcome)}; the Workers mod's why: ${failed.outcome?.why ?? failed.why ?? 'none'}`
    found.push({
      rule: 'handover-held', key, subject: lane.name, ...(since === null ? {} : { since }),
      text: `${lane.name} held ${minutes(ms)} min: ${why}`,
      evidence: `${told}; last report ${report}; its report now: ${lane.report?.state ?? 'none'}${lane.report?.background === true ? ' with background work' : ''}; released by its next turn's end, or its report going idle with nothing in the background`,
    })
  }
  return found
}

/**
 * The lazy clear (Task 4, R6 with D7): a worker on the sequence whose last three hand-overs that asked a clear all settled
 * cleared:false with the Workers mod's clearWhy (0.31.0's: its line went anyway, so nothing holds it). One finding per chat,
 * keyed `clear-owed-repeat <chat>`, judged by the Supervisor as any; a refusal under the person's pause and a 0.30.0 failed
 * clear (no clearWhy) are not counted (`clearOutcomesOf`); a clear that ran ends the run. Two in a row: none.
 */
function clearOwedRepeat(view) {
  const found = []
  for (const lane of workersOf(view).filter(one => one.onSequence === true)) {
    // The Task 4 review: only while the clear is still owed (the person's /clear or a late `cleared` stage met it: none).
    if ((lane.clearOwed ?? null) === null) continue
    const last = clearOutcomesOf(envelopesOf(view.outbox, lane.name, view.prefix)).slice(-CLEAR_OWED_RUN)
    if (last.length < CLEAR_OWED_RUN || last.some(one => one.isCleared)) continue
    const settled = one => [one.envelope.settledAt, one.envelope.deliveredAt, one.envelope.failedAt, one.envelope.at].find(Number.isFinite) ?? null
    const since = settled(last[0])
    found.push({
      rule: 'clear-owed-repeat', key: `clear-owed-repeat ${lane.name}`, subject: lane.name, ...(since === null ? {} : { since }),
      text: `${lane.name}'s clear did not run at its last ${CLEAR_OWED_RUN} hand-overs in a row: ${last.at(-1).clearWhy}`,
      evidence: last.map(one => `envelope ${one.envelope.id} (${one.envelope.step ?? 'no task'}, its clear after ${one.envelope.clear?.step ?? 'a step'}) settled ${settled(one) === null ? 'at a time not known' : clockOf(settled(one))}: ${one.clearWhy}`).join('; '),
    })
  }
  return found
}
/** The lazy clear: how many hand-overs in a row whose clear did not run open clear-owed-repeat. */
const CLEAR_OWED_RUN = 3

/** T8.5 step 4: how far back a fired net still counts as a finding (one per envelope, so its incident counts it once). */
const UNANSWERED_LOOK_MS = DAY

/** A History line's stamp and who wrote it: "- 2026-11-02 11:10 server: queued → taken (for Worker 1)". */
const HISTORY_WHO = /^-\s+(\d{4}-\d\d-\d\d \d\d:\d\d(?::\d\d)?) ([^:]{1,80}):\s*(.*)$/
/** An old give's words ("given to <chat>", "given by the board to <chat>"): before the board wrote a give as a move. */
const GIVEN_WORDS = /^given (?:by the board )?to\b/
/**
 * Change 4's follow-up: whether a step was handled after `since`: a History line after it that moves the step, gives it to a worker
 * ("given by the board to", "given to"), or is the person's. Null item: not handled.
 * B1714 (entry 1 of logs/b1642-other-patterns.md): a move is the line's own words (reportLines.mjs `moveOf`), a give its words' start
 * (`wordsOf`), never an arrow anywhere in a line: a checkpoint ("landed → mutant ..."), a check line that quotes one, "Touches corrected:
 * a → b" or "owner renamed a → b" moves and gives nothing. Failing would look like: a net's incident that a chat's checkpoint hides, or
 * one that comes back after its step was taken.
 */
function handledSince(item, since, name = null) {
  if (item === null || item === undefined || !Number.isFinite(since)) return false
  return (item.sections?.get('History') ?? []).some(entry => {
    const found = HISTORY_WHO.exec(entry)
    if (found === null) return false
    const at = sinceMs(found[1])
    if (!Number.isFinite(at) || at <= since) return false
    const move = moveOf(entry)
    // The board's own take-back from that worker, which can come after the net's mark (its own, or a pause's, a limit's or a
    // suspended worker's when the net's failed: chat 1's review of B1703, finding 6): it handles nothing. B1714: its move's why, by
    // its own first words (api.mjs `giveBack`: "→ refined (taken back from <chat>: <why>)"), the board's line only.
    if (name !== null && writerOf(entry) === 'server' && move?.to === 'refined' && move.why?.startsWith(`taken back from ${name}: `) === true) return false
    return found[2].trim().toLowerCase() === 'person' || move !== null || GIVEN_WORDS.test(lineWordsOf(entry))
  })
}

/**
 * 30. T8.5 step 4 (in place of not-taking for a worker on the sequence): the hand-over's one net fired: an envelope that
 * had no outcome, no take and no turn's end for `NET_MS` (10 min) of the board's running time (`netAt` on the envelope,
 * handoverBoard.mjs); its task went back once and the worker shows "did not answer its hand-over". One finding per
 * envelope, for a day after the net. Only workers on the sequence.
 */
function handoverUnanswered(view) {
  const found = []
  for (const lane of workersOf(view).filter(one => one.onSequence === true)) {
    for (const envelope of envelopesOf(view.outbox, lane.name, view.prefix)) {
      if (!Number.isFinite(envelope.netAt) || view.now - envelope.netAt > UNANSWERED_LOOK_MS) continue
      // Fix 0.31.0 (part 4, X141 counted ba127291 104 times): a lone clear from before 0.31.0 that the board's start sweep has settled
      // (closeClearOnly: dropped, with its own why) is no miss any more. Not every dropped envelope: the net closes its own waiting
      // envelope dropped (why UNANSWERED_WHY, or none), and that one is the very miss this rule names.
      if (envelope.state === 'dropped' && [CLEAR_ONLY_CLOSED_WHY, CLEAR_ONLY_TAKEN_WHY].includes(envelope.why)) continue
      // B1033 (X141 counted 111 times on a take that never settled): an envelope settled delivered after the net (a late
      // answer, or the outbox sweep's net for a clear that went alone) was answered: it is no miss any more.
      if (envelope.state === 'delivered') continue
      // Change 4's follow-up (2026-11-02, X119 counted 71 times hours after its net): a miss whose task was handled since
      // (taken, given to another worker, moved or touched by the person) is not found again: its look ends at that move.
      if (typeof envelope.step === 'string' && handledSince(view.items?.get(envelope.step), envelope.netAt, lane.name)) continue
      // The net counts once its step is back: until then the pass takes it back again at each look, and its failure shows.
      if (typeof envelope.step === 'string' && isQueuedFor(view.items ?? new Map(), envelope.step, lane.name, view.prefix)) continue
      // The key (2026-11-02, the lead's defect note after change 4: a key with the wake record's spell took a lane or report
      // time, so the same misses opened again at every lane change, X124-X130 in 17 minutes): the rule, the chat and the
      // envelope's id, which never changes. One finding per envelope; a bounce through four workers is four misses.
      const key = `handover-unanswered ${lane.name} ${envelope.id}`
      const step = typeof envelope.step === 'string' ? envelope.step : null
      found.push({
        rule: 'handover-unanswered', key, subject: lane.name, since: envelope.at,
        text: `${lane.name} ${UNANSWERED_WHY}${step === null ? '' : ` (${step})`} within ${minutes(NET_MS)} min${step === null ? '' : `; ${step} went back on the list`}`,
        evidence: `envelope ${envelope.id} (${envelope.kind ?? 'task'}${step === null ? '' : ` ${step}`}) out at ${clockOf(envelope.at)}, ${envelope.state}${envelope.clear ? `, with the clear after ${envelope.clear.step ?? 'its report'}` : ''}; the net fired at ${clockOf(envelope.netAt)}; its lane now: ${lane.handover?.state ?? 'not known'}; its report: ${lane.report?.state ?? 'none'}${Number.isFinite(lane.report?.since) ? ` since ${clockOf(lane.report.since)}` : ''}`,
      })
    }
  }
  return found
}

/** The board's local date of a time, YYYY-MM-DD. */
const dayOfMs = ms => `${new Date(ms).getFullYear()}-${pad(new Date(ms).getMonth() + 1)}-${pad(new Date(ms).getDate())}`

/**
 * The start-up check (2026-11-05): whether the newest check (finished, its read not cut short) lists the chat under a cause it names in
 * its own incident (check-unreachable): the other account, a restart to do, or no chat. Then the per-chat wake rules say nothing of it.
 */
const CHECK_CAUSES = [
  { cause: 'account-switch', field: 'elsewhere', words: `your chats are in ${OTHER_ACCOUNT_TAIL}` },
  { cause: 'restart-needed', field: 'restartNeeded', words: RESTART_WHY },
  { cause: 'not-joined', field: 'notJoined', words: "chat runs but is not on the board's list: it must re-join" },
  { cause: 'no-chat', field: 'nowhere', words: 'no chat in the app: open one from the board' },
]
// Review 2 (4): while a check runs, the last finished result still stands (the runner's view keeps its lists), so the per-chat rules do not file in those seconds.
const isCheckFresh = view => view.check !== null && view.check?.tooSlow !== true
const listedByCheck = (view, chat) => isCheckFresh(view) && CHECK_CAUSES.some(one => (view.check[one.field] ?? []).includes(chat))

/**
 * The start-up check, plan task 6: ONE incident per CAUSE (key "check-unreachable <cause>", the same while the cause lasts, so the board
 * counts it and never files it again), naming every chat the last check could not reach for that cause. It stands while the check
 * lists the cause; the next check that lists nobody under it makes the finding absent, and the gone clock closes the incident.
 */
function checkUnreachable(view) {
  if (!isCheckFresh(view)) return []
  return CHECK_CAUSES.filter(one => (view.check[one.field] ?? []).length > 0).map(one => ({
    rule: 'check-unreachable', key: `check-unreachable ${one.cause}`, subject: 'board',
    text: `${one.words}: ${view.check[one.field].join(', ')}`,
    evidence: [`the check at ${clockOf(view.check.at)} (${view.check.trigger ?? 'start'}) listed them: ${view.check.line ?? ''}`],
  }))
}

/**
 * Signals change 4, B908 (decision 7; X119-X121: the launches of 10:32-11:08 that started nothing): a chat the board could
 * not wake: its wake failed on every path it could take (state.mjs lane `wake.final`: the app did not start it on a launch,
 * and no message reached it, or it has no id). One finding per chat and spell, with what was tried and when.
 */
function wakeFailed(view) {
  // P2.1: while nothing runs that could wake a chat (one finding of its own), a wake that failed on the launch alone is that one fact.
  const nothing = nothingRuns(view)
  return wakeLanesOf(view).filter(lane => lane.wake?.state === 'failed' && lane.wake.final === true && !listedByCheck(view, lane.name) && !(nothing && launchOnly(lane))).map(lane => {
    const attempts = Array.isArray(lane.wake.attempts) ? lane.wake.attempts : []
    const tried = attempts.length === 0 ? [lane.wake.why === 'no id' ? 'the board has no id to reach it' : lane.wake.why ?? 'no reason given'] : triedWords(attempts, clockOf)
    return {
      rule: 'wake-failed', key: `wake-failed ${lane.name} ${lane.wake.spell ?? 'none'}`, subject: lane.name,
      ...(Number.isFinite(attempts[0]?.at) ? { since: attempts[0].at } : {}),
      text: `could not wake ${lane.name}: ${tried.join('; ')}`,
      evidence: attempts.length === 0 ? `no attempt: ${lane.wake.why ?? 'none'}` : attempts.map(one => `${one.path} at ${clockOf(one.at)} by ${one.by}${Number.isFinite(one.sentAt) ? `, sent ${clockOf(one.sentAt)}` : ''}: ${one.verdict ?? 'pending'}${one.why ? ` (${plainWhy(one.why)})` : ''}`).join('; '),
    }
  })
}

/** B1271: a start word waiting this long for its chat while that chat is idle is a finding. */
export const START_UNTAKEN_MS = 10 * MIN

/**
 * B1271 (X203, 2026-11-19 20:35-21:40): a chat's start is untaken START_UNTAKEN_MS while the chat its word waits with runs idle: the hands
 * that may send did not take it (refused, or none claims) and that chat's model is never given it. The reconciler renews the start word in
 * every 10-minute window and the sweep drops the old one (chat 1's review 3: no single word waits 10 minutes), so the age is the chain's:
 * from the oldest start word of the chat since its last one that was taken or delivered, and since its sleep began. One finding per chain,
 * keyed by its first word; the paused board says nothing. B1277 (chat 1's review of B1271): only running time counts (from the end of the
 * person's last pause, less the board's off time), and an open courier carry word of one of the chain's start words silences it.
 */
function startUntaken(view) {
  if (isPaused(view)) return []
  const laneOf = name => [...(view.lanes ?? []), view.partner, view.helper, view.supervisor, view.owner].find(lane => lane?.name === name) ?? null
  const starts = (view.outbox ?? []).filter(word => word?.command === 'start' && typeof word.about === 'string' && Number.isFinite(word.at)).sort((a, b) => a.at - b.at)
  const waiting = [...new Set(starts.filter(word => word.state === 'waiting').map(word => word.about))]
  return waiting.flatMap(about => {
    const target = laneOf(about)
    const sleep = Number.isFinite(target?.wake?.spell) ? target.wake.spell : -Infinity
    const own = starts.filter(word => word.about === about && word.at >= sleep)
    const lastTaken = own.findLastIndex(word => ['taken', 'delivered'].includes(word.state))
    const chain = own.slice(lastTaken + 1)
    const word = chain.findLast(one => one.state === 'waiting')
    const to = laneOf(word?.to)
    if (word === undefined || chain.length === 0 || to?.isRunning !== true || to.report?.state !== 'idle') return []
    // B1277: running time only, as the other rules count it (afterPause, boardOffMs): the person's pause and a PC sleep are no one's wait.
    const from = afterPause(view, chain[0].at)
    const counted = view.now - from - boardOffMs(view, from)
    if (counted < START_UNTAKEN_MS) return []
    // B1277: a carry word of one of the chain's start words (`of`) that is open (a free chat's model turn or the courier is on it) carries the start.
    const ids = new Set(chain.map(one => one.id))
    if ((view.outbox ?? []).some(one => one?.command === 'wake-carry' && ids.has(one.of) && ['waiting', 'taken'].includes(one.state))) return []
    return [{
      rule: 'start-untaken', key: `start-untaken ${about} ${chain[0].id}`, subject: about, since: chain[0].at,
      text: `the start of ${about} waits untaken for ${minutes(counted)} min while ${word.to} is idle`,
      evidence: `${chain.length} start word${chain.length === 1 ? '' : 's'} for ${about} since ${clockOf(chain[0].at)} (${chain[0].id} first, ${word.id} waiting now, to ${word.to}); none taken; ${word.to} reports idle; ${about} ${target?.isRunning === false ? 'does not run' : 'is not known to be off'}`,
    }]
  })
}

/**
 * Signals change 4, B908 (decision 7): nobody answers the board's wake-ups: every chat that needs a wake failed on every
 * path, and the board-wide spell's launch failed too. One finding per day (the board's local date). F59 review 4: or no hand at all
 * answers now (`wakeNoHands`, re-check a: never a hand only in one long round): while no hand runs and the courier calls no board-wide
 * launch goes, and each chat's own courier word and launch failed.
 */
function nobodyAnswersWakes(view) {
  // P2.1: nothing runs that could wake a chat: that finding says it, once a day, with the fix.
  if (nothingRuns(view)) return []
  // The start-up check names the chats it could not reach in one incident of their cause: they are not a second alarm here.
  const needs = wakeLanesOf(view).filter(lane => lane.wake?.need === true && !listedByCheck(view, lane.name))
  const board = view.wakes?.['*'] ?? null
  // The review of 2026-11-02 (7): only the board-wide spell of now, or one that failed within a day.
  const failedAt = Math.max(...(board?.attempts ?? []).map(one => one.verdictAt).filter(Number.isFinite))
  const isNow = board !== null && ((Number.isFinite(view.wakeBoardSince) && board.spell === view.wakeBoardSince) || view.now - failedAt <= DAY)
  const boardFailed = board?.state === 'failed' && isNow
  if (needs.length === 0 || !needs.every(lane => lane.wake.state === 'failed' && lane.wake.final === true) || !(boardFailed || view.wakeNoHands === true)) return []
  return [{
    rule: 'nobody-answers-wakes', key: `nobody-answers-wakes ${dayOfMs(view.now)}`, subject: 'board',
    text: `nobody answers the board's wake-ups: ${needs.map(lane => lane.name).join(', ')} could not be woken, and ${boardFailed ? 'the launch when nobody ran failed' : 'no chat\'s hands run'}`,
    evidence: [...(boardFailed ? [`the board-wide launch: ${triedWords(board.attempts ?? [], clockOf).join('; ') || board.why || 'failed'}`] : ['no hand that may send claims']), ...needs.map(lane => `${lane.name}: ${triedWords(lane.wake.attempts ?? [], clockOf).join('; ') || lane.wake.why}`)].join(' · '),
  }]
}

/**
 * P2.1 (chat 3, 2026-11-27; X242-X249 and X252-X257: five "could not wake" and one "nobody answers" for ONE fact, twice): nothing runs that
 * could wake a chat: no hand at all answers (`wakeNoHands`, F59 re-check a), the courier does not call (`wakeCourierAt` older than
 * COURIER_ALIVE_MS, or never on this account: the courier is a scheduled task of the signed-in account, and the person switches accounts),
 * and a chat needs a wake. One finding per day, naming the fix the person can do; the per-chat rule stands down for a launch-only failure
 * and "nobody answers" says nothing while it stands.
 */
export const NOTHING_RUNS_DO = 'open the Claude app; if it is open, turn on the courier task of the signed-in account in the Scheduled section'
/**
 * P2.1 (chat 1's review, 2b): no finding on one snapshot: the courier must have been silent for its whole window by its own call time, or,
 * when it never called this board, the board must have run that long (its start, never a guess of the clock).
 */
export const NOTHING_RUNS_GRACE_MS = COURIER_ALIVE_MS + 10 * MIN
function wakeNothingRuns(view) {
  // A courier alive by its last call is inside the grace below (the grace is its window and more), so the quiet alone decides.
  if (view.wakeNoHands !== true) return []
  // Review b: a courier call from before the board went down says nothing about now: the quiet counts from the later of its call and the board's start.
  const marks = [view.wakeCourierAt, view.live?.startedAt].filter(Number.isFinite)
  const quietSince = marks.length === 0 ? null : Math.max(...marks)
  if (quietSince === null || view.now - quietSince < NOTHING_RUNS_GRACE_MS) return []
  const needs = wakeLanesOf(view).filter(lane => lane.wake?.need === true && !listedByCheck(view, lane.name))
  if (needs.length === 0) return []
  const callWords = at => `the courier last called ${dayOfMs(at) === dayOfMs(view.now) ? clockOf(at) : `${dayOfMs(at)} ${clockOf(at)}`}`
  const courier = Number.isFinite(view.wakeCourierAt) ? callWords(view.wakeCourierAt) : 'the courier has not called on this account'
  return [{
    rule: 'wake-nothing-runs', key: `wake-nothing-runs ${dayOfMs(view.now)}`, subject: 'board',
    // 2d: the Do first (a title is cut at 300 characters); 3: the evidence one line (the incident keeps one).
    text: `Do: ${NOTHING_RUNS_DO}. Nothing runs that can wake a chat: no chat's hands run and ${courier}; ${needs.map(lane => lane.name).join(', ')} wait`,
    evidence: [courier, ...needs.map(lane => `${lane.name}: ${triedWords(lane.wake.attempts ?? [], clockOf).join('; ') || 'nothing tried yet'}`)].join(' · '),
  }]
}
const nothingRuns = view => wakeNothingRuns(view).length > 0
/** P2.1: a wake tried without any hand's own send (wakeCarry.mjs `isHandSend`: launches, carried words): the launch failing is the one fact, not the chat's. */
const launchOnly = lane => Array.isArray(lane.wake?.attempts) && lane.wake.attempts.length > 0 && !lane.wake.attempts.some(isHandSend)

/** B763: the Workers mod's words for a clear it skipped because the person pauses (its chats.ts `clearWhy`). */
const PAUSE_WHY = 'the person pauses the chats'
/** B763: how long after the resume a chat's mod may still decide on a reading from before it (it reads anew per clear). */
const PAUSE_READ_MS = MIN

/**
 * 22. B763 (X86, X100, the rule the sweep wanted: Worker 3 reported B727 as the person paused at 12:28; after the resume at
 * 12:52 its Workers mod refused its own clear every minute "the person pauses the chats", from the reading its last turn's
 * end had left, and every step given to it waited 20 min and went back): a chat's clear skipped for the pause more than a
 * minute after the pause stopped holding (`holdEndOf`). One finding per chat, which counts up while it lasts; a skip inside
 * the pause, or while a new one holds, is none.
 */
function pauseStale(view) {
  const end = holdEndOf(view.pause)
  if (end === null) return []
  const found = []
  for (const lane of view.lanes.filter(one => !one.isLeftover)) {
    const skip = lane.compaction?.notCleared ?? null
    if (skip?.why !== PAUSE_WHY || !Number.isFinite(skip.at) || skip.at <= end + PAUSE_READ_MS) continue
    found.push({
      rule: 'pause-stale', key: `pause-stale ${lane.name}`, subject: lane.name,
      text: `${lane.name}: its clear was skipped at ${clockOf(skip.at)} for "${PAUSE_WHY}", ${minutes(skip.at - end)} min after the pause ended`,
      evidence: `pause ${Number.isFinite(view.pause?.pausedSince) ? `${clockOf(view.pause.pausedSince)} ` : ''}to ${clockOf(end)}; clear skipped at ${clockOf(skip.at)}: ${PAUSE_WHY}; its Workers mod decided on a pause reading from before the resume`,
    })
  }
  return found
}

/** A History line of the person's close from the obsolete check: "- 2026-10-28 16:01 person: withdrawn: obsolete: <why>" (an incident: "closed:"). */
const OBSOLETE_CLOSE = /^-\s+(\d{4}-\d{2}-\d{2} \d{2}:\d{2}(?::\d{2})?)\s+person:\s+(?:withdrawn|closed):\s+obsolete:\s*(.*)$/

/**
 * 28. B775 (the obsolete check showing that it failed): something the person closed from "Find obsolete items" that its chat
 * still needed. An ask withdrawn that way which the chat that asked filed again (an open ask of the same chat with the same
 * title, filed after the close) within a day; an incident closed that way that came back. One finding per closed item, so it is
 * an incident once; the partner's fix is a stricter judging (roles/partner.md, "Find obsolete items"), never a rule that stops
 * the person closing.
 */
function obsoleteWrong(view) {
  const found = []
  const all = [...(view.items?.values() ?? [])]
  for (const item of all) {
    const kind = valueOf(item, 'Kind')
    const state = valueOf(item, 'State')
    const history = (item.sections?.get('History') ?? []).map(line => line.trim())
    const at = history.findLastIndex(line => OBSOLETE_CLOSE.test(line))
    if (at < 0) continue
    const closed = history[at].match(OBSOLETE_CLOSE)
    const closedAt = sinceMs(closed[1])
    if (!Number.isFinite(closedAt) || view.now - closedAt > DAY) continue
    const id = idOf(item)
    if (kind === 'incident') {
      // B1728 (entry 36): its "came back" line read whole (reportLines.mjs `cameBackAt`); before, ": came back" anywhere, also in a close's why.
      const back = history.slice(at + 1).find(line => cameBackAt(line) !== null)
      if (back === undefined) continue
      found.push({
        rule: 'obsolete-wrong', key: `obsolete-wrong ${id}`, subject: id,
        text: `${id} was closed from the obsolete check at ${closed[1].slice(11, 16)} and came back`,
        evidence: `closed as obsolete: ${closed[2].slice(0, 160)}; later: ${back.replace(/^-\s+/, '').slice(0, 120)}`,
      })
      continue
    }
    if (kind !== 'ask' || state !== 'withdrawn') continue
    const owner = valueOf(item, 'Owner')
    const title = String(valueOf(item, 'Title') ?? '').trim().toLowerCase()
    const again = all.find(other => other !== item && valueOf(other, 'Kind') === 'ask' && valueOf(other, 'State') === 'open' && valueOf(other, 'Owner') === owner
      && String(valueOf(other, 'Title') ?? '').trim().toLowerCase() === title && askFiledMs(other) > closedAt)
    if (again === undefined) continue
    found.push({
      rule: 'obsolete-wrong', key: `obsolete-wrong ${id}`, subject: owner ?? id,
      text: `${owner ?? 'A chat'} asked again what the obsolete check closed: ${id} became ${idOf(again)}`,
      evidence: `${id} "${title.slice(0, 80)}" was withdrawn at ${closed[1].slice(11, 16)} as obsolete (${closed[2].slice(0, 120)}); ${idOf(again)} asks it again, still open`,
    })
  }
  return found
}

/**
 * Signals change 6 (Addendum 2): why a rule did not look in this run, or null when it looked. A rule that says nothing while
 * the person pauses (or a limit is full) has not seen that its case went: such a run is `skipped` in the run's record and
 * never counts as "not seen" for an incident's gone clock (gone.mjs). `skips` mirrors the rule's own first guard.
 */
const SKIPS_ON_PAUSE = view => (isPaused(view) ? 'the person pauses' : null)
const SKIPS_ON_PAUSE_OR_LIMIT = view => (isPaused(view) ? 'the person pauses' : isFull(view) ? 'a limit is full' : null)
/** review-held without a ready list in the view cannot see a hold at all. */
const SKIPS_HELD = view => SKIPS_ON_PAUSE_OR_LIMIT(view) ?? (Array.isArray(view.held) ? null : 'no ready list in the view')

/** Every watch rule, in the order the section shows them. */
export const WATCH_RULES = [
  { id: 'stale-suspended', kind: 'watch', says: 'a worker "suspended" after its limit came back', check: staleSuspended, skips: SKIPS_ON_PAUSE },
  { id: 'ready-while-free', kind: 'watch', says: 'a ready task waits while a worker is free', check: readyWhileFree, skips: SKIPS_ON_PAUSE_OR_LIMIT },
  { id: 'line-stopped', kind: 'watch', says: 'the go-live line stopped after three faults in a row, until line-go', check: lineStopped },
  { id: 'line-lost', kind: 'watch', says: 'a step in the go-live line by its state that the line holds no item for, over 5 min', check: lineLost },
  { id: 'overlap-idle', kind: 'watch', says: 'free workers idle over 30 min while every waiting step shares its files with a step under way', check: overlapIdle, skips: SKIPS_ON_PAUSE_OR_LIMIT },
  { id: 'working-not-running', kind: 'watch', says: 'a worker whose card says it works while its chat makes no call and writes nothing', check: workingNotRunning, skips: SKIPS_ON_PAUSE_OR_LIMIT },
  { id: 'opus-wait', kind: 'watch', says: 'an Opus step waiting for Opus too long', check: opusWait, skips: SKIPS_ON_PAUSE_OR_LIMIT },
  { id: 'skip-repeats', kind: 'watch', says: 'a compaction skipped for the same reason twice in a row', check: skipRepeats },
  { id: 'repair-repeats', kind: 'watch', says: 'the same repair three times or more in a day', check: repairRepeats },
  { id: 'browser-leaks', kind: 'watch', says: 'one tool\'s headless browsers leaked and closed three times or more in a day', check: browserLeaks },
  { id: 'undelivered', kind: 'watch', says: 'a word to a chat not delivered', check: undelivered, skips: SKIPS_ON_PAUSE },
  { id: 'report-check-twice', kind: 'watch', says: 'a step whose board check failed twice', check: reportCheckTwice },
  { id: 'old-mod', kind: 'watch', says: 'a chat idle on an older Workers mod than the one installed for over 30 min', check: oldMod },
  { id: 'odd-effort', kind: 'watch', says: 'a chat whose effort is not a level', check: oddEffort },
  { id: 'review-stuck', kind: 'watch', says: 'a step in review with no result check for too long', check: reviewStuck, skips: SKIPS_ON_PAUSE },
  { id: 'dropped-fix', kind: 'watch', says: 'a step in review whose fix was dropped, with no new fix, no new check and no block for over 30 min', check: fixDropped, skips: SKIPS_ON_PAUSE },
  { id: 'unasked-stuck', kind: 'watch', says: 'a step in review that waits for its ask point whose words to the partner never arrived (three ended), or whose word arrived an hour of running time ago (a word only taken: 4 hours) and the step still waits; one incident per wait, with who acts', check: unaskedStuck, skips: SKIPS_ON_PAUSE },
  { id: 'review-held', kind: 'watch', says: 'a step in review whose chain of fixes ends in a fix the ready list holds, for too long (not while a limit is full, nor behind a block by steps that move or are ready, waiting only for a free worker, or end in a fix not refined yet that open-fix finds not late)', check: reviewHeld, skips: SKIPS_HELD },
  { id: 'chain-long', kind: 'watch', says: 'a chain of three tries or more whose newest fix names no "Tried before:" (a patch of the same way again)', check: chainLong },
  { id: 'open-fix', kind: 'watch', says: 'a step in review behind a fix the partner has not refined for over 60 min, its last refine word unanswered for 30 (not while the person\'s pick on a rebuild of its goal is open; then 60 min from the pick)', check: openFix, skips: SKIPS_ON_PAUSE },
  { id: 'stale-checkpoint', kind: 'watch', says: 'a step in progress whose worker works on it for hours with no checkpoint', check: staleCheckpoint, skips: SKIPS_ON_PAUSE_OR_LIMIT },
  { id: 'effort-mismatch', kind: 'watch', says: 'a worker that still runs another model or effort than its step wants 10 min after the take, or after its step\'s setting changed', check: effortMismatch, skips: SKIPS_ON_PAUSE_OR_LIMIT },
  { id: 'handover-held', kind: 'watch', says: 'a worker on the hand-over sequence held (its set, restart or line did not run; a 0.30.0 worker: its clear) for over 10 min of running time', check: handoverHeld, skips: SKIPS_ON_PAUSE },
  { id: 'handover-unanswered', kind: 'watch', says: 'a worker on the hand-over sequence that did not answer its hand-over within 10 min (the net fired)', check: handoverUnanswered },
  { id: 'clear-owed-repeat', kind: 'watch', says: 'a worker whose clear did not run at its last three hand-overs in a row (its line went each time; a refusal in the person\'s pause not counted)', check: clearOwedRepeat },
  { id: 'wake-failed', kind: 'watch', says: 'a chat the board could not wake: the app did not start it on a launch, and no message reached it; or (B986) the chat its reports name is not in the app list', check: wakeFailed },
  { id: 'wake-nothing-runs', kind: 'watch', says: 'nothing runs that can wake a chat: no chat\'s hands run and the courier does not call (none on the signed-in account); once a day, with the fix the person can do', check: wakeNothingRuns },
  { id: 'start-untaken', kind: 'watch', says: 'a start word the idle chat it waits with has not taken for 10 running minutes (the pause and the board off time left out), with no carry word carrying it: no hand that may send took it', check: startUntaken },
  { id: 'nobody-answers-wakes', kind: 'watch', says: 'nobody answers the board\'s wake-ups: every chat with work could not be woken, and the launch when nobody ran failed', check: nobodyAnswersWakes },
  { id: 'check-unreachable', kind: 'watch', says: 'chats the start-up check could not reach, one incident per cause (the other Claude account, a restart of the app to do, no chat in the app) naming the chats; the per-chat wake rules stand down for them', check: checkUnreachable },
  { id: 'old-limit-reading', kind: 'watch', says: 'a limit near a stop (5-hour 80%, weekly 90%) still last read over 60 min ago, not counting a pause, while a worker works and the supervisor has looked it up', check: oldLimitReading, skips: SKIPS_ON_PAUSE },
  { id: 'board-deaf', kind: 'watch', says: 'the board heard no chat for over 10 min of its running time while chats wrote their conversations', check: boardDeaf, skips: SKIPS_ON_PAUSE },
  { id: 'board-slow', kind: 'watch', says: 'two work calls within 2 min answered after the chat gave up on them', check: boardSlow },
  { id: 'week-stop-ignored', kind: 'watch', says: 'the week at the stop line (98%), a worker told to stop still works 20 min after its word reached it', check: weekStopIgnored, skips: SKIPS_ON_PAUSE },
  { id: 'five-hour-stop-ignored', kind: 'watch', says: 'a step given or a worker started while the 5-hour limit is at its stop line (95%) with its reset over 10 min off', check: fiveHourStopIgnored, skips: SKIPS_ON_PAUSE },
  { id: 'pause-stale', kind: 'watch', says: 'a chat\'s clear skipped for the person\'s pause over a minute after the pause ended', check: pauseStale },
  { id: 'obsolete-wrong', kind: 'watch', says: 'something the person closed from "Find obsolete items" that its chat asked again, or an incident closed that way that came back', check: obsoleteWrong },
]
