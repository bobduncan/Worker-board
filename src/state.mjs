// Puts the sources together into the one object the page asks for. Everything here is a pure function of the
// texts that were read: a source that is missing or broken gives "unknown" or an empty list, never an error.

import { createHash } from 'node:crypto'
import { join } from 'node:path'

import { boardChats, parseAppChat, parseList } from './appChats.mjs'
import { parseAsk } from './asks.mjs'
import { ASK_MS, GRACE_MS, IDLE_HOLD_MS, namesPartner } from './config.mjs'
import { backlogViewOf, chatFile, chatHomeOf, resolveStored } from './projectPaths.mjs'
import { allWords, closedForYou, minutesOf, sizeMinutes, forYou, noteSections, overview, queue, refineStateOf, withoutNotes } from './backlog.mjs'
import { pathKey } from './games.mjs'
import { asksAtEnd, parseHandover } from './handover.mjs'
import { gapsOf, hourEnd, hourStart, notWorkedBetween, notWorkedCounter, taskFacts, today } from './history.mjs'
import { DEAF_KEEP_MS, deafSpans } from './hearing.mjs'
import { finishedList } from './finished.mjs'
import { askFacts, brainstormNeeds, brainstormsState } from './brainstorm.mjs'
import { DEMO_WORDS, demoGaveUp } from './focus.mjs'
import { DRAFTED_FOR_GO, NO_ROUND, focusStage, goWaitsForLines, goalAskList, goalAskNeeds, goalCounts, parseGoals, unlinkedSteps } from './goals.mjs'
import { stepMadeFrom } from './goalSteps.mjs'
import { asWeekPause, keptReadings as keptLimitReadings, limitStop, limitsOf, pauseLifted, toldPause, usageReadings, usageSamples } from './limits.mjs'
import { mentionedPaths } from './pictures.mjs'
import { milestoneFromGoals } from './milestone.mjs'
import { keptFor, ownChatOf, unjoinedOf } from './ownChat.mjs'
import { partnerEffort } from './partnerEffort.mjs'
import { approvalRoute } from './tick.mjs'
import { parsePlanLine } from './planLines.mjs'
import { splitPicture } from './talkPicture.mjs'
import { isClockLine } from './rounds.mjs'
import { taskTimesOf } from './taskTimes.mjs'
import { isFix, openBlockersOf, sinceMs, valueOf } from './work/item.mjs'
import { planOf } from './work/stepPlan.mjs'
import { isNoBranch } from './work/parked.mjs'
import { heldCandidatesOf, heldOf, lastReportedOf, pickHeld, sizeOf } from './work/held.mjs'
import { backStepsOf, checkingStepsOf, handedBackOf } from './clearOwed.mjs'
import { planStarting, planState, withPlanWork } from './plan.mjs'
import { askIdsIn, askKey, askPartsOf, sameAsk } from './work/askWords.mjs'
import { forYouRepeat } from './work/askRepeat.mjs'
import { isHeld } from './work/askHold.mjs'
import { dailyNote, isDailyNote } from './work/dailyNote.mjs'
import { SYNC_BOARD, syncChecks } from './sync.mjs'
import { decidedTodayOf, boardCallPopups, heldAsksOf, informationOf, instructionsOf, nameFinder, notesToMain, partnerDecidedOf, routedAwayOf, storeNeeds, storeWaits, withPartnerOf } from './work/lists.mjs'
import { recapsShowOf } from './boardSettings.mjs'
import { recapWaitOf, waitsForKeptLooksOnly } from './work/autopilot.mjs'
import { NOTE_LINE, isDecidedForYou, isPartnerAskWord, stepWaitsForPartner } from './work/partnerAnswers.mjs'
import { advisorNextOf, advisorWorkOf, leaveOut } from './work/advisorWork.mjs'
import { openQaTaskOf, qaStandOf } from './work/qaTask.mjs'
import { holdsRefine } from './work/refineWait.mjs'
// P7 (the review): the refine gate's own ask, read by the one status per step too (src/stepStatus.mjs).
import { newestRefines, refineAsk, removalAsk } from './work/askOpen.mjs'
import { fileDue, leaveLateOf, markOf, rowOf } from './work/leaving.mjs'
import { atRest } from './hands.mjs'
export { refineAsk } from './work/askOpen.mjs'
import { recapsOf } from './work/recap.mjs'
import { afterPause, checkpointOf, hasActedSince, isHolding, pauseAnswer, pauseFacts, runsTurn } from './work/pause.mjs'
import { workerRunsOf } from './testQueue.mjs'
import { AWAY_LINE } from './appAccount.mjs'
import { lateWaitOf, recapSuspension, waitSuspension, waitsOnOf } from './work/waitsOn.mjs'
import { isAskedSide, isLimitFull, sideClosesOf, sideFullMarkOf, sideKeepOf, sideKeptOf, sideKeyOf, sideStateOf, sideWordOf } from './work/sideWord.mjs'
import { assetFailureOf, assetSuspension, assetWaitOf, assetWorkOf, backgroundNoNewsOf, lateAssetsOf } from './work/assetWait.mjs'
import { reconcile } from './work/reconcile.mjs'
import { EFFORTS, effortPlan, planWordsFor, probeOf, runSettings, setsRefusedOf } from './work/effort.mjs'
import { supervisorEffortWord, supervisorRun, supervisorSetting } from './work/supervisorEffort.mjs'
import { isJudging } from './work/judgeWord.mjs'
import { OWNER_LABEL, OWNER_SETTING, talkPartnerOf } from './talkPartner.mjs'
import { enforcementReadiness } from './work/routing/capabilities.mjs'
import { readyArgsOf } from './work/readyNow.mjs'
import { firstLook, refineQueue, refineStop, withAdvisor } from './refineGate.mjs'
import { contextOfStep, flowOfStep, itemOfStep, itemsOf, reviewWaitOfStep, storeBacklog } from './work/read.mjs'
import { withLinks } from './work/links.mjs'
import { cannotWakeWhy, newestSpells, noticeOf, nobodyRunsSpell, nothingWaitsFor, owedChatsOf, pathsOf, spellOf, failedAtOf, ranSince, statusOf as wakeStatusOf, wakeNeeds, wakeOf, wakeWords, wakeableOf } from './wake.mjs'
import { ACCEPT_VIA, chainWaitOf, checkedOf, fixesOf, fixOutcomeOf, recapPartOf, reviewWaitOf } from './work/resultCheck.mjs'
import { recapVerdictsOf, recapWaitsOf } from './recaps.mjs'
import { askedStepsOf, openChecksOf, recapCardOf, recapMakingOf, recapWaitingOf, standingAsksOf } from './recapCard.mjs'
import { recapRoundOf, reworkOf } from './recapRound.mjs'
import { blockChipWords, keptRecapWaitOf, noneReadyOf, refineGroupOf, stepStatusOf, stepStatusesOf } from './stepStatus.mjs'
import { awakeMsOf } from './work/goliveLine.mjs'
import { guardOf, rebuildHoldsOf } from './goalGuard.mjs'
import { standardOf } from './work/standard.mjs'
import { rolloutPlan } from './work/modRollout.mjs'
import { chatsByRole } from './oldMods.mjs'
import { clearingOf, decide, envelopesOf, holdingOf, laneWords, onSequence, owedOf } from './work/handover.mjs'
import { givenBackFrom } from './work/holderTimers.mjs'
import { doneMoveAt, moveOf } from './work/reportLines.mjs'
import { rethinkTopicsOf } from './work/rethinkTopic.mjs'
import { rethinkFocusOf } from './work/rethinkFocus.mjs'
import { STATUSES, countsOf, sinceClock, statusOf, testStatusOf } from './chatStatus.mjs'
import { factsOf, offMsOf } from './work/handoverBoard.mjs'
import { stoppedOf } from './stopped.mjs'
import { agentsOf, backgroundOf, heardTimeOf, laneFromReport, laneWithoutReport, modReports } from './chatReport.mjs'
import { MOD_GONE_WHY, modGoneOf, modUnloadedAt } from './modGone.mjs'
/** F9's review: a board-call popup counts for the asking spell it was filed in; filed this long before the spell began it is an old one. */
const BOARD_CALL_SLACK_MS = 2 * 60_000
import { backgroundRunning, conversation, doingNow, finishedBetween, saysUnfinished, parseTail, saysDone, taskOrigin, turnEnded, turnStart, turnState, unanswered, waitingFor } from './transcript.mjs'

const MIN = 60_000
const HOUR = 60 * MIN
/** B288: a round being typed counts as running this long at most; after it arrived, its turn shows within this. */
const ROUND_TYPING_MS = 10 * MIN
const ROUND_SHOWS_MS = 2 * MIN
const ASKED = 'Asked you a question in its chat.'
/**
 * F166 (chat 1, 2026-12-11): a board copy under test may set the off time in ms by its env (WORKER_BOARD_OFF_AFTER_MS, a time over 0),
 * below the settings' least minute, as WORKER_BOARD_TICK_MS does the look; a real board never sets it (no config, no land.ps1), so
 * `offAfterMinutes` stands. Null when not set, or not a finite time over 0 (chat 1's look: 'Infinity' is no time).
 */
const OFF_ENV = Number(process.env.WORKER_BOARD_OFF_AFTER_MS)
export const OFF_AFTER_ENV_MS = Number.isFinite(OFF_ENV) && OFF_ENV > 0 ? OFF_ENV : null
/** The off time: a report silent this long is "Not running" (offAfterMinutes, 5 unless set), or the board copy's env time. PURE. */
export const offAfterMsOf = (config, envMs = OFF_AFTER_ENV_MS) => envMs ?? (Number.isFinite(config.offAfterMinutes) ? config.offAfterMinutes : 5) * MIN
/** A chat's own file that says it works is renewed twice a minute. Older than this, its process is gone. */
const CUT_OFF_MS = 150_000
/** A running chat's mod asks the board every few seconds. Not heard from for this long, its process is not running. */
const SEEN_MS = 30_000
/** B566: a chat whose conversation was written this lately runs (its process writes it). */
const WRITTEN_RUNS_MS = 60_000
/** B161: the mark under a line typed on the board (bridge.mjs, `messageText`), and how many lines of the talk are kept. */
const TYPED_MARK = /\n?\(typed on the worker board, \d{1,2}:\d{2}\)\s*$/
const TALK_MESSAGES = 40
/** B281: the mark before an answer given on the board (bridge.mjs, `messageText`): the board's, not the person's words. */
const ANSWERED_MARK = /^\(answered on the worker board, \d{1,2}:\d{2}\)\s*/
/** B281: what the board adds to an answer given on it (bridge.mjs, `messageText`): a picture's place, and what to do with a verdict. */
const BOARD_LINES = /^(?:Picture: |Pick this up: )/
const BOARD_CLOSE = /\s*(?:Tick this step in the backlog\.|Close this request\.)$/
/** B281: how much of the person's feedback a task window gets: one line. */
const FEEDBACK_CHARS = 300
/** B161: the first lines of what the board types into the main chat for itself (say.mjs, design.mjs): not the person's talk. */
const BOARD_WORDS = /^(?:restart for mod|spawn workers|remove worker|prepare restart|resume|start "|backlog step from the Design tab|list step from the Design tab|queue step from the Design tab|queue step from the backlog|advisor recommendation|refine step|check step|step refined|ask from the goal map|partner effort|set model and effort|set effort|backlog step from the goal map|check sync)\b/
/** B300: the reconciler's flags a lane shows; an old ask stands under Needs your attention, a broken file on top. */
const LANE_FLAGS = ['stuck', 'check failed', 'not merged', 'back', 'card', 'waits']
/** The app's own id of a chat (`local_` and a uuid): the one the app opens a chat by (`claude://claude.ai/epitaxy/<id>`). */
const APP_SESSION_ID = /^local_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
/** How long a window of the 5-hour limit lasts. */
const FIVE_HOURS = 5 * HOUR
/** B124: an ask for workers that arrived stays open this long while the workers have not all come. */
const SPAWN_OPEN_MS = 15 * MIN
/** B181: an ask to queue a step that arrived stays open this long while the step still names no worker. */
/** B152: a removed worker's lane stays this long after its card said it left, saying so. */
const REMOVED_SHOW_MS = 2 * MIN

/** Gap 1: the Workers mod's version a chat's card names (`mod`), or null. */
function cardModOf(raw, id) {
  try {
    const card = JSON.parse(textOr(raw.planLineTexts?.[id], ''))
    return typeof card?.mod === 'string' ? card.mod : null
  } catch {
    return null
  }
}

/**
 * B152: when a chat's card said that it left the list of chats: the time the card was written, null when the board
 * cannot tell, undefined when the card does not say so (or there is none).
 */
function leftAt(raw, id) {
  let card = null
  try {
    card = JSON.parse(textOr(raw.planLineTexts?.[id], ''))
  } catch {
    return undefined
  }
  if (card === null || typeof card !== 'object' || card.left !== true) return undefined
  const at = raw.planLineAt?.[id]
  return Number.isFinite(at) ? at : null
}

/**
 * True when the app was closed in the middle of a chat's turn. The transcript still shows the turn as open, but the
 * chat's own file, which its process keeps (`plan`), says otherwise: it was set to waiting after this turn began
 * (the process ended, or started again), or it says working and is no longer renewed. A file that was not written
 * around this turn says nothing: that chat's process keeps none.
 */
export function isCutOff({ turn, plan, lastWriteAt, turnStartedAt, now }) {
  if (turn !== 'running' && turn !== 'asking') return false
  if (plan === null || plan.at === null || plan.state === null) return false
  // Waiting, said after the turn began. A transcript that moved on well after that is a turn that lives: one
  // opened by a slash command or a background notice has no opening of its own to measure from.
  if (plan.state === 'waiting') return plan.at > (turnStartedAt ?? lastWriteAt ?? Infinity) && (lastWriteAt === null || lastWriteAt <= plan.at + MIN)
  return Number.isFinite(lastWriteAt) && plan.at >= lastWriteAt - MIN && now - plan.at > CUT_OFF_MS
}

/**
 * The state shown for a chat. The transcript decides whether it is busy; the app's summary of the last turn only
 * tells an ended turn that waits for the person from one that is free.
 */
export function chatState({ turn, category, needsAction }) {
  if (turn === 'running') return 'working'
  if (turn === 'asking') return 'waiting'
  if (turn !== 'ended') return 'unknown'
  return category === 'blocked' || (typeof needsAction === 'string' && needsAction.trim() !== '') ? 'waiting' : 'free'
}

/**
 * B262: the turn as the board takes it (`turn`), and for a turn that has ended since when and from where the board
 * knows it (`idle`: `{ since, from, isSilent }`, `from` `app` or `transcript`; null for a turn that runs). The app
 * writes its summary of a turn when the turn ends and clears it when the next one starts: a current summary says
 * the turn has ended, whatever the transcript's last entry is. Without it the transcript decides; a turn whose last
 * entry is a tool's answer (`end.how` `silent`) that wrote nothing for longer than the quiet limit ended without a
 * closing message, unless its card says it was cut off (`isCut`, see `isCutOff`). A question asked in the chat stays
 * a question.
 */
export function settleTurn({ turn, end, isAppEnded, isCut = false, writtenAt, now, quietLimitMs }) {
  const isSilent = end?.how === 'silent'
  if (turn === 'running' && isAppEnded) return { turn: 'ended', idle: { since: end?.at ?? writtenAt, from: 'app', isSilent } }
  if (turn === 'running' && isSilent && !isCut && writtenAt !== null && now - writtenAt > quietLimitMs) {
    return { turn: 'ended', idle: { since: end.at, from: 'transcript', isSilent } }
  }
  if (turn === 'ended') return { turn, idle: { since: end?.at ?? null, from: isAppEnded ? 'app' : 'transcript', isSilent: false } }
  return { turn, idle: null }
}

const textOr = (value, fallback) => (typeof value === 'string' ? value : fallback)

/**
 * B315: a lane that counts as working only by what is left of it (its card, its step, or a turn the transcript shows
 * open) while its process does not run: the app was quit and opened again, and no chat runs until it is opened or a
 * message reaches it. Stale when its transcript has been quiet since before the app's last start (`appStartedAt`,
 * known as long as its process has not answered the board: `isRunning` not true), or for longer than the grace time
 * while its process is known not to run (`isRunning` false). Such a lane is "Not running", never "Working".
 */
export function isStaleWork({ state, isRunning, writtenAt, appStartedAt, now, graceMs = GRACE_MS }) {
  if (state !== 'working' || isRunning === true || !Number.isFinite(writtenAt)) return false
  if (Number.isFinite(appStartedAt) && writtenAt < appStartedAt) return true
  return isRunning === false && now - writtenAt > graceMs
}

/** B315: a stale lane as the board shows it: "Not running", its task and step kept, nothing of a turn or a time. */
const offLane = (lane, since) => ({
  ...lane, state: 'off', offSince: since, eta: null, isWithoutTime: false, doingNow: null, between: null, quietMs: null, isQuiet: false, unanswered: null, resting: null,
  // Partner answers, the review's findings: a chat that does not run waits for nobody; its lane says "Not running".
  waitsForPartner: null,
})

/**
 * B315: whether the main chat has taken words that were only copied for the person to paste: the person's words in
 * its transcript, since they were copied, begin with their first line.
 */
function isTakenBy(entries, message, prefix) {
  if (entries === null) return null
  const first = String(message.pasteText ?? message.text ?? '').split('\n')[0].trim()
  if (first === '') return null
  const said = conversation(entries, { prefix, limit: 400 }).find(one => one.from === 'you' && one.at >= message.at - MIN && one.text.trim().startsWith(first))
  return said === undefined ? null : said.at
}

/** How long a word only copied for the person to paste is kept on the restart banner at most. */
const COPIED_MS = 2 * HOUR

/**
 * Whether a word to the main chat that was only copied still matters, so the restart banner keeps saying to paste it.
 * It no longer does once the person dismissed it, after two hours, or once what it was for has happened: for
 * "resume", a turn of the main chat since the copy has the word "resume", whoever brought it (pasted, another chat,
 * the board); for any other line, a turn of the main chat since the copy contains its first line. `entries` null: the
 * main chat's transcript cannot be read. (Pause 2: no restart file any more.)
 */
function stillMatters(message, { entries, prefix, now }) {
  if (Number.isFinite(message.dismissedAt) || now - message.at >= COPIED_MS) return false
  const turns = entries === null ? [] : conversation(entries, { prefix, limit: 400 }).filter(one => one.from !== 'chat' && one.at >= message.at)
  const has = test => turns.some(one => test(one.text))
  if (message.command === 'resume') return !has(text => /\bresume\b/i.test(text))
  const first = String(message.pasteText ?? message.text ?? '').split('\n')[0].trim()
  return first === '' || !has(text => text.includes(first))
}

/**
 * Why a chat whose turn has ended is not free, or null when it is: its task is not reported yet, background work
 * it started still runs, or the store holds a step in progress for it. The board then shows it as working, between
 * two turns.
 */
export function heldBy({ plan, background, step, isCompleted = false, isDone = false, isUnfinished = false }) {
  // A card holds the chat unless the app's own summary calls the ended turn completed: a chat that reported and
  // forgot to clear its card is done. One that asked another chat in the middle of its task still waits. B148: a
  // chat whose last answer ends with "+ Done:   yes" is done, whatever its card says or what it left running in
  // the background (a server it started); a step the store holds in progress for it still holds.
  // B292: nor when the answer closed "Done: partly" or "no": the task is open.
  if (plan?.task != null && !plan.task.isReported && !isDone && (!isCompleted || plan.task.asked === true || isUnfinished)) {
    return { why: 'task', text: plan.task.asked === true ? 'Its turn has ended; it asked another chat and waits for the answer.' : 'Its turn has ended; its task is not reported yet.' }
  }
  if (background > 0 && !isDone) return { why: 'background', text: 'Its turn has ended; background work it started is still running.' }
  // B300: its step in progress in the store holds it, also one without a branch.
  if (step !== null) return { why: 'branch', text: step.branch === null || step.branch === undefined ? `Its turn has ended; its step ${step.id} is in progress.` : `Its turn has ended; its branch ${step.branch} is still open.` }
  return null
}

/**
 * B281: a note line that does not say what a step is: who has it or how far it is, the person's answers to a quick
 * check (choices, not the ask), or a head for files, tests or the requirements.
 */
const STEP_STATUS = /^(?:handed (?:to|over)|in progress|done on|approved|refined|picked up|paused|moved|split|kept|queued|held|parked|merge \d|back on|taken out|accepted|was:|your (?:answers?|choice|yes|no|approval)\b|not handed out\b|later\b)/i
/** B281: a head with words after it ("Plan: ...", "Problem: ...", "Touches: ..."): a part of a step's notes, not what it is. */
const NOTE_HEAD = /^(?!your words\b)[A-Z][A-Za-z /]{1,28}:\s/

/** B281: "Your words (board, 18:26, ...): the ask" without its lead: the words after the first colon outside brackets. */
function withoutLead(line) {
  if (!/^your words\b/i.test(line)) return line
  let depth = 0
  for (let at = 0; at < line.length; at++) {
    if (line[at] === '(') depth += 1
    else if (line[at] === ')') depth = Math.max(0, depth - 1)
    else if (line[at] === ':' && depth === 0) return line.slice(at + 1).trim() || line
  }
  return line
}

/**
 * B281: what a backlog step is, in a line: the first line of its notes that says so (see STEP_STATUS), a point's dash
 * left off, the person's own words without their lead. Null when its notes have none.
 */
function aboutLine(notes = []) {
  for (const note of notes) {
    const line = String(note).trim().replace(/^[-*]\s+/, '')
    // B425: never the store's own line under a step ("[store] Priority: fix · Goal: G15").
    if (line === '' || line.startsWith('[store]') || STEP_STATUS.test(line.replace(/^\(/, '')) || NOTE_HEAD.test(line) || /^[A-Z][A-Za-z /]{1,28}:$/.test(line)) continue
    return withoutLead(line)
  }
  return null
}

/** B425: a line of a step's context with a part named in it ("... Requirements: ..."): that part and all after it. */
const NAMED_PART = /\s(?:Requirements|Touches|Context|Was):\s.*$/

/**
 * B425: what a step is, from its context: its first lines, up to the first that names a part ("Requirements: ...");
 * within a line, up to a part it names. A line that says what happened to it ("Handed to ...", "Asked Q12 ...") is not
 * what it is.
 */
function aboutLines(context) {
  const lines = []
  for (const line of context) {
    if (NOTE_HEAD.test(line) || /^[A-Z][A-Za-z /]{1,28}:$/.test(line)) break
    if (line.startsWith('[store]') || STEP_STATUS.test(line.replace(/^\(/, '')) || /^(?:asked|reported|checked|q\d+)\b/i.test(line)) continue
    const words = withoutLead(line.replace(NAMED_PART, '').trim())
    if (words !== '') lines.push(words)
  }
  return lines
}

/**
 * B425: what the window of the worker on a step shows of it (the person, 2026-10-19, I40: "if backlog items were refined
 * I expect to see a picture and the refined story here"): its refined summary, picture and what we build; what it is
 * from its context (`about`), for a step without a refine block; its goal by name ("G29 Interesting level design");
 * and for the details its context, what it touches and the last BRIEF_HISTORY lines of its history (the step's own
 * window has them all). Null without the store's item.
 */
const BRIEF_HISTORY = 12

function stepBrief(work, id, goalMap, hasModels = true) {
  const item = itemOfStep(work, id)
  if (item === null) return null
  const goalId = String(item.goal ?? '').match(/\bG\d+\b/)?.[0] ?? null
  const node = goalId === null ? null : goalMap?.byId.get(goalId) ?? null
  const title = String(node?.title ?? '').trim()
  const context = contextOfStep(work, id)
  return {
    goal: goalId === null ? null : title === '' || title === goalId ? goalId : title.startsWith(`${goalId} `) ? title : `${goalId} ${title}`,
    summary: item.summary, picture: item.picture, what: item.what,
    // B468: the effort the worker runs at for it; model per step: and the model.
    effort: item.effort,
    // Model per step: shown only where the settings name the model ids, so the board shows no model it did not set.
    model: hasModels ? item.model : null,
    about: aboutLines(context), context, touches: item.touches, history: item.history.slice(-BRIEF_HISTORY),
  }
}

/**
 * B281: the person's feedback in one line: the board's marks around an answer or a line typed there left off, a
 * picture's place, and the lines joined with " · "; at most FEEDBACK_CHARS.
 */
function feedbackLine(words) {
  const lines = String(words ?? '').replace(TYPED_MARK, '').replace(ANSWERED_MARK, '').split('\n')
    .map(line => line.trim().replace(BOARD_CLOSE, '')).filter(line => line !== '' && line !== '[picture]' && !BOARD_LINES.test(line))
  const one = lines.join(' · ').replace(/\s+/g, ' ')
  return one.length > FEEDBACK_CHARS ? `${one.slice(0, FEEDBACK_CHARS - 1).trimEnd()}…` : one
}

/**
 * Pause truth item 2 (the real case: the card of Worker 5 said "said about 1 h 50 left, 5 h ago" at the app's restart, 08:15, for an
 * estimate given at 23:38): when a card's time left was said. The card's own `at` is when its file was last written, and the Workers
 * mod rewrites every card at a restart with the plan it held. The history records each look with the estimate's time: the
 * chat's newest unbroken run of lines for this task with the same time left (`leftMs`) is one estimate, said when its oldest
 * line says. A renewed plan (another time left), a new task or no history says `cardAt`.
 */
function estimateSaidAt(lines, chat, task, step, leftMs, cardAt, hasActed) {
  // Review: a card the chat wrote itself (an entry of its transcript near the card's time, or no transcript to tell) is a new estimate.
  if (hasActed) return cardAt
  let said = null
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i]
    if (line.gap === true || line.chat !== chat) continue
    if (line.task !== task || (line.step ?? null) !== (step ?? null) || line.leftMs !== leftMs || !Number.isFinite(line.estimateAt)) break
    said = line.estimateAt
  }
  return Number.isFinite(said) && Number.isFinite(cardAt) && said <= cardAt ? said : cardAt
}

/**
 * Pause truth item 2: when the newest entry of a transcript was written (its own time stamp), or null when none says. The file's
 * time is no such time: the app's restart appends a `cost-state` line to every transcript, so every chat read as active then.
 */
function lastEntryAt(entries) {
  const times = (entries ?? []).map(entry => entry.at).filter(Number.isFinite)
  return times.length === 0 ? null : Math.max(...times)
}

/** Review 4: the clause for a step in review's wait that the board knows for sure, or null (nothing is said that is not known). */
function reviewWaitClause(wait) {
  switch (wait?.kind) {
    case 'recap': return 'it waits for your verdict in the recap'
    case 'accept': return 'it waits for your Accept'
    case 'answer': return 'it waits for your answer'
    case 'check': return 'its check waits for the hand-out, which the pause holds'
    default: return null
  }
}

/** Review 4 and 8: the pause view's steps in review (held, with no checkpoint) carry `waitsOn` where the board knows it. */
function withReviewWaits(pause, items, held, now, recaps) {
  const add = one => {
    if (one.inReview !== true) return one
    const clause = reviewWaitClause(reviewWaitOf(items.get(one.id), items, held, now, recaps))
    return clause === null ? one : { ...one, waitsOn: clause }
  }
  return { ...pause, ...(pause.unsaved === undefined ? {} : { unsaved: pause.unsaved.map(add) }), ...(pause.offBoard === undefined ? {} : { offBoard: pause.offBoard.map(add) }) }
}

/** T13: whether a card's task holds a plan of its own: parts, a count of them, or a time (a topic alone is none). */
const hasCardPlan = task => task.names !== null || task.steps > 0 || task.leftMs !== null || task.stepLeftMs !== null

/**
 * T13: a time saved as the moment it runs out (`until`), as the card gives one: counted from when it was said
 * (`estimateAt`) with what was left then (`leftMs`, never negative: a time past reads as an overrun). Nulls for none.
 */
function savedCountdown(until, writtenAt) {
  if (until === null || writtenAt === null) return { leftMs: null, at: null }
  const leftMs = Math.max(0, until - writtenAt)
  return { leftMs, at: until - leftMs }
}

/** T13: the task fields a step's saved plan (work/stepPlan.mjs `planOf`) gives, in the card's own words. */
function savedTaskFields(plan) {
  const left = savedCountdown(plan.until, plan.writtenAt)
  const stepLeft = savedCountdown(plan.stepUntil, plan.writtenAt)
  return {
    names: plan.names.length === 0 ? null : plan.names, step: plan.on, steps: plan.steps ?? (plan.names.length === 0 ? null : plan.names.length),
    leftMs: left.leftMs, estimateAt: left.at, stepLeftMs: stepLeft.leftMs, stepEstimateAt: stepLeft.at, isSavedPlan: true,
  }
}

/**
 * T13: what a step of the store gives its holder's lane besides its Estimate: the plan saved with it (`plan`), the size
 * its refine gave in minutes (`refineMinutes`, its "Size:" line) and when it was taken (`takenAt`: its Since, the minute it
 * moved in progress). Nothing for a step the store does not hold.
 */
function savedWith(item) {
  if (item === undefined) return {}
  const size = (item.sections?.get('Refined') ?? []).map(one => one.trim().match(/^Size:\s*(.*)$/)?.[1]).find(one => one !== undefined)
  const takenAt = sinceMs(item.head.get('Since'))
  return { plan: planOf(item), refineMinutes: size === undefined ? null : sizeMinutes(size), takenAt: Number.isFinite(takenAt) ? takenAt : null }
}

/**
 * The task a chat is on, as the chat recorded it: the topic, the steps and the time of its plan line (`source:
 * 'plan'`). A busy chat that has recorded nothing shows the step the store holds for it (`source: 'step'`). With
 * neither, a working chat's task is there but has no words (`source: 'unrecorded'`, `text: ''`). The words of a
 * prompt or of another chat's message are never used: what a person or a chat typed stays in the chat (B301: no task
 * is read from a chat's words). `step` is the step the store holds in progress for the chat, `stepById` finds an
 * open step by its id; a step gives the task its id and, for a chat with no estimate of its own, its time. A chat that
 * recorded its task is on a step too (`stepId`): the store's, else the open one of its own (or of nobody) that its
 * record names by id. T13: a card that holds no plan for that step shows the plan saved with the step instead
 * (`isSavedPlan`, work/stepPlan.mjs), and a step with no plan at all and no time of its own has its refine's size.
 * Signals change 7 (B914, 2026-11-02): this is the card (`lane.task`), kept for the card flag (reconcile.mjs), the sync check,
 * Stop task, the Supervisor rules and an ask's step; a worker's row reads the store's `held` (`withHeld`), never this.
 */
function taskOf({ chat, plan, scan, state, before, lines, prefix, now, aliveAt = null, step = null, stepById = () => null }) {
  // `scan` holds the entries that can start a task: the tail, after a longer look back when there is one.
  const opening = scan === null ? null : turnStart(scan, { prefix })
  const bare = { step: null, steps: null, names: null, leftMs: null, estimateAt: null, stepLeftMs: null, stepEstimateAt: null, source: 'unrecorded', by: null }
  // A task stands while the chat works on it or waits for the person; a free chat has finished it.
  const isBusy = state === 'working' || state === 'waiting'
  let task = null
  // The step a chat is on: the store's, else the one its own record names.
  const firstOpen = (ids, whose = null) => ids.map(id => stepById(id, whose)).find(found => found !== null) ?? null
  let onStep = step
  if (plan?.task != null && !plan.task.isReported) {
    const { text, step: at, steps, names, leftMs } = plan.task
    // The time for the step it is on, and when it said so: like the task's own time, it counts down from there.
    const stepLeftMs = plan.task.stepLeftMs ?? null
    // Pause truth item 2: a card the mod only rewrote (the app's restart) with the same time left is not a new estimate.
    // Review: healed only when the chat did not act near the card's time (no transcript entry within 5 min of it, or after it).
    const newest = lastEntryAt(scan)
    const hasActed = newest === null || !Number.isFinite(plan.at) || newest >= plan.at - 5 * MIN
    const saidAt = leftMs === null ? plan.at : estimateSaidAt(lines, chat.name, text, at, leftMs, plan.at, hasActed)
    task = { text, step: at, steps, names, leftMs, estimateAt: leftMs === null ? null : saidAt, stepLeftMs, stepEstimateAt: stepLeftMs === null ? null : saidAt, source: 'plan', by: null }
    // Its record may name other steps too ("after B93"): only a step of its own, or of nobody, counts.
    onStep ??= firstOpen(text.match(/\bB\d+\b/g) ?? [], chat.name)
  } else if (isBusy) {
    if (onStep !== null) task = { text: [onStep.id, onStep.title].filter(Boolean).join(' '), ...bare, source: 'step' }
    else if (state === 'working') task = { text: '', ...bare }
  }
  if (task === null) return null
  // T13: a card that holds no plan for the step the chat is on (a new chat's card after a restart holds a topic only)
  // shows the plan saved with the step; a card's own plan is never replaced.
  if (onStep?.plan != null && !hasCardPlan(task)) task = { ...task, ...savedTaskFields(onStep.plan) }

  // A task without words has no name the history could know it by.
  const facts = task.text === '' ? null : taskFacts(lines, chat.name, task.text, now)
  // When the task was first known: when the board first saw it, or when the chat says it named it.
  const firstSeenAt = Math.min(facts?.firstSeenAt ?? now, plan?.task?.since ?? Infinity)
  // What could have started it, not later than that: the last time a turn was opened, and the moment the chat named
  // it. The latest of them is the start. A task the chat did not record starts with what opened its turn. When the
  // entries cannot be sure of that opening (it may be a remark in the middle of a longer turn), the start the history
  // recorded while the chat kept working stands.
  const kept = before?.state === 'working' && before.source !== 'plan' && Number.isFinite(before.startedAt) ? before.startedAt : null
  const openedAt = opening === null ? null : opening.isOpen && opening.isSure ? opening.at : kept ?? opening.at
  // A task the chat named starts no earlier than the moment it named this one while the board still showed another
  // task it had named. A long turn holds several tasks, and each counts its own time.
  const isNext = facts === null && before?.source === 'plan' && typeof before.task === 'string' && before.task !== ''
    && before.task !== task.text && (before.state === 'working' || before.state === 'waiting')
  const starts = (task.source === 'plan' ? [opening?.at, isNext ? firstSeenAt : null] : [openedAt])
    .filter(at => Number.isFinite(at) && at <= firstSeenAt)
  const startedAt = facts?.startedAt ?? Math.min(firstSeenAt, starts.length === 0 ? Infinity : Math.max(...starts))
  const first = facts?.firstEstimate ?? (task.leftMs === null ? null : { at: task.estimateAt ?? now, leftMs: task.leftMs })
  // Time before the board first saw the task counts as worked; after that, only what it saw as working.
  const workedMs = facts === null
    ? (state === 'working' ? now - startedAt : 0)
    : Math.max(0, facts.firstSeenAt - startedAt) + facts.workedMs
  // B793: the time left counts the time the chat worked, as B727 made the health lines do: what it did not work since a time
  // (a pause, a stop, a closed or asleep chat, a wait for the person, the board off) is added to the moment that time
  // runs out. The estimates keep the times the chat gave (`estimateAt`, `stepEstimateAt`); `countAt` and `stepCountAt` are
  // the same moments counted in working time, and `offStartMs`, `offTakenMs` the time not worked since the task started
  // and since its step was taken, for the times counted from those.
  const notWorked = notWorkedCounter(lines, chat.name, now, aliveAt)
  const takenAt = onStep?.takenAt ?? null
  return {
    ...task,
    startedAt,
    countAt: task.estimateAt === null ? null : task.estimateAt + notWorked(task.estimateAt),
    stepCountAt: task.stepEstimateAt === null ? null : task.stepEstimateAt + notWorked(task.stepEstimateAt),
    offStartMs: notWorked(startedAt),
    offTakenMs: Number.isFinite(takenAt) ? notWorked(takenAt) : null,
    // The whole task as first estimated: the time already spent when the estimate was given, plus what it said was left.
    firstEstimateMs: first === null ? null : Math.max(0, first.at - startedAt) + first.leftMs,
    waitedMs: facts?.waitedMs ?? 0,
    workedMs,
    // The step the chat works on, and the time the store gives it (Estimate), when it has one.
    stepId: onStep?.id ?? null,
    stepMinutes: onStep?.minutes ?? null,
    // T13: with no time of its own, the size its refine gave, counted from when the step was taken (`etaOf`).
    ...((onStep?.refineMinutes ?? null) === null ? {} : { refineMinutes: onStep.refineMinutes, takenAt: onStep.takenAt ?? null }),
  }
}


/**
 * When a working chat expects to be done: when it gave its estimate, plus what it said was left (`isOwn`, `from:
 * 'own'`). A chat that gave none gets the time of its step (its Estimate, `from: 'step'`), counted from the task's
 * start: an estimate that is not its own. T13: a step with no Estimate has its refine's size (`from: 'refine'`), counted from
 * when the step was taken. Null when none is there. Signals change 7: a worker's row times its held step by the refine
 * branch alone (`withHeld`: size, take, time not worked since), never by the card's own `left`.
 */
function etaOf(task, state, now) {
  if (state !== 'working' || task === null) return null
  const isOwn = task.leftMs !== null && task.estimateAt !== null
  // T13: a step that names no time of its own has the size its refine gave (`from: 'refine'`), counted from when the
  // step was taken, until the worker records a plan of its own.
  const isRefine = !isOwn && task.stepMinutes === null && (task.refineMinutes ?? null) !== null
  const minutes = task.stepMinutes ?? task.refineMinutes ?? null
  const isFromTake = isRefine && Number.isFinite(task.takenAt)
  const start = isFromTake ? task.takenAt : task.startedAt
  if (!isOwn && (minutes === null || !Number.isFinite(start))) return null
  // B793: every time counts the time the chat worked: what it did not work since the start (`offTakenMs`, `offStartMs`) is
  // added, and a plan's own time counts from `countAt`, the moment it gave it moved on by what was not worked since.
  const idleMs = (isFromTake ? task.offTakenMs : task.offStartMs) ?? 0
  const at = isOwn ? (task.countAt ?? task.estimateAt) + task.leftMs : start + idleMs + minutes * MIN
  // B185: over its estimate (`isOverdue`, shown as a fault) only when over twice it and by at least 10 minutes, the
  // person's yes against false alarms; a little over is only that (`isOver`). Both spans are working time.
  const spanMs = Number.isFinite(start) ? at - start - idleMs : 0
  const isOverdue = now - at >= 10 * MIN && (spanMs <= 0 || now - start - idleMs > 2 * spanMs)
  return { at, leftMs: Math.max(0, at - now), isOverdue, isOver: at < now, isOwn, from: isOwn ? 'own' : isRefine ? 'refine' : 'step' }
}

/** Signals change 7: the chat's own plan words fade after this long without a change (B914: "stale after 30 min"). */
export const PLAN_STALE_MS = 30 * MIN

/**
 * Signals change 7 (B914, 2026-11-02): the chat's own plan words for the step it holds, `{ text, step, steps, names, at,
 * isStale, from }`, shown as "its plan" on hover and in its window only, never as the row's task, time or bar. From its card
 * when the card's plan is on that step (`task.stepId`), else the plan saved with the step (work/stepPlan.mjs). `at`: the
 * store Plan's time when it says the same step, else when the board first saw these words (`memory`, by chat, kept by the
 * server in memory: a restart makes the line young again, never wrong). Null without a plan, and once the step is reported
 * (B855 reported 11:20: its "4 of 4" is gone).
 */
function planLineOf(name, task, held, { memory, kept, now }) {
  if (held === null || held.state === 'review') return null
  const fromCard = task !== null && task.stepId === held.id && task.isSavedPlan !== true && (Array.isArray(task.names) || Number.isFinite(task.steps) || Number.isFinite(task.step))
  const plan = fromCard ? { step: task.step ?? null, steps: task.steps ?? (Array.isArray(task.names) ? task.names.length : null), names: task.names ?? [] } : held.plan
  if (plan === null || (plan.step === null && (plan.names ?? []).length === 0)) return null
  const names = plan.names ?? []
  const name_ = Number.isInteger(plan.step) ? names[plan.step - 1] ?? null : null
  const count = plan.step === null ? null : Number.isFinite(plan.steps) ? `${plan.step} of ${plan.steps}` : `step ${plan.step}`
  const text = [count, name_].filter(Boolean).join(' · ') || names.join(', ')
  const isStore = !fromCard || (held.plan !== null && held.plan.step === plan.step && held.plan.steps === plan.steps)
  let at = isStore && Number.isFinite(held.plan?.at) ? held.plan.at : null
  if (at === null) {
    const key = JSON.stringify([held.id, text, plan.step, plan.steps, names])
    const seen = memory.get(name)
    at = seen?.key === key && Number.isFinite(seen.at) ? seen.at : now
    kept.set(name, { key, at })
  }
  return { text, step: plan.step, steps: plan.steps, names, at, isStale: now - at > PLAN_STALE_MS, from: fromCard ? 'card' : 'store' }
}

/**
 * Signals change 7 (B914, 2026-11-02): a worker's lane with `held`, the step it holds by the store (work/held.mjs `heldOf`,
 * `found`) and what the row draws of it: `eta` (etaOf's refine branch, generalised: the size from the take, plus the time
 * not worked since as B793 counts it per chat, `notWorkedTo`; eta-remaining: `heldEstimateOf`), `planLine` (`planLineOf`) and, when the step
 * its turn was given differs, the step's `brief` for its window. Null for a worker that holds none, for the main chat and a
 * leftover. The card (`lane.task`) stays as it was for the card flag, the sync check, Stop task, the Supervisor rules and an
 * ask's step; the row reads `held` only. Also: `isWithoutTime` only for a working worker whose held step has no size (B832
 * should prevent it), never one that holds none; `lastTask` (B148) the step it reported last (`lastReported`), not its card.
 */
function withHeld(lane, { found, notWorkedTo = () => 0, lastReported, briefOf, planMemory, planKept, now }) {
  if (lane.isMain === true || lane.isLeftover === true) return lane
  if (found === null) {
    const last = lane.state === 'free' && lastReported !== null ? { text: `${lastReported.id} ${lastReported.title}`, id: lastReported.id, title: lastReported.title, at: lastReported.at } : null
    return { ...lane, held: null, isWithoutTime: false, lastTask: last }
  }
  const eta = heldEstimateOf(found, { notWorkedTo, now })
  const brief = lane.givenTask?.step?.id === found.id ? null : briefOf(found.id)
  const held = {
    ...found,
    eta,
    planLine: planLineOf(lane.name, lane.task ?? null, found, { memory: planMemory, kept: planKept, now }),
    ...(brief === null ? {} : { brief }),
  }
  return { ...lane, held, isWithoutTime: lane.state === 'working' && eta === null, lastTask: null }
}

/**
 * eta-remaining (the person, 2026-11-11: "i want the board to reflect the remainting ETA"; the case: Worker 1 on B1125 read "2 h 30 min
 * over" in amber from its size while it worked on, its last minutes-left at 13:44). A held step's time: its latest estimate minus
 * the working time since it was said (B793: a pause, a stop, a wait or the board off is no time worked; `notWorkedTo(from, to)`).
 * The estimate is the worker's own minutes-left (`plan.until`, given at `plan.estimatedAt`): `from: 'take'` when given with the take
 * (within its minute), `from: 'own'` for a later `work step` with minutes; without one since the take, its size from the take
 * (`from: 'size'`, `saidAt` the take). `{ at, leftMs, saidAt, from, isOver, isOverdue: false, share, asked }`. Past it, `at` is the
 * moment the worked time first reached the estimate (review blocker 2: it never drifts with a later pause); never overdue (quiet,
 * never amber); `asked` once the board asked a fresh estimate for this one (its History line, held.mjs `askedFor`, written by the
 * work API's `step` answer). Null with neither.
 */
export function heldEstimateOf(found, { notWorkedTo = () => 0, now }) {
  const plan = found?.plan ?? null
  const since = Number.isFinite(found?.since) ? found.since : null
  const isOwn = plan !== null && Number.isFinite(plan.until) && Number.isFinite(plan.estimatedAt) && (since === null || plan.estimatedAt >= since)
  if (!isOwn && (!Number.isFinite(found?.size) || since === null)) return null
  const saidAt = isOwn ? plan.estimatedAt : since
  const needMs = isOwn ? Math.max(0, plan.until - plan.estimatedAt) : found.size * MIN
  const workedBy = to => Math.max(0, to - saidAt - notWorkedTo(saidAt, to))
  const worked = workedBy(now)
  const isOver = worked >= needMs && now > saidAt + needMs
  let at = now + (needMs - worked)
  if (isOver) {
    // The first moment the worked time reached the estimate: worked time only grows, so a search to the second finds it.
    let low = saidAt + needMs
    let high = now
    while (high - low > 1000) {
      const middle = Math.floor((low + high) / 2)
      if (workedBy(middle) >= needMs) high = middle
      else low = middle
    }
    // Inside that second the chat worked, so the worked time grew with the clock: step back by what it ran over.
    at = Math.max(low, high - (workedBy(high) - needMs))
  }
  const total = since === null ? null : Math.max(0, now - since - notWorkedTo(since, now))
  const leftMs = isOver ? 0 : Math.max(0, needMs - worked)
  const share = total === null ? null : total + leftMs === 0 ? 1 : Math.min(1, total / (total + leftMs))
  // eta verifier 12: with no take known (a renamed chat's take is under its old name) it is not known that it was re-estimated: 'take'.
  const from = !isOwn ? 'size' : since === null || plan.estimatedAt - since < MIN ? 'take' : 'own'
  return { at, leftMs, saidAt, from, isOver, isOverdue: false, share, asked: isOver && found.askedFor === saidAt }
}

/**
 * B149: what a chat that waits last said (`waitingFor`), with its parts in the agreed form (`handover`, null when it
 * has none), for its window: information, never what waits for the person (B301: that is the store's asks). What the
 * person typed to a chat that waits is never shown (B100).
 */
function finishedWith(waits) {
  if (waits === null) return null
  return { ...waits, handover: parseHandover(waits.words) }
}

function card(chat, raw, { now, aliveAt = null, config, last, lines, main, prefix, stepOf = () => null, stepById = () => null, briefOf = () => null, waits, notes = new Map(), pauseOver = () => false, movedInto = new Map(), reportOf = () => null, weekWordsOf = () => [] }) {
  // `session` is the id the chat's own process knows itself by: the bridge serves only that one under this name.
  // `appSession` is the id the app knows the chat by: the main chat starts a chat that is not running with it.
  // B468: `effort` is what the app's file of the chat says it runs at, or null.
  const base = { name: chat.name, isMain: chat.isMain, isLeftover: chat.isLeftover, session: chat.cliSessionId ?? null, appSession: chat.appSessionId ?? null, effort: chat.effort ?? null, model: chat.model ?? null, removedAt: chat.removedAt ?? null }
  const none = { lastAnswer: null, quietMs: null, isQuiet: false, isAsking: false, doingNow: null, between: null, needsYou: null, boardCall: null, modGone: null, statusDetail: null, waitingSince: null, waitsFor: null, task: null, cutOffAt: null, eta: null, isWithoutTime: false, suspended: null, usage: [], lastTask: null, givenTask: null, feedback: null, compaction: null, unanswered: null, idle: null, unfiled: null, resting: null, waitsForPartner: null }
  // B847: what the board needs to tell a replaced chat of a routine (an older chat of the same name) from the live one.
  if (chat.isLeftover) return { ...base, state: 'unknown', ...none, lastActivityAt: chat.lastActivityAt, createdAt: chat.createdAt ?? null, cwd: chat.cwd ?? null, needsAction: chat.summary?.needsAction ?? null }

  const tail = raw.tails?.[chat.cliSessionId] ?? null
  const entries = tail === null || typeof tail.text !== 'string' ? null : parseTail(tail.text, tail.isCut === true)
  const summary = chat.summary?.isCurrent === true ? chat.summary : null
  const lastWriteAt = Number.isFinite(tail?.modifiedAt) ? tail.modifiedAt : null
  const plan = parsePlanLine(textOr(raw.planLineTexts?.[chat.cliSessionId], ''))
  const turnStartedAt = entries === null ? null : turnStart(entries, { prefix })?.at ?? null
  // B262: the app's summary of the last turn, when it has one, says the turn has ended; else the transcript decides.
  const said = entries === null ? null : turnState(entries)
  const { turn, idle } = entries === null ? { turn: null, idle: null } : settleTurn({
    turn: said, end: turnEnded(entries), isAppEnded: summary !== null, writtenAt: lastWriteAt, now, quietLimitMs: config.quietMinutes * MIN,
    isCut: isCutOff({ turn: said, plan, lastWriteAt, turnStartedAt, now }),
  })
  // The longer look back is a few minutes old, so the tail follows it.
  const scan = typeof tail?.earlier === 'string' && entries !== null ? [...parseTail(tail.earlier, false), ...entries] : entries
  // Signals change 7: the store's step, whatever ids the card's words name.
  const step = stepOf(chat.name)
  // Redesign Part 1: the chat's own report of its turn state (chatReport.mjs, `laneFromReport`), for a chat whose Workers
  // mod reports: it takes the place of the reading below (the turn in its transcript, cut off, held by its card, its
  // branch or its background work). Null: the chat sends none, and that reading stands.
  const reported = reportOf(chat)
  // F9 (chat 1's fix item 7, 2026-11-13): its Workers mod was unloaded mid-session and not loaded again: the board's link to it is gone
  // (src/modGone.mjs). Read from the deep look's tool deltas; never for a leftover.
  const modGone = chat.isLeftover ? null : modGoneOf({ unloadedAt: modUnloadedAt(tail?.mods ?? ''), report: reported?.entry ?? null, appStartedAt: raw.appStartedAt ?? null, now })
  const wasCutOff = reported === null && isCutOff({ turn, plan, lastWriteAt, turnStartedAt, now })
  // An ended turn is not a free chat while something of its work is open: it is between two turns.
  // Clear after each step: a chat cleared into this session (its card says so, or the board followed its old card here)
  // whose new conversation holds no turn yet has ended its work: free, so its next step is delivered as to any free
  // worker. A transcript that cannot be read, of a chat no clear brought here, stays unknown.
  const isFreshAfterClear = (turn === null || turn === 'unknown') && (plan?.compaction?.kind === 'cleared' || movedInto.has(chat.cliSessionId))
  const appState = isFreshAfterClear ? 'free' : chatState({ turn, category: summary?.category, needsAction: summary?.needsAction })
  // B299, B301: no answer is read for questions: a chat waits for the person when it asked with the app's question form
  // or holds an open blocking ask in the store; else its ended turn is free (or held, below).
  const isBlocked = waits.blocking.has(chat.name.toLowerCase())
  const ended = appState === 'working' || appState === 'unknown' ? appState : turn === 'asking' || isBlocked ? 'waiting' : 'free'
  // B148: its last answer ends with "+ Done:   yes": it has finished, and a card it forgot to clear holds nothing.
  const isDone = turn === 'ended' && entries !== null && saysDone(entries)
  // B292: an answer that closed "- Done:   partly" or "no" has left its task open, whatever the app calls the turn.
  const isUnfinished = turn === 'ended' && entries !== null && saysUnfinished(entries)
  // B290: the app counts the main chat as waiting after every answer; that ended turn is free, and its own card does not
  // hold it either, as the main chat reports to nobody.
  const isMainIdle = chat.isMain && appState === 'waiting' && turn === 'ended'
  // B930: one source with the clear's refusal and the hold's release: its mod's fresh idle report, else the transcript.
  const background = backgroundOf(reported?.entry ?? null, {
    session: chat.cliSessionId ?? null, now, freshMs: (Number.isFinite(config.unknownAfterSeconds) ? config.unknownAfterSeconds : 30) * 1000,
    transcript: () => (entries === null ? 0 : backgroundRunning(entries)),
  })
  // Partner answers, the review's findings: a chat whose blocking ask waits for the partner's answer waits for the
  // partner, not for the person: held between two turns, its lane says so (`waitsForPartner`).
  const forPartner = waits.partner?.get(chat.name.toLowerCase()) ?? []
  // The asset wait (the person's "A, Working", 2026-11-11): the provider draws between its turns; the lane is working for that, never "on it".
  const assetWork = reported?.assetWork ?? null
  const held = reported !== null ? (reported.why === 'asset' && assetWork !== null ? { why: 'asset', text: assetWork.between }
    : reported.why === 'partner' ? { why: 'partner', text: `Its turn has ended; it waits for your partner's answer (${forPartner.join(', ')}).` }
    : reported.why === 'background' ? { why: 'background', text: 'Its turn has ended; background work it started is still running.' } : null)
    : wasCutOff || ended !== 'free' ? null : forPartner.length > 0 ? { why: 'partner', text: `Its turn has ended; it waits for your partner's answer (${forPartner.join(', ')}).` } : heldBy({
    plan: isMainIdle ? null : plan, step,
    isCompleted: summary?.category === 'completed',
    isDone,
    isUnfinished,
    background,
  })
  // B113: held by a limit of the plan. The app stopped it there, or the worker told the main chat that it paused
  // and its turn has ended. Until when is settled once the limits are known (`heldUntil`).
  const stop = entries === null ? null : limitStop(entries)
  const mains = [main.mainTitle, main.mainSession].filter(Boolean)
  const canPause = stop === null && entries !== null && !chat.isMain && turn === 'ended'
  // B310: or it filed that line as a work note to the main chat; the newer of the two forms decides.
  // B1598: one reader of both forms (limits.mjs `toldPause`), which the hand-over decided from the kept state asks too.
  const toldNow = canPause ? toldPause({ entries, scan, notes: notes.get(chat.name.toLowerCase()), mains }) : null
  // B995 (X140): a pause written after the board's week-stop word to this chat is the week's pause, to the word's reset.
  const word = asWeekPause(toldNow, weekWordsOf(chat.name))
  // B312: a pause whose limit a newer reading shows back (`pauseOver`, settled once the limits are known) is over.
  const told = word === null || word.isPaused === false ? null : word
  const note = told !== null && pauseOver({ limit: told.limit ?? 'fiveHour', since: told.at, percent: told.percent ?? null }) ? null : told
  // The app's stop is over once the reset it named has passed, or (B312, `pauseOver`) a reading after it shows that
  // limit back under full: the chat is then what its turn says, free or between two turns, and is woken or handed work.
  const isStopOver = stop !== null && ((stop.resetsAt !== null && stop.resetsAt <= now) || pauseOver({ limit: stop.limit, since: stop.at, percent: 100 }))
  // Pause 2: a stop for a restart is the store's pause (pause.json and the checkpoints), no longer a "Safe point:" line.
  const paused = stop !== null && !isStopOver ? { by: 'app', limit: stop.limit, since: stop.at, named: stop.resetsAt }
    : stop === null && note !== null ? { by: 'note', limit: note.limit ?? 'fiveHour', since: note.at, named: note.until, percent: note.percent ?? null } : null
  // The person, 2026-10-25 ("red interrupted feels errory, if they stop working due to conscious choice suspended feels
  // better"): a chat stopped while its step waits for other open steps is parked on purpose, not cut off.
  const isStopped = reported !== null ? reported.state === 'interrupted' : wasCutOff
  // P1 of the one wait system (2026-11-09, the B1081 case): a stopped chat whose step records a wait on a chat (`Waits on`,
  // work/waitsOn.mjs) is parked on purpose too (the same shape, kind 'chat'): no "go on" line, no give-back, no stall.
  // The lead's ruling of 2026-11-11 (B1094 and Q715): a stopped chat whose held steps all wait for the goal's recap (builtState's
  // `recapWait`) is parked the same way, kind 'recap': never Working, never Stopped.
  const parked = paused === null && isStopped && step?.blockedBy?.length > 0 ? { by: 'parked', on: step.blockedBy, limit: null, since: null, named: null }
    : paused === null && isStopped ? waitSuspension(step?.waitsOn ?? null) ?? recapSuspension(reported?.recapWait ?? null) ?? assetSuspension(reported?.assetWait ?? null) : null
  // Suspended is the board's own fact, whatever the chat reports.
  const readState = paused !== null || parked !== null ? 'suspended' : reported !== null ? reported.state : wasCutOff ? 'interrupted' : held === null ? ended : 'working'
  // Redesign Part 1: what the chat says of its question to the person, or what its transcript shows.
  const isAsked = reported !== null ? reported.entry?.state === 'asking' : turn === 'asking'
  // 2026-11-13 (Q742, Q744): a chat that asks while its only open form asks are popups about the board's own tools is in its slow call
  // to the board: working, never waiting for the person (`waits.boardCall`, work/lists.mjs storeWaits).
  // The review of F9: only a popup filed in this asking spell (an old one whose withdraw got lost never hides a later real wait), and
  // never for a chat asleep since (an app restart mid-call).
  const askingSince = Number.isFinite(reported?.entry?.since) ? reported.entry.since : null
  const callNow = isAsked && readState === 'waiting' && reported !== null && reported.asleep !== true ? waits.boardCall?.get(chat.name.toLowerCase()) ?? null : null
  const boardCall = callNow !== null && askingSince !== null && Number.isFinite(callNow.since) && callNow.since >= askingSince - BOARD_CALL_SLACK_MS ? callNow : null
  // F9's review: a chat whose Workers mod was unloaded is not known to be free, asleep or running: Unknown (its status says Link gone),
  // so no hand-out, wake or line counts it as free or asleep.
  const state = modGone !== null ? 'unknown' : boardCall !== null ? 'working' : readState
  // No sign of life is about a turn that runs: between two turns a chat writes nothing. A chat in its slow call to the board is no quiet chat.
  const quietMs = state === 'working' && held === null && boardCall === null && lastWriteAt !== null ? Math.max(0, now - lastWriteAt) : null

  let needsYou = null
  if (state === 'waiting') needsYou = isAsked ? ASKED : summary?.needsAction?.trim() || summary?.detail?.trim() || null

  // A chat that was cut off, or is held by a limit, keeps the task it was on.
  // B148: a chat that has finished (its last answer says "Done: yes", or it is free by the app's own summary) is
  // not on the task its card still names: that card was left behind, and the lane names it only as finished.
  const isLeftBehind = plan?.task != null && !plan.task.isReported && (isDone || state === 'free')
  // A reported chat that stopped mid-task, or whose reports stopped, keeps its task as one cut off does.
  const isKept = wasCutOff || paused !== null || parked !== null || (reported !== null && ['interrupted', 'off', 'unknown'].includes(state))
  const task = taskOf({ chat, plan: isLeftBehind ? { ...plan, task: null } : plan, state: isKept ? 'working' : state, before: last.get(chat.name), lines, prefix, now, aliveAt, scan, step, stepById })
  const eta = etaOf(task, state, now)
  // B151: the person's words that gave it the task it is on, as they arrived, for the window a click on its lane opens;
  // with the step it is on, else the first open one those words name. B301: another chat's message gives no task.
  const isOnTask = task !== null && (state === 'working' || state === 'suspended' || state === 'interrupted')
  const until = Number.isFinite(task?.startedAt) ? task.startedAt + 2 * MIN : Infinity
  // B281: the person's words that opened its turn (only a sure opening: words the tail cannot see the turn before of
  // may be a remark in the middle of a turn). They are feedback on the task given before them, unless the chat
  // finished that task in between (it said "Done: yes"): then they are the task. B301: a step the store holds for the
  // chat is its task, whatever was typed; the person's words that opened its turn are feedback on it.
  const opening = !isOnTask || scan === null ? null : turnStart(scan, { prefix })
  const words = opening?.by === 'you' && opening.isSure ? opening : null
  const isOnStep = isOnTask && step !== null && task.stepId === step.id
  let given = !isOnTask || scan === null || isOnStep ? null : taskOrigin(scan, until)
  if (words !== null && !isOnStep) {
    const before = taskOrigin(scan, words.at - 1)
    const isOn = before !== null && !finishedBetween(scan, before.at, words.at)
    // Its card named the task anew for the feedback, so its start is the feedback's: the task is the one before.
    if (isOn && (given === null || given.at >= words.at)) given = before
    // A task it finished: the words started a new one.
    if (!isOn && given !== null && given.at < words.at) given = taskOrigin(scan, words.at)
  }
  const givenStep = isOnStep ? stepById(step.id) ?? step : given === null ? null
    : (task.stepId === null ? null : stepById(task.stepId)) ?? (given.text.split('\n')[0].match(/\bB\d+\b/g) ?? []).map(id => stepById(id)).find(one => one !== null) ?? null
  // B281: the person's words after the task was given: the feedback it is on now.
  const after = isOnStep ? -Infinity : given?.at ?? task?.startedAt ?? Infinity
  const feedback = words !== null && words.at > after ? { at: words.at, text: feedbackLine(words.words ?? words.title) } : null
  return {
    ...base,
    state,
    // Model per step: the model its last answer ran on and when, as its transcript names it (the app's own lines carry
    // no model of Claude's, a helper's lines are not its own), or null.
    lastAnswer: lastAnswerModel(entries),
    quietMs,
    isQuiet: quietMs !== null && quietMs > config.quietMinutes * MIN,
    // It asked with the app's own question form: that can only be answered in its chat.
    isAsking: isAsked,
    // The review of chat-reports: a reporting chat may have no transcript to read (the first turn after a /clear).
    doingNow: state === 'working' && held === null ? doingNow(entries ?? []) : null,
    // Why it counts as working although its turn has ended, in words; null for a turn that runs.
    between: state === 'working' && held !== null ? held.text : null,
    // Partner answers, the review's findings: the asks of its own it waits on the partner for.
    waitsForPartner: state === 'working' && held?.why === 'partner' ? forPartner : null,
    needsYou,
    // The chat is in its call to the board, which is slow (a popup ask about the board's own tool): `{ since, ask }`, or null.
    boardCall,
    // F9: its Workers mod was unloaded and the board cannot reach it: `{ at }`, or null.
    modGone,
    statusDetail: turn === 'ended' ? summary?.detail?.trim() || null : null,
    // The turn's last entry: when it ended, or when it asked.
    waitingSince: state !== 'waiting' ? null : reported !== null ? reported.entry?.since ?? null : entries.findLast(entry => entry.type === 'assistant' && !entry.isSidechain)?.at ?? null,
    // B100: what it last said, for the window of what it waits for: its own words, never what was typed to it.
    // B149: with the parts of it when it finished a task with something left for the person, and the message that
    // gave it that task.
    waitsFor: state === 'waiting' && entries !== null ? finishedWith(waitingFor(entries)) : null,
    task,
    // When a chat that was cut off last wrote.
    cutOffAt: wasCutOff ? lastWriteAt : null,
    // Pause and resume (spec 2026-10-18): when its last turn began, so the board knows who started one after a resume.
    turnAt: turnStartedAt,
    // The review of part 1: why it counts as working between two turns (task, background, branch), and whether its
    // transcript shows a turn open (also behind a "suspended" that may be stale).
    heldBy: held?.why ?? null,
    // The asset wait (2026-11-11): the failure of its step's last asset request while nothing of it is open ("A224 failed: ..."), or null.
    assetFailed: typeof reported?.assetFailed?.text === 'string' && !(Number.isFinite(turnStartedAt) && turnStartedAt > reported.assetFailed.at) ? reported.assetFailed.text : null,
    // The provider's work on its step (work/assetWait.mjs `assetWorkOf`: who, pieces, done, words, ticks, link), while its lane works for that.
    assetWork: state === 'working' && held?.why === 'asset' ? assetWork : null,
    // B739: how many pieces of background work it started still run (what its clear is refused for).
    background,
    isTurnOpen: reported !== null ? state === 'working' && reported.entry?.state === 'busy' : turn === 'running' && !wasCutOff,
    eta,
    // A worker that works and has no time from anywhere: a fault to fix, and shown as one. The main chat hands
    // out work and answers the person; it has no task to time.
    isWithoutTime: state === 'working' && !chat.isMain && eta === null,
    // Pause truth item 2: the chat's last real entry, never its file's own time (the app restart appends a line to every transcript).
    lastActivityAt: Math.max(chat.lastActivityAt ?? 0, lastEntryAt(entries) ?? tail?.modifiedAt ?? 0) || null,
    // B847: when the app made this chat and where it works: an older chat of a routine is told from it.
    createdAt: chat.createdAt ?? null,
    cwd: chat.cwd ?? null,
    // The task a free chat's card still named: finished, not current work.
    lastTask: isLeftBehind && state === 'free' ? { text: plan.task.text } : null,
    // B235: whether the Workers mod compacted the chat after its last report, or why not.
    compaction: plan?.compaction ?? null,
    // B247: the step a running turn waits on without an answer; the app may wait for the person's approval of it.
    unanswered: quietMs === null || entries === null ? null : unanswered(entries),
    // B262: since when its turn has ended, and whether the app or its transcript says so.
    idle,
    // B151: the task as it was given: the person's words (`by: 'you'`), or (B301) the step the store holds for it (`by: 'step'`).
    // B425: with the step's brief for its window (`stepBrief`).
    givenTask: isOnStep ? { by: 'step', at: null, text: '', step: { id: givenStep.id, title: givenStep.title, about: givenStep.about ?? null, brief: briefOf(givenStep.id) } }
      : given === null ? null : { ...given, step: givenStep === null ? null : { id: givenStep.id, title: givenStep.title, about: givenStep.about ?? null, brief: briefOf(givenStep.id) } },
    feedback,
    suspended: paused ?? parked,
    // What this chat itself looked up of the limits: in its tail, and further back (`tail.usage`).
    usage: entries === null ? [] : usageReadings([...(typeof tail.usage === 'string' ? parseTail(tail.usage, false) : []), ...entries]),
    // B301: its last answer asks the person in a "For you" block, and the store holds no ask of it since that turn
    // began: shown as a warning under Needs your attention, never read as a question.
    unfiled: unfiledAsk(entries, scan, turn, waits, chat.name, prefix, { now, maxAgeMs: config.unfiledAskHours * HOUR }),
    // B308: its turn has ended with nothing running (no command or subagent it left in the background, as `heldBy`
    // reads it: a "Done: yes" overrules one), it is not cut off or suspended: since when, and its last answer for the window. The reconciler
    // names a worker that holds a step so, without an open ask, as one that may wait for the person.
    // Redesign Part 1: a chat that reports rests from the moment it said idle, with nothing running in the background.
    resting: reported === null ? restingOf({ entries, turn, idle, isRunningOn: background > 0 && !isDone, isStopped: wasCutOff || paused !== null })
      : paused === null && ['free', 'interrupted', 'waiting'].includes(state) && reported.entry?.state === 'idle' && !reported.entry.background ? restedSince(entries, reported.entry.since) : null,
    // Redesign Part 1: the report the lane follows, or null where the board reads the chat's transcript instead.
    // The wait line (T22): also the word its turn ran on (`word`, null for a turn that was no word's), that turn's own start (`turn`) and
    // the board's receipt of its last turn start (`busyAt`), each only where the report has it (chatReport.mjs `parseReport`).
    report: reported?.entry == null ? null : { state: reported.entry.state, since: reported.entry.since, background: reported.entry.background, at: reported.entry.at, mod: reported.entry.mod ?? null,
      // B1612: whether a helper is among its background work, where its mod says so (the pause reads it).
      ...agentsOf(reported.entry),
      // Start-up check, MUST 1: the session's start (the mod's run id), to tell that the chat ran after a failed wake (wake.mjs `ranSince`).
      ...(Number.isFinite(reported.entry.run) ? { run: reported.entry.run } : {}),
      ...(reported.entry.word === undefined ? {} : { word: reported.entry.word }), ...(Number.isFinite(reported.entry.turn) ? { turn: reported.entry.turn } : {}), ...(Number.isFinite(reported.entry.busyAt) ? { busyAt: reported.entry.busyAt } : {}),
      // B1653: the time its compaction began, while its mod says one runs (chatStatus.mjs reads it for Compacting; display only).
      ...(Number.isFinite(reported.entry.compacting) ? { compacting: reported.entry.compacting } : {}),
      // F26: the work spell (bridge.mjs `spellOf`) and the chat's rest, for the timers' reading of a holder's busy spell.
      ...(Number.isFinite(reported.entry.workFrom) ? { workFrom: reported.entry.workFrom } : {}), ...(Number.isFinite(reported.entry.longEndAt) ? { longEndAt: reported.entry.longEndAt } : {}), ...(Number.isFinite(reported.entry.restAt) ? { restAt: reported.entry.restAt } : {}),
      ...(Number.isFinite(reported.entry.heardAt) ? { heardAt: reported.entry.heardAt } : {}) },
    // The review of chat-reports: why a reporting chat is not running, in words; null for any other.
    offWhy: state !== 'off' || reported === null ? null : reported.why === 'unreported' ? reported.words : reported.why === 'ended' ? `its session ended at ${hourMinute(reported.entry.since)}`
      : reported.why === 'silent' ? `silent since ${sinceClock(heardTimeOf(reported.entry), now)}`
        // T13 part 3: a wake that did not take.
        : reported.why === 'woken' ? `woken at ${sinceClock(reported.wokenAt, now)}, it did not start` : 'the app started again after its last report',
    // T13 part 3: its process ended while its last report stands (chatReport.mjs `asleepLane`): asleep since when, or null.
    // F9's review: a chat whose Workers mod was unloaded is never asleep for the board (a wake would reach no mod).
    asleep: modGone === null && reported?.asleep === true,
    asleepSince: modGone === null && reported?.asleep === true ? reported.asleepSince : null,
    // Signals change 4: since when it sleeps, kept once a wake did not take (Not running "woken"): the wake record's spell.
    sleepSince: reported?.asleep === true ? reported.asleepSince : reported?.why === 'woken' && Number.isFinite(reported.sleptSince) ? reported.sleptSince : null,
  }
}

/** The review of chat-reports: a time of day as HH:MM, for why a reporting chat is not running. */
const hourMinute = ms => `${String(new Date(ms).getHours()).padStart(2, '0')}:${String(new Date(ms).getMinutes()).padStart(2, '0')}`

/**
 * The review of chat-reports: since when a reporting chat that does not run was last known to work, for the lane's
 * `offSince` (the rule working-not-running reads it as a card left working): only when its last report said it worked
 * (busy, asking, or idle with background work); an idle or ended one left no work behind (null).
 */
const workedAt = report => (report != null && (report.state === 'busy' || report.state === 'asking' || (report.state === 'idle' && report.background === true)) ? report.at : null)

/** Redesign Part 1: a reporting chat at rest since it said idle: `{ since, at, words }`, its last answer as `restingOf` names it. */
function restedSince(entries, since) {
  const said = entries === null ? null : waitingFor(entries)
  return { since, at: said?.at ?? since, words: said?.words ?? '' }
}

/** Model per step: the model of a chat's last answer and when, `{ model, at }`, as B352 reads the partner's; or null. */
function lastAnswerModel(entries) {
  const answer = (entries ?? []).findLast(entry => entry.type === 'assistant' && !entry.isSidechain && typeof entry.model === 'string' && entry.model.startsWith('claude-'))
  return answer === undefined || !Number.isFinite(answer.at) ? null : { model: answer.model, at: answer.at }
}

/**
 * B308: a chat whose turn has ended and runs nothing: `{ since, at, words }` (since when, from the board's reading of
 * the turn; its last answer and when), or null while it works, waits on the app's question form, was cut off, is
 * suspended, or has a command or subagent running in the background (`isRunningOn`).
 */
function restingOf({ entries, turn, idle, isRunningOn, isStopped }) {
  if (entries === null || turn !== 'ended' || isStopped || isRunningOn) return null
  const said = waitingFor(entries)
  const since = Number.isFinite(idle?.since) ? idle.since : said?.at
  return Number.isFinite(since) ? { since, at: said?.at ?? since, words: said?.words ?? '' } : null
}

/**
 * B301: a chat that wrote questions in its chat but filed no ask: its turn has ended with an answer whose last part is
 * a "For you" block (handover.mjs, `asksAtEnd`), and no ask of its own was filed since the turn that answer ends
 * began (an ask of an earlier turn, open or not, does not count). The turn's start is looked for in `scan` (the tail
 * and the longer look back); when it cannot be found the board warns all the same and says so (`isStartUnknown`).
 * `{ at, words, isStartUnknown }` (the answer, for the window), or null. A question asked with the app's own form is
 * filed by the Workers mod, so it is not this.
 * Warnings (2026-10-19): the turn is the one that wrote that answer: its start is the last opening at or before the
 * answer. A turn opened since (the person's answer to its ask, typed by the board) has not answered yet, and the app's
 * summary of the answer before keeps counting it as ended until it does: seen live at 08:24, when Q154, filed at 00:28
 * in the turn that wrote the block, counted as filed before the turn of 08:24 the answer to it had opened. An ask's
 * time is `askFiledMs` (to the millisecond; an older one at the end of its minute). And an open ask of its own that an
 * item of the block asks (its id named, as the work tool writes it, or the same words) keeps the warning away, from
 * whichever turn it is.
 * Stale (2026-10-26): an answer older than `maxAgeMs` (the setting `unfiledAskHours`, 2 h unless set) gives no warning
 * at all, so no card and no count: for a chat with no turn since, and none of the board's list (its mod files no ask for
 * it), it stood for ever (17 h at Worker 5).
 */
function unfiledAsk(entries, scan, turn, waits, name, prefix, { now, maxAgeMs }) {
  if (entries === null || turn !== 'ended') return null
  const said = waitingFor(entries)
  if (said === null || !asksAtEnd(said.words)) return null
  if (now - said.at > maxAgeMs) return null
  if (blockAsksOpen(said.words, waits.open ?? new Map(), name.toLowerCase())) return null
  const opened = turnStart((scan ?? entries).filter(entry => !(entry.at > said.at)), { prefix })?.at ?? null
  if (opened === null) return { at: said.at, words: said.words, isStartUnknown: true }
  const filed = waits.filed.get(name.toLowerCase()) ?? -Infinity
  if (filed >= opened) return null
  return { at: said.at, words: said.words, isStartUnknown: false }
}

/**
 * Warnings (2026-10-19): whether an item of the "For you" block an answer ends with asks one of the open asks of the
 * chat `name` (`{ id, key, words, of }`, by chat in `open`): it names the ask's id as a word of its own, or asks the
 * same words (`sameAsk`). B474: or the board left it out as a question asked already, in other words or of another chat
 * (`forYouRepeat`), so the chat filed nothing for it and is not warned.
 */
function blockAsksOpen(words, open, name) {
  const own = open.get(name) ?? []
  const others = [...open].filter(([chat]) => chat !== name).flatMap(([, asks]) => asks)
  if (own.length === 0 && others.length === 0) return false
  const items = parseHandover(words)?.items ?? []
  return items.some(item => {
    const named = askIdsIn(item.text)
    const key = askKey(item.ask)
    return own.some(ask => named.includes(ask.id) || (key !== '' && ask.key !== '' && sameAsk(ask.key, key)))
      || forYouRepeat({ text: [item.text], kind: item.kind === 'do' ? 'do' : 'decide' }, { own, others }) !== null
  })
}

/**
 * B113: a chat held by a limit, with the time it can go on: `{ by, limit, since, until, isBack }`. `until` is the
 * time the app's stop or the worker's note named, else when that limit resets as far as the board knows; null
 * when nothing says. `isBack` says that time has passed: the limit is back and the chat has not gone on, because
 * nothing starts it by itself.
 */
function heldUntil(paused, limits, now) {
  if (paused === null) return null
  const { named, percent, ...held } = paused
  // Parked on purpose: it goes on when the steps it waits for are done, not at a time.
  if (held.by === 'parked') return { ...held, until: null, isBack: false }
  if (named !== null) return { ...held, until: named, isBack: named <= now }
  const limit = limits[held.limit]
  if (limit === null) return { ...held, until: null, isBack: false }
  if (limit.resetAt !== null && limit.resetAt > held.since) return { ...held, until: limit.resetAt, isBack: true }
  if (limit.resetsAt === null) return { ...held, until: null, isBack: false }
  // A window of five hours that began after the pause: the limit came back in between.
  if (held.limit === 'fiveHour' && limit.resetsAt - FIVE_HOURS > held.since) return { ...held, until: null, isBack: true }
  return { ...held, until: limit.resetsAt, isBack: false }
}

/**
 * B124: the newest ask for workers and how it fares: how many of the workers it asked for have come (chats made
 * after it), and whether it is still open: on its way, or arrived and not all come yet, for 15 minutes at most.
 */
function spawnAsk(message, workerChats, now) {
  if (message === undefined) return null
  const count = Number.isInteger(message.count) && message.count > 0 ? message.count : 1
  const arrived = workerChats.filter(chat => Number.isFinite(chat.createdAt) && chat.createdAt > message.at).length
  const isOnItsWay = message.state === 'waiting' || message.state === 'taken'
  const isOpen = isOnItsWay || (message.state === 'delivered' && arrived < count && now - (message.deliveredAt ?? message.at) < SPAWN_OPEN_MS)
  return { at: message.at, count, why: message.why === 'button' ? 'button' : 'alone', state: message.state, arrived, isOpen }
}

/**
 * B280: what was sent to a chat and is not in its chat yet, by kind: refines, rounds (of the board's clock, or asked
 * for by the person), and the person's words (a line typed to it, an answer to its question, an answer to its
 * recommendation). One taken and never settled waits no more after ten minutes, as the outbox shows it (store.mjs).
 */
const TAKEN_SHOWN_MS = 10 * MIN
/** Whether a word of the board to a chat is on its way and not in its chat yet: it waits, or was taken less than ten minutes ago. */
const isOpenWord = (message, now) => message.state === 'waiting' || (message.state === 'taken' && now - (message.takenAt ?? message.at) < TAKEN_SHOWN_MS)
function queuedFor(sent, name, now) {
  const open = sent.filter(message => message.to === name && isOpenWord(message, now))
  const refines = open.filter(message => message.command === 'refine').length
  const rounds = open.filter(message => message.command === 'round' || message.command === 'recheck').length
  // 2026-10-26: a question it answers first is an item of its list of waiting work (advisorWork.mjs), with its own stand: not a
  // message waiting for it as well. (T9.1.1: the result checks are Quality Assurance tasks, no longer its work.)
  const listed = open.filter(message => isPartnerAskWord(message)).length
  return { refines, rounds, words: open.length - refines - rounds - listed }
}

/** B100: a chat's task as its card names it, for the window of what it waits for: the topic, the step, since when. */
const cardOf = task => (task === null ? null : {
  text: task.text, step: task.step, steps: task.steps, name: task.names?.[(task.step ?? 0) - 1] ?? null, startedAt: task.startedAt, stepId: task.stepId ?? null,
})

const asAnswer = message => (message === undefined ? null : {
  // The wait line (T22): the word's id, by which the page finds its line in the state's `waits`.
  id: message.id ?? null,
  at: message.at, verdict: message.verdict ?? null, text: message.text ?? '', state: message.state, ...(message.isHeld === true ? { isHeld: true } : {}),
  // When its chat took it, and when it was typed there.
  takenAt: message.takenAt ?? null, deliveredAt: message.deliveredAt ?? null,
  // The wait line (T22): when its chat's turn on it was seen ended, and the action's own result, as the board kept them.
  ...(Number.isFinite(message.answeredAt) ? { answeredAt: message.answeredAt } : {}), ...(Number.isFinite(message.doneAt) ? { doneAt: message.doneAt } : {}),
})

/**
 * What the person answered to a request, as far as the outbox knows: the last message about it. An answer stands
 * for the request as it was then (`version`): one given to a step that has changed since is `earlier`, and the
 * step asks again.
 */
function answerOf(outbox, id, version = null, to = null) {
  const isCurrent = sent => version === null || (sent.version ?? null) === null || sent.version === version
  // The review of 2026-11-02 (7): the word to the chat that asked (`to`, the ask's Owner), when there is one; an answer that
  // frees a step also goes to its owner, with the same ask.
  const toAsker = typeof to === 'string' ? outbox.findLast(sent => sent.ask === id && isCurrent(sent) && sent.to === to) : undefined
  return {
    answer: asAnswer(toAsker ?? outbox.findLast(sent => sent.ask === id && isCurrent(sent))),
    earlier: asAnswer(outbox.findLast(sent => sent.ask === id && !isCurrent(sent) && sent.state === 'delivered')),
  }
}

/**
 * What waits for the person, newest first: the asks the chats filed, a chat that waits without having filed one,
 * and a chat whose turn runs but shows no sign of life. `canAnswer` says the board's own form can answer it.
 * A chat that waits brings what its window shows (B100): its task as its card names it (`task`) and what it
 * last said (`waits`).
 * B275: the Advisor (`advisor`, its card) asks as a worker does when it waits (`advisorWaits`), answered in its chat.
 * B424: so does the partner's helper (`helper`, its card), which is no lane either.
 * B301: what waits for the person is the store's asks (`storeNeeds`); a chat's own card stands only for the app's
 * question form that the mod could not file, and a chat that wrote questions in its chat without filing an ask is a
 * warning (`unfiled`) with the way to its chat, never a question to answer here.
 */
function needsOf(asks, lanes, outbox, gameOf, now, base = 'main', { advisor = null, advisorWaits = null, helper = null, waits, idle = [], late = [], held = [] }) {
  const live = lanes.filter(lane => !lane.isLeftover)
  const helpers = helper === null ? [] : [helper]
  const names = new Set([...live, ...helpers].map(lane => lane.name))
  // The chats whose own question form and silence the cards below read: the lanes, the Advisor while it waits, the helper.
  const asking = [...live, ...(advisorWaits === null ? [] : [advisorWaits]), ...helpers]
  // Work to verify is looked at in the game: on the branch the ask names, else on main.
  // An answer is about the ask as it was filed: one filed anew, also under the same name, asks again.
  const items = asks.map(ask => ({
    ...ask,
    version: hashOf(`${ask.title}\n${ask.text}\n${ask.at}`),
    game: gameOf(ask.run?.branch ?? (ask.kind === 'verify' ? base : null)),
    canAnswer: names.has(ask.from),
  }))
  const asked = new Set(asks.map(ask => ask.from))
  const blank = { options: [], pictures: [], run: null, game: null, checks: [], tried: [] }
  for (const lane of asking) {
    // B299: the store's asks are the cards; a chat's own card stays only for the app's question form that the mod could
    // not file.
    // F9's review, round 3: a chat in its slow call to the board (`boardCall`) works and asks nothing of the person.
    const isFiled = !lane.isAsking || (lane.boardCall ?? null) !== null || waits.form.has(lane.name.toLowerCase())
    if (lane.state === 'waiting' && !asked.has(lane.name) && !isFiled) {
      items.push({
        // One id per time it started waiting, so an answer to an earlier question never sticks to a later one.
        id: `chat:${lane.name}:${lane.waitingSince ?? 0}`,
        from: lane.name,
        kind: 'input',
        title: 'Asked you a question in its chat',
        text: 'It used the app\'s question form, which can only be answered there.',
        at: lane.waitingSince,
        ...blank,
        version: null,
        canAnswer: false,
        task: cardOf(lane.task),
        waits: lane.waitsFor,
        isMain: lane.isMain === true,
        isAdvisor: lane.isAdvisor === true,
      })
    }
  }
  // B301: a chat that wrote questions in its chat but filed no ask: a warning, with the way to its chat.
  for (const lane of [...live, ...(advisor === null ? [] : [advisor]), ...helpers]) {
    if ((lane.unfiled ?? null) === null) continue
    const isAdvisor = advisor !== null && lane === advisor
    items.push({
      id: `unfiled:${lane.name}:${lane.unfiled.at ?? 0}`,
      from: lane.name,
      kind: 'unfiled',
      title: `${lane.name} wrote questions in its chat but filed no ask`,
      // F9: a chat whose Workers mod was unloaded could not file an ask: the card names that cause and the one way out.
      text: (lane.modGone ?? null) !== null
        ? `Its last answer ends with a "For you" block, and the work store holds no ask of it: its Workers mod was unloaded at ${hourMinute(lane.modGone.at)}, so its board link is gone. ${MOD_GONE_WHY.charAt(0).toUpperCase()}${MOD_GONE_WHY.slice(1)}. Answer its questions in its chat.${(lane.task?.stepId ?? null) === null ? '' : ` Its step: ${lane.task.stepId}.`}`
        : `Its last answer ends with a "For you" block, and the work store holds no ask of it since that turn began${lane.unfiled.isStartUnknown ? ' (the board could not tell when this turn began, so it warns all the same)' : ''}. The board does not read questions from a chat: answer them in its chat, or ask it to file them with work ask.${(lane.task?.stepId ?? null) === null ? '' : ` Its step: ${lane.task.stepId}.`}`,
      at: lane.unfiled.at,
      ...blank,
      version: null,
      canAnswer: false,
      task: cardOf(lane.task),
      waits: { at: lane.unfiled.at, words: lane.unfiled.words, questions: [], plan: null, handover: parseHandover(lane.unfiled.words) },
      isMain: lane.isMain === true,
      isAdvisor,
      // Where its chat is on the board: Talk to Main, the Advisor's tab, or a worker's last answer in this card's window.
      talk: lane.isMain === true ? 'main' : isAdvisor ? 'advisor' : 'window',
      // F9's review: its Workers mod was unloaded (no work tool to file asks with): the card's one way is into its chat, by its app id.
      ...((lane.modGone ?? null) === null ? {} : { modGone: lane.modGone, chat: { name: lane.name, session: typeof lane.appSession === 'string' && APP_SESSION_ID.test(lane.appSession) ? lane.appSession : null } }),
    })
  }
  // P1 of the one wait system (2026-11-09): a chat wait past its limit (`lateWaitOf`): one Late, linked to the step, with the
  // person's action. The step stays with its holder: the board gives nothing back for a wait it was told of.
  for (const flag of late) {
    const lane = live.find(one => one.name === flag.chat)
    if (lane === undefined || lane.isMain === true) continue
    items.push({
      id: flag.kind === 'asset' ? `asset:${flag.asset}` : `wait:${lane.name}:${flag.since}`,
      from: lane.name,
      kind: 'wait late',
      // The step's id in the title: the page links every id it names (B426), so the card leads to the step too.
      title: `${flag.text}${flag.id === null ? '' : ` on ${flag.id}`}`,
      // The asset wait (2026-11-11): the provider is past its own time limit for the job; the step stays with its holder here too.
      text: flag.kind === 'asset'
        ? `${lane.name} asked ${flag.who} for ${flag.asset} (${flag.name ?? flag.asset}) and waits for it (${flag.what}); ${flag.who} has had it ${flag.minutes} minutes, past its time limit for one job. The board holds the step for ${lane.name}: no "go on" line, nothing given back. Look at ${flag.who} on the Settings tab, or tell ${lane.name} in its chat to go on without it.`
        : `It recorded at ${hourMinute(flag.since)} that it waits for ${flag.who} (${flag.what}) and has waited ${flag.minutes} minutes of the board's running time.${typeof flag.note === 'string' ? ` Then ${flag.note}.` : ''} The board holds its step for it: no "go on" line, nothing given back. Ask ${flag.who} for its answer, or tell ${lane.name} in its chat to go on without it (work unblock ${flag.id ?? 'B<n>'}).`,
      at: flag.since,
      ...blank,
      // No `workId`: the page reads that as an ask of the store (storeAskParts); `step` names the step.
      ...(flag.id === null ? {} : { step: flag.id }),
      // The worker's chat, for the card's one way (the app opens a chat by its app id, `claude://claude.ai/epitaxy/<id>`): its name,
      // and its app session when the board knows one (else the page offers the worker's answer window and says so).
      chat: { name: lane.name, session: typeof lane.appSession === 'string' && APP_SESSION_ID.test(lane.appSession) ? lane.appSession : null },
      version: null,
      canAnswer: false,
      task: cardOf(lane.task),
      waits: { at: flag.since, words: flag.text, questions: [], plan: null, handover: null },
      isMain: false,
      isAdvisor: false,
      talk: 'window',
    })
  }
  // Rule 15 (the person must never lose a question): an ask held for the person's words is one quiet line, no card and no count: where
  // the question went and who re-checks it ("Q711 held: Worker 5 re-checks it after your words at 16:20"). A goal's own ask too.
  for (const one of held) {
    items.push({
      id: `held:${one.id}`,
      from: one.chat,
      kind: 'held',
      tone: 'quiet',
      title: `${one.id} held: ${one.chat ?? 'its chat'} re-checks it${one.minute === null ? '' : ` after your words at ${one.minute}`}`,
      text: '',
      at: one.at,
      ...blank,
      // No `workId`: the page reads that as an ask of the store; `ask` names the held ask for the line's link.
      ask: one.id,
      ...(one.of === null ? {} : { of: one.of }),
      version: null,
      canAnswer: false,
      task: null,
      waits: null,
      isMain: false,
      isAdvisor: false,
    })
  }
  // B308: a worker that holds steps, has ended its turn with nothing running and asked nothing (the reconciler's `idle
  // hold`): a hint with the way to its answer. A chat that wrote questions without an ask has that warning instead.
  for (const flag of idle) {
    const lane = live.find(one => one.name === flag.chat)
    if (lane === undefined || lane.isMain === true || (lane.unfiled ?? null) !== null || (lane.resting ?? null) === null) continue
    items.push({
      id: `idle:${lane.name}:${lane.resting.since}`,
      from: lane.name,
      kind: 'idle',
      title: flag.text,
      text: `Its turn has ended and nothing of it runs, it holds ${flag.ids.length === 1 ? 'this task' : 'these tasks'} in the work store, and no ask of it is open. It may wait for you without having filed a question: look at its last answer, and answer it in its chat, or ask it to file an ask with work ask or to report.`,
      at: lane.resting.at,
      ...blank,
      version: null,
      canAnswer: false,
      task: cardOf(lane.task),
      waits: { at: lane.resting.at, words: lane.resting.words, questions: [], plan: null, handover: parseHandover(lane.resting.words) },
      isMain: false,
      isAdvisor: false,
      talk: 'window',
    })
  }
  for (const lane of asking) {
    if (lane.isQuiet) {
      items.push({
        id: `quiet:${lane.name}`,
        from: lane.name,
        kind: 'intervene',
        title: `No sign of life for ${Math.round(lane.quietMs / MIN)} min`,
        text: lane.unanswered === null
          ? 'Its turn is running, but it has written nothing. It may be a long build, or the app was closed in the middle of the turn. Look at its chat.'
          // B247: it waits on one step that never got its answer.
          : `Its step "${lane.unanswered.doing}" has had no answer for ${Math.round((now - lane.unanswered.since) / MIN)} min. The app may wait for your approval of it in its chat, or the tool hangs. Look at its chat.`,
        at: lane.lastActivityAt,
        ...blank,
        version: null,
        canAnswer: false,
        // B533: a worker's card gets Check now; the main chat's says where to look.
        isMain: lane.isMain === true,
      })
    }
  }
  return items
    .map(item => ({ ...item, ...answerOf(outbox, item.id, item.version) }))
    .sort((a, b) => (b.at ?? 0) - (a.at ?? 0))
}

/**
 * Focus 4 (spec 2026-10-18, section 4): each card of Needs your attention says whether it is the partner's
 * (`isPartner`): asked by the chat the setting advisor names (`partner`), with or without the project's prefix. The
 * page shows those first, under "From your partner". No partner: none is. B424: `partner` may be a list, the partner and
 * its helper.
 */
export function markPartner(needs, partner, prefix = '') {
  const plain = name => String(name ?? '').replace(prefix, '').trim().toLowerCase()
  const owns = new Set((Array.isArray(partner) ? partner : [partner]).map(plain).filter(own => own !== ''))
  return needs.map(need => ({ ...need, isPartner: need.from !== null && need.from !== undefined && owns.has(plain(need.from)) }))
}

/** A name for a backlog step that stays the same as long as its words do: an answer is kept under it. */
function hashOf(words) {
  let hash = 5381
  for (const letter of words) hash = ((hash * 33) ^ letter.codePointAt(0)) >>> 0
  return hash.toString(16)
}
const stepId = words => `backlog:${hashOf(words)}`

/** What a chat is expected to work on after now: the rest of its task, then its queue, as far as times are given. */
function aheadOf(lane, now) {
  if (lane.eta === null || lane.eta.isOver) return []
  const spans = [{ from: now, to: lane.eta.at, title: lane.task.text === '' ? 'Task not recorded yet' : lane.task.text, isQueued: false }]
  let at = lane.eta.at
  for (const step of lane.queue) {
    if (step.minutes === null || at - now > 8 * 60 * MIN) break
    spans.push({ from: at, to: at + step.minutes * MIN, title: step.title, isQueued: true })
    at += step.minutes * MIN
  }
  return spans
}

/**
 * B301: when each step of the store went done, and who held it: `{ at, by }` by id, from the History line of its last
 * move to done (`- <date time> <who>: review → done`) and its Owner. For the list of the steps finished last. B1715 (entry 19): the move
 * as the line's own words (work/reportLines.mjs `doneMoveAt`, the one rule), never " → done" in a checkpoint or a why. Failing would look like: a step
 * finished later (or earlier) in the list of finished steps than it was.
 */
export function doneTimes(work, prefix) {
  const times = new Map()
  for (const item of itemsOf(work)) {
    if (valueOf(item, 'Kind') !== 'step' || valueOf(item, 'State') !== 'done') continue
    const moved = (item.sections.get('History') ?? []).map(doneMoveAt).findLast(one => one !== null)
    const at = moved === undefined ? NaN : sinceMs(moved)
    if (!Number.isFinite(at)) continue
    const owner = valueOf(item, 'Owner')
    times.set(valueOf(item, 'Id'), { at, by: owner === null ? null : owner.startsWith(prefix) ? owner.slice(prefix.length).trim() : owner })
  }
  return times
}

/**
 * The `/api/state` object. `raw` holds the texts as they were read (see sources.mjs), `lines` the history, and
 * `outbox` what was sent from the page and is not delivered yet (see store.mjs, `outboxNow`), and `runs` the
 * games the board started and that still run (see games.mjs).
 */
/**
 * B131, B137: what the board looks for and where, for each thing it did not find: the list of chats, a chat of the
 * project. Empty when nothing is missing. The paths come from the settings. B301: a missing work store is said on top
 * of the page (`store`), not here.
 */
export function lookingFor({ list, prefix, config, chats }) {
  const listFile = chatFile(config, 'chats', 'list.json')
  const lines = []
  if (config.project === '') lines.push('The settings name no "project": the board looks for everything in that folder.')
  else if (list.problem === 'missing') lines.push(`No list of chats: the board looks for ${listFile}. Copy examples/list.json there and set "prefix" (how the project's chat titles start) and "main" (the main chat's name).`)
  else if (list.problem === 'broken') lines.push(`The list of chats ${listFile} is not valid JSON.`)
  else if (list.problem === 'incomplete') lines.push(`The list of chats ${listFile} needs a "prefix" and a "main".`)
  else if (chats === 0) lines.push(`No chat of this project yet: the board shows the open chats in ${config.project} whose titles start with "${prefix}".`)
  return lines
}


const FINISHED = ['done', 'closed', 'dropped']
const UNDER_WAY = ['taken', 'in progress', 'waiting on you', 'review']
const NOT_HANDED = ['new', 'refined']

/** B684: a step's colour on its part's bar: done (finished), now (built or checked), wait, stop (dropped). */
const stepToneOf = state => (state === 'done' || state === 'closed' ? 'done' : state === 'dropped' ? 'stop' : UNDER_WAY.includes(state) ? 'now' : 'wait')

/** B699: a goal's `Demo:` value (`<path> · <a few words>`) as { path, caption, isPage }: a path ending .json is a demo the board draws as a page, else a picture. */
function demoOf(value) {
  const path = value.split(' · ')[0].trim()
  return { path, caption: value.split(' · ').slice(1).join(' · ').trim(), isPage: /\.json$/i.test(path) }
}

/**
 * 2026-10-31 (B689: its part said "Worker 1 is on it" while Worker 1's card showed another task): the step a lane's card
 * shows, as the page reads it (board.js `laneTaskOf`): the step it was given and is on, else its task's step; null for none.
 */
const cardStepOf = lane => lane?.held?.id ?? lane?.givenTask?.step?.id ?? lane?.task?.stepId ?? null

/**
 * 2026-10-31 (B689): the steps whose card counts for the step `id`: itself, every fix under it (a fix of a fix too, in any
 * state) and every Quality Assurance task that checks one of them. `all` is the store's items by id.
 */
function stepFamily(id, all) {
  const family = [id]
  for (let at = 0; at < family.length && family.length < 60; at += 1) {
    for (const fix of fixesOf(family[at], all)) if (!family.includes(valueOf(fix, 'Id'))) family.push(valueOf(fix, 'Id'))
  }
  const checks = [...all.values()].filter(one => family.includes(valueOf(one, 'Checks'))).map(one => valueOf(one, 'Id'))
  return new Set([...family, ...checks])
}

/**
 * 2026-10-31 (B689): the worker on a step: the first lane (no leftover) whose card shows the step, a fix in its chain or a
 * Quality Assurance task that checks one of them (`stepFamily`), by its name without the chats' `prefix`; null when no card
 * shows any of them. A step's Owner is never enough: its builder, or a worker whose card shows another task, is not on it.
 */
function workerOn(id, all, lanes, prefix) {
  const shown = (lanes ?? []).filter(lane => lane?.isLeftover !== true && cardStepOf(lane) !== null)
  if (shown.length === 0) return null
  const family = stepFamily(id, all)
  const lane = shown.find(one => family.has(cardStepOf(one)))
  return lane === undefined ? null : String(lane.name ?? '').replace(prefix, '').trim() || null
}

/**
 * 2026-10-31 (B689: its line read "its fix B821 is being checked" while B821 waited for the recap B674): a failed check's
 * fix line from where its chain of open fixes stands (resultCheck.mjs `chainWaitOf`): "its fix B821 waits for B674 <its
 * title>", "its fix B8 failed too, B9 is being checked by <the owner of its QA task>"; null where the old line stays true.
 */
function chainNote(wait, all) {
  const phrase = typeof wait.last?.text === 'string' ? wait.last.text : valueOf(all.get(wait.end), 'State') === 'review' ? 'is in review' : null
  if (phrase === null) return null
  return wait.chain.length > 1 ? `its fix ${wait.chain.at(-2)} failed too, ${wait.end} ${phrase}` : `its fix ${wait.end} ${phrase}`
}

/**
 * B684: one step of a focus part for its bar and its list: `{ id, title, tone, state (its name in words), owner,
 * onIt, check, waitsFor }`. `check` (B356, B504): the result check's ticks and evidence, a failed one with where its fixes
 * stand (`fix`, B504: followed to the last fix step); null without one. `waitsFor`: the steps it is blocked by that
 * are not finished, each with its title. 2026-10-31 (B689): `owner` is the store's Owner (who built it or holds it), `onIt`
 * the worker whose card shows it (`workerOn`, `lanes` the board's) or null; a step in review whose chain of fixes is not at
 * work (`chainWaitOf`: no link with a worker, being checked or queued for its check) reads "Fix waiting" and counts as
 * waiting, its fix line saying what the chain waits for. `all` is the store's items by id, `now` the clock.
 */
function partStepOf(item, steps, prefix, all = steps, lanes = null, now = null, recaps = null, verdictAsks = { asked: new Map(), openChecks: new Set() }, statusOf = null) {
  const id = item.head.get('Id')
  const state = item.head.get('State')
  // P7, the review (this list read "Waiting", "Being checked", "Being built" of a step the hand-out held): a step no form of the
  // review speaks for says its one status (src/stepStatus.mjs: "Held: <the hand-out's why>", "Waits for the Advisor", "Working");
  // without one (a caller with no state) its state's plain word.
  const told = typeof statusOf === 'function' ? statusOf(item) ?? null : null
  const said = plain => (told === null ? plain : told.kind === 'working' ? told.label : `${told.words.charAt(0).toUpperCase()}${told.words.slice(1)}`)
  const checked = checkedOf(item)
  const outcome = checked !== null && checked.total > 0 && checked.passed < checked.total ? fixOutcomeOf(id, steps) : null
  // 2026-10-31 (B689): an open fix is followed to the last link of its chain, and what that one waits for is said.
  // B878: a last link whose part waits for the person's verdict in a recap waits ("its fix B821 waits for your verdict ...").
  const chainWait = state === 'review' && outcome?.isOpen === true ? chainWaitOf(id, all, null, now, recaps) : null
  const note = chainWait === null ? null : chainNote(chainWait, all)
  const fix = note === null ? outcome : { ...outcome, note }
  // 2026-10-31: a chain whose last link stopped (its own fix dropped, nothing blocks it) is stopped as B695's is, not waiting.
  const chainStopped = chainWait?.last?.kind === 'dropped'
  const fixWaits = chainWait !== null && !chainWait.atWork && !chainStopped
  // B883: a step whose own card waits for the person's Accept or Send back waits for them, it is not stopped.
  const ownWait = state === 'review' && outcome !== null && outcome.isOpen !== true ? reviewWaitOf(item, all, null, now, recaps) : null
  const forAccept = ownWait?.kind === 'accept'
  // 2026-11-01 (the person, on a block that read "Waiting, nobody on it now": "says waiting for verdict or something"): a step
  // that waits for the person's verdict, in any form (the coordinator's rule 1). The step that carries what waits is the last link
  // of its chain of open fixes (`chainWaitOf`), else itself. Forms: its part waits in the goal's recap (resultCheck.mjs `reviewWaitOf`
  // kind 'recap'), its own Accept card (kind 'accept'), its asks are routed to the recap (`Recap verdict: waits`, autopilot.mjs
  // `recapWaitOf`), or an open look or decide ask of the carrier stands with the person (`verdictAsks.asked`, src/recapCard.mjs
  // `standingAsksOf`). Not a verdict yet while a Quality Assurance task of the carrier is still open (rule 3). It waits as planned:
  // never stopped, never "being checked".
  const verdictChain = state === 'review' ? chainWait ?? chainWaitOf(id, all, null, now, recaps) : null
  const ownRecap = ownWait ?? (state === 'review' && verdictChain === null ? reviewWaitOf(item, all, null, now, recaps) : null)
  const carrier = verdictChain !== null ? verdictChain.end : id
  const isCarried = verdictChain === null || !verdictChain.atWork
  const formKind = verdictChain !== null ? verdictChain.last?.kind : ownRecap?.kind
  // An ask routed to the recap counts only while Autopilot is on (off, it stands in Needs your attention: rule 4).
  const isAskedRecap = verdictAsks.autopilot === true && state === 'review' && recapWaitOf(item, all) !== null
  const carrierState = valueOf(all.get(carrier), 'State')
  // Only a step whose result is built (in review) waits for a verdict: a worker's question mid-build ('waiting on you') is none.
  const isAskedOf = carrierState === 'review' && (verdictAsks.asked.get(carrier)?.length ?? 0) > 0 && !verdictAsks.openChecks.has(carrier)
  // T20.1 (the person, 2026-11-04: "5 verdicts wait while of the 5 open now, only 1 is done"): a step a row of the recap names while the row is
  // being reworked (the person sent it back and its new try is not in, or a step of the row, or a fix in its chains, is under way) waits for no
  // verdict: whatever form its ask has, the row asks nothing until it is ready.
  const inRework = (Array.isArray(recaps) ? recaps : []).some(one => (one.rework != null || one.verdict === 'sent-back') && (one.step === id || one.step === carrier))
  const forVerdict = !inRework && isCarried && state === 'review' && (['recap', 'accept'].includes(formKind) || isAskedRecap || isAskedOf)
  // T17.1 (the coordinator's ruling): while the recap's next round is being made the person can judge none of its parts: a step a part of it
  // names waits for that round, it does not "wait for your verdict" (its chip and its arrow are not shown).
  const inMaking = forVerdict && (Array.isArray(recaps) ? recaps : []).some(one => one.making === true && (one.step === carrier || one.step === id))
  // Where its arrow goes: the recap when it names the carrier's part and that part waits, else the carrier's own window.
  const recapPart = !forVerdict ? null : ownRecap?.kind === 'recap' && verdictChain === null && ownRecap.path ? { path: ownRecap.path, key: ownRecap.part } : recapPartOf(recaps, carrier)?.verdict === null ? recapPartOf(recaps, carrier) : null
  const verdictAt = !forVerdict ? null : recapPart?.path ? { path: recapPart.path, key: recapPart.key ?? null } : { step: carrier }
  // B1270 (F34): the asks the goal's recap holds that are all this verdict waits for (no recap part to judge yet): the person can answer them now.
  const recapHeld = forVerdict && !inMaking && recapPart === null ? recapHeldOf(carrier, all, formKind, verdictAsks) : []
  // B695: a step in review whose failed check has only a dropped fix is stopped, not being checked.
  const fixStopped = !forAccept && !forVerdict && (chainStopped || (state === 'review' && fix !== null && !fix.isOpen && !fix.isFixed && fix.passed === null && fix.total === null))
  const tone = fixStopped ? 'stop' : fixWaits || forAccept || forVerdict ? 'wait' : stepToneOf(state)
  const waitsFor = (String(item.head.get('Blocked by') ?? '').match(/\bB\d+\b/g) ?? [])
    .filter(one => steps.has(one) && !FINISHED.includes(steps.get(one).head.get('State')))
    .map(one => ({ id: one, title: withoutNotes(steps.get(one).head.get('Title') ?? '') }))
  return {
    id,
    title: withoutNotes(item.head.get('Title') ?? ''),
    tone,
    // B690: a step in review whose check failed and whose fix is open is being fixed, not checked; 2026-10-31 (B689): only
    // while its chain is at work, else its fix waits.
    state: tone === 'done' ? 'Finished' : forAccept ? 'Waits for your Accept' : inMaking ? 'Waits for the next round' : forVerdict ? 'Waits for your verdict' : fixStopped ? 'Fix stopped' : tone === 'stop' ? 'Stopped' : state === 'review' ? (fix?.isOpen === true ? (fixWaits ? 'Fix waiting' : 'Being fixed') : said('Being checked')) : tone === 'now' ? said('Being built') : said('Waiting'),
    // What the part's line counts it as (B690): being checked, being built, or neither.
    count: tone === 'done' || forAccept || inMaking || forVerdict || fixStopped || tone === 'stop' ? null : state === 'review' ? (fix?.isOpen === true ? (fixWaits ? null : 'fixing') : 'checking') : tone === 'now' ? 'building' : null,
    status: told === null ? null : told.words,
    isFailed: checked !== null && checked.total > 0 && checked.passed < checked.total && fix?.isFixed !== true,
    owner: String(item.head.get('Owner') ?? '').replace(prefix, '').trim() || null,
    onIt: FINISHED.includes(state) ? null : workerOn(id, all, lanes, prefix),
    // 2026-10-31 (B689): who built it, for a step built (in review or finished): history, never "on it".
    builtBy: ['review', 'done', 'closed'].includes(state) ? String(item.head.get('Owner') ?? '').replace(prefix, '').trim() || null : null,
    check: checked === null || checked.total === 0 ? null : { passed: checked.passed, total: checked.total, evidence: checked.evidence, ...(fix === null ? {} : { fix: forAccept ? { ...fix, note: `${fix.note}: ${ownWait.text}` } : ownRecap?.kind === 'recap' && verdictChain === null ? { ...fix, note: `${fix.note}: ${ownRecap.text}` } : fix }) },
    waitsFor,
    // 2026-11-01: whether it waits for the person's verdict in the recap, and the recap part it waits in (`{ path, key }`, null where unknown).
    waitsForVerdict: forVerdict && !inMaking,
    verdictAt: inMaking ? null : verdictAt,
    ...(recapHeld.length === 0 ? {} : { recapHeld }),
  }
}

/**
 * B1270 (F34, the person, 2026-11-19: "i need a agree or disagree button if u want my verdict, where am i supposed to do anything?"): the
 * ids of the open asks routed to the goal's recap under the step `carrier` when they are all its verdict waits for: no recap part waits
 * (`formKind` 'recap'), no ask of it stands with the person by another route, and an Accept card that makes it wait is one of them. Each
 * is answered in its window before the recap opens (public/board.js `lookAnswerOf`); [] when anything else waits.
 */
export function recapHeldOf(carrier, all, formKind, verdictAsks) {
  if (formKind === 'recap') return []
  if ((verdictAsks.asked.get(carrier) ?? []).some(one => one.route !== 'recap')) return []
  const held = [...all.values()].filter(one => valueOf(one, 'Kind') === 'ask' && valueOf(one, 'State') === 'open' && valueOf(one, 'Route') === 'recap'
    && valueOf(one, 'Of') === carrier && !['form', 'refine'].includes(valueOf(one, 'Via')))
  if (formKind === 'accept' && !held.some(one => valueOf(one, 'Via') === ACCEPT_VIA)) return []
  return held.map(one => valueOf(one, 'Id')).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
}

/**
 * B690: a part's steps counted for the line under its bar, and whether its list opens by itself (a step stopped or a
 * check failed and not fixed yet): `{ counts: { done, checking, fixing, building, stopped, waiting, total }, opensItself }`.
 */
function partStepCounts(list) {
  const tone = name => list.filter(one => one.tone === name).length
  const counted = name => list.filter(one => one.count === name).length
  return {
    counts: { done: tone('done'), checking: counted('checking'), fixing: counted('fixing'), building: counted('building'), stopped: tone('stop'), waiting: tone('wait'), total: list.length },
    opensItself: list.some(one => one.tone === 'stop' || one.isFailed),
  }
}

/**
 * Fix first: the board fix a focus part waits for, or null. A part's step queued (not itself a fix) whose owner works on
 * a board fix (taken, in progress, waiting on the person) or has one queued, which goes before it: that fix's id, the
 * one under way first, else the lowest.
 */
function fixAhead(known, steps, prefix) {
  const plain = name => String(name ?? '').replace(prefix, '').trim().toLowerCase()
  const own = new Set(known.map(one => one.head.get('Id')))
  const owners = new Set(known.filter(one => one.head.get('State') === 'queued' && !isFix(one) && (one.head.get('Owner') ?? '') !== '').map(one => plain(one.head.get('Owner'))))
  if (owners.size === 0) return null
  const fixes = [...steps.values()].filter(one => isFix(one) && !own.has(one.head.get('Id')) && owners.has(plain(one.head.get('Owner'))) && ['taken', 'in progress', 'waiting on you', 'queued'].includes(one.head.get('State')))
    .sort((a, b) => Number(a.head.get('State') === 'queued') - Number(b.head.get('State') === 'queued') || a.head.get('Id').localeCompare(b.head.get('Id'), 'en', { numeric: true }))
  return fixes[0]?.head.get('Id') ?? null
}

const STAMP = /^-\s+(\d{4}-\d{2}-\d{2} \d{2}:\d{2}(?::\d{2})?)\s/

/** Work blocks (2026-10-31): when a task was made: its first History stamp, else its Since (ms; NaN when neither says). */
function madeAtMs(item) {
  return sinceMs((item.sections?.get('History') ?? [])[0]?.match(STAMP)?.[1] ?? item.head.get('Since'))
}

/**
 * Work blocks: when a finished task finished: its last move to done, closed or dropped in its History, else its Since. B1715 (entry
 * 19): the move as the line's own words (work/reportLines.mjs `moveOf`). Failing would look like: a task finished before a work block's
 * start counted as open at it (a free-words line after its end), or the other way round.
 */
const FINISHED_MOVES = ['done', 'closed', 'dropped']
export function finishedAtMs(item) {
  return sinceMs((item.sections?.get('History') ?? []).findLast(line => FINISHED_MOVES.includes(moveOf(line)?.to))?.match(STAMP)?.[1] ?? item.head.get('Since'))
}

/**
 * Work blocks (the person, 2026-10-31: "the done when should only show the delta since last evaluation"): the round of the
 * goal's work, `{ n, since, why }`, or null while its how is not agreed. n is 1 + the evaluations, and the round started at
 * the latest (`since`, `why` what opened it); round 1 at the goal's `How agreed:` time. The evaluations: the `Round: <date
 * time> · <why>` lines under the goal (a change writes one, and the person's No to "Did we reach the goal?"), the re-checks
 * that failed or wait for the person, the rounds the person sent in the goal's recap (`recaps`: the board's recaps,
 * src/recaps.mjs `readRecaps`; read only) and the goal guard's `Evaluated` lines (not one that only drafted a how for Go).
 * The review (2026-10-31: "never go back to round 1"): a `How agreed:` later than the first evaluation (the guard's
 * evaluation rewrites it, and Go after a No writes it anew) is one more evaluation, a re-plan, never a restart; after the
 * person's No the Go that follows only agrees its re-plan, so it is none. Evaluations in the same minute are one.
 */
export function roundOf(node, recaps = null) {
  const go = sinceMs(node?.howAgreed)
  if (!Number.isFinite(go)) return null
  const timed = list => list.map(one => ({ ...one, ms: sinceMs(one.at) })).filter(one => Number.isFinite(one.ms))
  const events = timed([
    ...(node.rounds ?? []).map(one => ({ at: one.at, why: one.why || 'an evaluation', isNo: one.why === NO_ROUND })),
    ...(node.rechecks ?? []).filter(one => one.verdict === 'failed' || one.verdict === 'waits for you').map(one => ({ at: one.at, why: 'the re-check' })),
    ...(Array.isArray(recaps) ? recaps : []).filter(recap => recap?.goal === node.id).flatMap(recap => (recap.rounds ?? []).map(round => ({ at: round.at, why: 'your recap' }))),
    ...(node.evaluatedAt ?? []).map((at, index) => ({ at, why: 'the evaluation', text: String(node.evaluations?.[index] ?? '').trim() })).filter(one => !DRAFTED_FOR_GO.test(one.text)),
  ]).sort((a, b) => a.ms - b.ms)
  const before = events.filter(one => one.ms < go)
  // A How agreed after the first evaluation is a re-plan; it comes last, so an evaluation of the same minute names the round.
  if (before.length > 0 && before.at(-1).isNo !== true) events.push({ at: node.howAgreed, why: 'your Go', ms: go })
  const minutes = events.sort((a, b) => a.ms - b.ms).filter((one, at, all) => at === 0 || one.ms !== all[at - 1].ms)
  const last = minutes.at(-1)
  return { n: 1 + minutes.length, since: last === undefined ? node.howAgreed : last.at, why: last === undefined ? 'your Go' : last.why, ms: last === undefined ? go : last.ms }
}


/**
 * Work blocks: whether a block (its tasks the store holds, `known`) is open in the round that started at `start` (ms), and
 * how: null when it is not; 'rework' for a block that had work before the round, 'new' for one made in it. Open: at the
 * round's start it had a task not finished, or it got a task made after that, or it has no task at all. In round 1
 * (`isFirst`) every block is open, and new. A task with no time to read counts as made before the round, and a finished
 * one as finished before it.
 */
function openKindOf(known, start, isFirst) {
  if (isFirst) return 'new'
  const before = known.filter(one => !(madeAtMs(one) >= start))
  const isOpenAtStart = before.some(one => !FINISHED.includes(one.head.get('State')) || finishedAtMs(one) >= start)
  const isOpen = known.length === 0 || isOpenAtStart || before.length < known.length
  return !isOpen ? null : before.length > 0 ? 'rework' : 'new'
}

/** B691: the goals under a goal in the goal map (its children, theirs in turn), not the goal itself. */
function goalsUnder(goalMap, id) {
  const found = []
  const walk = goal => { for (const child of goal?.children ?? []) if (!found.includes(child)) { found.push(child); walk(goalMap.byId.get(child)) } }
  if (id !== null) walk(goalMap?.byId.get(id))
  return found
}

/**
 * Focus 1 (spec 2026-10-18, sections 4 and 5): the focus goal as the Focus page draws it, or null without a goal map,
 * without a focus, or with one that is no longer in the map (the page then asks to pick one). Its stage and lines from
 * goals.md; each part's progress from its steps in the store (`items`): all finished → done; one taken, in progress,
 * waiting on the person or in review → now, with that step's owner (without the chats' `prefix`); else next. The whole: the parts
 * done of all, and the minutes the sizes of the parts not done name. `thread`: the goal's brainstorm, the goal definition and how
 * talk: a running thread about it first, else the one its Brainstorm line names. 2026-10-31 (B689): a part's `owner`, and
 * each step's `onIt`, is the worker whose card (`lanes`, the board's) shows one of its steps, a fix in its chain or the QA
 * task that checks one of them (`workerOn`), never a step's Owner alone; null when no card does. 2026-11-01: `options.autopilot`,
 * whether Autopilot is on (an ask routed to the recap stands with the person only then, src/recapCard.mjs `standingAsksOf`).
 */
/**
 * eta-remaining (the person, 2026-11-11: "i want the board to reflect the remainting ETA"; G64 read "about 10 h left" from the sizes of
 * its how, made at the start): the minutes an open part still needs, its open steps' latest estimates added up: a step a worker holds
 * (also one in review that the check handed back to it, held.mjs R2) counts its held time left (`heldEstimateOf`); past its estimate it
 * is not known, so it counts its refine Size (held.mjs `sizeOf`), else its share of the part (review D: never 0 while it is worked on).
 * A step in review that no worker holds counts 0 (built, its check left); one not started its refine Size, else its share of the part
 * (the part's size over its steps), so one unsized step never puts the whole part back on its first size (review 18, 26). A part with
 * no steps yet counts its own size. Null when nothing of it names a time.
 */
function partLeftMinutes(part, steps, lanes, now) {
  const known = (part?.steps ?? []).map(id => steps.get(id)).filter(one => one !== undefined)
  const partSize = sizeMinutes(part?.size ?? null)
  if (known.length === 0) return partSize
  const share = partSize === null ? null : Math.ceil(partSize / known.length)
  const open = known.filter(one => !FINISHED.includes(one.head.get('State')))
  if (open.length === 0) return 0
  // A step's time: the lane that holds it (its time left), past its estimate its Size, else its share of the part.
  const timeOf = one => {
    const lane = (lanes ?? []).find(each => each?.held?.id === one.head.get('Id') && (each.held.eta ?? null) !== null)
    if (lane !== undefined && lane.held.eta.isOver !== true) return Math.max(1, Math.ceil(lane.held.eta.leftMs / MIN))
    return sizeOf(one) ?? share
  }
  // eta verifier 2: a step in review whose fix is under way (a step with `Fix of` it, not finished, in no part maybe) counts that fix's
  // time; only one whose fixes are all finished (its check left) counts 0.
  const fixesOf = id => [...steps.values()].filter(one => one.head.get('Fix of') === id && !FINISHED.includes(one.head.get('State')))
  const reviewTime = (one, seen = new Set()) => {
    const id = one.head.get('Id')
    if (seen.has(id)) return 0
    seen.add(id)
    const fixes = fixesOf(id)
    if (fixes.length === 0) return 0
    const times = fixes.map(fix => (fix.head.get('State') === 'review' ? reviewTime(fix, seen) : timeOf(fix)))
    return times.some(time => time === null) ? null : times.reduce((sum, time) => sum + time, 0)
  }
  const times = open.map(one => {
    const isHeld = (lanes ?? []).some(each => each?.held?.id === one.head.get('Id') && (each.held.eta ?? null) !== null)
    if (!isHeld && one.head.get('State') === 'review') return reviewTime(one)
    return timeOf(one)
  })
  // eta verifier 6: a step that names no time leaves the part's time not known (null): the goal line then gives no "only checks" words.
  return times.some(one => one === null) ? null : times.reduce((sum, one) => sum + one, 0)
}

/**
 * The backup focus (2026-11-24): the goal after the focus, as the Focus page's backup card draws it, or null without one (or
 * one that is no longer in the map). Its stage and its drafts as the focus's are read (the goal definition, the work blocks),
 * whether Go waits for a block's done-when line, and how many of its steps are made (its parts' and its own, in the store).
 */
export function backupState(goalMap, items = []) {
  const node = goalMap?.backup ? goalMap.byId.get(goalMap.backup) ?? null : null
  if (node === null) return null
  const ids = new Set((items ?? []).filter(one => one.head.get('Kind') === 'step' && one.head.get('State') !== 'dropped').map(one => one.head.get('Id')))
  const made = [...new Set([...node.parts.flatMap(part => part.steps), ...node.steps])].filter(id => ids.has(id)).length
  return {
    id: node.id,
    title: node.title,
    stage: focusStage(node),
    vibe: node.vibe,
    vibePicture: node.vibePicture,
    parts: node.parts.map(part => ({ title: part.title, size: part.size, doneWhen: part.doneWhen ?? '' })),
    goWaitsForLines: goWaitsForLines(node),
    steps: made,
  }
}

export function focusState(goalMap, items, threads, prefix, partner = null, now = null, lanes = null, recaps = null, goalRecaps = null, options = {}) {
  const node = goalMap?.focus ? goalMap.byId.get(goalMap.focus) ?? null : null
  if (node === null) return null
  const steps = new Map((items ?? []).filter(one => one.head.get('Kind') === 'step').map(one => [one.head.get('Id'), one]))
  // 2026-10-31 (B689): every item by id (asks too), for what a chain of fixes waits for.
  const all = new Map((items ?? []).map(one => [one.head.get('Id'), one]))
  // 2026-11-01: the asks of steps that stand with the person, and the steps a check is still open on (for a step that waits for their verdict).
  const verdictAsks = { autopilot: options.autopilot === true, asked: askedStepsOf(standingAsksOf(all, { autopilot: options.autopilot === true, now })), openChecks: openChecksOf(all) }
  // Work blocks (2026-10-31): the round of the goal's work, and for each block whether it is open in it (Open now).
  const round = roundOf(node, goalRecaps)
  const openNow = []
  // P7 (one status per step): each step's one status (`options.statusOf`, the state's `stepStatus`, src/stepStatus.mjs), for its
  // part's chip, its words in the part's list and its rework words; null without one (a caller with no state).
  const statusOf = typeof options.statusOf === 'function' ? options.statusOf : null
  const parts = node.parts.map((part, index) => {
    const known = part.steps.map(id => steps.get(id)).filter(one => one !== undefined)
    const done = known.filter(one => FINISHED.includes(one.head.get('State'))).length
    const busy = known.find(one => UNDER_WAY.includes(one.head.get('State')))
    // B684: the part's steps in its order, each with its colour, its words, its check and what it waits for.
    const list = known.map(one => partStepOf(one, steps, prefix, all, lanes, now, recaps, verdictAsks, statusOf))
    // 2026-10-31 (B689, the badge: its part read In progress while nobody worked on it): a part is in progress only while
    // a step under way is at work (built, checked or its fix at work) or a worker's card shows it; one whose steps under
    // way only wait for another task is waiting, one whose fix stopped is stuck.
    const open = list.filter((one, at) => UNDER_WAY.includes(known[at].head.get('State')))
    const atWork = open.some(one => one.tone === 'now' || one.onIt !== null)
    const isQueued = known.some(one => one.head.get('State') === 'queued')
    // Redesign Part 2: steps made but none given yet: a refined one is on the board's list for a worker (`ready`); one not
    // refined yet waits for its refine (`refining`).
    const held = known.filter(one => NOT_HANDED.includes(one.head.get('State')))
    const isWaiting = !atWork && !isQueued
    // P7 (one status per step): a refined step is on the list only when the hand-out's own ready list has it (`options.statusOf`,
    // src/stepStatus.mjs); one it holds (a standard without its foundation, a blocker) is held, with the hand-out's why.
    const isReady = isWaiting && held.some(one => one.head.get('State') === 'refined' && (statusOf === null || statusOf(one)?.kind !== 'held'))
    const isRefining = isWaiting && !isReady && held.some(one => one.head.get('State') === 'new' || statusOf === null)
    const heldStatuses = statusOf === null ? [] : held.map(one => statusOf(one)).filter(one => one?.kind === 'held')
    // P7, the review: a block that waits, is ready or is being refined says its steps' one status ("Held: B1096 · <why>", "On the
    // list for a worker: B1096", "Refining: B1030 · <its status>"), never words of its own; without statuses only a wait's chip.
    const chipOf = name => (name === 'waiting' ? blockChipWords(name, heldStatuses) : statusOf === null ? null : blockChipWords(name, held.map(one => statusOf(one))))
    // 2026-11-01: a block whose open step waits for the person's verdict in the goal's recap (and nothing else of it is at work, queued or
    // waiting to be given) is `verdict`, which the page words "Waits for your verdict"; "waiting" stays for work that waits for another task.
    const verdictStep = open.find(one => one.waitsForVerdict)
    // B1270 (F34): every verdict of the block is held by the goal's recap and can be answered now: the page words it calm (blockChipOf).
    const verdictSteps = open.filter(one => one.waitsForVerdict)
    const recapHeld = verdictSteps.length > 0 && verdictSteps.every(one => (one.recapHeld ?? []).length > 0) ? [...new Set(verdictSteps.flatMap(one => one.recapHeld))] : []
    // B680: a part whose steps are all dropped, none done, reached nothing: Stopped, never Done. The person's word ("Part
    // dropped:" under the goal) takes it out of the whole.
    const reached = known.some(one => ['done', 'closed'].includes(one.head.get('State')))
    const isStopped = known.length > 0 && done === known.length && !reached
    const gone = (node.partsDropped ?? []).findLast(one => one.title === part.title)
    const state = gone !== undefined ? 'dropped' : isStopped ? 'stopped' : known.length > 0 && done === known.length ? 'done' : atWork ? 'now'
      : isReady ? 'ready' : isRefining ? 'refining' : isQueued ? 'next' : verdictStep !== undefined ? 'verdict' : heldStatuses.length > 0 || open.some(one => one.tone === 'wait') ? 'waiting' : open.length > 0 ? 'stuck' : 'next'
    const fix = state === 'next' ? fixAhead(known, steps, prefix) : null
    // B354: what the part's results are checked against: its steps' standards, each once; a "none (why)" is left out.
    const standards = [...new Set(known.map(standardOf).filter(one => one !== null && !/^none\b/i.test(one)))]
    // 2026-10-31 (B689): the worker on the part is one whose card shows a step of it (or a fix or check of one), never the
    // Owner of the step under way: that one may be its builder, its step in review, its card on another task.
    const owner = busy === undefined ? null : list.find(one => one.onIt !== null)?.onIt ?? null
    // Work blocks: a block that is not dropped and open in this round is in Open now, made in it ('new') or not ('rework').
    const kind = round === null || state === 'dropped' ? null : openKindOf(known, round.ms, round.n === 1)
    // T20.1 (the person, 2026-11-04: "of the 5 open now, only 1 is done ... Waiting, nobody on it now"): a block that had work before the round
    // and has a step under way (its steps, or a fix in their chains) is being reworked: the newest such step and its worker.
    const rework = kind !== 'rework' || ['done', 'dropped', 'stopped'].includes(state) ? null : reworkOf(part.steps, all, { openChecks: verdictAsks.openChecks, workerOf: id => workerOn(id, all, lanes, prefix), now, ...(statusOf === null ? {} : { statusOf }) })
    if (kind !== null) openNow.push({ index, title: part.title, kind, ...(rework === null ? {} : { rework }) })
    // Work blocks: the block's done-when line, only where it has one.
    const line = typeof part.doneWhen === 'string' && part.doneWhen.trim() !== '' ? { doneWhen: part.doneWhen.trim() } : {}
    return { title: part.title, size: part.size, state, owner, done, total: known.length, standards, steps: list, ...partStepCounts(list), ...line, ...(gone === undefined ? {} : { why: gone.why }), ...(fix === null ? {} : { fixFirst: fix }), ...(state === 'verdict' ? { verdictAt: verdictStep.verdictAt } : {}), ...(state === 'verdict' && recapHeld.length > 0 ? { recapHeld } : {}), ...(chipOf(state) === null ? {} : { chip: chipOf(state) }) }
  })
  // B680: a Stopped part counts neither done nor open, a dropped one is out of the whole.
  const whole = parts.filter(part => part.state !== 'dropped')
  const stopped = whole.filter(part => part.state === 'stopped').length
  // Autopilot (the coordinator's ruling, 2026-10-31): a step in review that waits only for the goal's recap (its `Recap verdict:
  // waits (Q<n>)` line, the ask still open there) counts as done for asking the goal demo (`progress.forDemo`, src/focus.mjs
  // `focusAllDone`), and the demo's words ask a row of its own for it (`recapRows`).
  // The re-review (2026-10-31): a step waits for the recap through its chain of fixes too (B689 behind its fix B821), and only
  // while nothing else of it is open (autopilot.mjs `recapWaitOf`).
  const waits = [...new Set(node.parts.flatMap(part => part.steps))].map(id => steps.get(id)).filter(one => one !== undefined)
    .map(one => [one.head.get('Id'), recapWaitOf(one, all)]).filter(([, rows]) => rows !== null)
  // B1240 (F31, chat 1's other door): a step in review whose only open asks are kept looks counts too, with no row of its own.
  const keptOnly = [...new Set(node.parts.flatMap(part => part.steps))].map(id => steps.get(id)).filter(one => one !== undefined && waitsForKeptLooksOnly(one, all)).map(one => one.head.get('Id'))
  const waiting = new Set([...waits.map(([id]) => id), ...keptOnly])
  const recapRows = [...new Map(waits.flatMap(([, rows]) => rows).map(row => [row.step, row])).values()]
  const forDemo = parts.filter((part, index) => {
    if (part.state === 'done') return true
    if (part.state === 'dropped' || part.state === 'stopped') return false
    const known = node.parts[index].steps.map(id => steps.get(id)).filter(one => one !== undefined)
    return known.length > 0 && known.every(one => FINISHED.includes(one.head.get('State')) || waiting.has(one.head.get('Id')))
  }).length
  const leftAll = whole.filter(part => part.state !== 'done' && part.state !== 'stopped').map(part => partLeftMinutes(node.parts[parts.indexOf(part)], steps, lanes, now))
  const left = leftAll.filter(one => one !== null)
  // eta verifier 6: an open part whose time is not known makes the sum a lower bound (`timeUnknown`): no "only checks" words then.
  const timeUnknown = leftAll.some(one => one === null)
  // B343: the goal's steps one by one, for the simple Overview: its parts' in order, then its own ("Steps:"), each once;
  // a step the store does not hold, or one dropped, is not listed.
  const stepList = [...new Set([...node.parts.flatMap(part => part.steps), ...node.steps])]
    .map(id => steps.get(id)).filter(one => one !== undefined && one.head.get('State') !== 'dropped')
    .map(one => {
      const state = FINISHED.includes(one.head.get('State')) ? 'done' : UNDER_WAY.includes(one.head.get('State')) ? 'now' : 'next'
      const owner = String(one.head.get('Owner') ?? '').replace(prefix, '').trim() || null
      // B392: a step at work whose open blocking asks all wait for the partner says so.
      const waitsForPartner = stepWaitsForPartner(one, items ?? [])
      // 2026-10-31 (B689): the worker whose card shows it (or a fix or check of it), for the simple view's "Working"; null when none.
      const onIt = state === 'now' ? workerOn(one.head.get('Id'), all, lanes, prefix) : null
      return { id: one.head.get('Id'), title: withoutNotes(one.head.get('Title') ?? ''), state, owner, onIt, ...(waitsForPartner === null ? {} : { waitsForPartner }) }
    })
  // "Change this goal" (2026-10-31): a change of the goal runs beside its talk, on the Brainstorm part: never the talk.
  const own = (threads ?? []).filter(one => one.goal?.id === node.id && one.kind !== 'change')
  const thread = own.find(one => one.state === 'running') ?? (threads ?? []).find(one => one.path === node.brainstorm?.path && one.kind !== 'change') ?? own[0] ?? null
  return {
    id: node.id,
    title: node.title,
    stage: focusStage(node),
    // B354: the goal gets its tick against its Done when.
    doneWhen: node.doneWhen,
    // "Change this goal" (2026-10-31): the goal's objective and its Done when bullets, each met once its steps are all
    // done (doneBulletsOf); nothing of them for a goal without an objective.
    ...(node.objective ? { objective: node.objective, doneBullets: doneBulletsOf(node, steps), notInIt: node.notInIt ?? null } : {}),
    // B358: its re-check before the tick: asked (the time), and the last outcome with the attempts so far.
    recheckAsked: node.recheckAsked ?? null,
    lastRecheck: node.rechecks?.at(-1) ?? null,
    attempts: (node.rechecks ?? []).filter(one => one.verdict === 'failed').length,
    // B359: the goal guard: its failed checks since Go, and whether the partner evaluates or a rebuild waits for the person.
    guard: guardOf(node, items, items),
    vibe: node.vibe,
    vibePicture: node.vibePicture,
    vibeAgreed: node.vibeAgreed,
    // 2026-10-25 (the user: "where is this 1 short page"): the page the goal makes, `{ path, caption }`, or null.
    page: typeof node.page === 'string' && node.page.trim() !== '' ? { path: node.page.split(' · ')[0].trim(), caption: node.page.split(' · ').slice(1).join(' · ').trim() } : null,
    // B677: the goal's demo, `{ path, caption, isPage }`, or null (B699: a .json is the page the board draws, else a picture); and whether the partner was asked for it.
    demo: typeof node.demo === 'string' && node.demo.trim() !== '' ? demoOf(node.demo) : null,
    demoAsked: node.demoAsked ?? null,
    // B686: all the words went and an hour passed without a demo: the card says so beside "Ask your partner again".
    demoGaveUp: demoGaveUp(node, now),
    // B699: how many words the board sends before it says so (the card writes the number; no second copy of it in the page).
    demoWords: DEMO_WORDS,
    parts,
    // Stop and rethink (docs/stop-and-rethink.md): the topics the talk bar can stop, each with its open steps.
    rethinkTopics: rethinkTopicsOf(node, steps, { prefix, titleOf: item => withoutNotes(item.head.get('Title') ?? '') }),
    // The rethink that runs now (derived, never stored): src/work/rethinkFocus.mjs.
    rethink: rethinkFocusOf({ node, items: items ?? [], prefix, lanes, partnerLane: options.partnerLane ?? null, titleOf: item => withoutNotes(item.head.get('Title') ?? '') }),
    steps: stepList,
    partnerDecides: node.partnerDecides,
    youDecide: node.youDecide,
    howAgreed: node.howAgreed,
    progress: { done: whole.filter(part => part.state === 'done').length, total: whole.length, ...(stopped > 0 ? { stopped } : {}), minutesLeft: left.length === 0 ? null : left.reduce((sum, one) => sum + one, 0), ...(timeUnknown && left.length > 0 ? { timeUnknown: true } : {}), ...(recapRows.length > 0 || keptOnly.length > 0 ? { forDemo } : {}) },
    // Autopilot: the steps that wait for the goal's recap, each with its asks, for the goal demo's words.
    ...(recapRows.length > 0 ? { recapRows } : {}),
    // Work blocks (2026-10-31): the round of its work (null before Go), and the blocks open in it, by their place in `parts`.
    round: round === null ? null : { n: round.n, since: round.since, why: round.why },
    // Work blocks: Go waits for a block's done-when line (only a goal never past Go: src/goals.mjs `goWaitsForLines`).
    goWaitsForLines: goWaitsForLines(node),
    openNow: round === null ? [] : openNow,
    thread: thread?.path ?? null,
    ...focusRun(node, items ?? [], prefix, partner),
  }
}

/**
 * "Change this goal" (2026-10-31): the goal's Done when bullets for the Focus page, `{ n, text, steps, met }`: met when
 * its steps (a dropped one left out) are all done or closed, and there is at least one; a step the store does not hold is
 * not done. `steps` maps a step's id to its item.
 */
export function doneBulletsOf(node, steps) {
  return (node?.doneBullets ?? []).map(bullet => {
    const counted = bullet.steps.filter(id => steps.get(id)?.head.get('State') !== 'dropped')
    const met = counted.length > 0 && counted.every(id => ['done', 'closed'].includes(steps.get(id)?.head.get('State')))
    return { n: bullet.n, text: bullet.text, steps: bullet.steps, met }
  })
}

/** Whether an option is the one advised: its text, or its letter ("B" of "B thick"). */
const isAdvisedOption = (option, advice) => advice !== null && (option === advice || option.toLowerCase().startsWith(`${advice.toLowerCase()} `))


/**
 * Focus 3 (spec 2026-10-18, sections 3 to 5, the run): what the partner (the chat `partner` names, the setting
 * advisor) keeps for the person on the focus goal `node`. `note`: its newest daily note of the goal (dailyNote.mjs),
 * or null. `needs`: its open asks of the goal or of the goal's steps (its own and its parts'), those the note names
 * first, then by id; each with its options (the advised one marked) and its pictures.
 */
function focusRun(node, items, prefix, partner) {
  const plain = name => String(name ?? '').replace(prefix, '').trim().toLowerCase()
  const isPartner = item => partner !== null && plain(valueOf(item, 'From') ?? valueOf(item, 'Owner')) === plain(partner)
  const byId = (a, b) => a.localeCompare(b, 'en', { numeric: true })
  const newest = items.filter(item => isDailyNote(item) && valueOf(item, 'Of') === node.id && valueOf(item, 'To') === 'you' && isPartner(item))
    .sort((a, b) => (sinceMs(valueOf(b, 'Since')) || 0) - (sinceMs(valueOf(a, 'Since')) || 0) || byId(valueOf(b, 'Id'), valueOf(a, 'Id')))[0]
  // Partner answers, the review's findings: a line that lists the partner's answer of an ask names that ask by the ask's
  // own fields (its Daily note and its Note line), and whether it was taken back.
  const listedBy = new Map(items.filter(item => valueOf(item, 'Kind') === 'ask' && newest !== undefined && valueOf(item, 'Daily note') === valueOf(newest, 'Id'))
    .map(item => [(item.sections.get(NOTE_LINE) ?? [])[0], item]))
  const note = newest === undefined ? null : (read => ({ ...read, decided: read.decided.map(one => {
    const ask = listedBy.get(one.text)
    return ask === undefined ? one : { ...one, ask: valueOf(ask, 'Id'), takenBack: !isDecidedForYou(ask) }
  }) }))(dailyNote(newest))
  const ofs = new Set([node.id, ...node.steps, ...node.parts.flatMap(part => part.steps)])
  const named = note?.needs ?? []
  const rank = id => (named.includes(id) ? named.indexOf(id) : named.length)
  const needs = items.filter(item => valueOf(item, 'Kind') === 'ask' && valueOf(item, 'State') === 'open' && ofs.has(valueOf(item, 'Of')) && isPartner(item))
    .sort((a, b) => rank(valueOf(a, 'Id')) - rank(valueOf(b, 'Id')) || byId(valueOf(a, 'Id'), valueOf(b, 'Id')))
    .map(item => {
      const advice = valueOf(item, 'Advice')
      return {
        id: valueOf(item, 'Id'),
        // B452: its title, and its context under it.
        ...((({ title, context }) => ({ title, context: context.join(' ') }))(askPartsOf(item))),
        asks: valueOf(item, 'Asks') ?? 'decide',
        options: (valueOf(item, 'Options') ?? '').split(' | ').map(one => one.trim()).filter(Boolean).map(label => ({ label, isAdvised: isAdvisedOption(label, advice) })),
        pictures: (valueOf(item, 'Pictures') ?? '').split(',').map(one => one.trim()).filter(Boolean),
      }
    })
  return { note, needs }
}

/**
 * F27: a side lane's report as its wake spell reads it (wake.mjs spellOf), or null: the session-checked report, else (the review, 2, 4: the
 * workers' rule, B986) its kept report (`kept`, keptOf), so a side chat whose kept report names another session never falls to spell 0.
 */
const spellReportOf = (lane, kept = null) => {
  const report = Number.isFinite(lane?.report?.at) ? lane.report : Number.isFinite(kept?.at) ? kept : null
  // F38 (B1300): the report's own time rides along (`heardAt`), so the spell is never the board's start a kept report was moved to.
  return report === null ? lane?.ownReport ?? null : { state: report.state, since: report.since ?? null, at: report.at, run: report.run ?? null, ...(Number.isFinite(report.heardAt) ? { heardAt: report.heardAt } : {}) }
}


/**
 * B1304 (chat 1's review 3, 1): the wake notice of the workers the hand-out passed over says what came of their place: a new worker is asked
 * for in it, or none as the last launch (HH:MM) started no chat. The notice as it was without a notice or a replacement.
 */
function withReplacement(notice, replacement, timeOf = hourMinute) {
  if (notice === null || replacement === null) return notice
  const line = replacement.asked === true ? 'a new worker is asked for in its place'
    : Number.isFinite(replacement.heldAt) ? `no new worker in its place: the last launch (${timeOf(replacement.heldAt)}) started no chat` : null
  return line === null ? notice : { ...notice, text: `${notice.text} · ${line}` }
}
export function buildState(raw, options) {
  // B917 (X93): the fixes and asks of every step from one index of the store per rebuild (work/links.mjs).
  return withLinks(raw?.work?.items, () => builtState(raw, options))
}

function builtState(raw, { lines = [], outbox = [], words = null, refineKept = null, runs = [], board = null, seen = null, aliveAt = null, reports = null, wakes = null, hearing = null, stalls = [], workCalls = null, finishedSeen = {}, taskTimes = [], stability = null, mods = {}, modsLately = null, keptReadings = [], providers = [], planSeen = null, noWorkSeen = null, testQueue = null, now, config }) {
  // The review of Pause 2: while the person pauses (2026-10-19: pausing only, no longer until running) what waits in
  // the outbox is held until the resume, but the board's own "resume" to the main chat; the page says so (`isHeld`).
  const isPaused = isHolding(raw.work?.pause)
  const sent = (Array.isArray(outbox) ? outbox : [])
    .map(message => (isPaused && message.state === 'waiting' && message.command !== 'resume' ? { ...message, isHeld: true } : message))
  // P7, the review (the state read outboxNow's words, which drop a delivered refine after 2 h, the rule the raw outbox, where a word
  // waiting too long stays waiting): the one status per step reads every word, also long ago, timed as outboxNow times them
  // (store.mjs `outboxKnown`, the server's `words`), with the pause's `isHeld` as above; without them, the outbox it was given.
  const stepWords = Array.isArray(words)
    ? words.map(message => (isPaused && message.state === 'waiting' && message.command !== 'resume' ? { ...message, isHeld: true } : message))
    : sent
  // F46: the newest refine word per step, once per build (neither list changes below): a walk of the words per step was 11% of a build.
  const newestSent = newestRefines(sent)
  const newestWords = stepWords === sent ? newestSent : newestRefines(stepWords)
  const started = Array.isArray(runs) ? runs : []
  const list = parseList(textOr(raw.listText, ''))
  // The start of the project's chat titles, for reading their words; '' while the list of chats is not right.
  const prefix = list.prefix ?? ''
  // Clear after each step: a chat the Workers mod cleared is read under the session its card moved it to (sources.mjs).
  const moved = new Map((Array.isArray(raw.moved) ? raw.moved : []).filter(pair => Array.isArray(pair) && pair.length === 2 && pair.every(id => typeof id === 'string')))
  // B1535: the board's read gives the chats parsed (`appChats`, kept by each file's stamp); a raw with the files' texts is parsed here.
  const apps = (Array.isArray(raw.appChats) ? raw.appChats.filter(chat => chat !== null && typeof chat === 'object' && typeof chat.title === 'string' && typeof chat.cliSessionId === 'string')
    : (Array.isArray(raw.appChatTexts) ? raw.appChatTexts : []).map(text => parseAppChat(textOr(text, ''))).filter(chat => chat !== null))
    // G2: and the id the app's file holds (`rawCliSessionId`): what a launch resumes, whatever the card chain says.
    .map(chat => (moved.has(chat.cliSessionId) ? { ...chat, cliSessionId: moved.get(chat.cliSessionId), rawCliSessionId: chat.cliSessionId } : chat))
  const movedBack = new Map([...moved].map(([from, to]) => [to, from]))
  // B152: a chat whose card says it left the list of chats ("left": true) gets no lane, also while its chat stays
  // open in the app (one with Remote Control on cannot be closed). For two minutes after the card said so, its lane
  // stays and says it was removed; a card the board cannot date goes at once. A chat that joins again writes a new
  // card and shows again. The rest of the list is made without it, so a new chat of its name is no leftover.
  const removedAt = new Map(apps.map(chat => [chat.cliSessionId, leftAt(raw, chat.cliSessionId)]).filter(([, at]) => at !== undefined))
  const isGone = chat => removedAt.has(chat.cliSessionId) && !(removedAt.get(chat.cliSessionId) > now - REMOVED_SHOW_MS)
  const found = boardChats(apps.filter(chat => !isGone(chat)), { project: chatHomeOf(config), ...list })
    .map(chat => ({ ...chat, removedAt: removedAt.get(chat.cliSessionId) ?? null }))
  const main = found.find(chat => chat.isMain)
  // What the history last said about each chat, also from before the board was last off.
  const last = new Map(lines.filter(line => line.gap !== true && typeof line.chat === 'string').map(line => [line.chat, line]))
  // B299: who waits for the person by the store's asks.
  const waits = storeWaits(raw.work, prefix)
  // B310: the notes each chat filed to the main chat: a pause for the limit may come that way.
  const notes = notesToMain(raw.work, { prefix, main: list.main ?? 'main' })
  const context = {
    now, aliveAt, config, last, lines, prefix, waits, notes, movedInto: movedBack,
    // B995: the week-stop words that reached the chat (taken or delivered). One waiting, failed or dropped never did: a pause
    // note after it has another cause (the person's pause, the 5-hour limit) and is no week pause (chat 1's review, 2026-11-08).
    weekWordsOf: name => sent.filter(message => message.command === 'week-stop' && message.to === name && ['taken', 'delivered'].includes(message.state)),
    // How a message from the main chat is known: by its title, or by the app's id for it.
    main: { mainTitle: list.main === null ? null : `${prefix}${list.main}`, mainSession: main?.appSessionId ?? null },
  }
  // The advisor is talked with on its own tab. Every other chat is a lane, however many there are.
  // B1634: settings that name none have no such chat, not even one titled with the prefix alone (its name is empty too).
  const hasPartner = namesPartner(config)
  const isAdvisor = chat => hasPartner && !chat.isLeftover && !chat.isMain && chat.name === config.advisor
  const advisorChat = found.find(isAdvisor)
  // B424: the partner's helper (the list's "helper"), shown under the Advisor: no lane, no queue, no worker.
  const isHelper = chat => !chat.isLeftover && !chat.isMain && !isAdvisor(chat) && typeof list.helper === 'string' && chat.name.toLowerCase() === list.helper.toLowerCase()
  const helperChat = found.find(isHelper)
  // The supervisor (spec 2026-10-24): the list's "supervisor", the chat whose sweeps look the board over. No lane, no
  // queue, no worker: the board wakes it for a sweep and shows how it stands in the supervisor's section.
  const isSupervisor = chat => !chat.isLeftover && !chat.isMain && !isAdvisor(chat) && !isHelper(chat) && typeof list.supervisor === 'string' && chat.name.toLowerCase() === list.supervisor.toLowerCase()
  const supervisorChat = found.find(isSupervisor)
  // The Product owner (2026-10-31, roles/product-owner.md): the list's "owner", the chat that takes the person's talks. No
  // lane, no queue, no worker: shown under the Advisor's card; the talks go to it (src/talkPartner.mjs), nothing else does.
  const isOwner = chat => !chat.isLeftover && !chat.isMain && !isAdvisor(chat) && !isHelper(chat) && !isSupervisor(chat) && typeof list.owner === 'string' && chat.name.toLowerCase() === list.owner.toLowerCase()
  const ownerChat = found.find(isOwner)
  const isSide = chat => isAdvisor(chat) || isHelper(chat) || isSupervisor(chat) || isOwner(chat)
  const names = found.filter(chat => !isSide(chat) && !chat.isLeftover).map(chat => chat.name)

  // B296, B301: the backlog from the work store, the one source of the work. `store` is the line about it on the Backlog
  // tab and, when it cannot be read, on top of the page; `raw.work` is missing where the board has no store. Nothing is
  // drawn from the backlog file instead.
  const shown = storeBacklog(raw.work, { prefix, names }, { backlog: config.project === '' ? null : backlogViewOf(config) })
  const backlog = shown.backlog
  const workOk = shown.store?.ok === true
  // The asset wait (2026-11-11, the B1124 case): the asset requests as the server read them (src/assets.mjs, `raw.assets`): an open one
  // of a holder for its step is a wait (work/assetWait.mjs); `raw.assetSeconds` the provider's time limit for a job (the Design tab's).
  const assetRecords = Array.isArray(raw.assets) ? raw.assets.filter(one => one !== null && typeof one === 'object' && typeof one.id === 'string') : []
  const assetJobMs = Number.isFinite(raw.assetSeconds) && raw.assetSeconds > 0 ? raw.assetSeconds * 1000 : null
  // B255, B260: the goal map, read once for the Goals part and for the way to the next milestone.
  const goalMap = typeof raw.goalsText === 'string' ? parseGoals(raw.goalsText) : null
  // B259: the brainstorms' threads (config.brainstorms in the project), newest first.
  const brainstorms = { ...brainstormsState(raw.threadTexts ?? [], config.brainstorms), asks: askFacts(raw.work?.items) }
  const folders = Array.isArray(raw.folders) ? raw.folders : null
  // An open step by its id, for a hand-over or a chat's own record that names one (not a step for the person).
  // With `whose`, only a step of that worker or of nobody.
  const openSteps = backlog.activities.flatMap(activity => activity.steps).filter(one => !one.isDone && !one.isYou && one.id !== null)
  const stepById = (id, whose = null) => {
    const one = openSteps.find(found => found.id === id && (whose === null || found.worker === null || found.worker === whose))
    return one === undefined ? null : { id: one.id, title: one.title, minutes: one.minutes, branch: one.ownBranch, about: aboutLine(one.notes), ...savedWith(raw.work?.items?.get?.(one.id)) }
  }
  // B300: the step a chat is on is the one the store holds taken, in progress or waiting on the person for it, with or
  // without a branch.
  // B292: never one it was taken off while another stays open for it. Signals change 7 (B914, 2026-11-02): of the steps the
  // store holds for it, the one work/held.mjs picks (in progress over waiting on you over taken, then its newest activity),
  // no longer the one its card's words name nor the newest head Since (every move rewrites it: X23, Worker 3 held B547 and
  // B534; a parked step going on flipped "newest"). The lane's `held` adds the hand-over's step on top (buildState).
  const stepOfChat = name => {
    // B1657 (chat 1's advice E): the one list of what a chat holds (held.mjs `heldCandidatesOf`), with heldOf: a step back with it too.
    const item = pickHeld(heldCandidatesOf(raw.work?.items, name, prefix).items, name, prefix)
    if (item === undefined) return null
    const id = item.head.get('Id')
    const branch = item.head.get('Branch')
    // The person, 2026-10-25: a step parked on purpose waits for the open steps it is blocked by.
    // B1657 (chat 1's must 5): only a Waits on parks a step back with its worker; a Blocked by (one carried through its report too) never
    // does, or it would never be told its report failed.
    const blockedBy = item.head.get('State') === 'review' ? [] : openBlockersOf(item, raw.work.items)
    // B363: a step taken with branch none has its work outside git: no branch to show or play.
    // P1: the holder's recorded wait on a chat (`Waits on`), or null.
    // B1307: a wait on a side chat the board asked (its word went): "asked chat 1 at 12:19" on the lane, plain.
    const wait = waitsOnOf(item)
    const word = wait !== null && isAskedSide(wait.who) ? sideWordOf(stepWords, sideKeyOf(id, wait)) : null
    const waitsOn = word?.state === 'delivered' && Number.isFinite(word.deliveredAt) ? { ...wait, asked: `asked ${wait.who} at ${hourMinute(word.deliveredAt)}` } : wait
    return { id, title: withoutNotes(item.head.get('Title') ?? ''), minutes: minutesOf(`about ${item.head.get('Estimate') ?? ''}`), branch: isNoBranch(branch) ? null : branch, about: null, blockedBy, waitsOn, ...savedWith(item) }
  }
  // B438, the review: every step the store holds for a chat and is not finished with, with its state, oldest first.
  // Rule 15: whether every open ask under the step is held for the person's words (and there is one).
  const waitsOnHeldOnly = id => {
    const open = itemsOf(raw.work).filter(one => one.head.get('Kind') === 'ask' && one.head.get('State') === 'open' && one.head.get('Of') === id)
    return open.length > 0 && open.every(isHeld)
  }
  const storeStepsOf = name => itemsOf(raw.work)
    .filter(one => one.head.get('Kind') === 'step' && ['taken', 'in progress', 'waiting on you', 'review'].includes(one.head.get('State'))
      && String(one.head.get('Owner') ?? '').replace(prefix, '').trim().toLowerCase() === name.toLowerCase())
    .map(one => ({ id: one.head.get('Id'), title: withoutNotes(one.head.get('Title') ?? ''), state: one.head.get('State'), since: one.head.get('Since') ?? '' }))
    .sort((a, b) => a.since.localeCompare(b.since))
    .map(({ since, ...one }) => one)
  // B1657: a worker that holds no step but one back with it after a failed check (clearOwed.mjs `handedBackOf`, the one rule).
  const isBackOnly = name => workOk && !storeStepsOf(name).some(one => one.state !== 'review') && (handedBackOf(raw.work.items, name, prefix) !== null || checkingStepsOf(raw.work.items, name, prefix).length > 0)
  // B1657: a step whose holder's recorded wait on a chat counts (its Late, its side word): taken, in progress, or back with its Owner.
  const isWaitHeld = item => item.head.get('Kind') === 'step' && (['taken', 'in progress'].includes(item.head.get('State'))
    || (item.head.get('State') === 'review' && [...backStepsOf(raw.work.items, String(item.head.get('Owner') ?? ''), prefix), ...checkingStepsOf(raw.work.items, String(item.head.get('Owner') ?? ''), prefix)].some(one => one.id === item.head.get('Id'))))
  // Redesign Part 1: each chat's last report of its turn state (server.mjs `reports`, kept by bridge.mjs `noteReport`),
  // as its lane: for a chat on a Workers mod that reports, from the session the board shows under its name. It holds a
  // task when the store holds a step taken, in progress or waiting on the person for it (not one in review); a blocking
  // ask of its, or a step waiting on the person, has it wait. Its process ended with the app when the app started after
  // its last report (B315's fact). No report: null, and the board reads the chat as before.
  const unknownAfterMs = (Number.isFinite(config.unknownAfterSeconds) ? config.unknownAfterSeconds : 30) * 1000
  // The review of chat-reports (principle 2): a report silent this long is "Not running", never unknown for ever.
  const offAfterMs = offAfterMsOf(config)
  // B148 kept: a step of its own the chat moved to review or done during its last turn (its Since at or after the board
  // heard that turn start, `busyAt`); none when the board did not hear it start.
  const hasReportedStep = (name, busyAt) => Number.isFinite(busyAt) && itemsOf(raw.work).some(one => one.head.get('Kind') === 'step' && ['review', 'done'].includes(one.head.get('State'))
    && String(one.head.get('Owner') ?? '').replace(prefix, '').trim().toLowerCase() === name.toLowerCase() && sinceMs(one.head.get('Since')) >= busyAt)
  // B736 (X73, X87): while the board itself hears no chat (hearing.mjs) though chats write their conversations, a lane
  // is read as it was when the board last heard any chat, for up to DEAF_KEEP_MS: a stall or a restart of the board is
  // no chat's fault. A chat silent on its own before then stays as silent as it was. B1617: this keep is WALL time on
  // purpose (a sleep inside the stretch counts, so after a sleep the lanes read as now); board-deaf counts running time.
  const ranSince = at => Object.values(raw.tails ?? {}).some(tail => Number.isFinite(tail?.modifiedAt) && tail.modifiedAt > at)
  const deaf = !(reports instanceof Map) ? [] : deafSpans(hearing, { now, appStartedAt: raw.appStartedAt ?? null, ranSince })
  const deafNow = deaf.find(span => span.to === now && Number.isFinite(hearing?.open?.from) && span.from === hearing.open.from) ?? null
  const laneAt = deafNow !== null && now - deafNow.from <= DEAF_KEEP_MS ? deafNow.from : now
  // T13 part 3: when the board last had a chat woken. Signals change 4 (C.6): the wake record's newest send to it (a message a
  // hand sent, or a launch whose PowerShell ended well: `sentAt`), in place of the start words and the server's asleep map.
  const wokenAtOf = name => {
    const times = (wakes?.record?.wakes?.get(name) ?? []).flatMap(entry => entry.attempts.map(one => one.sentAt))
    const newest = Math.max(...times.filter(Number.isFinite))
    return Number.isFinite(newest) ? newest : null
  }
  const reportedOf = new Map(found.filter(chat => !chat.isLeftover).map(chat => {
    const saved = reports instanceof Map ? reports.get(chat.name) ?? null : null
    // T13: a report kept from before this board started (data/reports.json) is the chat's last word, and the time the board
    // was down is no chat's fault: it counts as heard when the board started, so the lane reads as it said (and the age
    // rules count from the start, with B736's keep above) until the chat reports anew. T13 part 3: a chat the app stopped
    // since (the app started after that report, B315's fact) keeps the report as it was: it is asleep (`laneFromReport`).
    const isOld = saved !== null && Number.isFinite(board?.startedAt) && saved.at < board.startedAt
    const isAppAfter = saved !== null && Number.isFinite(raw.appStartedAt) && raw.appStartedAt > saved.at
    // F26b: the time it was really heard rides along (`heardAt`): the timers count no work the board did not hear (holderTimers.mjs).
    // F9's review: `heardAt` keeps the report's own time, which the unloaded-mod check (src/modGone.mjs) compares with the unload.
    // F38 (B1300): the wake code reads it too (chatReport.mjs `heardTimeOf`): the lane's reading follows the moved `at` (the person's
    // word above), but the chat's sleep, its wake spell and "it ran since the failed wake" keep the report's own time.
    const entry = isOld && !isAppAfter ? { ...saved, at: board.startedAt, heardAt: saved.at } : saved
    // Gap 1: no report from this session while its card says a mod that reports: unknown, then off, never guessed.
    if (entry === null || entry.session !== chat.cliSessionId) {
      const silent = !(reports instanceof Map) ? null : laneWithoutReport({
        cardMod: cardModOf(raw, chat.cliSessionId), cardAt: raw.planLineAt?.[chat.cliSessionId] ?? null, boardStartedAt: board?.startedAt, now: laneAt, unknownAfterMs, offAfterMs,
      })
      return [chat.name, silent === null ? null : { ...silent, entry: null, words: silent.state === 'off' ? `no report since the board started at ${hourMinute(board.startedAt)}` : null }]
    }
    if (!modReports(entry.mod ?? null)) return [chat.name, null]
    const holds = storeStepsOf(chat.name).filter(one => one.state !== 'review')
    // B1657 (chat 1's advice A): a step back with it after a failed check (clearOwed.mjs `handedBackOf`, the one rule) is held for the lane: an
    // idle worker on it is stopped (interrupted, never free, so never Unknown), its background work is the task's. The asks, recap and asset
    // readings below stay on the steps it works on.
    // B1657 (chat 1's review, findings 1 and 7): and one whose failed check is being checked again (Checking holds it too); none without a store.
    const isBack = workOk && (handedBackOf(raw.work.items, chat.name, prefix) !== null || checkingStepsOf(raw.work.items, chat.name, prefix).length > 0)
    const key = chat.name.toLowerCase()
    // The review of chat-reports: a blocking ask routed to the partner waits for the partner, never for the person (B392).
    const forPartner = waits.partner?.get(key) ?? []
    // The person's "1 yes" of 2026-11-11 (the live B1094 and Q715): every step it holds has open asks that all wait for the goal's recap
    // (Route recap): it waits for the recap on purpose, unless an ask of the person's or the partner's stands. Read only. The lead's
    // ruling of 2026-11-11: never Working (the chat does nothing while it waits); a stopped such chat is parked (`card`, kind recap).
    const recapWaits = forPartner.length > 0 || holds.length === 0 ? [] : holds.map(one => {
      const step = raw.work.items.get(one.id)
      return step === undefined ? null : keptRecapWaitOf(step, itemsOf(raw.work).filter(ask => ask.head.get('Kind') === 'ask' && ask.head.get('Of') === one.id))
    })
    const recapWait = recapWaits.length > 0 && recapWaits.every(one => one !== null) ? recapWaits[0] : null
    // The asset wait (2026-11-11, the B1124 case; the person's "A, Working"): an open asset request of this chat for a step it holds
    // (work/assetWait.mjs). An auto provider's (Codex) is the task's work: the lane is Working with the provider's line (`assetWork`, why
    // 'asset' in `laneFromReport`); a person's or a pick's is the person's: a stopped such chat is parked (`card`, kind asset, `assetWait`).
    // A failed one, with nothing open any more, is shown on the lane instead of a silent Stopped (`assetFailed`, chatStatus.mjs) until the
    // holder's next checkpoint, state change or turn.
    const assetWait = holds.map(one => assetWaitOf(raw.work.items.get(one.id), assetRecords, { chat: chat.name, prefix })).find(one => one !== null) ?? null
    const assetWork = assetWait === null || assetWait.mode !== 'auto' ? null : holds.map(one => assetWorkOf(raw.work.items.get(one.id), assetRecords, { chat: chat.name, prefix, now })).find(one => one !== null) ?? null
    const assetFailed = assetWait !== null ? null : holds.map(one => {
      const step = raw.work.items.get(one.id)
      const progressAt = step === undefined ? null : Math.max(...[sinceMs(step.head.get('Since')), checkpointOf(step)?.at].filter(Number.isFinite), -Infinity)
      return assetFailureOf(step, assetRecords, { chat: chat.name, prefix, now, progressAt: Number.isFinite(progressAt) ? progressAt : null })
    }).find(one => one !== null) ?? null
    // An ask routed to the recap holds its chat for nobody, blocking or not (the older shape filed it blocking): only another open blocking ask of the chat's own counts.
    const hasOtherBlocking = chatKey => itemsOf(raw.work).some(ask => ask.head.get('Kind') === 'ask' && ask.head.get('State') === 'open' && ask.head.get('Blocking') === 'yes'
      && String(ask.head.get('Owner') ?? '').replace(prefix, '').trim().toLowerCase() === chatKey && !['recap', 'partner', 'asker'].includes(ask.head.get('Route')) && ask.head.get('Via') !== 'refine')
    const lane = laneFromReport(entry, {
      now: laneAt, unknownAfterMs, offAfterMs,
      holdsTask: holds.length > 0 || isBack,
      // Rule 15: a step that waits on you only for asks held for the person's words waits for nobody (the hold asks nobody).
      hasBlockingAsk: recapWait !== null ? hasOtherBlocking(key) : waits.blocking.has(key) || (forPartner.length === 0 && holds.some(one => one.state === 'waiting on you' && !waitsOnHeldOnly(one.id))),
      waitsForPartner: forPartner.length > 0,
      worksForAsset: assetWork !== null,
      // B148 kept: background work holds no chat whose step is reported (in review or done) while it holds no other.
      isTaskReported: holds.length === 0 && !isBack && hasReportedStep(chat.name, entry.busyAt),
      appRuns: Number.isFinite(raw.appStartedAt) && raw.appStartedAt > entry.at ? false : null,
      // T13 part 3: asleep since the app's start, or since its report when silent past offAfterMs; Not running once a wake did not take.
      appStartedAt: Number.isFinite(raw.appStartedAt) ? raw.appStartedAt : null, wokenAt: wokenAtOf(chat.name),
      // T13 part 3: a chat whose session ended is asleep while the app still has it (a message wakes it by its app id).
      hasAppSession: typeof chat.appSessionId === 'string' && chat.appSessionId !== '',
    })
    return [chat.name, lane === null ? null : { ...lane, entry, ...(recapWait !== null ? { recapWait } : {}), ...(assetWork !== null ? { assetWork } : {}), ...(assetWait !== null && assetWork === null ? { assetWait } : {}), ...(assetFailed !== null ? { assetFailed } : {}) }]
  }))
  context.reportOf = chat => (chat.isLeftover ? null : reportedOf.get(chat.name) ?? null)
  // B425: the brief of the step a worker is on, built for that step only.
  const hasModels = Object.keys(runSettings(config).models).length > 0
  const briefOf = id => stepBrief(raw.work, id, goalMap, hasModels)
  const workerChats = found.filter(chat => !isSide(chat))
  const firstRead = workerChats.map(chat => card(chat, raw, { ...context, stepOf: stepOfChat, stepById, briefOf }))
  const firstAdvisor = advisorChat === undefined ? null : card(advisorChat, raw, context)
  const firstHelper = helperChat === undefined ? null : card(helperChat, raw, context)
  const firstSupervisor = supervisorChat === undefined ? null : card(supervisorChat, raw, context)
  const firstOwner = ownerChat === undefined ? null : card(ownerChat, raw, context)

  // B113: the plan's limits, from what is on this machine: the app's own file, what any chat looked up, and a
  // chat the app stopped. Reading them asks no chat and costs nothing. A pause by a note changes none of these.
  const everyone = [...firstRead, firstAdvisor, firstHelper, firstSupervisor, firstOwner].filter(one => one !== null)
  // B640: and what the board kept of them: a chat that looked the limits up and was cleared since took its transcript with it.
  const readings = [...everyone.flatMap(one => one.usage), ...keptReadings]
  // The app's stops of a chat (full), kept per account too (B1725, chat 1's review finding 2).
  const appStops = everyone.filter(one => one.suspended?.by === 'app').map(one => ({ at: one.suspended.since, limit: one.suspended.limit, resetsAt: one.suspended.named }))
  // B1725: the app's samples, each with what it names, and which account the app is on (appAccount.mjs `seenNext`): whose reading is whose.
  const samples = usageSamples(raw.usageText ?? null)
  const seenAccount = raw.account?.seen ?? null
  const limits = limitsOf({
    samples,
    readings,
    seen: seenAccount,
    stops: appStops,
    now,
    warnAt: config.limitWarnPercent,
    weekStopAt: config.weekStopAt,
    fiveHourStopAt: config.fiveHourStopAt,
    fiveHourStopMinutes: config.fiveHourStopMinutes,
  })
  // B312: a worker's own pause for the limit ends early once a reading taken after it shows that limit back
  // (limits.mjs `pauseLifted`): its card is read again as if it had not paused, so it is free (or between two turns)
  // as any chat, for the hand-out and the "may wait for you" hint too.
  const pauseOver = pause => pauseLifted(pause, limits)
  // An app's stop is lifted by a clear reading after it that shows the limit back under its stop line (B1725 point 7: one at or over
  // the line keeps it).
  const isLifted = lane => (lane?.suspended?.by === 'note' || lane?.suspended?.by === 'app') && pauseOver({ limit: lane.suspended.limit, since: lane.suspended.since, percent: lane.suspended.by === 'app' ? limits[lane.suspended.limit]?.stopAt ?? 100 : lane.suspended.percent })
  const read = firstRead.map((lane, at) => (isLifted(lane) ? card(workerChats[at], raw, { ...context, stepOf: stepOfChat, stepById, briefOf, pauseOver }) : lane))
  const advisorCard = isLifted(firstAdvisor) ? card(advisorChat, raw, { ...context, pauseOver }) : firstAdvisor
  const helperCard = isLifted(firstHelper) ? card(helperChat, raw, { ...context, pauseOver }) : firstHelper
  const supervisorCard = isLifted(firstSupervisor) ? card(supervisorChat, raw, { ...context, pauseOver }) : firstSupervisor
  const ownerCard = isLifted(firstOwner) ? card(ownerChat, raw, { ...context, pauseOver }) : firstOwner
  // B299: a lane on a step of the store shows the step's title as the store holds it.
  // B292: without the note in brackets a migrated title kept.
  const titleOf = id => {
    const title = !workOk || typeof id !== 'string' ? null : raw.work.items.get(id)?.head.get('Title') ?? null
    return title === null ? null : withoutNotes(title)
  }
  /**
   * Whether a chat's process runs: its mod asked the board lately (`seen.shown`, by the chat's name: B566, any call of
   * the bridge it made, a take, a work call, a typed report), or its conversation was written in the last minute. After a restart
   * of the app a chat does not run until it is opened or messaged through the app, and until then nothing reaches
   * it by its name. Null where that cannot be told: no chat can ask this board, or the board has only just
   * started and not every chat has asked yet.
   */
  // B212, B213: no Workers mod has asked this board since it started (null on a board that does not deliver).
  const isBridgeMissing = seen === null || typeof seen !== 'object' || !Number.isFinite(board?.startedAt) ? null
    : Object.keys(seen.shown ?? {}).length === 0 && Object.keys(seen.other ?? {}).length === 0 && now - board.startedAt >= SEEN_MS
  // B566 (X22: three working chats shown "its chat does not run" while they ran): when each chat's conversation was last
  // written; a chat whose conversation was written in the last minute runs, whatever its takes say.
  const writtenOf = new Map(found.map(chat => [chat.name, raw.tails?.[chat.cliSessionId]?.modifiedAt ?? null]))
  function runningOf(name) {
    // Redesign Part 1: a chat that reports runs while its reports come; the reading below is for the others.
    const reported = reportedOf.get(name) ?? null
    if (reported !== null) return reported.isRunning
    const written = writtenOf.get(name)
    // Not a write from before the app started (B315): its process of then wrote it.
    const isNewProcess = !Number.isFinite(raw.appStartedAt) || written >= raw.appStartedAt
    if (Number.isFinite(written) && isNewProcess && now - written >= 0 && now - written < WRITTEN_RUNS_MS) return true
    // B213: without a mod nobody asks, so the board cannot tell whether a chat runs: unknown, never "not running".
    if (isBridgeMissing === true) return null
    if (seen === null || typeof seen !== 'object' || !Number.isFinite(board?.startedAt) || now - board.startedAt < SEEN_MS) return null
    const isFresh = at => Number.isFinite(at) && now - at < SEEN_MS
    if (isFresh(seen.shown?.[name])) return true
    // Somebody asks under this name from another session than the one the board shows: it cannot tell.
    return isFresh(seen.other?.[name]) ? null : false
  }
  // B315: when the app last started (its lockfile, sources.mjs): a chat quiet since before then has not run since.
  const appStartedAt = Number.isFinite(raw.appStartedAt) ? raw.appStartedAt : null
  const cards = read.map(({ usage, ...lane }) => {
    const shown = {
      ...lane,
      suspended: heldUntil(lane.suspended, limits, now),
      task: lane.task === null || titleOf(lane.task.stepId) === null ? lane.task : { ...lane.task, title: titleOf(lane.task.stepId) },
    }
    // B315: a card left "working" by a quit app, its process not running: "Not running", never "Working".
    const writtenAt = raw.tails?.[lane.session]?.modifiedAt ?? null
    if (shown.state === 'off') return offLane(shown, workedAt(lane.report))
    // T13 part 3: an asleep chat that waits for the partner's answer keeps that: the answer's word wakes it.
    // The asset wait: a lane that works for the provider's pictures runs no turn of its own; its quiet is no stale card.
    const isStale = !lane.isLeftover && !lane.asleep && shown.heldBy !== 'asset' && isStaleWork({ state: shown.state, isRunning: runningOf(lane.name), writtenAt, appStartedAt, now })
    return isStale ? offLane(shown, writtenAt) : shown
  })

  // B424: the helper's card, read as a worker's: one left "working" by a quit app is "Not running".
  const helperLane = helperCard === null ? null : (() => {
    const { usage, ...lane } = helperCard
    const shown = { ...lane, suspended: heldUntil(lane.suspended, limits, now) }
    const writtenAt = raw.tails?.[lane.session]?.modifiedAt ?? null
    if (shown.state === 'off') return offLane(shown, workedAt(lane.report))
    return isStaleWork({ state: shown.state, isRunning: runningOf(lane.name), writtenAt, appStartedAt, now }) ? offLane(shown, writtenAt) : shown
  })()

  // The supervisor's chat, read as the helper's: one left "working" by a quit app is "Not running".
  const supervisorLane = supervisorCard === null ? null : (() => {
    const { usage, ...lane } = supervisorCard
    const shown = { ...lane, suspended: heldUntil(lane.suspended, limits, now) }
    const writtenAt = raw.tails?.[lane.session]?.modifiedAt ?? null
    if (shown.state === 'off') return offLane(shown, workedAt(lane.report))
    return isStaleWork({ state: shown.state, isRunning: runningOf(lane.name), writtenAt, appStartedAt, now }) ? offLane(shown, writtenAt) : shown
  })()

  // The Product owner's chat, read as the supervisor's: one left "working" by a quit app is "Not running".
  const ownerLane = ownerCard === null ? null : (() => {
    const { usage, ...lane } = ownerCard
    const shown = { ...lane, suspended: heldUntil(lane.suspended, limits, now) }
    const writtenAt = raw.tails?.[lane.session]?.modifiedAt ?? null
    if (shown.state === 'off') return offLane(shown, workedAt(lane.report))
    return isStaleWork({ state: shown.state, isRunning: runningOf(lane.name), writtenAt, appStartedAt, now }) ? offLane(shown, writtenAt) : shown
  })()

  // Signals change 2 (the brief of 2026-10-31): the head's counts are one number per status (`countsOf`, chatStatus.mjs), counted
  // where the statuses are made, below (`statusFor`): the status needs the hand-over and the mod rollout, which come after the lanes.

  // The steps the workers are on right now, also the ones that name no branch (a check, a comparison, a merge):
  // they are in progress, not next in a queue.
  const onNow = new Set(cards.filter(lane => !lane.isLeftover && (lane.task?.stepId ?? null) !== null).map(lane => lane.task.stepId))
  // Redesign Part 2: a lane's queue is the task the board gave it (queued for it) and the tasks the person pinned to it.
  const pinnedTo = new Map(!workOk ? [] : itemsOf(raw.work)
    .filter(one => one.head.get('Kind') === 'step' && ['new', 'refined'].includes(one.head.get('State')) && (one.head.get('Pinned') ?? '').trim() !== '')
    .map(one => [one.head.get('Id'), String(one.head.get('Pinned')).replace(prefix, '').trim()]))
  const queued = queue(backlog, { underWay: onNow, pinned: pinnedTo })
  // A folder belongs to the worker an open step names together with the folder's branch.
  const ownerOf = new Map(backlog.activities.flatMap(activity => activity.steps)
    .filter(step => !step.isDone && step.branch !== null && step.worker !== null)
    .map(step => [step.branch, step.worker]))

  /**
   * The game to look at for a branch: the working folder that holds the branch, and the address when the board
   * has started it. Null without a branch, or when git did not answer.
   */
  function gameOf(branch) {
    if (branch === null || folders === null) return null
    const folder = folders.find(one => one.branch === branch) ?? null
    const run = folder === null ? null : started.find(one => pathKey(one.path) === pathKey(folder.path)) ?? null
    return { branch, folder: folder?.name ?? null, path: folder?.path ?? null, url: run?.url ?? null, since: run?.startedAt ?? null }
  }

  // The pictures in the folders a step's words point to.
  const pictureLists = raw.pictureLists !== null && typeof raw.pictureLists === 'object' ? raw.pictureLists : {}
  const picturesOf = words => mentionedPaths(words, config.pictureRoots)
    .flatMap(path => (Array.isArray(pictureLists[path]) ? pictureLists[path] : []))
    .slice(0, 6)

  // Without such a step, a folder named after a worker ("features" for Features) is that worker's.
  const firstWord = name => name.toLowerCase().split(/[^a-z0-9]+/)[0]
  const owner = folder => (folder.branch === config.baseBranch ? null : ownerOf.get(folder.branch) ?? names.find(name => firstWord(name) === folder.name.toLowerCase()) ?? null)

  /**
   * B113: why a queued step is not started, the first of these that holds: a limit of the plan is full, its
   * worker is held by the limit, its condition is not met (an open step it names by id, else the condition's own
   * words: the board cannot tell whether those are met), or what its worker is doing. `lane` is null for a step
   * that names no worker on the board.
   */
  const withId = backlog.activities.flatMap(activity => activity.steps).filter(one => one.id !== null)
  const openIds = new Set(withId.filter(one => !one.isDone).map(one => one.id))
  const knownIds = new Set(withId.map(one => one.id))
  function whyNot(step, lane) {
    for (const limit of ['fiveHour', 'week']) if (limits[limit]?.level === 'full') return { reason: 'limit', limit, until: limits[limit].resetsAt }
    if (lane?.state === 'suspended') return { reason: 'suspended', worker: lane.name, until: lane.suspended.until, isBack: lane.suspended.isBack, by: lane.suspended.by, ...(['chat', 'recap'].includes(lane.suspended.kind) ? { kind: lane.suspended.kind, on: lane.suspended.on, what: lane.suspended.what ?? null, since: lane.suspended.since } : {}) }
    if (step.after !== null) {
      const ids = [...new Set(step.after.match(/\bB\d+\b/g) ?? [])]
      const open = ids.filter(id => openIds.has(id))
      // B542: the ones in review wait only for their check, and the line says so.
      const checks = workOk ? open.filter(id => valueOf(raw.work.items.get(id) ?? { head: new Map() }, 'State') === 'review') : []
      if (open.length > 0) return { reason: 'after', steps: open, ...(checks.length > 0 ? { checks } : {}) }
      if (ids.length === 0 || ids.some(id => !knownIds.has(id))) return { reason: 'after', words: step.after }
    }
    if (lane === null) return { reason: 'nobody' }
    if (lane.state === 'working') return { reason: 'busy', worker: lane.name, leftMs: lane.eta === null || lane.eta.isOver ? null : lane.eta.leftMs }
    if (lane.state === 'waiting') return { reason: 'you', worker: lane.name }
    if (lane.state === 'interrupted') return { reason: 'cut', worker: lane.name }
    // B315: its process does not run: nothing reaches it until its chat is opened.
    if (lane.state === 'off') return { reason: 'off', worker: lane.name }
    // Redesign Part 2: the board hands it out: given to a free worker, it takes it now; pinned to one, the board gives it.
    if (lane.state === 'free') return { reason: 'ready', worker: lane.name, isPinned: step.isPinned === true }
    return { reason: 'unknown', worker: lane.name }
  }

  const lanes = cards.map(lane => {
    const mine = lane.isLeftover ? [] : queued.filter(step => step.worker === lane.name)
    const withQueue = { ...lane, queue: mine.map(step => ({ id: step.id, title: step.title, text: step.text, minutes: step.minutes, after: step.after, branch: step.branch, notes: step.notes, refined: step.refined ?? null, pictures: picturesOf(allWords(step)), why: whyNot(step, lane), ...(step.isFix === true ? { isFix: true } : {}), ...(step.isPinned === true ? { isPinned: true } : {}) })) }
    return {
      ...withQueue,
      // B438, the review: the steps the store holds for it (taken, in progress, waiting on you, review), whatever its
      // card says, for the main chat's sync check.
      storeSteps: lane.isLeftover ? [] : storeStepsOf(lane.name),
      folders: lane.isLeftover ? [] : (folders ?? []).filter(folder => owner(folder) === lane.name),
      ahead: lane.isLeftover ? [] : aheadOf(withQueue, now),
    }
  })
  const live = lanes.filter(lane => !lane.isLeftover)

  const asks = (Array.isArray(raw.askTexts) ? raw.askTexts : []).map(text => parseAsk(textOr(text, ''))).filter(ask => ask !== null)
  const titles = new Map(apps.filter(chat => chat.sessionId !== null).map(chat => [chat.sessionId, chat.title]))
  // The timeline: a little of what was, and what is ahead as far as it is planned (a day at most).
  const from = hourStart(now - config.hoursBack * HOUR)

  let advisor = null
  // B275: the Advisor when it waits for the person, for their list of what waits for them.
  let advisorWaits = null
  if (advisorChat !== undefined) {
    const { state, doingNow: doing, session, appSession } = advisorCard
    const tail = raw.tails?.[advisorChat.cliSessionId] ?? null
    // Its transcript, read once: for its mode (B352) and whether a round runs (B288).
    const advisorEntries = tail === null || typeof tail.text !== 'string' ? null : parseTail(tail.text, tail.isCut === true)
    advisorWaits = advisorCard.state === 'waiting' ? { ...advisorCard, isAdvisor: true } : null
    advisor = {
      name: advisorChat.name,
      session,
      appSession,
      // It asks in its chat (the app's question form), and whether that is a slow call to the board (`card`, `boardCall`).
      isAsking: advisorCard.isAsking === true,
      boardCall: advisorCard.boardCall ?? null,
      modGone: advisorCard.modGone ?? null,
      // The model chip: the model and the effort the app's file of its chat says it runs at (`effort` below is B352's mode).
      model: advisorCard.model ?? null,
      appEffort: advisorCard.effort ?? null,
      state,
      // T13 part 3: asleep (its process ended while its last report stands), since when.
      asleep: advisorCard.asleep === true,
      asleepSince: advisorCard.asleepSince ?? null,
      sleepSince: advisorCard.sleepSince ?? null,
      doingNow: doing,
      messages: advisorEntries === null
        ? []
        : conversation(advisorEntries, { self: advisorChat.name, prefix, titles })
          // B173: a round the board's clock typed is the clock's, not the person's.
          .filter(message => !(message.from === 'you' && isClockLine(message.text)))
          // B282: a line typed on the board shows its words and the picture pasted with it apart, as in Talk to Main.
          .map(one => (one.via === 'board' ? { ...one, ...splitPicture(one.text.replace(TYPED_MARK, '').trim(), config.pictureRoots[0]) } : one)),
      // Typed on the board to the advisor and not in its chat yet.
      pending: sent.filter(message => message.to === advisorChat.name && (message.ask ?? null) === null && (message.command ?? null) === null),
      // B280: its card on the Overview: its task as its own card names it, its time, why it is held between two
      // turns, since when it is idle, whether it asks the person something, and what waits for it.
      task: advisorCard.task,
      eta: advisorCard.eta,
      between: advisorCard.between,
      idle: advisorCard.idle,
      // Pause and resume (spec 2026-10-18): when its last turn began.
      turnAt: advisorCard.turnAt ?? null,
      heldBy: advisorCard.heldBy ?? null,
      isTurnOpen: advisorCard.isTurnOpen ?? false,
      // B301: it asks with the work store's asks; also when the app says it waits (its question form).
      asksYou: advisorWaits !== null || waits.asking.has(advisorChat.name.toLowerCase()),
      // B464: the asks it has open for the person, `{ id, title }`, for its row to name what it asks.
      asking: waits.asks?.get(advisorChat.name.toLowerCase()) ?? [],
      queued: queuedFor(sent, advisorChat.name, now),
      // B288: a round runs from when it is sent, by the clock or on the person's request: while it waits to be typed;
      // while it is being typed (ten minutes at most); for two minutes after it arrived, before its turn shows; and then
      // while the Advisor is at work on the turn that began with it (an hour at most). A turn begun later is another.
      // B352: the high effort mode last asked for it, what its last answer ran on, and whether that is the mode asked.
      effort: partnerEffort({ sent, partner: advisorChat.name, entries: advisorEntries, now }),
      roundRuns: (() => {
        const last = sent.findLast(message => message.to === advisorChat.name && (message.command === 'round' || message.command === 'recheck'))
        if (last === undefined) return false
        if (last.state === 'waiting') return true
        if (last.state === 'taken') return now - (last.takenAt ?? last.at) < ROUND_TYPING_MS
        if (last.state !== 'delivered') return false
        const arrived = last.deliveredAt ?? last.at
        if (now - arrived < ROUND_SHOWS_MS) return true
        const begun = advisorEntries === null ? null : turnStart(advisorEntries, { prefix })?.at ?? null
        return state === 'working' && now - arrived < HOUR && (begun === null || begun <= arrived + ROUND_SHOWS_MS)
      })(),
    }
  }

  // B161: the person's talk with the main chat on the Overview's right side: what they typed to it, in its chat or on
  // the board, and its answers, with their times. The workers' reports, and what the board typed for itself (its
  // words to the main chat, an answer to a card), are left out; a line typed on the board shows without the board's
  // mark under it.
  let mainTalk = null
  if (main !== undefined && !main.isLeftover) {
    const lane = cards.find(one => one.isMain) ?? null
    const tail = raw.tails?.[main.cliSessionId] ?? null
    const said = tail === null || typeof tail.text !== 'string' ? [] : conversation(parseTail(tail.text, tail.isCut === true), { self: main.name, prefix, titles, limit: 400 })
    const isPersons = one => one.via !== 'board' || (TYPED_MARK.test(one.text) && !BOARD_WORDS.test(one.text))
    mainTalk = {
      name: main.name,
      state: lane?.state ?? 'unknown',
      doingNow: lane?.doingNow ?? null,
      messages: said
        .filter(one => one.from === 'chat' || (one.from === 'you' && isPersons(one)))
        // B167: a picture pasted with a line is shown from the "Picture:" line the board typed under its words.
        .map(one => (one.via === 'board' ? { ...one, ...splitPicture(one.text.replace(TYPED_MARK, '').trim(), config.pictureRoots[0]) } : one))
        .filter(one => one.text !== '' || (one.picture ?? null) !== null)
        .slice(-TALK_MESSAGES),
      // Typed here and not in its chat yet: the person's own lines, not the board's words to it.
      pending: sent.filter(message => message.to === main.name && (message.ask ?? null) === null && (message.command ?? null) === null),
    }
  }

  /**
   * A step for the person as a card like the requests of the chats. A step says what it asks of the person
   * ("Verify:", "Decide:", "Provide:", "Do:"); the answer goes to the worker it names, else to the main chat,
   * which keeps the backlog.
   */
  function stepCard(step, isClosed) {
    const to = step.worker !== null && names.includes(step.worker) ? step.worker : main?.name ?? null
    // Kept under the step's own id; a step from before the ids is kept under its words.
    const id = step.id === null ? stepId(`${step.activity}\n${step.text}`) : `backlog:${step.id}`
    // The step as it reads now, with the lines under it: an answer is about this version of it.
    const version = hashOf(`${step.text}\n${JSON.stringify(step.notes)}`)
    const { answer, earlier } = isClosed ? { answer: null, earlier: null } : answerOf(sent, id, version)
    return {
      id,
      version,
      isClosed,
      step: step.id,
      from: to,
      kind: step.asks === 'verify' || step.asks === 'do' ? step.asks : 'input',
      asks: step.asks,
      title: step.title,
      text: '',
      at: null,
      activity: step.activity,
      options: [],
      pictures: picturesOf(allWords(step)),
      // For the details of the step: its own words, its notes and the branch it names.
      words: step.text,
      notes: step.notes,
      branch: step.branch,
      run: null,
      // What to verify is in the branch the step names, else in main. A step with an address of its own is
      // about something else than the game.
      game: step.asks === 'verify' && !/https?:\/\//.test(step.text) ? gameOf(step.branch ?? config.baseBranch) : null,
      // B110: where an approval goes: the board ticks a step whose work is merged (`tick`); one whose branch is
      // still there, or of which the board cannot tell, goes to its worker (`worker`). The same for "Done" on a
      // step only the person could do. Null for what is neither.
      approval: (step.asks === 'verify' || step.asks === 'do') && !isClosed ? approvalRoute(step.branch, Array.isArray(raw.branches) ? raw.branches : null, config.baseBranch) : null,
      checks: [],
      tried: [],
      // A closed step takes no answer.
      canAnswer: to !== null && !isClosed,
      answer,
      earlier,
    }
  }

  const until = Math.max(now, ...live.flatMap(lane => lane.ahead.map(span => span.to)))

  // A restart of the app: who was cut off, who does not run, and a word to the main chat only copied. `board` says when
  // this board started and since when it had been off. Pause 2: how a pause stands is `pause` (pause.json), below.

  // B315: a word to the main chat that was only copied (no Workers mod took it: no chat ran) waits until the person
  // pasted it into the main chat. The newest such word not taken yet, unless a newer one of its kind went another way.
  const mainTail = main === undefined ? null : raw.tails?.[main.cliSessionId] ?? null
  const mainEntries = mainTail === null || typeof mainTail.text !== 'string' ? null : parseTail(mainTail.text, mainTail.isCut === true)
  const takenAt = message => (message?.state !== 'copied' ? null : isTakenBy(mainEntries, message, prefix))
  const toMain = main === undefined ? [] : sent.filter(message => message.to === main.name)
  const lastCopied = toMain.findLast(message => message.state === 'copied')
  // A copied word that no longer matters (see stillMatters) is left alone: dismissed, too old, or done another way.
  const matters = message => stillMatters(message, { entries: mainEntries, prefix, now })
  const isOpenCopy = lastCopied !== undefined && takenAt(lastCopied) === null && matters(lastCopied)
    && !toMain.some(message => message.at > lastCopied.at && message.state !== 'copied' && (message.command ?? null) === (lastCopied.command ?? null))
  // Pause and resume (spec 2026-10-18): the pause banner says how a pause stands, from pause.json.
  const pauseRecord = workOk ? raw.work.pause ?? null : null
  /** A word its chat took, after which the chat's own report says its turn ended (idle, or its session ended). */
  const endedSince = message => {
    const entry = reports instanceof Map ? reports.get(message.to) ?? null : null
    const took = message.takenAt ?? message.at
    return entry !== null && (entry.state === 'idle' || entry.state === 'ended') && Number.isFinite(entry.since) && Number.isFinite(took) && entry.since >= took
  }
  // B299: notes and reports for the person; B438: the main chat's answer to a sync check is one of them.
  const information = informationOf(raw.work, now)
  const restart = {
    main: main === undefined ? null : main.name,
    // T13 part 3: an asleep chat is neither: it resumes by itself (its resume word), or its task's line wakes it.
    // B1657 (chat 1's advice B): not a worker stopped only on a step back with it: Resume all cannot help it, the hand-over's timers do.
    interrupted: live.filter(lane => lane.state === 'interrupted' && !lane.asleep && !isBackOnly(lane.name)).map(lane => lane.name),
    // B315: with the lanes whose card was left "working" by a quit app (`off`).
    notRunning: live.filter(lane => (lane.state === 'off' || runningOf(lane.name) === false) && !lane.asleep).map(lane => lane.name),
    // The chats the main chat was lately asked to start, each with how that word fared.
    starting: [...new Map(sent
      .filter(message => message.command === 'start' && typeof message.about === 'string' && now - message.at < 10 * MIN)
      .map(message => [message.about, { chat: message.about, at: message.at, state: message.state }])).values()],
    // B315: the word to the main chat that was only copied and is not in its chat yet: what to paste, into which chat
    // (its title from the list of chats), the app's id for it, and whether it runs now.
    copied: !isOpenCopy ? null : {
      id: lastCopied.id, at: lastCopied.at, command: lastCopied.command ?? null, text: lastCopied.pasteText ?? lastCopied.text, chat: context.main.mainTitle ?? main.name,
      session: main.appSessionId ?? null, isMainRunning: runningOf(main.name),
    },
    off: Number.isFinite(board?.offSince) && Number.isFinite(board?.startedAt) && now - board.startedAt < HOUR ? { from: board.offSince, to: board.startedAt } : null,
  }

  // T8.5 (spec 2026-10-31, part 4): the one predicate per worker: on the sequence (the setting "sequence" and the Workers mod
  // 0.27.0 or newer). Since step 6 the old path is gone: a worker not on it is handed nothing.
  const withSequence = lane => ({ ...lane, onSequence: onSequence(lane, config) })
  // B986 (X140): the report the board keeps under the lane's name, whatever chat the app's list shows under that title now,
  // while it is still the lane's (ownChat.mjs `keptFor`: not when the title's chat is newer than it, nor when the chat it
  // names is shown under another name, the review of B986).
  const shownChatOf = name => found.find(chat => !chat.isLeftover && chat.name === name) ?? null
  const keptOf = lane => (lane.isLeftover || !(reports instanceof Map) ? null
    : keptFor({ name: lane.name, kept: reports.get(lane.name) ?? null, chat: shownChatOf(lane.name), chats: found }))
  const appFiles = Array.isArray(raw.appFiles) ? new Set(raw.appFiles.filter(id => typeof id === 'string')) : null
  // H1: the chat files of the account folders the board does not read, app id to the account folder's name.
  const appElsewhere = raw.appElsewhere !== null && typeof raw.appElsewhere === 'object' ? new Map(Object.entries(raw.appElsewhere).filter(([, account]) => typeof account === 'string')) : null
  // Review 2: the lane's report names an app chat that runs on a session the board does not follow (ownChat.mjs `unjoinedOf`).
  const unjoinedOfLane = lane => {
    const kept = lane.isLeftover ? null : keptOf(lane)
    if (kept === null || kept === undefined || typeof kept.app !== 'string') return null
    const others = found.filter(chat => !chat.isLeftover && chat.name !== lane.name).map(chat => chat.cliSessionId)
    return unjoinedOf({ kept, file: apps.find(chat => chat.sessionId === kept.app) ?? null, laneSessions: [lane.session], others })
  }
  // Review 3: the four side chats (the partner, its helper, the supervisor's chat, the Product owner) carry it too: their cards are built apart from the lanes.
  const sideUnjoined = lane => {
    const unjoined = lane === null || lane === undefined ? null : unjoinedOfLane({ isLeftover: false, name: lane.name, session: lane.session })
    return unjoined === null ? {} : { unjoined }
  }
  const sequenced = lanes.map(lane => withSequence({
    ...lane,
    ...(unjoinedOfLane(lane) === null ? {} : { unjoined: unjoinedOfLane(lane) }),
    // T8.5: the Workers mod its last call said (else its kept report's), for the one predicate of the hand-over (`onSequence`).
    // B986 (X140): after the board's own restart (no call heard yet) and with the lane's title on another chat of the app's
    // list, the kept report's mod still counts: the worker on the sequence keeps change 3's timers, never the old resume word.
    mod: mods?.[lane.name] ?? lane.report?.mod ?? keptOf(lane)?.mod ?? null,
    // B986 (X140): the lane's own chat, the one its kept report names (src/ownChat.mjs): every wake goes by it, never by the title.
    own: lane.isLeftover ? null : ownChatOf({ lane, kept: keptOf(lane), apps, appFiles, elsewhere: appElsewhere }),
    // B986 (the review, 7): the kept report the wake's spell is read from when the title's chat has none (wake.mjs `spellOf`),
    // so the spell does not flip between that report and none, and the woken chat's own report is heard in it.
    ownReport: lane.isLeftover || lane.report != null ? null : (({ state, since, at, run }) => ({ state, since, at, run }))(keptOf(lane) ?? {}),
    isRunning: lane.isLeftover ? null : lane.state === 'off' ? false : runningOf(lane.name),
    // B143: the newest ask to remove this worker; the main chat and a leftover have none.
    removal: lane.isLeftover || lane.isMain ? null : removalAsk(sent.findLast(message => message.command === 'remove' && message.about === lane.name), now),
    // B1619: its mark "Finish its task, then remove" for the page (its row, the counts); the hand-over reads the store's own.
    leaving: lane.isLeftover || lane.isMain || !workOk ? null : rowOf(markOf(raw.work.leaving, lane.name, prefix), raw.work.items, prefix, now),
    // B547: the clear it owes (its last report newer than its last clear), and whether its Workers mod (`mods`, the
    // version its last call said) can run the clear the board names; null when it owes none.
    // B547 (X48, X49, X61-X64): with when its conversation began, which counts as a clear its card may have lost.
    // The lazy clear (D1): with the newest `cleared` stage its Workers mod posted on its envelopes, the card as the fallback.
    // Task 4 (D6): with the clearWhy of its newest hand-over whose clear did not run (`lastWhy`), for the page's quiet mark.
    // B1598: in one place with the hand-over decided from the kept state (handover.mjs `owedOf`), which reads it anew from a fresh store,
    // outbox and the lane's `conversationAt` (when its conversation began, its transcript's start; null where unread).
    clearOwed: !workOk ? null : owedOf({ lane, items: raw.work.items, sent, prefix, afterStep: list.afterStep ?? null, conversationAt: raw.conversationAt?.[lane.session] ?? null, mod: mods?.[lane.name] ?? null }),
    conversationAt: lane.isLeftover ? null : raw.conversationAt?.[lane.session] ?? null,
    // B577: its session was stopped and words wait for it (`{ since, words }`): the app drops them until it gets input.
    stopped: stoppedOf(sent, lane),
  }))
  const gaps = gapsOf(lines, now, aliveAt)
  // T8.5: a worker on the sequence: its state now, as the one decision reads it. Nothing is decided here (no ready task and
  // no clear are offered, so only what the facts say shows); the board's refresh and the worker's turn end carry it out.
  // Signals change 3: with `asked`, when its "go on" line of this stopped spell was written (the lane's "asked to go on at HH:MM").
  // B1160 round 3, item 5: the refusal and its next check from the whole outbox (`stepWords`), before the lanes' own decisions, so a free
  // worker's words say when the board checks again (effort.mjs `probeOf`; its `dueAt` needs no lanes).
  const setsRefusedEarly = setsRefusedOf(stepWords, now) ? { nextCheckAt: probeOf({ sent: stepWords, lanes: [], now, main: null }).dueAt } : null
  const handoverOf = lane => (lane.onSequence !== true || !workOk ? null : (({ state, why, step, asked, kind, lateMs }) => ({ state, why, step, asked, ...(typeof kind === 'string' ? { kind } : {}), ...(Number.isFinite(lateMs) ? { lateMs } : {}) }))(decide({
    ...factsOf({ lane, state: { chatPrefix: prefix, readyList: null, limits, gaps, assets: assetRecords, setsRefused: setsRefusedEarly }, items: raw.work.items, pause: pauseRecord, sent, config, installed: modsLately?.installed ?? null, now, leaving: raw.work.leaving ?? null, event: { kind: 'pass' }, wakes }),
    ready: [], owed: null,
  })))
  // Signals change 7: each worker's hand-over, decided once, for the step it holds (`held`) and its lane's line below.
  const handovers = new Map(sequenced.map(lane => [lane.name, handoverOf(lane)]))
  // P1 (2026-11-09): a chat wait past its limit (config `waitOnMinutes` of the board's running time, after its off spells and the
  // person's pauses as the holder timers count: `offMsOf(gaps)`): one Late under Needs your attention, linked to the step; the step
  // stays with its holder (no give-back). `[{ chat, id, who, what, since, minutes, text }]`.
  // Read from each held step's record (not the lane, which may read unknown or off for a while); none while the person pauses, and the
  // pause's time is no waiting (`afterPause`, as the holder timers count).
  const lateWaits = !workOk || isHolding(pauseRecord) ? [] : [...raw.work.items.values()]
    .filter(item => isWaitHeld(item) && waitsOnOf(item) !== null)
    .map(item => {
      const bare = name => String(name ?? '').replace(prefix, '').trim().toLowerCase()
      const lane = sequenced.find(one => !one.isLeftover && bare(one.name) === bare(item.head.get('Owner')))
      return lane === undefined ? null : lateWaitOf({
        chat: lane.name, wait: waitsOnOf(item), stepId: item.head.get('Id'),
        runningMs: from => { const since = afterPause(pauseRecord, from); return now - since - offMsOf(gaps, now)(since) },
        limitMs: (Number.isInteger(config.waitOnMinutes) ? config.waitOnMinutes : 90) * MIN,
      })
    }).filter(one => one !== null)
  // B1307 (F40): a late wait on a side chat ("chat 1".."chat 4") goes to that chat first: one word by a hand's send (work/sideWord.mjs),
  // the person's card only once it went SIDE_ANSWER_MS of running time ago with no answer, or at once when it could not go (with why).
  // `sideWordsDue` the late side waits with no word yet: the delivering board's look says one each (server.mjs). Read from every word,
  // also long ago (`stepWords`), so a word that went stays found and is never said twice.
  const sideRunningMs = from => { const since = afterPause(pauseRecord, from); return now - since - offMsOf(gaps, now)(since) }
  // Chat 1's review: no word while a limit is full; `sideWordsClose` the words still to go whose wait ended or whose time for a hand is over.
  const limitFull = isLimitFull(limits)
  // F63: `sideFullMarks` the stamps the delivering board's look writes on the side words (`fullAt` a limit is full, on one still to go;
  // `backAt` it is back, also on one a hand took meanwhile or gave back in doubt: their hand window restarts then; `sideFullMarkOf`),
  // once each (server.mjs); none while the person pauses (as `sideWordsClose`). The words below are read as this look leaves them, so
  // the look that sees the limit back never closes a word on its old window, and a hand's claim never refuses a word just back.
  const sideFullMarks = !workOk || isHolding(pauseRecord) ? [] : stepWords
    .map(word => ({ id: word?.id, mark: sideFullMarkOf({ word, isFull: limitFull, now }) }))
    .filter(one => one.mark !== null && typeof one.id === 'string')
  const marksOf = new Map(sideFullMarks.map(one => [one.id, one.mark]))
  const sideWords = marksOf.size === 0 ? stepWords : stepWords.map(word => (marksOf.has(word?.id) ? { ...word, ...marksOf.get(word.id) } : word))
  // F53: a word closed because a limit was full is none (`sideWordOf`); `kept` the card showed then, so the next word keeps it.
  const lateSides = lateWaits.map(late => {
    const isSide = isAskedSide(late.who)
    const word = isSide ? sideWordOf(sideWords, sideKeyOf(late.id, late.wait)) : null
    const kept = isSide && sideKeptOf(sideWords, sideKeyOf(late.id, late.wait))
    return { late, word, kept, side: sideStateOf({ late, word, runningMs: sideRunningMs, isFull: limitFull, kept }) }
  })
  const sideWordsDue = lateSides.filter(one => one.side.due && one.late.id !== null).map(({ late, side }) => ({ id: late.id, who: late.who, chat: late.chat, wait: late.wait, since: late.since, overdue: side.overdue }))
  // F53 (b): `sideCardsKept` the cards shown because a limit is full that the outbox does not keep yet: the delivering board's look
  // writes each down once (server.mjs), so the card stays until the one word went, also over a restart.
  const sideCardsKept = lateSides.filter(one => one.late.id !== null && sideKeepOf(one) !== null).map(({ late }) => ({ id: late.id, who: late.who, chat: late.chat, wait: late.wait }))
  const sideWordsClose = !workOk || isHolding(pauseRecord) ? [] : sideClosesOf({
    words: sideWords, isFull: limitFull, runningMs: sideRunningMs,
    liveKeys: new Set([...raw.work.items.values()].filter(item => isWaitHeld(item) && waitsOnOf(item) !== null).map(item => sideKeyOf(item.head.get('Id'), waitsOnOf(item)))),
  })
  const lateCards = lateSides.filter(one => !one.side.hold).map(({ late, side }) => (side.note === null ? late : { ...late, note: side.note }))
  // The asset wait (2026-11-11): a request of a holder for its step past the provider's time limit for a job (work/assetWait.mjs
  // `lateAssetsOf`): one Late per request, "Codex has not delivered A224 since 10:43"; the step stays with its holder.
  const lateAssets = !workOk || isHolding(pauseRecord) || assetRecords.length === 0 ? [] : [...raw.work.items.values()]
    .filter(item => item.head.get('Kind') === 'step' && ['taken', 'in progress'].includes(item.head.get('State')))
    .flatMap(item => {
      const bare = name => String(name ?? '').replace(prefix, '').trim().toLowerCase()
      const lane = sequenced.find(one => !one.isLeftover && bare(one.name) === bare(item.head.get('Owner')))
      return lane === undefined ? [] : lateAssetsOf({ chat: lane.name, step: item, assets: assetRecords, now, jobMs: assetJobMs ?? undefined, prefix })
    })
  // Signals change 7 (B914, 2026-11-02): when the board saw each chat's own plan words change (by chat: `{ key, at }`), for
  // their age where the store's Plan does not date them; kept by the server in memory (a restart only makes them un-aged).
  const planMemory = new Map(planSeen instanceof Map ? planSeen : Object.entries(planSeen ?? {}))
  const planKept = new Map()
  const chatsHeld = sequenced.map(lane => withHeld(lane, {
    found: lane.isLeftover === true || lane.isMain === true || !workOk ? null : heldOf(raw.work.items, lane.name, prefix, { handoverStep: handovers.get(lane.name)?.step ?? null }),
    // eta-remaining: the time not worked between two moments, for when the worked time reached the estimate.
    notWorkedTo: notWorkedBetween(lines, lane.name, now, aliveAt),
    lastReported: lane.isLeftover === true || lane.isMain === true || !workOk ? null : lastReportedOf(raw.work.items, lane.name, prefix),
    briefOf, planMemory, planKept, now,
  }))
  // B1619 (chat 1's review, finding 8): a leaving worker's row says why the board has not filed its remove word yet (the same fileDue as the
  // leave pass, server.mjs `leaveNow`); a leave due and not filed for LEAVE_LATE_MS is a Late under Needs your attention.
  const leaveOf = lane => {
    const mark = !workOk || lane.isLeftover === true || lane.isMain === true ? null : markOf(raw.work.leaving, lane.name, prefix)
    if (mark === null) return null
    const file = fileDue(mark, lane, { items: raw.work.items, sent, now, startedAt: board?.startedAt ?? -Infinity, holding: isHolding(pauseRecord) || limitFull, rest: atRest(lane, now, unknownAfterMs), prefix })
    return { mark, file }
  }
  const leaves = new Map(chatsHeld.map(lane => [lane.name, leaveOf(lane)]).filter(([, one]) => one !== null))
  const chats = chatsHeld.map(lane => (leaves.has(lane.name) ? { ...lane, leaving: rowOf(leaves.get(lane.name).mark, raw.work.items, prefix, now, { file: leaves.get(lane.name).file }) } : lane))
  const lateLeaves = chats.flatMap(lane => {
    const one = leaves.get(lane.name)
    const late = one === undefined ? null : leaveLateOf(one.mark, lane, { items: raw.work.items, file: one.file, now, prefix })
    return late === null ? [] : [late]
  })
  // Pause and resume (spec 2026-10-18): what the pause banner says, from pause.json and the lanes' facts alone; with the
  // main chat (its title from the list, the app's id for it, whether it runs) for the link that opens it, and when the
  // board typed "resume" into it since the resume.
  // B1273: while the Claude app is on another account the pause is the board's own hold: one calm line, no pause facts.
  const pause = pauseRecord === null ? null : pauseRecord.state === 'away' ? { state: 'away', since: pauseRecord.since ?? null, line: AWAY_LINE, ask: pauseRecord.ask ?? null } : {
    // The review of Pause 2: a line handed to a chat and not typed yet starts a turn: no Safe while one is on its way.
    ...pauseFacts({
      assets: assetRecords,
      // B1639: the Supervisor's chat holds a pause as the Advisor's does (a turn, its question form, a helper), but only while
      // pausing: the resume and what runs after it wait for the chats that hold steps, and it is woken by nobody's resume.
      pause: pauseRecord, items: raw.work.items, lanes: [...chats.filter(lane => !lane.isLeftover), ...[advisorCard, helperLane, ownerLane, pauseRecord.state === 'pausing' ? supervisorLane : null].filter(one => one !== null)], prefix, now,
      // The person, 2026-10-28 ("adisor seems finished, why is that one still showing as running?"): a word the chat took
      // starts a turn, but once the chat says its turn ended after the take, that turn is over: no typing any more.
      pending: sent.filter(message => message.state === 'taken' && now - (message.takenAt ?? message.at) < TAKEN_SHOWN_MS && !endedSince(message)),
      held: sent.filter(message => message.isHeld === true),
      goLive: raw.goLive ?? null, unknownAfterMs,
    }),
    // `hasActed`: the main chat ran a turn since the pause's last change, or runs one now (the review of Pause 2: once its
    // process runs while resuming and it has not, the board types "resume" into it).
    main: main === undefined ? null : {
      name: main.name, title: context.main.mainTitle ?? main.name, session: main.appSessionId ?? null, isRunning: runningOf(main.name),
      // B1611: pause.mjs `hasActedSince`: not by a busy report kept from before the board's start.
      hasActed: hasActedSince(chats.find(one => one.isMain), pauseRecord.since),
    },
    typedAt: main === undefined || !Number.isFinite(pauseRecord.since) ? null
      : sent.findLast(message => message.to === main.name && message.command === 'resume' && Number.isFinite(message.at) && message.at >= pauseRecord.since)?.at ?? null,
  }
  // B300: the reconciler holds the store against the lanes (work/reconcile.mjs): the server carries out its moves and
  // lines (work/deliver.mjs), the page shows its flags. Null while the store cannot be read.
  // B301: when each step of the store went done, for the finished list and the board's own notes (finished.mjs).
  const doneAtOf = doneTimes(raw.work, prefix)
  // B356, the review: a board whose settings name no partner makes no result check, here too (B1634: `hasPartner`, by the settings,
  // never by whether its chat is in the list now; `partner` below is that chat's card, null while it is missing).
  // Partner answers (2026-10-19): the partner's card, for the asks routed to it (woken while free, handed on after 30 min).
  // F9's review: with whether its Workers mod was unloaded (no partner ask is typed to it then).
  const partner = advisorChat === undefined || advisorCard === null ? null : { name: advisorChat.name, state: advisorCard.state, isRunning: runningOf(advisorChat.name), idle: advisorCard.idle ?? null, modGone: advisorCard.modGone ?? null }
  // The guard (2026-10-21): the product plan's standards hold a task back from the hand-out.
  const plan = planState(raw.productPlanText ?? null, itemsOf(raw.work), config.productPlan)
  // Redesign Part 2 (2026-10-25): the board hands out all work: the ready list in the focus goal's order, the settings,
  // what went into the outbox (for the starts on their way), the steps the routing holds and whether a limit is full.
  // T8.5 step 6: the give itself is the hand-over's (work/handover.mjs); `handover` other than "sequence" hands out nothing.
  // B1598: what the ready list takes beside the store (readyNow.mjs), kept in the state (`readyInputs`) so the hand-over decided from the
  // kept state makes the list anew from a fresh store the same way; the routing's holds are read from the items (`readyArgsOf`).
  const readyInputs = { focus: goalMap?.focus ?? null, focusGoals: goalsUnder(goalMap, goalMap?.focus ?? null), backup: goalMap?.backup ?? null, backupGoals: goalsUnder(goalMap, goalMap?.backup ?? null), standards: plan?.standards ?? [], followUpMinutes: config.followUpMinutes, beyondFocus: config.handOutBeyondFocus === true }
  const readyArgs = readyArgsOf(readyInputs, workOk ? itemsOf(raw.work) : [], config.routing)
  // Autopilot (2026-10-31): the partner's answers count as on while it is (the Focus page's switch reads "covered by Autopilot").
  const reconciled = !workOk ? null : reconcile({
    store: config.autopilot === true ? { ...raw.work, partnerAnswers: { on: true } } : raw.work, flow: raw.work.flow, lanes: chats, now, times: { graceMs: GRACE_MS, askMs: ASK_MS, idleMs: IDLE_HOLD_MS }, prefix, hasPartner, partner,
    // The backup focus (2026-11-24): its steps go out after the focus's (readyArgs: the focus, the backup, the standards, the routing).
    ...readyArgs, sent,
    settings: { maxWorkers: config.maxWorkers, followUpMinutes: config.followUpMinutes, handOutBeyondFocus: config.handOutBeyondFocus === true, offAfterMinutes: config.offAfterMinutes, handover: config.handover ?? 'sequence' },
    limitsFull: ['fiveHour', 'week'].some(limit => limits[limit]?.level === 'full'),
    // B1279 (X205): with the wake record, the hand-out starts a worker through the one wake procedure, and only one it can wake.
    wakeable: (wakes?.record ?? null) === null ? null : wakeableOf(chats, wakes, now),
  })
  // B468: what each worker runs at for its step, and the words that have the main chat set it (none without the Workers
  // mod). Model per step: its model too, by the settings' model ids, and the usual setting between steps from the settings.
  // T8.5 step 6: no line waits for a clear or a setting here: the hand-over's envelope carries both before its line.
  // The partner and its helper are skipped: their own setting (B352, set once) is never the board's to overwrite.
  const efforts = reconciled === null ? null : effortPlan({ items: raw.work.items, lanes: chats, sent, now, main: isBridgeMissing === true ? null : main?.name ?? null, prefix, skip: [advisorChat?.name, helperChat?.name, ownerChat?.name], ...runSettings(config), refused: setsRefusedOf(stepWords, now), known: stepWords })
  // T8.5: a worker on the sequence is set by its envelope's `set`, at its hand-over: no word of the old plan for it.
  // B1207 (X26 back): except a held step's setting that changed after its hand-over (`changed`): no envelope comes for it any more.
  if (efforts) efforts.words = planWordsFor(efforts.words, chats)
  // T7.5 (the person, 2026-10-28: "do B"): the Supervisor's chat is held at its own setting (`supervisorModel`, `supervisorEffort`:
  // Sonnet, low), by the same word and the same half-hour dedupe as a worker's: the plan above skips it, so its word is added.
  // Signals change 6 (B915, Addendum 7): while it judges incidents (a judge word in flight, or an incident waiting for one:
  // work/judgeWord.mjs), at its judging effort (`supervisorJudgeEffort`, medium); its sweeps stay at its own (low).
  const judging = workOk && supervisorLane !== null && supervisorLane !== undefined && isJudging({ items: raw.work.items, outbox: sent, to: supervisorLane.name, now })
  const supervisorWants = judging ? { ...supervisorSetting(config), effort: EFFORTS.includes(config.supervisorJudgeEffort) ? config.supervisorJudgeEffort : 'medium' } : supervisorSetting(config)
  const supervisorWord = efforts === null ? null : supervisorEffortWord({ lane: supervisorLane, setting: supervisorWants, models: runSettings(config).models, sent, now, main: isBridgeMissing === true ? null : main?.name ?? null, prefix })
  // B1160 review 5, 7, 11: no set word to the hands while the app refuses them (effort.mjs `setsRefusedOf`), the Supervisor's and the owner's neither.
  const setsRefused = setsRefusedOf(stepWords, now)
  if (supervisorWord !== null && !setsRefused) efforts.words.push(supervisorWord)
  // The Product owner (2026-10-31): held at Opus, medium by code, by the same word and dedupe as the Supervisor's (src/talkPartner.mjs).
  const ownerWord = efforts === null ? null : supervisorEffortWord({ lane: ownerLane, setting: OWNER_SETTING, models: runSettings(config).models, sent, now, main: isBridgeMissing === true ? null : main?.name ?? null, prefix, who: OWNER_LABEL })
  if (ownerWord !== null && !setsRefused) efforts.words.push(ownerWord)
  // B1160 (verifier 3, chat 1's probe): while the refusal stands, once a day one set word that changes nothing; its hand's answer settles it.
  const probe = efforts === null ? { dueAt: null, word: null } : probeOf({ sent: stepWords, lanes: chats, now, main: isBridgeMissing === true ? null : main?.name ?? null, ...runSettings(config) })
  if (probe.word !== null) efforts.words.push(probe.word)
  // B570: a chat on an older Workers mod is restarted between its steps (work/modRollout.mjs): the words that ask its
  // restarter (the main chat; the partner for the main chat). T8.5 step 6: no worker: it restarts by its envelope.
  const side = (lane, name) => (lane === null || lane === undefined ? null : { ...lane, name, isRunning: lane.state === 'off' ? false : runningOf(name) })
  const rollout = efforts === null ? null : rolloutPlan({
    mods: modsLately, items: raw.work.items, sent, now, prefix,
    // T8.5: a worker on the sequence restarts by its envelope (`restart`), not by the rollout's words.
    chats: chatsByRole({ chats: chats.filter(lane => lane.onSequence !== true), advisor: side(advisorCard, advisorChat?.name), advisorHelper: side(helperLane, helperLane?.name), supervisorChat: side(supervisorLane, supervisorLane?.name), productOwner: side(ownerLane, ownerLane?.name) }),
    main: isBridgeMissing === true ? null : main?.name ?? null, partner: isBridgeMissing === true ? null : advisorChat?.name ?? null,
  })
  // Signals change 2 (the brief of 2026-10-31): every chat's ONE status, from one pure function (chatStatus.mjs), display only: `state`,
  // `isRunning`, `asleep`, `report` and `handover` stay as the decisions read them; nothing here is read back by one.
  const isPersonPause = pause?.state === 'pausing'
  const plainOwner = owner => String(owner ?? '').replace(prefix, '').trim().toLowerCase()
  /** The id of the held ask of the lane's own that sits under the step it is on, or null (a held ask under another step it holds does not count). */
  const heldAskOfLane = lane => {
    if (lane.isMain === true || !workOk) return null
    const step = holdingOf(raw.work.items, lane.name, prefix)
    if (step === undefined) return null
    return itemsOf(raw.work).find(one => isHeld(one) && one.head.get('Of') === step.head.get('Id') && plainOwner(one.head.get('Owner')) === lane.name.toLowerCase())?.head.get('Id') ?? null
  }
  const statusFor = (lane, { handover = null, modRun = null } = {}) => {
    if (lane.isLeftover === true) return { status: null, why: null, since: null, reportAt: null, age: null }
    // The moved card keeps `cleared.at` after a clear (register.tsx): a new conversation that has not reported reads Restarting.
    const cleared = lane.compaction?.lastCleared?.at ?? (lane.compaction?.kind === 'cleared' ? lane.compaction.at : null)
    const isUnsaved = isPersonPause && (pause.unsaved ?? []).some(one => one?.chat === lane.name && ((lane.task?.stepId ?? null) === null || one.id === lane.task.stepId))
    // B1612: what the pause's card says of its background work (pause.mjs `backgroundKindOf`), or null.
    const pausedBackground = (isPersonPause ? pause.chats ?? [] : []).find(one => one.name === lane.name)?.background ?? null
    // The lazy clear (R3, D6): the clear stage of its envelope in flight, for the Handing pill's why.
    const clearing = handover?.state === 'handing' ? clearingOf(envelopesOf(sent, lane.name, prefix)) : null
    // Rule 15: a worker whose step (the one the holder timers go by, handover.mjs `holdingOf`) has an ask of its own held for the person's
    // words waits for its own re-check: quiet, never "Stopped".
    const heldAsk = heldAskOfLane(lane)
    const input = { lane: heldAsk === null ? lane : { ...lane, heldAsk }, handover, modRun, clearedAt: Number.isFinite(cleared) ? cleared : null, isPersonPause, isUnsaved, pausedBackground, clearing, now, unknownAfterMs }
    const shown = statusOf(input)
    // B1653 (chat 1's review c): a compacting lane also carries the status beneath it (statusOf without the Compacting rule): the page's
    // remove warning, lane window and "Goes on" time go by it (board.js `statusBeneath`).
    return shown.status === STATUSES.COMPACTING ? { ...shown, statusBeneath: statusOf({ ...input, isCompactingShown: false }).status } : shown
  }
  const oldAsks = new Set((reconciled?.flags ?? []).filter(flag => flag.kind === 'old ask').map(flag => `work:${flag.id}`))
  const flagsOf = name => (reconciled?.flags ?? []).filter(flag => flag.chat === name && LANE_FLAGS.includes(flag.kind)).map(({ kind, id, text, button }) => ({ kind, id, text, button }))
  // 2026-10-31 (B689): with the workers' cards, so the Focus page names a worker only where its card shows the step.
  // Work blocks (2026-10-31): with the goal recaps, whose rounds the person sent start a new round of the goal's work.
  // T20.1 (the person, 2026-11-04: "These numbers are all over the place and non consistent"): the store's steps by id, the steps a check
  // is open on, and the worker whose card shows a step: what says whether a row of a recap is being reworked (src/recapRound.mjs).
  const itemsById = new Map(itemsOf(raw.work).map(one => [one.head.get('Id'), one]))
  const checksOpen = openChecksOf(itemsById)
  const workerOfStep = id => workerOn(id, itemsById, chats, prefix)
  // B878 (X116): where each step a goal's recap shows stands with the person (src/recaps.mjs), for what a step in review waits for.
  // T20.1: a part a step of which (or a fix in its chains) is under way is being reworked: it waits for no verdict (`rework`).
  // P7 (one status per step): every step's one status, from the hand-out's ready list (its `ready` and its `held` with their whys),
  // the review's and the Advisor's own functions and the outbox (src/stepStatus.mjs). Every view reads it; the page works out none.
  const statusCtx = { items: itemsById, held: reconciled?.ready?.held ?? null, ready: reconciled?.ready?.ready ?? null, outbox: stepWords, now, workerOf: workerOfStep, openChecks: checksOpen, prefix, assets: assetRecords, golive: raw.goliveLine ?? null, awakeMs: raw.lineAwake ? awakeMsOf(raw.lineAwake) : null }
  const recapWaits = recapWaitsOf(raw.recaps, (recap, part, waiting) => reworkOf(part.steps, itemsById, { openChecks: checksOpen, workerOf: workerOfStep, now, statusOf: item => stepStatusOf(item, statusCtx), waiting }))
  const stepStatus = workOk ? stepStatusesOf(itemsById, { ...statusCtx, recaps: recapWaits }) : {}
  const statusOfItem = item => stepStatus[item.head.get('Id')] ?? stepStatusOf(item, { ...statusCtx, recaps: recapWaits })
  const focus = focusState(goalMap, itemsOf(raw.work), brainstorms.threads, prefix, advisorChat?.name ?? null, now, chats, recapWaits, raw.recaps ?? null, { autopilot: config.autopilot === true, partnerLane: advisorCard ?? null, statusOf: statusOfItem })
  // The chats on the board by name, for a store's owner (with or without the list's prefix).
  const chatNames = [...names, ...[advisorChat, helperChat, ownerChat].filter(one => one !== undefined).map(one => one.name)]
  // Autopilot (2026-10-31): each asking chat's role, as the work API names them, for where an ask goes (src/work/autopilot.mjs).
  const plainOf = name => {
    const words = String(name ?? '').trim()
    return (prefix !== '' && words.toLowerCase().startsWith(prefix.toLowerCase()) ? words.slice(prefix.length) : words).trim().toLowerCase()
  }
  const roleOfChat = owner => {
    const named = plainOf(owner)
    const is = chat => chat !== undefined && plainOf(chat.name) === named
    return is(main) ? 'main' : is(advisorChat) ? 'advisor' : is(helperChat) ? 'helper' : is(ownerChat) ? 'owner' : is(supervisorChat) ? 'supervisor' : names.some(name => plainOf(name) === named) ? 'worker' : null
  }
  // Partner answers, the review's findings: the asks with the partner now, and its answers of the last 7 days that the
  // Focus page's note does not show, each with its Undo. The person, 2026-10-26: each with where it stands (`stand`:
  // in the partner's queue, or the partner is on it: its word was taken, or its task, while it works, names the ask).
  const partnerWorks = advisorCard?.state === 'working'
  // A word the partner took stays taken: while it does not work, the item reads "took it", never "on it".
  const withPartner = !workOk ? [] : withPartnerOf(raw.work, { names: chatNames, prefix, outbox: sent, task: partnerWorks ? advisorCard.task ?? null : null, isWorking: partnerWorks })
  // The backlog as the page shows it, and the refines the board asked of the Advisor that it has not written yet.
  const overviewed = overview(backlog, { underWay: onNow })
  // T9.4 (the person, 2026-10-26: refines and incidents the Advisor took must not get lost): a refine word it took stays in its
  // list until the block is written or the step leaves new, not for half an hour only (the supervisor asks it again meanwhile).
  const refinesOpen = overviewed.flatMap(activity => activity.steps).flatMap(step => {
    const ask = refineAsk(step, sent, now, Infinity, newestSent)
    const word = ask?.isOpen === true ? newestSent.get(step.id) : undefined
    const item = raw.work?.items?.get(step.id)
    return word !== undefined && (item === undefined || holdsRefine(valueOf(item, 'State'), word)) ? [{ id: step.id, title: titleOf(step.id) ?? step.title, word }] : []
  })
  // 2026-10-26: all the Advisor's waiting work (the questions it answers first, refines), each with where it stands, and the
  // item it is on: the newest board word it took whose item is still open (while it works).
  const advisorWork = !workOk || advisorChat === undefined ? { waiting: [], on: null }
    : advisorWorkOf({ items: raw.work.items, outbox: sent, task: partnerWorks ? advisorCard.task ?? null : null, isWorking: partnerWorks, questions: withPartner, refines: refinesOpen })
  // 2026-10-28 (the person: "B774 is waiting for B774 which is also confusing"): the item it is on stands in no list of what waits for
  // it; "Next for it" is the whole queue in pick-up order: its waiting work and the board's other open words (the steps to refine
  // next are added by the server, which keeps the refine gate).
  const advisorOn = partnerWorks ? advisorWork.on : null
  const advisorNext = advisorChat === undefined ? []
    : advisorNextOf({ waiting: advisorWork.waiting, on: advisorOn, words: sent.filter(message => message.to === advisorChat.name && isOpenWord(message, now)), items: workOk ? raw.work.items : new Map(), task: partnerWorks ? advisorCard.task ?? null : null, isWorking: partnerWorks })
  // The Product owner (2026-10-31): the talk words that wait for it, in pick-up order (as the Advisor's "Next for it": a
  // brainstorm's row names its thread), and the one it is on while it works: the newest word it took in the last hour.
  const ownerWorks = ownerLane?.state === 'working'
  const ownerWords = ownerChat === undefined ? [] : sent.filter(message => message.to === ownerChat.name && isOpenWord(message, now))
  const ownerNext = ownerChat === undefined ? [] : advisorNextOf({ words: ownerWords, items: workOk ? raw.work.items : new Map(), task: null, isWorking: ownerWorks })
  const ownerOn = !ownerWorks ? null : (() => {
    const took = sent.filter(message => message.to === ownerChat.name && (message.state === 'taken' || message.state === 'delivered') && now - (message.takenAt ?? message.deliveredAt ?? message.at) < HOUR)
      .reduce((best, message) => (best === undefined || (message.takenAt ?? message.deliveredAt ?? message.at) > (best.takenAt ?? best.deliveredAt ?? best.at) ? message : best), undefined)
    if (took === undefined) return null
    const thread = (brainstorms.threads ?? []).find(one => one.path === took.about)
    const id = /^[BQIXG]\d+$/.test(String(took.about ?? '')) ? took.about : null
    return { kind: took.command ?? 'message', id, title: thread?.title ?? String(took.text ?? '').split('\n')[0].replace(/\s+/g, ' ').trim().slice(0, 100), since: took.takenAt ?? took.deliveredAt ?? took.at, ...(thread === undefined ? {} : { thread: thread.path }) }
  })()

  // T9.1.1 (the person, 2026-10-27): where the result check of a step in review stands is where its Quality Assurance task
  // stands: queued since (the board made it; the worker it was given to), or the worker on it since.
  const checkStands = new Map()
  if (workOk) {
    const workerName = nameFinder(chatNames, prefix)
    // 2026-10-31 (B689): a QA task in progress is "being checked" by its worker only while a card shows it (or the step it
    // checks); otherwise its worker holds it while on another task: kind 'held', its worker named as the one that took it.
    const cardShows = id => chats.some(lane => lane.isLeftover !== true && cardStepOf(lane) === id)
    for (const step of raw.work.items.values()) {
      if (valueOf(step, 'Kind') !== 'step' || valueOf(step, 'State') !== 'review') continue
      const qa = openQaTaskOf(raw.work.items, valueOf(step, 'Id'))
      const stand = qa === null ? null : qaStandOf(qa)
      if (stand === null) continue
      const kind = stand.kind === 'working' && !cardShows(stand.qa) && !cardShows(valueOf(step, 'Id')) ? 'held' : stand.kind
      checkStands.set(valueOf(step, 'Id'), { ...stand, kind, who: stand.who === null ? null : workerName(stand.who) })
    }
  }

  // B300: each with the reconciler's flags on it.
  // B468: and with what it runs at for its step (`effortRun`, effort.mjs), or null; model per step: its model too.
  // An opus step that waits for its worker to run on Opus says so on the lane (`waitsFor`).
  // Signals change 2: and with its one status (`status`, `why`, `since`, `reportAt`, `age`).
  // B1643: each worker's run of the PC's test queue, from the board's kept read (the option `testQueue`, `{ runs, at }`, server.mjs: read on
  // a timer of its own, never in a build), matched by the step it holds and the one that step checks (testQueue.mjs `workerRunsOf`). Display only.
  const testRead = testQueue !== null && typeof testQueue === 'object' && Array.isArray(testQueue.runs) && Number.isFinite(testQueue.at) ? testQueue : null
  const testRuns = testRead === null || !workOk ? new Map() : workerRunsOf(chats.filter(lane => lane.isLeftover !== true && lane.isMain !== true).map(lane => {
    const step = holdingOf(raw.work.items, lane.name, prefix)
    return { name: lane.name, ids: step === undefined ? [] : [step.head.get('Id'), step.head.get('Checks')] }
  }), testRead.runs)
  /** B1643: the test status a worker's row shows in place of its own (chatStatus.mjs `testStatusOf`), or nothing. */
  const testStatusFor = (lane, shown) => {
    const found = testRuns.get(lane.name) ?? null
    const test = found === null ? null : testStatusOf({ shown, lane, test: { ...found, at: testRead.at }, isTurn: runsTurn(lane), isPersonPause, now })
    return test === null ? {} : { testStatus: test }
  }
  const shownChats = chats.map(lane => {
    const run = efforts?.runs.get(lane.name) ?? null
    const waits = run?.waitsFor == null ? [] : [{ kind: 'model', id: run.step, text: run.waitsFor.text, button: null }]
    // T8.5: where its hand-over stands (handing, offered, held with its why, "did not answer"), a quiet line on the lane.
    const handover = handovers.get(lane.name) ?? null
    const said = handover === null ? null : laneWords(handover)
    const told = said === null ? [] : [{ kind: 'handover', id: handover.step, text: said, button: null }]
    // Signals change 3: a step the board gave back from it, until its next task ("did not resume B12, given back HH:MM"):
    // attention for an hour, quiet after (the give-back's History line, the store's move).
    const back = lane.isLeftover === true || !workOk ? [] : givenBackFrom(raw.work.items, lane.name, prefix)
      .map(one => ({ kind: now - one.at < HOUR ? 'given back' : 'given back old', id: one.id, text: `did not resume ${one.id}, given back ${hourMinute(one.at)}`, button: null }))
    const modRun = lane.onSequence === true ? null : rollout?.runs.get(lane.name) ?? null
    // The asset-stop rerun (2026-11-11, A245): a background-only lane whose asset requests are all final, for over 30 running minutes.
    const backgroundNoNews = backgroundNoNewsOf({
      lane, assets: assetRecords, prefix,
      steps: (lane.storeSteps ?? []).filter(one => ['taken', 'in progress'].includes(one.state)).map(one => raw.work?.items?.get(one.id)).filter(one => one !== undefined),
      runningMs: from => { const since = afterPause(pauseRecord, from); return now - since - offMsOf(gaps, now)(since) },
    })
    const told2 = backgroundNoNews === null ? lane : { ...lane, backgroundNoNews }
    const shown = statusFor(told2, { handover, modRun })
    return { ...told2, flags: [...flagsOf(lane.name), ...waits, ...told, ...back], effortRun: run, modRun, handover, heldAsk: heldAskOfLane(lane), ...shown, ...(lane.isLeftover === true ? {} : testStatusFor(told2, shown)) }
  })
  // Autopilot (2026-10-31): the open asks routed to the main chat or to a goal's recap (the recap card counts the second).
  // B1270 (F34): `inRecap` marks one whose step a row of the goal's recap names, waiting for its verdict: it is judged there, so its
  // window keeps no answer form.
  const recapRowSteps = new Set((recapWaits ?? []).filter(one => one?.verdict === null && typeof one.step === 'string').map(one => one.step))
  const routedAway = !workOk ? [] : routedAwayOf(raw.work, { names: chatNames, prefix }).map(one => (recapRowSteps.has(one.of) ? { ...one, inRecap: true } : one))
  // 2026-11-01: the open asks that stand with the person, for the recap card (src/recapCard.mjs).
  const standingNow = standingAsksOf(new Map(itemsOf(raw.work).map(one => [one.head.get('Id'), one])), { autopilot: config.autopilot === true, now })
  // T17.1: the focus goal's recap while its next round is being made (src/recapCard.mjs `recapMakingOf`).
  const recapMaking = focus === null ? null : recapMakingOf({ goal: focus.id, recap: raw.goalRecap ?? null, items: itemsById })
  // T20.1: the focus goal's recap round as ONE reading (src/recapRound.mjs): the rows the person can judge, the rows being reworked, the
  // kept looks (Autopilot on only): the popup, the cards, the Needs count and the work blocks' chips all take their numbers from it.
  const recapRound = focus === null ? null : recapRoundOf({ goal: focus.id, goalRecap: raw.goalRecap ?? null, recaps: raw.recaps ?? [], items: itemsById, openChecks: checksOpen, workerOf: workerOfStep, now, routed: config.autopilot === true ? routedAway : [], statusOf: statusOfItem })
  // The review of 2026-11-04: a block with a row ready to judge, or a kept look or do, of its steps waits for the person's verdict in the recap,
  // whatever its own state: `toJudge` how many, `recapAt` where its chip opens (the recap at the first ready row, else at the first look's row).
  for (const part of recapRound === null ? [] : focus.parts) {
    const ids = new Set((part.steps ?? []).map(one => one.id))
    const rows = recapRound.ready.filter(row => (row.steps ?? []).some(id => ids.has(id)))
    const looks = recapRound.looks.filter(look => ids.has(look.step))
    if (rows.length + looks.length === 0) continue
    part.toJudge = rows.length + looks.length
    part.recapAt = rows.length > 0 ? { path: recapRound.path, key: rows[0].key } : recapRound.path !== null ? { path: recapRound.path, key: looks[0].key } : { ask: looks[0].ask }
  }
  /** P7, the review: a backlog row's Refine part group (`refineGroup`) and its stop (`refineStopped`), from `stepWords` and its status. */
  const viewRefine = (step, item) => {
    if (step.id === null) return { refineGroup: refineStateOf({ refined: step.refined }), refineStopped: null }
    const plain = refineStateOf({ refined: step.refined })
    const where = refineStateOf({ refined: step.refined, refineAsk: refineAsk(step, stepWords, now, undefined, newestWords) })
    const stop = where === 'none' || where === 'answered' ? refineStop({ ...step, item }, stepWords) : null
    return { refineGroup: refineGroupOf(stepStatus[step.id] ?? null, stop === null ? where : 'stopped', plain), refineStopped: stop }
  }
  const built = {
    readAt: now,
    // Signals change 7: when the board saw each worker's own plan words change, for the server to hand back at the next read.
    planSeen: Object.fromEntries(planKept),
    recapWaits,
    // P3: the go-live line as the board read it (data/golive-line.json; null on a board that runs none), for the rule line-lost.
    goliveLine: raw.goliveLine ?? null,
    // Part B: the line's record of sleeps (data), for the go waits the supervisor's view shows in awake time (goliveLine.mjs awakeMsOf); null is wall time.
    lineAwake: raw.lineAwake ?? null,
    // The asset wait (2026-11-11): the requests as read, trimmed to what the waits need (work/assetWait.mjs), for the hand-over's facts.
    assets: assetRecords.filter(one => ['waiting', 'running'].includes(one.state) || (Number.isFinite(one.times?.ended) && now - one.times.ended < HOUR))
      .map(one => ({ id: one.id, who: one.who ?? null, of: one.of ?? null, provider: one.provider ?? null, mode: one.mode ?? 'auto', state: one.state ?? null, why: one.why ?? '', limit: one.limit ?? null, text: typeof one.text === 'string' ? one.text.slice(0, 200) : '', times: { asked: one.times?.asked ?? null, started: one.times?.started ?? null, ended: one.times?.ended ?? null } })),
    // The person's "Yes, clear them" (2026-11-04): where every row of the recaps stands, for the work API (src/recaps.mjs).
    recapRows: recapVerdictsOf(raw.recaps),
    // Clear after each step: the sessions the chats went on from, while the app still names them (read on to their ends).
    movedFrom: found.filter(chat => !chat.isLeftover && movedBack.has(chat.cliSessionId)).map(chat => ({ session: movedBack.get(chat.cliSessionId), name: chat.name })),
    spendingSubjects: found.filter(chat => !chat.isLeftover).map(chat => ({ session: chat.cliSessionId, appSession: chat.appSessionId, name: chat.name, model: chat.model, effort: chat.effort, role: chat.isMain ? 'main' : isAdvisor(chat) ? 'advisor' : isHelper(chat) ? 'helper' : isSupervisor(chat) ? 'supervisor' : isOwner(chat) ? 'owner' : 'worker' })),
    routing: { mode: config.routing?.ok === false ? 'invalid' : config.routing?.policy?.mode ?? 'off', problem: config.routing?.why ?? null, readiness: enforcementReadiness(null) },
    refreshSeconds: config.refreshSeconds,
    estimateOldMs: config.estimateOldMinutes * MIN,
    maxMessageChars: config.maxMessageChars,
    // Signals change 2: one number per status (the Working count is the busy count).
    counts: countsOf(shownChats),
    // B155: the steps finished last, newest first, with when (and from where the board knows it) and who. B301: the
    // store says when a step went done, not a chat's report.
    finished: finishedList(backlog, { stored: doneAtOf, seen: finishedSeen ?? {}, prefix }),
    // B185: how long finished tasks really took, per area and lately, and per step its estimate and working time.
    taskTimes: taskTimesOf(taskTimes),
    // Stability numbers (2026-11-05, task 4): the three daily numbers and the finish line; absent on a board that keeps none.
    ...(stability === null ? {} : { stability }),
    // B113: the 5-hour limit and the week, each with how old its figure is; a window nothing is known of is null.
    limits,
    // B640: the readings any chat gave, kept by the server for the next read; B1725: by account, with the app's samples
    // (limits.mjs `keptReadings`).
    limitReadings: keptLimitReadings({ readings, samples, stops: appStops, seen: seenAccount, now, weekStopAt: config.weekStopAt, fiveHourStopAt: config.fiveHourStopAt }),
    chats: shownChats,
    // B300: the reconciler's lines on top (a broken file, an id twice, a state the flow does not know), and what the
    // server carries out; empty and null while the store cannot be read.
    // T8.5 step 6: and, on a board whose setting `handover` is not "sequence", the one line that says the hand-over is off.
    workFlags: [...(reconciled?.flags ?? []).filter(flag => flag.kind === 'broken' || flag.kind === 'handover off').map(flag => flag.text),
      // Model per step: settings that name the model ids otherwise than both, each "claude-...": the effort alone.
      ...(typeof config.modelsProblem === 'string' ? [`Settings: ${config.modelsProblem}.`] : [])],
    // B1160: whether the app refuses the board's set calls, and when the board next checks (the row and the health line say it).
    setsRefused: efforts === null || !setsRefused ? null : { nextCheckAt: probe.dueAt },
    reconciled: reconciled === null ? null : { moves: reconciled.moves, deliveries: reconciled.deliveries, efforts: efforts.words, notes: reconciled.notes ?? [], partnerAsks: reconciled.partnerAsks ?? [], escalations: reconciled.escalations ?? [], restarts: rollout?.words ?? [], restFree: reconciled.restFree ?? [], handedBack: reconciled.handedBack ?? [], start: reconciled.start ?? null, retired: reconciled.retired ?? [], stranded: reconciled.stranded ?? [], handOutHeld: reconciled.handOutHeld === true,
      // B1279 (X205): the outbox sweep closes a waiting start word of the hand-out once the wake procedure starts workers; the notice
      // keeps "could not wake ...; open its chat" for a worker the hand-out passed over while ready work waits.
      startsByWake: reconciled.startsByWake === true, passedOver: reconciled.passedOver ?? [], replacement: reconciled.replacement ?? null, nobody: reconciled.nobody ?? [] },
    // B570: what each chat on an older Workers mod waits for, by name (the partner, its helper, the supervisor too).
    modRuns: Object.fromEntries(rollout?.runs ?? []),
    // Partner answers (2026-10-19): whether the partner answers detail questions first (the Focus page's switch); null
    // without a store.
    partnerAnswers: !workOk ? null : raw.work.partnerAnswers ?? { on: true },
    // Queued steps that name no worker on the board (the page's strip until it shows the ready list).
    unassigned: queued.filter(step => step.worker === null || !names.includes(step.worker)).map(step => ({ ...step, why: whyNot(step, null) })),
    // Redesign Part 2: the ready list for a worker, in the board's order (fix, focus goal, the rest, each by id), each
    // with its title and whom it is kept for (pinned, or a follow-up), and what holds the refined ones that wait; null
    // without a store.
    // B1598: what the ready list was made of beside the store (readyNow.mjs), for the hand-over decided from the kept state; null without a store.
    readyInputs: reconciled === null ? null : readyInputs,
    readyList: reconciled === null ? null : {
      ready: reconciled.ready.ready.map(one => ({ ...one, title: titleOf(one.id) ?? one.id })),
      held: reconciled.ready.held.map(one => ({ ...one, title: titleOf(one.id) ?? one.id })),
    },
    // B83: the newest ask to stop each worker's task, open while on its way and for a while after it arrived, so the
    // page asks once. (B301: a queued step is moved or taken out through the work API at once.)
    changeAsks: {
      stop: Object.fromEntries(lanes.filter(lane => !lane.isLeftover && !lane.isMain).map(lane => [lane.name, removalAsk(sent.findLast(message => message.command === 'stop' && message.about === lane.name), now)]).filter(([, ask]) => ask !== null)),
      // B438: the newest "Out of sync?" check of each worker and of the board, with the main chat's answer (a note).
      sync: syncChecks(sent, information, [...lanes.filter(lane => !lane.isLeftover && !lane.isMain).map(lane => lane.name), SYNC_BOARD], now, main === undefined ? null : main.name),
    },
    // Focus 4: the partner's cards marked, for the group "From your partner".
    forYou: markPartner([
      ...needsOf(asks, lanes, sent, gameOf, now, config.baseBranch, { advisor: advisorCard, advisorWaits, helper: helperLane, waits, idle: (reconciled?.flags ?? []).filter(flag => flag.kind === 'idle hold'), late: [...lateCards, ...lateAssets, ...lateLeaves], held: !workOk ? [] : heldAsksOf(raw.work, { names: chatNames, prefix }) }),
      // B299: the store's asks, answered through POST /api/work.
      // B300: a blocking ask that waited longer than the ask time stands first (`isOld`).
      // Autopilot (2026-10-31): only what is routed to the person, while it is on (src/work/autopilot.mjs).
      ...storeNeeds(raw.work, { now, names: chatNames, prefix, answerOf: (id, to = null) => answerOf(sent, id, null, to), autopilot: config.autopilot === true, roleOf: roleOfChat, focusGoal: goalMap?.focus ?? null, focusHasDemo: (focus?.demo ?? null) !== null, recapSteps: recapWaits })
        .map(need => (oldAsks.has(need.id) ? { ...need, isOld: true } : need)),
    ].sort((a, b) => Number(b.isOld === true) - Number(a.isOld === true) || (b.at ?? 0) - (a.at ?? 0)), [config.advisor ?? null, helperChat?.name ?? null, ownerChat?.name ?? null], prefix),
    // B299: notes and reports for the person.
    information,
    withPartner,
    partnerDecided: !workOk ? [] : partnerDecidedOf(raw.work, { now, shownNote: focus?.note?.id ?? null, names, prefix }),
    // B360: the recaps of finished work, and where they show: "now" in Needs your attention, "daily" in the daily note.
    // 2026-11-01: "daily" while Autopilot is on, else "now" (src/boardSettings.mjs `recapsShowOf`; "Bother me" is gone).
    recaps: recapsOf(raw.work, now),
    recapsShow: recapsShowOf(config),
    // Autopilot (2026-10-31): whether it is on, and how many asks were decided for the person today (the quiet line on top
    // of Needs your attention); the asks it routed to the main chat or to a goal's recap (their window, "For your recap").
    autopilot: { on: config.autopilot === true, decidedToday: !workOk ? 0 : decidedTodayOf(raw.work, now) },
    routedAway,
    // 2026-11-01 (the person: "where do i see this recap"): the focus goal's recap card, or null while no part of its recap waits for their verdict.
    // T17.1 (the coordinator's ruling): while the goal's round is being made the card is the quiet one (`recapMaking`), never a count of verdicts.
    recapCard: focus === null ? null : recapCardOf({
      making: recapMaking,
      goal: focus.id, recapPath: raw.goalRecap?.goal === focus.id ? raw.goalRecap.path : null, rows: recapRound.rows.map(row => ({ ...row, path: recapRound.path })), looks: recapRound.looks,
      pictures: raw.goalRecap?.goal === focus.id ? raw.goalRecap.pictures : {},
      steps: new Map([...itemsById].filter(([, one]) => one.head.get('Kind') === 'step')), blocks: focus.parts,
      standing: standingNow, openChecks: checksOpen, asked: config.autopilot === true ? routedAway.filter(one => one.route === 'recap' && (one.goal === focus.id || one.of === null)) : [],
    }),
    // T20.1: the focus goal's recap round for the popup (the rows being reworked with their step and worker, the kept looks) and the one count.
    recapRound: recapRound === null ? null : {
      goal: recapRound.goal, path: recapRound.path, round: recapRound.round, making: recapRound.making, toJudge: recapRound.toJudge,
      ready: recapRound.ready.length, reworking: recapRound.reworking.map(row => ({ key: row.key, title: row.title, rework: row.rework })),
      rework: recapRound.rework, looks: recapRound.looks,
    },
    // T17.1 (the person: "the new recap, after round 1 is not finetuned to my feedback"): the focus goal's recap while its next round is being
    // made, `{ goal, path, round, done, total, doneSteps }`, or null. It asks no verdict: the page draws a quiet card and counts nothing.
    recapMaking,
    // 2026-11-05: rows sent back in an earlier round whose new try is in, no next round asked for (src/recapCard.mjs `recapWaitingOf`).
    recapWaiting: focus === null ? null : recapWaitingOf({ goal: focus.id, recap: raw.goalRecap ?? null, items: itemsById, openChecks: checksOpen, now }),
    // B296, B301: the work store: its folder, how many items, its problems, and why it cannot be read (`why`).
    store: shown.store,
    // B298: the person's words per chat, filed as instructions (work/lists.mjs).
    instructions: instructionsOf(raw.work, now),
    // The whole backlog by activity, for the Coordinate tab. A step for the person opens its card (`needId`).
    backlog: overviewed.map(activity => ({
      ...activity,
      steps: activity.steps.map(step => {
        // B233: whether the Advisor was asked to refine it and has not written that round yet.
        const asked = refineAsk(step, sent, now, undefined, newestSent)
        const read = itemOfStep(raw.work, step.key)
        // Model per step: its model only where the settings name the model ids.
        const item = read === null || hasModels ? read : { ...read, model: null }
        const where = refineStateOf({ refined: step.refined, refineAsk: asked })
        // B312: the board's own rounds reached their cap without a new answer since: it stopped on this step.
        const stop = step.id !== null && (where === 'none' || where === 'answered') ? refineStop({ ...step, item }, sent) : null
        return {
          ...step,
          pictures: picturesOf(allWords(step)),
          needId: step.status !== 'you' ? null : step.id === null ? stepId(`${activity.name}\n${step.text}`) : `backlog:${step.id}`,
          refineAsk: asked,
          // B285, B286: where its refine stands; B312: `stopped` when the board stopped on it (`refineStop`).
          refineState: stop === null ? where : 'stopped',
          refineStop: stop,
          // P7, the review: the Refine part's group and the Advisor card's stop read the same words as the one status (every word,
          // timed as outboxNow times them: `stepWords`), and the status itself (src/stepStatus.mjs `refineGroupOf`): the live B1030
          // said "refine stopped after 3 rounds" while `refineState` (outboxNow, the refine gate's own reading) said answered.
          ...viewRefine(step, item),
          // B301: when the store moved it to done, or null.
          doneAt: step.id === null ? null : doneAtOf.get(step.id)?.at ?? null,
          // B296: where it stands in the flow (flow.json), for the strip in its window.
          flow: flowOfStep(raw.work, step.key),
          // B543: what it waits for while in review ("waits for its fix B<n>"), or null; B656: a fix the ready list holds, with why.
          reviewWait: reviewWaitOfStep(raw.work, step.key, reconciled?.ready?.held ?? null, now, recapWaits),
          // 2026-10-26, T9.1.1: a step in review that waits for its result check says where its QA task stands (queued since,
          // or the worker on it since: `{ kind, since, qa, who }`), or null.
          reviewStand: step.id === null ? null : checkStands.get(step.id) ?? null,
          // B299: the step as the store holds it, for its window.
          item,
          // P7: its one status (src/stepStatus.mjs), which the backlog, the Goals rows, the Advisor card and its window show.
          stepStatus: step.id === null ? null : stepStatus[step.id] ?? null,
        }
      }),
    })),
    // The open steps in the backlog that end in @you.
    backlogForYou: forYou(backlog).map(step => stepCard(step, false)),
    // The ticked ones: closed. The page shows them only when the person asks for them.
    backlogClosed: closedForYou(backlog).map(step => stepCard(step, true)),
    // The game as it is on main, which the person can always open; with when main last changed.
    mainGame: (() => {
      const game = gameOf(config.baseBranch)
      const folder = game === null || game.path === null ? null : folders.find(one => one.branch === config.baseBranch)
      return folder === null ? null : { ...game, lastCommitAt: folder.lastCommitAt ?? null, commit: folder.lastCommit ?? null }
    })(),
    // Folders no worker is named for, and whether git answered at all.
    otherFolders: (folders ?? []).filter(folder => folder.branch !== config.baseBranch && owner(folder) === null),
    // B194: the branch the project's work is merged into.
    baseBranch: config.baseBranch,
    hasFolders: folders !== null,
    day: { from, to: now, until, end: hourEnd(Math.min(Math.max(until, now + config.hoursAhead * HOUR), now + 24 * HOUR)) },
    // What the history kept from before the board stopped showing a prompt's words is not shown either.
    today: today(lines.map(line => (line.source === 'prompt' || line.source === 'handover' ? { ...line, task: null } : line)), { from, to: now, names })
      .map((lane, index) => ({ ...lane, ahead: live[index].ahead })),
    // B710: when the board did not run, from the history's gap lines (all of it): the quiet-time rules leave it out.
    gaps,
    // B736: when the board heard no chat though chats ran (the age rules leave it out), the one that lasts now, and the
    // work calls it answered after the chat's Workers mod gave up (the rules board-deaf and board-slow).
    deaf,
    deafNow,
    // 2026-11-13: and the popup asks about the board's own tools (open or withdrawn), each one late call (work/lists.mjs `boardCallPopups`).
    lateCalls: [...(Array.isArray(hearing?.lateCalls) ? hearing.lateCalls : []), ...(raw.work === null || raw.work === undefined ? [] : boardCallPopups(raw.work))],
    // B1891: the late calls held in their chats' own processes (hearing.mjs), never counted: a popup ask for one is its chat's, not the board's.
    heldCalls: Array.isArray(hearing?.heldCalls) ? hearing.heldCalls : [],
    // B934 (X93): the board's newest stalls (stalls.mjs), which the rule board-slow cites.
    stalls: Array.isArray(stalls) ? stalls : [],
    // board-fast-answer (B1030 way A): the day's work-call figures (src/workCalls.mjs `today`), for the Supervisor's health line.
    workCalls: workCalls !== null && typeof workCalls === 'object' ? workCalls : null,
    restart,
    // Review 4: a step in review is named with what it waits on only where the board knows it (reviewWaitOf's kind).
    pause: pause === null ? null : pause.state === 'away' ? pause : withReviewWaits(pause, raw.work.items, reconciled?.ready?.held ?? null, now, recapWaits),
    // B1273: which Claude account the app is on and the board's (src/appAccount.mjs `accountPicture`), null where not read.
    account: raw.account ?? null,
    // B1307 (F40): the late side waits the board asks their side chat about (server.mjs says the word).
    sideWordsDue,
    sideWordsClose,
    sideCardsKept,
    // F63: the full/back stamps on the side words still to go (server.mjs writes each once).
    sideFullMarks,
    limitFull,
    // B124: the main chat (null when the list has none), the name and folder a new project makes it with, how many
    // workers there are, and the newest ask for workers.
    workers: (() => {
      // B152: a worker that was removed is no worker any more, also while its lane still says so.
      const workerChats = found.filter(chat => !chat.isLeftover && !chat.isMain && !isSide(chat) && chat.removedAt === null)
      return {
        main: main === undefined ? null : main.name,
        mainTitle: context.main.mainTitle,
        project: config.project,
        // B131, B137: what an empty board looks for and where, when it finds it missing.
        lookFor: lookingFor({ list, prefix, config, chats: found.filter(chat => !chat.isLeftover).length }),
        // B213: no Workers mod takes the board's words: the page says what that means.
        withoutMod: isBridgeMissing === true,
        count: workerChats.length,
        ask: spawnAsk(sent.findLast(message => message.command === 'spawn'), workerChats, now),
      }
    })(),
    // Signals change 2: each side chat carries its one status too (`statusFor`), from its card, its running and its mod rollout.
    // B1634: whether the settings name a partner; `advisor` is its chat's card, null also while the chat is missing.
    hasPartner,
    advisor: advisor === null ? null : { ...advisor, ...sideUnjoined(advisor), ownReport: spellReportOf(advisorCard, keptOf({ isLeftover: false, name: advisor.name })), offSince: advisorCard.offSince ?? null, ...statusFor({ ...advisorCard, isRunning: runningOf(advisor.name) }, { modRun: rollout?.runs.get(advisor.name) ?? null }), isRunning: runningOf(advisor.name), waiting: leaveOut(advisorWork.waiting, advisorOn), next: advisorNext, on: advisorOn },
    // B424: the partner's helper, on its own card under the Advisor's: how it stands, its task and its time.
    advisorHelper: helperLane === null ? null : {
      ...sideUnjoined(helperLane),
      name: helperLane.name,
      // F27: its kept report and its off time, for its wake spell (wake.mjs spellOf): never the spell 0 of a lane the board knows nothing of.
      ownReport: spellReportOf(helperLane, keptOf({ isLeftover: false, name: helperLane.name })), offSince: helperLane.offSince ?? null,
      session: helperLane.session,
      appSession: helperLane.appSession,
      isAsking: helperLane.isAsking === true,
      boardCall: helperLane.boardCall ?? null,
      modGone: helperLane.modGone ?? null,
      // The model chip: what the app's file of its chat says it runs at.
      model: helperLane.model ?? null,
      effort: helperLane.effort ?? null,
      state: helperLane.state,
      doingNow: helperLane.doingNow,
      task: helperLane.task,
      eta: helperLane.eta,
      between: helperLane.between,
      idle: helperLane.idle,
      suspended: helperLane.suspended,
      asksYou: helperLane.state === 'waiting' || waits.asking.has(helperLane.name.toLowerCase()),
      isRunning: helperLane.state === 'off' ? false : runningOf(helperLane.name),
      ...statusFor({ ...helperLane, isRunning: helperLane.state === 'off' ? false : runningOf(helperLane.name) }, { modRun: rollout?.runs.get(helperLane.name) ?? null }),
      // T13 part 3: asleep, since when.
      asleep: helperLane.asleep === true,
      asleepSince: helperLane.asleepSince ?? null,
      sleepSince: helperLane.sleepSince ?? null,
      // B546: when its transcript was last written, so the supervisor tells a helper the app's restart stopped.
      writtenAt: raw.tails?.[helperLane.session]?.modifiedAt ?? null,
    },
    // The supervisor (spec 2026-10-24): the chat that sweeps (the list's "supervisor"): how it stands, for its sweeps.
    supervisorChat: supervisorLane === null ? null : {
      ...sideUnjoined(supervisorLane),
      name: supervisorLane.name,
      // F27: its kept report and its off time, for its wake spell (wake.mjs spellOf): never the spell 0 of a lane the board knows nothing of.
      ownReport: spellReportOf(supervisorLane, keptOf({ isLeftover: false, name: supervisorLane.name })), offSince: supervisorLane.offSince ?? null,
      session: supervisorLane.session,
      appSession: supervisorLane.appSession,
      isAsking: supervisorLane.isAsking === true,
      boardCall: supervisorLane.boardCall ?? null,
      modGone: supervisorLane.modGone ?? null,
      model: supervisorLane.model ?? null,
      effort: supervisorLane.effort ?? null,
      // T7.5: the setting the board holds it at (`supervisorModel`, `supervisorEffort`) and whether its file shows it.
      setting: supervisorRun({ lane: supervisorLane, setting: supervisorWants, models: runSettings(config).models }),
      state: supervisorLane.state,
      // B570: since when it is idle, for a chat on an older Workers mod (oldMods.mjs).
      idle: supervisorLane.idle ?? null,
      compaction: supervisorLane.compaction ?? null,
      isRunning: supervisorLane.state === 'off' ? false : runningOf(supervisorLane.name),
      ...statusFor({ ...supervisorLane, isRunning: supervisorLane.state === 'off' ? false : runningOf(supervisorLane.name) }, { modRun: rollout?.runs.get(supervisorLane.name) ?? null }),
      // T13 part 3: asleep, since when.
      asleep: supervisorLane.asleep === true,
      asleepSince: supervisorLane.asleepSince ?? null,
      sleepSince: supervisorLane.sleepSince ?? null,
    },
    // The supervisor: the name the list gives the chat that sweeps, also while no chat of that name is open.
    supervisorName: typeof list.supervisor === 'string' ? list.supervisor : null,
    // The Product owner (2026-10-31, roles/product-owner.md): the chat the list names "owner", shown under the Advisor's card:
    // how it stands, what it is on and what waits for it, and the setting the board holds it at (Opus, medium).
    productOwner: ownerLane === null ? null : {
      ...sideUnjoined(ownerLane),
      name: ownerLane.name,
      // F27: its kept report and its off time, for its wake spell (wake.mjs spellOf): never the spell 0 of a lane the board knows nothing of.
      ownReport: spellReportOf(ownerLane, keptOf({ isLeftover: false, name: ownerLane.name })), offSince: ownerLane.offSince ?? null,
      session: ownerLane.session,
      appSession: ownerLane.appSession,
      isAsking: ownerLane.isAsking === true,
      boardCall: ownerLane.boardCall ?? null,
      modGone: ownerLane.modGone ?? null,
      model: ownerLane.model ?? null,
      effort: ownerLane.effort ?? null,
      setting: supervisorRun({ lane: ownerLane, setting: OWNER_SETTING, models: runSettings(config).models }),
      state: ownerLane.state,
      doingNow: ownerLane.doingNow,
      task: ownerLane.task,
      eta: ownerLane.eta,
      between: ownerLane.between,
      idle: ownerLane.idle ?? null,
      turnAt: ownerLane.turnAt ?? null,
      suspended: ownerLane.suspended,
      compaction: ownerLane.compaction ?? null,
      isRunning: ownerLane.state === 'off' ? false : runningOf(ownerLane.name),
      ...statusFor({ ...ownerLane, isRunning: ownerLane.state === 'off' ? false : runningOf(ownerLane.name) }, { modRun: rollout?.runs.get(ownerLane.name) ?? null }),
      asleep: ownerLane.asleep === true,
      asleepSince: ownerLane.asleepSince ?? null,
      sleepSince: ownerLane.sleepSince ?? null,
      writtenAt: raw.tails?.[ownerLane.session]?.modifiedAt ?? null,
      on: ownerOn,
      next: ownerNext,
    },
    // The name the list gives the Product owner, also while no chat of that name is open (its routine starts it).
    ownerName: typeof list.owner === 'string' ? list.owner : null,
    // B212: no Workers mod has asked this board for its words since it started: what is sent is copied for the person
    // to paste instead (null on a board that does not deliver). `chatPrefix` makes a chat's name its title.
    bridge: isBridgeMissing === null ? null : { isMissing: isBridgeMissing },
    chatPrefix: prefix,
    // Fix 0.31.0: every report the board holds (data/reports.json), by the chat's name, for the outbox's net (outboxSweep.mjs
    // `reportOf`, `vanishedChatWords`): the Advisor, its helper, the Supervisor and the Product owner are no lane, and a lane's own report
    // is the session-checked one. Null where the board keeps none (the sweep then says nothing of any chat's absence).
    reported: reports instanceof Map ? Object.fromEntries([...reports].map(([name, one]) => [name, { state: one.state, since: one.since, ...(Number.isFinite(one.turn) ? { turn: one.turn } : {}), session: one.session ?? null }])) : null,
    // B547: "clear" when the list of chats has a worker cleared after each reported step (src/clearOwed.mjs), else null.
    afterStep: list.afterStep ?? null,
    // B546: when the Claude app last started (B315), or null: the supervisor's helper rule reads it.
    appStartedAt,
    // B161: the talk with the main chat; null without a main chat.
    mainTalk: mainTalk === null ? null : { ...mainTalk, isRunning: runningOf(mainTalk.name) },
    // B173: the game plan (config.gamePlan in the game's repository), and the Advisor's open suggestions: the open
    // steps of the backlog's group for them, with their "Why:", "Cost:" and "Unblocks:" lines.
    advice: typeof raw.adviceText === 'string' && raw.adviceText.trim() !== '' ? raw.adviceText : null,
    gamePlan: config.gamePlan,
    // Plan (2026-10-19): the product plan's eight answers with their state, and the partner's open ask on each open
    // one, for the Plan part on top of the Focus page; null without the page.
    plan: withPlanWork(plan, sent, raw.productPlanAt ?? null, now),
    // 2026-10-24: the empty Vision tab's wait for the partner after Start; null once the plan's page is there.
    planStart: plan === null ? planStarting(sent, now) : null,
    // B193: the project's own picture folder, where the board keeps the pictures it is given.
    pictures: config.pictureRoots[0],
    suggestions: backlog.activities
      .filter(activity => activity.name.trim().toLowerCase() === config.advisorSuggestions.toLowerCase())
      .flatMap(activity => activity.steps.filter(step => !step.isDone))
      .map(step => ({ id: step.id, title: step.title, notes: noteSections(step.notes) })),
    // When the advice was written: the page says how old it is.
    adviceAt: Number.isFinite(raw.adviceAt) ? raw.adviceAt : null,
    // B195: the way to the next milestone, counted against the backlog as it stands; with the person's answer to the
    // Advisor's recommendation once given (one that did not arrive does not count). Since B260 it is read from the
    // goal map (src/milestone.mjs milestoneFromGoals). Null without a goal map or a milestone of the plan in it.
    milestone: (() => {
      const way = goalMap === null ? null : milestoneFromGoals(goalMap, backlog)
      if (way === null) return null
      const rec = way.recommendation
      if (rec === null) return way
      const said = sent.findLast(message => message.command === 'recommend' && message.about === rec.id && message.state !== 'failed' && message.state !== 'expired')
      // Phasing out the main chat (2026-10-28): a yes the board carried out itself (to no chat) names the step it wrote or left.
      const byBoard = said !== undefined && said.to === null ? { byBoard: true, step: said.step ?? null } : {}
      return { ...way, recommendation: { ...rec, answer: said === undefined ? null : { answer: said.answer, at: said.at, state: said.state, ...byBoard } } }
    })(),
    // B255: the goal map (config.goals in the project, spec 2026-10-15), each node with its counters against the
    // backlog as it stands, and the problems the file has. Null without a file; `goalsFile` says where it is looked for.
    goals: (() => {
      if (goalMap === null) return null
      const counts = goalCounts(goalMap, backlog)
      // B289: with the open steps no goal names.
      return { file: config.goals, roots: goalMap.roots, problems: goalMap.problems, nodes: goalMap.nodes.map(one => ({ ...one, counts: counts.get(one.id) ?? null, asks: one.asks.map(ask => ({ ...ask, step: workOk ? stepMadeFrom(raw.work.items, one.id, ask.id) : null })) })), unlinked: unlinkedSteps(goalMap, backlog, config.advisorSuggestions) }
    })(),
    goalsFile: config.goals,
    // B985: the fixes a goal's open Rebuild ask holds (the refine gate types no word for them).
    rebuildHolds: workOk && goalMap !== null ? rebuildHoldsOf(goalMap.nodes, raw.work.items) : {},
    // B258: every ask under a goal of the map, and an answer the person has not read yet as a need under "Needs your
    // attention" (Done marks it read); the folder of the Advisor's long answers, where their More lines point.
    goalAsks: goalMap === null ? [] : goalAskList(goalMap),
    goalAskNeeds: goalMap === null ? [] : goalAskNeeds(goalMap),
    goalAsksFolder: config.goalAsks,
    // B259: the brainstorms, and what they wait for from the person: a question to answer, a proposal to create.
    brainstorms,
    brainstormNeeds: brainstormNeeds(brainstorms.threads),
    // Focus 1 (spec 2026-10-18): the focus goal for the Focus part, and the parts the tab's bar shows.
    // The review of Focus 3: the partner by the chat the board shows for it, the one the work API gives the role advisor.
    focus,
    // The backup focus (2026-11-24): the goal after the focus, for its card on the Focus part.
    backup: backupState(goalMap, itemsOf(raw.work)),
    // P7: every step's one status by id (src/stepStatus.mjs `stepStatusOf`): the page draws these words and works out none.
    stepStatus,
    advisorParts: config.advisorParts,
    // T9.3 part 1: whether each kind of asset's provider can work now, as the board last checked (src/providers); the
    // Design tab's part "Asset providers" draws it.
    providers: (Array.isArray(providers) ? providers : []).map(({ kind, provider, mode, ok, why }) => ({ kind, provider, mode, ok, why })),
  }
  // P7: the focus goal has work and none can be handed out while a worker is free for 10 running minutes: the Overview's quiet line
  // (the same words the Supervisor's rule none-ready sends Main and the partner; never the person's).
  // The review: causes someone has are left out (`skip`): a fix a rebuild ask holds (the refine gate skips it, goalGuard.mjs) and a
  // step in the refine gate's line (src/refineGate.mjs `refineQueue`, from its kept first look: it asks the Advisor in turn).
  // B1691: also a step that the Advisor has (`withAdvisor`): its round was only just written (the gate keeps it out of its line for
  // 5 minutes), or its refine word is open.
  const skip = new Map()
  if (workOk) {
    for (const [id, hold] of Object.entries(built.rebuildHolds ?? {})) if ((hold?.ask ?? null) !== null) skip.set(id, `the person's pick on ${hold.ask} holds it (rebuild)`)
    const look = firstLook(refineKept, built)
    for (const one of look === null ? [] : refineQueue(built, stepWords, look, now)) if (!skip.has(one.step.id)) skip.set(one.step.id, `in the refine gate's line (${one.why})`)
    for (const { id, why } of look === null ? [] : withAdvisor(built, look, now)) if (!skip.has(id)) skip.set(id, why)
  }
  built.noWork = !workOk ? null : noneReadyOf({
    items: itemsById, focus: goalMap?.focus ?? null, goals: goalMap?.nodes ?? [], ready: reconciled?.ready?.ready ?? null, held: reconciled?.ready?.held ?? null,
    lanes: built.chats ?? [], pause: pauseRecord, gaps, now, prefix, restFree: reconciled?.restFree ?? [], stuck: new Set(reconciled?.handedBack ?? []), leaving: workOk ? raw.work.leaving ?? null : null,
    statuses: stepStatus, skip, seen: noWorkSeen,
  })
  // P7, the review: the none-ready episode, for the server to hand back at the next read (as planSeen): it begins when the signal
  // does and holds while it stands, whichever worker is free longest; it ends only when the signal is gone (a read without the
  // store keeps it as it was).
  built.noWorkSeen = !workOk ? noWorkSeen : built.noWork === null ? null : { since: built.noWork.episodeSince, free: built.noWork.freeFrom }
  // The Product owner (2026-10-31): who the person talks with now, the owner or else the partner (src/talkPartner.mjs).
  return { ...withWakes(built, { wakes, sent, pauseRecord, items: workOk ? raw.work.items : null, prefix, now, assets: assetRecords }), talkPartner: talkPartnerOf(built) }
}

/**
 * Signals change 4, B908 (E): the wake record on the page. `wakes` the server's facts (`{ record, senderClaims, canLaunch }`,
 * src/wake.mjs), or null (the demo, a board that only shows): then nothing of it. Each board chat gets `wake` (how its wake
 * stands, `wakeOf` for a chat that needs one), and a lane's flags its words first ("waking · message sent 11:06 by Advisor",
 * quiet; "could not wake: ...", attention). `wakeNotice` the ONE attention line (decision 6, `noticeOf`), in place of
 * nobodyRuns, wakeFailed and the opener's note; `wakes` the record's newest spell per chat (the whole record is the file's).
 */
function withWakes(built, { wakes, sent, pauseRecord, items, prefix, now, assets = [] }) {
  const record = wakes?.record ?? null
  if (record === null) return { ...built, wakeNotice: null, wakes: {} }
  const senderClaims = wakes.senderClaims === true
  // F59 review 4: whether a hand that may send claims (the hands' own claim; `senderClaims` counts the courier too while no hand runs). A
  // chat nothing needs a wake for reads its wake by it (no courier word is made for it), and so does "nobody answers".
  const handsClaim = typeof wakes.handsClaim === 'boolean' ? wakes.handsClaim : senderClaims
  // F59 re-check a: whether no hand at all answers now (a hand in one long round is no hand gone), for "nobody answers" and its rule.
  const noHands = typeof wakes.noHands === 'boolean' ? wakes.noHands : !handsClaim
  const main = (built.chats ?? []).find(lane => lane.isMain && !lane.isLeftover)?.name ?? ''
  const lanes = [...(built.chats ?? []).filter(lane => !lane.isLeftover), ...[built.advisor, built.advisorHelper, built.supervisorChat, built.productOwner].filter(Boolean)]
  const resumeList = pauseRecord?.state === 'resuming' && items !== null ? pauseAnswer({ pause: pauseRecord, items, lanes, prefix, chat: main, role: 'main', assets }).resumeList : []
  const needs = wakeNeeds(built, sent, { resumeList, canLaunch: wakes.canLaunch === true })
  const byChat = new Map(needs.map(need => [need.chat, need]))
  // The review of 2026-11-02 (3): the wake of every chat that does not run, from its own spell and paths, need or not, so
  // "could not wake X" stands for the whole spell (a take-back ends the need; a cut-off chat turns off "woken"). A chat
  // without a need and without a try in its spell has nothing to say.
  // B1279 (X205): a worker the hand-out passed over (it cannot be woken now) while ready work waits: the wake is needed, so its
  // "could not wake ...; open its chat" stays the attention line, also with no try in its spell (no id: the board cannot reach it).
  const passedOver = new Set(built.reconciled?.passedOver ?? [])
  const targetOf = lane => {
    const need = byChat.get(lane.name)
    if (need !== undefined) return { ...need, need: true }
    if (lane.isRunning !== false) return null
    if (passedOver.has(lane.name)) return { chat: lane.name, spell: spellOf(lane), paths: pathsOf(lane, wakes.canLaunch === true), cannot: cannotWakeWhy(lane), need: true }
    const target = { chat: lane.name, spell: spellOf(lane), paths: pathsOf(lane, wakes.canLaunch === true), cannot: cannotWakeWhy(lane), need: false }
    const kept = wakeStatusOf(record, lane.name, target.spell)
    return kept.spell === target.spell && kept.attempts.length > 0 ? target : null
  }
  const targets = []
  // Start-up check, MUST 1: a chat that reports again after its last failed attempt has nothing to say ("could not wake" is stale).
  // Review 2: and a chat whose report names an app chat that runs on a session the board does not follow, active after the failure: the wake
  // went to a turn nobody on the board hears, so its "could not wake" is not the news: it must re-join (the check says so).
  const hasRunSince = (lane, target) => ranSince(record, lane.name, target.spell, lane.report ?? lane.ownReport ?? null, now)
    || (lane.unjoined != null && (failedAtOf(record, lane.name, target.spell) ?? -Infinity) < lane.unjoined.at)
  const wakeOfLane = lane => {
    const target = targetOf(lane)
    if (target !== null && !hasRunSince(lane, target)) {
      targets.push(target)
      return { ...wakeOf(record, target, { senderClaims: target.need === true ? senderClaims : handsClaim }), need: target.need, spell: target.spell }
    }
    return { ...wakeStatusOf(record, lane.name, spellOf(lane)), final: false, need: false, shown: false }
  }
  const withWake = lane => {
    if (lane === null || lane === undefined || lane.isLeftover === true) return lane
    const wake = wakeOfLane(lane)
    const words = wake.shown === false ? null : wakeWords(wake, hourMinute)
    const flag = words === null ? [] : [{ kind: words.tone === 'attention' ? 'wake failed' : 'wake', id: null, text: words.text, button: null }]
    const spell = wake.spell ?? spellOf(lane)
    return { ...lane, wake: { state: wake.state, final: wake.final === true, need: wake.need === true, spell, path: wake.path, at: wake.at, by: wake.by, why: wake.why, wokeAt: wake.wokeAt ?? null, attempts: wake.attempts ?? [], words }, ...(Array.isArray(lane.flags) ? { flags: [...flag, ...lane.flags] } : {}) }
  }
  const chats = (built.chats ?? []).map(withWake)
  const roles = Object.fromEntries(['advisor', 'advisorHelper', 'supervisorChat', 'productOwner'].map(key => [key, built[key] == null ? built[key] : withWake(built[key])]))
  const nobody = nobodyRunsSpell(built, sent)
  return {
    ...built, chats, ...roles,
    // P5: the kept reports the lanes read (the same `lane.report` the hasRunSince above reads), so the notice itself leaves out a chat that ran since its failed wake.
    wakeNotice: withReplacement(noticeOf(record, targets, now, ms => sinceClock(ms, now), { senderClaims, handsClaim, noHands, nobody, nothingWaits: new Set(lanes.filter(lane => nothingWaitsFor(lane, { outbox: sent, isPaused: isHolding(pauseRecord), owed: owedChatsOf(items, { main, partner: built.advisor?.name ?? null }) })).map(lane => lane.name)), reports: Object.fromEntries(lanes.map(lane => [lane.name, lane.report ?? lane.ownReport ?? null])) }), built.reconciled?.replacement ?? null, ms => sinceClock(ms, now)),
    wakes: newestSpells(record),
    // The review of 2026-11-02 (7): the board-wide spell now (nobody runs since), for the rule nobody-answers-wakes.
    wakeBoardSince: nobody?.since ?? null,
    // F59 review 4, re-check a: and whether no hand at all answers now (no board-wide launch goes while no hand runs and the courier calls).
    wakeNoHands: noHands,
    // P2.1: when the courier last called (the record's courierAt), for the rule wake-nothing-runs.
    wakeCourierAt: Number.isFinite(wakes.courierAt) ? wakes.courierAt : null,
  }
}

// lightstate:start
/**
 * Light state (2026-10-31, the person: "my board stopped working why"): `/api/state` was 7.6 MB on every refresh, six of
 * it the finished steps' windows, and at Low CPU mode the page stayed blank for a minute. A finished step (done or
 * dropped) goes to the page as a light row: what its lists, filters, Completed by day, the goal parts and the timeline
 * read without opening it. Its window reads the full row from `GET /api/step` (`fullStepOf`). Open, refined, queued and
 * in-progress steps go as they are, and so does a finished step an open ask names (the cards draw its three lines from it).
 */
/** The fields of a step's row that a light row keeps as they are, always: what the lists show of a finished step. */
export const LIGHT_FIELDS = ['key', 'id', 'title', 'status', 'worker', 'branch', 'doneAt']
/**
 * The fields it keeps only when they say something (not null, not false): a fix's chip, a refine word still open (the
 * Advisor's card), what a step in review waits for. The rest of a row (its time, its after, its asks, its card, its refine's
 * stand) the lists read of open steps only.
 */
const LIGHT_WHEN_SET = ['isFix', 'refineAsk', 'reviewWait', 'reviewStand']
/** How long the goal part's line of a step is, as the page cuts it. */
const LIGHT_LINE = 140

/** Whether a row of the state's backlog goes light: a finished step (its key is its id, or "<activity>:<place>" for an old line without one). */
const isLightRow = step => step?.status === 'done' && typeof step.key === 'string' && step.key !== ''

/**
 * A finished step's light row: `LIGHT_FIELDS`, and from its item what the lists read of it (`goal`, `state` (done or
 * dropped), `owner` where it is not its `worker`, and `line`: the goal part's line, its Summary's first line or else its
 * first point to build). `rev` changes whenever its full row does, so the page reads it anew; `light` says the window must
 * read it first.
 */
export function lightRow(step) {
  const row = {}
  for (const field of LIGHT_FIELDS) row[field] = step[field] ?? null
  for (const field of LIGHT_WHEN_SET) if (step[field] !== null && step[field] !== undefined && step[field] !== false) row[field] = step[field]
  const item = step.item ?? null
  const owner = item?.owner ?? null
  const line = String(item?.summary?.[0] ?? item?.what?.[0] ?? '').replace(/\s+/g, ' ').trim()
  return {
    ...row,
    goal: item?.goal ?? null,
    state: step.flow?.state ?? item?.state ?? null,
    ...(owner === null || owner === row.worker ? {} : { owner }),
    ...(line === '' ? {} : { line: line.length > LIGHT_LINE ? `${line.slice(0, LIGHT_LINE - 1)}…` : line }),
    light: true,
    rev: createHash('sha1').update(JSON.stringify(step)).digest('hex').slice(0, 16),
  }
}

/** The ids of the steps an ask of the state names (`of`): their rows go whole, so the asks' cards keep their three lines. */
function askedSteps(state) {
  const lists = [state.forYou, state.backlogForYou, state.backlogClosed, state.withPartner, state.recaps]
  return new Set(lists.flatMap(list => (Array.isArray(list) ? list : [])).map(need => need?.of).filter(id => typeof id === 'string'))
}

/** The light backlog made of a backlog, kept by the backlog it was made of and the asked steps (a state is built every 2 s, sent at each page's refresh). */
const lightKept = new WeakMap()

/** The light backlog of `backlog` for the asked steps `asked` (their rows go whole). */
const lightOf = (backlog, asked) => backlog.map(activity => (!Array.isArray(activity?.steps) ? activity
  : { ...activity, steps: activity.steps.map(step => (isLightRow(step) && !asked.has(step.key) ? lightRow(step) : step)) }))

/**
 * Review lens 1: whether a made light backlog was made of `backlog` (its activities and their steps the same in number, each open row
 * the very row of the backlog), so a state whose backlog was replaced never takes another's light rows.
 */
const madeOf = (light, backlog) => Array.isArray(light) && light.length === backlog.length && light.every((activity, at) => {
  const full = backlog[at]
  if (!Array.isArray(activity?.steps) || !Array.isArray(full?.steps)) return activity === full
  return activity.steps.length === full.steps.length && activity.steps.every((row, index) => row === full.steps[index] || row?.light === true)
})

/**
 * B1579 (X93): the light backlog of a state as `lightState` makes it, `{ sign, backlog }` (`sign` the asked steps it was made for),
 * made where the state is built (src/stateBuild.mjs, in the state thread), so /api/state hashes no finished step on the loop. Its
 * open steps are the very rows of `state.backlog`, so the state's copy back carries them once. null for a state without a backlog.
 */
export function lightBacklogOf(state) {
  if (state === null || typeof state !== 'object' || !Array.isArray(state.backlog)) return null
  const asked = askedSteps(state)
  return { sign: [...asked].sort().join(' '), backlog: lightOf(state.backlog, asked) }
}

/**
 * The state as `/api/state` sends it: each finished step of `backlog` a light row (`lightRow`), but the ones an ask
 * names; the rest of the state as it is. A state without a backlog is given back as it is. B1579: the light backlog the build
 * made (`lightBacklog`, `lightBacklogOf`) is taken when it was made for the same asked steps; else (the fallback's state, an ask
 * the page's state adds) it is made here, as before. `lightBacklog` itself never goes to the page.
 */
export function lightState(state) {
  if (state === null || typeof state !== 'object') return state
  const { lightBacklog: made = null, ...rest } = state
  if (!Array.isArray(rest.backlog)) return made === null ? state : rest
  const asked = askedSteps(rest)
  const sign = [...asked].sort().join(' ')
  const kept = lightKept.get(rest.backlog)
  if (kept !== undefined && kept.sign === sign) return { ...rest, backlog: kept.backlog }
  const backlog = made !== null && made.sign === sign && madeOf(made.backlog, rest.backlog) ? made.backlog : lightOf(rest.backlog, asked)
  lightKept.set(rest.backlog, { sign, backlog })
  return { ...rest, backlog }
}

/**
 * One step's full row of the state's backlog by its key (its id, as B12; "<activity>:<place>" for an old line without
 * one), as the state had it before it went light; null for a key it does not hold.
 */
export function fullStepOf(state, key) {
  if (typeof key !== 'string' || key === '') return null
  for (const activity of Array.isArray(state?.backlog) ? state.backlog : []) {
    const found = (Array.isArray(activity?.steps) ? activity.steps : []).find(step => step?.key === key)
    if (found !== undefined) return found
  }
  return null
}
// lightstate:end
