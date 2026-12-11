// Signals change 2 (the lead's brief .claude/plans/2026-10-31-one-word-per-chat-brief.md, the person's yes of 2026-10-31
// 16:05): ONE status per chat, from one pure function, the same in every view. Today a chat can show "Free", "asleep"
// and "restarting" at once, reads Unknown for about a minute after a clear, and every view renames the statuses.
//
// DISPLAY ONLY (the design rule): `lane.state`, `isRunning`, `asleep`, `report` and `lane.handover` stay the decision
// inputs of the hand-out, the reconciler, the rules and the words of text the board types; this function reads them and writes
// nothing back, so no status feeds a decision (no loop: status Free <- hand-out <- state free); `state` is what the board decides on, `status` what the pill shows. PURE.
//
// The statuses and their precedence (the first that holds wins) are the brief's table, with the age: `age = now - report.at`
// (the mod refreshes `at` with every 5 s ping, so a live chat's age is seconds). Times are the board's own clock (`now`).

import { STATUSES } from './statusNames.mjs'
import { BAN_WHY_MARK, REFUSED_MARK, RESTART_LATE_WHY, UNANSWERED_WHY } from './work/handover.mjs'
import { chatWaitWords, isChatWait, isRecapWait, recapSuspensionWords } from './work/waitsOn.mjs'
import { assetWaitWords, isAssetWait } from './work/assetWait.mjs'
import { MOD_GONE_WHY } from './modGone.mjs'
import { compactingAt } from './chatReport.mjs'

const MIN = 60_000

/** The statuses' names: the one list, in a module without imports (B1646), passed on from here. */
export { STATUSES }

/** The status list, as the page reads it (a drawn status is always one of these). */
export const STATUS_LIST = Object.freeze(Object.values(STATUSES))

/**
 * Per status: `key` (its name in the head counts and its css class), `tone` (`quiet`: information; `attention`: needs a look,
 * the person's colour rule: attention only for what needs attention; `late`: quiet at first, attention once its age is over
 * `UNKNOWN_ATTENTION_MS`), `busy` (counted among the busy chats, "N of M busy": only a chat that really works: Working, and B1643's Running tests and Waiting
 * for a test slot, which a row shows in place of a quiet Working or of its own go-live's wait on a chat).
 */
export const STATUS_FACTS = Object.freeze({
  [STATUSES.WORKING]: { key: 'working', tone: 'quiet', busy: true },
  // B1643: shown in place of a quiet Working (or the worker's own wait on a chat), never decided on (`testStatusOf`): busy, Working's green.
  [STATUSES.RUNNING_TESTS]: { key: 'tests', tone: 'quiet', busy: true },
  [STATUSES.TEST_WAIT]: { key: 'testwait', tone: 'quiet', busy: true },
  [STATUSES.WAITING]: { key: 'waiting', tone: 'attention', busy: false },
  [STATUSES.CHECKING]: { key: 'checking', tone: 'quiet', busy: false },
  [STATUSES.HANDING]: { key: 'handing', tone: 'quiet', busy: false },
  [STATUSES.OFFERED]: { key: 'offered', tone: 'quiet', busy: false },
  [STATUSES.HELD]: { key: 'held', tone: 'attention', busy: false },
  [STATUSES.NO_ANSWER]: { key: 'noanswer', tone: 'attention', busy: false },
  [STATUSES.PAUSED]: { key: 'paused', tone: 'quiet', busy: false },
  [STATUSES.RESTARTING]: { key: 'restarting', tone: 'quiet', busy: false },
  // B1653: the chat compacts its conversation between turns: quiet like Restarting, never busy (it does no work).
  [STATUSES.COMPACTING]: { key: 'compacting', tone: 'quiet', busy: false },
  [STATUSES.STOPPED]: { key: 'stopped', tone: 'quiet', busy: false },
  [STATUSES.FREE]: { key: 'free', tone: 'quiet', busy: false },
  [STATUSES.ASLEEP]: { key: 'asleep', tone: 'quiet', busy: false },
  [STATUSES.NOT_RUNNING]: { key: 'off', tone: 'attention', busy: false },
  [STATUSES.UNKNOWN]: { key: 'unknown', tone: 'late', busy: false },
  // F9: the chat's Workers mod was unloaded: the board cannot reach it until the person restarts it.
  [STATUSES.LINK_GONE]: { key: 'linkgone', tone: 'attention', busy: false },
})

/** The head count's keys, in the statuses order (the head's counts are one number per status). */
export const COUNT_KEYS = Object.freeze(STATUS_LIST.map(status => STATUS_FACTS[status].key))

/** An Unknown status is quiet under this age, and needs a look after it (the brief: "quiet under 2 min, attention after"). */
export const UNKNOWN_ATTENTION_MS = 2 * MIN
/** A new conversation (a clear) reads Restarting this long at most, counted from the moved card's `cleared.at`. */
export const RESTART_SHOWN_MS = 2 * MIN
/** An age is shown on the pill only over this (the brief: "Working · 25 s ago"). */
export const AGE_SHOWN_MS = 10_000

/** The old state names (history.jsonl's `state`, a lane without a status) as the new statuses: for the day bars and old lanes. */
export const STATUS_OF_STATE = Object.freeze({
  free: STATUSES.FREE, working: STATUSES.WORKING, waiting: STATUSES.WAITING, interrupted: STATUSES.STOPPED, suspended: STATUSES.PAUSED, off: STATUSES.NOT_RUNNING, unknown: STATUSES.UNKNOWN,
})

const LIMIT_NAMES = { fiveHour: 'session limit', week: 'weekly limit' }
const hourMinute = ms => `${String(new Date(ms).getHours()).padStart(2, '0')}:${String(new Date(ms).getMinutes()).padStart(2, '0')}`
/**
 * A lane's "since" time as the page writes it (board.js `sinceClock`): the clock for today, "yesterday 23:54" for yesterday,
 * "8 Nov 23:54" for an older day, by the local day of `now`.
 */
export function sinceClock(ms, now) {
  const day = new Date(ms)
  const today = new Date(now)
  const back = Math.round((new Date(today.getFullYear(), today.getMonth(), today.getDate()) - new Date(day.getFullYear(), day.getMonth(), day.getDate())) / 86_400_000)
  if (back <= 0) return hourMinute(ms)
  if (back === 1) return `yesterday ${hourMinute(ms)}`
  return `${day.getDate()} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][day.getMonth()]} ${hourMinute(ms)}`
}
const hourMinuteSecond = ms => `${hourMinute(ms)}:${String(new Date(ms).getSeconds()).padStart(2, '0')}`
const finite = value => Number.isFinite(value)

/** Why a suspended lane is paused, in a few words: the limit (and until when), or the steps it is parked behind. */
function pausedWhy(held) {
  // P1 (2026-11-09): a wait on a chat, recorded by the holder: "waits for chat 1 (its go to land) since 11:24".
  if (isChatWait(held)) return chatWaitWords(held)
  // The lead's ruling of 2026-11-11 (B1094 and Q715): a wait for the person's recap: "waits for your recap of G60 (Q715)".
  if (isRecapWait(held)) return recapSuspensionWords(held)
  // The asset wait (2026-11-11, the B1124 case): "waits for Codex: A224-A227 since 10:43".
  if (isAssetWait(held)) return assetWaitWords(held)
  if (held?.by === 'parked') return `until ${(held.on ?? []).join(' and ')}`
  const limit = LIMIT_NAMES[held?.limit] ?? 'session limit'
  const who = held?.by === 'app' ? 'stopped by the app at the' : 'paused for the'
  return `${who} ${limit}${finite(held?.until) ? `, until ${hourMinute(held.until)}` : ''}`
}

/**
 * The chat's one status. Input (all read, none written):
 * - `lane`: the lane as the board builds it: `state`, `isRunning`, `asleep`, `asleepSince`, `report` (`{ state, since, at }` or
 *   null), `suspended`, `offWhy`, `offSince`, `heldBy`, `waitsForPartner`, `cutOffAt`;
 * - `handover`: `{ state, why, step }` of a worker on the hand-over (work/handover.mjs `decide`), else null: rows 3 to 6 and
 *   the Free of such a worker are the hand-over's; with null (the escape hatch, the main chat, the partner...) they do not apply;
 * - `modRun`: the Workers-mod rollout's entry for the chat (`status`), or null; `clearedAt`: when its card says it was cleared
 *   (null: never); `isPersonPause`: the person pauses all chats now; `isUnsaved`: it holds a step with no checkpoint since;
 *   B1612: `pausedBackground`, what the pause's card says of its background work (only 'command' leaves the chat still), or null;
 *   the lazy clear: `clearing`, the stage of the clear still on its way in its envelope in flight (`{ stage, at }`,
 *   work/handover.mjs `clearingOf`), or null;
 * - `now`, `unknownAfterMs`: the board's clock and the report's age limit; `isCompactingShown` false gives the status beneath a
 *   compaction (B1653: the same rules with the Compacting rule left out).
 * Output `{ status, why, since, reportAt, age }`: `why` a few plain words (or null), `since` when the state began (apart from
 * the age), `reportAt` the report's time, `age` how old the information is (`now - reportAt`; for an Unknown chat that has
 * not reported since its clear, counted from the clear; null where nothing is known).
 */
export function statusOf({ lane, handover = null, modRun = null, clearedAt = null, isPersonPause = false, isUnsaved = false, pausedBackground = null, clearing = null, now, unknownAfterMs = 30_000, isCompactingShown = true }) {
  const report = lane.report ?? null
  const reportAt = finite(report?.at) ? report.at : null
  const out = (status, why = null, since = null, age = reportAt === null ? null : Math.max(0, now - reportAt)) => ({ status, why, since: finite(since) ? since : null, reportAt, age })
  const state = lane.state
  const asleep = lane.asleep === true
  const isFreshBusy = report?.state === 'busy' && reportAt !== null && now - reportAt <= unknownAfterMs
  const hand = handover?.state ?? null
  // B1051 (X153): a free worker the board gives no step of a model (its set failed) says so; the page reads this why.
  const banWhy = typeof handover?.why === 'string' && (handover.why.includes(BAN_WHY_MARK) || handover.why.includes(REFUSED_MARK)) ? handover.why : null
  const partner = (lane.waitsForPartner ?? []).length > 0 || lane.heldBy === 'partner'
  // B1653: the time the chat's compaction began, from a fresh report only and for 10 minutes at most (chatReport.mjs `compactingAt`,
  // the one rule); null when none runs. The status shows it; only Pause all decides on it (work/pause.mjs).
  // `isCompactingShown` false: the status beneath a compaction (chat 1's review c: the page's remove warning and lane window go by it).
  const compacting = isCompactingShown ? compactingAt(report, now, unknownAfterMs) : null

  // 1. Working: a fresh report says busy (also background work after a reported step, and a wait for the partner). A fresh busy
  // report beats a pause note read from a lagging transcript; only the app's own stop line and the person's pause hold it.
  if (!asleep) {
    // B1612: under the person's pause a lane held by a background command alone is stopped, as the card says (one reading, pause.mjs).
    if (isPersonPause && pausedBackground === 'command' && state === 'working' && lane.heldBy === 'background') return out(STATUSES.PAUSED, 'background command runs', report?.since)
    // The asset wait (the person's "A, Working"): the provider's line, "Codex draws 4 pictures for it · 2 of 4 done · since 10:43".
    // The asset-stop rerun (2026-11-11, A245): a background-only lane whose asset requests are all final for over 30 running minutes says so, attention after 60.
    if (state === 'working' && lane.heldBy === 'background' && typeof lane.backgroundNoNews?.words === 'string') return { ...out(STATUSES.WORKING, lane.backgroundNoNews.words, lane.backgroundNoNews.since), attention: lane.backgroundNoNews.attention === true }
    // 2026-11-13 (Q742, Q744): its popup ask is about the board's own tool: its call to the board is slow, the person has nothing to do.
    if (state === 'working' && lane.boardCall) return out(STATUSES.WORKING, 'its call to the board is slow', lane.boardCall.since ?? report?.since)
    // B1653: a chat that compacts in a turn (the app's own, at its threshold) or beside its background work stays Working, saying so.
    if (state === 'working' && compacting !== null) return out(STATUSES.WORKING, 'compacting', report?.since)
    if (state === 'working') return out(STATUSES.WORKING, lane.heldBy === 'asset' && typeof lane.assetWork?.words === 'string' ? lane.assetWork.words : partner ? 'waits for the partner' : lane.heldBy === 'background' ? 'background' : null, report?.since)
    if (state === 'suspended' && lane.suspended?.by === 'note' && isFreshBusy) return out(STATUSES.WORKING, null, report.since)
  }
  // 2a. F9 (chat 1's fix item 7, 2026-11-13): its Workers mod was unloaded and the board cannot reach it (src/modGone.mjs): this before
  // Waiting for you (an answer would reach no mod), the hand-over's Did not answer, Unknown and Not running, which would only guess.
  // The person restarts the chat.
  if (lane.modGone !== null && lane.modGone !== undefined) return out(STATUSES.LINK_GONE, MOD_GONE_WHY, lane.modGone.at)
  // 2. Waiting for you: a fresh report says asking, or a blocking ask is open.
  if (state === 'waiting') return out(STATUSES.WAITING, null, report?.since)
  // 3 to 6, a worker on the hand-over: its report's check runs, a task is being handed or offered, the hand-over is held, or it
  // did not answer.
  if (hand === 'checking') return out(STATUSES.CHECKING, handover.step ?? null)
  // The lazy clear (R3, D6): while its clear is on its way, the pill's why says the clear's stage and its time (the pill set
  // stays change 2's).
  if (hand === 'handing') return out(STATUSES.HANDING, clearing !== null ? `clearing… ${clearing.stage} ${hourMinuteSecond(clearing.at)}` : handover.step ?? null)
  if (hand === 'offered') return out(STATUSES.OFFERED, handover.step ?? null)
  if (hand === 'held') return out(STATUSES.HELD, handover.why ?? null)
  if (hand === 'unknown' && typeof handover.why === 'string' && handover.why.startsWith(UNANSWERED_WHY)) return out(STATUSES.NO_ANSWER, handover.step ?? null)
  // B1653 (F103 part 2): an idle chat that compacts is Compacting, since the compaction began, before Paused, Restarting, Stopped and
  // Free (the Advisor compacted 19:05:09-19:10:48 on 2026-11-30 and read Free). In the person's pause it reads Paused, saying so,
  // so the row, the pause card and the day bar agree.
  if (compacting !== null && report.state === 'idle' && !asleep) return isPersonPause ? out(STATUSES.PAUSED, 'compacting', compacting) : out(STATUSES.COMPACTING, null, compacting)
  // 7. Paused: the app's stop line, a standing pause note, a parked step; the hand-over's suspended (the person's pause, a full
  // limit); the person's pause once the chat has stopped. One cut off with no checkpoint since the pause is unexpected: it stays Stopped.
  const isUnexpected = isPersonPause && isUnsaved && state === 'interrupted' && !asleep
  if (state === 'suspended') return out(STATUSES.PAUSED, pausedWhy(lane.suspended), lane.suspended?.since)
  if (hand === 'suspended' && !isUnexpected) return out(STATUSES.PAUSED, handover.why ?? null)
  if (isPersonPause && !isUnexpected && (state === 'free' || state === 'interrupted')) return out(STATUSES.PAUSED, 'you paused the chats')
  // 8. Restarting: the hand-over's restart, a Workers-mod rollout asked of the chat, or a new conversation (a clear) that has not
  // reported yet, for two minutes after the clear.
  // B1720: a worker on an older mod whose restart was asked over RESTART_NET_MS ago still reports: Restarting, saying its restart did not
  // happen (it was Unknown, which says there is no report). Only the person's restart of the chat ends it, so it asks for a look once UNKNOWN_ATTENTION_MS of the board's running time passed since it went late (`handover.lateMs`); a lane that is off or unknown keeps its own status (rules 12, 13).
  const isLateRestart = hand === 'restarting' && handover.why === RESTART_LATE_WHY
  if (isLateRestart && state !== 'off' && state !== 'unknown' && lane.isRunning !== false) return { ...out(STATUSES.RESTARTING, RESTART_LATE_WHY), attention: finite(handover.lateMs) && handover.lateMs > UNKNOWN_ATTENTION_MS }
  if ((hand === 'restarting' && !isLateRestart) || (modRun !== null && (modRun.status === 'asked' || modRun.status === 'due'))) return out(STATUSES.RESTARTING, 'the new Workers mod')
  const isNewConversation = finite(clearedAt) && now - clearedAt <= RESTART_SHOWN_MS && !(reportAt !== null && reportAt >= clearedAt)
  if (isNewConversation) return out(STATUSES.RESTARTING, 'a new conversation', clearedAt)
  // Rule 15: a step held with an ask held for the person's words: its chat re-checks that ask; quiet, not a stopped worker.
  if (state === 'interrupted' && typeof lane.heldAsk === 'string' && !asleep) return out(STATUSES.PAUSED, `waits for its re-check of ${lane.heldAsk}`, report?.since)
  // 9. Stopped: idle or ended while holding a step.
  if (state === 'interrupted') {
    // B1657 (F106, the B1615 case of 2026-11-30: "Unknown · no report for 3 s"): stopped on a step the board's check sent back (state.mjs
    // reads it as held, work/held.mjs `heldOf`'s `back`): which step and since its check failed, also asleep; the "go on" line's time after.
    const back = lane.held?.state === 'review' && finite(lane.held?.back?.checkAt) && lane.held.back.checking !== true ? lane.held : null
    if (back !== null) return out(STATUSES.STOPPED, `${back.id} is back with it since ${sinceClock(back.back.checkAt, now)}${finite(handover?.asked) ? `; asked to go on at ${hourMinute(handover.asked)}` : ''}`, back.back.checkAt)
    // The asset wait (2026-11-11): its step's last asset request failed while it waited: the failure, never a silent Stopped.
    if (typeof lane.assetFailed === 'string' && lane.assetFailed !== '') return out(STATUSES.STOPPED, `${lane.assetFailed}${finite(handover?.asked) ? `; asked to go on at ${hourMinute(handover.asked)}` : ''}`, asleep ? lane.asleepSince : report?.since)
    // Signals change 3: the hand-over asked it to go on (its "go on" line of this stopped spell).
    if (finite(handover?.asked)) return out(STATUSES.STOPPED, `asked to go on at ${hourMinute(handover.asked)}`, asleep ? lane.asleepSince : report?.since)
    if (asleep) return out(STATUSES.STOPPED, 'resumes by itself', lane.asleepSince)
    if (report?.state === 'idle') return out(STATUSES.STOPPED, `task open since ${sinceClock(report.since, now)}`, report.since)
    return out(STATUSES.STOPPED, finite(lane.cutOffAt) ? `cut off at ${hourMinute(lane.cutOffAt)}` : 'cut off by a restart', lane.cutOffAt)
  }
  // 11. Asleep: the process ended while the chat is idle (a message wakes it). Before Free: an asleep chat is not "free to run".
  // The asset wait: a chat asleep while the provider draws is Working for that (the task's state); the provider's word wakes it.
  if (asleep && state === 'working' && lane.heldBy === 'asset' && typeof lane.assetWork?.words === 'string') return out(STATUSES.WORKING, lane.assetWork.words, lane.asleepSince)
  // B1619: a worker that leaves after its last step says so where it would be free (no new status).
  const leavesWhy = typeof lane.leaving?.lastStep === 'string' ? `leaves after ${lane.leaving.lastStep}` : null
  if (asleep && (state === 'free' || state === 'working')) return out(STATUSES.ASLEEP, state === 'working' ? 'waits for the partner' : leavesWhy ?? banWhy, lane.asleepSince)
  // 10. Free: the hand-out would take it now. A worker on the hand-over: its hand-over FREE; a worker on the timers, the main chat,
  // the partner, the supervisor, the product owner: idle and nothing held (`state` free).
  if (state === 'free' && lane.isRunning !== false && (handover === null || hand === 'free')) return out(STATUSES.FREE, leavesWhy ?? banWhy)
  // 12. Not running: the process is gone and will not wake by itself (a wake failed, the session ended with no app session, silent,
  // unreported).
  if (state === 'off' || (lane.isRunning === false && !asleep)) return out(STATUSES.NOT_RUNNING, lane.offWhy ?? 'its chat is closed', lane.offSince)
  // 13. Unknown: no report to go by. Its age counts from the last report, else from the clear that began the conversation.
  const age = reportAt !== null ? Math.max(0, now - reportAt) : finite(clearedAt) ? Math.max(0, now - clearedAt) : null
  return out(STATUSES.UNKNOWN, hand === 'unknown' ? handover.why ?? null : null, null, age)
}

/** Whether a status is counted among the busy chats (Working, and B1643's Running tests and Waiting for a test slot). */
export const isBusyStatus = status => STATUS_FACTS[status]?.busy === true

/** B1643: a read of the test queue older than this gives no test status (the lane shows its own status, as before). */
export const TEST_READ_FRESH_MS = 60_000
/** B1643: the first Workers mod that knows the test statuses (its pane marks them at work); a chat on an older one gets its own status. */
export const TEST_STATUS_MOD = '0.48.0'
/** B1643: the words beside a test status whose run is a go-live's gate. */
export const GOLIVE_WHY = 'for its go-live'

/**
 * B1643 (the person's pick B, 2026-11-30: "an additional green status like running tests, or waiting for test spot"): what a worker's
 * row shows in place of its status while a test run of its step holds a slot of the PC's test queue ("Running tests") or waits in its
 * line ("Waiting for a test slot"), or null. DISPLAY ONLY: the lane keeps its own status (`statusOf`), and everything that decides
 * (the hand-out, the wakes, the wait lines' pick-up, the rules, the row's bar and time) reads that one. PURE.
 * - `shown`: the lane's own status (`statusOf`); a test status replaces only a quiet Working, or a Paused that is the worker's own wait
 *   on a chat (outside the person's pause) while its own go-live's gate runs or waits; every other status goes first (Waiting for you, Held, Stopped, Link gone, a limit...);
 * - `test`: `{ run, place, at }`, the worker's run (testQueue.mjs `workerRunsOf`) and when the queue was read, or null: a read older than
 *   TEST_READ_FRESH_MS, or none, gives none;
 * - `isTurn`: a turn of the chat runs (pause.mjs `runsTurn`): a run that waits shows only once the turn ended; one that runs shows also in it.
 * Output `{ status, why, since, place, isGoLive }`: `why` the status's own words beside it (never "background"), and "for its go-live" for a
 * go-live's gate; `since` when the run began (running) or came (waiting); `place` 1 for the next to start (waiting only).
 */
export function testStatusOf({ shown, lane, test = null, isTurn = false, isPersonPause = false, now }) {
  const run = test?.run ?? null
  if (run === null || !finite(test.at) || !finite(now) || now - test.at > TEST_READ_FRESH_MS) return null
  const isQuietWorking = shown?.status === STATUSES.WORKING && shown.attention !== true
  const isOwnChatWait = shown?.status === STATUSES.PAUSED && !isPersonPause && lane?.state === 'suspended' && isChatWait(lane.suspended)
  if (!isQuietWorking && !isOwnChatWait) return null
  const isGoLive = typeof run.gate === 'string' && run.gate !== ''
  // Chat 1's review (2): under its own wait on a chat only the worker's own go-live's gate shows (the run the landing lock names); any
  // other run of its step (chat 1's own, a builder's background run on a checker's row) leaves it Paused, and not counted busy.
  if (isOwnChatWait && !isGoLive) return null
  const own = typeof shown.why === 'string' && shown.why !== '' && shown.why !== 'background' ? shown.why : null
  const why = [isGoLive ? GOLIVE_WHY : null, own].filter(one => one !== null).join(' · ') || null
  const since = finite(run.since) ? run.since : null
  if (run.state === 'running') return { status: STATUSES.RUNNING_TESTS, why, since, place: null, isGoLive }
  if (run.state === 'waiting' && run.idle !== true && !isTurn && Number.isInteger(test.place) && test.place > 0) return { status: STATUSES.TEST_WAIT, why, since, place: test.place, isGoLive }
  return null
}

/** B1643: "1st", "2nd", "3rd", "11th", "22nd". */
export function ordinal(n) {
  const tens = n % 100
  if (tens >= 11 && tens <= 13) return `${n}th`
  return `${n}${({ 1: 'st', 2: 'nd', 3: 'rd' })[n % 10] ?? 'th'}`
}

/** B1643: the status a chat shows: its test status where it has one, else its own. */
export const shownStatusOf = chat => (typeof chat?.testStatus?.status === 'string' && STATUS_FACTS[chat.testStatus.status] !== undefined ? chat.testStatus.status : chat?.status)

const versionParts = version => String(version ?? '').split('.').map(part => Number.parseInt(part, 10))
/** B1643: whether a Workers mod version is TEST_STATUS_MOD or newer (an unknown one is not). */
export function knowsTestStatus(version) {
  const have = versionParts(version)
  if (have.length < 3 || have.some(part => !Number.isFinite(part))) return false
  const need = versionParts(TEST_STATUS_MOD)
  for (let i = 0; i < 3; i += 1) if (have[i] !== need[i]) return have[i] > need[i]
  return true
}

/** The tone of a status at an age: `quiet` or `attention` (an Unknown one turns to attention after `UNKNOWN_ATTENTION_MS`). */
export function toneOf(status, age = null) {
  const tone = STATUS_FACTS[status]?.tone ?? 'quiet'
  return tone === 'late' ? (finite(age) && age > UNKNOWN_ATTENTION_MS ? 'attention' : 'quiet') : tone
}

/** The head's counts: one number per status (every key present), over the chats that carry a status (a leftover has none). */
export function countsOf(chats) {
  const counts = Object.fromEntries(COUNT_KEYS.map(key => [key, 0]))
  // B1619 (chat 1's review, finding 86): a worker that leaves after its last step is never counted free (it takes nothing new); the head
  // counts it apart, `leaving`, beside the statuses.
  let leaving = 0
  for (const chat of chats) {
    if (typeof chat?.status !== 'string' || STATUS_FACTS[chat.status] === undefined) continue
    // B1643: the status the row shows (a test status where it has one), so the head counts what the pills say.
    const key = STATUS_FACTS[shownStatusOf(chat)].key
    if ((chat.leaving ?? null) !== null && key === 'free') leaving += 1
    else counts[key] += 1
  }
  return leaving === 0 ? counts : { ...counts, leaving }
}

/** The most chats the take answer's `statuses` names, and the longest why it carries (the mod keeps the same caps). */
export const STATUSES_MOST = 50
export const STATUS_WHY_CHARS = 120
const NAME_CHARS = 80

/**
 * Signals change 2c: the take answer's `statuses`, for the Workers pane in the Claude app. One entry per chat of the set the
 * work API's roles map uses (server.mjs `workCtx`): the non-leftover chats of `state.chats`, then the Advisor, its helper, the
 * Supervisor and the Product owner, each `{ name, status, why, tone, since, reportAt }` straight from what the page draws
 * (`status`, `why`, `since`, `reportAt` as the state carries them, `tone` from `toneOf`). `age` is NOT sent: the pane works it
 * out from `reportAt` with the page's `AGE_SHOWN_MS` rule, so pane and pill agree. Capped at `STATUSES_MOST` entries. Display
 * only: nothing reads it back. Signals 7c (Workers mod 0.30.0): and `held`, the step the lane holds by the store with the row's
 * time words at `now` (`heldEntry`), or null; the pane draws it in place of the card's task words.
 */
export function statusesOf(state, now = null, mod = null) {
  // B1643: a chat whose Workers mod knows the test statuses (`mod`, the version its take said) gets them; an older one its own status.
  const isTestShown = knowsTestStatus(mod)
  const chats = (state?.chats ?? []).filter(chat => chat?.isLeftover !== true)
  const sides = [state?.advisor, state?.advisorHelper, state?.supervisorChat, state?.productOwner].filter(chat => chat !== null && chat !== undefined)
  // Chat 1's verifier of 0.32.0 (G2): `held` only for a worker lane (the main chat and the role chats never hold a step by the board:
  // their cards' words are their own), and only from a store the board read (`store.ok` false: no verdict at all, so a chat's mod
  // clears no card on a failed read).
  const storeOk = state?.store?.ok !== false
  const holds = chat => storeOk && chats.includes(chat) && chat.isMain !== true
  const seen = new Set()
  const out = []
  for (const chat of [...chats, ...sides]) {
    if (typeof chat.name !== 'string' || chat.name === '' || seen.has(chat.name) || typeof chat.status !== 'string') continue
    seen.add(chat.name)
    const test = isTestShown && shownStatusOf(chat) !== chat.status ? chat.testStatus : null
    const why = test !== null ? testWhy(test, now) : chat.why
    out.push({
      name: chat.name.slice(0, NAME_CHARS),
      status: test !== null ? test.status : chat.status,
      why: typeof why === 'string' ? why.slice(0, STATUS_WHY_CHARS) : null,
      tone: test !== null ? 'quiet' : chat.attention === true ? 'attention' : toneOf(chat.status, chat.age ?? null),
      since: test !== null ? test.since ?? null : finite(chat.since) ? chat.since : null,
      reportAt: finite(chat.reportAt) ? chat.reportAt : null,
      ...(holds(chat) ? { held: heldEntry(chat.held, now) } : {}),
    })
    if (out.length >= STATUSES_MOST) break
  }
  return out
}

/**
 * B1643: a test status's words beside it, as the page says them: "4 min" (how long it runs, at `now`) or "2nd" (its place in the line),
 * and its own why after ("4 min · for its go-live"). The pane draws them as a status's why.
 */
export function testWhy(test, now) {
  const head = test.status === STATUSES.RUNNING_TESTS ? (finite(test.since) && finite(now) ? spanText(Math.max(0, now - test.since)) : null) : Number.isInteger(test.place) ? ordinal(test.place) : null
  return [head, test.why ?? null].filter(one => typeof one === 'string' && one !== '').join(' · ') || null
}

/** 7c: the longest title of a held step the take sends (the Workers mod refuses a longer one). */
export const HELD_TITLE_CHARS = 60

/**
 * Signals 7c (Workers mod 0.30.0): the held step of a status entry, for the pane's line: `{ id, title (cut to 60), time }`, the
 * time in the row's words (`heldTimeText`), or null for a chat that holds none (the main chat, a free worker, a side chat).
 */
export function heldEntry(held, now) {
  if (held === null || held === undefined || typeof held.id !== 'string' || held.id === '') return null
  const title = typeof held.title === 'string' ? held.title.replace(/\s+/g, ' ').trim() : ''
  return { id: held.id, title: title.length > HELD_TITLE_CHARS ? `${title.slice(0, HELD_TITLE_CHARS - 1)}…` : title, time: heldTimeText(held, now) }
}

const pad2 = value => String(value).padStart(2, '0')
/** A length of time as the page's `span` (public/board.js, times part) words it: "40 min", "1 h 50". */
function spanText(ms) {
  const minutes = Math.round(ms / MIN)
  if (minutes < 1) return 'under a minute'
  if (minutes < 60) return `${minutes} min`
  const hours = Math.floor(minutes / 60)
  if (hours >= 48) return `${Math.round(hours / 24)} days`
  return minutes % 60 === 0 ? `${hours} h` : `${hours} h ${pad2(minutes % 60)}`
}

/**
 * Signals 7c: a held step's time as the worker's row says it (public/board.js `heldTime`, its main and its "of" words): "1 h 56
 * of its 2 h" (left of its size), "12 min over its 2 h", "– of its 2 h" (no take recorded), "No time" (no size). Null without
 * a held step or a clock. Mirrors the page (test/chatStatus.state.test.mjs runs the page's own heldTime beside it).
 */
export function heldTimeText(held, now) {
  if (held === null || held === undefined || !finite(now)) return null
  const eta = held.eta ?? null
  // eta-remaining (2026-11-11): its latest estimate minus the working time since (state.mjs `heldEstimateOf`), as the page words it.
  if (eta === null || !finite(eta.at)) return finite(held.size) ? `– · its size ${spanText(held.size * MIN)}` : 'No time'
  const said = finite(eta.saidAt) ? ` · ${eta.from === 'own' ? 're-estimated' : 'estimated'} ${sinceClock(eta.saidAt, now)}` : ''
  const left = eta.at - now
  return left > 0 ? `${left < MIN / 2 ? 'under a minute left' : `about ${spanText(left)} left`}${said}` : `past its estimate since ${sinceClock(eta.at, now)}${eta.asked === true ? ' · new estimate asked' : ''}`
}

/**
 * The tail of a take: the hand-out first (`hand()` gives the envelope or null), then `readState.reset()` when one went out, and
 * only then the statuses, so a worker just handed an envelope sees its new status (the state is cached for 2 s, so the reset
 * is what makes this read fresh; no extra build otherwise). `{ envelope, statuses }`.
 */
export async function handedWithStatuses({ hand, readState, now = null, mod = null }) {
  const envelope = await hand()
  if (envelope !== null) readState.reset()
  return { envelope, statuses: statusesOf(await readState(), now, mod) }
}
