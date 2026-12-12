// Pause and resume from the store, not from messages (spec 2026-10-18-pause-resume-design.md). A step a chat holds
// carries a checkpoint in its record (`Checkpoint: <commit or none> · <next action> · <date time>`, written with work
// step's `commit` and `next`). The person's "Pause all" and "Resume all" write `<work>/pause.json`
// (`{ state: pausing | resuming | running, since, by, pausedSince, resumedSince, notStarted }`); the board says from
// facts alone whether it is safe to restart, and whom a resume still waits for and wakes: every chat
// holding a step (HELD, review left out). (B764's task given and not taken is gone with T8.5 step 6: a pause takes the one
// task in flight back, and the resume decides each worker's hand-over anew.) Nothing here reads a chat's words.

import { compactingAt, latestTurnStart } from '../chatReport.mjs'
import { sinceMs, valueOf } from './item.mjs'
import { keptRecapWaitOf, waitsOnOf } from './waitsOn.mjs'
import { assetWaitOf } from './assetWait.mjs'
import { isNoBranch } from './noBranch.mjs'
import { buildsResumeList } from '../keptState.mjs'

/** B1833: a held step's own branch for the resume and the mod, or null when it names none (`None`, `-` too: noBranch.mjs). */
const ownBranchName = branch => (isNoBranch(branch) ? null : String(branch).trim())

export const PAUSE_FILE = 'pause.json'
export const PAUSE_STATES = ['pausing', 'resuming', 'running']
/**
 * The states of a step a chat holds, as the work API holds it (the review of part 1): it carries a checkpoint before a
 * restart, and is resumed after. A chat in the app's question form (waiting on you) or with its step in review holds
 * uncommitted work too.
 */
export const HELD = ['taken', 'in progress', 'waiting on you', 'review']
/**
 * The states a resume waits for and wakes (2026-10-24): a step in review is held for the pause's checkpoint, but its
 * chat has nothing to pick up again, so a resume neither waits for it nor wakes it (Worker 1's four steps in review
 * kept the banner up for twenty minutes, and its name for an hour after).
 */
export const RESUMED = HELD.filter(state => state !== 'review')
/**
 * Whether a resume waits for and wakes the chat holding this step (`RESUMED`). P1 (2026-11-09): not a step whose holder recorded a
 * wait on a chat (`Waits on`, waitsOn.mjs): it waits on purpose, and a resume would only wake it to wait again.
 * The lead's ruling of 2026-11-11: nor a step whose open asks all wait for the goal's recap (waitsOn.mjs `keptRecapWaitOf`, the B1094
 * and Q715 case): its lane is parked the same way, and a resume would only wake it to wait again. The asset wait (2026-11-11, the B1124
 * case): nor a step whose holder has an open asset request for it (`assets`, work/assetWait.mjs): it waits for the provider.
 */
const isResumed = (items, holder, assets = [], prefix = '') => {
  const step = items?.get?.(holder.id)
  if (!RESUMED.includes(valueOf(step, 'State') ?? '') || waitsOnOf(step) !== null) return false
  if (assetWaitOf(step, assets, { chat: holder.chat, prefix }) !== null) return false
  const asks = [...(items?.values?.() ?? [])].filter(item => valueOf(item, 'Kind') === 'ask' && valueOf(item, 'Of') === holder.id)
  return keptRecapWaitOf(step, asks) === null
}
/**
 * The review of Pause 2: the states in which the board hands out nothing that starts a turn. Since 2026-10-19 pausing
 * only: while resuming everything goes as when running. Resuming is there to get chats started; holding the person's
 * answer to a chat that had not started kept the resume from ending (seen live that day).
 */
export const HOLDS = ['pausing', 'away']
/**
 * B1273: the hold while the Claude app is on another account (src/appAccount.mjs): computed, never written to pause.json. It
 * holds as a pause does (hand-outs, wakes, incidents, asks: every `isHolding`), and is no pause of the person's: the pause's
 * banner, safe-to-restart and resume words go by `state === 'pausing'` / `'resuming'` and stay out of it. The person's own
 * pause wins (it stays 'pausing', with its banner). `account` the picture `{ away, since }`; `under` the record it covers.
 */
export function awayOver(pause, account) {
  if (account?.away !== true || pause?.state === 'pausing') return pause ?? null
  return { state: 'away', since: Number.isFinite(account.since) ? account.since : null, by: 'the Claude app\'s account', under: pause ?? null, ask: typeof account.ask === 'string' ? account.ask : null }
}
/** B1273: a work store as the board reads it, with the away hold over its pause (`awayOver`). */
export const withAway = (store, account) => (store?.ok === true && account?.away === true ? { ...store, pause: awayOver(store.pause ?? null, account) } : store)
/** Whether a pause record (pause.json, or the state's `pause`) holds what would start a turn. */
export const isHolding = pause => HOLDS.includes(pause?.state)
/** When the last pause ended (the record, running again since then); -Infinity for none. */
export const pauseEndOf = pause => (pause?.state === 'running' && Number.isFinite(pause?.since) ? pause.since : -Infinity)
/** A time something began, counted from the end of the last pause at the earliest: the time the person paused does not count. */
export const afterPause = (pause, since) => (Number.isFinite(since) ? Math.max(since, pauseEndOf(pause)) : since)
/** 2026-10-19: a resume ends by itself this long after Resume all, also when a chat holding a step has not started. */
export const RESUME_WAIT_MS = 20 * 60_000
/** 2026-10-19: after a resume that ended by the time, the banner names who did not start for this long. */
export const NOT_STARTED_SHOWN_MS = 60 * 60_000
/** The review of Pause 2: how many of a held step's last History lines a resume without a checkpoint goes by. */
const HISTORY_LINES = 3
const SEP = ' · '

const two = n => String(n).padStart(2, '0')
/** The time to the second, as a checkpoint writes it: a checkpoint a moment after the pause is told from one before. */
export const stampSecond = now => {
  const at = new Date(now)
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())} ${two(at.getHours())}:${two(at.getMinutes())}:${two(at.getSeconds())}`
}

/** A list of `{ chat, ids }` as pause.json keeps it (`notStarted`); what is not one is left out. */
export const chatsWithSteps = list => (Array.isArray(list) ? list : [])
  .filter(one => typeof one?.chat === 'string' && one.chat !== '' && Array.isArray(one.ids) && one.ids.every(id => typeof id === 'string'))
  .map(one => ({ chat: one.chat, ids: [...one.ids] }))

/** pause.json's record, or null: no file, or one the board cannot read (no pause then). */
export function parsePause(text) {
  if (typeof text !== 'string') return null
  try {
    const raw = JSON.parse(text)
    if (!PAUSE_STATES.includes(raw?.state)) return null
    return {
      state: raw.state, since: Number.isFinite(raw.since) ? raw.since : null, by: typeof raw.by === 'string' ? raw.by : null,
      // A resume after a pause keeps when the pause began (`pausedSince`). 2026-10-19: running keeps when the resume
      // began (`resumedSince`) and, after a resume that ended by the time, who had not started (`notStarted`).
      ...(Number.isFinite(raw.pausedSince) ? { pausedSince: raw.pausedSince } : {}),
      ...(Number.isFinite(raw.resumedSince) ? { resumedSince: raw.resumedSince } : {}),
      ...(raw.notStarted === undefined ? {} : { notStarted: chatsWithSteps(raw.notStarted) }),
    }
  } catch {
    return null
  }
}

/** The checkpoint's value in a step's head. `next` is one line, its separator taken out. */
export function checkpointLine({ commit, next, now }) {
  return [commit, next.replaceAll(SEP, ' - '), stampSecond(now)].join(SEP)
}

/** A step's checkpoint as its record holds it: `{ commit, next, at, line }`, or null when it has none. */
export function checkpointOf(item) {
  const value = valueOf(item, 'Checkpoint')
  if (typeof value !== 'string' || value.trim() === '') return null
  const parts = value.split(SEP)
  if (parts.length < 3) return { commit: null, next: value, at: null, line: value }
  const at = sinceMs(parts.at(-1))
  return { commit: parts[0], next: parts.slice(1, -1).join(SEP), at: Number.isFinite(at) ? at : null, line: value }
}

/** A chat's name without the list's prefix, for comparing. */
const plain = (name, prefix = '') => {
  let words = String(name ?? '').trim()
  if (prefix !== '' && words.toLowerCase().startsWith(prefix.toLowerCase())) words = words.slice(prefix.length)
  return words.trim().toLowerCase()
}

/** A chat's name without the list's prefix, as it is written (B364: the ring's name of a chat that is no lane). */
const withoutPrefix = (name, prefix = '') => {
  const words = String(name ?? '').trim()
  return prefix !== '' && words.toLowerCase().startsWith(prefix.toLowerCase()) ? words.slice(prefix.length).trim() : words
}

/** Whether a checkpoint was written at or after `since`, to the millisecond (one in the pause's own second counts not). */
const isSince = (checkpoint, since) => checkpoint !== null && Number.isFinite(checkpoint?.at) && Number.isFinite(since) && checkpoint.at >= since

/** A step's last History lines, newest last, without their list mark. */
const historyOf = item => (item?.sections?.get?.('History') ?? []).map(one => String(one).replace(/^-\s*/, '').trim()).filter(Boolean).slice(-HISTORY_LINES)

/**
 * The steps a chat holds (`HELD`), in id order: `{ id, chat, checkpoint, branch, history }`, `chat` without the prefix;
 * `branch` and the last History lines are what a resume goes by when the step has no checkpoint (the review of Pause 2).
 */
export function holdersOf(items, prefix = '') {
  const byId = (a, b) => a.localeCompare(b, 'en', { numeric: true })
  return [...(items?.values?.() ?? [])]
    .filter(item => valueOf(item, 'Kind') === 'step' && HELD.includes(valueOf(item, 'State')) && (valueOf(item, 'Owner') ?? '') !== '')
    .map(item => ({ id: valueOf(item, 'Id'), owner: valueOf(item, 'Owner'), state: valueOf(item, 'State'), checkpoint: checkpointOf(item), branch: ownBranchName(valueOf(item, 'Branch')), history: historyOf(item) }))
    .sort((a, b) => byId(a.id, b.id))
    .map(({ id, owner, ...rest }) => {
      const name = String(owner).trim()
      return { id, chat: prefix !== '' && name.toLowerCase().startsWith(prefix.toLowerCase()) ? name.slice(prefix.length).trim() : name, ...rest }
    })
}

/** The lane's process is not running, or it was cut off: it runs nothing. */
const isStill = lane => lane === undefined || lane.state === 'off' || lane.state === 'interrupted'
/** The lane runs a turn: working, and not between two turns. */
const isInTurn = lane => lane.state === 'working' && (lane.between ?? null) === null
/**
 * Whether the lane shows background work it started (Pause all's `backgroundKindOf` and Resume all's `showsWork`). The asset-stop
 * rerun (2026-11-11): by its report too, also where the lane works for its pictures (`heldBy` asset): the lane's hold is no
 * longer the one sign of it.
 */
const hasBackground = lane => lane.heldBy === 'background' || lane.report?.background === true
/** The lane shows work of its own that runs: a turn, or background work it started (Resume all's sign, `hasStarted`). */
const showsWork = lane => isInTurn(lane) || hasBackground(lane)

/**
 * Pause all's question: a turn of the lane may run (the review of part 1): it runs one; the board cannot read it (unknown); or
 * its transcript shows a turn open behind a "suspended" that may be stale (`isTurnOpen`). A lane whose process is not running,
 * or that was cut off, runs none. In doubt it may run. Resume all asks the opposite (`hasStarted`): in doubt it has not
 * started. B1612: it goes by how the lane is now, never by a turn that ended since the pause (a chat idle at the press ends
 * none); background work is no turn (`backgroundKindOf`). B1643: the worker rows' test status reads it too (a run that waits shows only
 * once the turn ended), shared, never copied.
 */
export const runsTurn = lane => {
  if (isStill(lane)) return false
  // The review of chat-reports: a chat whose reports stopped is not known to run a turn; one the board cannot read is.
  return isInTurn(lane) || (lane.state === 'unknown' && (lane.report ?? null) === null) || lane.isTurnOpen === true
}

/**
 * B1611: whether what the lane shows now is the chat's own word to this board process. Not while its report is one kept from
 * before the board's start (data/reports.json, state.mjs: read as heard at the start, its own time `heardAt`): until the
 * chat's first report to this board that says only how it was, and a chat that still runs says it again within seconds. Nor
 * while it sleeps (its process ended, so what its last report said of it ended too).
 */
const isHeardNow = lane => lane.asleep !== true && !Number.isFinite(lane.report?.heardAt)

/**
 * B1612: what a chat still runs in the background: `agent` (a helper, which still changes its work, perhaps beside commands),
 * `command` (shell commands and monitors alone: a test run in the queue, a wait for a go-live), `unknown` (the board is not told
 * which: a Workers mod that sends no `agents`, a chat read from its transcript, or a report that is not the chat's word now), or
 * null for nothing. An asleep chat's ended with its process. On 2026-11-29 workers idle for hours stood as working for the whole
 * of two pauses (from 18:11 and from 20:20): each had a command waiting in the background, none a helper.
 *
 * Chat 1's review (the blocker): `agents` counts only as the chat's word now. A command's end starts a turn by itself, and the
 * board does not hear that turn from a lane it cannot read (its link gone, or silent), from a report kept from before its start
 * (`isHeardNow`), or where the lane stands as it was over an old report (no chat is heard, B736; a limit's pause): that one is
 * told by the report's own age, `unknownAfterMs` at most. Without `now` or `unknownAfterMs` the age is not known.
 * B1885 (B1650's remark 6): a report dated more than `unknownAfterMs` AHEAD of now is not believed either (the board stamps that time
 * itself, so the PC's clock was set back): it reads `unknown` and holds Safe. One a little newer than `now` still counts: a report that
 * comes in while the state is built on the loop (its thread failed) is newer than that build's now. Failing would look like: Pause all
 * says Safe while a chat's helper still runs, after the PC's clock went back.
 */
const backgroundKindOf = (lane, { now, unknownAfterMs }) => {
  if (isStill(lane) || lane.asleep === true || !hasBackground(lane)) return null
  const age = now - lane.report?.at
  const isCurrent = lane.state !== 'unknown' && isHeardNow(lane) && Number.isFinite(now) && age <= unknownAfterMs && -age <= unknownAfterMs
  if (!isCurrent || typeof lane.report.agents !== 'boolean') return 'unknown'
  return lane.report.agents ? 'agent' : 'command'
}

/** The lane's last turn, whoever began it, began since `since` (chatReport.mjs `latestTurnStart`). */
const beganSince = (lane, since) => {
  const began = latestTurnStart(lane)
  return began !== null && Number.isFinite(since) && began >= since
}

/**
 * The main chat's `hasActed` (state.mjs; `resumeRetypeTo` goes by it), since `since` (the pause's last change): a typed turn
 * began since then (`turnAt`), or the board hears that it runs a turn now. Apart from `hasStarted`: it asks whether the main
 * chat got the resume, and a turn nobody typed (a task's notice) says nothing about that, nor does background work.
 */
export const hasActedSince = (lane, since) => lane !== undefined
  && ((Number.isFinite(lane.turnAt) && Number.isFinite(since) && lane.turnAt >= since) || (isHeardNow(lane) && isInTurn(lane)))

/**
 * Resume all's question: a holder's lane has started since `since`, by a real sign alone: its last turn, whoever began it,
 * began since then, or the board hears that work of its own runs now (a turn, background work, a turn open behind a
 * "suspended" or, of a chat whose link is gone, behind an unknown). B1611: a lane the board cannot read (any other unknown)
 * has not started, and neither has one that shows only what was before the board's start: a board started during a resume
 * counted them as started, ended the resume in its first seconds and woke nobody.
 */
const hasStarted = (lane, since) => {
  if (lane === undefined) return false
  if (beganSince(lane, since)) return true
  if (isStill(lane) || !isHeardNow(lane)) return false
  return lane.isTurnOpen === true || (lane.state !== 'unknown' && showsWork(lane))
}

/**
 * What the board says of a pause, from facts (spec point 4): `lanes` are the board's chats (`{ name, isMain, state,
 * between, turnAt, session, appSession, isAsking }`; state.mjs gives the list's chats, the Advisor, its helper and the
 * Product owner, and while pausing the Supervisor's chat too, B1639, which no resume waits for), `pending` the outbox lines handed to a chat and not typed yet
 * (`{ to }`). Null without pause.json. Pausing: `working` (chats running a turn now), `asking` (chats in the app's
 * question form: a turn in flight that waits for the person), `typing` (chats a line was handed to, which starts a
 * turn), and `isSafe` when all three are empty and no chat runs a helper, or what may be one, in the background (its state
 * `background`, B1612; a background command alone leaves its chat still) and no go-live runs (`goLive`, `{ branch, phase }`
 * by its lock, landing.mjs `goLiveNow`, never by a chat's background work; in the facts only while it runs): an app restart
 * loses only a turn in flight, files on disk survive (the review of Pause 2), but it cuts a go-live off halfway. `unsaved` (`{ chat, id }`: a step held with no checkpoint since the pause) and `offBoard` (`{ chat,
 * id, title }`: one held so by a chat the board does not show, named by its title) are said, and block nothing: such a
 * step resumes from its branch and History. `chats` (B364): every lane as `{ name, state }`, state one of working,
 * asking, typing, background, still or off (its process does not run); B1612: a background one, and a still one with a
 * command, says what runs (`background`: agent, unknown or command, `backgroundKindOf`, by `now` and `unknownAfterMs`); the
 * chat's row (what its status says) and Shut down (shutdown.mjs) go by it too. Resuming: `waiting` (`{ chat, ids }`: a chat on the board
 * holding steps that has not started a turn since the resume (`hasStarted`: a lane the board cannot read has not, B1611),
 * counted once with each step it holds, 2026-10-19),
 * `isResumed` when none is left, `until` when the resume ends by itself (`RESUME_WAIT_MS` after it); a chat not on the
 * board cannot be woken by its session, so it is not waited for. Running after a resume that ended by the time:
 * `notStarted` (`{ chat, ids }`, kept in pause.json) for an hour (`NOT_STARTED_SHOWN_MS` from `now`), as information;
 * a chat that has started a turn since the resume is no longer named. `held` (B442): the lines the pause holds back, waiting
 * in the outbox until the resume, `{ to, step }`.
 */
export function pauseFacts({ pause, items, lanes = [], prefix = '', pending = [], held = [], now = null, assets = [], goLive = null, unknownAfterMs = undefined }) {
  if (pause === null || pause === undefined) return null
  const laneOf = chat => lanes.find(lane => plain(lane.name, prefix) === plain(chat, prefix))
  const holders = holdersOf(items, prefix).filter(holder => laneOf(holder.chat) !== undefined)
  if (pause.state === 'pausing') {
    const asking = lanes.filter(lane => lane.isAsking === true && !lane.boardCall && lane.state !== 'off').map(lane => lane.name)
    const working = lanes.filter(lane => runsTurn(lane) && !asking.includes(lane.name)).map(lane => lane.name)
    const typing = [...new Set((pending ?? []).map(one => one?.to).filter(to => typeof to === 'string' && to !== ''))]
    // Pause truth item 7: a step in review is named so (`inReview`): no chat resumes it, the board goes on with its check.
    const unsaved = holders.filter(holder => !isSince(holder.checkpoint, pause.since)).map(({ chat, id, state }) => ({ chat, id, ...(state === 'review' ? { inReview: true } : {}) }))
    const offBoard = holdersOf(items, prefix).filter(holder => laneOf(holder.chat) === undefined && !isSince(holder.checkpoint, pause.since))
      .map(({ chat, id, state }) => ({ chat, id, title: `${prefix}${chat}`, ...(state === 'review' ? { inReview: true } : {}) }))
    // B364: every chat of the board by its state, in the board's order, for the panel's loader.
    const isTyped = lane => typing.some(to => plain(to, prefix) === plain(lane.name, prefix))
    // A line handed to a chat starts a turn, also in one that does not run yet or is no lane: said as typing, as isSafe
    // waits for it (the review of B364).
    const chatOf = lane => {
      const { name } = lane
      if (asking.includes(name)) return { name, state: 'asking' }
      if (working.includes(name)) return { name, state: 'working' }
      if (isTyped(lane)) return { name, state: 'typing' }
      // B1653 (chat 1's review, 3): a chat that compacts is in flight: no Safe until its compaction ends or its cap passes (chatReport.mjs
      // `compactingAt`, 10 minutes at most), named as background work ("compacting") on the card.
      if (compactingAt(lane.report, now, unknownAfterMs) !== null) return { name, state: 'background', background: 'compacting' }
      const kind = backgroundKindOf(lane, { now, unknownAfterMs })
      // B1612: a helper, or what may be one, holds Safe; a background command alone does not.
      if (kind !== null) return { name, state: kind === 'command' ? 'still' : 'background', background: kind }
      return { name, state: lane.state === 'off' ? 'off' : 'still' }
    }
    const chats = [
      ...lanes.map(chatOf),
      ...typing.filter(to => !lanes.some(lane => plain(lane.name, prefix) === plain(to, prefix))).map(to => ({ name: withoutPrefix(to, prefix), state: 'typing' })),
    ]
    // B442: a line the pause holds back (waiting in the outbox) is typed at the resume, not now: it is no typing, and it
    // blocks nothing; it is named (`held`, `{ chat, step }`, in the order they were handed) beside Safe.
    const holding = (held ?? []).filter(one => typeof one?.to === 'string' && one.to !== '').map(one => ({ chat: withoutPrefix(one.to, prefix), step: typeof one.step === 'string' && one.step !== '' ? one.step : null }))
    return {
      state: 'pausing', since: pause.since, working, asking, typing, unsaved, offBoard,
      isSafe: working.length === 0 && asking.length === 0 && typing.length === 0 && !chats.some(one => one.state === 'background') && goLive === null, chats,
      ...(goLive === null ? {} : { goLive }),
      ...(holding.length === 0 ? {} : { held: holding }),
    }
  }
  if (pause.state === 'resuming') {
    // T8.5: a task given to a worker went back at the pause (its one task in flight): it waits for no start.
    const resumed = holdersOf(items, prefix).filter(holder => laneOf(holder.chat) !== undefined)
    const waiting = byChat(resumed.filter(holder => isResumed(items, holder, assets, prefix) && !hasStarted(laneOf(holder.chat), pause.since)), prefix)
    return { state: 'resuming', since: pause.since, ...(Number.isFinite(pause.pausedSince) ? { pausedSince: pause.pausedSince } : {}), waiting, isResumed: waiting.length === 0, until: Number.isFinite(pause.since) ? pause.since + RESUME_WAIT_MS : null }
  }
  const isShown = Number.isFinite(now) && Number.isFinite(pause.since) && now - pause.since < NOT_STARTED_SHOWN_MS
  const notStarted = !isShown ? [] : (pause.notStarted ?? []).filter(one => !hasStarted(laneOf(one.chat), pause.resumedSince ?? pause.since))
  // Review 10: when the pause began and when the resume began, so the page keeps drawing the pause that was.
  const window = { ...(Number.isFinite(pause.pausedSince) ? { pausedSince: pause.pausedSince } : {}), ...(Number.isFinite(pause.resumedSince) ? { resumedSince: pause.resumedSince } : {}) }
  return notStarted.length === 0 ? { state: 'running', since: pause.since, ...window } : { state: 'running', since: pause.since, ...window, notStarted }
}

/** Holders as one entry per chat (2026-10-19: a chat counts once), `{ chat, ids }`, in the order of their first step. */
function byChat(holders, prefix = '') {
  const chats = new Map()
  for (const { chat, id } of holders) {
    const key = plain(chat, prefix)
    if (!chats.has(key)) chats.set(key, { chat, ids: [] })
    chats.get(key).ids.push(id)
  }
  return [...chats.values()]
}

/**
 * 2026-10-19: whether the board sets running now (`pause` the state's facts): while resuming, once every chat holding a
 * step has started a turn since the resume, or `RESUME_WAIT_MS` after the resume, whichever is first.
 * B1611: `wakeLooked`, whether this board process made a wake pass that counts yet (`isWakeLook`; server.mjs, true for one
 * that wakes no chats): a board started during a resume ends it for "every chat has started" only after that pass. The 20
 * minutes end it all the same.
 */
export function resumeEnds(pause, now, { wakeLooked = true } = {}) {
  if (pause?.state !== 'resuming') return false
  if (pause.isResumed === true && wakeLooked) return true
  return Number.isFinite(pause.since) && Number.isFinite(now) && now - pause.since >= RESUME_WAIT_MS
}

/**
 * B1611: whether a wake pass on this state counts as the board's first look at whom a resume has to wake: nothing holds the
 * wakes, and the state was read once the board (started at `startedAt`) ran for `unknownAfterMs`. Until then a chat with no
 * report of its session is read from its transcript (chatReport.mjs `laneWithoutReport`), where work it left before the pause
 * still reads as running, and the start-up check makes a pass within seconds (chat 1's review).
 */
export const isWakeLook = (state, { startedAt, unknownAfterMs }) => !isHolding(state?.pause) && Number.isFinite(state?.readAt) && state.readAt - startedAt >= unknownAfterMs

/**
 * The answer of the bridge's `pause-state` (and of turn-ended's `pause`) for `chat` in `role`: `{ state, since,
 * forChat: { holds: [{ id, checkpoint, branch, history }], mustStop }, resumeList }`. `state` is running without
 * pause.json. A hold's checkpoint is `{ commit, next, at, line, isSincePause }` or null; `branch` and `history` (its last
 * History lines) are what it goes on from without one. `mustStop` while pausing, for every chat. `resumeList`, for the
 * main chat while resuming: every other chat holding a step, `{ chat, session (the app's id for it), cliSession, step,
 * checkpoint, branch, hasStarted }`.
 */
export function pauseAnswer({ pause, items, lanes = [], prefix = '', chat, role, assets = [] }) {
  const state = pause?.state ?? 'running'
  const since = pause?.since ?? null
  // While resuming a checkpoint counts from when the pause began; a resume with no pause before it has none.
  const pausedAt = state === 'resuming' ? pause?.pausedSince ?? null : since
  const withMark = checkpoint => (checkpoint === null ? null : { ...checkpoint, isSincePause: isSince(checkpoint, pausedAt) })
  const holders = holdersOf(items, prefix)
  const holds = holders.filter(holder => plain(holder.chat, prefix) === plain(chat, prefix))
    .map(holder => ({ id: holder.id, checkpoint: withMark(holder.checkpoint), branch: holder.branch, history: holder.history }))
  const laneOf = name => lanes.find(lane => plain(lane.name, prefix) === plain(name, prefix))
  // T8.5: a task given to a worker is no step to resume: the resume decides its hand-over anew.
  // B1767: who gets one is keptState.mjs's one rule, which also has the state read fresh for it.
  const resumeList = !buildsResumeList(state, role) ? [] : holdersOf(items, prefix)
    .filter(holder => plain(holder.chat, prefix) !== plain(chat, prefix) && laneOf(holder.chat) !== undefined && isResumed(items, holder, assets, prefix))
    .map(holder => {
      const lane = laneOf(holder.chat)
      return { chat: lane.name, session: lane.appSession ?? null, cliSession: lane.session ?? null, step: holder.id, checkpoint: withMark(holder.checkpoint), branch: holder.branch, hasStarted: hasStarted(lane, since) }
    })
  return { state, since, forChat: { holds, mustStop: state === 'pausing' }, resumeList }
}

/**
 * After Resume all: the main chat the board types "resume" into, when it runs (spec point 5); null when it does not,
 * or the board cannot tell: then the banner opens it, and its Workers mod reads the resume from pause.json.
 */
export function resumeTypeTo(state) {
  const main = state?.restart?.main ?? null
  if (main === null) return null
  return (state.chats ?? []).some(chat => chat.isMain && chat.name === main && chat.isRunning === true) ? main : null
}

/**
 * The review of Pause 2: after "Open <main>" the main chat's process runs while the board still resumes, and the main
 * chat has done nothing since Resume all (no turn since, none running), and the board typed no "resume" into it since:
 * the main chat the board types "resume" into now, once (the bridge is there then); else null.
 */
export function resumeRetypeTo(state) {
  const pause = state?.pause ?? null
  const main = pause?.main ?? null
  if (pause?.state !== 'resuming' || pause.isResumed === true || main === null || main.isRunning !== true) return null
  if (Number.isFinite(pause.typedAt) || main.hasActed === true || (pause.waiting ?? []).length === 0) return null
  return main.name
}

/**
 * When the person's last pause stopped holding (`pause` the pause.json record): Resume all, its since while resuming, its
 * `resumedSince` once running (a record from before then: its since). Null while it holds or when there is none.
 */
export function holdEndOf(pause) {
  if (pause === null || pause === undefined || isHolding(pause)) return null
  const end = pause.state === 'resuming' ? pause.since : pause.resumedSince ?? pause.since
  return Number.isFinite(end) ? end : null
}

/**
 * The review of Pause 2: how long a line in the outbox was held by a pause (`pause` the pause.json record) between
 * when it was sent and `now`: it does not grow late while the board holds it. From the pause's start (pausing: its
 * since; resuming and running: `pausedSince`) to its end. Since 2026-10-19 only pausing holds, so the hold ends at the
 * resume: pausing, now; resuming, its since; running, its `resumedSince` (a record from before then: its since).
 */
export function heldMs(message, now, pause) {
  if (pause === null || pause === undefined || !Number.isFinite(message?.at)) return 0
  const start = pause.state === 'pausing' ? pause.since : pause.pausedSince ?? null
  const end = pause.state === 'pausing' ? now : holdEndOf(pause)
  if (!Number.isFinite(start) || !Number.isFinite(end)) return 0
  return Math.max(0, Math.min(end, now) - Math.max(start, message.at))
}

/**
 * Pause truth item 3: the names of the chats the board reads as having no process (`isRunning === false`: closed, or ended by the
 * PC's sleep and the app's restart). An unknown one (`isRunning` null: no word of its mod yet) is not named: nothing is guessed.
 */
export const chatsWithoutProcess = lanes => (Array.isArray(lanes) ? lanes : []).filter(lane => lane?.isRunning === false && typeof lane.name === 'string').map(lane => lane.name)

/** Review 2: the names of the chats that report asking (the app's question form, or waiting on the person): their popup may be real. */
// F9's review: a chat in its slow call to the board (`boardCall`) still asks here, so the sweep keeps its popup ask open while the call runs.
export const chatsAsking = lanes => (Array.isArray(lanes) ? lanes : []).filter(lane => (lane?.isAsking === true || lane?.state === 'waiting') && typeof lane.name === 'string').map(lane => lane.name)
