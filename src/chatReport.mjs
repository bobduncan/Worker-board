// Redesign Part 1 (2026-10-24, spec .claude/specs/2026-10-24-board-redesign-design.md): every chat's Workers mod tells
// the board its turn state at once on every change and in its 5-second ping (its take): `busy` (a turn runs), `idle`
// (the turn ended), `asking` (AskUserQuestion is open), and `ended` once when its session ends (the review of
// 2026-10-25). The board shows that report instead of guessing (principle 3). A report older than the setting
// `unknownAfterSeconds` is unknown; off when the app started after it, or when it stays silent past `offAfterMinutes`
// (principle 2: never wait for ever). A chat on a mod older than REPORT_MOD sends none and keeps the board's older
// inference. PURE.

import { isOlder, versionOf } from './oldMods.mjs'

/** What a mod reports, and nothing else. */
export const REPORT_STATES = ['busy', 'idle', 'asking', 'ended']

/** The first Workers mod that reports its turn state. */
export const REPORT_MOD = '0.19.0'

/**
 * F38 (B1300): a kept report's own time, when the chat really sent it, or null. T13 moves a report kept from before the
 * board's start to that start (`at`, state.mjs) and keeps its own time as `heardAt` (F9, F26b); a report the board heard
 * since has no `heardAt`, its `at` is its own. Whatever stands for the chat's life (the since of its sleep, the wake
 * spell, "it ran after the failed wake", a carrier's proof of life) reads this; a clock that counts from the start (the
 * age rules, B736's keep) keeps `at`. Seen live 2026-11-21 00:35-00:55: Worker 4's dead chat got a new wake spell at each
 * board start (00:36:54, 00:45:05), one failed launch each, so "could not wake" never went final.
 */
export const heardTimeOf = report => (Number.isFinite(report?.heardAt) ? report.heardAt : Number.isFinite(report?.at) ? report.at : null)

/**
 * When a lane's latest turn of any kind began, or null: the newest of its transcript's typed turn (`turnAt`), its report's own
 * `turn` and the board's receipt of its last turn start (`busyAt`); a turn its own background work began moves only those two.
 * A time, not a state: it holds also from a kept report or for a chat asleep since. The holder timers (holderTimers.mjs) and
 * the resume (pause.mjs) both read this one (B1611).
 */
export function latestTurnStart(lane) {
  const starts = [lane?.turnAt, lane?.report?.turn, lane?.report?.busyAt].filter(Number.isFinite)
  return starts.length === 0 ? null : Math.max(...starts)
}

/**
 * The mod's `report` object as the board keeps it: `{ state, since, background, run, seq }`; `since` a finite time not
 * after `now` (else `now`), `background` true only when the mod says so (background work runs after the turn). The
 * review of chat-reports: `seq` the count that rises with every report of the mod's process, `run` that process (each
 * null when not given): the order of two reports is told by them, never by a clock. Null for anything that is not a
 * report.
 *
 * The wait line (T22, the signals lead's decision of 2026-11-02, .claude/plans/2026-11-02-wait-line-turn-code-check.md): a
 * mod of the release that knows which word it typed says `word`, the outbox id of the word the current turn runs on (busy)
 * or the last turn ran on (idle), and `turn`, that turn's own start (an ask that opens and closes mid-turn leaves it as it
 * is, which `since` does not). Each is kept only when given: `word` a string, or null for a turn that was no word's (a typed
 * line, a hand's message, /clear); a report with no `word` at all is from a mod that does not say (the older rule applies,
 * waitLine.mjs). `turn` a finite time not after `now`. B1612: `agents` beside background work (`agentsOf`).
 */
export function parseReport(value, now) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null
  if (!REPORT_STATES.includes(value.state)) return null
  const since = Number.isFinite(value.since) && value.since <= now ? value.since : now
  const seq = Number.isSafeInteger(value.seq) && value.seq >= 0 ? value.seq : null
  const run = Number.isFinite(value.run) || (typeof value.run === 'string' && value.run.length <= 64) ? value.run : null
  return { state: value.state, since, background: value.background === true, run, seq, ...agentsOf(value), ...wordOf(value, now), ...compactingOf(value, now) }
}

/**
 * B1653: the longest compaction the board believes. The Workers mod ends its own `compacting` after 10 minutes at the latest
 * (hooks/board.ts `COMPACT_MOST_MS`, above the longest measured, 344 s); a report that still says one began longer ago is from a
 * mod that missed its end, and the board reads it as no compaction.
 */
export const COMPACT_MOST_MS = 10 * 60_000

/**
 * B1653: the report's `compacting`, the time the chat's compaction began, kept only when the mod says one runs: a finite time
 * not after `now`. Beside `state` (idle or busy as before), so an older board ignores it; a report from an older mod has none.
 * It is never saved (reportsKept.mjs `savedEntry`): after its own restart the board trusts it only from the chat's next report.
 */
function compactingOf(value, now) {
  return Number.isFinite(value.compacting) && value.compacting <= now ? { compacting: value.compacting } : {}
}

/**
 * B1653: the time a lane's compaction began, when the board believes it at `now`, or null: from a fresh report (`report.at` within
 * `unknownAfterMs`, the statuses' age limit) and for COMPACT_MOST_MS at most. The one rule: the status (statusOf) and Pause
 * all (work/pause.mjs) read it.
 */
export function compactingAt(report, now, unknownAfterMs) {
  const at = report?.at
  return Number.isFinite(report?.compacting) && Number.isFinite(at) && Number.isFinite(now) && now - at <= unknownAfterMs && now - report.compacting <= COMPACT_MOST_MS ? report.compacting : null
}

/** B1653: whether a kept report's `compacting` came or went (or moved): the page is then built anew at once, as for a turn's end. */
export const hasCompactingMoved = (before, after) => (before?.compacting ?? null) !== (after?.compacting ?? null)

/**
 * B1612: whether a helper (a subagent, B1648: or a workflow) is among a report's background work, as `{ agents }`; `{}` when the mod does not say
 * (an older one, or one whose app did not answer) or there is none: then the board does not know, and Pause all takes it as
 * one that may be (work/pause.mjs `backgroundKindOf`).
 */
export const agentsOf = report => (report.background !== true ? {} : {
  ...(typeof report.agents === 'boolean' ? { agents: report.agents } : {}),
  // B1640 (remark 2): `unsure`, the mod's background is only its guess after a load (it could not tell what runs), carried beside
  // `agents` so that every copy of a report keeps it (parseReport, reportsKept.mjs `savedEntry`, state.mjs, keptDecide.mjs), also over a
  // board restart. Kept only when true; a report without it is known work, as before.
  ...(report.unsure === true ? { unsure: true } : {}),
})

/** The report's `word` and `turn` as kept: only what the mod gave, in a shape `savedEntry` accepts again. */
function wordOf(value, now) {
  const named = value.word === null || isWordId(value.word) ? { word: value.word } : {}
  return { ...named, ...(Number.isFinite(value.turn) && value.turn <= now ? { turn: value.turn } : {}) }
}

/** An outbox id as the mod names it: a short, non-empty string. */
export const isWordId = value => typeof value === 'string' && value !== '' && value.length <= 64

/**
 * Whether a chat's kept report moved in what the wait line reads (`before` the kept entry, `after` the new one, each
 * undefined for none): its state, the board's receipt of its last turn start (`busyAt`), the word its turn runs on, the
 * turn's own start. The 5-second ping repeats them unchanged (only `seq` and `at` move) and moves nothing: the server keeps
 * what the lines saw on a move only, never on every ping.
 */
export function hasMoved(before, after) {
  if (after === undefined || after === null) return false
  if (before === undefined || before === null) return true
  return before.state !== after.state || (before.busyAt ?? null) !== (after.busyAt ?? null) || before.word !== after.word || (before.turn ?? null) !== (after.turn ?? null)
}

/**
 * A lane's state from the chat's last report (`entry`, with `at`: when the board got it), or null without one (the
 * caller keeps the older inference). `why` says what holds a working idle chat (`background`, `partner`) or why it is
 * off (`ended`, `silent`, `app`).
 *
 * - Ended: T13 part 3, asleep at once (off only without an app session, `hasAppSession`). Stale (older than
 *   `unknownAfterMs`): asleep when the app started after it (`appRuns`
 *   false, from `appStartedAt`) or it is silent past `offAfterMs` (`asleepLane`), else unknown.
 * - Fresh: busy is working, asking waiting. Idle: waiting while a blocking ask on the person is open; working while
 *   background work runs (not once its task is reported, `isTaskReported`: B148) or a blocking ask waits for the
 *   partner's answer; interrupted while it holds a task (a worker stopped mid-task: never free, so no new work goes to
 *   it); else free. A chat that reports runs.
 */
export function laneFromReport(entry, { now, unknownAfterMs, offAfterMs = Infinity, holdsTask, hasBlockingAsk, waitsForPartner = false, worksForAsset = false, isTaskReported = false, appRuns, appStartedAt = null, wokenAt = null, hasAppSession = true }) {
  if (entry === null || entry === undefined) return null
  // T13 part 3 (the coordinator, seen live 2026-10-28: Worker 3, a routine chat, ended its session after its idle turn and
  // read Not running): a chat on the board whose session ended is asleep since then, as any asleep chat: a message wakes
  // it. Off only without an app session to wake it by. The since is the chat's own, the time its session ended: an app or
  // board start that came later does not move it (the board-dev chat, 2026-11-01: after the restart of 12:53 every chat
  // read "Asleep · since 12:53", while Worker 2 had slept since 16:05 the day before).
  if (entry.state === 'ended') {
    const since = Number.isFinite(entry.since) ? entry.since : entry.at
    if (!hasAppSession || !Number.isFinite(since)) return { state: 'off', isRunning: false, why: 'ended' }
    return asleepLane(entry, { since, now, offAfterMs, holdsTask, hasBlockingAsk, waitsForPartner, worksForAsset, isTaskReported, wokenAt })
  }
  if (!Number.isFinite(entry.at) || now - entry.at > unknownAfterMs) {
    const since = asleepSince(entry, { now, offAfterMs, appRuns, appStartedAt, holdsTask })
    if (since !== null) return asleepLane(entry, { since, now, offAfterMs, holdsTask, hasBlockingAsk, waitsForPartner, worksForAsset, isTaskReported, wokenAt })
    if (appRuns === false) return { state: 'off', isRunning: false, why: 'app' }
    if (!Number.isFinite(entry.at) || now - entry.at > offAfterMs) return { state: 'off', isRunning: false, why: 'silent' }
    return { state: 'unknown', isRunning: null }
  }
  if (entry.state === 'busy') return { state: 'working', isRunning: true }
  if (entry.state === 'asking') return { state: 'waiting', isRunning: true }
  if (hasBlockingAsk) return { state: 'waiting', isRunning: true }
  // The asset wait (the person's "A, Working", 2026-11-11, the B1124 case): the provider draws its pictures between its turns: the task's work
  // goes on; before the background hold, so a chat waiting in the background for its pictures says what Codex does (the A245 case).
  if (worksForAsset) return { state: 'working', isRunning: true, why: 'asset' }
  if (entry.background === true && !isTaskReported) return { state: 'working', isRunning: true, why: 'background' }
  if (waitsForPartner) return { state: 'working', isRunning: true, why: 'partner' }
  if (holdsTask) return { state: 'interrupted', isRunning: true }
  return { state: 'free', isRunning: true }
}

/**
 * T13 part 3 (the person, 2026-10-28: after a restart "suspended keeps suspended, free = free, working is working,
 * interrupted is interrupted. the goal is to not have 'Unknown' or unintentionally 'Not running'"): since when a chat whose
 * last report stands sleeps, or null. Its process ended while nothing changed for it: the app started after the report
 * (`appRuns` false, B315's fact: since the app's start), or (the coordinator, seen live 2026-10-28: Workers 2 and 3 run
 * as routine chats, whose process ends with their turn) the board has heard nothing from it for longer than `offAfterMs`
 * since a report of idle, or of busy on a task it holds (since the report). A chat busy on nothing, or asking, that falls
 * silent is off as before (B736: a chat silent alone). Nothing but a message wakes it again.
 * F38 (B1300): the since is the report's own time (`heardTimeOf`), never the board's start a kept report was moved to: the
 * age clock (`now - entry.at`) counts from the start as T13 says, but a board start does not begin the chat's sleep anew
 * (the wake record's spell, src/wake.mjs `spellOf`).
 */
function asleepSince(entry, { now, offAfterMs, appRuns, appStartedAt, holdsTask }) {
  if (!Number.isFinite(entry.at)) return null
  const own = heardTimeOf(entry)
  if (appRuns === false) return Number.isFinite(appStartedAt) ? appStartedAt : own
  const canSleep = entry.state === 'idle' || (entry.state === 'busy' && holdsTask)
  return canSleep && now - entry.at > offAfterMs ? own : null
}

/**
 * T13 part 3: the lane of an asleep chat (`since`): it keeps what its last report said, not running (`isRunning` false, so
 * a word to it brings the board's start word), with `asleep` and `asleepSince`. Idle is free (the hand-out gives it a task,
 * whose line wakes it); asking, or a blocking ask on the person, waits for the person; waiting for the partner's answer
 * stays so; a turn that ran (busy, or background work, which ended with the process) or a task it holds is interrupted,
 * and the board sends it one resume word (hands.mjs). Not running only once a wake did not take: a start or resume word
 * reached it (`wokenAt`, since it fell asleep) and it stayed silent for longer than `offAfterMs` after it.
 */
function asleepLane(entry, { since, now, offAfterMs, holdsTask, hasBlockingAsk, waitsForPartner, worksForAsset = false, isTaskReported, wokenAt }) {
  // Signals change 4: with `sleptSince`, so the wake record's spell of it stays the same (src/wake.mjs `spellOf`): one try per path.
  if (Number.isFinite(wokenAt) && wokenAt >= since && now - wokenAt > offAfterMs) return { state: 'off', isRunning: false, why: 'woken', wokenAt, sleptSince: since }
  const asleep = { isRunning: false, asleep: true, asleepSince: since }
  if (entry.state === 'busy') return { state: 'interrupted', ...asleep }
  if (entry.state === 'asking' || hasBlockingAsk) return { state: 'waiting', ...asleep }
  // The asset wait: the provider draws while the chat sleeps; the provider's word wakes it (deliver.mjs).
  if (worksForAsset) return { state: 'working', why: 'asset', ...asleep }
  // B1640 (remark 2): background the mod only guessed (`unsure`, after a load it could not read) is no work once the process ended: the
  // app's crash took it with it, and the checks below decide (a step held, or free). Known background work stays as before. What failing
  // would look like: a finished idle chat read "interrupted" after a crash and woken with "go on from where you were".
  if (entry.background === true && entry.unsure !== true && !isTaskReported) return { state: 'interrupted', ...asleep }
  if (waitsForPartner) return { state: 'working', why: 'partner', ...asleep }
  if (holdsTask) return { state: 'interrupted', ...asleep }
  return { state: 'free', ...asleep }
}

/**
 * Gap 1 (principle 3: know, don't guess): the lane of a chat whose card says a Workers mod that reports (`cardMod`) and
 * that sent the board no report, or null (the caller keeps the older inference: an older mod, no card, or a board that
 * has run less than `unknownAfterMs`). Off (`why` `unreported`) once `offAfterMs` has passed since the later of the
 * board's start and the card's last write (`cardAt`), else unknown.
 */
export function laneWithoutReport({ cardMod, cardAt = null, boardStartedAt, now, unknownAfterMs, offAfterMs = Infinity }) {
  if (!modReports(cardMod) || !Number.isFinite(boardStartedAt) || now - boardStartedAt < unknownAfterMs) return null
  const from = Math.max(boardStartedAt, Number.isFinite(cardAt) ? cardAt : -Infinity)
  return now - from >= offAfterMs ? { state: 'off', isRunning: false, why: 'unreported' } : { state: 'unknown', isRunning: null }
}

/**
 * B930 (X131, X109): how many pieces of background work a chat started still run, from one source for the clear's refusal
 * (server.mjs save-log), the hold's release (work/handover.mjs) and the lane (state.mjs, read by say.mjs's B739 line): its
 * mod's report (`report`, `{ state, background, at, session }`) while it is idle, of this session and no older than
 * `freshMs` (the mod keeps the ids of what it started and stopped: 1 or 0), else what `transcript()` counts (called only
 * then; it may answer a promise). A busy or asking report says nothing of the background (the mod sends it for idle only).
 */
export function backgroundOf(report, { session = null, now, freshMs, transcript }) {
  const isFresh = report !== null && report !== undefined && report.state === 'idle' && Number.isFinite(report.at) && now - report.at <= freshMs
    && (session === null || report.session === undefined || report.session === session)
  return isFresh ? (report.background === true ? 1 : 0) : transcript()
}

/** Whether a Workers mod of this version reports its turn state: at least REPORT_MOD. */
export function modReports(version) {
  const mine = versionOf(version)
  return mine !== null && !isOlder(mine, versionOf(REPORT_MOD))
}
