// B297: the actions of the `work` tool and of the board's page on the work store (spec 2026-10-17, section 5). Every
// action is one request; the server validates it against the flow (flow.json) and writes the file, with one History
// line per change. Only the server writes the store: the chats call the tool (POST /api/bridge/work), the page calls
// POST /api/work, and the server's own writers call `workApi` with `as: 'server'` or `as: 'person'`.
//
// B301: the store is required. A store folder that is not there or cannot be read is refused with 503 and the one line
// the board shows on top for it (read.mjs, `storeFault`); nothing is read from or written to the backlog file instead.

import { copyFile, stat } from 'node:fs/promises'
import { basename, isAbsolute, join, relative } from 'node:path'

import { ASSET_ID, assetFolder, changeAsset, listAssets, newAsset, readAsset } from '../assets.mjs'
import { minutesOf, sizeMinutes } from '../backlog.mjs'
import { ASSET_KINDS } from '../providers/kinds.mjs'
import { SOUND_FILES } from '../providers/sound-library.mjs'
import { workWords } from '../say.mjs'
import { appendLines } from '../write.mjs'
import { stepLine, stepNotes } from './adapter.mjs'
import { GIVE_GUARD, flowHandsOut, mayMove } from './flow.mjs'
import { isPlacedBefore } from './handOut.mjs'
import { backStepsOf, handedBackOf } from '../clearOwed.mjs'
import { logBranchName } from '../landing.mjs'
import { waitBegin } from '../callTrace.mjs'
import { blockersOpen, CLEARED, overlapsIn, readyHold, touchesOf, waitIds, waitWords } from './guards.mjs'
import { ASK_KINDS, HEAD_KEYS, INCIDENT_EVIDENCE_CHARS, LINE_ENDS, askFiledMs, fixFirst, isFix, newestReportOf, reportsOf, serializeItem, sinceMs, validateHead, valueOf } from './item.mjs'
import { isAlike, joinTarget, stepOfAsk } from './askPlace.mjs'
import { askStepOf } from './askStep.mjs'
import { forYouAsks } from '../forYouGrammar.mjs'
import { askIdsIn, askKey, askTitleOf, askWordsOf, refineQuestionProblem, refineTitleOf, sameAsk, titleProblem } from './askWords.mjs'
import { ASKED_AGAIN, JUST_ANSWERED_MS, STILL_OPEN, askTextOf, closedMsOf, forYouRepeat, isWithdrawn, openRepeat, repeatFactsOf } from './askRepeat.mjs'
import { isLookForm, lookFormOf, lookFormRefusal } from './lookForm.mjs'
import { lineFields } from './line.mjs'
import { REFINED_MARK, migrateBacklog, stamp } from './migrate.mjs'
import { storeFault, touchesLines } from './read.mjs'
import { acceptRefine, answerRefine } from './refineText.mjs'
import { gamePageIn, gamePageLabel, localAddressIn, placesIn, playProblem } from '../places.mjs'
import { DECIDED, GOAL_ID, NEEDS, UNDONE, decidedOf, isDailyNote, needsOf, undoneOf } from './dailyNote.mjs'
import { HOW_MARK, openAsksOf as openAsksUnder, refineAsksOf as asksCounted } from './stepAsks.mjs'
import { AGAIN_FAILED, AGAIN_START, endsRerun, isAgainFailed, isAgainStart, ACCEPT_OPTIONS, ACCEPT_VIA, acceptStandOf, acceptChoiceOf, NAME_THE_ASK, NOTES, TRIES_BEFORE_ANOTHER_WAY, WARNINGS_MARK, agreedPoints, acceptCardDue, acceptReading, answerReading, boardWarningsOf, chainTries, checkedOf, checkWhy, fewPointsWhy, fixesOf, fixPairs, fixesThrough, fixRootsOf, fixTitle, gitCheckPassed, isOwesRecorded, needsResultCheck, noTriedBefore, openFixesOf, parsePoints, resultCheckAtMs, resultCheckOf, resultCheckSummary, reportCheckFailedOf, reviewWaitOf, sameMiss, scoreWanted, SELF_CHECK, selfCheckLines, selfCheckMissOf, selfCheckOf, selfCheckRefused, selfCheckStands, selfCheckWanted, selfCheckWords, targetOf as standardTargetOf, triedBeforeWanted, warningLines, owesResultCheck, reportOwes, setRefine, withKeptLabel } from './resultCheck.mjs'
import { NOTE_CHANGES, alikePoints, changesOf, changesSection, fixLines, followNotes, followedLines, followedOf, followedWords, mayChangePoints, notedWords, notesShown, readChanges, samePoint, speaksOfChange, withAnswer } from './checkNotes.mjs'
import { barredFrom, buildersWithFixes, checkBarredOf, isQaTask, openQaTaskOf, qaModelEffort, qaTitle } from './qaTask.mjs'
import { RECAP_ANSWERS, dueRecaps, isRecap, recapMadeSince } from './recap.mjs'
import { RESULT_CHARS, checkLinesWarning, goalParts, recapParts } from './recapWords.mjs'
import { CLAIM_WORDS, doneMoveAt, isReport, isReportOrAsked, isSideNameOf, moveOf, nameInLine, ownWordsOf, sideName, wordsOf as lineWordsOf, writerName, writerOf } from './reportLines.mjs'
import { reportNoteLine, wordCut } from './reportNote.mjs'
import { kindsNamed, noneForLook, parseStandard, STANDARD_CHARS, standardNoneRefused, standardOf, standardWanted } from './standard.mjs'
import { EFFORTS, effortOf, modelOf, parseEffort, parseModel, withEffort, withModel } from './effort.mjs'
import { appendHistory, nextId, oneRead, putBack, readActivitiesText, readItemFile, readStore, removeItem, writeActivities, writeItem } from './store.mjs'
import { openNaming, renamedItem } from './names.mjs'
import { readAutopilotClearedFile, readLeavingFile, readNamesFile, readObsoleteFile, readPartnerAnswersFile, readPauseFile, writeAutopilotClearedFile, writeNames, writeObsoleteFile, writeLeaving, writePartnerAnswers, writePause } from './store.mjs'
import { KEPT_WORDS, MOVED_WORDS, NON_BLOCKING_WORDS, REOPENED_WORDS, SHOWN_MS, UNDONE_WORDS, UNDO_ROUTE_LINE, addedCleared, clearedItem, parseAutopilotCleared, startedCleared, undoWords } from './autopilotCleared.mjs'
import { checkWords, isLate, obsoletePointsOf, openItemsOf } from './obsolete.mjs'
import { NOTE_LINE, PARTNER_ANSWER_MS, isDecidedForYou, isRoutedToPartner, routesToPartner, takenBackWords } from './partnerAnswers.mjs'
import { noteCameDownWords, stillTrueLeaves, stillTrueStep } from './stillTrueRules.mjs'
import { ASKS_NOTHING_WHY, isInNoBlock, HANDED_KEPT_WORDS, KEPT_LOOK_WORDS, PLACED_BY_LINK, RECAP_GOES_ON, REFINE_BACK_WORDS, SENT_BACK, TOOK_ADVICE, adviceAnswerOf, asksNothingOf, autopilotRoute, dropsStep, earlierCardWords, handOverOf, handedOnKeptWords, isRecapVerdictAsk, isSentBackLine, isTakenBack, putUnderWords, refineStaysPersonsOf, earlierOfCard, focusRecapPathOf, isAutopilotRouted, isBoardRoutedPerson, isExplicitPerson, isKeptLook, isOfRecapGoal, linksRecap, recapClosesAsk, recapGoneWords, recapRowNumberOf, recapVerdictWords, refineAdviceOf, routedAt, routedWords, rowNumberOfTitle, shortAnswer } from './autopilot.mjs'
import { HELD, afterPause, checkpointLine, isHolding, pauseAnswer, pauseFacts, stampSecond } from './pause.mjs'
import { LANDING_ASK_WHY, landingAskOf } from './landingAsk.mjs'
import { BOOKKEEPING_DROP_WORDS } from './dropAsk.mjs'
import { LANDED_KIND, landedByOwner, landedHistoryLine, landedWaitOf, landedWord } from './landedWait.mjs'
import { IN_LINE_WORDS, WENT_LIVE_WORDS, inLineWords, itemFor, lineBuilderOf, stoppedWords, withGoOn, placeOf, readLine, returnedField, returnedWord, reviewWaitWords, updateLine, wentLiveWords, withChange, withHeld, withItem, withMoved, withoutItem } from './goliveLine.mjs'
import { goFor, goWords, readGos, waitsGoWords } from './goliveGo.mjs'
import { RECAP_AT_WORK, WAIT_ON_MINUTES, hourMinute as waitClock, WAIT_WORK_GAP_MINUTES, waitReminder, waitRenewedLine, waitStepProblem, waitWhatOf, waitWhoOf, waitWhoProblem, waitsOnLine, waitsOnOf } from './waitsOn.mjs'
import { isAskedSide } from './sideWord.mjs'
import { estimateAtOf, nextPlan, planMinutes, planOf, planText } from './stepPlan.mjs'
import { askedForOf, takenAtOf, takenForLine } from './held.mjs'
import { RETIRED_WATCH_RULES, TIMED_STATES, continuationOf, givenBackRefusal, goOnWords, putDownLine, putDownWords, retiredWords } from './holderTimers.mjs'
import { ACTIVE, isNoBranch, parkWords, parkedAfter, putDownCheck, workingOnOther } from './parked.mjs'
import { REMOVE_TOOL } from './worktrees.mjs'
import { routingAction } from './routing/api.mjs'
import { isRemovalOpen, lastStepAt, leavesWords, markOf, mayGet } from './leaving.mjs'
import { CHANGES, GOAL_MAP, OFF_VIEW, PERSON, READS, ROLES, SERVER } from './actions.mjs'
import { writeView } from './view.mjs'
import { rowWordsOf, rowWordsText } from './rowWords.mjs'
import { cutWords, groupOfStep } from '../goalGuard.mjs'
import { HOLD_ROUTE, heldAsksDue, heldFrom, holdEndedHistory, holdHistory, holdLiftedHistory, holdLine, isHeld, notRecheckedLine, saysStillStands, stillStandsLine, wasReleased } from './askHold.mjs'
import { offMsOf } from './handoverBoard.mjs'
import { HOLDABLE, WITH_WORKER, heldBy, rethinkHolds, rethinkLine, rethinkWords, withHold, withoutHoldOf } from './rethink.mjs'
import { topicOf } from './rethinkTopic.mjs'
import { YOUR_WORDS, answeredBefore, askPoint, isPersonsWords, isPopupAsk, withYourWords, yourWordsLine, yourWordsOf } from './yourWords.mjs'

// B300: kept here for those who import them from the API.
export { overlapsIn, sinceMs }
/** B412: whether an action only reads: its answer is not kept by request (src/work/requests.mjs). */
export const isReadAction = action => READS.has(action)

/**
 * The supervisor: what its chat may do. It reads, and files incidents; it never changes anything else (spec, section 5).
 * Its Workers mod also tells the board when a turn of it ended (`turn-ended`) and asks for its next step (`pull`, which
 * only reads), as for every chat: the clear after each sweep goes by them. Signals change 6 (B915, Addendum 7): it judges the
 * incidents: closes one that is no fault (`drop` of an X id only), files a fault's fix step (`new` "Fix of X<n>", no `what`)
 * and names it (`incident-fix`).
 */
const SUPERVISOR_MAY = new Set(['incident', 'incident-fix', 'new', 'drop', 'turn-ended', 'pull', 'asset', ...READS])
/**
 * The Product owner (2026-10-31, roles/product-owner.md): what its chat may do. It talks with the person: the focus's drafts
 * (definition-draft, how-draft), a question of a talk the person can no longer reach asked of its goal (ask), its notes, its asks
 * taken back or answered in its chat, its instructions closed; and reads, as every chat (`turn-ended`, `pull` from its Workers
 * mod). It never takes, refines, checks or files incidents: those stay with the partner and the workers.
 */
const OWNER_MAY = new Set(['turn-ended', 'pull', 'ask', 'withdraw', 'answered-in-chat', 'note', 'close', 'definition-draft', 'vibe-draft', 'how-draft', 'asset', ...READS])
/** What the Product owner does as the partner did before it: a goal's drafts and an ask of a goal. */
const OWNER_AS_PARTNER = new Set(['definition-draft', 'vibe-draft', 'how-draft', 'ask'])
/**
 * B424: what the partner's helper (the role 'helper' of the list) does as the partner's own: the refines of steps the
 * partner hands it, and the asks under a step they lead to. Its History lines name the helper. A goal is the partner's
 * alone (its re-check and its asks). In everything else it is a worker, that no step is queued for. T9.1.1: the result
 * check is no longer the partner's or its helper's: a worker that holds the step's Quality Assurance task files it.
 */
const HELPS = new Set(['refine', 'refined', 'ask'])
for (const action of ['contract', 'candidate-review']) HELPS.add(action)
const helps = body => HELPS.has(body.action) && !/^G\d+$/.test(String(body.action === 'ask' ? body.of ?? '' : body.id ?? '').trim())
/** The order of a chat's own steps in `next`: what it works on first. */
const MINE = ['in progress', 'waiting on you', 'taken', 'review', 'queued']
const STEP_ID = /^B\d+$/
/** B542: the states of a step that no longer hold a step waiting for it. */
const CLOSED_STEP = ['done', 'dropped']
const ANY_ID = /^(?:[A-Z]\d+|L-[0-9a-f]{8})$/
const ONLY_IDS = /^B\d+(?:(?:\s*,\s*|\s+and\s+)B\d+)*$/
/** B358, B422: the most characters a goal's re-check keeps of its gap or its "for you" points, the "…" of a cut among them. */
export const RECHECK_GAP_CHARS = 400
const TEXT_CHARS = 4000
const LINE_CHARS = 300
/** B856: in the text or picture of a new step, this becomes the step's own id (the Bugs tab names its pictures by it). */
export const STEP_ID_TOKEN = '{step-id}'
/** 2026-10-25: a warning of the board's check may name a few test files and the words to add: room for them. */
const WARNING_CHARS = 450

const refuse = (status, why) => ({ ok: false, status, why })

/** One line of words: no line ends, at most `max` characters; '' for none. */
const line = (value, max = LINE_CHARS) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '')
/**
 * Lines of words, blank ones left out, each at most `max` characters. B1682: a list's entries end at their line ends too, as a string
 * does. `perEntry`: each entry of a list is one thing (a point, a question, an option), so its line ends are spaces in it.
 */
const lines = (value, max = TEXT_CHARS, { perEntry = false } = {}) => {
  const isWhole = perEntry && Array.isArray(value)
  const all = (Array.isArray(value) ? value : [value]).filter(one => typeof one === 'string')
    .flatMap(one => (isWhole ? one.split(LINE_ENDS).map(part => part.trim()).filter(Boolean).join(' ') : one.split(LINE_ENDS)))
  return all.map(one => one.replace(/\s+$/, '').slice(0, max)).filter(one => one.trim() !== '')
}
/**
 * B1: the app's own notes, handed a chat as a prompt of the person's (a chat it started ended a turn, a card was started,
 * a message from another chat), each a block of its tag: no words of the person's, so never part of an instruction.
 */
const APP_BLOCK = /<(system-reminder|side-sessions-event|cross-session-message|task-notification|ci-monitor-event)\b[^>]*>[\s\S]*?<\/\1\s*>/g
const withoutAppBlocks = value => value.replace(APP_BLOCK, '')
const idsIn = value => (value ?? '').match(/\bB\d+\b/g) ?? []
/** A chat's name as written, without the list's prefix (its case kept). */
const bare = (name, prefix = '') => {
  const words = String(name ?? '').trim()
  return (prefix !== '' && words.toLowerCase().startsWith(prefix.toLowerCase()) ? words.slice(prefix.length) : words).trim()
}
/** A chat's name as the list writes it, without the title's prefix, for comparing. */
const plain = (name, prefix = '') => {
  let words = String(name ?? '').trim()
  if (prefix !== '' && words.toLowerCase().startsWith(prefix.toLowerCase())) words = words.slice(prefix.length)
  return words.trim().toLowerCase()
}
/**
 * Focus 4: a chat's name as the list writes it: without the list's prefix, matched to a known chat (`chats`, the
 * list's names) in any case. `{ ok, name }`, or a refusal naming the known ones; without a list (`chats` not given)
 * the name without the prefix. `mayBeGone`: an old name (a rename's `from`) need not be known.
 */
export function chatName(value, { chats, prefix = '' }, { mayBeGone = false } = {}) {
  let words = String(value ?? '').replace(/\s+/g, ' ').trim()
  if (prefix !== '' && words.toLowerCase().startsWith(prefix.toLowerCase())) words = words.slice(prefix.length).trim()
  if (!Array.isArray(chats) || chats.length === 0) return { ok: true, name: words }
  const known = chats.find(name => plain(name, prefix) === words.toLowerCase())
  if (known !== undefined) return { ok: true, name: known }
  if (mayBeGone) return { ok: true, name: words }
  // The review of Focus 4: a name the list does not know yet is taken (the main chat queues for a worker before it
  // joins), with a warning line naming the known ones, so a mistyped name is seen at once.
  return { ok: true, name: words, warning: `${words} is no chat of the list yet (it knows ${chats.map(name => name.replace(prefix, '').trim()).join(', ')}): the step waits until a chat of that name joins; check the name if none is about to.` }
}

/** The answer with the warning line on top, when there is one. */
const warned = (done, warning) => (warning === undefined || !done.ok ? done : { ...done, result: { ...done.result, text: `${warning}\n${done.result.text ?? ''}`, warning } })
const at = now => stamp(now).replace(' ', ' at ')
/** B298: the time to the second, for an instruction's Since: a turn that starts a moment later can tell it. */
const toSecond = now => `${stamp(now)}:${String(new Date(now).getSeconds()).padStart(2, '0')}`
/** Review of B298: when an instruction was filed, to the millisecond (`Filed`), else as its Since says. */
const filedMs = item => (/^\d+$/.test(valueOf(item, 'Filed') ?? '') ? Number(valueOf(item, 'Filed')) : sinceMs(valueOf(item, 'Since')))

/** One request after the other per store folder: two takes of one step never interleave. */
const turns = new Map()
function serial(dir, run) {
  // B1718: the wait for the calls before it is timed for the work call under way (callTrace.mjs `queue`), up to its own turn.
  const waited = waitBegin('queue')
  const go = value => {
    waited()
    return run(value)
  }
  const turn = (turns.get(dir) ?? Promise.resolve()).then(go, go)
  turns.set(dir, turn.catch(() => {}))
  return turn
}

/**
 * One action on the store. `body = { action, chat, ...fields }`; `ctx = { dir, fs, now, as, roleOf, freeChats,
 * overlaps, prefix, viewFile, boardUrl, hasGoal, readyHeld }` (Focus 3: `hasGoal(id)`, whether the goal map holds that goal;
 * B656: `readyHeld`, the ready list's held steps `[{ id, why }]`): `as` is 'person' (the page) or 'server' (the board itself), else the chat
 * of `body.chat` asks, in the role `roleOf(chat)` gives ('main', 'worker', 'advisor', 'helper' (B424, HELPS), or null: no
 * chat of the list).
 * `freeChats` the chats free now, `overlaps(item)` the id of a taken step whose Touches overlap, `viewFile` the
 * backlog file the view is written to after a change (none: not written). `checkWorktrees(id)` (worktree clean-up): the
 * lines of a result check's own worktrees still left; `checked` is refused while there are any.
 * Answers `{ ok: true, result: { text, id, changed, ... } }` or `{ ok: false, status, why }`.
 */
export function workApi(body, ctx) {
  // B736 (X89: work health timed out twice behind a slow change): the health summary reads no store file, so it never
  // waits in the store's queue.
  if (body?.action === 'health') return act(body, ctx)
  // B867: and reads the store once: its view, recap and the close of fixes take that read with the call's own writes.
  return serial(ctx.dir, () => oneRead(ctx.dir, ctx.fs, async () => {
    const done = await act(body, ctx)
    await logPersonAction(body, ctx, done)
    return done
  }))
}

/**
 * Stability (2026-11-05): the person's hands on the board, one line each in `ctx.actionsFile` (data/actions.jsonl), so the
 * daily numbers can tell an intervention from the board's own work. Written here, in the one place every action of the
 * page passes, after the handler answered ok: never for a read, a dry run (`check: true`), an unchanged answer, another
 * role or a board without the file (the demo, one that only shows).
 */
const NOT_LOGGED = new Set(['read'])
async function logPersonAction(body, ctx, done) {
  const action = body?.action
  if (ctx.as !== 'person' || typeof ctx.actionsFile !== 'string' || ctx.onlyShows === true) return
  if (!done?.ok || done.result?.changed === false || body.check === true) return
  if (READS.has(action) || NOT_LOGGED.has(action) || !CHANGES.has(action)) return
  await keepPersonAction(ctx.actionsFile, { via: 'work', action, id: line(body.id, 40) || null }, ctx.now ?? Date.now())
}

/**
 * Stability (2026-11-05): appends `{ at, by: 'person', via, action, id }` to the actions log. A log that cannot be written
 * is said on the console and never fails the person's action.
 */
export async function keepPersonAction(file, { via, action, id = null, click = null }, at = Date.now()) {
  try {
    // Reactive board, brief P4a: a click of the page carries its click id, so a retry of it is one hand on the board, not two.
    await appendLines(file, `${JSON.stringify({ at, by: 'person', via, action, id, ...(click === null ? {} : { click }) })}\n`)
  } catch (error) {
    console.error(`The actions log could not be written (${error?.code ?? error?.message ?? 'unknown'}).`)
  }
}

async function act(body, ctx) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) return refuse(400, 'Not a request.')
  const action = body.action
  if (!READS.has(action) && !CHANGES.has(action) && !GOAL_MAP.has(action)) return refuse(400, `No action "${String(action).slice(0, 40)}": ${[...READS, ...CHANGES, ...GOAL_MAP].join(', ')}.`)
  let who
  let role
  if (ctx.as === 'person' || ctx.as === 'server') {
    who = ctx.as
    role = ctx.as
  } else if (ctx.as === 'side') {
    // Rule 15: a side chat of the app (the bridge decided it is none of the board's chats: its session is unknown and its name matches no
    // shown chat, bridge.mjs `sideWordsOf`) may only say the person's words. It never gets a list role, whatever its name: a duplicate
    // a second chat titled like the main chat, from another session, must not move Main's lane or the main chat's work.
    // B1682: by the name its History lines have (`sideName`), never one of the list's in that form: refused here too, whatever the bridge said.
    who = line(sideName(body.chat), 80)
    if (who === '') return refuse(400, 'Name the chat.')
    const prefix = ctx.prefix ?? ''
    const isListed = [who, bare(who, prefix), `${prefix}${bare(who, prefix)}`].some(name => (ctx.roleOf?.(name) ?? null) !== null)
      || [...(ctx.chats ?? [])].some(name => isSideNameOf(who, name, prefix))
    if (isListed) return refuse(403, `${who} is the name of a chat of the list: a side chat's words need a name of its own.`)
    role = 'side'
    if (action !== 'words') return refuse(403, `${who} is no chat of the list.`)
  } else {
    who = line(body.chat, 80)
    if (who === '') return refuse(400, 'Name the chat.')
    // Focus 4: the chat's whole title is the chat of the list.
    if ((ctx.roleOf?.(who) ?? null) === null) {
      const named = chatName(who, ctx)
      if (named.ok) who = named.name
    }
    role = ctx.roleOf?.(who) ?? null
    if (role === null) return refuse(403, `${who} is no chat of the list.`)
    if (role === 'helper') role = helps(body) ? 'advisor' : 'worker'
    if (role === 'owner') {
      if (!OWNER_MAY.has(action)) return refuse(403, `The Product owner only talks with the person (its drafts, asks and notes): ${action} is not its, see roles/product-owner.md.`)
      if (OWNER_AS_PARTNER.has(action)) role = 'advisor'
    }
  }
  if (PERSON.has(action) && role !== 'person') return refuse(403, 'Only the person does that, on the board.')
  if (role === 'supervisor' && !SUPERVISOR_MAY.has(action)) return refuse(403, 'The supervisor chat reads, files incidents and judges them (work incident, drop X<n>, new "Fix of X<n>", incident-fix), nothing else.')
  // Signals change 6: it closes incidents only; a step's drop stays the main chat's and the person's.
  if (role === 'supervisor' && action === 'drop' && !/^X\d+$/.test(line(body.id, 20))) return refuse(403, 'The supervisor chat drops only an incident (X<n>), never a step.')
  if (SERVER.has(action) && role !== 'server') return refuse(403, 'Only the board does that.')
  if (ROLES[action] !== undefined && !ROLES[action].includes(role)) return refuse(403, `Only ${ROLES[action].join(' or ')} ${action === 'new' ? 'makes a step' : `may ${action}`}.`)
  if (GOAL_MAP.has(action)) return goalDraft(body, ctx)
  if (action === 'health') return healthOf(ctx)

  let store
  try {
    store = { ok: true, dir: ctx.dir, ...(await readStore(ctx.dir, ctx.fs)) }
  } catch (error) {
    store = { ok: false, dir: ctx.dir, code: error?.code ?? error?.message ?? 'unknown' }
  }
  // B301: no store, or one that cannot be read: the board's line for it, never a fallback.
  const fault = storeFault(store, { backlog: ctx.backlogFile ?? null })
  if (fault !== null) return refuse(503, fault)
  const now = ctx.now ?? Date.now()
  // B412: the store is read once per call: the server's overlaps of Touches come from this reading too.
  const w = { ...ctx, ...(ctx.overlapsOfStore === true ? { overlaps: overlapsIn(store.items) } : {}), store, now, who, role, action }
  const routed = await routingAction(body, w)
  if (routed !== null) return routed
  if (action === 'next') return next(body, w)
  if (action === 'list') return list(w, body)
  if (action === 'pause-state') return { ok: true, result: await pauseStateOf(w) }
  const done = await CHANGE[action](body, w)
  // B317: a turn's end that filed the asks of the chat's "For you" block shows them on the view, as an ask does.
  const isOffView = OFF_VIEW.has(action) && !(done.ok && done.result.asked?.length > 0)
  if (!done.ok || done.result.changed === false || !ctx.viewFile || isOffView) return done
  // The view follows every change: whatever still reads backlog.md reads what the store says.
  const view = await writeView({ dir: ctx.dir, ...(await readStore(ctx.dir, ctx.fs)) }, ctx.viewFile, ctx.fs, { now })
  return { ok: true, result: { ...done.result, view: view.ok ? 'written' : view.why } }
}

/**
 * Focus 2: a draft of the partner's, handed to the board's goal map (`ctx.goalDraft`, src/focus.mjs `focusMove`): the
 * goal (`goal`), the goal definition's `lines` and `picture`, or the how's `parts` ("<title> · <size> · steps B<n>"),
 * `partnerDecides` and `youDecide`. Answers the board's refusal, or one line; the store is not changed.
 */
async function goalDraft(body, ctx) {
  if (typeof ctx.goalDraft !== 'function') return refuse(409, 'This board keeps no goal map: nothing was kept.')
  const goal = line(body.goal, 20)
  if (!/^G\d+$/.test(goal)) return refuse(400, 'Name the goal: goal G<n>.')
  const isVibe = body.action === 'definition-draft' || body.action === 'vibe-draft'
  const draft = isVibe
    ? { command: 'vibe-draft', id: goal, lines: body.lines, ...(body.picture === undefined ? {} : { picture: body.picture }) }
    : { command: 'how-draft', id: goal, parts: body.parts, ...(body.partnerDecides === undefined ? {} : { partnerDecides: body.partnerDecides }), ...(body.youDecide === undefined ? {} : { youDecide: body.youDecide }) }
  const done = await ctx.goalDraft(draft)
  if (!done.ok) return done
  return { ok: true, result: { text: `The board keeps the ${isVibe ? 'goal definition' : 'how'} of ${goal} in the goal map.`, changed: false } }
}

/**
 * The supervisor's Task 5: the board's health summary for the supervisor chat's sweep, made by the supervisor
 * (`ctx.health()`, the server's port: src/supervisor/health.mjs). It reads; the store is not changed.
 */
async function healthOf(ctx) {
  if (typeof ctx.health !== 'function') return refuse(409, 'This board runs no supervisor: it has no health summary.')
  try {
    const text = await ctx.health()
    if (typeof text !== 'string' || text === '') return refuse(503, 'The board has no health summary now: another board process of this project runs its checks.')
    return { ok: true, result: { text, changed: false } }
  } catch (error) {
    return refuse(503, `The health summary could not be made: ${error instanceof Error ? error.message : String(error)}`)
  }
}

// ---- reading ----

const kindOf = item => valueOf(item, 'Kind') ?? 'step'
const stateOf = item => valueOf(item, 'State')
const isOwner = (item, chat, prefix) => valueOf(item, 'Owner') !== null && plain(valueOf(item, 'Owner'), prefix) === plain(chat, prefix)
const byId = (a, b) => a.localeCompare(b, 'en', { numeric: true })

/** One item in one line: id, state, what it waits for, title. */
function oneLine(item, items, held = null, now = null, recaps = null) {
  const isOpen = id => !CLEARED.includes(stateOf(items.get(id) ?? { head: new Map() }))
  const open = idsIn(valueOf(item, 'Blocked by')).filter(isOpen)
  // B306: what `Waits for` says holds the step: words until the main chat clears them, ids until each is resolved.
  const words = waitWords(item)
  const waitOpen = waitIds(item).filter(isOpen)
  const waiting = words !== null ? `waiting: ${words}, until the main chat clears it`
    : waitOpen.length > 0 ? `waiting: ${valueOf(item, 'Waits for')}; ${waitOpen.map(id => `${id} is ${stateOf(items.get(id) ?? { head: new Map() }) ?? 'not in the store'}`).join(', ')}` : null
  // B542: a blocker in review waits only for its check, and the line says so.
  const inReview = id => stateOf(items.get(id) ?? { head: new Map() }) === 'review'
  const before = open.filter(id => !inReview(id))
  const checks = open.filter(inReview)
  const waits = [before.length > 0 ? `after ${before.join(', ')}` : null, checks.length > 0 ? `waits for the check of ${checks.join(', ')}` : null, waiting,
    // B543: a step in review says what it waits for itself (its check, its fix B<n>); B656: a fix the ready list holds, with why.
    reviewWaitOf(item, items, held, now, recaps)?.text ?? null,
    // B567: a step waiting on the person, or parked, says what it waits for and what the chat does meanwhile.
    ...waitingWords(item, items)].filter(Boolean)
  const missed = Number(valueOf(item, 'Missed') ?? 0)
  const turns = missed > 0 ? `, missed ${missed} turn${missed === 1 ? '' : 's'}` : ''
  const fix = isFix(item) ? ', board fix' : ''
  return `- ${valueOf(item, 'Id')} ${stateOf(item)}${fix}${turns}${waits.length > 0 ? ` (${waits.join('; ')})` : ''}: ${valueOf(item, 'Title') ?? valueOf(item, 'Text') ?? ''}`
}

/** B567: the words of a step waiting on you in its one line: the asks it waits for, or that it is parked. */
function waitingWords(item, items) {
  if (stateOf(item) !== 'waiting on you') return []
  const parked = parkedAfter(item, items)
  if (parked !== null) return [`parked: its answers came; it resumes after ${parked} is reported`]
  const open = openAsksUnder(items, valueOf(item, 'Id'), item).map(one => valueOf(one, 'Id'))
  return open.length === 0 ? [] : [`waits for ${open.join(', ')}; take your next queued step meanwhile`]
}

/** `next`: the chat's open instructions, then its steps by state, each in one line; the first in full. */
async function next(body, w) {
  const chat = w.role === 'person' || w.role === 'server' ? line(body.chat, 80) : w.who
  if (chat === '') return refuse(400, 'Name the chat.')
  // Focus 4: the main chat's unread notes come first, and are read once shown (the board woke it for them).
  const notes = w.role === 'main' && w.onlyShows !== true ? await readNotes(chat, w) : { text: '', ids: [] }
  // Partner answers (2026-10-19): the asks the partner answers for the person stand first in its next.
  // Autopilot (2026-10-31): and the asks the main chat does for the person stand first in its next.
  const routed = w.role === 'advisor' ? routedAsks(w) : w.role === 'main' ? mainRoutedAsks(w) : { text: '', ids: [] }
  const found = steady(body, w, chat)
  // 2026-10-25: the warnings the board's check passed the chat's newest report with, for as long as it is the newest.
  const warned = found.ok ? [handedBackWords(chat, w), reportWarningsWords(chat, w)].filter(Boolean).join('\n') : ''
  if (!found.ok || (notes.ids.length === 0 && routed.ids.length === 0 && warned === '')) return found
  const text = [routed.text, notes.text, warned, found.result.text].filter(Boolean).join('\n\n')
  return { ok: true, result: { ...found.result, text, ...(routed.ids.length === 0 ? {} : { routed: routed.ids }), ...(notes.ids.length === 0 ? {} : { notes: notes.ids, changed: true }) } }
}

const HISTORY_STAMP = /^-\s+(\d{4}-\d\d-\d\d \d\d:\d\d)\s/
/**
 * When the step was last reported (ms): the minute of its newest report line (reportLines.mjs `isReport`); NaN for none. Were free
 * words to count (B1642), a checkpoint on an older step would make `work next` repeat that step's warnings as the newest report's.
 */
const reportedAtMs = item => {
  const last = (item.sections.get('History') ?? []).map(String).findLast(one => isReport(one))
  return last === undefined ? Number.NaN : sinceMs(HISTORY_STAMP.exec(last.trim())?.[1])
}

/**
 * 2026-10-25 (the review: the Workers mod makes silent `work next` calls and throws their text away, so a warning told
 * once was lost): the warnings the board's check passed the chat's newest report with, in every `work next`, for as
 * long as that report is the chat's newest (a newer one replaces it, whatever its check says); nothing is marked or
 * written. The newest report is the one of the chat's steps, in any state, with the latest report minute (the higher id
 * on a tie). '' for none. The step passed: the words say nothing is to be redone (roles/worker.md).
 */
function reportWarningsWords(chat, w) {
  const reported = [...w.store.items.values()].filter(item => kindOf(item) === 'step' && isOwner(item, chat, w.prefix) && Number.isFinite(reportedAtMs(item)))
    .sort((a, b) => reportedAtMs(b) - reportedAtMs(a) || byId(valueOf(b, 'Id'), valueOf(a, 'Id')))
  const warnings = reported.length === 0 ? null : boardWarningsOf(reported[0])
  return warnings === null ? '' : `Your last report (${valueOf(reported[0], 'Id')}) passed the board's check with warnings: ${warnings} - nothing to redo; do not report again`
}

/**
 * B737 (X86): the step the board's check handed back (its newest report failed the check, no report again since): one line
 * in `work next` telling the chat to fix it and report it again first, as the board gives it no new step meanwhile. '' for none.
 */
function handedBackWords(chat, w) {
  const back = handedBackOf(w.store.items, chat, w.prefix)
  if (back === null) return ''
  // 2026-10-31 (B799): the work is on a branch that is not merged: the words the check sent, as they are.
  const refused = reportCheckFailedOf(w.store.items.get(back.id))
  const notMerged = refused?.notMerged ?? null
  if (notMerged !== null) return `${notMerged} The board gives you no new step before that report passes`
  // T8 (what counts as finished): a mismatch the worker can fix, in the check's own words.
  if ((refused?.back ?? null) !== null) return `The board's check sent your report ${back.id} back to you: ${refused.back}. Do that and report ${back.id} again first; the board gives you no new step before that report passes`
  return `The board's check of your report ${back.id} failed: fix what it names and report ${back.id} again first; the board gives you no new step before that report passes`
}

/** Partner answers (2026-10-19): the open asks routed to the partner, each in one line, and how to answer them; `{ text, ids }`. */
function routedAsks(w) {
  const routed = [...w.store.items.values()].filter(isRoutedToPartner).sort((a, b) => byId(valueOf(a, 'Id'), valueOf(b, 'Id')))
  if (routed.length === 0) return { text: '', ids: [] }
  const shown = routed.map(item => {
    const options = valueOf(item, 'Options')
    const advice = valueOf(item, 'Advice')
    const of = valueOf(item, 'Of')
    const owner = valueOf(item, 'Owner')
    // The person's "B" (2026-11-02): an ask the board routed to you on the person's earlier answer says which, and what it was.
    const earlier = earlierOfCard(item, w.store.items)
    return `- ${valueOf(item, 'Id')} ${valueOf(item, 'Asks') ?? 'decide'} from ${owner === null ? 'nobody' : bare(owner, w.prefix)}${of === null ? '' : ` on ${of}`}${valueOf(item, 'Blocking') === 'yes' ? ', blocking' : ''}: ${valueOf(item, 'Title') ?? ''}${options === null ? '' : ` · ${options}`}${advice === null ? '' : ` · advised: ${advice}`}${earlier === null ? '' : ` · the person's earlier answer on ${earlier.id}: "${shortAnswer(earlier.answer, 300)}" (answer it only if that clearly covers it, else escalate)`}`
  })
  const first = valueOf(routed[0], 'Id')
  return {
    text: ['Asks you answer for the person (roles/partner.md, "Detail questions"):', ...shown,
      `Answer each: work partner-answer ${first} with "text" (your answer, normally the advice) and "why" (one line); or hand it to the person: work escalate ${first} with "why".`].join('\n'),
    ids: routed.map(item => valueOf(item, 'Id')),
  }
}

/**
 * Focus 4: the notes to the main chat it has not read, each in one line, marked read by it (`Main read`; the person's
 * read on the board is the note's State, kept apart); `{ text, ids }`.
 */
async function readNotes(chat, w) {
  const unread = [...w.store.items.values()].filter(item => kindOf(item) === 'note' && valueOf(item, 'Main read') === null && plain(valueOf(item, 'To'), w.prefix) === 'main')
    .sort((a, b) => byId(valueOf(a, 'Id'), valueOf(b, 'Id')))
  const ids = []
  const shown = []
  for (const item of unread) {
    const found = await load(valueOf(item, 'Id'), w, { kind: ['note'] })
    if (!found.ok) continue
    const words = found.item.sections.get('Text') ?? []
    shown.push(`- ${valueOf(item, 'Id')} from ${valueOf(item, 'From') ?? 'the board'}: ${words.length > 0 ? words.join(' ') : valueOf(item, 'Text') ?? ''}`)
    const done = await save(said(put(copy(found.item), 'Main read', stamp(w.now)), w, 'read by the main chat (work next)'), found.text, w)
    if (done.ok) ids.push(valueOf(item, 'Id'))
  }
  return { text: shown.length === 0 ? '' : `Notes for you, ${chat}:\n${shown.join('\n')}`, ids }
}

/** `next` without the notes: the chat's open instructions, then its steps by state. */
function steady(body, w, chat) {
  const items = [...w.store.items.values()]
  const told = items.filter(item => kindOf(item) === 'instruction' && stateOf(item) === 'open' && plain(valueOf(item, 'Chat'), w.prefix) === plain(chat, w.prefix))
    .sort((a, b) => byId(valueOf(a, 'Id'), valueOf(b, 'Id')))
  // B567: a step that waits on the person's answer goes after the queued ones (the chat takes those meanwhile); a parked
  // one, whose answers came, stays before them: it is handed back first.
  const rank = item => (stateOf(item) === 'waiting on you' && openAsksUnder(w.store.items, valueOf(item, 'Id'), item).length > 0 ? MINE.length : MINE.indexOf(stateOf(item)))
  const mine = items.filter(item => kindOf(item) === 'step' && MINE.includes(stateOf(item)) && isOwner(item, chat, w.prefix))
    // Fix first: within a state, a board fix before the others (it jumps the queue, it stops no work under way).
    .sort((a, b) => rank(a) - rank(b) || fixFirst(a, b) || byId(valueOf(a, 'Id'), valueOf(b, 'Id')))
  const all = [...told, ...mine]
  const open = openOf(chat, w)
  // B1619: a leaving worker is told so first.
  const leaving = markOf(w.store.leaving, chat, w.prefix)
  const leaves = leaving === null ? '' : `You ${leavesWords(leaving).replace(/^leaves/, 'leave')} (the person's "Finish its task, then remove"): take nothing new; the board removes you once it is done.\n\n`
  if (all.length === 0) return { ok: true, result: { text: `${leaves}Nothing is yours, ${chat}: no instruction is open and no step is taken, in progress or queued for you.`, items: [], open, changed: false } }
  const text = `${leaves}Yours, ${chat}:\n${all.map(item => oneLine(item, w.store.items, w.readyHeld ?? null, w.now, w.recaps ?? null)).join('\n')}\n\n${recordOf(all[0])}${qaWords(all[0], w.store.items, w)}${rowWordsBlock(all[0], w)}`
  return { ok: true, result: { text, items: all.map(item => valueOf(item, 'Id')), id: valueOf(all[0], 'Id'), open, changed: false } }
}

/**
 * T9.1.1: what `work next` adds for a Quality Assurance task: the step it checks (its title, where it stands, who built it),
 * B1682: the notes for it (checkNotes.mjs `noteLines`: first what changes its points, then the rest for information only),
 * that step's agreed points and its standard, the lines the board's check word used to carry (`Why:`, `Board warnings:`,
 * `Demand:`, from the task's Context), and where the job is written. '' for any other task.
 */
function qaWords(item, items, w = { store: { items } }) {
  if (!isQaTask(item)) return ''
  const checks = valueOf(item, 'Checks')
  const step = items.get(checks)
  const context = (item.sections.get('Context') ?? []).map(one => one.trim()).filter(one => /^(?:Built by|Why|Board warnings|Demand|The person said):/.test(one))
  const points = step === undefined ? [] : agreedPoints(step)
  const standard = step === undefined ? null : standardOf(step)
  // B1682: the changes stand first; the notes for information only after the board's own words, each of their lines marked.
  const notes = step === undefined ? { changes: [], information: [] } : notesShown(item, step, items, typeof w.workPrefix === 'string' ? w.workPrefix : '')
  // Your words (2026-10-30): what the person said on the step checked, each point with what it answered.
  const words = step === undefined ? [] : step.sections.get(YOUR_WORDS) ?? []
  return [
    '',
    '',
    `Quality Assurance task: check ${checks}${step === undefined ? '' : ` "${valueOf(step, 'Title') ?? ''}" (${stateOf(step)})`} against its agreed points and its standard. Read roles/worker.md, "A Quality Assurance task"; you file the check with work checked ${checks}; you never work report this task.`,
    ...notes.changes,
    ...(points.length === 0 ? [] : ['Agreed points:', ...points.map(one => `- ${one}`)]),
    ...(standard === null ? [] : [`Standard: ${standard}`]),
    // B1103: an ask point an open ask already asks names that ask; the person is never asked twice.
    `Ask points: ${NAME_THE_ASK}.`,
    ...context,
    ...notes.information,
    ...(words.length === 0 ? [] : [`The person's words on ${checks} (check each point too, met or not met; never ask the person what they answered there):`, ...words]),
  ].join('\n') + rowWordsBlock(step, w, { budget: 6000, chars: 400 })
}

/**
 * 2026-11-07: the person's earlier words on the whole recap row a step is a try of (rowWords.mjs), below the step: '' for none, for
 * a Quality Assurance task or a non-step. Computed for the one step shown. `limits` {budget, chars}: `work take` and a check give more room.
 */
function rowWordsBlock(item, w, limits = {}) {
  if (item === undefined || kindOf(item) !== 'step' || isQaTask(item)) return ''
  // T5.2 P3: the store's path in the words is the one the chat reaches it by (`w.workPrefix`, relative to the chats' home).
  const text = rowWordsText(rowWordsOf(valueOf(item, 'Id'), w.store.items, w.recapRows ?? []), { ...limits, ...(typeof w.workPrefix === 'string' ? { workPrefix: w.workPrefix } : {}) })
  return text === '' ? '' : `\n\n${text}`
}

/**
 * `list`: every item in one line, and as fields for the page. Signals change 6 (B915, Addendum 7): with an incident's `id`, that
 * incident's whole record (its evidence, counts and History), so the Supervisor reads it through work, never a file.
 */
function list(w, body = {}) {
  const one = line(body?.id, 20)
  if (/^X\d+$/.test(one)) {
    const item = w.store.items.get(one)
    if (item === undefined || kindOf(item) !== 'incident') return refuse(404, `${one}: no such incident in the store.`)
    return { ok: true, result: { id: one, text: serializeItem(item), changed: false } }
  }
  const items = [...w.store.items.values()].sort((a, b) => byId(valueOf(a, 'Id') ?? '', valueOf(b, 'Id') ?? ''))
  const rows = items.map(item => ({
    id: valueOf(item, 'Id'), kind: kindOf(item), state: stateOf(item), owner: valueOf(item, 'Owner'),
    title: valueOf(item, 'Title') ?? valueOf(item, 'Text'), since: valueOf(item, 'Since'),
    // B543: what a step in review waits for, or null.
    waits: kindOf(item) === 'step' ? reviewWaitOf(item, w.store.items, w.readyHeld ?? null, w.now, w.recaps ?? null)?.text ?? null : null,
  }))
  const text = rows.map(row => [row.id, row.kind, row.waits === null ? row.state : `${row.state} (${row.waits})`, row.owner ?? '-', row.title ?? ''].join(' · ')).join('\n')
  return { ok: true, result: { text, items: rows, changed: false } }
}

// ---- writing ----

/** The item `id` as its file holds it now, or a refusal: not there, or its head is broken (fixed by hand first). */
async function load(id, w, { kind = null } = {}) {
  if (typeof id !== 'string' || !ANY_ID.test(id)) return refuse(400, 'Name the item by its id (B12, Q3, ...).')
  const file = await readItemFile(w.dir, id, w.fs)
  if (file === null) return refuse(404, `${id}: no such item in the store.`)
  const problem = file.item.problem ?? validateHead(file.item.head) ?? (valueOf(file.item, 'Id') === id ? null : `its Id is ${valueOf(file.item, 'Id')}`)
  if (problem !== null) return refuse(409, `${id}: its file is broken (${problem}); fix it by hand first.`)
  const an = word => (/^[aeiou]/.test(word) ? `an ${word}` : `a ${word}`)
  if (kind !== null && !kind.includes(kindOf(file.item))) return refuse(409, `${id} is ${an(kindOf(file.item))}, not ${kind.map(an).join(' or ')}.`)
  return { ok: true, item: file.item, text: file.text }
}

/** Writes the item while its file still holds `text` (null: a new one). */
async function save(item, text, w) {
  const done = await writeItem(w.dir, item, w.fs, { expected: text })
  if (done.ok) return { ok: true }
  // B301: a file that changed since it was read is a conflict (409); one that cannot be written is the board's fault (500).
  return refuse(/could not be written/.test(done.why) ? 500 : 409, `${valueOf(item, 'Id')}: ${done.why}; try again.`)
}

const copy = item => ({ ...item, head: new Map(item.head), sections: new Map(item.sections) })
const put = (item, key, value) => {
  if (value === null || value === undefined || value === '') item.head.delete(key)
  else item.head.set(key, value)
  return item
}
/** The head in the order its kind writes it. */
const ordered = item => {
  const order = HEAD_KEYS[kindOf(item)] ?? HEAD_KEYS.step
  return { ...item, head: new Map([...item.head].sort(([a], [b]) => order.indexOf(a) - order.indexOf(b))) }
}
const said = (item, w, what) => appendHistory(item, w.who, what, w.now)
/** Lines added under the step, as the backlog shows them. */
const underStep = (item, added) => {
  const next = copy(item)
  const context = item.sections.get('Context') ?? []
  const lines = added.map(one => `  ${one.trim()}`)
  // B293: above the refine block's mark, so a line added later is never read as part of the block.
  const mark = context.findIndex(one => one.trim() === REFINED_MARK.trim())
  next.sections.set('Context', mark < 0 ? [...context, ...lines] : [...context.slice(0, mark), ...lines, ...context.slice(mark)])
  return next
}

/** The flow's context for the guards: the store's items with the ones changed here, who is free. */
function flowCtx(w, changed = [], free = []) {
  const items = new Map(w.store.items)
  for (const item of changed) items.set(valueOf(item, 'Id'), item)
  const freeNames = [...(w.freeChats ?? []), ...free]
  // The flow's guard compares the Owner as written: a free chat counts under every way of writing its name.
  const freeChats = new Set(freeNames)
  for (const item of items.values()) {
    const owner = valueOf(item, 'Owner')
    if (owner !== null && freeNames.some(name => plain(name, w.prefix) === plain(owner, w.prefix))) freeChats.add(owner)
  }
  // B356: `hasPartner` false (the settings name no partner, B1634: config.mjs `namesPartner`, whatever the list of chats shows): no result check can be made, the board's own check closes.
  return { store: { items }, freeChats, now: w.now, overlaps: w.overlaps ?? (() => null), hasPartner: w.hasPartner !== false, prefix: w.prefix ?? '' }
}

/** B567: what the answer's word to the asking chat adds when its step stays parked. */
const parkedWords = parked => (parked === null ? '' : `\n(${parked.step} is parked: it resumes after ${parked.after} is reported; go on with ${parked.after}.)`)

/**
 * B567: a step whose asks are all answered or withdrawn goes on (the flow's move by the server), unless its worker is
 * on another step now: then it stays waiting on you, parked, its History saying "parked (resumes after B<n>)", and goes
 * on once that step is reported (`report`). `{ item, freed, parked }`: `parked` the step it resumes after, or null.
 */
function goOnOrPark(mine, w, ctx, why) {
  const goesOn = move(mine, 'in progress', 'server', w, ctx, why)
  if (goesOn.ok) return { item: goesOn.item, freed: true, parked: null }
  const other = workingOnOther(ctx.store.items, mine, w.prefix ?? '')
  // A look the partner handed over that Autopilot keeps for the recap holds no worker (`openAsksUnder` leaves it out), so it parks no step either.
  if (other === null || openAsksUnder(ctx.store.items, valueOf(mine, 'Id')).length > 0) return { item: mine, freed: false, parked: null }
  return { item: appendHistory(mine, 'server', parkWords(other), w.now), freed: false, parked: other }
}

/** Moves the item by the flow, as `role`; the History says from where to where, by `writer` (the chat of the call; the board's own: 'server'). */
function move(item, to, role, w, ctx = flowCtx(w, [item]), why = '', writer = null) {
  const allowed = mayMove(w.store.flow, item, to, role, ctx)
  if (!allowed.ok) return refuse(409, allowed.why)
  const from = stateOf(item)
  const moved = put(copy(item), 'State', to)
  put(moved, 'Since', stamp(w.now))
  return { ok: true, item: appendHistory(moved, writer ?? (role === 'server' ? 'server' : w.who), `${from} → ${to}${why}`, w.now) }
}

/** The step's record as a chat reads it (B1629: the points kept while a refine round is open are never shown as that round's). */
const recordOf = item => serializeItem(withKeptLabel(item))

const changed = (item, text = recordOf(item), more = {}) => ({ ok: true, result: { id: valueOf(item, 'Id'), text, changed: true, ...more } })

/** B832: why a size cannot be used (null when it names minutes: "about 45 min", "2 hours", "1.5 h"). */
const sizeProblem = (size, who = 'a size') => (sizeMinutes(size) === null ? `Give ${who} the board reads as minutes in "size" (about 45 min, about 2 hours), so every task shows a time.` : null)

/**
 * F143 (chat 1, 2026-12-07): `work take` on the holder's own step in progress. With no branch given (none, `-` and empty count as
 * none, parked.mjs isNoBranch), or the one it names, it answers as before. A step with no branch records one made after the take (one
 * History line), so F74 can put it down at its next checkpoint; a step on another branch refuses. Nothing else changes: no move, no
 * Taken for, no plan reset.
 */
async function lateBranch(item, text, branch, w) {
  const id = valueOf(item, 'Id')
  const now = valueOf(item, 'Branch')
  const unchanged = { ok: true, result: { id, text: recordOf(item), title: valueOf(item, 'Title'), changed: false } }
  if (isNoBranch(branch) || branch === now) return unchanged
  if (!/^[\w./-]+$/.test(branch)) return refuse(400, 'A branch is a name such as b12-the-strip.')
  if (!isNoBranch(now)) return refuse(409, `${id} is on ${now}`)
  const recorded = said(put(copy(item), 'Branch', branch), w, `branch ${branch} recorded`)
  const done = await save(ordered(recorded), text, w)
  const next = `${id} is on ${branch} now. Push it, then write work step ${id} commit <hash> next <words> again: a step blocked by another is put down at that checkpoint.`
  return done.ok ? changed(ordered(recorded), `${recordOf(ordered(recorded))}\n${next}`, { title: valueOf(recorded, 'Title') }) : done
}

/** Takes a step: queued for this chat (the board moves it to taken), or taken; then in progress, and the branch. */
async function take(body, w) {
  const found = await load(body.id, w, { kind: ['step'] })
  if (!found.ok) return found
  let item = found.item
  // Focus 4: an Owner written as the chat's whole title is repaired to the list's name when its chat takes it.
  if (valueOf(item, 'Owner') !== null && valueOf(item, 'Owner') !== w.who && isOwner(item, w.who, w.prefix)) item = put(copy(item), 'Owner', w.who)
  const id = valueOf(item, 'Id')
  const state = stateOf(item)
  const owner = valueOf(item, 'Owner')
  // Signals change 3: a step the board gave back from this worker is not its to take, until it is given to it again.
  const givenBack = givenBackRefusal(item, w.who, w.prefix)
  if (givenBack !== null) return refuse(409, givenBack)
  // B1619 (chat 1's review, finding 90): a leaving worker takes nothing new, before the claim branch: only its last step and the fix rounds
  // of it (leaving.mjs `mayGet`); its own step under way (F143's late branch) is its own already.
  const isOwnUnderWay = ['taken', 'in progress'].includes(state) && owner !== null && isOwner(item, w.who, w.prefix)
  // While leaving.json can't be read, a claim (a step nobody owns) is refused; a step already queued for or held by this chat goes on.
  if ((w.store.leaving?.broken ?? null) !== null && !isOwnUnderWay && !(owner !== null && isOwner(item, w.who, w.prefix))) return refuse(409, `${id}: its leave marks can't be read (${w.store.leaving.broken}): mend leaving.json first.`)
  const leaves = isOwnUnderWay ? null : leavingRefusal(w.who, item, w)
  if (leaves !== null) return refuse(409, `${id}: ${leaves}.`)
  if (HELD.includes(state) && owner !== null && !isOwner(item, w.who, w.prefix)) return refuse(409, `${id}: ${owner} holds it (${state}).`)
  if (state === 'in progress' && isOwner(item, w.who, w.prefix)) return lateBranch(item, found.text, line(body.branch, 120), w)
  // Review 2: a step the backlog showed in progress without naming its worker is the first taker's.
  // B832 (the person, 2026-10-31: no time on a card): a step is taken with the time left for the whole step, in minutes.
  const minutes = planMinutes(body.minutes)
  if (!(state === 'in progress' && owner === null) && minutes === null) return refuse(400, `${id}: say how long it takes: "minutes" is the time left for the whole step (1 to 1440), e.g. work take ${id} minutes 45.`)
  if (state === 'in progress' && owner === null) {
    // Signals change 7 (B914): a claim that names its minutes keeps them as the take's fixed record too.
    const claimed = ordered(said(put(put(copy(item), 'Owner', w.who), 'Taken for', minutes === null ? null : takenForLine(minutes)), w, CLAIM_WORDS))
    const done = await save(claimed, found.text, w)
    return done.ok ? changed(claimed, undefined, { title: valueOf(claimed, 'Title') }) : done
  }
  if (state === 'queued') {
    if (owner === null || !isOwner(item, w.who, w.prefix)) return refuse(409, `${id} is queued for ${owner ?? 'nobody'}, not for ${w.who}.`)
    // B305: the chat takes its own queued step once what blocks it is resolved (the flow's move by the worker), also
    // while it still holds another. A flow.json without that move: the board's move, the chat taking it counted free.
    const byChat = (w.store.flow.step?.moves ?? []).some(one => one.from === 'queued' && one.to === 'taken' && (Array.isArray(one.by) ? one.by : [one.by]).includes(w.role))
    const taken = byChat ? move(item, 'taken', w.role, w) : move(item, 'taken', 'server', w, flowCtx(w, [item], [w.who]), ` (for ${w.who})`)
    // B306: words it waits for that nobody cleared yet hold it whatever else holds.
    if (!taken.ok && waitWords(item) !== null) return refuse(taken.status, `${id} waits for: ${waitWords(item)}; the main chat clears it with work unblock ${id}`)
    if (!taken.ok) {
      const open = blockersOpen(item, flowCtx(w, [item])).map(one => `${one} is ${stateOf(w.store.items.get(one) ?? { head: new Map() }) ?? 'not in the store'}`)
      return open.length === 0 ? taken : refuse(taken.status, `${taken.why}: ${open.join(', ')}`)
    }
    item = taken.item
  }
  const started = move(item, 'in progress', w.role, w)
  if (!started.ok) return started
  // T13: a step taken from the queue starts on a plan of its own: one saved from an earlier run of it is no longer its plan.
  // Signals change 3: a continuation (a step the board gave back, taken anew) keeps its plan, on the part it stood on.
  const kept = continuationOf(found.item) === null ? null : planOf(started.item)
  item = put(copy(clearedAtTake(started.item, w)), 'Plan', null)
  // P1: a wait on a chat is the holder's record of its own spell: a take starts anew.
  if (waitsOnOf(item) !== null) item = said(put(item, 'Waits on', null), w, `no longer waits on ${waitsOnOf(found.item).who} at its take`)
  // F74: a put-down step taken up again (by its builder or another worker) is a held step as any: its line goes.
  if (valueOf(item, 'Put down') !== null) item = put(item, 'Put down', null)
  // Signals change 7 (B914, 2026-11-02): the take's minutes as a fixed record (`Taken for`), the size of a step without a
  // refine Size; nothing later overwrites it (`work step minutes` moves the Plan's `until` only). A continuation writes it anew.
  put(item, 'Taken for', takenForLine(minutes))
  const timed = nextPlan(kept, { minutes, step: kept?.on ?? null }, w.now)
  if (timed !== null) put(item, 'Plan', planText(timed))
  const branch = line(body.branch, 120)
  if (branch !== '') {
    if (!/^[\w./-]+$/.test(branch)) return refuse(400, 'A branch is a name such as b12-the-strip.')
    put(item, 'Branch', branch)
  }
  const done = await save(ordered(item), found.text, w)
  const port = w.testPort?.(w.who) ?? null
  // B814: the worker's own test-server port, for the vite of its worktree started as a plain background command.
  // 2026-11-07: the person's earlier words on the whole recap row, once, below the step.
  const row = rowWordsBlock(item, w, { budget: 6000, chars: 400 })
  const text = port === null && row === '' ? undefined : `${recordOf(ordered(item))}${row}${port === null ? '' : `

Test server port for ${w.who}: ${port}. Start the game's vite of your worktree on it as a background command (--port ${port} --strictPort), never through .claude/launch.json or preview_start; stop it before work report.`}`
  return done.ok ? changed(ordered(item), text, { title: valueOf(item, 'Title'), ...(port === null ? {} : { testPort: port }) }) : done
}

/**
 * A step of the chat's plan on the step it holds: one History line (the mod writes the card). Pause and resume (spec
 * 2026-10-18): with `commit` (a hash, or none) and `next` (the next action, one line) it is the step's checkpoint,
 * `Checkpoint: <commit> · <next> · <date time>` in its head and one History line; a taken step takes one too.
 */
async function step(body, w) {
  const found = await load(body.id, w, { kind: ['step'] })
  if (!found.ok) return found
  const id = valueOf(found.item, 'Id')
  const isCheckpoint = body.commit !== undefined || body.next !== undefined
  // eta-remaining (review F): a checkpoint on a step it holds that takes no plan (in review handed back, taken) keeps the checkpoint
  // and leaves the minutes and the plan out, rather than refusing it all.
  const canPlan = PLAN_STATES.includes(stateOf(found.item))
  const isPlan = (['step', 'steps', 'names', 'name', 'minutes', 'stepMinutes'].some(key => body[key] !== undefined) || !isCheckpoint) && !(isCheckpoint && !canPlan)
  // A checkpoint stands on every step a chat holds (pause.mjs `HELD`), as the pause counts them.
  const states = isPlan ? PLAN_STATES : HELD
  if (!isOwner(found.item, w.who, w.prefix) || !states.includes(stateOf(found.item))) return refuse(409, givenBackRefusal(found.item, w.who, w.prefix) ?? `${id} is not in progress for ${w.who}: take it first.`)
  const checkpoint = isCheckpoint ? checkpointOfBody(body) : null
  if (checkpoint !== null && !checkpoint.ok) return checkpoint
  // eta-remaining: the asks ride on this answer only where the step takes minutes, not while the person pauses all chats, and not on
  // a stop checkpoint (its step goes back).
  const mayAsk = canPlan && !isHolding(w.store.pause ?? null) && rethinkWords(found.item) === null && planMinutes(body.minutes) === null
  const estimate = mayAsk ? estimateAskOf(found.item, w) : null
  const asked = item => (estimate === null ? item : appendHistory(item, 'server', estimate.line, w.now))
  const asks = estimate !== null ? estimate.words : mayAsk && isCheckpoint ? minutesAsk(id) : ''
  // F137 round 2: a work step never ends a wait; past its grace it must say `on=<who>` (the wait then stays as it is) or be refused.
  const waitProblem = waitStepProblem({ item: found.item, wait: waitsOnOf(found.item), on: body.on, now: w.now, holding: isHolding(w.store.pause ?? null), id, same: (a, b) => plain(a, w.prefix) === plain(b, w.prefix) })
  if (waitProblem !== null) return refuse(409, waitProblem)
  if (!isPlan) {
    const item = ordered(asked(said(put(copy(found.item), 'Checkpoint', checkpointLine({ ...checkpoint, now: w.now })), w, `checkpoint ${checkpoint.commit} · ${checkpoint.next}`)))
    const done = await save(item, found.text, w)
    if (!done.ok) return done
    // P1: the forgotten record: a checkpoint while a wait on a chat stands reminds the holder of it.
    return changed(item, `${id}: checkpoint ${checkpoint.commit} · ${checkpoint.next}.${asks}${waitReminder(waitsOnOf(item), id)}${await giveBackStopped(item, w)}${(await putDownWaiting(item, w)).words}`)
  }
  const names = Array.isArray(body.names) ? body.names.map(one => line(one, 60)).filter(Boolean) : []
  const count = Number.isInteger(Number(body.steps)) && Number(body.steps) > 0 ? Number(body.steps) : null
  const total = names.length > 0 ? names.length : count
  const number = body.step === undefined ? null : Number(body.step)
  if (number !== null && !(Number.isInteger(number) && number >= 1)) return refuse(400, '"step" is the number of the step you are on now.')
  const minutes = body.minutes === undefined ? null : Number(body.minutes)
  const name = number !== null ? names[number - 1] ?? line(body.name, 60) : line(body.name, 60)
  const words = [number === null ? 'a new plan' : `step ${number}${total === null ? '' : `/${total}`}`, name === '' || name === undefined ? null : name, Number.isFinite(minutes) && minutes > 0 ? `about ${Math.round(minutes)} min left` : null].filter(Boolean).join(', ')
  // T13: the plan stays with the step, as the mod's card holds it, so a chat that takes the step over shows it (stepPlan.mjs).
  const saved = nextPlan(planOf(found.item), { names, steps: count, step: number, minutes: planMinutes(body.minutes), stepMinutes: planMinutes(body.stepMinutes) }, w.now)
  const planned = said(saved === null ? found.item : put(copy(found.item), 'Plan', planText(saved)), w, words)
  const item = ordered(asked(checkpoint === null ? planned : said(put(copy(planned), 'Checkpoint', checkpointLine({ ...checkpoint, now: w.now })), w, `checkpoint ${checkpoint.commit} · ${checkpoint.next}`)))
  const done = await save(item, found.text, w)
  if (!done.ok) return done
  return changed(item, `${id}: ${words}.${checkpoint === null ? estimate?.words ?? '' : ` Checkpoint ${checkpoint.commit} · ${checkpoint.next}.${asks}${await giveBackStopped(item, w)}${(await putDownWaiting(item, w)).words}`}`)
}

/** The states in which a step takes a plan and its minutes (a `work step` with them). */
const PLAN_STATES = ['in progress', 'waiting on you']

/**
 * eta-remaining (the person, 2026-11-11: "i want the board to reflect the remainting ETA"): every checkpoint carries the minutes
 * still expected for the whole step, so the worker's row counts down from it; a checkpoint without them is kept, and its answer asks.
 */
const minutesAsk = id => ` Give your minutes left with every checkpoint: work step id=${id} minutes=<the minutes still expected for the whole step> with commit and next.`

/**
 * eta-remaining (review A, chat 1's decision: no typed word, which crosses the turn and can wake a chat at rest): the ask for a fresh
 * estimate rides on the answer of the holder's own `work step` on the step, while its row says it is past its estimate (the state's
 * lane, `held.eta`, state.mjs `heldEstimateOf`), once per estimate: `{ words, line }`, the History line the row reads ("asked a fresh
 * estimate (estimated <time>)", held.mjs `askedForOf`), or null.
 */
function estimateAskOf(item, w) {
  const bare = name => String(name ?? '').replace(w.prefix ?? '', '').trim().toLowerCase()
  const lane = (w.lanes ?? []).find(one => bare(one?.name) === bare(w.who))
  const id = valueOf(item, 'Id')
  const eta = lane?.held?.id === id ? lane.held.eta ?? null : null
  if (eta === null || eta.isOver !== true || !Number.isFinite(eta.saidAt) || askedForOf(item) === eta.saidAt) return null
  // eta verifier 4, 5: the lane may come from a kept state older than the worker's own fresh minutes: ask only when the fresh item's own
  // estimate is still the one the lane is past (its estimate time, else its take for the size).
  const plan = planOf(item)
  const since = takenAtOf(item, w.prefix ?? '')
  const own = Number.isFinite(plan?.until) ? estimateAtOf(plan) : null
  const current = own !== null && (since === null || own >= since) ? own : since
  if (current !== eta.saidAt) return null
  return {
    words: ` ${id} is past its estimate (${eta.from === 'size' ? 'its size from the take' : `given ${stampSecond(eta.saidAt).slice(11, 16)}`}): give a fresh minutes-left now: work step id=${id} minutes=<the minutes still expected for the whole step>.`,
    line: `asked a fresh estimate (estimated ${stampSecond(eta.saidAt)})`,
  }
}

/**
 * Stop and rethink: a worker's checkpoint on a step held for a rethink is its stop checkpoint (the person's Stop reached it): the step
 * goes back to refined by the SAME give-back as the holder timers' (`giveBackHeld`, the flow's server move), still held by its
 * `Waits for`, and the worker is free. Answers a sentence for the worker's answer, '' when nothing was given back.
 */
async function giveBackStopped(item, w) {
  const held = rethinkWords(item)
  if (held === null || !GIVE_BACK_GONE.includes(stateOf(item))) return ''
  const again = await load(valueOf(item, 'Id'), w, { kind: ['step'] })
  if (!again.ok) return ''
  const back = await giveBackHeld(again, { chat: w.who, why: `stopped for ${held}: its stop checkpoint is in`, gone: stateOf(item) === 'waiting on you' }, w)
  return back.ok ? ' The step is given back (held for the rethink): you are free for other work.' : ''
}

/**
 * F74 (the person's "Yes, simplify", 2026-11-27): the holder of a taken or in-progress step recorded that it only waits (parked.mjs `waitOf`: a
 * blocker not done, a chat's answer) and its checkpoint is in (a commit, on a branch): the board puts the step down by the SAME give-back as the
 * holder timers' (`giveBackHeld` with `putDown`: Owner cleared, the record and the checkpoint kept, the head line `Put down: <builder> · <stamp>`),
 * and the worker is free for new work at once. The step is held off the ready list by its record; when the wait ends it is ready again, nearly
 * finished (handOut.mjs NEARLY_RANK), its builder preferred while free. Not put down: a step without its checkpoint (the answer says what to
 * write), one whose branch is none, a record the main chat or the person wrote (the holder's own call only), and the go-live itself (no record:
 * the landing keeps its worker). Answers a sentence for the worker's answer, '' when nothing was put down.
 */
const NO_PUT_DOWN = { done: false, words: '' }
async function putDownWaiting(item, w) {
  const id = valueOf(item, 'Id')
  if (!TIMED_STATES.includes(stateOf(item)) || valueOf(item, 'Owner') === null || !isOwner(item, w.who, w.prefix)) return NO_PUT_DOWN
  // B1619: a leaving worker's waiting step stays with it (no put-down): it would only get new work it may not take; nor while the marks
  // can't be read (the hand-out holds then anyway).
  if (markOf(w.store.leaving, w.who, w.prefix) !== null || (w.store.leaving?.broken ?? null) !== null) return NO_PUT_DOWN
  // The one judgement (parked.mjs `putDownCheck`): the record, its writer (the holder's own), the go-live words, the landing lock, a fresh checkpoint.
  // The landing lock unreadable: not known whether a landing runs: no put-down this time (chat 1's re-check: catch its errors).
  let landing = null
  if (typeof w.landingNow === 'function') {
    try {
      landing = await Promise.resolve().then(() => w.landingNow())
    } catch {
      return NO_PUT_DOWN
    }
  }
  const check = putDownCheck(item, w.store.items, { who: w.who, prefix: w.prefix, landing })
  // F143: a step with no branch is told how to record the one it made since its take.
  const record = isNoBranch(valueOf(item, 'Branch')) ? ` (it has none yet: record yours with work take ${id} branch=<name>)` : ''
  if (!check.ok) return { done: false, words: check.why === 'checkpoint' ? ` It stays yours until your checkpoint is in: push the branch${record} and write work step ${id} commit <hash> next <words> (a checkpoint written after this record); then the board puts it down and you get new work.` : '' }
  // Chat 1's re-check: the commit must be KNOWN to be on the remote (the next worker fetches the branch): the server answers from git before the
  // call enters the store's queue (`isPushed`, server.mjs `pushedAheadOf`); no answer, or none to ask, counts as not pushed: the step stays.
  const pushed = typeof w.isPushed === 'function' ? await Promise.resolve().then(() => w.isPushed({ branch: check.branch, commit: check.commit })).catch(() => null) : null
  if (pushed !== true) {
    // Chat 1's re-check and last check of the combo (2026-11-30): a checkpoint commit that is not on the step's branch but IS on the
    // repository's base already (the branch landed and was removed; or a branch not yet pushed, whose start is main's) keeps the step
    // with its worker and asks for no push: the worker says whether the whole step is live.
    const onMain = typeof w.onMain === 'function' ? await Promise.resolve().then(() => w.onMain({ commit: check.commit })).catch(() => null) : null
    if (onMain === true) return { done: false, words: ` ${check.commit} is already on main: if the whole step is live, report it (work unblock ${id} on=${check.wait.on.join(' ')} first); otherwise commit, push ${check.branch} and checkpoint again.` }
    return { done: false, words: ` It stays yours until your checkpoint commit ${check.commit} is on the remote (push ${check.branch}, then write the checkpoint again); then the board puts it down and you get new work.` }
  }
  const again = await load(id, w, { kind: ['step'] })
  if (!again.ok) return NO_PUT_DOWN
  const back = await giveBackHeld(again, { chat: w.who, why: putDownWords(w.who, check.wait.words), putDown: true }, w)
  if (!back.ok) return NO_PUT_DOWN
  return { done: true, words: ` The board put ${id} down: it ${check.wait.words}; you are free: run work next. It comes back first when ${check.wait.on.join(' and ')} ${check.wait.on.length === 1 ? 'is' : 'are'} done, to you when you are free. Remove your task folder for ${id} now with node ${REMOVE_TOOL} <folder> (the next worker makes its own from the branch).` }
}

/** A checkpoint's fields from work step: `{ ok, commit, next }` (commit "none" when not given), or a refusal. */
function checkpointOfBody(body) {
  const commit = line(body.commit ?? '', 60)
  const next = line(body.next ?? '', LINE_CHARS)
  if (commit !== '' && commit.toLowerCase() !== 'none' && !/^[0-9a-f]{4,40}$/i.test(commit)) return refuse(400, '"commit" is the commit hash, or none.')
  if (next === '') return refuse(400, '"next" is the next action, in one line.')
  return { ok: true, commit: commit === '' ? 'none' : commit.toLowerCase() === 'none' ? 'none' : commit, next }
}

/** The asset requests the board keeps (src/assets.mjs), for the waits they stand for (work/assetWait.mjs); none without a folder or when it cannot be read. */
const assetRecordsOf = async w => (typeof w.assets?.dir === 'string' ? listAssets(w.assets.dir).catch(() => []) : [])

/** Pause and resume (spec 2026-10-18): the pause state for the asking chat (pause.mjs `pauseAnswer`), with a line of words. */
async function pauseStateOf(w) {
  const answer = pauseAnswer({ pause: w.store.pause ?? null, items: w.store.items, lanes: w.lanes ?? [], prefix: w.prefix ?? '', chat: w.who, role: w.role, assets: w.store.pause?.state === 'resuming' ? await assetRecordsOf(w) : [] })
  const when = Number.isFinite(answer.since) ? ` since ${stamp(answer.since).slice(11)}` : ''
  return { text: `The board's pause state: ${answer.state}${when}.`, ...answer }
}

/**
 * The person's Pause all and Resume all, and the board's own "running" once every holder is back or 20 minutes after
 * the resume (2026-10-19, pause.mjs `resumeEnds`): pause.json.
 */
async function pauseWrite(body, w) {
  const now = await readPauseFile(w.dir, w.fs)
  // The review of part 1: the person's End resume sets running too, for a chat that will never start.
  const to = { 'pause-all': 'pausing', 'resume-all': 'resuming', resumed: 'running', 'end-resume': 'running' }[w.action]
  // Pausing again keeps the first time; only a resume becomes running.
  if ((to === 'pausing' && now.record?.state === 'pausing') || (to === 'running' && now.record?.state !== 'resuming')) {
    return { ok: true, result: { text: `The pause state stays ${now.record?.state ?? 'running'}.`, pause: now.record, changed: false } }
  }
  // A resume keeps when the pause began, and so does the running after it (the review of Pause 2: the outbox's
  // lines are not late for the time the pause held them).
  const pausedSince = to === 'resuming' && now.record?.state === 'pausing' ? now.record.since : to === 'running' ? now.record?.pausedSince : null
  // 2026-10-19: running keeps when the resume began, where the hold of the outbox's lines ended (only pausing holds);
  // the board's own running keeps who had not started then (a resume that ended by the time), for the banner's hour.
  const resumedSince = to === 'running' ? now.record?.since : null
  const notStarted = w.action !== 'resumed' ? [] : pauseFacts({ pause: now.record, items: w.store.items, lanes: w.lanes ?? [], prefix: w.prefix ?? '', assets: await assetRecordsOf(w) }).waiting
  const record = {
    state: to, since: w.now, by: w.role,
    ...(Number.isFinite(pausedSince) ? { pausedSince } : {}),
    ...(Number.isFinite(resumedSince) ? { resumedSince } : {}),
    ...(notStarted.length > 0 ? { notStarted } : {}),
  }
  const done = await writePause(w.dir, record, w.fs, { expected: now.text })
  if (!done.ok) return refuse(/could not be written/.test(done.why) ? 500 : 409, `${done.why}; try again.`)
  return { ok: true, result: { text: `The pause state is ${to} since ${stamp(w.now).slice(11)}.`, pause: record, changed: true } }
}

/**
 * B1619 (the person, 2026-11-30: "worker 7,8,9,10 need to finish their current work but dont pick up new things so i can remove them"):
 * the person's "Finish its task, then remove" (`leave-after`, from Remove's warning or the limit box, `origin` button or limit). In the
 * store's one queue, the mark is written FIRST (leaving.json, leaving.mjs): its last step is the step it holds, else in the go-live line,
 * else in review with a check owed or back with it (`lastStepAt`; a take that came first makes that step the last one). Then a step given
 * to it and not taken goes back to the list, and every step pinned to it is unpinned, each with a History line. A worker that holds no
 * step is refused: Remove takes it out at once. A leaving.json that can't be read is never written over.
 */
async function leaveAfter(body, w) {
  const named = chatName(line(body.chat, 80), w)
  const chat = named.name
  if (chat === '') return refuse(400, 'Name the worker: chat <name>.')
  if (w.roleOf !== undefined && (w.roleOf(chat) ?? null) !== 'worker') return refuse(409, `${chat} is no worker of the list.`)
  const file = await readLeavingFile(w.dir, w.fs)
  if (file.record.broken !== null) return refuse(409, `${file.record.broken}: mend or remove the file first; nothing was written.`)
  const was = markOf(file.record, chat, w.prefix)
  if (was !== null) return { ok: true, result: { text: `${chat} ${leavesWords(was)} already.`, mark: was, changed: false } }
  const lastStep = lastStepAt(w.store.items, chat, w.prefix)
  if (lastStep === null) return refuse(409, `${chat} holds no step: remove it at once instead.`)
  const appSession = typeof body.appSession === 'string' && /^local_[\w-]{1,80}$/.test(body.appSession) ? body.appSession : null
  const mark = { chat, lastStep, at: w.now, by: w.role, origin: body.origin === 'limit' ? 'limit' : 'button', appSession, filed: null }
  const written = await writeLeaving(w.dir, [...file.record.marks, mark], w.fs, { expected: file.text })
  if (!written.ok) return refuse(/could not be written/.test(written.why) ? 500 : 409, `${written.why}; try again.`)
  const back = []
  const unpinned = []
  const failed = []
  const isPinnedTo = item => valueOf(item, 'Pinned') !== null && plain(valueOf(item, 'Pinned'), w.prefix) === plain(chat, w.prefix)
  // Only the steps given or pinned to it are loaded (rename's openNaming pattern); each is checked again on its loaded text.
  const given = item => kindOf(item) === 'step' && valueOf(item, 'Id') !== lastStep && ((stateOf(item) === 'queued' && isOwner(item, chat, w.prefix)) || (['new', 'refined'].includes(stateOf(item)) && isPinnedTo(item)))
  for (const id of [...w.store.items.values()].filter(given).map(item => valueOf(item, 'Id'))) {
    const found = await load(id, w, { kind: ['step'] })
    if (!found.ok) {
      failed.push(id)
      continue
    }
    if (stateOf(found.item) === 'queued' && isOwner(found.item, chat, w.prefix)) {
      const moved = move(found.item, 'refined', 'server', w, flowCtx(w, [found.item]), ` (back on the list: ${chat} leaves after ${lastStep})`)
      if (!moved.ok) {
        failed.push(id)
        continue
      }
      // Chat 1's review, finding 4: a step given to it that was pinned to it goes back unpinned, or nobody would get it.
      const wasPinned = isPinnedTo(found.item)
      let next = put(put(moved.item, 'Owner', null), 'Waits on', null)
      if (wasPinned) next = said(put(next, 'Pinned', null), w, `unpinned from ${chat}: it leaves after ${lastStep}`)
      const done = await save(ordered(next), found.text, w)
      if (!done.ok) failed.push(id)
      else {
        back.push(id)
        if (wasPinned) unpinned.push(id)
      }
    } else if (['new', 'refined'].includes(stateOf(found.item)) && isPinnedTo(found.item)) {
      const done = await save(ordered(said(put(copy(found.item), 'Pinned', null), w, `unpinned from ${chat}: it leaves after ${lastStep}`)), found.text, w)
      if (done.ok) unpinned.push(id)
      else failed.push(id)
    }
  }
  const more = [back.length === 0 ? '' : ` Back on the list: ${back.join(', ')}.`, unpinned.length === 0 ? '' : ` Unpinned: ${unpinned.join(', ')}.`, failed.length === 0 ? '' : ` Not moved: ${failed.join(', ')}: try again.`].join('')
  return { ok: true, result: { text: `${chat} ${leavesWords(mark)}: it gets nothing new.${more}`, mark, back, unpinned, failed, changed: true } }
}

/**
 * B1619: the end of a mark. `leave-undo` (the person's Undo: the server closes a filed word first, server.mjs), and `leave-end` (the
 * board: its leave came, `why`), both by the chat's name; `leave-filed` (the board) keeps the id and time of the remove word it filed, for
 * the row. Never over a leaving.json that can't be read.
 */
async function leaveChange(body, w) {
  const file = await readLeavingFile(w.dir, w.fs)
  if (file.record.broken !== null) return refuse(409, `${file.record.broken}: nothing was written.`)
  const name = line(body.chat, 80)
  const mark = markOf(file.record, name, w.prefix)
  if (mark === null) return { ok: true, result: { text: `${name || 'That chat'} is not marked to leave.`, changed: false } }
  const others = file.record.marks.filter(one => one !== mark)
  if (w.action === 'leave-filed') {
    const id = line(body.word, 80)
    if (id === '') return refuse(400, 'Name the remove word: word <id>.')
    const written = await writeLeaving(w.dir, [...others, { ...mark, filed: { id, at: w.now } }], w.fs, { expected: file.text })
    return written.ok ? { ok: true, result: { text: `${mark.chat}: its remove word ${id} is filed.`, changed: true } } : refuse(409, `${written.why}; try again.`)
  }
  const written = await writeLeaving(w.dir, others, w.fs, { expected: file.text })
  if (!written.ok) return refuse(409, `${written.why}; try again.`)
  const why = w.action === 'leave-undo' ? 'kept by your Undo: it stays and gets work again' : line(body.why, 200) || 'its leave came'
  return { ok: true, result: { text: `${mark.chat} is no longer marked to leave (${why}).`, mark, changed: true } }
}

/** B299: a picture's name in a few words: its file's name without the folder and the extension. */
const pictureName = path => String(path).split('/').at(-1).replace(/\.[A-Za-z0-9]+$/, '').replace(/[-_]+/g, ' ').trim()
/** B299: where a play link starts the game, in a few words: its settings, else its branch. */
const playWhere = play => {
  const [branch, ...settings] = String(play).split('&')
  const page = settings.find(one => one.startsWith('page='))?.slice(5)
  if (page !== undefined && settings.length === 1) return gamePageLabel(page)
  return settings.length > 0 ? settings.join(', ').replaceAll('=', ' ') : branch
}

/** B507: which goals, steps and asks the board holds, for the places a title names (the ask's own id is no place). */
function placesKnown(w, own) {
  const holds = (id, kind) => id !== own && w.store.items.has(id) && kindOf(w.store.items.get(id)) === kind
  return { isGoal: id => w.hasGoal?.(id) === true, isStep: id => holds(id, 'step'), isAsk: id => holds(id, 'ask') }
}

/**
 * The "For you" block an ask puts in the chat's answer, so chat and board say the same. B299: in the project's form:
 * one numbered item, "**Answer:**" (decide, look) or "**Do:**" (provide, do), the options with the advice ("A or B; I
 * advise B"), the ask's id, kind and step, and under it one link per picture and per play, opening the board
 * (`<boardUrl>/#picture=<path>`, `<boardUrl>/#play=<branch>&<settings>`), then one per place the title names (B507, `places`); without the board's address, the plain path.
 */
export function forYouBlock({ id, of = null, kind, blocking = false, title, options = [], advice = '', pictures = [], play = '', places = [] }, boardUrl = '') {
  const verb = ['provide', 'do'].includes(kind) ? 'Do' : 'Answer'
  const choice = options.length === 0 ? (advice === '' ? '' : ` I advise ${advice}.`) : ` ${options.join(' or ')}${advice === '' ? '' : `; I advise ${advice}`}`
  // Redesign Part 2, its words: what the person reads says "task" for a backlog item (the code keeps "step").
  const under = /^B\d+$/.test(String(of)) ? `task ${of}` : of
  const where = of === null ? `${id}, ${kind}` : `${id}, ${kind}${blocking ? ', blocks ' : ' on '}${under}`
  const link = (label, words, hash, plain) => (boardUrl === '' ? `${label}: ${plain}` : `[${label}: ${words}](${boardUrl}/#${hash})`)
  const extra = [
    ...pictures.map(path => `>    ${link('See the picture', pictureName(path), `picture=${path}`, path)}`),
    ...(play === '' ? [] : [`>    ${link('Play it', playWhere(play), `play=${play}`, play)}`]),
    // B507: a place on the board the title names opens there: a goal, a step, an ask, a tab.
    ...places.map(place => `>    ${boardUrl === '' ? place.label : `[${place.label}](${boardUrl}/${place.hash})`}`),
  ]
  return ['> **For you**', `> 1. **${verb}:** ${title}${choice} (${where})`, ...extra].join('\n')
}

/**
 * A question to the person under a step: a new ask `Q<n>`; a blocking one moves the step to waiting on you. B299: an
 * ask may stand alone (`of` left out: a question the app's form asked while no step is the chat's); `advice` names the
 * option the chat advises; `via: "form"` says the app's question form asked it (the mod files those).
 */
async function ask(body, w, { alone = false } = {}) {
  // Focus 3: an ask of a goal (the partner's question on the focus) stands under no step; its Of names the goal.
  const goal = typeof body.of === 'string' && GOAL_ID.test(body.of) ? body.of : null
  // The review: only the partner asks of a goal, and only of one in the goal map (`hasGoal`, from the board). 2026-10-24:
  // and the board itself, for its goal guard's ask before an evaluation (Fable or Opus, src/goalGuard.mjs `fableAskOf`).
  if (goal !== null && w.role !== 'advisor' && w.role !== 'server') return refuse(403, 'Only the partner asks of a goal; ask under a step.')
  if (goal !== null && w.hasGoal?.(goal) !== true) return refuse(409, `${goal} is not in the goal map.`)
  const isGiven = !(body.of === undefined || body.of === null || body.of === '')
  // Your words (2026-10-30, Q520 stood under no step, so the person's answer never reached B497): an ask with no step from
  // a worker or the partner that holds one step is that step's (`stepOfAskBy`), so the person's answer lands on it.
  // One question per task (2026-10-31): the step the ask's words name, else the chat's card step, else its held step (`stepOfAsk`).
  const held = goal === null && !isGiven && !alone && ['worker', 'advisor'].includes(w.role) ? stepOfAskBy(w, [...lines(body.title), ...lines(body.context ?? body.text)]) : null
  let isAlone = goal !== null || (!isGiven && held === null)
  let of = isAlone ? { ok: true, item: null, text: null } : await load(isGiven ? body.of : held, w, { kind: ['step'] })
  // A step the board found that refuses the ask (it cannot be read): the ask stands alone, as before.
  if (!of.ok && !isGiven) [isAlone, of] = [true, { ok: true, item: null, text: null }]
  if (!of.ok) return of
  // T20.1 (the board's signals lead, 2026-11-04: Q621 showed B966's picture but was filed of B942, another step its worker held, so the
  // person's "no" counted against the wrong step): a worker's ask whose pictures all sit under one step's folder in the project's picture
  // folder (`pictureStepOf`) is filed of that step when the chat holds, or held, it; when it holds neither step, it is refused.
  let placed = null
  // T5.2 A6a (chat 1's review): the pictures in the stored form first (a chat names them from its own folder), so the step they belong to
  // is read from the same paths the ask is filed with.
  const pictures = (Array.isArray(body.pictures) ? body.pictures : typeof body.pictures === 'string' ? body.pictures.split(',') : []).map(one => line(one, 200)).filter(Boolean).slice(0, 8)
    .map(one => (typeof w.storedPicture === 'function' ? w.storedPicture(one) : one))
  const named = !isAlone && w.role === 'worker' ? pictureStepOf(pictures, w.shownFolders?.[0]) : null
  if (named !== null && named !== valueOf(of.item, 'Id')) {
    const that = w.store.items.get(named)
    if (that !== undefined && kindOf(that) === 'step' && heldByChat(that, w)) {
      const moved = await load(named, w, { kind: ['step'] })
      if (!moved.ok) return moved
      placed = { from: valueOf(of.item, 'Id'), to: named }
      of = moved
    } else if (!heldByChat(of.item, w)) {
      return refuse(409, `Its pictures are ${named}'s but you ask under ${valueOf(of.item, 'Id')}, and you hold neither: ask under the step you hold, with its own pictures.`)
    }
  }
  const holder = isAlone ? null : valueOf(of.item, 'Owner')
  // T9.1.1: and the worker that checks the step (it holds, or held, its Quality Assurance task) asks the person under it, for a
  // point only they can judge.
  if (holder !== null && !['main', 'advisor', 'person'].includes(w.role) && !isOwner(of.item, w.who, w.prefix) && !isCheckerOf(of.item, w)) {
    if (!isGiven) return ask(body, w, { alone: true })
    return refuse(409, `${valueOf(of.item, 'Id')} is ${holder}'s: only ${holder}, the main chat, the partner or the person asks under it.`)
  }
  const kind = body.kind ?? 'decide'
  if (!ASK_KINDS.includes(kind)) return refuse(400, `"kind" is ${ASK_KINDS.join(', ')}.`)
  // Focus 3, the review: a blocking ask holds a step only when the chat that holds it asks; the partner's or the main
  // chat's ask under a worker's step is not blocking for it, so the step never waits on an ask its owner cannot close.
  const isHolder = holder !== null && isOwner(of.item, w.who, w.prefix)
  let blocking = (body.blocking === true || body.blocking === 'yes') && (isAlone || holder === null || isHolder)
  const via = ['form', 'chat'].includes(body.via) && w.role !== 'person' ? body.via : null
  // B452: an ask leads with its title, the question itself in at most 12 words, and carries its context apart: "title"
  // and "text" (or "context"); without "title", the first line of "text" is the title. The mod's own asks (`via`) keep
  // their words as they came: their title is their question (`askTitleOf`).
  const given = line(body.title, TEXT_CHARS)
  const repeats = one => given !== '' && line(one, TEXT_CHARS).toLowerCase().startsWith(given.toLowerCase())
  const context = lines(body.context ?? body.text).map(one => (repeats(one) ? line(one, TEXT_CHARS).slice(given.length).trim() : one)).filter(one => one.trim() !== '')
  const text = given === '' ? context : [given, ...context]
  if (text.length === 0) return refuse(400, 'Say what you ask in "title", the question itself, and its context in "text".')
  // No landing asks (2026-11-09; the live Q701, and Q686 to Q690: Autopilot's yes to a chat's own ask landed B1079 and B1071 without
  // chat 1's go or the person's yes): a chat never asks the person or Autopilot to land, merge to main, go live or put a step's work
  // live; it tells chat 1 (src/work/landingAsk.mjs; Autopilot routes one filed anyway to the person). Before the title's shape: a
  // shorter title would only meet this refusal next.
  if (!['person', 'server'].includes(w.role)) {
    const lands = landingAskOf([...text, ...lines(body.options, LINE_CHARS, { perEntry: true })].join(' '))
    if (lands !== null) return refuse(409, `${LANDING_ASK_WHY} (refused: "${line(lands, 160)}")`)
  }
  const problem = via === null && w.role !== 'person' ? titleProblem(line(text[0], TEXT_CHARS)) : null
  if (problem !== null) return refuse(400, given === '' ? `An ask leads with its "title"; without one, the first line of "text" is the title. ${problem}` : problem)
  // B474: the chat asked this already, under the same step or goal, and it stands open or was answered a moment ago
  // (the P3 questions filed four times each, Q236 to Q248; Q160 and Q162): the person is not asked it twice.
  if (via === null && w.role !== 'person') {
    const mine = [...w.store.items.values()].filter(one => kindOf(one) === 'ask' && isOwner(one, w.who, w.prefix) && !isHeld(one)
      && (stateOf(one) === 'open' || (stateOf(one) === 'answered' && w.now - closedMsOf(one) <= JUST_ANSWERED_MS)))
    const same = openRepeat(text.join(' '), isAlone ? goal : valueOf(of.item, 'Id'), mine.map(repeatFactsOf))
    if (same !== undefined) {
      const found = w.store.items.get(same.id)
      const who = { partner: 'the partner', autopilot: 'the board\'s Autopilot', main: 'the main chat' }[valueOf(found, 'Answered by')] ?? 'the person'
      const answered = stateOf(found) === 'answered' ? ` and ${who} answered it: ${(found.sections.get('Answer') ?? []).join(' ').slice(0, 200)}` : ' and it stands open'
      return refuse(409, `${same.id} asks this already${answered}. Wait for its answer or use it; to ask it anew, withdraw ${same.id} first.`)
    }
  }
  // Your words (2026-10-30, Q530 asked what the person had answered in Q520 four minutes before): a chat's question the
  // person answered on the step already is refused with their answer. Not the app's question form (it stands before the
  // person in the chat whatever the board files) and never the board's own asks. The question itself (its title), not
  // its context: a new question whose context quotes the earlier one, as the refusal tells the chat to, is not refused.
  if (!isAlone && via !== 'form' && !['person', 'server'].includes(w.role)) {
    const before = answeredBefore(of.item, text[0])
    if (before !== null) {
      const stepId = valueOf(of.item, 'Id')
      return { ...refuse(409, `${stepId}: the person answered this already on ${before.at}${before.ask === null ? '' : ` (${before.ask})`}: "${line(before.answer, 600)}". Act on their answer; ask only what is new, and quote their answer.`), answeredBefore: before }
    }
  }
  // One question per task (2026-10-31): a quality checker never asks the person about the step it checks; its question goes
  // to the builder's open ask as a line, else it is kept as an ask: point of its check.
  const qaHeld = !isAlone && via !== 'form' && !['person', 'server'].includes(w.role) ? qaHeldFor(w, valueOf(of.item, 'Id')) : null
  if (qaHeld !== null && !(await joinOpenAskOf(w, of.item, kind, text, { anyKind: true })).found) {
    return keepAsAskPoint(qaHeld, of.item, text, w)
  }
  const options = lines(body.options, LINE_CHARS, { perEntry: true }).slice(0, 8)
  // T20.1 (the person's "Yes, fold them", 2026-11-04), while Autopilot is on: the app's form is not filed again while the chat's own ask
  // with the same words stands open (the live Q629 and Q632: the mod filed the same popup twice, 46 minutes apart): the first is kept.
  const isChatAsk = w.autopilot === true && !['person', 'server'].includes(w.role)
  const repeated = isChatAsk && via === 'form' ? formRepeatOf(w, text, options) : undefined
  if (repeated !== undefined) return askedAgain(repeated, w)
  // And an ask that asks nothing (the live Q626, "Nothing is required.") is no ask: filed closed, its words kept as information.
  if (isChatAsk && asksNothingOf(askShape({ owner: w.who, kind, of: isAlone ? goal : valueOf(of.item, 'Id'), options, advice: line(body.advice, 120), via, text })) !== null) {
    return askedNothing({ of: of.item, kind, text, options, play: line(body.play, 300), via, goal }, w)
  }
  // 2026-10-24: a picture the board cannot show is refused here, with where to put it, so the person never meets a
  // link that opens nothing (Worker 1 linked one in its worktree). The mod's own asks (`via`) keep theirs as they came.
  // An ask filed from a chat's For you block (`via`) keeps its question: a picture outside is copied in instead (Q311).
  if (via !== null && typeof w.pictureProblem === 'function' && typeof w.adoptPicture === 'function') {
    const subject = String((isAlone ? goal : valueOf(of.item, 'Id')) ?? 'asks').toLowerCase()
    for (const [n, path] of pictures.entries()) {
      if ((await w.pictureProblem(path)) === 'outside') pictures[n] = (await w.adoptPicture(path, subject)) ?? path
    }
  }
  if (via === null && typeof w.pictureProblem === 'function') {
    for (const path of pictures) {
      const problem = await w.pictureProblem(path)
      if (problem === 'missing') return refuse(400, `There is no picture at ${path}: make it first, then ask.`)
      if (problem === 'outside') {
        const subject = String((isAlone ? goal : valueOf(of.item, 'Id')) ?? 'asks').toLowerCase()
        const name = path.replace(/\\/g, '/').split('/').pop()
        // The first shown folder is the settings' own picture folder (pictureRoots), the place for a step's pictures.
        // T5.2 A6a: the folders as the chat reaches them from its own folder (today the stored names themselves).
        const folders = w.shownFoldersWords ?? w.shownFolders ?? []
        const example = folders.length === 0 ? '' : `, for example to ${folders[0]}/${subject}/${name}`
        return refuse(400, `The board cannot show ${path}: it shows pictures only from ${folders.length === 0 ? 'the settings\' picture folders' : folders.join(', ')} in the project's folder. Copy it there${example}, and ask again with that path.`)
      }
    }
  }
  let play = line(body.play, 300)
  // B1133: a play link the game's page opener would refuse never reaches the person (Q722: "page=animlab" opened as "no page of the game").
  const playWrong = play === '' ? null : playProblem(play)
  if (playWrong !== null) return refuse(400, `play: ${playWrong}`)
  const advice = line(body.advice, 120)
  // B675: an ask that sends the person to a page of the game ("the sound board", its address) carries the link itself:
  // the game of the step's branch (else main), the page named. A play the worker gave stays.
  const asked = [...text, ...options, advice].join(' ')
  const page = play === '' ? gamePageIn(asked) : null
  if (page !== null) {
    const branch = isAlone ? null : valueOf(of.item, 'Branch')
    play = `${typeof branch === 'string' && /^[\w][\w./-]{0,120}$/.test(branch) && !branch.includes('..') && !isNoBranch(branch) ? branch : 'main'}&page=${page}`
  }
  // An address the board cannot turn into a link, with no play and no picture: said to the worker, nothing refused.
  const unlinked = ['do', 'look'].includes(kind) && play === '' && pictures.length === 0 ? localAddressIn(asked) : null
  const unlinkedNote = unlinked === null ? '' : `

Note: ${unlinked} is no link the person can open (the game runs only while the board has started it). File the ask again with play ("<branch>&page=<page>" or "<branch>&screen=<screen>") instead of an address.`
  // Partner answers (2026-10-19): a detail question goes to the partner first; the person sees it only once handed on.
  // T9.1.1: and never the ask of the worker that checks the step: an `ask:` point is a look only the person can judge.
  const byChecker = !isAlone && isCheckerOf(of.item, w)
  // Autopilot (2026-10-31): the partner's answers count as on, and every ask a chat files is routed at once, as the board's
  // sweep would route it (src/work/autopilot.mjs); the app's question form stays the person's, in its chat.
  const setting = w.autopilot === true ? { on: true } : w.store.partnerAnswers
  const pilot = w.autopilot === true && !['person', 'server'].includes(w.role) && via !== 'form'
    ? autopilotRoute(askShape({ owner: w.who, kind, of: isAlone ? goal : valueOf(of.item, 'Id'), options, advice, via, text, pictures, play }), routeCtx(w))
    : null
  // 2026-11-08 (the person about Q692: "i also dont understand what its asking me"): a look kept for the recap (`pilot.kept`) carries
  // Context, Problem, Approve and Send back as four lines (src/work/lookForm.mjs); without them it is refused, with the block filled in.
  if (pilot?.kept === true && !isLookForm(lookFormOf(text))) {
    const stepId = isAlone ? pilot.step ?? null : valueOf(of.item, 'Id')
    const stepItem = stepId === null ? undefined : w.store.items.get(stepId)
    return { ...refuse(409, lookFormRefusal({ step: stepItem === undefined ? null : { id: stepId, title: valueOf(stepItem, 'Title') ?? '' }, text })), lookForm: true }
  }
  // An ask under no step that names a step of the focus goal's recap (`pilot.step`) is put under that step by the board's pass
  // (`routeAsk`): filed without a route here, so nothing is routed to a recap it has no step in. Its chat is told what it is
  // told of any ask the board has not routed (the normal "For you" block, below) before the pass puts it under the step.
  const route = pilot?.step !== undefined ? null : pilot?.to ?? (routesToPartner({ setting, role: w.role, kind, options, advice, via, byChecker }) ? 'partner' : null)
  // The coordinator's ruling (2026-10-31): an ask that waits for the goal's recap holds no worker: Blocking no, the step goes on.
  const isFreed = route === 'recap' && blocking
  if (isFreed) blocking = false
  // One question per task: a second question on a step that has the person's open ask joins that ask as a line.
  if (!isAlone && via !== 'form' && !blocking && (route === null || (pilot !== null && route === 'person')) && !['person', 'server'].includes(w.role)) {
    const joined = await joinOpenAskOf(w, of.item, kind, text, { anyKind: qaHeld !== null, options, advice, pictures, play, qa: qaHeld !== null })
    if (joined.found) {
      // Rule 15: a question that joins another chat's ask is a re-ask too: this chat's held asks under the goal end with it.
      const target = joined.done?.result?.merged
      if (typeof target === 'string' && !['person', 'server'].includes(w.role)) await endHoldByReask(w, reasksOf(body, text), target)
      return joined.done
    }
  }
  // A worker's look with pictures of a step of the focus goal (the ruling on v2, 2026-11-02) is a kept look from its filing: its kept line.
  const card = route === 'recap' && pilot?.kept === true ? KEPT_LOOK_WORDS : pilot?.earlier === undefined ? null : earlierCardWords(pilot.earlier)
  const made = await makeAsk(w, { of: of.item, kind, blocking, text, options, advice, pictures, play, via, goal, route, pilot: pilot !== null, freed: isFreed, card, placedWhy: placed === null ? null : `filed of ${placed.to}, the step its pictures name (${placed.from} was given)` })
  if (!made.ok) return made
  const { question, id, title } = made
  const stepId = isAlone ? null : valueOf(of.item, 'Id')
  const block = route === 'partner'
    ? `${id} goes to your partner first: it answers it for the person (normally with your advice) or hands it to them. Nothing is for the person now, so do not ask it in your answer: the answer comes to this chat as the person's would.`
    : route !== null && route !== 'person' ? autopilotFiledWords(id, route)
      : forYouBlock({ id, of: stepId ?? goal, kind, blocking, title, options, advice, pictures, play, places: placesIn([title, ...options, advice].join(' '), placesKnown(w, id)) }, w.boardUrl ?? '')
  const routed = route === null ? {} : { route }
  // Rule 15: the chat re-asks what the person's words held: the held ask under the same step or goal is withdrawn, re-asked as this one.
  const endHold = () => (['person', 'server'].includes(w.role) || via === 'form' ? null : endHoldByReask(w, reasksOf(body, text), id))
  if (isAlone) {
    await endHold()
    return changed(question, `${block}${unlinkedNote}`, routed)
  }
  // The ruling: the step reads that it waits for the goal's recap, so the goal demo is asked with it and gives it its own row.
  let item = said(underStep(of.item, [`Asked ${id} (${kind}${blocking ? ', blocking' : ''}): ${title}`, ...(route === 'recap' ? [recapVerdictWords('waits', id)] : [])]), w, `asked ${id}`)
  let moved = ''
  if (blocking && isHolder && stateOf(item) === 'in progress') {
    const waits = move(item, 'waiting on you', w.role, w, flowCtx(w, [item, question]))
    if (waits.ok) item = waits.item
    else moved = ` (${stepId} stays ${stateOf(item)}: ${waits.why})`
  }
  const done = await save(item, of.text, w)
  if (!done.ok) return done
  await endHold()
  // Your words: the step holds the person's words: the answer ends saying so, so the chat reads them before it goes on.
  const words = yourWordsLine(of.item)
  const placedNote = placed === null ? '' : `\n\nNote: its pictures are ${placed.to}'s, so it is filed of ${placed.to}, not ${placed.from}: the person's answer counts for ${placed.to}.`
  return changed(question, `${block}${moved}${unlinkedNote}${placedNote}${words === '' ? '' : `\n${words}`}`, { ...routed, ...(isGiven ? {} : { of: stepId }), ...(placed === null ? {} : { placed }) })
}

/**
 * The held asks a new ask names as the ones it asks again: `why` ("re-asks Q711", the one field the Workers mod forwards), `reasks`
 * (for a later mod), or "re-asks Q711" / "replaces Q711" in its title or words. An unrelated question never ends a hold: the chat
 * would lose the one the person's words held (it files Q716 before it reads the word, Q711 is withdrawn, and nobody asks it again).
 */
function reasksOf(body, text) {
  const words = [body.why, body.reasks, body.title, ...text].map(one => String(one ?? '')).join(' ')
  const named = [...words.matchAll(/\b(?:re-?asks?|replaces?)\s+(Q\d+)\b/gi)].map(one => one[1].toUpperCase())
  const listed = (Array.isArray(body.reasks) ? body.reasks : [body.reasks]).map(one => String(one ?? '').trim().toUpperCase()).filter(one => /^Q\d+$/.test(one))
  return new Set([...named, ...listed])
}

/**
 * Rule 15: the hold ends when the asking chat asks the held ask again, naming it (`reasksOf`): each such ask of this chat that is held
 * is withdrawn with `re-asked as <new>`, one History line on each; the new ask is routed as any new ask. A fault is never the new ask's.
 */
async function endHoldByReask(w, named, newId) {
  const held = [...w.store.items.values()].filter(one => isHeld(one) && named.has(valueOf(one, 'Id')) && isOwner(one, w.who, w.prefix) && valueOf(one, 'Id') !== newId)
  for (const one of held) {
    const id = valueOf(one, 'Id')
    const done = await withdraw({ id, why: `re-asked as ${newId}` }, w)
    if (!done.ok) continue
    const fresh = await load(newId, w, { kind: ['ask'] })
    if (fresh.ok) await save(said(copy(fresh.item), w, `re-asked: replaces ${id}, which was held for the person's words`), fresh.text, w)
  }
}

/**
 * Your words (2026-10-30) and one question per task (the person, 2026-10-31): the step an ask that names none stands under,
 * in this order: a held step its words name by id; a held step it names by goal or title words, when only one does; the
 * chat's card step at that moment (`w.cardStepOf`, the lane's task as the board knows it); the chat's one step in progress,
 * else its one held step (`HELD`: taken, in progress, waiting on you or in review; B497 was in review when Q520 was asked).
 * A Quality Assurance task stands for the step it checks: the person's words belong on that one. Null when none fits.
 */
function stepOfAskBy(w, words) {
  return stepOfAsk({ items: w.store.items, mine: heldStepsOf(w), words, cardStep: w.cardStepOf?.(w.who) ?? null })
}

/** The steps (and Quality Assurance tasks) the chat holds: taken, in progress, waiting on you or in review. */
const heldStepsOf = w => [...w.store.items.values()].filter(one => kindOf(one) === 'step' && HELD.includes(stateOf(one)) && isOwner(one, w.who, w.prefix))

/** The Quality Assurance task the chat holds for the step `stepId`, or null. */
const qaHeldFor = (w, stepId) => heldStepsOf(w).find(one => isQaTask(one) && valueOf(one, 'Checks') === stepId) ?? null

/** An item with the lines added to its section `name`; a section new to it stands before its History. */
function withLines(item, name, added) {
  const lines = [...(item.sections.get(name) ?? []), ...added]
  const sections = new Map()
  const isNew = !item.sections.has(name)
  for (const [key, kept] of item.sections) {
    if (isNew && key === 'History') sections.set(name, lines)
    sections.set(key, key === name ? lines : kept)
  }
  if (!sections.has(name)) sections.set(name, lines)
  return { ...item, head: new Map(item.head), sections }
}

/**
 * A Quality Assurance task's question about the step it checks, not filed for the person: kept as an "ask:" point on the
 * task (`checked` adds it to the check's points when the checker leaves it out), so the person is asked once, in the
 * builder's question or by the checker after its check.
 */
async function keepAsAskPoint(qa, step, text, w) {
  const qaId = valueOf(qa, 'Id')
  const stepId = valueOf(step, 'Id')
  const found = await load(qaId, w, { kind: ['step'] })
  if (!found.ok) return found
  const next = said(withLines(found.item, 'Ask points', [`- ${line(text[0], 300)}`]), w, `ask point kept for the check of ${stepId}: ${line(text[0], 120)}`)
  const done = await save(next, found.text, w)
  if (!done.ok) return done
  return changed(next, `Not filed for the person: you check ${stepId}, and a quality checker never asks about the task it checks. It is kept as an ask: point of your check (${qaId}); put it in work checked ${stepId} as "ask: ..." (the board adds it if you leave it out). The person is asked once, in the builder's question.${yourWordsLine(step) === '' ? '' : `
${yourWordsLine(step)}`}`, { kept: qaId, step: stepId })
}

/**
 * One question per task: when another chat has an open ask of the person under the step, the new ask joins it as a line
 * ("Also from <who>: ..."; from a quality check, "Also from the quality check (<who>): ..."), with its options, advice,
 * pictures and play. `{ found: false }` when there is none; without `options` it only looks (`found`).
 */
async function joinOpenAskOf(w, step, kind, text, { anyKind = false, options, advice = '', pictures = [], play = '', qa = false } = {}) {
  const stepId = valueOf(step, 'Id')
  const target = joinTarget(w.store.items, stepId, { who: w.who, kind, anyKind, isMine: (one, chat) => isOwner(one, chat, w.prefix) })
  if (target === undefined) return { found: false }
  if (options === undefined) return { found: true }
  const id = valueOf(target, 'Id')
  const asker = bare(valueOf(target, 'Owner') ?? 'another chat', w.prefix ?? '')
  const found = await load(id, w, { kind: ['ask'] })
  if (!found.ok) return { found: true, done: found }
  const alike = isAlike(text.join(' '), askTextOf(found.item), STILL_OPEN)
  const label = qa ? `the quality check (${bare(w.who, w.prefix ?? '')})` : bare(w.who, w.prefix ?? '')
  let next = found.item
  if (!alike) {
    next = withLines(next, 'Text', [`Also from ${label}: ${line(text[0], 300)}`, ...text.slice(1, 4).map(one => `  ${line(one, 300)}`),
      ...(options.length === 0 ? [] : [`  Options: ${options.join(' | ')}`]), ...(advice === '' ? [] : [`  Advised: ${advice}`])])
    const shown = (valueOf(next, 'Pictures') ?? '').split(', ').filter(Boolean)
    const more = pictures.filter(one => !shown.includes(one))
    if (more.length > 0) next = put(copy(next), 'Pictures', [...shown, ...more].slice(0, 8).join(', '))
    if (play !== '' && (next.sections.get('Play') ?? []).length === 0) next = withLines(next, 'Play', [play])
  }
  next = said(next, w, alike ? `${label} asked the same: ${line(text[0], 120)}` : `also from ${label}: ${line(text[0], 120)}`)
  const done = await save(next, found.text, w)
  if (!done.ok) return { found: true, done }
  const words = alike
    ? `${id} asks this already (${asker} asked it under ${stepId}); nothing was added.`
    : `${id} is open for the person already, under ${stepId} (asked by ${asker}): your question is added to it as a line, so the person answers once. Nothing new is filed; wait for its answer.`
  return { found: true, done: changed(next, words, { merged: id, step: stepId }) }
}

/**
 * Autopilot (2026-10-31): an ask as the routing reads it, before it is written (`autopilotRoute` takes the store's items): its
 * asking chat, kind, step or goal, options, advice, Via, pictures and words.
 */
function askShape({ owner, kind, of = null, options = [], advice = '', via = null, text = [], pictures = [], play = '' }) {
  return {
    head: new Map([['Kind', 'ask'], ['Title', line(askTitleOf(text).title, 200)], ['State', 'open'], ['Owner', owner], ['Asks', kind], ...(of === null ? [] : [['Of', of]]),
      ...(options.length === 0 ? [] : [['Options', options.join(' | ')]]), ...(advice === '' ? [] : [['Advice', advice]]), ...(via === null ? [] : [['Via', via]]),
      ...(pictures.length === 0 ? [] : [['Pictures', pictures.join(', ')]])]),
    sections: new Map([['Text', text], ...(play === '' ? [] : [['Play', [play]]])]),
  }
}

/**
 * T20.1 (the board's signals lead, 2026-11-04, the live Q621): the step whose folder in the project's picture folder (`folder`, the first of the
 * settings' shown folders, as the picture links use it) holds all of an ask's `pictures` ("<folder>/B966/first-look.png"), or null: none
 * given, a picture elsewhere, or pictures of two steps.
 */
function pictureStepOf(pictures, folder) {
  if (typeof folder !== 'string' || folder === '') return null
  const given = (Array.isArray(pictures) ? pictures : typeof pictures === 'string' ? pictures.split(',') : []).filter(one => typeof one === 'string' && one.trim() !== '')
  const start = `${folder.replace(/\/+$/, '')}/`.toLowerCase()
  const steps = new Set()
  for (const one of given) {
    const path = one.trim().replace(/\\/g, '/').toLowerCase()
    const found = path.startsWith(start) ? path.slice(start.length).match(/^(b\d+)\//) : null
    if (found === null) return null
    steps.add(found[1].toUpperCase())
  }
  return steps.size === 1 ? [...steps][0] : null
}

/**
 * T20.1: whether the chat holds the step (its owner, or the worker that checks it) or held it (its History has a take by the chat, and
 * nobody else owns it now: an ask under a step another chat holds is refused as it always was).
 */
// B1714 (entry 2 of logs/b1642-other-patterns.md): a take is the chat's own move to or from taken (reportLines.mjs `moveOf`: "queued →
// taken", "taken → in progress"), never the word "taken" anywhere in its line ("hand-taken branch" in a checkpoint). Failing would look
// like: a chat that never took the step files an ask under it once nobody owns it, or a chat that took it is refused.
function heldByChat(step, w) {
  if (valueOf(step, 'Owner') !== null) return isOwner(step, w.who, w.prefix) || isCheckerOf(step, w)
  return (step.sections.get('History') ?? []).some(one => {
    const move = moveOf(one)
    const who = writerOf(one)
    return move !== null && (move.to === 'taken' || move.from === 'taken') && who !== null && plain(who, w.prefix) === plain(w.who, w.prefix)
  })
}

/**
 * T20.1 (the person's "Yes, fold them", 2026-11-04), while Autopilot is on: the open ask of the app's form of the same chat with the same
 * words and options (the live Q629 and Q632), or undefined. The oldest, so the first stays the one that is kept.
 */
function formRepeatOf(w, text, options) {
  const same = words => String(words ?? '').replace(/\s+/g, ' ').trim().toLowerCase()
  const mine = same(text.join(' '))
  return [...w.store.items.values()]
    .filter(one => kindOf(one) === 'ask' && stateOf(one) === 'open' && valueOf(one, 'Via') === 'form' && isOwner(one, w.who, w.prefix)
      && same((one.sections.get('Text') ?? []).join(' ')) === mine && same(valueOf(one, 'Options') ?? '') === same(options.join(' | ')))
    .sort((a, b) => byId(valueOf(a, 'Id'), valueOf(b, 'Id')))[0]
}

/** T20.1: the app's form asked the same again: the first ask is kept and its History notes "asked again HH:MM" (the mod may file it every time). */
async function askedAgain(first, w) {
  const id = valueOf(first, 'Id')
  const found = await load(id, w, { kind: ['ask'] })
  if (!found.ok) return found
  const next = said(copy(found.item), w, `asked again ${stamp(w.now).slice(-5)}`)
  const done = await save(next, found.text, w)
  return done.ok ? changed(next, `${id} asks this already: it stays the one ask, nothing new was filed.`, { merged: id }) : done
}

/**
 * T20.1: the words of an ask that asks nothing go to the Information list once, from the chat that wrote them, about the ask
 * (a note to the person, `makeNote`): the ask is closed already, so a note the board could not write is the only loss.
 */
async function informNote(w, id, owner, text) {
  return makeNote(w, 'you', text.slice(0, 6), id, null, owner === null ? w.who : bare(owner, w.prefix ?? ''))
}

/** T20.1 (the live Q626, "Nothing is required."): an ask that asks nothing is filed closed (withdrawn: "it asks nothing: information only"), its words in the Information list. */
async function askedNothing({ of, kind, text, options, play, via, goal }, w) {
  const made = await makeAsk(w, { of, kind, blocking: false, text, options, play, via, goal, closedWhy: ASKS_NOTHING_WHY })
  if (!made.ok) return made
  await informNote(w, made.id, w.who, text)
  return changed(made.question, `${made.id} asks nothing, so the board kept your words as information for the person and closed it. Nothing is for the person now: do not ask it again.`, { informed: true })
}

/**
 * T20.1: an open ask that asks nothing, closed by the board's pass (withdrawn, the why "it asks nothing: information only"), and its words
 * put in the Information list. The ask first, then its note: a note that fails to write leaves the words in the closed ask. True when closed.
 */
async function closeAsksNothing(item, w) {
  const id = valueOf(item, 'Id')
  const done = await withdraw({ id, why: ASKS_NOTHING_WHY }, { ...w, role: 'person' })
  if (!done.ok) return false
  await informNote(w, id, valueOf(item, 'Owner'), item.sections.get('Text') ?? [valueOf(item, 'Title') ?? id])
  return true
}

/** Autopilot: what the routing reads of the board: each chat's role, the store's items, the focus goal, the chats' title start. */
const routeCtx = w => ({ roleOf: name => w.roleOf?.(name) ?? null, items: w.store.items, focusGoal: w.focusGoal ?? null, focusHasDemo: w.focusHasDemo === true, recapSteps: w.recaps ?? [], focusSteps: w.focusSteps ?? null, prefix: w.prefix ?? '', now: w.now })

/** Autopilot: what the asking chat is told of an ask routed away from the person at once. */
function autopilotFiledWords(id, route) {
  if (route === 'advice') return `${id}: Autopilot is on, so the board takes your advice as the answer; it stands in the daily note with an Undo. Nothing is for the person now, so do not ask it in your answer.`
  if (route === 'recap') return `${id} waits for the goal's recap (Autopilot): the person judges it there, and the step stays as it is. Nothing is for the person now, so do not ask it in your answer: the recap's answer comes to this chat.`
  return `${id} goes to the main chat (Autopilot): it does it if a chat can, else hands it to the person. Nothing is for the person now, so do not ask it in your answer: the answer comes to this chat.`
}

/** B299: writes a new ask `Q<n>` (under the step `of`, an item, or alone): `{ ok, question, id, title }`. */
async function makeAsk(w, { of = null, kind, blocking = false, text, options = [], advice = '', pictures = [], play = '', via = null, goal = null, route = null, title: given = null, owner = undefined, pilot = false, freed = false, card = null, closedWhy = null, placedWhy = null }) {
  const id = await nextId(w.dir, 'Q', w.fs)
  // B452: the question its words lead with (a title over 12 words came from the mod's form or a "For you" block).
  // B462: a refine question gives its own, found before its advice.
  const title = line(given ?? askTitleOf(text).title, 200)
  let question = ordered({
    // B883: `owner` null: no chat asked it (the board's card for the person), so nobody is woken by its answer.
    head: new Map([['Id', id], ['Kind', 'ask'], ['Title', title], ['State', 'open'], ['Owner', owner === null || w.role === 'person' ? '-' : w.who], ['Activity', of === null ? '-' : valueOf(of, 'Activity') ?? '-'],
      ['Since', stamp(w.now)], ['Filed', String(w.now)], ['Pictures', pictures.length === 0 ? '-' : pictures.join(', ')], ['Asks', kind], ['Blocking', blocking ? 'yes' : 'no'], ['Of', of === null ? goal ?? '-' : valueOf(of, 'Id')],
      ['Options', options.length === 0 ? '-' : options.join(' | ')], ['Advice', advice === '' ? '-' : advice], ['Via', via ?? '-'], ['Route', route ?? '-']].filter(([, value]) => value !== '-')),
    sections: new Map([['Text', text], ...(play === '' ? [] : [['Play', [play]]]), ...(card === null ? [] : [['Route', [card]]])]),
    problem: null,
  })
  question = said(question, w, `asked (${kind}${blocking ? ', blocking' : ''}${via === 'form' ? ', with the app\'s question form' : via === 'refine' ? ', refining' : via === 'chat' ? ', from its "For you" block' : ''})${route === 'partner' ? ': to the partner first' : ''}`)
  // Autopilot: the route's one line, as the board's sweep writes it.
  if (pilot && route !== null) question = appendHistory(question, 'server', routedWords(route), w.now)
  if (freed) question = appendHistory(question, 'server', RECAP_GOES_ON, w.now)
  if (placedWhy !== null) question = appendHistory(question, 'server', placedWhy, w.now)
  // T20.1: an ask that asks nothing is filed closed at once (withdrawn, with its why), in the one write.
  if (closedWhy !== null) question = ordered(appendHistory(put(question, 'State', 'withdrawn'), 'server', `withdrawn: ${closedWhy}`, w.now))
  const wrote = await save(question, null, w)
  return wrote.ok ? { ok: true, question, id, title } : wrote
}

/** Part C: at most this many reference pictures go with an asset request. */
const ASSET_PICTURES = 8
/** F21: the states of a step whose holder's request without `of` is filed under it (src/work/assetWait.mjs `AT_WORK`). */
const ASSET_AT_WORK = ['taken', 'in progress']

/**
 * Part C of the asset providers (spec 2026-11-01, part 4; spec 2026-10-25, part 2): a chat asks the board for an asset,
 * `asset` with `kind` (visual, music, sound effect), `text` (what it should show or sound like), `pictures` (reference
 * pictures: whole paths, or paths in the project), `of` (its step) and `follows` (the earlier request A<n> of the same
 * kind, for its next iteration). The board keeps the request (src/assets.mjs) and routes it to the provider the person
 * chose for the kind on the Settings tab (`w.assets.providerOf(kind)`, src/providers/index.mjs `providerFor`). It answers at
 * once with `{ id, place, provider, mode, folder }`:
 *   auto    the request waits in the board's queue (src/assetQueue.mjs) at `place`; the chat is told when it is ready
 *   person  the provider's ask of kind provide is filed for the person, in the board's name (`ask`); ready once a file lands
 *   pick    the library's folder (`pick`); the chat names its pick with `asset`, `id` and `picked`
 * `w.assets` (the server's): `{ dir, project, providerOf(kind) → { provider, folder } | null, tools() }`.
 */
async function asset(body, w) {
  const assets = w.assets ?? null
  if (assets === null || typeof assets.dir !== 'string') return refuse(409, 'This board keeps no asset requests.')
  if (body.picked !== undefined && body.picked !== null && body.picked !== '') return assetPicked(body, w, assets)
  const kind = typeof body.kind === 'string' ? body.kind.trim() : ''
  if (!ASSET_KINDS.includes(kind)) return refuse(400, `"kind" is ${ASSET_KINDS.join(', ')}.`)
  const text = lines(body.text).join('\n').trim().slice(0, TEXT_CHARS)
  if (text === '') return refuse(400, `Say in "text" what it should ${kind === 'visual' ? 'show' : 'sound like'}.`)
  const givenOf = line(body.of, 20)
  if (givenOf !== '' && !STEP_ID.test(givenOf)) return refuse(400, `"of" is your step (B12): ${givenOf} is none.`)
  // F21 (chat 1, 2026-11-14): Worker 5 filed A330-A332 and A345/A346 without `of`, so the board tied them to no step: its lane read
  // Stopped with its task open while Codex drew, and their delivery woke nobody. A request without `of` from a chat that holds exactly
  // one step at work (taken or in progress, as the asset wait reads it) is filed under that step, and the answer says so.
  const atWork = givenOf === '' ? [...(w.store?.items?.values() ?? [])].filter(one => kindOf(one) === 'step' && ASSET_AT_WORK.includes(stateOf(one)) && isOwner(one, w.who, w.prefix)) : []
  const of = givenOf !== '' ? givenOf : atWork.length === 1 ? valueOf(atWork[0], 'Id') : ''
  const filedUnder = givenOf === '' && of !== '' ? ` Filed under ${of}.` : ''
  let seconds = null
  if (body.seconds !== undefined && body.seconds !== null && body.seconds !== '') {
    if (kind !== 'sound effect') return refuse(400, `"seconds" is for a sound effect, not ${kind}.`)
    if (typeof body.seconds !== 'number' || !Number.isFinite(body.seconds)) return refuse(400, '"seconds" is a number: how long the sound should be.')
    seconds = body.seconds
  }
  const follows = line(body.follows, 20)
  if (follows !== '') {
    const before = ASSET_ID.test(follows) ? await readAsset(assets.dir, follows) : null
    if (before === null) return refuse(404, `There is no asset request ${follows} to follow.`)
    if (before.kind !== kind) return refuse(400, `${follows} is ${before.kind}, not ${kind}: a follow-up is the same kind.`)
  }
  const given = (Array.isArray(body.pictures) ? body.pictures : typeof body.pictures === 'string' ? body.pictures.split(',') : []).map(one => line(one, 400)).filter(Boolean)
  if (given.length > ASSET_PICTURES) return refuse(400, `At most ${ASSET_PICTURES} reference pictures.`)
  const pictures = []
  for (const path of given) {
    // T5.2 A6a: a relative reference from the chat's own folder (`assets.base`, the chat home), else where the board keeps it
    // (`assets.abs`, the stored form); today both are the project folder.
    const base = typeof assets.base === 'string' && assets.base !== '' ? assets.base : assets.project
    const fromChat = isAbsolute(path) ? path : typeof base === 'string' && base !== '' ? join(base, ...path.split(/[\\/]/)) : null
    const isThere = async file => file !== null && (await stat(file).then(found => found.isFile(), () => false))
    const whole = (await isThere(fromChat)) || typeof assets.abs !== 'function' || isAbsolute(path) ? fromChat : assets.abs(path)
    const isFile = whole === null ? false : await stat(whole).then(found => found.isFile(), () => false)
    if (!isFile) return refuse(400, `There is no picture at ${path}: give a whole path, or a path in the project.`)
    pictures.push(whole)
  }
  const set = assets.providerOf?.(kind) ?? null
  if (set === null || typeof set.provider?.provide !== 'function') return refuse(409, `No provider the board can ask is set for ${kind}: the person sets one on the Settings tab.`)
  const { provider } = set
  const title = provider.card?.title ?? provider.name
  const range = provider.seconds ?? null
  if (seconds !== null && range !== null && (seconds < range.min || seconds > range.max)) return refuse(400, `${title} makes a sound of ${range.min} to ${range.max} seconds: "seconds" ${seconds} is outside that.`)
  const lengthNote = seconds !== null && range === null ? ` ${title} does not set a length: the ${seconds} seconds stay on the request only.` : ''
  let record
  try {
    record = await newAsset(assets.dir, { who: w.who, of: of === '' ? null : of, kind, provider: provider.name, mode: provider.mode, text, pictures, seconds, follows: follows === '' ? null : follows }, w.now)
  } catch (error) {
    return refuse(500, `The request could not be kept: ${error instanceof Error ? error.message.slice(0, 200) : 'unknown'}`)
  }
  const { id } = record
  const folder = assetFolder(assets.dir, id)
  const answer = (text, more = {}) => ({ ok: true, result: { id, place: null, provider: provider.name, mode: provider.mode, folder, text: `${text}${lengthNote}${filedUnder}`, changed: false, ...more } })
  if (provider.mode === 'auto') {
    // Its place: the requests of its provider that wait or run, oldest first, up to it.
    const inLine = (await listAssets(assets.dir)).filter(one => one.provider === provider.name && ['waiting', 'running'].includes(one.state))
    const place = Math.max(1, inLine.findIndex(one => one.id === id) + 1)
    return answer(`${id}: ${title} makes it, place ${place} in line. You get "asset ${id} ready: <folder>" (or "asset ${id} failed: <why>"); go on with other work or end your turn, and never make it yourself.`, { place })
  }
  let made
  try {
    made = await provider.provide({ id, kind, text, pictures, seconds, folder }, { ...(assets.tools?.() ?? {}), ...(set.folder === null || set.folder === undefined ? {} : { folder: set.folder }) })
  } catch {
    made = { failed: `${title} could not be asked` }
  }
  if (provider.mode === 'pick' && typeof made?.pick === 'string') {
    await changeAsset(assets.dir, id, { pick: made.pick }, w.now)
    return answer(`${id}: pick a sound in ${made.pick} yourself and name it with work asset (id ${id}, picked: its path in that folder); the board copies it into ${folder}.`, { pick: made.pick })
  }
  if (provider.mode === 'person' && made?.ask !== undefined) {
    const words = [...lines(made.ask.text), `Asked by ${w.who}${of === '' ? '' : ` for ${of}`} as asset ${id}: the board hands the file on once it is in the folder.`, ...pictures.map(path => `Reference: ${path}`)]
    // In the board's name: its answer wakes no chat, and the board's queue takes it back once the file is there.
    const asked = await makeAsk({ ...w, who: 'server', role: 'server' }, { kind: ASK_KINDS.includes(made.ask.kind) ? made.ask.kind : 'provide', text: words })
    if (!asked.ok) {
      await changeAsset(assets.dir, id, { state: 'failed', why: 'The person could not be asked' }, w.now)
      return asked
    }
    await changeAsset(assets.dir, id, { ask: asked.id }, w.now)
    return answer(`${id}: the person makes it (${title}); ${asked.id} asks them. You get "asset ${id} ready: <folder>" once the file is there. Do not ask the person for it yourself: put nothing about it in a For you block.`, { ask: asked.id, changed: true })
  }
  const why = typeof made?.failed === 'string' && made.failed !== '' ? made.failed : `${title} gave nothing`
  await changeAsset(assets.dir, id, { state: 'failed', why }, w.now)
  return refuse(409, `${id} failed: ${why}`)
}

/**
 * Part C: the chat names its pick of a library request (`asset` with `id` A<n> and `picked`, a sound in the folder the
 * request answered, as a path in it or a whole path): the board copies it into the request's folder, and the request is
 * ready. Only the chat that asked picks, and only once. The answer says it is ready; no word follows, the chat has it.
 */
async function assetPicked(body, w, assets) {
  const id = line(body.id, 20)
  const record = ASSET_ID.test(id) ? await readAsset(assets.dir, id) : null
  if (record === null) return refuse(404, `Name your library request in "id" (A12): ${id === '' ? 'none was named' : `${id} is none`}.`)
  if (plain(record.who, w.prefix) !== plain(w.who, w.prefix)) return refuse(409, `${id} is ${record.who}'s: only the chat that asked picks.`)
  if (record.mode !== 'pick' || typeof record.pick !== 'string') return refuse(409, `${id} is no library request: its provider makes it.`)
  if (record.state !== 'waiting') return refuse(409, `${id} is ${record.state} already.`)
  const picked = line(body.picked, 400)
  const whole = isAbsolute(picked) ? picked : join(record.pick, ...picked.split(/[\\/]/))
  const inside = relative(record.pick, whole)
  if (inside === '' || inside.startsWith('..') || isAbsolute(inside)) return refuse(400, `${picked} is not in the library (${record.pick}).`)
  if (!SOUND_FILES.test(whole)) return refuse(400, `${picked} is no sound file (.wav, .mp3, .ogg, .flac).`)
  if (!(await stat(whole).then(found => found.isFile(), () => false))) return refuse(404, `There is no sound at ${picked}.`)
  const folder = assetFolder(assets.dir, id)
  const name = basename(whole)
  try {
    await copyFile(whole, join(folder, name))
  } catch {
    return refuse(500, `${name} could not be copied into ${folder}.`)
  }
  await changeAsset(assets.dir, id, { state: 'ready', why: '', files: [name] }, w.now)
  return { ok: true, result: { id, provider: record.provider, mode: 'pick', folder, files: [name], changed: false, text: `asset ${id} ready: ${folder}` } }
}

/**
 * B299: the person answered one of the chat's asks in the chat itself (the app's question form, or its "For you" block
 * answered in words): the chat that asked closes it with their words (`text`), so the board no longer shows it open,
 * and a step that waited only on its asks goes on. Review: any ask of its own, not only the form's. B305: an ask with
 * no asking chat (one carried over from the old backlog) is closed by the main chat or the Advisor, in whose chat the
 * person answered it, with the person's words.
 */
async function answeredInChat(body, w) {
  const found = await load(body.id, w, { kind: ['ask'] })
  if (!found.ok) return found
  const id = valueOf(found.item, 'Id')
  const isOrphan = valueOf(found.item, 'Owner') === null
  if (isOrphan && !['main', 'advisor'].includes(w.role)) return refuse(409, `${id} has no asking chat: only the main chat or the Advisor closes it, in whose chat the person answered it.`)
  if (!isOrphan && !isOwner(found.item, w.who, w.prefix)) return refuse(409, `${id} is ${valueOf(found.item, 'Owner')}'s: only the chat that asked closes it.`)
  if (stateOf(found.item) !== 'open') return { ok: true, result: { id, text: `${id} is ${stateOf(found.item)} already.`, changed: false } }
  const text = lines(body.text)
  if (isOrphan && text.length === 0) return refuse(400, `Give the person's words in "text" (with the date): ${id} has no asking chat.`)
  // B1272 (F35: the person's "Q817 A" in the main chat closed the card, and its step stayed in review): an Accept card answered in a
  // chat does what its answer on the board does (`answer`): read first, so a Send back without its note is refused before anything is
  // written; then Accept ticks the step done, Send back makes its next try (`acceptAnswer`). Chat 1's review: words that start with
  // neither the A nor the B (a date first, "The person: A", "looks good, keep it") are refused, never read as a Send back.
  const isCard = valueOf(found.item, 'Via') === ACCEPT_VIA
  if (isCard && acceptChoiceOf(text) === null) return refuse(409, `${id} is an Accept card: start the text with the person's A (accept) or B (send back) and their note, e.g. "A" or "B: <what the next try must change>" (the date may follow).`)
  const card = isCard ? acceptPlan(found.item, text) : null
  if (card !== null && !card.ok) return card
  const short = line(text.join(' '), 200)
  let item = put(put(copy(found.item), 'State', 'answered'), 'Since', stamp(w.now))
  if (text.length > 0) item.sections.set('Answer', text)
  // B305: an ask that stands on the backlog itself (an @you step) shows the answer under its line, as the board's answer does.
  if (isOrphan && valueOf(found.item, 'Of') === null && !/^Qd+$/.test(id)) item = underStep(item, [`Answered in ${w.who}'s chat by the person on ${at(w.now)}: ${short}`])
  item = said(item, w, isOrphan ? `answered in its chat by the person: ${short}` : `answered in the chat${short === '' ? '' : `: ${short}`}`)
  const of = valueOf(found.item, 'Of')
  // Your words: the person's own words land on the step with what they answered; the mod's automatic closes do not.
  const isWords = isPersonsWords(text) && !isPopupAsk(found.item)
  const asker = valueOf(found.item, 'Owner')
  const done = await answerStep(w, item, found.text, of, step => {
    // B1272: an Accept card held for the recap writes its step's `Recap verdict` as its board answer does (B1270, `recapEarlyVerdict`).
    const early = card === null ? null : recapEarlyVerdict(found.item, undefined, text)
    let mine = said(underStep(step, [`${id} answered in ${w.who}'s chat${isOrphan ? ' by the person' : ''} on ${at(w.now)}${short === '' ? '' : `: ${short}`}`, ...(early === null ? [] : [recapVerdictWords(early, id)])]), w, `${id} answered`)
    if (isWords) mine = withYourWords(mine, askPoint(found.item, { at: stamp(w.now), how: `answer to ${id}, in ${bare(w.who, w.prefix)}'s chat`, by: asker === null ? '' : bare(asker, w.prefix), answer: text }))
    return stateOf(mine) === 'waiting on you' ? goOnOrPark(mine, w, flowCtx(w, [item, mine]), ` (${id} answered)`).item : mine
  })
  if (!done.ok) return done
  const carded = card === null ? {} : await acceptAnswer(found.item, card, short, w)
  return { ok: true, result: { ...done.result, ...carded, text: `${id} answered in the chat.` } }
}

/**
 * Your words (2026-10-30): a note of the person's on a step (`id` B<n>, `text`, `where` they said it), a point of its
 * "Your words": from the step's window ("Add a note"), or by the main chat for words the person said in its chat.
 * Rule 15 (2026-11-09): and from any chat (role `side`, which says `where`: the chat and the time), on a goal (`id` G<n>) too: the
 * words stand under the goal in the goal map, and the open asks they may change are held (src/work/askHold.mjs), the goal's
 * unstarted steps are named to the partner in one note.
 */
async function words(body, w) {
  const id = line(body.id, 20)
  const isGoal = GOAL_ID.test(id)
  const text = lines(body.text)
  if (text.length === 0) return refuse(400, 'Give the person\'s words in "text".')
  const given = line(body.where, 120).replace(/[()]/g, '')
  if (w.role === 'side' && given === '') return refuse(400, 'Say where the person said it: the chat and the time (where).')
  const where = given || (w.role === 'person' ? 'on the board' : `in ${bare(w.who, w.prefix)}'s chat`)
  const minute = stamp(w.now).slice(11)
  let found = null
  if (isGoal) {
    if (w.hasGoal?.(id) !== true) return refuse(409, `${id} is not in the goal map.`)
    if (typeof w.goalWords !== 'function') return refuse(409, 'This board keeps no goal map: nothing was kept.')
    const kept = await w.goalWords({ id, at: stamp(w.now), words: text.join(' '), where })
    if (!kept.ok) return kept
  } else {
    found = await load(id, w, { kind: ['step'] })
    if (!found.ok) return found
    const noted = noteWords(found.item, w, text, where)
    const item = said(noted, w, `the person's words noted: ${line(text.join(' '), 200)}`)
    const done = await save(item, found.text, w)
    if (!done.ok) return done
    found = { ...found, item }
  }
  // The board's own recap and demo paths write the person's answer as words (`recheck: false`): the recap closes the asks it answers
  // itself (`recapClosesAsk`), so those words hold nothing. Every other words call is a decision that may change the open asks.
  const held = body.recheck === false ? { ok: true, held: [], wakes: [], note: null } : await holdAsksFor(w, { goal: isGoal ? id : null, step: isGoal ? null : id, minute, where, words: text.join(' ') })
  if (!held.ok) return held
  const n = found === null ? null : yourWordsOf(found.item).at(-1)?.n ?? 1
  const holds = held.held.length === 0 ? '' : ` Held for the asking chat to re-check: ${held.held.join(', ')}.`
  return { ok: true, result: { id, text: `${id}: the person's words stand${n === null ? ' under the goal' : ` as point ${n} of its "Your words"`}.${holds}`, changed: true, held: held.held, wakes: held.wakes, ...(held.note === null ? {} : { note: held.note }) } }
}

/**
 * Rule 15, the person must never lose a question: whether the person's words may hold the ask. Only one owned by a chat the board shows
 * (its Owner has a role, with or without the list's prefix): an ask with no Owner (the board's own Accept card), the app's popups
 * (`Via: form`: the worker sits in a popup no word can reach, and a held popup would hide "Asked you a question in its chat"), the
 * partner's refine questions (`Via: refine`) and a recap or verdict look stay where they are. And never one that was held and released
 * already (a chat that writes words every hour would keep the person's asks off the board for ever; a re-ask is a new ask).
 */
function mayBeHeld(item, w) {
  const owner = valueOf(item, 'Owner')
  if (owner === null || wasReleased(item) || ['form', 'refine'].includes(valueOf(item, 'Via'))) return false
  if (isKeptLook(item) || isRecapVerdictAsk(item)) return false
  const prefix = w.prefix ?? ''
  return [owner, bare(owner, prefix), `${prefix}${bare(owner, prefix)}`].some(name => (w.roleOf?.(name) ?? null) !== null)
}

/**
 * Rule 15: the open asks the person's words may change are held: every open ask of the goal (`Of` the goal, or a step of the goal),
 * or, for words on a step, of that step alone. Only asks filed before the words; one already held stays as it is. Each gets `Route:
 * asker`, a Route-section line naming the route it held from and a History line; its asking chat gets a word (`wakes`), to
 * re-ask it, withdraw it or say it still stands. A goal's unstarted steps (new, refined, queued) are named to the partner in one note.
 */
async function holdAsksFor(w, { goal, step, minute, where, words: said_ }) {
  const items = [...w.store.items.values()]
  const goalOf = id => (id === null ? null : valueOf(w.store.items.get(id) ?? { head: new Map() }, 'Goal'))
  const targets = items.filter(one => kindOf(one) === 'ask' && stateOf(one) === 'open' && !isHeld(one) && mayBeHeld(one, w)
    && Number.isFinite(askFiledMs(one)) && askFiledMs(one) < w.now
    && (goal !== null ? valueOf(one, 'Of') === goal || (valueOf(one, 'Of') !== null && goalOf(valueOf(one, 'Of')) === goal) : valueOf(one, 'Of') === step))
    .sort((a, b) => byId(valueOf(a, 'Id'), valueOf(b, 'Id')))
  const held = []
  const wakes = []
  const about = goal ?? step
  for (const one of targets) {
    const id = valueOf(one, 'Id')
    const loaded = await load(id, w, { kind: ['ask'] })
    if (!loaded.ok || stateOf(loaded.item) !== 'open' || isHeld(loaded.item) || !mayBeHeld(loaded.item, w)) continue
    const item = copy(loaded.item)
    const from = valueOf(item, 'Route')
    put(item, 'Route', HOLD_ROUTE)
    item.sections.set('Route', [...(item.sections.get('Route') ?? []), holdLine(from, minute, where)])
    const done = await save(ordered(said(item, w, holdHistory(minute, about))), loaded.text, w)
    if (!done.ok) return done
    held.push(id)
    const owner = valueOf(item, 'Owner')
    // The words themselves: goal words live only in the goal map and `work next` does not show them.
    if (owner !== null) wakes.push({ to: owner, id, line: `the person's words at ${minute} on ${about}: "${line(said_, 300)}" — re-ask ${id} with work ask (why="re-asks ${id}"), withdraw it, or say it still stands`, kind: 'words' })
  }
  let note = null
  if (goal !== null) {
    const open = items.filter(one => kindOf(one) === 'step' && valueOf(one, 'Goal') === goal && ['new', 'refined', 'queued'].includes(stateOf(one)))
      .sort((a, b) => byId(valueOf(a, 'Id'), valueOf(b, 'Id')))
    if (open.length > 0) {
      // To the main chat, for the partner: a note is read only where its To is main or the person (lists.mjs `notesToMain`), and
      // the main chat relays what is "For <chat>" (roles/main.md), as it does for the side chats.
      const partner = [...(w.chats ?? [])].find(name => w.roleOf?.(name) === 'advisor') ?? 'the partner'
      const list = open.map(one => `${valueOf(one, 'Id')} (${line(valueOf(one, 'Title') ?? '', 60)})`).join(', ')
      const text = `For the partner (${partner}): the person's words at ${minute} on ${goal} (${where}): "${line(said_, 300)}". Re-check these unstarted steps against them: ${list}.`
      // One note to Main per goal per window: while the note about this goal is unread, later words add to it (a person who thinks
      // aloud in chat 2 would otherwise fill Main's list with one note per sentence).
      const standing = items.find(one => kindOf(one) === 'note' && stateOf(one) === 'unread' && valueOf(one, 'From') === 'server' && valueOf(one, 'To') === 'main'
        && valueOf(one, 'Main read') === null && (one.sections.get('About') ?? []).includes(goal) && (one.sections.get('Text') ?? [])[0]?.startsWith('For the partner ('))
      if (standing !== undefined) {
        const loaded = await load(valueOf(standing, 'Id'), w, { kind: ['note'] })
        if (loaded.ok && stateOf(loaded.item) === 'unread') {
          const more = `And the person's words at ${minute} on ${goal} (${where}): "${line(said_, 300)}". Re-check these unstarted steps too: ${list}.`
          const next = copy(loaded.item)
          const lines = [...(next.sections.get('Text') ?? []), more]
          next.sections.set('Text', lines)
          put(next, 'Text', line(lines.join(' '), LINE_CHARS))
          const done = await save(said(next, w, `the person's words at ${minute} added`), loaded.text, w)
          if (!done.ok) return done
          note = valueOf(standing, 'Id')
        }
      }
      if (note === null) {
        const made = await makeNote(w, 'main', [text], goal, null, 'server')
        if (made.ok) note = valueOf(made.item, 'Id')
      }
    }
  }
  return { ok: true, held, wakes, note }
}

/** The person's words as a point of the step's "Your words": `where` they said it, the `shown` pictures named. */
const noteWords = (item, w, text, where, shown = []) => withYourWords(item, { at: stamp(w.now), how: `note (${where})`, answer: text, shown })

/**
 * Stop and rethink (docs/stop-and-rethink.md, T13.2.1): the person says a topic of the goal `goal` is wrong. The topic is the
 * how's part `title` (or the one that names the step `of`), else the fix chain of `of` ("the tries of <its first step's title>"), with the steps
 * of a recap row that names one of them (`topicOf`). Its open steps (new to waiting on you) get `Waits for: the rethink of
 * G<n> "<title>" (<minute>)` next to what they wait for already, and the person's words (`text`, with the `pictures`) as a point of
 * their "Your words". Done, dropped and steps in review stay as they are. Answers `{ topic, held, stop }`: `stop` the held
 * steps a worker holds (taken, in progress, waiting on you), for the board to stop through the Stop button's own word.
 */
async function rethinkHold(body, w) {
  const goal = line(body.goal, 20)
  if (!/^G\d+$/.test(goal)) return refuse(400, 'Name the goal and a step of the topic.')
  const node = w.goalNode?.(goal) ?? null
  if (node === null) return refuse(409, `${goal} is not in the goal map.`)
  const text = lines(body.text)
  if (text.length === 0) return refuse(400, "Give the person's words in \"text\".")
  const topic = topicOf({ node, items: w.store.items, rows: w.recapRows ?? [], title: line(body.title, 200) || null, of: line(body.of, 20) || null })
  if (!topic.ok) return refuse(409, topic.why)
  const pictures = (Array.isArray(body.pictures) ? body.pictures : []).filter(one => typeof one === 'string' && one.trim() !== '').map(one => one.trim())
  const minute = stamp(w.now)
  const mark = rethinkLine(goal, topic.title, minute)
  const held = []
  const stop = []
  for (const id of topic.steps) {
    const open = w.store.items.get(id)
    if (!HOLDABLE.includes(stateOf(open))) continue
    const found = await load(id, w, { kind: ['step'] })
    if (!found.ok) return found
    let item = put(copy(found.item), 'Waits for', withHold(valueOf(found.item, 'Waits for'), goal, mark))
    item = said(item, w, `held for ${mark}`)
    item = noteWords(item, w, text, `rethink, ${minute}`, pictures)
    const done = await save(ordered(item), found.text, w)
    if (!done.ok) return done
    held.push(id)
    if (WITH_WORKER.includes(stateOf(found.item)) && valueOf(found.item, 'Owner') !== null) stop.push({ id, owner: bare(valueOf(found.item, 'Owner'), w.prefix) })
  }
  const part = topic.kind === 'part' ? topic.title : groupOfStep(node, w.store.items, topic.steps[0] ?? '').title
  const says = held.length === 0 ? `${topic.title}: no open task to hold.` : `${topic.title}: held ${held.join(', ')}${stop.length === 0 ? '' : `; stop ${stop.map(one => `${one.id} (${one.owner})`).join(', ')}`}.`
  return { ok: true, result: { id: goal, goal, topic: topic.title, kind: topic.kind, minute, evaluationPart: part, steps: topic.steps, held, stop, text: says, changed: held.length > 0 } }
}

/**
 * Stop and rethink, the end: the evaluation of `goal` ended, so the hold words of its rethink leave every step's `Waits for`
 * (only those words; what else a step waits for stays). Answers the open steps that were freed.
 */
async function rethinkFree(body, w) {
  const goal = line(body.goal, 20)
  if (!/^G\d+$/.test(goal)) return refuse(400, 'Name the goal.')
  const freed = []
  for (const held of heldBy(w.store.items, goal)) {
    const found = await load(valueOf(held, 'Id'), w, { kind: ['step'] })
    if (!found.ok) return found
    const words = rethinkWords(found.item)
    if (words === null) continue
    const item = said(put(copy(found.item), 'Waits for', withoutHoldOf(valueOf(found.item, 'Waits for'), goal)), w, `no longer waits for: ${words} (the evaluation of ${goal} ended)`)
    const done = await save(ordered(item), found.text, w)
    if (!done.ok) return done
    if (!CLOSED_STEP.includes(stateOf(found.item))) freed.push(valueOf(found.item, 'Id'))
  }
  return { ok: true, result: { id: goal, goal, freed, text: freed.length === 0 ? `${goal}: no open task was held for its rethink.` : `${goal}: free again: ${freed.join(', ')}.`, changed: freed.length > 0 } }
}

/**
 * Rule 15: a held ask comes back to the PERSON, quietly (the plan: "the ask comes back to the person"), never to the route it was held
 * from: that route's clocks would fire at once (the partner and main paths escalate with a false "did not answer in 30 min"), and its
 * advice may be what the person's words overturned. So it is restamped (`Since` and `Filed` = now: the partner's 30 minutes, the
 * "old ask" flag and the card's age all start again) and its Route section says why. `stillStands`: its chat said the ask still
 * stands (the why, may be ''); otherwise the chat did nothing in the hold's time. The Autopilot sweep judges it anew as any ask the board routed.
 */
async function releaseHold(found, w, { stillStands = null, since = '' } = {}) {
  const now = stamp(w.now).slice(11)
  const held = heldFrom(found.item)
  const chat = bare(valueOf(found.item, 'Owner') ?? w.who, w.prefix)
  const item = copy(found.item)
  put(item, 'Route', 'person')
  put(item, 'Since', stamp(w.now))
  put(item, 'Filed', String(w.now))
  const route = stillStands === null ? notRecheckedLine(chat, since || held?.minute || '?') : stillStandsLine(now, stillStands)
  item.sections.set('Route', [...(item.sections.get('Route') ?? []), route])
  const history = stillStands === null ? holdEndedHistory(chat) : holdLiftedHistory(chat)
  const done = await save(ordered(said(item, w, history)), found.text, w)
  return done.ok ? { ok: true, item } : done
}

/**
 * Rule 15, the server's pass: the held asks whose chat did nothing for 60 minutes of the board's running time (`body.gaps`, the
 * state's off times, as handoverBoard.mjs `offMsOf` counts them) come back. Never while the person pauses: the time
 * they paused is no time of the chat's. Answers the ids `released`; the word to the chat is the normal `wakes`.
 */
async function holdsEnded(body, w) {
  // Not while the person pauses, and not while the board resumes either: a resume (up to 20 minutes) would count the whole pause as running time.
  if (w.store.pause != null && w.store.pause.state !== 'running') return { ok: true, result: { released: [], wakes: [], text: 'Paused: no hold ends.', changed: false } }
  const off = offMsOf(body.gaps, w.now)
  // The board's running time since `from`: the pause's span is taken out, never the whole stretch before its end (a pause must not
  // restart the 60 minutes: a hold would then last for ever under pauses).
  const pause = w.store.pause
  const paused = from => (Number.isFinite(pause?.pausedSince) && Number.isFinite(pause?.since) ? Math.max(0, Math.min(w.now, pause.since) - Math.max(from, pause.pausedSince)) : 0)
  const due = heldAsksDue({ items: w.store.items, now: w.now, runningMs: from => w.now - from - paused(from) - off(from) })
  const released = []
  const wakes = []
  for (const one of due) {
    const found = await load(one.id, w, { kind: ['ask'] })
    if (!found.ok || !isHeld(found.item)) continue
    const done = await releaseHold(found, w, { since: one.since })
    if (!done.ok) continue
    released.push(one.id)
    if (one.chat !== null) wakes.push({ to: one.chat, id: one.id, line: `${one.id} was held for the person's words at ${one.since} and nobody re-checked it: it is back with the person; withdraw it or re-ask it if it changed`, kind: 'words' })
  }
  return { ok: true, result: { released, wakes, text: released.length === 0 ? 'No hold ended.' : `Hold ended: ${released.join(', ')}.`, changed: released.length > 0 } }
}

/** Information, never a question: a note `N<n>` to the person or to the main chat. */
async function note(body, w) {
  if (typeof body.of === 'string' && GOAL_ID.test(body.of)) return dailyNoteMade(body, w)
  // Focus 4: the main chat by its name (with or without the prefix) is main.
  const named = typeof body.to === 'string' ? chatName(body.to, w, { mayBeGone: true }).name : null
  const isMain = body.to === 'main' || (named !== null && named !== '' && w.roleOf?.(named) === 'main')
  const to = isMain ? 'main' : body.to === 'you' || body.to === undefined ? 'you' : null
  if (to === null) return refuse(400, '"to" is you or main.')
  const text = lines(body.text)
  if (text.length === 0) return refuse(400, 'Say it in "text".')
  // B1682: read before anything is written, so a refused change leaves nothing behind.
  const changes = pointChanges(body, text, w)
  if (!changes.ok) return changes
  if (body.of !== undefined) {
    const of = await load(body.of, w)
    if (!of.ok) return of
    // Rule 15: "still stands: <why>" from the chat that asked a held ask (or the main chat, or the person) ends its hold; the note below is
    // filed to the main chat as any note, so one call does both.
    if (isHeld(of.item) && saysStillStands(text.join(' ')) && (['main', 'person'].includes(w.role) || isOwner(of.item, w.who, w.prefix))) {
      const lifted = await releaseHold(of, w, { stillStands: line(text.join(' ').replace(/^still stands:?\s*/i, ''), 300) })
      if (!lifted.ok) return lifted
    }
  }
  // The supervisor (spec 2026-10-24): the board's line to the person about a new or returning incident.
  const via = w.role === 'server' && body.via === 'supervisor' ? 'supervisor' : null
  const made = await makeNote(w, to, text, body.of === undefined ? null : body.of, via, w.who, { role: w.role, changes: changes.section })
  return made.ok ? changed(made.item, `${valueOf(made.item, 'Id')}: noted for ${to === 'you' ? 'the person' : 'the main chat'}.${changes.words}`) : made
}

/**
 * B1682 (checkNotes.mjs): what a note says it changes of the agreed points of the step it is about, or of the step whose open check task
 * it is about: `{ ok: true, section, words }`, `section` its `## Changes` (null for none), `words` what the answer adds. A "Changes
 * point:" of the main chat or the partner that does not fit is refused; anyone else's is filed as it is and changes nothing.
 */
function pointChanges(body, text, w) {
  const read = readChanges(text)
  const none = { ok: true, section: null, words: '' }
  if (read.changes.length === 0 && read.problems.length === 0) {
    return speaksOfChange(text) ? { ...none, words: ' It changes no agreed point: "Changes point:" and "Now:" each start a line of their own.' } : none
  }
  if (!mayChangePoints(w.role)) return { ...none, words: ' It changes no agreed point: only a note by the main chat or the partner does. Ask one of them when a point must change.' }
  const about = typeof body.of === 'string' ? w.store.items.get(body.of) : undefined
  const step = about !== undefined && isQaTask(about) ? w.store.items.get(valueOf(about, 'Checks')) : about
  if (step === undefined || kindOf(step) !== 'step') return refuse(400, 'Nothing was filed: name the step whose point changes, or its open check task, in "of" (B12).')
  const closed = [about, step].find(one => CLOSED_STEP.includes(stateOf(one)))
  if (closed !== undefined) return refuse(409, `Nothing was filed: ${valueOf(closed, 'Id')} is ${stateOf(closed)}${closed === step ? ', so no check goes by its points' : `; name ${valueOf(step, 'Id')} in "of"`}.`)
  const kept = changesSection(step, w.store.items, read)
  if (!kept.ok) return refuse(409, kept.why)
  const id = valueOf(step, 'Id')
  const fixes = openFixesOf(id, w.store.items)
  const alike = alikePoints(step, kept.changes)
  // A change stays with its step. A parent of a fix may be checked again, by its own points: the answer names one that says the same.
  const parents = fixRootsOf(id, w.store.items).map(one => w.store.items.get(one)).filter(one => one !== undefined && stateOf(one) === 'review')
    .flatMap(parent => kept.changes.flatMap(one => {
      const same = samePoint(parent, w.store.items, one)
      return same === null ? [] : [`${valueOf(parent, 'Id')}, which it fixes, has this point too and may be checked again: change it there too: ${same}`]
    }))
  return {
    ok: true, section: kept.section,
    words: [` It changes ${kept.changes.length === 1 ? 'one agreed point' : `${kept.changes.length} agreed points`} of ${id}; its next check goes by the new words:`,
      ...kept.changes.map(one => `- ${one.point}. Now: ${one.now}`),
      ...(alike.length === 0 ? [] : ['Also says something like this, and is not changed:', ...alike.map(one => `- ${one}`)]),
      ...(fixes.length === 0 ? [] : [`Its open fix ${fixes.join(', ')} has points of its own: change them too when they say the old words.`]), ...parents].join('\n'),
  }
}

/**
 * Focus 3 (spec 2026-10-18, section 5): the partner's daily note on a goal (`of` G<n>): to the person, `decided` (one
 * line each, what it settled for them) and `needs` (the ids of its asks), `text` if any. Only the partner (the role
 * advisor) writes one.
 */
async function dailyNoteMade(body, w) {
  if (w.role !== 'advisor') return refuse(403, 'Only the partner writes the note of a goal (its daily note).')
  if ((body.to ?? 'you') !== 'you') return refuse(400, 'The note of a goal is to you, the person.')
  if (w.hasGoal?.(body.of) !== true) return refuse(409, `${body.of} is not in the goal map.`)
  const decided = lines(body.decided, LINE_CHARS, { perEntry: true }).map(one => line(one)).filter(Boolean).slice(0, 12)
  const needs = [...new Set((Array.isArray(body.needs) ? body.needs : typeof body.needs === 'string' ? body.needs.split(',') : []).map(one => line(String(one), 20)).filter(Boolean))]
  const text = lines(body.text)
  if (decided.length === 0 && needs.length === 0 && text.length === 0) return refuse(400, 'Say what you decided for the person in "decided", or which asks need them in "needs".')
  for (const id of needs) {
    if (!/^Q\d+$/.test(id) || kindOf(w.store.items.get(id) ?? { head: new Map([['Kind', 'none']]) }) !== 'ask') return refuse(409, `${id} is no ask in the store: name your asks under "needs" by their ids (Q12).`)
  }
  // Partner answers, the review's findings: one note per goal per day: today's note of the goal takes this one too, so
  // no later note hides the answers of the day.
  const today = noteOfToday(w, body.of)
  if (today !== null) return dailyNoteMerged(valueOf(today, 'Id'), body.of, { decided, needs, text }, w)
  const id = await nextId(w.dir, 'N', w.fs)
  const head = text.length > 0 ? line(text.join(' ')) : noteCount(body.of, decided.length, needs.length, w)
  const item = said({
    head: new Map([['Id', id], ['Kind', 'note'], ['From', w.who], ['To', 'you'], ['Of', body.of], ['State', 'unread'], ['Since', stamp(w.now)], ['Text', head]]),
    sections: new Map([...(text.length === 0 ? [] : [['Text', text]]), [DECIDED, decided.map(one => `- ${one}`)], [NEEDS, needs.map(one => `- ${one}`)]]),
    problem: null,
  }, w, 'noted (the daily note)')
  const done = await save(item, null, w)
  return done.ok ? changed(item, `${id}: today's note on ${body.of} for the person.`) : done
}

/** What a note of the partner's says when it only counts its lines (its Text). */
const noteCount = (goal, decided, needs, w) => (goal === null ? `Your partner's answers of ${stamp(w.now).slice(0, 10)}: ${decided} decided for you` : `Today's note on ${goal}: ${decided} decided for you, ${needs} need${needs === 1 ? 's' : ''} you`)
const COUNTED = /^(?:Today's note on G\d+: \d+ decided for you, \d+ needs? you|Your partner's answers of \S+: \d+ decided for you)$/

/**
 * Partner answers, the review's findings: the partner's daily note merged into today's note of the goal (`id`): its
 * decided lines added (none twice), its needs first and the note's others after, its words in place of the note's.
 */
async function dailyNoteMerged(id, goal, { decided, needs, text }, w) {
  const found = await load(id, w, { kind: ['note'] })
  if (!found.ok) return found
  const item = copy(found.item)
  const had = decidedOf(found.item)
  const added = [...new Set(decided)].filter(one => !had.includes(one))
  item.sections.set(DECIDED, [...(found.item.sections.get(DECIDED) ?? []), ...added.map(one => `- ${one}`)])
  const before = needsOf(found.item)
  const all = [...needs, ...before.filter(one => !needs.includes(one))]
  item.sections.set(NEEDS, all.map(one => `- ${one}`))
  if (text.length > 0) {
    item.sections.set('Text', text)
    put(item, 'Text', line(text.join(' ')))
  } else if (COUNTED.test(valueOf(item, 'Text') ?? '')) put(item, 'Text', noteCount(goal, decidedOf(item).length, all.length, w))
  const next = said(item, w, `the daily note again: ${added.length} decided added, ${all.length} need${all.length === 1 ? 's' : ''} you`)
  const done = await save(next, found.text, w)
  return done.ok ? changed(next, `${id}: today's note on ${goal} for the person (added to the note of today).`) : done
}

/**
 * Focus 3: the person's Undo of a line the partner decided for them (`line`, in the daily note `id`): the line stands
 * under "Undo asked" with its time, once; the server then types `undo: <line>` to the partner. A second Undo of the
 * same line changes nothing and types nothing (Review Focus 4).
 */
async function undo(body, w) {
  const found = await load(body.id, w, { kind: ['note', 'ask'] })
  if (!found.ok) return found
  const id = valueOf(found.item, 'Id')
  // Partner answers (2026-10-19): the Undo on an answered ask's card takes the partner's answer back.
  if (kindOf(found.item) === 'ask') return takeBack(found, body, w)
  const isAnswers = found.item.sections.has(DECIDED) && valueOf(found.item, 'To') === 'you'
  if (!isDailyNote(found.item) && !isAnswers) return refuse(409, `${id} is no daily note of a goal: nothing in it can be undone.`)
  const wanted = line(body.line)
  if (!decidedOf(found.item).includes(wanted)) return refuse(409, `${id} decided no such thing: "${wanted.slice(0, 80)}".`)
  const undo = { of: valueOf(found.item, 'Of'), from: valueOf(found.item, 'From'), line: wanted }
  // Partner answers: a line that lists the partner's answer of an ask is taken back in the store, not typed to the partner.
  // The review's findings: the ask is found by its fields (its Daily note and its Note line), never by the line's words.
  const listed = [...w.store.items.values()].find(item => kindOf(item) === 'ask' && valueOf(item, 'Daily note') === id && (item.sections.get(NOTE_LINE) ?? [])[0] === wanted)
  if (listed !== undefined) {
    const ask = await load(valueOf(listed, 'Id'), w, { kind: ['ask'] })
    if (!ask.ok) return ask
    return takeBack(ask, body, w)
  }
  if (undoneOf(found.item).includes(wanted)) return { ok: true, result: { id, text: 'Undo was asked already.', changed: false, asked: true } }
  if (!isDailyNote(found.item)) return refuse(409, `${id} is no daily note of a goal: only its answers of asks can be taken back.`)
  // The review: `check` only says whether it may be asked; the board types the word first, then marks it.
  if (body.check === true) return { ok: true, result: { id, text: 'Undo may be asked.', changed: false, asked: false, undo } }
  const item = copy(found.item)
  item.sections.set(UNDONE, [...(found.item.sections.get(UNDONE) ?? []), `- ${wanted} (${stamp(w.now)})`])
  const next = said(item, w, `undo asked: ${line(wanted, 200)}`)
  const done = await save(next, found.text, w)
  return done.ok ? changed(next, undefined, { undo }) : done
}

/**
 * Partner answers (2026-10-19): the partner answers an ask routed to it (`text`, normally the advice; `why` in one line).
 * The ask is answered by the partner, the asking chat is woken as with the person's answer (and the owner of the step it
 * frees), and the answer stands as a line in the partner's daily note of the day (the newest note of the focus written
 * today, else a new one; without a focus a note of the day), with an Undo.
 * Autopilot (2026-10-31): the main chat answers an ask routed to it (Route: main) the same way, with what it did.
 */
async function partnerAnswer(body, w) {
  const found = await load(body.id, w, { kind: ['ask'] })
  if (!found.ok) return found
  const id = valueOf(found.item, 'Id')
  if (stateOf(found.item) !== 'open') return refuse(409, `${id} is ${stateOf(found.item)} already.`)
  const isMain = w.role === 'main'
  if (isMain && valueOf(found.item, 'Route') !== 'main') return refuse(409, `${id} is not yours to answer: only an ask routed to you (Route: main) is; the person answers this one.`)
  if (!isMain && valueOf(found.item, 'Route') !== 'partner') return refuse(409, `${id} is not yours to answer: only an ask routed to you (Route: partner) is; the person answers this one.`)
  const why = line(body.why, 200)
  if (why === '') return refuse(400, `Say why in one line in "why": it stands in ${isMain ? 'the partner\'s' : 'your'} daily note beside the answer.`)
  const given = lines(body.text)
  const advice = valueOf(found.item, 'Advice')
  const text = given.length > 0 ? given : advice === null || isMain ? [] : [advice]
  if (text.length === 0) return refuse(400, isMain ? 'Say what you did in "text".' : 'Give your answer in "text" (normally the advice).')
  // The person's "B" (2026-11-02): the partner answers the board's Accept or send back card on the person's earlier answer. The
  // card does what the person's own answer does (`acceptAnswer`: Accept ticks the step, Send back makes the next try from the
  // note), so the answer is read first: a Send back without its note is refused before anything is written.
  const card = valueOf(found.item, 'Via') === ACCEPT_VIA && !isMain ? acceptPlan(found.item, text) : null
  if (card !== null && !card.ok) return card
  const done = await decideFor(found, { text, why, by: isMain ? 'main' : 'partner' }, w)
  if (!done.ok || card === null) return done
  return { ok: true, result: { ...done.result, ...(await acceptAnswer(found.item, card, line(text.join(' '), 200), w, 'partner')) } }
}

/** Autopilot: how each decider is named in History, on the step and to the asking chat. */
const DECIDED_BY = {
  partner: { history: 'the partner', told: 'Your partner answered this for the person' },
  autopilot: { history: 'the board\'s Autopilot', told: 'Autopilot is on: the board took your advice for the person' },
  main: { history: 'the main chat', told: 'The main chat did this for the person' },
}

/**
 * Partner answers, and Autopilot (2026-10-31): an open ask decided for the person (`by` partner, autopilot or main; `text`
 * the answer, `why` one line): answered, its step goes on, the line in the partner's daily note of today with an Undo, and
 * the chats to wake (`wake`, `wakeOwner`).
 */
async function decideFor(found, { text, why, by }, w) {
  const id = valueOf(found.item, 'Id')
  const named = DECIDED_BY[by]
  const short = line(text.join(' '), 200)
  const asker = valueOf(found.item, 'Owner')
  const of = valueOf(found.item, 'Of')
  const title = valueOf(found.item, 'Title') ?? (found.item.sections.get('Text') ?? [])[0] ?? ''
  const entry = line(`${id} (${[asker === null ? null : bare(asker, w.prefix), of].filter(Boolean).join(', ')}): ${line(title, 120)} → ${short} (${why})`)
  // The partner's note of today holds every decided line, also the board's and the main chat's.
  const writer = by === 'partner' ? w.who : partnerNameOf(w) ?? w.who
  const note = noteOfToday(w, w.focusGoal ?? null, writer)
  const noteId = note === null ? await nextId(w.dir, 'N', w.fs) : valueOf(note, 'Id')
  let item = put(put(put(put(copy(found.item), 'State', 'answered'), 'Since', stamp(w.now)), 'Answered by', by), 'Daily note', noteId)
  item.sections.set('Answer', text)
  item.sections.set('Why', [why])
  item.sections.set(NOTE_LINE, [entry])
  item = ordered(appendHistory(item, w.who, by === 'autopilot' ? `${TOOK_ADVICE}: ${short}` : `answered by ${named.history}: ${short} (why: ${why})`, w.now))
  let freed = null
  let parked = null
  const done = await answerStep(w, item, found.text, of, step => {
    let mine = appendHistory(underStep(step, [`${id} answered by ${named.history} on ${at(w.now)}: ${short}`]), w.who, `${id} answered by ${named.history}`, w.now)
    if (stateOf(mine) === 'waiting on you') {
      const goes = goOnOrPark(mine, w, flowCtx(w, [item, mine]), ` (${id} answered by ${named.history})`)
      mine = goes.item
      if (goes.freed) freed = valueOf(mine, 'Owner')
      parked = goes.parked === null ? null : { step: of, after: goes.parked }
    }
    return mine
  })
  if (!done.ok) return done
  const listed = await listAnswer(w, note, noteId, entry, id, writer)
  const told = { id, title: valueOf(found.item, 'Title') ?? '', text: `${named.told}: ${line(text.join(' '), 1000)} (why: ${why}). The person may still take it back.${parkedWords(parked)}` }
  // The main chat that did its own ask is not woken by its own answer.
  const wake = asker === null || (by === 'main' && plain(asker, w.prefix) === plain(w.who, w.prefix)) ? null : { to: asker, ...told }
  const wakeOwner = freed !== null && (asker === null || plain(freed, w.prefix) !== plain(asker, w.prefix)) ? { to: freed, ...told } : null
  const where = listed.ok ? `It stands in ${by === 'partner' ? 'your' : 'the'} daily note ${noteId} with an Undo` : `${by === 'partner' ? 'Your' : 'The'} daily note could not take its line (${listed.why})`
  return { ok: true, result: { ...done.result, text: `${id} answered for the person: ${short}. ${where}; ${asker === null ? 'nobody asked it' : wake === null ? 'nobody else is woken' : `${bare(asker, w.prefix)} is woken`}.`, wake, wakeOwner, note: noteId } }
}

/** The partner chat's name in the list (the role advisor), or null. */
const partnerNameOf = w => (w.chats ?? []).find(chat => w.roleOf?.(chat) === 'advisor') ?? null

/**
 * The partner's note of today on `goal` (null: of no goal): its newest note to the person with decided lines made today, or null.
 * `from` the note's writer (Autopilot: the partner's name, when the board or the main chat lists an answer in it).
 */
function noteOfToday(w, goal, from = w.who) {
  const focus = goal
  const today = stamp(w.now).slice(0, 10)
  const madeOn = item => ((item.sections.get('History') ?? [])[0]?.match(/^- (\d{4}-\d\d-\d\d) /)?.[1] ?? valueOf(item, 'Since') ?? '').slice(0, 10)
  return [...w.store.items.values()]
    .filter(item => kindOf(item) === 'note' && valueOf(item, 'To') === 'you' && item.sections.has(DECIDED) && valueOf(item, 'Recap') === null
      && plain(valueOf(item, 'From'), w.prefix) === plain(from, w.prefix) && valueOf(item, 'Of') === focus && madeOn(item) === today)
    .sort((a, b) => byId(valueOf(b, 'Id'), valueOf(a, 'Id')))[0] ?? null
}

/** The partner's answer as a decided line: added to its note of today (`note`), or a new note `noteId` written by `from`. */
async function listAnswer(w, note, noteId, entry, askId, from = w.who) {
  const focus = w.focusGoal ?? null
  const count = (decided, needs) => noteCount(focus, decided, needs, w)
  const whose = from === w.who ? 'the partner\'s' : `${w.who === 'server' ? 'the board' : w.who}'s`
  if (note === null) {
    const item = appendHistory({
      head: new Map([['Id', noteId], ['Kind', 'note'], ['From', from], ['To', 'you'], ...(focus === null ? [] : [['Of', focus]]), ['State', 'unread'], ['Since', stamp(w.now)], ['Text', count(1, 0)]]),
      sections: new Map([[DECIDED, [`- ${entry}`]], ...(focus === null ? [] : [[NEEDS, []]])]),
      problem: null,
    }, w.who, `noted (${whose} answer of ${askId})`, w.now)
    return save(item, null, w)
  }
  const found = await load(noteId, w, { kind: ['note'] })
  if (!found.ok) return found
  const item = copy(found.item)
  item.sections.set(DECIDED, [...(found.item.sections.get(DECIDED) ?? []), `- ${entry}`])
  // A note whose line only counted its lines counts them anew.
  if (COUNTED.test(valueOf(item, 'Text') ?? '')) put(item, 'Text', count(decidedOf(item).length, (item.sections.get(NEEDS) ?? []).filter(one => one.trim() !== '').length))
  return save(appendHistory(item, w.who, `${whose} answer of ${askId} added`, w.now), found.text, w)
}

/**
 * Partner answers (2026-10-19): an ask routed to the partner goes to the person (`Route: person`), with a line on its card
 * that says why: the partner's own (`escalate`), or the board's when the partner did not answer in time, is not on the
 * board, or the setting is off. Autopilot (2026-10-31): the main chat hands on an ask routed to it (Route: main) with one line
 * why no chat can do it; the board does when the main chat did not answer in time.
 */
async function escalate(body, w) {
  const found = await load(body.id, w, { kind: ['ask'] })
  if (!found.ok) return found
  const id = valueOf(found.item, 'Id')
  const route = valueOf(found.item, 'Route')
  const routes = w.role === 'main' ? ['main'] : w.role === 'server' ? ['partner', 'main'] : ['partner']
  if (stateOf(found.item) !== 'open' || !routes.includes(route)) return refuse(409, `${id} is not routed to ${w.role === 'main' ? 'you' : 'the partner'}${stateOf(found.item) === 'open' ? '' : ` (it is ${stateOf(found.item)})`}: nothing to hand on.`)
  const why = line(body.why, 300)
  if (why === '') return refuse(400, 'Say in one line in "why" why the person answers it: it stands on its card.')
  // The person's "A" (2026-11-02, the live Q590: "Why is he asking me for it. this is autopilot is turned on correct?"): while Autopilot
  // is on, the partner's hand-over of a new look of the focus goal waits for that goal's recap instead of standing for the person (a
  // worker's look goes to the partner first, as before, and reaches this only when the partner hands it on); the
  // partner's why stays in the ask's History. Anything else the partner hands over (and a look that names a click, a sign-in, ...) is the person's.
  // The person's "Yes, clear them" (2026-11-04, the live Q616: Main's "reopen the Q600 play link"): an own-senses do or look of a step of
  // the focus goal that the main chat or the partner hands on waits there too (a do, and the main chat's look: its own Route line).
  const isChat = w.role !== 'server'
  if (w.autopilot === true && isChat && ['look', 'do'].includes(valueOf(found.item, 'Asks'))) {
    const by = w.role === 'main' ? 'main' : 'partner'
    const decided = autopilotRoute(found.item, { ...routeCtx(w), handedWhy: why, handedBy: by })
    if (decided.to === 'recap' && (decided.handedOn !== undefined || (by === 'partner' && valueOf(found.item, 'Asks') === 'look'))) {
      const kept = await routeAsk(id, 'recap', w, decided.handedOn === undefined ? HANDED_KEPT_WORDS : handedOnKeptWords(by), decided.step ?? null, { said: { by: w.who, words: `to the person: ${why}` }, placed: decided.placedBy === 'link' ? PLACED_BY_LINK : PLACED_BY_PICTURE, freesStep: true })
      if (kept.ok) return changed(kept.item, `${id} waits for the goal's recap: Autopilot is on, so the focus goal's ${valueOf(found.item, 'Asks')} is judged there, not handed to the person now (${why}).`, kept.wake === null ? {} : { wake: kept.wake })
    }
  }
  const card = w.role === 'server'
    ? /^the partner /i.test(why) ? `Your partner ${why.replace(/^the partner /i, '')}: it is yours` : `${why[0].toUpperCase()}${why.slice(1)}: it is yours`
    : w.role === 'main' ? `The main chat hands this to you: ${why}` : `Your partner hands this to you: ${why}`
  const item = put(put(copy(found.item), 'Route', 'person'), 'Since', stamp(w.now))
  item.sections.set('Route', [card])
  const next = appendHistory(item, w.role === 'server' ? 'server' : w.who, `to the person: ${why}`, w.now)
  const done = await save(next, found.text, w)
  return done.ok ? changed(next, `${id} goes to the person: ${why}.`) : done
}

/** The "put under" line's words for a look of the focus goal that no row of the recap names: its picture names the step. */
const PLACED_BY_PICTURE = 'the step its picture names'

/** Autopilot (2026-10-31): the store's open asks (Q<n>) in id order, as `w` reads them. */
const openAsksAll = w => [...w.store.items.values()].filter(one => kindOf(one) === 'ask' && stateOf(one) === 'open' && /^Q\d+$/.test(valueOf(one, 'Id') ?? ''))
  .sort((a, b) => byId(valueOf(a, 'Id'), valueOf(b, 'Id')))

/** Autopilot: `w` with the store read anew (within the call: the files it wrote, B867). */
const freshOf = async w => ({ ...w, store: { ...w.store, ...(await readStore(w.dir, w.fs)) } })

/**
 * Autopilot: an open ask given its route (`to`), once: the Route field and one History line. Partner: its 30 minutes start now.
 * Recap (the coordinator's ruling, 2026-10-31): its step reads `Recap verdict: waits (Q<n>)` first, and a blocking ask is
 * blocking no more (its worker goes on). `step` (2026-11-02): an ask under no step that the goal's recap asks for a step it
 * names (autopilot.mjs `recapAskOf`, `focusLookOf`) is put under that step first: `Of: <step>`, then marked as any recap wait.
 * `said` (`{ by, words }`): a History line of a chat that comes first (the partner's hand-over that Autopilot keeps for the recap);
 * `placed`: the words of the "put under" line when no row of the recap names the step (`focusLookOf`). `freesStep` (a look the
 * partner handed over that Autopilot keeps for the recap, 2026-11-02): a blocking ask held its step 'waiting on you'; the step goes
 * on as a withdrawn ask's would (`goOnOrPark`), and its owner is the one to wake (`owner` in the answer).
 */
async function routeAsk(id, to, w, card = null, step = null, { said = null, placed = null, freesStep = false } = {}) {
  const found = await load(id, w, { kind: ['ask'] })
  if (!found.ok || stateOf(found.item) !== 'open') return { ok: false }
  const wasBlocking = valueOf(found.item, 'Blocking') === 'yes'
  let item = put(copy(found.item), 'Route', to)
  const isPlaced = to === 'recap' && step !== null && valueOf(found.item, 'Of') === null && STEP_ID.test(step)
  if (isPlaced) put(item, 'Of', step)
  // The partner's 30-minute rule reads the ask's filing (reconcile.mjs): an older ask routed now gets its 30 minutes from now.
  if (to === 'partner') put(item, 'Filed', String(w.now))
  if (card !== null) item.sections.set('Route', [card])
  if (said !== null) item = appendHistory(item, said.by, said.words, w.now)
  item = appendHistory(item, 'server', routedWords(to), w.now)
  if (isPlaced) item = appendHistory(item, 'server', putUnderWords(step, placed ?? "which the goal's recap names"), w.now)
  if (to === 'recap' && valueOf(item, 'Blocking') === 'yes') item = appendHistory(put(item, 'Blocking', 'no'), 'server', RECAP_GOES_ON, w.now)
  item = ordered(item)
  const of = valueOf(item, 'Of')
  let owner = null
  if (to === 'recap' && of !== null && STEP_ID.test(of)) {
    const under = await load(of, w, { kind: ['step'] })
    if (!under.ok) return under
    let marked = appendHistory(underStep(under.item, [recapVerdictWords('waits', id)]), 'server', `autopilot: ${id} waits for the goal's recap`, w.now)
    // The step it alone held goes on (with a worker on another step, it is parked), as when the ask is withdrawn.
    if (freesStep && wasBlocking && stateOf(marked) === 'waiting on you') {
      const goes = goOnOrPark(marked, w, flowCtx(w, [item, marked]), ` (${id} waits for the goal's recap)`)
      marked = goes.item
      if (goes.freed) owner = valueOf(marked, 'Owner')
    }
    const wrote = await save(marked, under.text, w)
    if (!wrote.ok) return wrote
  }
  const done = await save(item, found.text, w)
  return done.ok ? { ok: true, item, wake: owner === null ? null : { to: owner, id, kind: 'recap-kept', line: `${id} waits for the goal's recap: go on` } } : done
}

/** B1240: the History line of a recap wait routed anew because its step is still at work (`rerouteAtWork`). */
export const reroutedAtWorkWords = state => `autopilot: re-routed: its step is still at work (${state}); only finished work waits for the recap`
/** B1240 (chat 1's review): the History line of a recap wait routed anew because its step is in no work block of the goal. */
export const reroutedNoBlockWords = goal => `autopilot: re-routed: its step is in no work block of ${goal}, so no recap judges it`

/**
 * B1240 (F31): a recap wait (`Route: recap`, no kept look) whose step `step` is still at work, routed anew: with Autopilot on (`on`) where
 * `autopilotRoute` sends it now (its step at work, `recapOr` no longer gives the recap: a verdict to the partner, the rest by its rules;
 * a worker's look with pictures becomes a kept look, its step goes on), else to the person. `{ id, to, wake }`, or null when it could not
 * be written (the next pass tries again).
 */
async function rerouteAtWork(item, step, on, w, words = reroutedAtWorkWords(valueOf(step, 'State'))) {
  const id = valueOf(item, 'Id')
  const said = { by: 'server', words }
  const decided = on ? autopilotRoute(item, routeCtx(w)) : { to: 'person' }
  const isKept = decided.to === 'recap' && decided.kept === true
  // Nothing else may send it back to the recap while its step is at work: the person's, to be safe.
  const to = decided.to === 'recap' && !isKept ? 'person' : decided.to
  const done = isKept
    ? await routeAsk(id, 'recap', w, KEPT_LOOK_WORDS, decided.step ?? null, { said, placed: PLACED_BY_PICTURE, freesStep: true })
    : await routeAsk(id, to, w, decided.earlier === undefined ? null : earlierCardWords(decided.earlier), null, { said })
  return done.ok ? { id, to, wake: done.wake ?? null } : null
}

/**
 * Autopilot (2026-10-31): the board's pass at each refresh (`on`: the setting). While on, every open ask without a route (or
 * with the default `Route: person`, never one handed on) is routed once (autopilot.mjs `autopilotRoute`). Whatever the setting,
 * what was routed runs its course: an ask routed to `advice` is answered with its advice (`Answered by: autopilot`, the
 * partner's daily note with Undo); one routed to the main chat goes to the person after the partner's 30 minutes; one that
 * waits for a recap whose step is of no focus goal any more goes to the person. While on, a step's open refine questions are
 * answered with their advice and the step goes on (`refines`: the board sends the refine word); a question without advice
 * goes back to the Advisor once per step. Answers `{ routed, answered, escalated, mainAsks, refines, wakes }`.
 * Every pass while on (the switch-on's sweep since 2026-11-02, every pass since Autopilot v2, the person's "B": "if autopilot is
 * turned on, the outstanding, needing for attentions get reevaluated and possible resolved if autopilot would answer them") also
 * judges anew the asks the board itself routed to the person (autopilot.mjs `isBoardRoutedPerson`, never one somebody handed on)
 * and routes them when the answer is anything but the person; what the switch-on (`body.sweep`) moved into the recap is kept for
 * the Undo (autopilotCleared.mjs, `autopilot-cleared.json`).
 */
async function autopilot(body, w) {
  const on = body.on === true
  const isSweep = on && body.sweep === true
  const ctx = routeCtx(w)
  const routed = []
  const answered = []
  const escalated = []
  const refines = []
  // The person's "Yes, clear them" (2026-11-04): the open asks the focus goal's recap has answered already, closed by this pass.
  const recapClosed = []
  const wakes = []
  // The partner's hand-overs this pass kept for the recap (the person's "A"): each is kept for the Undo, at every pass.
  const kept = []
  // Autopilot v2: the asks this pass judged anew (they stood for the person): one it moved into the recap is kept for the Undo too.
  const judgedAgain = new Set()
  // The person's "Yes, fold them" (2026-11-04, the live Q626 "Nothing is required.", routed to Main, then to the person after 30 minutes): at
  // every pass an open ask that asks nothing closes first, its words in the Information list; the loops below leave it out.
  const informed = new Set()
  const open = () => openAsksAll(w).filter(one => !informed.has(valueOf(one, 'Id')))
  if (on) {
    for (const item of openAsksAll(w)) {
      if (asksNothingOf(item) !== null && await closeAsksNothing(item, w)) informed.add(valueOf(item, 'Id'))
    }
    for (const item of open()) {
      const route = valueOf(item, 'Route')
      // Autopilot v2 (the person's "B", 2026-11-02: "autopilot doesnt help me enough i still get way too many signels"): every pass,
      // not only the switch-on's sweep, judges anew an ask the board itself routed to the person (`isBoardRoutedPerson`), so what
      // the new rule decides for them leaves Needs your attention; never one a chat or the partner handed on, nor the person's
      // take-back (their words stand on its card).
      const isAgain = isBoardRoutedPerson(item)
      if (valueOf(item, 'Via') === 'refine') continue
      // Rule 15: an ask that was held and released stays with the person: no pass routes it again (it would escalate and be held again).
      if (wasReleased(item)) continue
      if (!isAgain && (isAutopilotRouted(item) || (route !== null && !(route === 'person' && !isExplicitPerson(item))))) continue
      const decided = autopilotRoute(item, isAgain ? { ...ctx, again: true } : ctx)
      if (isAgain && decided.to === 'person') continue
      // The review's ruling (2026-11-04): a pass never answers with the advice an ask that stood for the person (they may have it
      // open, as Q598 after a focus switch); the advice is taken only at the filing and at the switch-on's sweep.
      if (isAgain && !isSweep && decided.to === 'advice') continue
      // A worker's look with pictures of the focus goal (the ruling on v2, 2026-11-02) is kept as the partner's hand-over is: its kept
      // line, put under the step its picture names, its step goes on; read anew, as the hand-overs below are.
      let done = decided.kept === true
        ? await routeAsk(valueOf(item, 'Id'), 'recap', await freshOf(w), KEPT_LOOK_WORDS, decided.step ?? null, { placed: PLACED_BY_PICTURE, freesStep: true })
        : await routeAsk(valueOf(item, 'Id'), decided.to, w, decided.earlier === undefined ? null : earlierCardWords(decided.earlier), decided.step ?? null)
      // A step the recap names that the store cannot give: the ask is the person's, as before.
      if (!done.ok && decided.step !== undefined) {
        decided.to = 'person'
        done = await routeAsk(valueOf(item, 'Id'), 'person', w)
      }
      if (done.ok) routed.push({ id: valueOf(item, 'Id'), to: decided.to })
      if (done.ok && decided.kept === true && done.wake !== null && done.wake !== undefined) wakes.push(done.wake)
      // One that stood for the person is kept for the Undo: a kept look as "kept for your recap", any other recap move as moved.
      if (done.ok && isAgain && decided.kept === true && decided.to === 'recap') kept.push(valueOf(item, 'Id'))
      else if (done.ok && isAgain) judgedAgain.add(valueOf(item, 'Id'))
    }
    // The partner's hand-over of a look (the person's "A", 2026-11-02, the live Q590: "Why is he asking me for it. this is autopilot
    // is turned on correct?"), at every pass: one that stands for the person because the partner escalated it, and that a new look
    // of the focus goal now answers with the recap, waits for the recap. Never one the person took back (the Undo's line stands on its
    // card), nor one handed on by the main chat or the board, nor one whose words or why name what only the person's hands can do.
    // The store is read anew before each (as the pass does elsewhere, `freshOf`): two blocking hand-overs of one step hold it each
    // until the other is kept, so the last one frees it.
    // The person's "Yes, clear them" (2026-11-04, the live Q616): the same for an own-senses do or look the main chat or the partner handed on
    // (their Route line says who: `handOverOf`); the main chat's look and any do carry the hand-on line.
    for (const item of open()) {
      const handed = handOverOf(item)
      if (handed === null || !['look', 'do'].includes(valueOf(item, 'Asks'))) continue
      const decided = autopilotRoute(item, { ...ctx, handedWhy: handed.why, handedBy: handed.by })
      if (decided.to !== 'recap' || (decided.handedOn === undefined && (handed.by === 'main' || valueOf(item, 'Asks') !== 'look'))) continue
      const card = decided.handedOn === undefined ? HANDED_KEPT_WORDS : handedOnKeptWords(handed.by)
      const done = await routeAsk(valueOf(item, 'Id'), 'recap', await freshOf(w), card, decided.step ?? null, { placed: decided.placedBy === 'link' ? PLACED_BY_LINK : PLACED_BY_PICTURE, freesStep: true })
      if (!done.ok) continue
      routed.push({ id: valueOf(item, 'Id'), to: 'recap' })
      kept.push(valueOf(item, 'Id'))
      if (done.wake !== null && done.wake !== undefined) wakes.push(done.wake)
    }
  }
  // A question the recap has answered closes (the person's "Yes, clear them", 2026-11-04, the live Q595: "give your verdict on row 9 in G60's
  // recap", approved in round 2 two days before): an open look, do or Accept card that names a row of the focus goal's recap, or waits in
  // it under a step, whose standing verdict is approved, closes with the recap's words and wakes its chat. At every pass, before the net
  // below hands a recap wait of an approved row back. Only while Autopilot is on; a row sent back stays (it is judged anew).
  if (on && (w.focusGoal ?? null) !== null && (w.recapRows ?? []).length > 0) {
    for (const item of openAsksAll(w)) {
      const row = recapClosesAsk(item, { focusGoal: w.focusGoal, rows: w.recapRows, items: w.store.items })
      if (row === null) continue
      const answer = `Approved in the recap of ${row.goal}${Number.isInteger(row.round) ? `, round ${row.round}` : ''}${row.title ? `: ${line(row.title, 120)}` : ''}.`
      const done = await closeByRecap(valueOf(item, 'Id'), answer, row.goal, true, await freshOf(w))
      if (done === null) continue
      recapClosed.push(done.id)
      if (done.wake !== null) wakes.push(done.wake)
    }
  }
  let now = await freshOf(w)
  for (const item of openAsksAll(now).filter(one => valueOf(one, 'Route') === 'advice')) {
    const id = valueOf(item, 'Id')
    const found = await load(id, now, { kind: ['ask'] })
    if (!found.ok || stateOf(found.item) !== 'open' || valueOf(found.item, 'Route') !== 'advice') continue
    const answer = adviceAnswerOf(found.item)
    let done = answer === null
      ? await routeAsk(id, 'person', now, 'Autopilot found no advice to take: it is yours')
      : await decideFor(found, { text: [answer], why: TOOK_ADVICE, by: 'autopilot' }, now)
    // The review (2026-10-31): an answer the board cannot write (its step gone, a file it cannot write) goes to the person at once.
    if (!done.ok && answer !== null) {
      const handed = await routeAsk(id, 'person', now, `Autopilot could not write its answer (${line(done.why ?? 'not written', 160)}): it is yours`)
      if (handed.ok) escalated.push(id)
      now = await freshOf(w)
      continue
    }
    if (!done.ok) continue
    if (answer === null) escalated.push(id)
    else {
      answered.push(id)
      for (const wake of [done.result.wake, done.result.wakeOwner]) if (wake !== null && wake !== undefined) wakes.push(wake)
    }
    now = await freshOf(w)
  }
  const mainAsks = []
  const limit = Number.isFinite(body.limitMs) ? body.limitMs : PARTNER_ANSWER_MS
  for (const item of openAsksAll(now).filter(one => ['main', 'recap'].includes(valueOf(one, 'Route')))) {
    const id = valueOf(item, 'Id')
    if (valueOf(item, 'Route') === 'main') {
      const since = Number.isFinite(routedAt(item, 'main')) ? routedAt(item, 'main') : askFiledMs(item)
      if (Number.isFinite(since) && now.now - since >= limit) {
        const done = await escalate({ id, why: `the main chat did not do it in ${Math.round(limit / 60_000)} min` }, { ...now, role: 'server', who: 'server' })
        if (done.ok) escalated.push(id)
      } else mainAsks.push(id)
      continue
    }
    // The goal's own ask (no step, 2026-11-02): it waits while the focus goal's recap is the one its words link; else it is the person's.
    if (valueOf(item, 'Of') === null) {
      const path = focusRecapPathOf(now.recaps, now.focusGoal ?? null)
      if (path !== null && linksRecap(askLinkWords(item), path)) continue
      const handed = await routeAsk(id, 'person', now, 'The recap it links is not the focus goal\'s recap now, so it will not answer this: it is yours')
      if (handed.ok) escalated.push(id)
      continue
    }
    // A recap wait whose step is gone, or of no focus goal now: its recap will not come; it is the person's. So is one whose
    // goal demo came without a row for its step (nothing would close it).
    const step = now.store.items.get(valueOf(item, 'Of') ?? '')
    // B1240 (F31, the person's "1. yes", 2026-11-16; the live B1149 parked 44 h on Q789): only finished work waits for the recap. A recap
    // wait whose step is still at work (never a kept look: it holds no worker) is routed anew, as it would be filed now (autopilot.mjs
    // `recapOr`): with Autopilot on by its rules, else to the person. One History line says why.
    // Chat 1's review (the live Q817 on B1205): likewise one of a focus-goal step in no work block of the goal: no recap judges it.
    const noBlock = step !== undefined && (now.focusGoal ?? null) !== null && valueOf(step, 'Goal') === now.focusGoal && isInNoBlock(valueOf(step, 'Id'), now.store.items, now.focusSteps ?? null)
    if (step !== undefined && (RECAP_AT_WORK.includes(valueOf(step, 'State')) || noBlock) && !isKeptLook(item)) {
      const done = await rerouteAtWork(item, step, on, now, RECAP_AT_WORK.includes(valueOf(step, 'State')) ? reroutedAtWorkWords(valueOf(step, 'State')) : reroutedNoBlockWords(now.focusGoal))
      if (done !== null) routed.push({ id: done.id, to: done.to })
      if (done !== null && done.wake !== null) wakes.push(done.wake)
      now = await freshOf(w)
      continue
    }
    const isFocus = step !== undefined && (now.focusGoal ?? null) !== null && valueOf(step, 'Goal') === now.focusGoal
    const isNamed = (now.recaps ?? []).some(one => one.step === valueOf(item, 'Of'))
    // A look the partner handed over stays on the recap even when no row names it (the person's "A", 2026-11-02): it is answered in its
    // window. Every other recap wait (a checker's look, one below its target, an Accept card) has this net as it always had.
    if (isFocus && (now.focusHasDemo !== true || isNamed || isKeptLook(item))) continue
    const done = await routeAsk(id, 'person', now, isFocus ? 'The goal demo came without its step, so the recap will not answer it: it is yours' : recapGoneWords)
    if (done.ok) escalated.push(id)
  }
  if (on) {
    const byStep = new Map()
    // A held ask (Route asker) waits for its chat: the advice is never taken for it.
    for (const item of openAsksAll(now).filter(one => valueOf(one, 'Via') === 'refine' && valueOf(one, 'Route') !== HOLD_ROUTE && STEP_ID.test(valueOf(one, 'Of') ?? ''))) {
      byStep.set(valueOf(item, 'Of'), [...(byStep.get(valueOf(item, 'Of')) ?? []), item])
    }
    for (const [stepId, asks] of byStep) {
      const done = await refineByAdvice(stepId, asks, now)
      if (done === null) continue
      refines.push(done)
      now = await freshOf(w)
    }
  }
  // The switch-on keeps what it moved into the recap (the page: "Autopilot cleared N", with an Undo for a day); every pass keeps the
  // partner's hand-overs it kept for the recap (the person's "A", 2026-11-02), and (Autopilot v2) what it judged anew into the recap:
  // they stood for the person before. What it decided otherwise has its own Undo (the daily note's).
  let clearedWhy = null
  const titleOf = id => valueOf(w.store.items.get(id), 'Title') ?? id
  const moved = [
    ...routed.filter(one => one.to === 'recap' && !kept.includes(one.id) && (isSweep || judgedAgain.has(one.id))).map(one => clearedItem(one.id, titleOf(one.id), 'recap', MOVED_WORDS)),
    ...kept.map(id => clearedItem(id, titleOf(id), 'recap', KEPT_WORDS)),
  ]
  if (moved.length > 0) {
    const file = await readAutopilotClearedFile(w.dir, w.fs)
    const next = isSweep ? startedCleared(file.record, moved, w.now) : addedCleared(file.record, moved, w.now)
    const saved = await writeAutopilotClearedFile(w.dir, next, w.fs, { expected: file.text })
    // The asks are routed already: a record that could not be kept is told, not refused.
    if (!saved.ok) clearedWhy = saved.why
  }
  const count = routed.length + answered.length + escalated.length + refines.length + recapClosed.length + informed.size
  const text = count === 0 ? 'Nothing to route.' : [
    routed.length === 0 ? null : `Routed ${routed.map(one => `${one.id} to ${one.to}`).join(', ')}`,
    answered.length === 0 ? null : `answered with the advice: ${answered.join(', ')}`,
    escalated.length === 0 ? null : `to the person: ${escalated.join(', ')}`,
    refines.length === 0 ? null : `refine questions: ${refines.map(one => one.step).join(', ')}`,
    recapClosed.length === 0 ? null : `closed by the recap: ${recapClosed.join(', ')}`,
    informed.size === 0 ? null : `closed as information only: ${[...informed].join(', ')}`,
  ].filter(Boolean).join('; ')
  return { ok: true, result: { text: `${text}.`, changed: count > 0, routed, answered, escalated, mainAsks, refines, recapClosed, informed: [...informed], wakes, ...(clearedWhy === null ? {} : { clearedWhy }) } }
}

/**
 * The review of 2026-11-04: what a recap-closed ask's `Answered by` says. It is the person's own verdict in the recap, but it is no answer they typed
 * to that question: so it never stands as their slim "Answered" card in Needs your attention (the page's `slim`), and it is not "decided for you"
 * (no Undo): `isDecidedForYou` knows only the partner, Autopilot and the main chat.
 */
const RECAP_BY = 'recap'

/** An ask's title and words in one line, as the recap link is looked for in them. */
const askLinkWords = item => `${valueOf(item, 'Title') ?? ''} ${(item.sections.get('Text') ?? []).join(' ')}`

/**
 * Autopilot: a step's open refine questions (`asks`), as "Take the advice" would answer them: each with advice gets it as its
 * answer, written with its question in the step's refine block ("autopilot: took the advice" in History); a question without
 * advice sends the refine back to the Advisor with REFINE_BACK_WORDS, once per step (a later one stays the person's). A question
 * that drops the step stays the person's. `{ step, took, back }`, or null when nothing was written.
 */
async function refineByAdvice(stepId, asks, w) {
  const found = await load(stepId, w, { kind: ['step'] })
  if (!found.ok || CLOSED_STEP.includes(stateOf(found.item))) return null
  const questions = blockQuestions(found.item)
  // B1715 (entry 24): the board's own line, by its first words (autopilot.mjs `isSentBackLine`), never a quote.
  const sentBefore = (found.item.sections.get('History') ?? []).some(isSentBackLine)
  const took = []
  let back = false
  for (const ask of asks) {
    const index = questionIndex(questions, ask, w)
    if (index < 0 || / Answer: /.test(questions[index]) || dropsStep(questions[index], stepId)) continue
    const { answer } = refineAdviceOf(questions[index])
    // The re-review of v2 (2026-11-04): an advice the board never takes (the person's hands, a goal's start, a focus switch, a
    // rebuild, a goal's verdict, what they meant): the question stays with the person, as today's refine question.
    if (answer !== null && refineStaysPersonsOf(questions[index], stepId, w.focusGoal ?? null) !== null) continue
    if (answer !== null) took.push({ index, answer, ask })
    else if (!sentBefore) back = true
  }
  if (took.length === 0 && !back) return null
  const text = `## -\n${stepLine(found.item)}\n${stepNotes(found.item).join('\n')}\n`
  const written = answerRefine(text, stepId, took.map(({ index, answer }) => ({ index, answer })), back ? REFINE_BACK_WORDS : '')
  if (!written.ok) return null
  const read = migrateBacklog(written.text, { now: w.now }).items.get(stepId)
  if (read === undefined) return null
  let item = copy(found.item)
  setRefine(item.sections, read.sections)
  put(item, 'Refined', valueOf(read, 'Refined'))
  if (took.length > 0) item = appendHistory(item, 'server', `${TOOK_ADVICE}: ${took.map(one => valueOf(one.ask, 'Id')).join(', ')}`, w.now)
  if (back) item = appendHistory(item, 'server', `${SENT_BACK}: ${REFINE_BACK_WORDS}`, w.now)
  const done = await save(item, found.text, w)
  if (!done.ok) return null
  for (const one of took) await settleAsk(w, one.ask, 'answered', one.answer, `${TOOK_ADVICE}: ${line(one.answer, 200)}`)
  return { step: stepId, took: took.map(one => valueOf(one.ask, 'Id')), back }
}

/**
 * Autopilot (2026-10-31): the person's answer of a goal's recap (the goal demo's Send, server.mjs): each ask that waits for the
 * recap (Route: recap) under a step of a part they approved or sent back closes with that answer, and the chat that asked is
 * woken with it (`wakes`). `body`: `{ goal, round, path, parts: [{ verdict, steps, comment, title }] }`. The goal's own ask (2026-11-02,
 * no step, `Route: recap`, its words link the goal's recap: "Open the recap and try it") is answered by the first verdict the
 * person sends in that recap (`path`, else the recap rows of the goal in `w.recaps`): "Answered in the recap of <goal>, round <n>."
 * The person's "Yes, clear them" (2026-11-04), with Autopilot on and for the focus goal's recap only: an open look, do or Accept card
 * of any route whose words name a row they judged ("row 9 in G60's recap", `recapRowNumberOf`) closes with that row's answer too.
 */
async function recapAnswered(body, w) {
  const goal = line(body.goal, 20)
  const round = Number.isInteger(body.round) ? body.round : null
  const closed = []
  const wakes = []
  for (const part of Array.isArray(body.parts) ? body.parts : []) {
    const isApproved = part?.verdict === 'approved'
    if (!isApproved && part?.verdict !== 'sent-back') continue
    const answer = isApproved
      ? `Approved in the recap of ${goal}${round === null ? '' : `, round ${round}`}${part.title ? `: ${line(part.title, 120)}` : ''}.`
      : `Sent back in the recap of ${goal}${round === null ? '' : `, round ${round}`}${part.title ? `: ${line(part.title, 120)}` : ''}: "${line(part.comment, 600)}"`
    for (const stepId of (Array.isArray(part.steps) ? part.steps : []).filter(one => STEP_ID.test(String(one)))) {
      // T20.1: a kept look is a row of the recap of its own (src/recapRound.mjs): the person judges it there, a verdict on the row of its step
      // does not answer it.
      const waiting = openAsksAll(w).filter(one => valueOf(one, 'Route') === 'recap' && valueOf(one, 'Of') === stepId && !closed.includes(valueOf(one, 'Id')) && !isKeptLook(one))
      for (const ask of waiting) {
        const id = valueOf(ask, 'Id')
        const found = await load(id, w, { kind: ['ask'] })
        if (!found.ok || stateOf(found.item) !== 'open') continue
        let item = put(put(put(copy(found.item), 'State', 'answered'), 'Since', stamp(w.now)), 'Answered by', RECAP_BY)
        item.sections.set('Answer', [answer])
        item = ordered(appendHistory(item, 'server', `closed by the goal's recap: ${line(answer, 200)}`, w.now))
        const done = await answerStep(w, item, found.text, stepId, step => {
          const mine = appendHistory(underStep(step, [`${id} closed by the recap of ${goal} on ${at(w.now)}: ${line(answer, 200)}`, recapVerdictWords(isApproved ? 'approved' : 'sent back', id)]), 'server', `${id} closed by the goal's recap`, w.now)
          return stateOf(mine) === 'waiting on you' ? goOnOrPark(mine, w, flowCtx(w, [item, mine]), ` (${id} closed by the recap)`).item : mine
        })
        if (!done.ok) continue
        closed.push(id)
        const asker = valueOf(found.item, 'Owner')
        if (asker !== null) wakes.push({ to: asker, id, title: valueOf(found.item, 'Title') ?? '', text: `The person answered this in the goal's recap: ${answer}` })
      }
    }
    // The ask whose words name this row (Q595's shape), of any route.
    const number = w.autopilot === true && goal === (w.focusGoal ?? null) ? rowNumberOfTitle(part?.title) : null
    if (number === null) continue
    for (const ask of openAsksAll(w)) {
      const id = valueOf(ask, 'Id')
      // T20.1: a kept look or do is a row of the recap of its own: the verdict on another row does not answer it.
      if (closed.includes(id) || !isRecapVerdictAsk(ask) || isTakenBack(ask) || isKeptLook(ask)) continue
      // The review of 2026-11-04: "row 9" means this recap's row 9 only for an ask of this goal.
      if (!isOfRecapGoal(ask, goal, w.store.items)) continue
      if (recapRowNumberOf(`${valueOf(ask, 'Title') ?? ''} ${(ask.sections.get('Text') ?? []).join(' ')}`.replace(/\s+/g, ' '), goal) !== number) continue
      const done = await closeByRecap(id, answer, goal, isApproved, w)
      if (done === null) continue
      closed.push(id)
      if (done.wake !== null) wakes.push(done.wake)
    }
  }
  const paths = [line(body.path, 300), ...(w.recaps ?? []).filter(one => one.goal === goal).map(one => one.path)].filter(one => typeof one === 'string' && one !== '')
  if (paths.length > 0 && (Array.isArray(body.parts) ? body.parts : []).some(part => ['approved', 'sent-back'].includes(part?.verdict))) {
    const answer = `Answered in the recap of ${goal}${round === null ? '' : `, round ${round}`}.`
    for (const ask of openAsksAll(w).filter(one => valueOf(one, 'Route') === 'recap' && valueOf(one, 'Of') === null && paths.some(path => linksRecap(askLinkWords(one), path)))) {
      const id = valueOf(ask, 'Id')
      const found = await load(id, w, { kind: ['ask'] })
      if (!found.ok || stateOf(found.item) !== 'open') continue
      let item = put(put(put(copy(found.item), 'State', 'answered'), 'Since', stamp(w.now)), 'Answered by', RECAP_BY)
      item.sections.set('Answer', [answer])
      item = ordered(appendHistory(item, 'server', `closed by the goal's recap: ${answer}`, w.now))
      const done = await answerStep(w, item, found.text, null, step => step)
      if (!done.ok) continue
      closed.push(id)
      const asker = valueOf(found.item, 'Owner')
      if (asker !== null) wakes.push({ to: asker, id, title: valueOf(found.item, 'Title') ?? '', text: `The person answered this in the goal's recap: ${answer}` })
    }
  }
  return { ok: true, result: { text: closed.length === 0 ? 'No ask waited for this recap.' : `Closed by the recap: ${closed.join(', ')}.`, changed: closed.length > 0, closed, wakes } }
}

/**
 * The person's "Yes, clear them" (2026-11-04): an open ask the goal's recap has answered closes with the recap's words (`answer`, as
 * `recapAnswered` writes them), its step (a step it is of) told in one line, and the chat that asked woken with it. `{ id, wake }`, or null
 * when the ask is not open any more or cannot be written.
 */
async function closeByRecap(id, answer, goal, isApproved, w) {
  const found = await load(id, w, { kind: ['ask'] })
  if (!found.ok || stateOf(found.item) !== 'open') return null
  const of = valueOf(found.item, 'Of')
  const isRouted = valueOf(found.item, 'Route') === 'recap'
  let item = put(put(put(copy(found.item), 'State', 'answered'), 'Since', stamp(w.now)), 'Answered by', RECAP_BY)
  item.sections.set('Answer', [answer])
  item = ordered(appendHistory(item, 'server', `closed by the goal's recap: ${line(answer, 200)}`, w.now))
  const done = await answerStep(w, item, found.text, of !== null && STEP_ID.test(of) ? of : null, step => {
    const mine = appendHistory(underStep(step, [`${id} closed by the recap of ${goal} on ${at(w.now)}: ${line(answer, 200)}`, ...(isRouted ? [recapVerdictWords(isApproved ? 'approved' : 'sent back', id)] : [])]), 'server', `${id} closed by the goal's recap`, w.now)
    return stateOf(mine) === 'waiting on you' ? goOnOrPark(mine, w, flowCtx(w, [item, mine]), ` (${id} closed by the recap)`).item : mine
  })
  if (!done.ok) return null
  const asker = valueOf(found.item, 'Owner')
  return { id, wake: asker === null ? null : { to: asker, id, title: valueOf(found.item, 'Title') ?? '', text: `The person answered this in the goal's recap: ${answer}` } }
}

/** Autopilot (2026-10-31): the open asks routed to the main chat, each in one line, and how to answer them; `{ text, ids }`. */
function mainRoutedAsks(w) {
  const routed = openAsksAll(w).filter(item => valueOf(item, 'Route') === 'main')
  if (routed.length === 0) return { text: '', ids: [] }
  const shown = routed.map(item => {
    const of = valueOf(item, 'Of')
    const owner = valueOf(item, 'Owner')
    const advice = valueOf(item, 'Advice')
    return `- ${valueOf(item, 'Id')} ${valueOf(item, 'Asks') ?? 'do'} from ${owner === null ? 'nobody' : bare(owner, w.prefix)}${of === null ? '' : ` on ${of}`}: ${valueOf(item, 'Title') ?? ''}${advice === null ? '' : ` · advised: ${advice}`}`
  })
  const first = valueOf(routed[0], 'Id')
  return {
    text: ['Asks you do for the person (Autopilot; roles/main.md, "Autopilot"):', ...shown,
      `Do each if a chat can, then: work partner-answer ${first} with "text" (what was done) and "why" (one line). If no chat can (an account, money, a permission, the app itself): work escalate ${first} with "why" (one line why no chat can).`].join('\n'),
    ids: routed.map(item => valueOf(item, 'Id')),
  }
}

/**
 * Partner answers (2026-10-19): the person takes a partner's answer back (`ask` as load answers it), from the daily note's
 * line or the ask's card: the ask opens again for them (Route: person, a line that says what the partner had answered),
 * the note's line is marked, a step its holder blocked on it waits on the person again, and the asking chat is told
 * once to wait. Once only; `check` only says whether it may be done.
 */
async function takeBack(ask, body, w) {
  const id = valueOf(ask.item, 'Id')
  const noteId = valueOf(ask.item, 'Daily note')
  const routeLines = ask.item.sections.get('Route') ?? []
  if (!isDecidedForYou(ask.item)) {
    if (stateOf(ask.item) === 'open' && routeLines.some(one => / you took it back$/.test(one))) return { ok: true, result: { id, text: 'Taken back already.', changed: false, asked: true } }
    return refuse(409, `${id} is no answer of your partner's: there is nothing to take back.`)
  }
  // The review of Autopilot v2 (2026-11-04: the Undo of the partner's Accept led nowhere, its step stayed done and the reopened card
  // was withdrawn a minute later): the Undo of an Accept that ticked the card's step moves the step back to review, so the card
  // stands for the person again; when the flow lets nobody move it back, the Undo refuses with one line and changes nothing.
  const of = valueOf(ask.item, 'Of')
  const ticked = w.store.items.get(of ?? '')
  const reopens = valueOf(ask.item, 'Via') === ACCEPT_VIA && acceptReading(ask.item.sections.get('Answer') ?? []) === 'accept' && ticked !== undefined && stateOf(ticked) === 'done'
  if (reopens) {
    const back = move(ticked, 'review', 'person', w, flowCtx(w, [ticked]))
    if (!back.ok) return refuse(409, `${id} cannot be taken back: its Accept closed ${of}, and the flow lets nobody move a done step back to review (${back.why}). Nothing changed.`)
  }
  if (body.check === true) return { ok: true, result: { id, text: 'It may be taken back.', changed: false, asked: false, undo: { ask: id, note: noteId } } }
  // The review's findings: the note's line is marked first; a note that cannot be marked fails the take-back loudly,
  // and nothing changes, so its Undo stays.
  const listed = (ask.item.sections.get(NOTE_LINE) ?? [])[0] ?? null
  let marked = null
  if (noteId !== null && listed !== null) {
    const note = await load(noteId, w, { kind: ['note'] })
    if (!note.ok && note.status !== 404) return refuse(note.status, `${note.why} Nothing changed; try Undo again.`)
    if (note.ok && decidedOf(note.item).includes(listed) && !undoneOf(note.item).includes(listed)) {
      const next = copy(note.item)
      next.sections.set(UNDONE, [...(note.item.sections.get(UNDONE) ?? []), `- ${listed} (${stamp(w.now)})`])
      const written = said(next, w, `taken back: ${line(listed, 200)}`)
      const done = await save(written, note.text, w)
      if (!done.ok) return refuse(done.status, `${noteId} could not be marked (${done.why.replace(/; try again\.$/, '')}): nothing changed; try Undo again.`)
      marked = { text: note.text, written: serializeItem(written) }
    }
  }
  const answered = line((ask.item.sections.get('Answer') ?? []).join(' '), 200)
  const asker = valueOf(ask.item, 'Owner')
  // Autopilot (2026-10-31): the board's taken advice and the main chat's action are taken back the same way.
  const by = valueOf(ask.item, 'Answered by')
  const had = by === 'autopilot' ? 'Decided for you (Autopilot)' : by === 'main' ? 'The main chat had answered' : 'Your partner had answered'
  let item = put(put(put(copy(ask.item), 'State', 'open'), 'Route', 'person'), 'Since', stamp(w.now))
  item.head.delete('Answered by')
  item.sections.delete('Answer')
  item.sections.delete('Why')
  item.sections.set('Route', [`${had}: ${answered}; you took it back`])
  item = ordered(said(item, w, `took back the ${by === 'autopilot' ? 'board\'s Autopilot' : by === 'main' ? 'main chat\'s' : 'partner\'s'} answer: ${answered}; open for the person`))
  const done = await answerStep(w, item, ask.text, of, step => {
    let mine = said(underStep(step, [`${id}: the person took back the partner's answer on ${at(w.now)}; it waits for their answer`]), w, `${id} taken back`)
    // Its Accept undone: back to review, as the flow allowed above (the step read anew; one no longer done stays as it is). Its line
    // is no "done → review": every reader of a report (a move to review) would take it for a new report and ask its check anew.
    if (reopens && stateOf(mine) === 'done' && move(mine, 'review', 'person', w, flowCtx(w, [item, mine])).ok) {
      mine = appendHistory(put(put(copy(mine), 'State', 'review'), 'Since', stamp(w.now)), w.who, `back in review: the Accept in ${id} is undone`, w.now)
    }
    // A step its holder blocked on this ask waits on the person again, as when it asked.
    const owner = valueOf(mine, 'Owner')
    if (valueOf(ask.item, 'Blocking') === 'yes' && stateOf(mine) === 'in progress' && owner !== null && asker !== null && plain(owner, w.prefix) === plain(asker, w.prefix)) {
      const waits = move(mine, 'waiting on you', w.roleOf?.(bare(owner, w.prefix)) ?? 'worker', w, flowCtx(w, [item, mine]), ` (${id} taken back)`)
      if (waits.ok) mine = waits.item
    }
    return mine
  })
  if (!done.ok) {
    // The ask and its step stay as they were: the note's mark goes back too.
    if (marked !== null) await putBack(w.dir, noteId, marked.text, w.fs, { expected: marked.written })
    return refuse(done.status ?? 500, `${done.why.replace(/; nothing changed\.$/, '')}: nothing changed; try Undo again.`)
  }
  const wake = asker === null ? null : { to: asker, id, line: takenBackWords(id) }
  return { ok: true, result: { ...done.result, text: `${id} is open again for you${asker === null ? '' : `; ${bare(asker, w.prefix)} waits for your answer`}.`, wake, undo: { ask: id, note: noteId } } }
}

/** Partner answers (2026-10-19): the person switches the partner's answers on or off on the Focus page (partner-answers.json). */
async function partnerSetting(body, w) {
  if (typeof body.on !== 'boolean') return refuse(400, 'Say "on": true or false.')
  const now = await readPartnerAnswersFile(w.dir, w.fs)
  const words = body.on ? 'Partner answers are on: your partner answers detail questions first; the rest still comes to you.' : 'Partner answers are off: every question comes to you.'
  if (now.text !== null && now.record.on === body.on) return { ok: true, result: { text: words, partnerAnswers: now.record, changed: false } }
  const record = { on: body.on, since: w.now }
  const done = await writePartnerAnswers(w.dir, record, w.fs, { expected: now.text })
  if (!done.ok) return refuse(/could not be written/.test(done.why) ? 500 : 409, `${done.why}; try again.`)
  return { ok: true, result: { text: words, partnerAnswers: record, changed: true } }
}

// F65 (chat 1's review): the one-line `Text` the board page shows is cut at a word's end with "…" (`wordCut`); the Text section keeps all.
// B1682: `role` is the author's, kept only for a note a chat files itself (`note`), and `changes` the points it changes (checkNotes.mjs).
async function makeNote(w, to, text, of, via = null, from = w.who, { role = null, changes = null } = {}) {
  const id = await nextId(w.dir, 'N', w.fs)
  // P5: the Supervisor's note about an incident names it (`Incidents`), so the board can take it down once it is fixed or gone (src/stillTrue.mjs).
  // Only from `of` (the incident the note is about), never from the words: a note about B995 that quotes "Fix X12" is about B995 and must
  // stand when X12 is dropped.
  const incidents = via === 'supervisor' && typeof of === 'string' && /^X\d+$/.test(of) ? [of] : []
  const item = said({
    head: new Map([['Id', id], ['Kind', 'note'], ['From', from], ['To', to], ...(via === null ? [] : [['Via', via]]), ...(incidents.length === 0 ? [] : [['Incidents', incidents.join(', ')]]), ['State', 'unread'], ['Since', stamp(w.now)], ['Text', wordCut(text.join(' '), LINE_CHARS)]]),
    sections: new Map([['Text', text], ...(of === null ? [] : [['About', [of]]]), ...(changes === null ? [] : [[NOTE_CHANGES, changes]])]),
    problem: null,
  }, w, role === null ? 'noted' : notedWords(role))
  const done = await save(item, null, w)
  return done.ok ? { ok: true, item } : done
}

/**
 * B360: a recap for the person (recap.mjs): a note About `of` (a step or a goal), "<of> <title> is done", with the
 * evidence picture of its check. It waits out its window, open; it blocks nothing. B569: its Context and Change in plain
 * words (recapWords.mjs) and its `Points pass` section, how many of its points pass ("5 of 5", or none). Sections, not head
 * keys: a board not yet updated still reads the note.
 */
async function makeRecap(w, of, title, { context, change, checked }, evidence) {
  const id = await nextId(w.dir, 'N', w.fs)
  const text = [`${of} ${line(title, 200)} is done`, ...(line(change, 1000) === '' ? [] : [line(change, 1000)])]
  const part = (name, words) => (line(words, 1000) === '' ? [] : [[name, [line(words, 1000)]]])
  const item = said({
    head: new Map([['Id', id], ['Kind', 'note'], ['From', w.who], ['To', 'you'], ['State', 'unread'], ['Since', stamp(w.now)], ['Recap', 'open'], ['Evidence', line(evidence, 300) || 'none'], ['Text', line(text.join(': '), LINE_CHARS)]]),
    sections: new Map([['Text', text], ...part('Context', context), ...part('Change', change), ['Points pass', [line(checked, 40) || 'none']], ['About', [of]]]),
    problem: null,
  }, w, 'recap made')
  const done = await save(item, null, w)
  return done.ok ? { ok: true, item } : done
}

/**
 * B360 (the review): a step that is done through its result check gives the person its recap, whichever move made it
 * done (checked, the board's own check, the reconciler's advance, a fix that closed it), once per report. Its picture is
 * the evidence of the check that closed it: a passed fix's, else its own.
 */
async function recapOnDone(step, w) {
  if (stateOf(step) !== 'done' || valueOf(step, 'Fix of') !== null) return
  const items = (await readStore(w.dir, w.fs)).items
  if (!owesResultCheck(step, items)) return
  if (resultCheckOf(step) !== 'passed' && !fixesThrough(step, items)) return
  if (recapMadeSince(items, step)) return
  const id = valueOf(step, 'Id')
  await makeRecap(w, id, valueOf(step, 'Title') ?? '', recapParts(step, items), fixEvidence(id, items) ?? checkedOf(step)?.evidence ?? 'none')
}

/**
 * B574 (X25): a step that went done leaves the Blocked by of every open step that names it in the same move, each with
 * "no longer blocked by B<n>: done", so the sync check's unblock (supervisor rule `blocked`) is left for misses only. A
 * dependant that cannot be written is left to that check.
 */
async function unblockDependants(step, w) {
  if (stateOf(step) !== 'done') return
  const id = valueOf(step, 'Id')
  const items = (await readStore(w.dir, w.fs)).items
  for (const other of items.values()) {
    if (kindOf(other) !== 'step' || CLOSED_STEP.includes(stateOf(other)) || !idsIn(valueOf(other, 'Blocked by')).includes(id)) continue
    const found = await load(valueOf(other, 'Id'), w, { kind: ['step'] })
    if (!found.ok) continue
    const left = idsIn(valueOf(found.item, 'Blocked by')).filter(one => one !== id)
    const item = appendHistory(put(copy(found.item), 'Blocked by', left.length === 0 ? null : left.join(' and ')), 'server', `no longer blocked by ${id}: done`, w.now)
    await save(ordered(item), found.text, w)
  }
}

/** A step that went done: its recap (B360) and its dependants unblocked (B574). */
async function afterDone(step, w) {
  await recapOnDone(step, w)
  await unblockDependants(step, w)
}

/** The evidence of the newest passed check among the fixes of `id`, down their chain; null when none passed. */
function fixEvidence(id, items, depth = 0) {
  if (depth > 10) return null
  for (const fix of fixesOf(id, items).filter(one => stateOf(one) === 'done').sort((a, b) => byId(valueOf(b, 'Id'), valueOf(a, 'Id')))) {
    const check = checkedOf(fix)
    if (check !== null && check.passed === check.total) return check.evidence
    const deeper = fixEvidence(valueOf(fix, 'Id'), items, depth + 1)
    if (deeper !== null) return deeper
  }
  return null
}

/**
 * B360: the person's answer to an open recap: `overturn` with their words (the partner makes a fix step from them; an
 * overturned goal the board opened again in the goal map before, server.mjs), the partner woken with the words, marked
 * as the person's; or B390 `seen` (OK, seen), with no words: approved at once, nobody woken. The recap closes.
 */
async function recapAnswer(body, w) {
  const found = await load(body.id, w, { kind: ['note'] })
  if (!found.ok) return found
  const id = valueOf(found.item, 'Id')
  const state = valueOf(found.item, 'Recap')
  if (state === null) return refuse(409, `${id} is no recap.`)
  if (state !== 'open') return refuse(409, `${id} is ${state} already.`)
  // B390: OK, seen: no words, so no partner is needed to take them.
  if (body.action === 'seen') {
    const item = said(put(put(put(copy(found.item), 'Recap', RECAP_ANSWERS.seen), 'State', 'read'), 'Since', stamp(w.now)), w, 'seen by you: approved at once')
    const done = await save(item, found.text, w)
    return done.ok ? changed(item) : done
  }
  const words = lines(body.text)
  if (words.length === 0) return refuse(400, 'Say what is wrong: your partner makes the fix from your words.')
  // The review: the words go to the partner; without a partner chat on the board nobody would get them.
  const partner = (w.chats ?? []).find(chat => w.roleOf?.(chat) === 'advisor') ?? null
  if (partner === null) return refuse(409, 'No partner chat is on the board to take your words: start it, then answer the recap.')
  const about = (found.item.sections.get('About') ?? [])[0] ?? null
  const short = line(words.join(' '), 200)
  let item = put(put(put(copy(found.item), 'Recap', RECAP_ANSWERS.overturn), 'State', 'read'), 'Since', stamp(w.now))
  item.sections.set('Answer', words)
  item = said(item, w, `${RECAP_ANSWERS.overturn}: ${short}`)
  const done = await save(item, found.text, w)
  if (!done.ok) return done
  const isGoal = about !== null && GOAL_ID.test(about)
  // The review: the board opened an overturned goal before this (server.mjs), so the words say what is true.
  const job = isGoal ? `${about} is open again: make its follow-up steps from their words (roles/partner.md, "Recaps")`
    : `make a fix step of ${about} from their words (roles/partner.md, "Recaps")`
  const title = (found.item.sections.get('Text') ?? [])[0] ?? ''
  const wake = { to: partner, id, title, text: [`Overturn: ${words.join(' ')}`, `About: ${about ?? '-'}`, `Your job: ${job}`].join('\n') }
  return changed(item, undefined, { wake })
}

/** B360: the board approves every open recap whose window passed (recap.mjs): approved, read, the History says so. */
async function approveRecaps(body, w) {
  const due = dueRecaps(w.store.items.values(), w.now)
  const approved = []
  for (const one of due) {
    const found = await load(valueOf(one, 'Id'), w, { kind: ['note'] })
    if (!found.ok || valueOf(found.item, 'Recap') !== 'open') continue
    const item = said(put(put(put(copy(found.item), 'Recap', 'approved'), 'State', 'read'), 'Since', stamp(w.now)), w, 'approved by itself: its 24 hours passed without an overturn')
    const done = await save(item, found.text, w)
    if (done.ok) approved.push(valueOf(item, 'Id'))
  }
  return { ok: true, result: { text: approved.length === 0 ? 'No recap is due.' : `Approved by itself: ${approved.join(', ')}.`, approved, changed: approved.length > 0 } }
}

/** B883: the target of a step's standard ("ground look · a.png · target 75" → "75"), or null. P1: one reading (resultCheck.mjs `targetOf`), as a string here. */
const targetOf = item => {
  const target = standardTargetOf(standardOf(item))
  return target === null ? null : String(target)
}
/** B883: what a reported step gives the person: its report's "Change:" words, else its Summary; null for neither. */
function changeOf(item) {
  const reported = newestReportOf(item)?.result ?? ''
  const change = reported.match(/\bChange:\s*(.+?)(?:\s+Details:|$)/)?.[1] ?? (item.sections.get('Summary') ?? []).join(' ')
  const words = line(change, 400)
  return words === '' ? null : words
}
/** B883: why its newest dropped fix was dropped (its "Dropped by <who> on <when>: <why>" line), or null. */
function dropWhyOf(fixId, w) {
  const fix = fixId === null ? undefined : w.store.items.get(fixId)
  if (fix === undefined) return null
  const lines = [...(fix.sections.get('Context') ?? []), ...(fix.sections.get('Notes') ?? [])]
  const found = lines.map(one => one.match(/^\s*Dropped by (.+?) on \d{4}-\d{2}-\d{2} at \d{2}:\d{2}:\s*(.+)$/)).filter(Boolean).at(-1)
  return found === undefined ? null : { who: found[1].trim(), why: line(found[2], 200) }
}

/** B883: a check's evidence picture as the card shows it, `[path]`, or [] for none or one the board cannot show (`pictureProblem` is async). */
async function evidenceOf(check, w) {
  const evidence = check?.evidence ?? null
  if (evidence === null || /^none\b/i.test(evidence)) return []
  return ((await w.pictureProblem?.(evidence)) ?? null) === null ? [evidence] : []
}

/**
 * B883 (X117): the board's pass over the steps in review that nothing closes (resultCheck.mjs `acceptCardDue`): each gets the
 * person's card, an ask under it (`Via` accept, no asking chat) with what it gives, its score beside its bar, its evidence and
 * the drop's why, and Accept or Send back. An open card whose step went on (a new fix, a check, a block, done or dropped) is
 * withdrawn. The person's answer is read in `answer` (`acceptAnswer`).
 */
async function acceptCards(_body, w) {
  const filed = []
  const gone = []
  const applied = await chatAcceptsApplied(w)
  const steps = [...w.store.items.values()].filter(one => kindOf(one) === 'step')
  for (const item of steps.filter(one => stateOf(one) === 'review')) {
    if (applied.includes(valueOf(item, 'Id')) || !acceptCardDue(item, w.store.items, w.now, w.recaps ?? null)) continue
    const id = valueOf(item, 'Id')
    const wait = reviewWaitOf(item, w.store.items, null, w.now, w.recaps ?? null)
    const check = checkedOf(item)
    const target = targetOf(item)
    const score = check?.score ?? null
    const scored = score === null ? null : target === null || new RegExp(`\\bof ${target}\\b`).test(score) ? score : `${score}, its bar ${target}`
    const dropped = dropWhyOf(wait.fix, w)
    const gives = changeOf(item)
    const text = [
      `${id} stays in review: ${wait.fix === null ? 'its check failed and made no fix' : `its fix ${wait.fix} was dropped${dropped === null ? '' : ` by ${dropped.who} (${dropped.why})`}`}, and only you close a result below its bar.`,
      ...(gives === null ? [] : [`What it gives: ${gives}`]),
      `Its check: ${scored ?? 'no score'}${check === null || check.total === 0 ? '' : `, ${check.passed} of ${check.total} points pass`}.`,
      'Accept marks it done as it is. Send back gives your note to the partner, who makes another try.',
    ]
    const pictures = await evidenceOf(check, w)
    const title = `Accept ${id}${score === null ? '' : ` at ${score}`}, or send it back?`
    const made = await makeAsk(w, { of: item, kind: 'decide', text, options: ACCEPT_OPTIONS, pictures, via: ACCEPT_VIA, title, owner: null })
    if (!made.ok) continue
    filed.push(made.id)
    const found = await load(id, w, { kind: ['step'] })
    if (found.ok) await save(said(found.item, w, `asked you to accept it or send it back: ${made.id}`), found.text, w)
  }
  // An open card whose step no longer waits for it: withdrawn, so the person never answers what went on without them.
  for (const card of [...w.store.items.values()].filter(one => kindOf(one) === 'ask' && valueOf(one, 'Via') === ACCEPT_VIA && stateOf(one) === 'open')) {
    const step = w.store.items.get(valueOf(card, 'Of') ?? '')
    const wait = step === undefined || stateOf(step) !== 'review' ? null : reviewWaitOf(step, w.store.items, null, w.now, w.recaps ?? null)
    // A card filed without its evidence picture (before the picture check was awaited) gets it.
    if (wait?.kind === 'accept' && valueOf(card, 'Pictures') === null) {
      const pictures = await evidenceOf(checkedOf(step), w)
      const found = pictures.length === 0 ? null : await load(valueOf(card, 'Id'), w, { kind: ['ask'] })
      if (found?.ok === true) await save(said(put(copy(found.item), 'Pictures', pictures.join(', ')), w, 'its evidence picture added'), found.text, w)
    }
    if (wait?.kind === 'accept') continue
    // Autopilot (the coordinator's ruling, 2026-10-31): a card that waits for the goal's recap stays open while the recap names
    // its step, so the person's verdict on that row closes it.
    if (wait?.kind === 'recap' && valueOf(card, 'Route') === 'recap') continue
    const why = step === undefined ? 'its step is gone' : stateOf(step) !== 'review' ? `its step is ${stateOf(step)}` : `its step went on: ${wait?.text ?? 'nothing holds it'}`
    const done = await withdraw({ id: valueOf(card, 'Id'), why }, { ...w, role: 'person' })
    if (done.ok) gone.push(valueOf(card, 'Id'))
  }
  const all = [...filed, ...gone, ...applied]
  const summary = all.length === 0 ? 'No step waits for your Accept.' : `Filed: ${filed.join(', ') || 'none'}; withdrawn: ${gone.join(', ') || 'none'}${applied.length === 0 ? '' : `; chat Accept applied: ${applied.join(', ')}`}.`
  return { ok: true, result: { text: summary, filed, withdrawn: gone, applied, changed: all.length > 0 } }
}

/** B1272: the History line of a card, and of its step, whose Accept given in a chat the board applied later (`chatAcceptsApplied`). */
export const CHAT_ACCEPT_APPLIED = 'applied the chat answer of'
const ANSWERED_IN_CHAT = /^answered in (?:its|the) chat\b/
/** B1272: the words of each History line, after its time and who wrote it. */
const historyWords = item => (item.sections.get('History') ?? []).map(one => String(one).replace(/^-\s+\d{4}-\d{2}-\d{2} \d{2}:\d{2}\s+[^:]+:\s*/, '').trim())

/**
 * B1272 (F35, the live Q817: the person's "Q817 A (accept B1205 at 58 of 75)", closed in the main chat at 20:30 before answered-in-chat ran
 * a card's plan and before "Q817 A" read as A; B1205 sat in review, its card read as sent back, so G95's recap could not open): an Accept
 * card answered in a chat whose answer reads accept, while its step still sits in review with no "accepted ... in Q<n>" line, is applied
 * now as its answer would have been (`acceptAnswer`: the step done, "accepted by you in Q<n> at <score>"), with the step's `Recap verdict`
 * for a card held for the recap and one History line on the card and on its step. Only the step's newest card; a card that reads back, a
 * step not in review or already accepted, a card applied before, or one answered on the board stays as it is. The step ids it applied.
 */
async function chatAcceptsApplied(w) {
  const applied = []
  for (const card of [...w.store.items.values()].filter(one => kindOf(one) === 'ask' && valueOf(one, 'Via') === ACCEPT_VIA && stateOf(one) === 'answered')) {
    const id = valueOf(card, 'Id')
    const history = historyWords(card)
    if (!history.some(one => ANSWERED_IN_CHAT.test(one)) || history.some(one => one.startsWith(CHAT_ACCEPT_APPLIED))) continue
    const answer = card.sections.get('Answer') ?? []
    if (acceptReading(answer) !== 'accept') continue
    const stepId = valueOf(card, 'Of') ?? ''
    const step = w.store.items.get(stepId)
    if (step === undefined || stateOf(step) !== 'review' || acceptStandOf(stepId, w.store.items)?.id !== id) continue
    // Chat 1's review: only an answer that came after the step's latest fix; a fix still open, or one made after the answer, holds it.
    const answeredAt = sinceMs(valueOf(card, 'Since'))
    const madeAt = fix => sinceMs(HISTORY_STAMP.exec(String((fix.sections.get('History') ?? [])[0] ?? '').trim())?.[1] ?? valueOf(fix, 'Since'))
    if (!Number.isFinite(answeredAt) || fixesOf(stepId, w.store.items).some(fix => !['done', 'dropped'].includes(stateOf(fix)) || !(madeAt(fix) < answeredAt))) continue
    if (historyWords(step).some(one => new RegExp(`^accepted\\b.* in ${id}\\b`).test(one))) continue
    const done = await acceptAnswer(card, { ok: true, step: stepId, reading: 'accept' }, line(answer.join(' '), 200), w)
    if (done.accepted !== stepId) continue
    applied.push(stepId)
    const mark = `${CHAT_ACCEPT_APPLIED} ${valueOf(card, 'Since') ?? 'its answer'} (B1272)`
    const early = recapEarlyVerdict(card, undefined, answer)
    const ticked = await load(stepId, w, { kind: ['step'] })
    if (ticked.ok) await save(said(early === null ? ticked.item : underStep(ticked.item, [recapVerdictWords(early, id)]), w, mark), ticked.text, w)
    const asked = await load(id, w, { kind: ['ask'] })
    if (asked.ok) await save(said(asked.item, w, mark), asked.text, w)
  }
  return applied
}

/**
 * Pause truth item 3 (the live Q629 and Q632, 2026-11-05: "Worker 5's chat waits on a popup", the whole of "1 waits for you" a day
 * after its step B966 was done, with the chat gone since the app's restart): the Workers mod files a popup ask when a call of its chat
 * runs long and withdraws it when the call goes on, but a chat with no process cannot withdraw anything. The board does it: an open
 * popup ask is withdrawn, with its why, when its step is done, dropped or gone, or when its chat has no process (`body.gone`, the
 * names of the chats the board reads as having none: off or asleep). A popup ask of a chat that runs, on a step still open, stays.
 * The server's, at the refresh.
 */
async function popupAsks(body, w) {
  const names = list => new Set((Array.isArray(list) ? list : []).map(name => plain(name, w.prefix)))
  const gone = names(body.gone)
  const asking = names(body.asking)
  const withdrawn = []
  for (const ask of [...w.store.items.values()].filter(one => kindOf(one) === 'ask' && stateOf(one) === 'open' && valueOf(one, 'Via') === 'form' && isPopupAsk(one))) {
    const of = valueOf(ask, 'Of')
    const step = w.store.items.get(of ?? '')
    const owner = valueOf(ask, 'Owner')
    const mine = owner === null ? '' : plain(owner, w.prefix)
    // Review 2: the mod files the popup under the first step its card names, which may stay named for hours after that step is done
    // while the chat runs on; so an ended step counts only when its chat no longer reports asking. A chat with no process counts always.
    const isStepEnded = of !== null && (step === undefined || ['done', 'dropped'].includes(stateOf(step)))
    const why = owner !== null && gone.has(mine) ? `its chat ${owner} has no process`
      : isStepEnded && !asking.has(mine) ? (step === undefined ? `its step ${of} is gone` : `its step ${of} is ${stateOf(step)} and its chat no longer asks`) : null
    if (why === null) continue
    const done = await withdraw({ id: valueOf(ask, 'Id'), why: `the popup cannot wait any more: ${why}`, stepMayBeGone: true }, { ...w, role: 'person' })
    if (done.ok) withdrawn.push(valueOf(ask, 'Id'))
  }
  return { ok: true, result: { text: withdrawn.length === 0 ? 'No popup ask is out of date.' : `Withdrawn: ${withdrawn.join(', ')}.`, withdrawn, changed: withdrawn.length > 0 } }
}

/**
 * F33 (B1256): a landing ends its step's wait for the landing (src/work/landedWait.mjs `landedWaitOf`): `body.landings` the landed lines
 * of data/landings.jsonl (src/landing.mjs `landedLines`). Each step it matches loses its `Waits on` with one History line ("landed
 * <hash8> by <chat> at HH:MM: ..."), and its owner gets one word to report it (`wakes`, kind landed), none when the owner landed it
 * itself. Once per landing: the cleared wait no longer matches. The server's, at the refresh.
 */
async function landedWaits(body, w) {
  const lines = Array.isArray(body.landings) ? body.landings : []
  const cleared = []
  const wakes = []
  if (lines.length === 0) return { ok: true, result: { text: 'No landing.', cleared, wakes, changed: false } }
  for (const step of [...w.store.items.values()].filter(one => kindOf(one) === 'step' && waitsOnOf(one) !== null)) {
    if (landedWaitOf(step, lines) === null) continue
    const found = await load(valueOf(step, 'Id'), w, { kind: ['step'] })
    if (!found.ok) continue
    // Read again from its file: the match must still hold on what is written now.
    const match = landedWaitOf(found.item, lines)
    if (match === null) continue
    const item = ordered(said(put(copy(found.item), 'Waits on', null), w, landedHistoryLine(match.line, match.wait)))
    const done = await save(item, found.text, w)
    if (!done.ok) continue
    cleared.push(match.id)
    if (match.owner !== null && !landedByOwner(match.owner, match.line.by, w.prefix)) wakes.push({ to: match.owner, id: match.id, kind: LANDED_KIND, line: landedWord(match.id, match.line) })
  }
  return { ok: true, result: { text: cleared.length === 0 ? 'No wait ends with a landing.' : `Landed, wait ended: ${cleared.join(', ')}.`, cleared, wakes, changed: cleared.length > 0 } }
}

/**
 * B883: the person's answer to a card: Accept marks the step done as theirs (the verdict in its History); Send back needs their
 * note, from which the board makes the step's next try, a fix the partner refines (`acceptAnswer`). Their words stand on the
 * step either way (`answer`). `{ ok, step, reading, note }`, or a refusal before anything is written.
 */
const CHOICE_ID_FIRST = /^(?:Q\d+\s*[.:)]?\s+|\d{1,2}\s*[.:)]?\s+(?=(?:A|B)\b|Accept|Send back))/i
const BACK_OPTION_LINE = new RegExp(`^${ACCEPT_OPTIONS[1].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[^\\n]*`, 'i')
function acceptPlan(ask, text) {
  const step = valueOf(ask, 'Of')
  const reading = acceptReading(text)
  if (reading === 'accept') return { ok: true, step, reading }
  // B1272: an answer given in a chat reads past its ask id ("Q817 B" alone is no note), and keeps a note on the B line itself ("Q817 B:
  // the cape swings wider"); the card's own B option line, as the board sends it, is no note. Chat 1's review: a leading number is read
  // past only before the B or Send back ("1 B: ..."), never one of the note's own words ("12 frames are too few, add 4").
  const note = text.join('\n').trim().replace(CHOICE_ID_FIRST, '').replace(BACK_OPTION_LINE, '').replace(/^B\b[\s:.,)-]*/i, '').replace(/^Send back\b[\s:.,)-]*/i, '').trim()
  if (note === '') return refuse(400, 'Say in the note what the next try must change: your partner makes it from your words.')
  return { ok: true, step, reading, note }
}

/**
 * The chat reports its step: in progress → review; the board's check is pending; the main chat gets a note. A report again of
 * a step in review whose board check passed and whose fix is open is refused (B1081): it waits for that fix and closes by itself
 * once that fix passes (B356).
 */
async function report(body, w) {
  const found = await load(body.id, w, { kind: ['step'] })
  if (!found.ok) return found
  const pre = await reportPrecheck(found, body, w)
  if (!pre.ok) return pre
  let moved
  if (pre.isAgain) {
    const allowed = mayMove(w.store.flow, found.item, 'review', w.role, flowCtx(w, [found.item]))
    moved = allowed.ok ? { ok: true, item: said(found.item, w, 'reported again') } : refuse(409, allowed.why)
  } else moved = move(found.item, 'review', w.role, w)
  if (!moved.ok) return moved
  return reportDone(found, moved.item, pre, w)
}

/**
 * P3 (2026-11-28): the checks a report makes before its step moves, shared with the go-live line's `line` (one set of rules: nobody is
 * left to ask once the line lands it). `{ ok: true, id, result, whole, merged, isAgain, self }` or the refusal. Its owner only (a step the
 * board gave back says so); never a Quality Assurance task; a result named; not while an ask waits; B1081's open fix; P1's self-check
 * (a first miss is kept on the step and refused).
 */
async function reportPrecheck(found, body, w) {
  const id = valueOf(found.item, 'Id')
  // Signals change 3: a step the board gave back from this worker says so, and what to do instead.
  if (!isOwner(found.item, w.who, w.prefix)) return refuse(409, givenBackRefusal(found.item, w.who, w.prefix) ?? `${id} is ${valueOf(found.item, 'Owner') ?? 'nobody'}'s, not ${w.who}'s.`)
  // T9.1.1: a Quality Assurance task has no branch and no board check: its worker's work checked on the step it checks ends it.
  if (isQaTask(found.item)) return refuse(409, `${id} is a Quality Assurance task: file work checked ${valueOf(found.item, 'Checks')}, never a report.`)
  // B569: room for the Context and the Change before the rest.
  const result = line(body.result, RESULT_CHARS)
  if (result === '') return refuse(400, 'Name the result in "result": what the person gets now.')
  // 2026-10-25: a result over the limit is cut, and the board's check warns of it (it never cuts in silence).
  const whole = line(body.result, Infinity).length
  const merged = line(body.merged, 60)
  if (stateOf(found.item) === 'waiting on you') {
    const open = openAsksOf(w, id)
    return refuse(409, `${id} waits on ${open.join(', ') || 'an ask'}: withdraw it (work withdraw ${open[0] ?? 'Q<n>'}) or wait for the answer.`)
  }
  // B304: a report from review runs the board's check again (the flow's move review → review), say after a fix.
  const isAgain = stateOf(found.item) === 'review'
  // B1081 (B934 reported again at 10:42 while its fix B978 was open, and the board made checks `checked` then refused): a step
  // whose board check passed and whose fix is open waits for that fix (resultCheck.mjs `openFixesOf`); a report again would
  // start a check nobody may file. One whose board check failed may be reported again: that check is the worker's to mend.
  const fixesOpen = isAgain && gitCheckPassed(found.item) ? openFixesOf(id, w.store.items) : []
  if (fixesOpen.length > 0) {
    const fix = fixesOpen.at(-1)
    return refuse(409, `${id} waits for its fix ${fixesOpen.join(', ')}: do not report ${id} again; it closes by itself once ${fix} passes its check (B356). Work on ${fix} instead, or wait for it.`)
  }
  // P1 (2026-11-28): the builder's self-check, on a step that needs the result check: the check's own fields, one parser. After
  // B1081's refusal (chat 1's review, 4), so nobody is sent to self-check a report that is refused anyway.
  const self = selfCheckOfReport(id, found.item, body)
  if (!self.ok) return self
  // Chat 1's core review (1): a self-check that fails a point or scores under the target is refused the first time (409), with the
  // fix-it-now words, and the self-check is kept on the step (its state unchanged); a second report with the same miss goes through:
  // the builder says it cannot pass in this step, its result says why, and the result check decides. No race with the checker.
  if (self.miss !== null && !sameMiss(selfCheckOf(found.item), self.miss, found.item)) {
    const kept = copy(found.item)
    kept.sections.set(SELF_CHECK, selfCheckLines(self.points, self.score, self.evidence))
    const saved = await save(appendHistory(kept, w.who, selfCheckWords(self.points, self.score, true), w.now), found.text, w)
    if (!saved.ok) return saved
    return refuse(409, selfCheckRefused(id, self.miss))
  }
  return { ok: true, id, result, whole, merged, isAgain, self }
}

/**
 * The report's done-path once its step moved to review (`movedItem`): the Context line, the self-check kept, the cut said, "check
 * pending", the parked steps resumed, the main chat's note and the answer with the board's check to run. P3: the go-live line's
 * landing (`line-landed`) runs it as well, for the step's builder (`who`), without the resume (made when it went in the line).
 */
async function reportDone(found, movedItem, { id, result, whole, merged, isAgain, self }, w, { who = w.who, resume = true } = {}) {
  // P1: a report ends the holder's wait on a chat (the step goes to its check; the board holds nothing for the chat now).
  const reported = underStep(waitsOnOf(movedItem) === null ? movedItem : put(copy(movedItem), 'Waits on', null), [`Reported ${isAgain ? 'again ' : ''}by ${who} on ${at(w.now)}: ${result}${merged === '' ? '' : ` (merged ${merged})`}`])
  // P1: the self-check kept under "## Self-check" (a report again replaces it) and its own History line, by the reporter.
  if (self.points !== null) reported.sections.set(SELF_CHECK, selfCheckLines(self.points, self.score, self.evidence))
  const selfSaid = self.points === null ? reported : appendHistory(reported, who, selfCheckWords(self.points, self.score), w.now)
  const cut = whole > RESULT_CHARS ? appendHistory(selfSaid, 'server', `result cut: ${whole} characters, the first ${RESULT_CHARS} kept`, w.now) : selfSaid
  // B1629: whether the step owes a result check is fixed now, from its points and Standard as they stand (`owesResultCheck`); a
  // landing finds the record its step got as it went in the line (`isOwesRecorded`).
  const recorded = isOwesRecorded(cut) ? cut : appendHistory(cut, 'server', reportOwes(found.item, w.store.items), w.now)
  const item = appendHistory(recorded, 'server', 'check pending', w.now)
  const done = await save(item, found.text, w)
  if (!done.ok) return done
  const resumed = isAgain || !resume ? [] : await resumeParked(item, w)
  // Focus 4, the review: the board's own note of a report (Via: report) wakes nobody: the worker tells the main chat.
  // F65: whole sentences of the result, never a word cut in half, and the step that holds the whole report (reportNote.mjs).
  await makeNote(w, 'main', [reportNoteLine({ id, who, result, again: isAgain })], id, 'report')
  // B301: the chat's next step, when the store holds one for it (queued or taken): the Workers mod keeps the chat's
  // context for it instead of compacting it after this report.
  const more = [...w.store.items.values()].filter(one => kindOf(one) === 'step' && valueOf(one, 'Id') !== id && isOwner(one, who, w.prefix) && ['queued', 'taken'].includes(stateOf(one)))
    .map(one => valueOf(one, 'Id')).sort(byId)[0] ?? null
  const answer = changed(item, undefined, { check: { id, branch: valueOf(item, 'Branch'), result, merged: merged === '' ? lastReport(found.item).merged : merged, touches: touchesLines(item), ...cutField(item) }, more, ...(resumed.length === 0 ? {} : { resumed }) })
  // P1: the second report with the same miss is taken, and the answer says what the check will do.
  if (self.miss === null) return answer
  const stands = selfCheckStands(self.miss)
  return { ...answer, result: { ...answer.result, text: `${answer.result.text}\n${stands}`, selfCheck: stands } }
}

// ---- P3: the go-live line (src/work/goliveLine.mjs) ----

const NO_LINE = 'This board keeps no go-live line: land with tools/land.ps1 and report as before.'
/** The three moves setup adds for the go-live line (src/work/flow.mjs DEFAULT_FLOW; examples/work/flow.json). */
const LINE_MOVES = [['in progress', 'in line'], ['in line', 'review'], ['in line', 'refined']]
/** Whether the store's own flow.json holds the whole go-live line: every one of its moves, and no recorded problem with the file. */
export function lineIsOn(store) {
  // No flow.json at all: the default flow (which has the line) stands in, but the person's own file must say so.
  if (store?.flowFile === false) return false
  if ((store?.problems ?? []).some(one => one?.file === 'flow.json')) return false
  const moves = store?.flow?.step?.moves ?? []
  return LINE_MOVES.every(([from, to]) => moves.some(one => one?.from === from && one?.to === to))
}
/**
 * The line's own moves of a step out of 'in line' (landed: review; given back: refined). Part B's last check (2026-12-05, 3): the board's own,
 * made whatever the person's flow.json says now: the flow's line moves are the SWITCH (`lineIsOn`, read when a step enters the line and by
 * the runner at every look), and a landing already running when the line is switched off still ends on its step. History as `move` writes it.
 */
function moveByLine(item, to, w, why = '') {
  const from = stateOf(item)
  const moved = put(copy(item), 'State', to)
  put(moved, 'Since', stamp(w.now))
  return appendHistory(moved, 'server', `${from} → ${to}${why}`, w.now)
}
/** The states of a step closed while its item was in the line (part B's last check 2026-12-05, 4): its landing is still said on it. */
const LINE_CLOSED = ['done', 'dropped']
/**
 * The line's switch as the board's runner reads it at every look and right before land.ps1 (goliveRunner.mjs `lineOn`): the person's own
 * flow.json in the work store, read fresh (`readStore`), never a kept store or main()'s history store, which has no flow (the short check of
 * 2026-12-05, 3). `read` is the tests' seam.
 */
export const lineSwitchOf = (workDir, read = readStore) => async () => lineIsOn(await read(workDir))
/** chat 1's go as quoted: its words and its time (HH:MM). */
const GO_TIME = /\b\d{1,2}:\d{2}\b/
/**
 * B1715 (entry 17): when the step went into the go-live line, from the line its worker's `line` call writes ("In the go-live line since
 * <minute> (go: <chat 1's go words>; place <n>)", goliveLine.mjs `inLineWords`), read from the start of its words to their end
 * (reportLines.mjs `ownWordsOf`); never the words quoted in a checkpoint, a hold or a why. Failing would look like: a quote gives
 * another time for how long the step waited in the line; or a real entry's time not seen.
 */
const INTO_LINE_AT = new RegExp(`^${IN_LINE_WORDS} (\\d{4}-\\d\\d-\\d\\d \\d\\d:\\d\\d) \\(go: .*; place \\d+\\)$`)
export const inLineSince = item => sinceMs((item.sections.get('History') ?? []).map(one => ownWordsOf(one, INTO_LINE_AT)?.[1]).filter(Boolean).at(-1) ?? '')

/**
 * P3: the builder puts its reviewed board branch in the go-live line (`id`, `branch`, `head`, `go`: chat 1's go words and time, and
 * everything a report needs: `result`, `merged`, P1's `points`/`score`/`evidence`). The report's own checks first (`reportPrecheck`),
 * then: the head named, the go quoted, the branch on the board's origin at exactly that head and no worktree of it left (`w.lineGit`,
 * the board's git). The step moves in progress → in line (no Waits on: nothing pings, nothing gives it back), its review wait and its
 * entry written in History, and its item goes last in the line's file. The worker is free at once.
 */
async function lineUp(body, w) {
  if (typeof w.lineFile !== 'string' || w.lineFile === '') return refuse(409, NO_LINE)
  // Chat 1's review: a project whose flow.json has no go-live line yet answers the fallback, before any other check. Its core review
  // of the combo (2026-11-30): the line is on only when the person's own flow.json holds all three of its moves; a flow.json with a
  // recorded problem (the default flow stands in for it then) keeps the line off, so a broken file never switches it on.
  if (!lineIsOn(w.store)) return refuse(409, NO_LINE)
  const found = await load(body.id, w, { kind: ['step'] })
  if (!found.ok) return found
  const pre = await reportPrecheck(found, body, w)
  if (!pre.ok) return pre
  const { id } = pre
  const branch = line(body.branch, 120) || (valueOf(found.item, 'Branch') ?? '')
  if (isNoBranch(branch)) return refuse(400, `Name ${id}'s board branch in "branch".`)
  if (!/^[A-Za-z0-9._][A-Za-z0-9._/-]*$/.test(branch)) return refuse(400, `"${branch}" is no branch name the line can land.`)
  const head = line(body.head ?? body.commit, 60).toLowerCase()
  if (!/^[0-9a-f]{7,40}$/.test(head)) return refuse(400, `Name the head of ${branch} you pushed in "head" (its commit hash, 7 to 40 characters).`)
  // Chat 1's go kept on the board (goliveGo.mjs, its core review of the combo): the worker's own words of the go are kept when given, but
  // decide nothing: the item waits, NOT held (the one rule: a go is no hold), until a recorded go covers the head origin has for the branch
  // (below, and the runner's `settleGos` for a go that comes later).
  const go = line(body.go ?? body.text, 300)
  if (go !== '' && !GO_TIME.test(go)) return refuse(400, `"go" quotes chat 1's go with its time ("go for ${id} · 15:24"), or is left out: the board waits for chat 1's recorded go.`)
  // Chat 1's core review of the combo (2026-11-30): a step still blocked, or waiting for something, lands after that, never ahead of it (a
  // go given ahead of a blocker names the order); the board checks it here, the worker's own words are not enough.
  const open = blockersOpen(found.item, { store: w.store })
  if (open.length > 0) return refuse(409, `${id} is still blocked by ${open.join(', ')}: the line lands a step only after its blockers are done. Call line again when they are.`)
  const waits = waitWords(found.item)
  if (typeof waits === 'string' && waits.trim() !== '') return refuse(409, `${id} still waits for ${waits.trim()}: the line lands a step only once it waits for nothing.`)
  // The board's git answer, asked BEFORE this call entered the store's queue (server.mjs `workAction`, as F74's push check): a value for this
  // branch; the tests' seam is a function. Nothing here waits for GitHub while every other work call waits behind it.
  const git = typeof w.lineGit === 'function' ? await w.lineGit({ branch, head })
    : w.lineGit !== null && typeof w.lineGit === 'object' && String(w.lineGit.branch ?? '').toLowerCase() === branch.toLowerCase() ? w.lineGit : null
  if (git === null) return refuse(503, w.lineGit === undefined || w.lineGit === null ? "This board cannot read its git now: try again in a minute." : `The board asked git about ${w.lineGit.branch}, not ${branch}: name the branch in "branch" and call line again.`)
  if (git === null || typeof git !== 'object' || typeof git.error === 'string') return refuse(503, `The board's git did not answer${typeof git?.error === 'string' ? ` (${git.error})` : ''}: try again in a minute.`)
  const remote = typeof git.remoteHead === 'string' ? git.remoteHead.toLowerCase() : null
  if (remote === null) return refuse(409, `${branch} is not on the board's origin: push it first (git push -u origin ${branch}). The go-live line lands board branches only; a game step reports as before.`)
  if (!remote.startsWith(head)) return refuse(409, `origin has ${branch} at ${remote.slice(0, 8)}, not ${head.slice(0, 8)}: push your last commit first (git push origin ${branch}), then call line again.`)
  const worktrees = Array.isArray(git.worktrees) ? git.worktrees.filter(one => typeof one === 'string' && one !== '') : []
  if (worktrees.length > 0) return refuse(409, `a worktree of ${branch} is still there (${worktrees.join(', ')}): remove it first (node tools/remove-task-folder.mjs <its folder>), then call line again.`)
  const moved = move(found.item, 'in line', w.role, w)
  if (!moved.ok) return moved
  const now = await readLine(w.lineFile)
  const place = itemFor(now, id) === null ? now.items.length + 1 : placeOf(now, id)
  // The measure (the brief's part 1): the review's wait, from the Waits on chat 1 to this entry, then the entry itself.
  const wait = waitsOnOf(found.item)
  let next = put(put(put(moved.item, 'Waits on', null), 'Returned', null), 'Branch', branch)
  if (wait !== null) next = said(next, w, reviewWaitWords(wait, w.now))
  next = said(next, w, inLineWords(stamp(w.now).slice(0, 16), go || 'none quoted', place))
  // The recorded go (the one rule, part B's review): a go is no hold. The item is never held for a go; what is said and shown is whether a
  // standing go is at exactly this head (`waitsGo` for the status); the runner decides at every look (goliveRunner.mjs `mayLand`).
  const recorded = typeof w.goFile === 'string' && w.goFile !== '' ? goFor(await readGos(w.goFile), branch) : null
  const covered = recorded !== null && recorded.head === remote
  next = said(next, w, covered ? goWords(recorded) : waitsGoWords(remote))
  const { self, whole, result } = pre
  if (self.points !== null) {
    next.sections.set(SELF_CHECK, selfCheckLines(self.points, self.score, self.evidence))
    next = said(next, w, selfCheckWords(self.points, self.score))
  }
  // B1629: its builder hands the step in here, so whether it owes a result check is fixed now (the landing writes no second record).
  next = appendHistory(next, 'server', reportOwes(found.item, w.store.items), w.now)
  const item = ordered(next)
  const done = await save(item, found.text, w)
  if (!done.ok) return done
  try {
    await updateLine(w.lineFile, kept => withItem(kept, { step: id, branch, head: remote, given: head, by: w.who, at: w.now, go, result, whole, merged: pre.merged, held: false, ...(covered ? { goHead: recorded.head } : { waitsGo: true, waitsGoSince: w.now, goWhy: waitsGoWords(remote) }) }))
  } catch (error) {
    // The line could not be written: the step goes back as it was, so nothing waits in a line that does not hold it.
    await save(found.item, serializeItem(item), w)
    return refuse(500, `${id}: the go-live line could not be written (${error?.code ?? error?.message ?? 'unknown'}); try again.`)
  }
  const resumed = await resumeParked(item, w)
  const stands = self.miss === null ? '' : `\n${selfCheckStands(self.miss)}`
  return changed(item, `${id} is in the go-live line, place ${place}: you are free for your next step. The line lands ${branch} (then ${id} is in review and checked as after a report) or gives ${id} back to you.${stands}`, { line: { place, branch, head: remote }, ...(resumed.length === 0 ? {} : { resumed }) })
}

/** A step of the line as the main chat or the person names it: its item and the step, or the refusal. */
async function lineStep(body, w, { notLanding = true, orLost = false } = {}) {
  if (typeof w.lineFile !== 'string' || w.lineFile === '') return refuse(409, NO_LINE)
  const found = await load(body.id, w, { kind: ['step'] })
  if (!found.ok) return found
  const id = valueOf(found.item, 'Id')
  const kept = itemFor(await readLine(w.lineFile), id)
  // Chat 1's third look (E): a step "in line" whose line lost its item (the rule line-lost) may still be taken out.
  if (kept === null && orLost && stateOf(found.item) === 'in line') return { ok: true, found, id, kept: null }
  if (kept === null) return refuse(409, `${id} is not in the go-live line.`)
  // Chat 1's core review of the combo (2026-11-30): a landing whose land.ps1 the runner found gone (`goneAt`: its pid runs no more, or holds
  // no lock after a restart) is no landing any more: Main may take the step out instead of waiting for the 20 minutes' fault.
  if (notLanding && kept.state === 'landing' && !Number.isFinite(kept.goneAt)) return refuse(409, `${id} lands now (${kept.branch}): wait for its landing's end.`)
  return { ok: true, found, id, kept }
}

/**
 * P3: the main chat or the person holds an item of the line (`on`: "on" / true holds it, "off" / false ends that hold). The one rule
 * (part B's review): a go is no hold. `held` is only this hold (and a second could-not-check); no go changes it, and "off" ends only it:
 * an item still waiting for chat 1's go stays where it is, and the answer says so.
 */
async function lineHold(body, w) {
  const named = await lineStep(body, w, { notLanding: false })
  if (!named.ok) return named
  const on = !(body.on === false || /^(?:off|no|false)$/i.test(String(body.on ?? 'on').trim()))
  const why = line(body.why, 200)
  await updateLine(w.lineFile, kept => withHeld(kept, named.id, on))
  const waits = !on && named.kept?.waitsGo === true ? ` It still waits for chat 1's go${typeof named.kept.goWhy === 'string' ? ` (${named.kept.goWhy})` : ''}: the line lands it once a recorded go covers its head.` : ''
  const item = ordered(said(copy(named.found.item), w, `${on ? 'held in the go-live line' : 'your hold in the go-live line ended'}${why === '' ? '' : ` (${why})`}`))
  const done = await save(item, named.found.text, w)
  return done.ok ? changed(item, `${named.id} is ${on ? 'held in the go-live line.' : `no longer held by you in the go-live line.${waits}`}`) : done
}
/**
 * The runner's History line on an item of the line (its go's state), which changes no hold: the board alone (`as` server). Part B's last
 * check (2026-12-05, 2): the step itself must be in line: an item alone is a leftover (the line's write after the step's move failed), and
 * the refusal's words let the runner drop it with nothing said.
 */
async function lineSaid(body, w) {
  if (w.role !== 'server') return refuse(403, 'Only the board writes this line.')
  const named = await lineStep(body, w, { notLanding: false })
  if (!named.ok) return named
  if (stateOf(named.found.item) !== 'in line') return refuse(409, `${named.id} is ${stateOf(named.found.item)}, not in the go-live line.`)
  const why = line(body.why, 300)
  if (why === '') return refuse(400, 'Say what the line says in "why".')
  const item = ordered(said(copy(named.found.item), w, why))
  const done = await save(item, named.found.text, w)
  return done.ok ? changed(item, `${named.id}: noted.`) : done
}

/** P3: the main chat or the person puts an item of the line in front of another's (`before`; none: last). */
async function lineMove(body, w) {
  const named = await lineStep(body, w)
  if (!named.ok) return named
  const before = line(body.before ?? body.to, 20) || null
  const line_ = await updateLine(w.lineFile, kept => {
    if (before !== null && itemFor(kept, before) === null) return { line: kept, value: null }
    // The landing one stays first: nothing is put in front of it.
    if (before !== null && itemFor(kept, before)?.state === 'landing') return { line: kept, value: null }
    // Chat 1 (part B): a move in the line is the item's last move: its wait for the go counts from here (goliveLine.mjs goWaitedMs).
    const moved = withMoved(kept, named.id, before)
    const next = itemFor(moved, named.id)?.waitsGo === true ? withChange(moved, named.id, { waitsGoSince: w.now }) : moved
    return { line: next, value: next }
  })
  if (line_ === null) return refuse(409, `${before} is not in the go-live line as a waiting item: name one that waits, or none to put ${named.id} last.`)
  const place = placeOf(line_, named.id)
  const item = ordered(said(copy(named.found.item), w, `moved to place ${place} of the go-live line`))
  const done = await save(item, named.found.text, w)
  return done.ok ? changed(item, `${named.id} is place ${place} of the go-live line.`, { line: { place } }) : done
}

/**
 * P3: the main chat or the person takes an item out of the line (chat 1's review): the step goes back to refined as a returned one
 * ("taken out of the line by <who>"), its Branch kept, first in the hand-out and to its builder when free; the builder gets a note.
 */
async function lineOut(body, w) {
  const named = await lineStep(body, w, { orLost: true })
  if (!named.ok) return named
  const why = `taken out of the line by ${w.who}`
  // Part B's last check (2026-12-05, 1, big): a landing the runner found gone is only ASKED out. 'Gone' means no lock by its pid after the
  // start grace, and land.ps1 takes its lock only after network calls of up to 300 s each (and holds none between its push and its line):
  // the change may go live, or be live already. The runner settles it at its next look (goliveRunner.mjs settle, `outAsked`): nothing while
  // its process still runs or a fresh lock carries its -By; then landed if a head of it is on main, else back to its builder as taken out.
  if (named.kept?.state === 'landing') {
    const builder = lineBuilderOf(named.found.item) ?? valueOf(named.found.item, 'Owner')
    const words = `asked out of the go-live line by ${w.who} while its landing was found gone: the line settles it at its next look (landed if its head is on main, else back to ${builder ?? 'its builder'})`
    const item = ordered(said(copy(named.found.item), w, words))
    const done = await save(item, named.found.text, w)
    if (!done.ok) return done
    await updateLine(w.lineFile, kept => withChange(kept, named.id, { outAsked: { by: w.who, at: w.now } }))
    return changed(item, `${named.id} lands (its land.ps1 was found gone): asked out. The line settles it at its next look: landed if its head is on main, else back to ${builder ?? 'a free worker'} as taken out.`, { outAsked: { id: named.id, by: w.who } })
  }
  const moved = move(named.found.item, 'refined', w.role, w, undefined, ` (${why})`)
  if (!moved.ok) return moved
  const builder = lineBuilderOf(named.found.item) ?? valueOf(named.found.item, 'Owner')
  const item = ordered(put(put(put(moved.item, 'Owner', null), 'Waits on', null), 'Returned', returnedField({ why })))
  const done = await save(item, named.found.text, w)
  if (!done.ok) return done
  await updateLine(w.lineFile, kept => withoutItem(kept, named.id))
  if (builder !== null) await makeNote(w, builder, [returnedWord(named.id, why)], named.id)
  return changed(item, `${named.id} is out of the go-live line (${why}): first in the hand-out, to ${builder ?? 'a free worker'} when free.`, { returned: { id: named.id, builder, why } })
}

/** P3: the main chat or the person lets a line go on that stopped after its faults (its faults counted from none). */
async function lineGo(body, w) {
  if (typeof w.lineFile !== 'string' || w.lineFile === '') return refuse(409, NO_LINE)
  const before = await readLine(w.lineFile)
  if (before.stopped === null && before.faults === 0) return { ok: true, result: { text: 'The go-live line runs: nothing to let go on.', changed: false } }
  await updateLine(w.lineFile, kept => withGoOn(kept))
  return { ok: true, result: { text: `The go-live line goes on${before.stopped === null ? '' : ` (it stopped for: ${before.stopped.why})`}.`, changed: true } }
}

/** P3, the board's own: the line stopped after its faults in a row; Main gets one note naming the fault. */
async function lineStopped(body, w) {
  const why = line(body.why, 300) || 'a fault'
  // Chat 1's third check (3): the runner's other notes to Main (a rollback that did not stop the line) come with their own words.
  await makeNote(w, 'main', [line(body.text, 600) || stoppedWords(why)], null)
  return { ok: true, result: { text: 'Main was told the go-live line stopped.', changed: true } }
}

/**
 * P3, the board's own: the line landed the step's branch (`merged` the landings line's `after`, `at` its time, `result`/`whole`/
 * `inLineAt` the line's item). The step moves in line → review and the report's done-path runs for its builder, exactly as after a
 * report with that merged commit; History says when it went live and how long it waited in the line.
 */
async function lineLanded(body, w) {
  const found = await load(body.id, w, { kind: ['step'] })
  if (!found.ok) return found
  const id = valueOf(found.item, 'Id')
  const merged = line(body.merged, 60)
  if (merged === '') return refuse(400, `${id}: name the landed commit in "merged".`)
  const landedAt = Number.isFinite(body.at) ? body.at : w.now
  const since = Number.isFinite(body.inLineAt) ? body.inLineAt : inLineSince(found.item)
  const liveWords = wentLiveWords(stamp(landedAt).slice(0, 16), merged, Number.isFinite(since) ? landedAt - since : 0)
  // Part B's last check (2026-12-05, 4): a step dropped or closed while it landed (the flow allows both from any state): its code is live
  // on main all the same, so the step says so and Main is told; the runner then drops its item. No move, no done-path.
  if (LINE_CLOSED.includes(stateOf(found.item))) {
    const state = stateOf(found.item)
    // Once per landed head (the short check, 4): a leftover item (the line's write after this very record failed) says nothing twice, and a
    // step landed in review and closed by the person after is never told it was closed while it landed.
    const short = String(merged).slice(0, 8)
    const landedLines = (found.item.sections.get('History') ?? []).filter(one => String(one).includes(WENT_LIVE_WORDS) && String(one).includes(` as ${short}`))
    // A step that went live in line → review and was closed by the person after has its plain Went live line: nothing to tell.
    if (landedLines.length > 0 && !landedLines.some(one => String(one).includes(' while it landed'))) return { ok: true, result: { id, text: `${id}: its landing as ${short} is on the step already.`, changed: false, left: state } }
    const saidAlready = landedLines.length > 0
    // B1885 (B1788's remark 1, chat 1's): the History line is saved first and Main's note made after it, so a note that failed (its save,
    // or a throw) would be lost: the line alone made the next look say nothing. Now the next look also looks for Main's note of this
    // step and head in the store (the call's one read) and makes it when it is missing; a note that stands is never made again. Until
    // the note stands, the answer is a refusal, so the line keeps the item and looks again. Failing would look like: Main never hears
    // that a dropped step's code went live (the note lost), or hears it twice.
    const toldMain = [...(w.store?.items?.values() ?? [])].some(one => valueOf(one, 'Kind') === 'note' && valueOf(one, 'To') === 'main'
      && (one.sections.get('About') ?? []).includes(id) && String(valueOf(one, 'Text') ?? '').includes(`while it landed: its head ${short} is live on main`))
    if (saidAlready && toldMain) return { ok: true, result: { id, text: `${id}: its landing as ${short} is on the step already.`, changed: false, left: state } }
    let item = found.item
    if (!saidAlready) {
      item = ordered(appendHistory(found.item, 'server', `${liveWords}; the step was ${state} while it landed`, w.now))
      const done = await save(item, found.text, w)
      if (!done.ok) return done
    }
    if (!toldMain) {
      const noted = await makeNote(w, 'main', [`${id} was ${state} while it landed: its head ${short} is live on main (${valueOf(found.item, 'Branch') ?? 'its branch'}). Nothing else was done for it.`], id)
        .catch(error => refuse(503, `${id}: Main's note of its landing could not be made (${error?.message ?? error}); the line tries again at its next look.`))
      if (!noted.ok) return noted
    }
    return changed(item, `${id} was ${state} while it landed: its landing is on the step and Main is told.`, { left: state })
  }
  if (stateOf(found.item) !== 'in line') return refuse(409, `${id} is ${stateOf(found.item)}, not in the go-live line.`)
  const moved = { ok: true, item: moveByLine(found.item, 'review', w) }
  const wentLive = appendHistory(moved.item, 'server', liveWords, w.now)
  const result = line(body.result, RESULT_CHARS) || lastReport(found.item).result || `${valueOf(found.item, 'Branch') ?? id} went live`
  const whole = Number.isFinite(body.whole) ? body.whole : result.length
  const who = lineBuilderOf(found.item) ?? valueOf(found.item, 'Owner') ?? 'the go-live line'
  return reportDone(found, wentLive, { id, result, whole, merged, isAgain: false, self: { points: null, score: '', evidence: '', miss: null } }, w, { who, resume: false })
}

/**
 * P3, the board's own: the line gives the step back (a refusal of its own, a rollback, a merge conflict, a landing that ended without
 * a line). The step moves in line → refined, its Owner cleared, its Branch kept, a `Returned` field "<why> · <gate log> · failing:
 * <files>": first in the hand-out, to its builder when free (handOut.mjs). The builder gets a note.
 */
async function lineReturned(body, w) {
  const found = await load(body.id, w, { kind: ['step'] })
  if (!found.ok) return found
  const id = valueOf(found.item, 'Id')
  if (stateOf(found.item) !== 'in line') return refuse(409, `${id} is ${stateOf(found.item)}, not in the go-live line.`)
  const why = line(body.why, 200) || 'returned by the go-live line'
  const failing = Array.isArray(body.failing) ? body.failing.map(one => line(one, 160)).filter(one => one !== '').slice(0, 12) : []
  const gateLog = line(body.gateLog, 300) || null
  const moved = { ok: true, item: moveByLine(found.item, 'refined', w, ` (returned by the go-live line: ${why})`) }
  const builder = lineBuilderOf(found.item) ?? valueOf(found.item, 'Owner')
  const item = ordered(put(put(put(moved.item, 'Owner', null), 'Waits on', null), 'Returned', returnedField({ why, gateLog, failing })))
  const done = await save(item, found.text, w)
  if (!done.ok) return done
  if (builder !== null) await makeNote(w, builder, [returnedWord(id, why)], id)
  return changed(item, `${id}: returned by the go-live line (${why}).`, { returned: { id, builder, why } })
}

/**
 * P1: the self-check a report carries (`points`, `score`, `evidence`; the fields of `checked`): `{ ok: true, points, score, evidence,
 * miss }`, `points` null when the report has none and the step needs no result check; a refusal when the step needs the check
 * and the report has no points (`selfCheckWanted`, the exact points), when the points do not parse (`parsePoints`' own words), or
 * when fewer points are ticked than the step's agreed points (chat 1's review, 3: every step, `owedPoints`; a fix every fail text
 * and "Makes pass" line, as `checked` demands). `miss` (`selfCheckMissOf`) is what it fails, or null.
 */
function selfCheckOfReport(id, item, body) {
  const given = Array.isArray(body.points) ? body.points.length > 0 : typeof body.points === 'string' && body.points.trim() !== ''
  const needed = needsResultCheck(item)
  if (!given) return needed ? refuse(400, selfCheckWanted(id, item)) : { ok: true, points: null, score: '', evidence: '', miss: null }
  const read = parsePoints(body.points)
  if (!read.ok) return refuse(400, read.why)
  const few = fewPointsWhy(id, item, read.points.length)
  if (few !== null) return refuse(400, few)
  const score = line(body.score, 60)
  // Chat 1's condition (b): a Standard line with a target wants the score too.
  const target = standardTargetOf(standardOf(item))
  if (target !== null && score === '') return refuse(400, scoreWanted(id, target))
  return { ok: true, points: read.points, score, evidence: line(body.evidence, 300), miss: selfCheckMissOf(read.points, score, item) }
}

/**
 * B567: the steps its chat parked while it was on the step it just reported (`reported`) go on: waiting on you → in
 * progress by the server, "(resumes after B<n>)", while the chat is on no other step. Their ids, oldest first.
 */
async function resumeParked(reported, w) {
  const items = new Map(w.store.items)
  items.set(valueOf(reported, 'Id'), reported)
  const parked = [...items.values()].filter(one => kindOf(one) === 'step' && isOwner(one, w.who, w.prefix) && parkedAfter(one, items) !== null)
    .sort((a, b) => byId(valueOf(a, 'Id'), valueOf(b, 'Id')))
  const resumed = []
  for (const step of parked) {
    const found = await load(valueOf(step, 'Id'), w, { kind: ['step'] })
    if (!found.ok) continue
    const goesOn = move(found.item, 'in progress', 'server', w, flowCtx(w, [reported, found.item]),` (resumes after ${valueOf(reported, 'Id')})`)
    if (!goesOn.ok) continue
    const done = await save(ordered(goesOn.item), found.text, w)
    if (!done.ok) continue
    resumed.push(valueOf(step, 'Id'))
    // Only one goes on: the others stay parked until it is reported in turn.
    break
  }
  return resumed
}

/** B304: what the step's reports said (item.mjs `reportsOf`): the last result, and the last merged commit named ('' for none). */
function lastReport(item) {
  const reports = reportsOf(item)
  return { result: reports.at(-1)?.result ?? '', merged: reports.findLast(one => one.merged !== null)?.merged ?? '', ...cutField(item) }
}

/** The actions of a chat's work call whose `wake`s the server sends after its answer (server.mjs `bridgeWorkOnce`). */
export const WAKES_AFTER = new Set(['partner-answer', 'escalate', 'words'])

/** B1714 (entry 7): the words of the board's own cut line ("result cut: 2400 characters, the first 2000 kept"), by "server" (`cutOf`). */
const CUT_WORDS = /^result cut: (\d+) characters(?:$|, )/
const cutOf = line => (writerOf(line) === 'server' ? CUT_WORDS.exec(lineWordsOf(line)) : null)
/**
 * 2026-10-25: `{ cut }`, how many characters the step's last report (reportLines.mjs `isReport`) had before the board cut it at its
 * limit; `{}` when it was not cut. Were free words to count (B1642), a checkpoint after the cut would hide it from a check run again.
 * B1714 (entry 7): only the board's own cut line counts (`cutOf`), never one a checkpoint or a hold quotes: else a check run again
 * warns of a cut that was not made, or gives another length.
 */
function cutField(item) {
  const history = (item.sections.get('History') ?? []).map(String)
  const from = history.findLastIndex(one => isReport(one))
  const found = history.slice(from + 1).map(cutOf).filter(Boolean).at(-1)
  return found === undefined ? {} : { cut: Number(found[1]) }
}

/** B304: the person's "Check again" on a step in review: the board runs its check anew with what was reported. */
async function recheck(body, w) {
  const found = await load(body.id, w, { kind: ['step'] })
  if (!found.ok) return found
  const id = valueOf(found.item, 'Id')
  if (stateOf(found.item) !== 'review') return refuse(409, `${id} is ${stateOf(found.item)}: only a step in review is checked again.`)
  const item = appendHistory(said(found.item, w, 'check asked again'), 'server', 'check pending', w.now)
  const done = await save(item, found.text, w)
  if (!done.ok) return done
  return changed(item, undefined, { check: { id, branch: valueOf(item, 'Branch'), ...lastReport(item), touches: touchesLines(item) } })
}

/** P2: the History words that start the board's own re-run of a failed check (the rule faults-gone), and the start of the failure that ends it (B1657: kept in resultCheck.mjs beside the one rule that reads them). */
export { AGAIN_START, AGAIN_FAILED }
/** B404: how long a step may stand on "check pending" before the board runs its check again. */
export const STUCK_CHECK_MS = 2 * 60_000
const CHECK_LINE = /^- (\d{4}-\d\d-\d\d \d\d:\d\d) server: check (passed|failed|pending)\b/
/** B404: how often a stuck check is run again after one report; then it waits for the person's Check again. */
export const STUCK_RETRIES = 3
/**
 * B1714 (entry 8): the words with which the board runs a stuck check again (`recheckStuck`), counted by "server" only and whole
 * (`isRunAgain`): a checkpoint that quotes them counts as no run, so a stuck check does not wait for the person sooner.
 */
const RUN_AGAIN = 'check run again: it stood on check pending for more than 2 minutes'
const isRunAgain = line => writerOf(line) === 'server' && lineWordsOf(line).trimEnd() === RUN_AGAIN
/**
 * B404: the steps in review whose board check has stood on "check pending" for more than STUCK_CHECK_MS (a restart
 * seconds after a report ends the check that ran), by id. `skip`: the ids whose check runs now. Its runs again are counted from the
 * last report or "Check again" (reportLines.mjs `isReportOrAsked`): were free words to count (B1642), each checkpoint would start
 * the count anew, and a check that never ends would run again past STUCK_RETRIES.
 */
export function stuckChecks(items, now, skip = new Set()) {
  return [...items].filter(item => valueOf(item, 'Kind') === 'step' && stateOf(item) === 'review' && !skip.has(valueOf(item, 'Id')))
    .filter(item => {
      const lines = (item.sections.get('History') ?? []).map(one => String(one).trim())
      // P2: the start of the board's own re-run stands for a pending check until its failure is written (a pass is a check line).
      // B1714 (entry 9): the board's own re-run lines only (resultCheck.mjs `isAgainStart`, `isAgainFailed`), never one a line quotes.
      const last = lines.map(one => CHECK_LINE.exec(one) ?? (isAgainStart(one) ? [one, one.slice(2, 18), 'pending'] : isAgainFailed(one) ? [one, one.slice(2, 18), 'failed'] : null)).filter(Boolean).at(-1)
      if (last === undefined || last[2] !== 'pending' || !(now - sinceMs(last[1]) > STUCK_CHECK_MS)) return false
      const history = (item.sections.get('History') ?? []).map(String)
      const from = history.findLastIndex(one => isReportOrAsked(one))
      return history.slice(from + 1).filter(isRunAgain).length < STUCK_RETRIES
    }).map(item => valueOf(item, 'Id')).sort(byId)
}

/** B404: the board runs its check again for every step stuck on "check pending" (stuckChecks); the History says so. */
async function recheckStuck(body, w) {
  const skip = new Set(Array.isArray(body.skip) ? body.skip.map(String) : [])
  const checks = []
  for (const id of stuckChecks(w.store.items.values(), w.now, skip)) {
    const found = await load(id, w, { kind: ['step'] })
    if (!found.ok) continue
    const item = appendHistory(said(found.item, w, RUN_AGAIN), 'server', 'check pending', w.now)
    const done = await save(item, found.text, w)
    if (done.ok) checks.push({ id, branch: valueOf(item, 'Branch'), ...lastReport(item), touches: touchesLines(item) })
  }
  return { ok: true, result: { text: checks.length === 0 ? 'No check is stuck.' : `Checked again: ${checks.map(one => one.id).join(', ')}.`, checks, changed: checks.length > 0 } }
}

/**
 * B598: the supervisor's repair base-equal: a step in review whose board check failed only on its base branch against
 * the remote's, now that the two are equal, is checked again without a new report. `why` the History's words.
 */
async function recheckBase(body, w) {
  const found = await load(body.id, w, { kind: ['step'] })
  if (!found.ok) return found
  const id = valueOf(found.item, 'Id')
  if (stateOf(found.item) !== 'review') return refuse(409, `${id} is ${stateOf(found.item)}: only a step in review is checked again.`)
  const why = line(body.why, 200)
  // P2: the rule faults-gone (`again`) writes the re-run's start as the marker alone: no "check pending" line, so every reader of the
  // board's check lines still sees the failed check it re-runs (its key, its back word) until the re-run ends (`check`).
  const item = body.again === true
    ? appendHistory(found.item, 'server', `${AGAIN_START}${why === '' ? '' : `: ${why}`}`, w.now)
    : appendHistory(said(found.item, w, `check run again${why === '' ? '' : `: ${why}`}`), 'server', 'check pending', w.now)
  const done = await save(item, found.text, w)
  if (!done.ok) return done
  return changed(item, undefined, { check: { id, branch: valueOf(item, 'Branch'), ...lastReport(item), touches: touchesLines(item) } })
}

/** The open asks under a step, by id. */
const openAsksOf = (w, id) => [...w.store.items.values()]
  .filter(one => kindOf(one) === 'ask' && valueOf(one, 'Of') === id && stateOf(one) === 'open').map(one => valueOf(one, 'Id')).sort(byId)

/**
 * Review 1: the chat that asked takes its ask back (it found the answer, or the question went): the ask is withdrawn,
 * and a step that waited only on its asks goes on (the flow's move by the server). The step is written first. B305:
 * an ask with no asking chat (carried over from the old backlog) is the main chat's to withdraw, with a why.
 */
async function withdraw(body, w) {
  const found = await load(body.id, w, { kind: ['ask'] })
  if (!found.ok) return found
  const id = valueOf(found.item, 'Id')
  if (stateOf(found.item) !== 'open') return refuse(409, `${id} is not open.`)
  const asker = valueOf(found.item, 'Owner')
  const why = line(body.why, 300)
  if (asker === null && w.role !== 'person') {
    if (w.role !== 'main') return refuse(409, `${id} has no asking chat: only the main chat withdraws it.`)
    if (why === '') return refuse(400, `Say why in "why": ${id} has no asking chat.`)
  } else if (w.role !== 'person' && plain(asker, w.prefix) !== plain(w.who, w.prefix)) return refuse(409, `${id} is ${asker}'s to withdraw.`)
  const item = said(put(put(copy(found.item), 'State', 'withdrawn'), 'Since', stamp(w.now)), w, `withdrawn${why === '' ? '' : `: ${why}`}`)
  const of = valueOf(found.item, 'Of')
  return answerStep(w, item, found.text, of, step => {
    const mine = said(underStep(step, [`${id} withdrawn by ${w.who} on ${at(w.now)}${why === '' ? '' : `: ${why}`}`]), w, `${id} withdrawn`)
    return stateOf(mine) === 'waiting on you' ? goOnOrPark(mine, w, flowCtx(w, [item, mine]), ` (${id} withdrawn)`).item : mine
  }, { mayBeGone: body.stepMayBeGone === true })
}

/**
 * Review 6: an ask that is answered or withdrawn, and its step: the step is written first, then the ask; when the
 * ask cannot be written the step is put back, and the answer is 500 with both as they were.
 */
async function answerStep(w, item, text, of, change, { mayBeGone = false } = {}) {
  let step = null
  // Focus 3: an ask of a goal has no step to follow.
  if (of !== null && !GOAL_ID.test(of)) {
    step = await load(of, w, { kind: ['step'] })
    // Review 6: the board's own sweep of a popup ask may close it although its step's file is gone.
    if (!step.ok && mayBeGone && step.status === 404) step = null
    else if (!step.ok) return step
    if (step !== null) {
      const mine = change(step.item)
      const done = await save(mine, step.text, w)
      if (!done.ok) return refuse(500, `${of} could not be written (${done.why}); nothing changed.`)
      step = { ...step, written: serializeItem(mine) }
    }
  }
  const done = await save(item, text, w)
  if (!done.ok) {
    if (step !== null) await putBack(w.dir, of, step.text, w.fs, { expected: step.written })
    return refuse(500, `${valueOf(item, 'Id')} could not be written (${done.why}); nothing changed.`)
  }
  return changed(item)
}

/** The board's own check after a report, in History; when it passed the flow may close the step. */
async function check(body, w) {
  const found = await load(body.id, w, { kind: ['step'] })
  if (!found.ok) return found
  const passed = body.passed === true
  const outcome = lines(body.lines, LINE_CHARS).join('; ')
  // P2: a check that ends the board's own re-run (the last History line is its start) and fails is written as "check run again by the
  // board: failed: ...", not as a failed check: report-check-twice counts only the checks of reports, and the hand-over's "back to you"
  // word keeps its key (the failed check it re-ran), so none is sent again. A pass is written as every pass is.
  // B1657 (chat 1's review, finding 3): whenever an AGAIN_START stands after the step's newest board check line (resultCheck.mjs
  // `endsRerun`, by position), not only as the last line: a checkpoint of its worker's may stand between, in the same minute.
  if (!passed && endsRerun(found.item)) {
    const item = appendHistory(found.item, 'server', `${AGAIN_FAILED}${outcome === '' ? '' : `: ${outcome}`}`, w.now)
    const done = await save(item, found.text, w)
    if (!done.ok) return done
    return changed(item, undefined, {})
  }
  // 2026-10-25: a check that passed with warnings keeps its pass lines and says the warnings after them
  // ("check passed with warnings: <lines> | warnings: <warnings>"); `work next` shows them while it is the owner's
  // newest report (boardWarningsOf). A failed check names its faults (facts) only.
  const warnings = passed ? lines(body.warnings, WARNING_CHARS).join('; ') : ''
  const words = warnings !== '' ? `passed with warnings: ${outcome === '' ? '' : `${outcome}${WARNINGS_MARK}`}${warnings}` : `${passed ? 'passed' : 'failed'}${outcome === '' ? '' : `: ${outcome}`}`
  let item = appendHistory(found.item, 'server', `check ${words}`, w.now)
  if (passed && stateOf(item) === 'review') {
    const closed = move(item, 'done', 'server', w, flowCtx(w, [item]))
    if (closed.ok) item = closed.item
  }
  const done = await save(item, found.text, w)
  if (!done.ok) return done
  // B360, the review: the board's check may be the last of the two to pass.
  await afterDone(item, w)
  const recheck = stateOf(item) === 'done' ? await closeFixed(item, w) : null
  // B356: the board's check passed and the step waits for its result check, none asked yet. T9.1.1: the board makes its
  // Quality Assurance task (no word to the Advisor). B1081: by the review wait's one rule, so a step with an open fix (reported
  // again) waits for that fix and gets no task `checked` would refuse.
  const isWaiting = passed && stateOf(item) === 'review' && owesResultCheck(item, w.store.items) && resultCheckOf(item) === null
    && reviewWaitOf(item, new Map([...w.store.items, [valueOf(item, 'Id'), item]]))?.kind === 'check'
  const ask = isWaiting ? await qaAsk(item, w) : recheck
  return changed(item, undefined, ask === null ? {} : ask)
}

/**
 * T9.1.1: a step waits for its result check: its Quality Assurance task is made, or the open one is found (qaStep).
 * `{ qa: <the task's id> }`; `{ qaWhy }` when it could not be made (the supervisor's repair makes it at its next run);
 * null on a board whose settings name no partner (its own check closes the step, `hasPartner`); made also while its chat is missing (B1634).
 */
async function qaAsk(step, w, more = {}) {
  if (w.hasPartner === false) return null
  const made = await qaStep(step, w, more)
  return made.ok ? { qa: made.id } : { qaWhy: made.why }
}

/** T9.1.1: whether the chat holds, or held, a Quality Assurance task that checks the step. */
const isCheckerOf = (step, w) => [...w.store.items.values()].some(one => isQaTask(one) && valueOf(one, 'Checks') === valueOf(step, 'Id') && isOwner(one, w.who, w.prefix))

/**
 * T9.1.1: who may file the result check of the step `id`: the worker that holds its open Quality Assurance task, once it is in
 * progress; the board itself (the role server, or `boardFiles`: its own filing of the person's answers). `{ ok, qa }`, `qa` the
 * open task (null for the board's filing, when there is none), or a 403 naming the task and its worker: a builder, another
 * worker, the partner and a helper are refused, and a step with no task yet says the board makes one.
 */
function checkHolder(id, w) {
  const qa = openQaTaskOf(w.store.items, id)
  if (w.role === 'server' || w.boardFiles === true) return { ok: true, qa }
  if (qa === null) return refuse(403, `${id} has no QA task yet: the board makes one, and the worker it gives it to files the check.`)
  const qaId = valueOf(qa, 'Id')
  const holder = valueOf(qa, 'Owner')
  // The stored `Not by` joined with the builders of the step and of its fix chain now (qaTask.mjs `barredFrom`): a chat that took
  // the step or a fix of it after the task was made is a builder too.
  const isBuilder = barredFrom(qa, w.store.items).some(name => plain(name, w.prefix) === plain(w.who, w.prefix))
  if (w.role !== 'worker' || holder === null || !isOwner(qa, w.who, w.prefix)) {
    return refuse(403, `${id} is checked by its QA task ${qaId} (${holder ?? 'not given yet'}): only its worker files the check${isBuilder ? `; ${w.who} built ${id}` : ''}.`)
  }
  if (isBuilder) return refuse(403, `${id} is checked by its QA task ${qaId} (${holder}), but ${w.who} built ${id} or a fix of it: a builder never files its check. The main chat drops ${qaId}; the board then makes a new task for another worker.`)
  if (stateOf(qa) !== 'in progress') return refuse(409, `${qaId} is ${stateOf(qa)}: take it first (work take ${qaId}), then file the check of ${id}.`)
  return { ok: true, qa }
}

/**
 * T9.1.1: the open Quality Assurance task `qa` of a step whose check was filed ends. Filed by its worker (`how` 'done'): its History
 * says "checked B<id>: <summary>", then in progress → review by the worker and review → done by the board, so the worker is free
 * and cleared as after a reported step. Filed by the board itself, or the step left review (`how` 'dropped'): dropped, the History
 * saying why. Read anew and tried three times; null, or why it could not be written.
 */
async function endQaTask(qa, how, words, w) {
  const id = valueOf(qa, 'Id')
  let why = 'it changed in the meantime'
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const found = await load(id, w, { kind: ['step'] })
    if (!found.ok) return found.why
    if (CLOSED_STEP.includes(stateOf(found.item))) return null
    let item = found.item
    if (how === 'done') {
      item = said(item, w, `checked ${valueOf(item, 'Checks')}: ${words}`)
      // The board ends a task that was only taken (qa-end): it starts, as its worker would have, before it is reviewed.
      if (stateOf(item) === 'taken') {
        const started = move(item, 'in progress', 'worker', w, flowCtx(w, [item]))
        if (!started.ok) return started.why
        item = started.item
      }
      const reviewed = move(item, 'review', 'worker', w, flowCtx(w, [item]))
      if (!reviewed.ok) return reviewed.why
      const closed = move(reviewed.item, 'done', 'server', w, flowCtx(w, [reviewed.item]))
      if (!closed.ok) return closed.why
      item = closed.item
    } else {
      // The board drops its own task (the flow lets the person and the main chat drop a step): as the person would, but its
      // History names the board, whoever's call it was (an answer of the person's that made the board file the check).
      const dropped = move(item, 'dropped', 'person', w, flowCtx(w, [item]), '', 'server')
      if (!dropped.ok) return dropped.why
      item = underStep(dropped.item, [`Dropped by the board on ${at(w.now)}: ${words}`])
    }
    const saved = await save(ordered(item), found.text, w)
    if (saved.ok) return null
    why = saved.why
  }
  return why
}

/**
 * T9.1.1 (the review): the board ends a Quality Assurance task that a worker holds (taken or in progress) when its check was
 * filed after the take and the close failed (a file that changed, a write that was refused): the task moves to done as
 * `endQaTask` does for the worker's own filing, its History saying what was checked. The repair `unchecked` asks for it
 * through here (role server only). Refused for any other task, one nobody holds, and one whose step has no check line
 * newer than the take.
 */
async function qaEnd(body, w) {
  const found = await load(body.id, w, { kind: ['step'] })
  if (!found.ok) return found
  const id = valueOf(found.item, 'Id')
  if (!isQaTask(found.item)) return refuse(409, `${id} is no Quality Assurance task.`)
  if (!['taken', 'in progress'].includes(stateOf(found.item))) return refuse(409, `${id} is ${stateOf(found.item)}: only a task a worker holds (taken or in progress) is ended.`)
  const checks = valueOf(found.item, 'Checks')
  const step = w.store.items.get(checks)
  if (step === undefined || !(resultCheckAtMs(step) > sinceMs(valueOf(found.item, 'Since')))) {
    return refuse(409, `${step === undefined ? checks : `The check of ${checks}`} was not filed since ${id} was taken: nothing to end it for.`)
  }
  const summary = resultCheckSummary(step) ?? 'its check is filed'
  const ended = await endQaTask(found.item, 'done', summary, w)
  if (ended !== null) return refuse(409, ended)
  return { ok: true, result: { id, qa: id, step: checks, text: `${id}: ended; ${checks} was checked: ${summary}.`, changed: true } }
}

/**
 * B356: the result check of a step in review. T9.1.1: filed by the worker that holds the step's Quality Assurance task (a worker
 * that did not build it; `checkHolder`), which ends that task (`endQaTask`):
 * `evidence` (the evidence picture's path, or "none (<why>)"), `points` (every agreed point, "pass: ...", "fail: ..."
 * or "ask: ..."; B701: with them the plain lines of the person's task window, "tried: ...", "why: ..." and "conclusion: ...",
 * kept beside the points and never counted), `score` at will ("82 of 75"). Kept under "## Checked". All pass: the step is done once the board's
 * own check passed too. A failed point makes a fix step for the same worker (fixStep) and counts an attempt; a point
 * only the person can judge (ask) makes none: the worker that checked asks them, and the step waits in review.
 * B1682: a point judged by a note's new words ends with the note's id ("pass: <point> (N2783)"). A note that cannot change it, or a
 * change that counts and no point names, is refused (checkNotes.mjs `followNotes`); "## Checked" and History keep the notes followed.
 */
async function checked(body, w) {
  // B358: the re-check of a goal before its tick (T9.1.1: still the partner's).
  if (typeof body.id === 'string' && /^G\d+$/.test(body.id.trim())) return w.role === 'advisor' ? goalCheck(body, w) : refuse(403, 'Only the partner re-checks a goal.')
  const found = await load(body.id, w, { kind: ['step'] })
  if (!found.ok) return found
  const id = valueOf(found.item, 'Id')
  if (isQaTask(found.item)) return refuse(409, `${id} is a Quality Assurance task: it ends when its worker files work checked ${valueOf(found.item, 'Checks')}.`)
  const holder = checkHolder(id, w)
  if (!holder.ok) return holder
  if (stateOf(found.item) !== 'review') return refuse(409, `${id} is ${stateOf(found.item)}: only a step in review is checked.`)
  // The review: one fix at a time; its own check closes this step once it is done. B1081: the one rule of an open fix
  // (resultCheck.mjs `openFixesOf`), which the review wait and the task maker read too, so no task is made for this refusal.
  const open = openFixesOf(id, w.store.items)
  if (open.length > 0) return refuse(409, `${id} has an open fix, ${open.join(', ')}: check that one once it is reported; the board asks for ${id} again after it, when ${id} is not done with it.`)
  const evidence = line(body.evidence, 300)
  if (evidence === '') return refuse(400, 'Name the evidence picture in "evidence", by its path, or "none (<why>)".')
  const read = parsePoints(body.points)
  if (!read.ok) return refuse(400, read.why)
  // B526: a fix is done only when the point of the step it fixes passes: its check ticks every fail text and every
  // "Makes pass" line of its What we build.
  // P1 (chat 1's re-check, 1): the one owed-count rule of the report's self-check (`fewPointsWhy`), here as B526 had it: a fix owes
  // every fail text and "Makes pass" line; the checker of any other step keeps its own points (the brief: the check stays as it is).
  const few = fewPointsWhy(id, found.item, read.points.length, { fixOnly: true })
  if (few !== null) return refuse(400, few)
  // B1682: the board's own filing repeats the last check's points and the notes it followed, so it is never refused for a note.
  const isBoards = w.role === 'server' || w.boardFiles === true
  const noteRule = isBoards ? null : followNotes(found.item, w.store.items, read.points)
  if (noteRule !== null && !noteRule.ok) return refuse(409, noteRule.why)
  const followed = noteRule === null ? followedOf(found.item) : followedLines(noteRule.followed)
  // One question per task (2026-10-31): what the checker asked while it checked was kept on its task as ask: points; the check
  // carries each one it leaves out.
  const askedWhileChecking = holder.qa === null ? [] : (holder.qa.sections.get('Ask points') ?? []).map(one => one.replace(/^-\s*/, '').trim()).filter(Boolean)
  for (const point of askedWhileChecking) {
    if (!read.points.some(one => one.verdict === 'ask' && (sameAsk(askKey(one.text), askKey(point)) || isAlike(one.text, point, ASKED_AGAIN)))) read.points.push({ verdict: 'ask', text: point })
  }
  const score = line(body.score, 60)
  // Worktree clean-up (the person, 2026-10-24): the check's own worktrees (check-<id>, check-<id>-before) are gone
  // before its result is filed, as a worker's are before its report passes (`checkWorktrees`, worktrees.mjs
  // `stepLeftovers`); they hold a link to the game's packages, so the board does not remove them itself.
  const left = typeof w.checkWorktrees === 'function'
    ? await Promise.resolve().then(() => w.checkWorktrees(id)).catch(error => [`the board could not look for them (${error instanceof Error ? error.message : String(error)})`])
    : []
  if (left.length > 0) return refuse(409, `${id}'s check left its worktrees: ${left.join('; ')}. Remove them, then file checked again.`)
  const { points } = read
  // B526: each failed point keeps its place in the list, which names the agreed point it was ticked against.
  const failed = points.map((one, index) => ({ ...one, index })).filter(one => one.verdict === 'fail')
  const judged = points.filter(one => one.verdict === 'ask')
  const summary = `${points.filter(one => one.verdict === 'pass').length} of ${points.length} points pass${score === '' ? '' : `, score ${score}`}`
  let item = copy(found.item)
  // B701: the plain lines for the person's task window, kept beside the points.
  const noted = NOTES.filter(name => read.notes?.[name] !== undefined).map(name => `${name[0].toUpperCase()}${name.slice(1)}: ${read.notes[name]}`)
  item.sections.set('Checked', [`Evidence: ${evidence}`, ...(score === '' ? [] : [`Score: ${score}`]), ...noted, ...followed, ...points.map(one => `- ${one.verdict}: ${one.text}`)])
  let fix = null
  if (failed.length > 0) {
    // B832: the fix step it makes carries the checker's size (B821 had none).
    // The board's own filing of the person's no has no checker: the fix takes the size of the step it fixes.
    const ownSize = (found.item.sections.get('Refined') ?? []).map(one => one.trim().match(/^Size:\s*(.*)$/)?.[1]).find(one => one !== undefined) ?? ''
    const size = line(body.size ?? (w.boardFiles === true ? (sizeMinutes(ownSize) === null ? '30 min' : ownSize) : ''), 40)
    const unsized = sizeProblem(size)
    if (unsized !== null) return refuse(400, `The check failed points, so it makes a fix step: ${unsized}`)
    const made = await fixStep(found.item, failed, w, points, size.replace(/^about\s+/i, ''))
    if (!made.ok) return made
    fix = made.id
    item = put(item, 'Attempts', String(Number(valueOf(found.item, 'Attempts') ?? 0) + 1))
  }
  const owner = valueOf(found.item, 'Owner') ?? 'its worker'
  // B706 (principle 8): a failed check whose plain lines are missing or not plain is taken, and says so once: in the answer and the History line.
  const unplain = checkLinesWarning(read.notes, failed.length)
  const words = failed.length > 0
    ? `result check failed: ${summary}; fix ${fix} for ${owner}${judged.length === 0 ? '' : `; ${judged.length} for you to judge`}${followedWords(followed)}${unplain === '' ? '' : `; ${unplain}`}`
    : `${judged.length > 0 ? `result check waits for you: ${summary}; ${judged.length} for you to judge` : `result check passed: ${summary}`}${followedWords(followed)}`
  item = said(ordered(item), w, words)
  if (failed.length === 0 && judged.length === 0) {
    const closed = move(item, 'done', 'server', w, flowCtx(w, [item]))
    if (closed.ok) item = closed.item
  }
  const done = await save(item, found.text, w)
  if (!done.ok) {
    // The review: the step changed meanwhile: its fix is taken back, so a try again makes one, not two. B406: one that
    // could not be taken back is said, so it is dropped by hand instead of made twice.
    const left = fix === null ? null : await undoFix(fix, w)
    if (left !== null) return { ...done, why: `${done.why}; its fix ${fix} could not be taken back (${left}): drop it before you try again` }
    return done
  }
  await afterDone(item, w)
  // T9.1.1: the check is filed, so the step's Quality Assurance task ends: done when its worker filed it.
  const isByHolder = holder.qa !== null && w.role === 'worker' && w.boardFiles !== true
  const ended = holder.qa === null ? null : await endQaTask(holder.qa, isByHolder ? 'done' : 'dropped', isByHolder ? summary : `its check was filed by the board: ${summary}`, w)
  const recheck = stateOf(item) === 'done' ? await closeFixed(item, w) : null
  return changed(item, unplain === '' ? undefined : `${recordOf(item)}\nBoard warning: ${unplain}.`, { ...(fix === null ? {} : { fix }), ...(recheck === null ? {} : recheck), ...(unplain === '' ? {} : { warnings: unplain }), ...(isByHolder && ended === null ? { qaDone: valueOf(holder.qa, 'Id') } : {}), ...(ended === null ? {} : { qaWhy: ended }) })
}

/**
 * B358: the partner's re-check of a goal (`checked` with `id` G<n>): every point of its Done when and its goal definition, each
 * pass, fail or ask, against the steps' evidence, and the evidence picture. The board writes the outcome under the goal
 * in the goal map (`w.goalChecked`, src/focus.mjs `goalChecked`): passed, the goal is ticked and the person gets a
 * recap note; failed, it stays open, its gap named, and the partner makes the follow-up steps; ask, the person judges.
 */
async function goalCheck(body, w) {
  if (typeof w.goalChecked !== 'function') return refuse(409, 'This board keeps no goal map: nothing was checked.')
  const id = body.id.trim()
  // The second review: no " · " in the words, which would split the goal map's line.
  const plainWords = words => words.replace(/\s*·\s*/g, ' - ')
  const evidence = plainWords(line(body.evidence, 300))
  if (evidence === '') return refuse(400, 'Name the evidence picture in "evidence", by its path, or "none (<why>)".')
  const read = parsePoints(body.points)
  if (!read.ok) return refuse(400, read.why)
  const score = plainWords(line(body.score, 60))
  // The review: a point's own " · " would split the goal map's line.
  const points = read.points.map(one => ({ ...one, text: one.text.replace(/\s*·\s*/g, ' - ') }))
  const failed = points.filter(one => one.verdict === 'fail').map(one => one.text)
  const judged = points.filter(one => one.verdict === 'ask').map(one => one.text)
  const summary = `${points.filter(one => one.verdict === 'pass').length} of ${points.length} points pass${score === '' ? '' : `, score ${score}`}`
  const verdict = failed.length > 0 ? 'failed' : judged.length > 0 ? 'waits for you' : 'passed'
  // The review: the gap is cut, never the evidence after it. B422: with a visible mark, never through a character (goalGuard.mjs `cutWords`).
  const tail = failed.length > 0 ? ` · gap: ${cutWords(failed.join('; '), RECHECK_GAP_CHARS)}` : judged.length > 0 ? ` · for you: ${cutWords(judged.join('; '), RECHECK_GAP_CHARS)}` : ''
  const done = await w.goalChecked({ id, verdict, line: `${verdict} · ${summary}${tail} · evidence ${evidence}`, by: w.who })
  if (!done.ok) return done
  const { ticked, title, attempts, why, doneWhen } = done.result
  // The recap: what is done, as the person reads it on the board (B360: with its picture, Overturn and OK, seen).
  // B406: one that could not be written is said, so the person hears of it in the chat instead.
  // B569: the goal's why as its Context, its Done when as its Change.
  const parts = goalParts({ why, doneWhen, checked: `${points.filter(one => one.verdict === 'pass').length} of ${points.length}` })
  const recap = ticked ? await makeRecap(w, id, title, parts, evidence) : null
  const words = ticked && recap?.ok === false ? `${id} passed its re-check and is ticked, but its recap could not be written (${recap.why}): tell the person in your answer.`
    : ticked ? `${id} passed its re-check and is ticked; the person gets the recap.`
    : verdict === 'failed' ? `${id} stays open (attempt ${attempts}): make its follow-up steps from the gap, into its how.`
      : `${id} waits for the person: ask them under it, then check it again.`
  return { ok: true, result: { id, text: words, changed: ticked, ticked, attempts } }
}

/**
 * B356, the review: a fix step taken back: its file and its place in its activity. B406: null, or why it could not be
 * (the list is read anew and written again, three times, when it changed in between).
 */
async function undoFix(id, w) {
  // The second review: only while nobody took it up yet (redesign Part 2: the fix is made refined, for the ready list).
  const made = await load(id, w, { kind: ['step'] })
  // B664: or new, an open fix of a long chain.
  if (!made.ok || !['refined', 'new'].includes(stateOf(made.item))) return null
  const removed = await removeItem(w.dir, id, w.fs)
  if (!removed.ok) return removed.why
  let why = 'activities.json could not be written'
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const text = await readActivitiesText(w.dir, w.fs)
    const store = await readStore(w.dir, w.fs).catch(() => null)
    if (store === null) return `${id}.md is gone, but the store could not be read to take it out of its activity`
    const activities = store.activities.map(one => ({ ...one, steps: (one.steps ?? []).filter(step => step !== id) }))
    const done = await writeActivities(w.dir, { preamble: store.preamble, activities }, w.fs, { expected: text }).catch(error => ({ ok: false, why: error.message }))
    if (done.ok) return null
    why = done.why
  }
  return `${id}.md is gone, but its activity still lists it: ${why}`
}

/**
 * B356: the fix step a failed result check makes: "Fix: <the failed points>", refined from them at once (ready, "from
 * the result check of B<id>"), with the step's activity, goal and standard, queued for the same worker. Answers
 * `{ ok, id }`. B468: it runs at the effort of the step it fixes; model per step: and on its model.
 */
async function fixStep(origin, failed, w, points = failed, size = '', { open = false, context = null, history = null } = {}) {
  const originId = valueOf(origin, 'Id')
  const activity = valueOf(origin, 'Activity')
  const goal = valueOf(origin, 'Goal')
  const standard = standardOf(origin)
  // B525: a goal in its evaluation lifts the effort of its fix steps too (2026-10-25: the model stays as it was).
  const guarded = guardedDefaults(w, goal ?? '', false, originId)
  const effort = liftEffortLine(effortLineOf(origin), guarded)
  const model = liftModelLine(modelLineOf(origin), guarded)
  // B526: under each failed point, the agreed point of the step it fixes that it must make pass, so its check ticks
  // the intent, not only the words of the fail. B1682: a point a note changed, by its new words.
  const pairs = fixPairs(origin, points, failed, w.store.items, step => changesOf(step, w.store.items))
  // B664 (X8 a third time: chains of four and five patches of the same way): a chain that had two tries already gets
  // its next fix open, not refined, so no worker takes a third patch of the same way: the board's refine word brings it
  // to the partner, who refines it another way ("Tried before: ..."), roles/partner.md "Two rounds, then another way".
  const tries = chainTries(originId, w.store.items)
  const anotherWay = tries.length >= TRIES_BEFORE_ANOTHER_WAY
  // B883: the person's Send back of a step nothing else closed: its fix waits open for the partner's refine, as B664's does.
  const isOpen = anotherWay || open
  // First-check-pass (B1664/B1765: a look fix merged under its target): a fix of a scored Standard carries the ask-before-merge rule.
  const what = fixLines(pairs, anotherWay ? tries : [], targetOf(origin))
  const named = pairs.map(one => one.makes).filter(one => one !== null)
  const summary = (named.length === 0
    ? `Fix what the result check of ${originId} found: ${failed.map(one => one.text).join('; ')}`
    : `Fix what the result check of ${originId} found, so its agreed ${named.length === 1 ? 'point passes' : 'points pass'}: ${named.join('; ')}. Found: ${failed.map(one => one.text).join('; ')}`).slice(0, 600)
  const block = [
    `Refined (${stamp(w.now)}; ${isOpen ? 'open' : 'ready'}; from the result check of ${originId} by ${w.who}):`,
    `Summary: ${summary}`,
    ...(goal === null ? [] : [`Part of: ${goal}`]),
    ...(size === '' ? [] : [`Size: about ${size}`]),
    ...(standard === null ? [] : [`Standard: ${standard}`]),
    ...(model === null ? [] : [`Model: ${model}`]),
    ...(effort === null ? [] : [`Effort: ${effort}`]),
    'What we build:',
    ...what,
  ].map(one => `  ${one}`)
  const activitiesText = await readActivitiesText(w.dir, w.fs)
  const id = await nextId(w.dir, 'B', w.fs)
  let item = said(ordered({
    head: new Map([['Id', id], ['Kind', 'step'], ['Title', fixTitle(failed)], ...(isFix(origin) ? [['Priority', 'fix']] : []), ['State', isOpen ? 'new' : 'refined'],
      ...(activity === null ? [] : [['Activity', activity]]), ...(goal === null ? [] : [['Goal', goal]]), ['Since', stamp(w.now)], ['Fix of', originId], ['Refined', isOpen ? 'open' : 'ready']]),
    sections: new Map([
      // B381: the failed points whole, in the Context too.
      ['Context', [`  ${context ?? `Fix of ${originId}: the result check by ${w.who} failed on ${failed.length === 1 ? 'one point' : `${failed.length} points`}.`}`, ...what.map(one => `  ${one}`), REFINED_MARK]],
      ['Summary', [summary]],
      ...(standard === null ? [] : [['Standard', [standard]]]),
      ...(model === null ? [] : [['Model', [model]]]),
      ...(effort === null ? [] : [['Effort', [effort]]]),
      ['What we build', what],
      ['Refined', block],
      // Your words (2026-10-30, B806 was made without the person's rejection of B497): the fix carries what they said.
      ...(origin.sections.has(YOUR_WORDS) ? [[YOUR_WORDS, [...origin.sections.get(YOUR_WORDS)]]] : []),
    ]),
    problem: null,
  }), w, history ?? `made by the result check of ${originId}${anotherWay ? `, open: ${tries.length} tries, the partner refines it another way` : ''}`)
  const wrote = await save(item, null, w)
  if (!wrote.ok) return wrote
  const index = w.store.activities.findIndex(one => one.name === activity)
  if (index >= 0) {
    const activities = w.store.activities.map((one, place) => (place === index ? { ...one, steps: [...(one.steps ?? []), id] } : one))
    const listed = await writeActivities(w.dir, { preamble: w.store.preamble, activities }, w.fs, { expected: activitiesText })
    if (!listed.ok) {
      await removeItem(w.dir, id, w.fs)
      return refuse(409, `activities.json: ${listed.why}; try again.`)
    }
  }
  return { ok: true, id }
}

/**
 * T9.1.1 (the person, 2026-10-27: "workers do the checks, as long as its a worker who didnt build the task and the task
 * title is clear. e.g. B123 Quality Assurance ..."): the result check of a step is a task of the store, made as a fix step
 * is: "Quality Assurance: B<id> <title>", refined at once (ready), for any free worker but the step's builders (`Not by`).
 * Model and effort by what is checked (qaTask.mjs `qaModelEffort`); its Context carries what the board's check word carried:
 * `Built by:`, `Why:` (resultCheck.mjs `checkWhy`: a check again), `Board warnings:` and `Demand:`. `why` and `warnings`
 * stand in for the step's own when given; `personSaid` the person's words that answered an ask point. One open task per step:
 * made again, it answers the open one (`made: false`), the store read fresh, so two asks in one minute make one. Answers
 * `{ ok, id, made }`. B1081: none is made for a step with an open fix (a 409): it waits for that fix, and `checked` refuses
 * its check while that fix is open.
 */
async function qaStep(checked, w, { why, warnings, personSaid = null } = {}) {
  const checkedId = valueOf(checked, 'Id')
  const read = await readStore(w.dir, w.fs)
  const open = openQaTaskOf(read.items, checkedId)
  if (open !== null) return { ok: true, id: valueOf(open, 'Id'), made: false }
  // B1081: a step with an open fix waits for that fix (resultCheck.mjs `openFixesOf`): `checked` would refuse the task's check.
  const fixesOpen = openFixesOf(checkedId, read.items)
  if (fixesOpen.length > 0) return refuse(409, `${checkedId} waits for its fix ${fixesOpen.join(', ')}: no Quality Assurance task while it is open; ${checkedId} closes by itself once that fix passes.`)
  const activity = valueOf(checked, 'Activity')
  const goal = valueOf(checked, 'Goal')
  const builders = buildersWithFixes(checked, read.items)
  // B1299: the stored Not by also names the builders of the steps a no-change report names (qaTask.mjs `checkBarredOf`).
  const barred = checkBarredOf(checked, read.items)
  const model = parseModel(qaModelEffort(checked).model).line
  const effort = parseEffort(qaModelEffort(checked).effort).line
  const reason = why === undefined ? checkWhy(checked, read.items) : why
  const context = [`Built by: ${builders.length === 0 ? 'its worker' : builders.join(', ')}`, ...(reason ? [`Why: ${line(reason, 400)}`] : []),
    ...warningLines(warnings === undefined ? boardWarningsOf(checked) : warnings), ...(personSaid ? [`The person said: ${line(personSaid, 400)}`] : [])]
  const summary = `Check ${checkedId} against its agreed points and its standard.`
  const what = [`- Check ${checkedId} against its agreed points and its standard (roles/worker.md, "A Quality Assurance task")`]
  const block = [
    `Refined (${stamp(w.now)}; ready; made by the board for the result check of ${checkedId}):`,
    `Summary: ${summary}`,
    ...(goal === null ? [] : [`Part of: ${goal}`]),
    `Model: ${model}`,
    `Effort: ${effort}`,
    'What we build:',
    ...what,
  ].map(one => `  ${one}`)
  const activitiesText = await readActivitiesText(w.dir, w.fs)
  const id = await nextId(w.dir, 'B', w.fs)
  const item = said(ordered({
    head: new Map([['Id', id], ['Kind', 'step'], ['Title', qaTitle(checkedId, valueOf(checked, 'Title'))], ['State', 'refined'],
      ...(activity === null ? [] : [['Activity', activity]]), ...(goal === null ? [] : [['Goal', goal]]), ['Since', stamp(w.now)], ['Checks', checkedId],
      ...(barred.length === 0 ? [] : [['Not by', barred.join(', ')]]), ['Refined', 'ready']]),
    sections: new Map([
      ['Context', [...context.map(one => `  ${one}`), REFINED_MARK]],
      ['Summary', [summary]],
      ['Model', [model]],
      ['Effort', [effort]],
      ['What we build', what],
      ['Refined', block],
    ]),
    problem: null,
  }), w, `made for the result check of ${checkedId}`)
  const wrote = await save(item, null, w)
  if (!wrote.ok) return wrote
  const index = read.activities.findIndex(one => one.name === activity)
  if (index >= 0) {
    const activities = read.activities.map((one, place) => (place === index ? { ...one, steps: [...(one.steps ?? []), id] } : one))
    const listed = await writeActivities(w.dir, { preamble: read.preamble, activities }, w.fs, { expected: activitiesText })
    if (!listed.ok) {
      await removeItem(w.dir, id, w.fs)
      return refuse(409, `activities.json: ${listed.why}; try again.`)
    }
  }
  return { ok: true, id, made: true }
}

/**
 * T9.1.1: the board makes the Quality Assurance task of the step `id` (the supervisor's repair rule `unchecked` asks for it
 * through here): only for a step that waits for its result check (resultCheck.mjs `reviewWaitOf`, kind check; B1081: never one
 * with an open fix, also after a report again: it waits for that fix). Idempotent: a step with an open task answers it. `{ id }`
 * in the answer is the task's.
 */
async function qaTask(body, w) {
  const found = await load(body.id, w, { kind: ['step'] })
  if (!found.ok) return found
  const id = valueOf(found.item, 'Id')
  if (isQaTask(found.item)) return refuse(409, `${id} is a Quality Assurance task: it has no result check of its own.`)
  const wait = reviewWaitOf(found.item, (await readStore(w.dir, w.fs)).items, w.readyHeld ?? null, w.now)
  if (wait?.kind !== 'check') {
    return refuse(409, `${id} waits for no result check (${stateOf(found.item) === 'review' ? wait?.text ?? 'nothing to check or its board check has not passed' : `it is ${stateOf(found.item)}, not in review`}): no Quality Assurance task.`)
  }
  const made = await qaStep(found.item, w)
  if (!made.ok) return made
  return { ok: true, result: { id: made.id, qa: made.id, step: id, made: made.made, text: made.made ? `${made.id}: the Quality Assurance task for ${id} is made.` : `${made.id}: the Quality Assurance task for ${id} is open already.`, changed: made.made } }
}

/**
 * B356: a fix step that is done closes the step it fixes, once no other fix of it is open: "result check passed: its
 * fix B<n> is done", then done by the flow (its own check passed before). Up the chain, a fix of a fix too.
 */
async function closeFixed(item, w) {
  let fixed = item
  for (let depth = 0; depth < 10; depth += 1) {
    const originId = valueOf(fixed, 'Fix of')
    if (originId === null) return null
    const found = await load(originId, w, { kind: ['step'] })
    if (!found.ok || stateOf(found.item) !== 'review') return null
    // Read anew: the fix that was just written is done in the files, not yet in the store this call read. The review:
    // the fix its last check made is done, and no point of the check waits for the person.
    const items = (await readStore(w.dir, w.fs)).items
    if (!fixesThrough(found.item, items)) {
      // The second review: the step is not through (a point for the person, a report since): with no fix of it open,
      // the partner checks it again, so it does not wait in review for nobody.
      const open = openFixesOf(originId, items).length > 0
      // B565: the task says why it comes: its fix is done, its open ask points kept (T9.1.1: in its Context, as the word had it).
      return open ? null : qaAsk(found.item, w, { why: checkWhy(found.item, items) })
    }
    let origin = appendHistory(found.item, 'server', `result check passed: its fix ${valueOf(fixed, 'Id')} is done`, w.now)
    const closed = move(origin, 'done', 'server', { ...w, store: { ...w.store, items } }, flowCtx({ ...w, store: { ...w.store, items } }, [origin]))
    if (closed.ok) origin = closed.item
    const done = await save(origin, found.text, w)
    if (!done.ok || stateOf(origin) !== 'done') return null
    await afterDone(origin, w)
    fixed = origin
  }
  return null
}

/** Blocked by: one more step, or one less. B306: unblock without "on" clears what the step waits for (`Waits for`). */
/** B465: why the board itself made a change (its sync check), for the History line; '' for anyone else. */
const serverWhy = (body, w) => (w.role === 'server' && line(body.why, 200) !== '' ? ` (the board's sync check: ${line(body.why, 200)})` : '')

async function blockOn(body, w, isBlock) {
  const found = await load(body.id, w, { kind: ['step'] })
  if (!found.ok) return found
  let on = typeof body.on === 'string' ? body.on.trim() : ''
  // P1 (2026-11-09): a step id in any case is a step id ("b1080" is B1080, never a chat); an `on` that is no step id is a chat the
  // holder waits on (`Waits on`, waitsOn.mjs); an unblock with no `on` clears a standing chat wait first (the holder's, the main
  // chat's or the person's), before B306's Waits for.
  if (/^b\d+$/i.test(on)) on = on.toUpperCase()
  // refine-stop-tone (chat 1, 2026-11-11): a worded hold on a step nobody holds yet, by Main, the partner or the person.
  if (isBlock && on !== '' && !STEP_ID.test(on) && isUnheld(found.item)) return holdInWords(found, on, w, body)
  if (w.role === 'advisor' && (isBlock || on !== '')) return refuse(403, `${valueOf(found.item, 'Id')}: the partner records only a hold in words on a step nobody holds yet (new, refined or queued with no owner), and clears it with work unblock ${valueOf(found.item, 'Id')}.`)
  if (!isBlock && on === '' && waitsOnOf(found.item) !== null) return waitOn(found, '', w, false, body)
  if (!isBlock && on === '') return clearWaits(found, w)
  if (on !== '' && !STEP_ID.test(on)) return waitOn(found, on, w, isBlock, body)
  if (!STEP_ID.test(on)) return refuse(400, 'Name the step it waits on in "on" (B12).')
  if (isBlock && !w.store.items.has(on)) return refuse(404, `${on}: no such item in the store.`)
  const id = valueOf(found.item, 'Id')
  if (on === id) return refuse(400, `${id} cannot wait on itself.`)
  const before = idsIn(valueOf(found.item, 'Blocked by'))
  const after = isBlock ? [...new Set([...before, on])] : before.filter(one => one !== on)
  // B542: a `Waits for` naming `on` whose every step is done or dropped no longer holds: unblock clears it too.
  const waits = isBlock ? null : closedWaits(found.item, on, w.store.items)
  const isSame = after.length === before.length && after.every((one, index) => one === before[index])
  if (isSame && waits === null) {
    // F74: a retried block that changes nothing may still put the step down (its checkpoint came since).
    const putDown = isBlock ? await putDownWaiting(found.item, w) : NO_PUT_DOWN
    if (putDown.done) return putDownAnswer(id, `${id} blocked by ${on}.`, putDown.words, w)
    // B1692: an unblock that clears nothing says so, never the record.
    if (!isBlock) return { ok: true, result: { id, text: `${standsWords(found.item, w)}\nNot blocked by ${on}: nothing to clear.`, changed: false } }
    return { ok: true, result: { id, text: `${recordOf(found.item)}${putDown.words === '' ? '' : `\n${putDown.words.trim()}`}`, changed: false } }
  }
  let item = copy(found.item)
  if (!isSame) item = said(put(item, 'Blocked by', after.join(' and ')), w, `${isBlock ? 'blocked by' : 'no longer blocked by'} ${on}${serverWhy(body, w)}`)
  if (waits !== null) item = said(put(item, 'Waits for', null), w, `no longer waits for: ${waits}${serverWhy(body, w)}`)
  const done = await save(ordered(item), found.text, w)
  if (!done.ok) return done
  // F74: the holder's own record of a blocker, with its checkpoint in: the board puts the step down (`putDownWaiting`).
  const putDown = isBlock ? await putDownWaiting(ordered(item), w) : NO_PUT_DOWN
  if (putDown.done) return putDownAnswer(id, `${id} blocked by ${on}.`, putDown.words, w)
  // B1692: unblock answers in a few lines (what holds the step now, what it cleared), never the record.
  if (!isBlock) return changed(ordered(item), [standsWords(ordered(item), w), ...(isSame ? [] : [`No longer blocked by ${on}.`]), ...(waits === null ? [] : [`No longer waits for: ${waits}.`])].join('\n'))
  return changed(ordered(item), putDown.words === '' ? undefined : `${id} ${isBlock ? 'blocked by' : 'no longer blocked by'} ${on}.${putDown.words}`)
}

/** F74: the answer after a put-down: the record's words once, the put-down's words, and the step as it stands now (no Owner). */
async function putDownAnswer(id, lead, putDown, w) {
  const now = await load(id, w, { kind: ['step'] })
  return now.ok ? changed(now.item, `${lead}${putDown}`) : { ok: true, result: { id, text: `${lead}${putDown}`, changed: true } }
}

/**
 * P1 of the one wait system (2026-11-09, the B1081 case): the holder's record that it waits on a chat, `Waits on: <who> · <what> ·
 * <when>`. Written (`block`) only by the owner of a taken or in-progress step, on a chat of the board or a side chat ("chat 1"), never
 * on an id, the person or itself (`waitWhoProblem`); the same who again keeps the first since. Cleared (`unblock`, with `on=<who>` or
 * no `on`) by the owner, the main chat or the person; another worker gets 403. The lane reads it as parked on purpose (state.mjs), so
 * no "go on" line and no give-back for WAIT_ON_MINUTES of running time; past it the person sees a Late.
 */
async function waitOn(found, on, w, isBlock, body) {
  const id = valueOf(found.item, 'Id')
  const owner = valueOf(found.item, 'Owner')
  const isHolder = owner !== null && isOwner(found.item, w.who, w.prefix)
  const standing = waitsOnOf(found.item)
  if (isBlock) {
    // B1657 (F106): or its own step back with it after a failed check (the one rule): Worker 6 could not record its wait for chat 1 on B1615.
    if (!isHolder || !(TIMED_STATES.includes(stateOf(found.item)) || isBackWith(found.item, w.who, w))) return refuse(isHolder ? 409 : 403, `${id}: only the chat that holds it taken or in progress, or that it is back with after a failed check, records a wait on a chat (${owner ?? 'nobody'} holds it, ${stateOf(found.item)}).`)
    const problem = waitWhoProblem(on, { self: w.who, names: Array.isArray(w.chats) ? w.chats : [], prefix: w.prefix })
    if (problem !== null) return refuse(400, `${id}: ${problem}.`)
    // The record keeps the list's bare name (the prefix may hold the field's own " · ").
    on = waitWhoOf(on, { names: Array.isArray(w.chats) ? w.chats : [], prefix: w.prefix })
    // The same who again (with or without the list's prefix, in any case) keeps the first since. B1307 (chat 1's review 5 and re-check b): on
    // a side chat a new why is a new wait with a fresh clock (and so one new word, work/sideWord.mjs); waits on board chats stay as they were.
    const newWhy = isAskedSide(on) && String(body.why ?? '').trim() !== '' && waitWhatOf(body.why).toLowerCase() !== standing?.what.toLowerCase()
    if (standing !== null && plain(standing.who, w.prefix) === plain(on, w.prefix) && !newWhy) {
      // F137 round 2: the same who again renews the grace (a History line), never the since: the Late and the landing wait stand.
      const renewed = ordered(said(copy(found.item), w, waitRenewedLine(standing.who)))
      const kept = await save(renewed, found.text, w)
      if (!kept.ok) return kept
      return changed(renewed, `${id} waits on ${standing.who} since ${waitClock(standing.since)} already (${standing.what}): the record stands, its ${WAIT_WORK_GAP_MINUTES} min grace for a work step starts anew; work unblock ${id} once it answered.`)
    }
    // A new why on the same chat keeps that chat's name as the record wrote it.
    if (standing !== null && plain(standing.who, w.prefix) === plain(on, w.prefix)) on = standing.who
    const what = waitWhatOf(body.why)
    const limit = Number.isInteger(w.waitOnMinutes) && w.waitOnMinutes >= 1 ? w.waitOnMinutes : WAIT_ON_MINUTES
    const item = ordered(said(put(copy(found.item), 'Waits on', waitsOnLine(on, what, w.now)), w, `waits on ${on} · ${what}${standing === null ? '' : ` (before: ${plain(standing.who, w.prefix) === plain(on, w.prefix) ? standing.what : standing.who})`}`))
    const done = await save(item, found.text, w)
    if (!done.ok) return done
    return changed(item, `${id} waits on ${on} (${what}) since ${waitClock(w.now)}. The board holds it for you: no "go on" line and no give-back for ${limit} min of its running time; past that the person sees it as late. work unblock ${id} once ${on} answered, then go on.`)
  }
  if (!['main', 'person'].includes(w.role) && !isHolder) return refuse(403, `${id}: only ${owner ?? 'its holder'}, the main chat or the person clears what it waits on.`)
  if (standing === null) return { ok: true, result: { id, text: `${id} waits on no chat: nothing to clear.`, changed: false } }
  // `on=<who>` names the standing who (with or without the prefix, any case), else nothing is cleared.
  if (on !== '' && plain(on, w.prefix) !== plain(standing.who, w.prefix)) return refuse(409, `${id} waits on ${standing.who}, not on ${on}: work unblock ${id} on="${standing.who}" (or without "on") clears it.`)
  const item = ordered(said(put(copy(found.item), 'Waits on', null), w, `no longer waits on ${standing.who} (${standing.what}, since ${standing.at})`))
  const done = await save(item, found.text, w)
  return done.ok ? changed(item, `${id} no longer waits on ${standing.who}.`) : done
}

/** B542: a step's `Waits for` words when they name `on` and every step they name is done or dropped; else null. */
function closedWaits(item, on, items) {
  const ids = waitIds(item)
  if (rethinkWords(item) !== null || !ids.includes(on) || !ids.every(one => STEP_ID.test(one) && CLOSED_STEP.includes(stateOf(items.get(one) ?? { head: new Map() })))) return null
  return valueOf(item, 'Waits for')
}

/** B542 (X10: B526 taken while its line still waited for B529): no longer waiting for a step done, dropped or in review. */
const PASSED_AT_TAKE = ['done', 'dropped', 'review']

/**
 * B542: at its take a step no longer names what holds it no more: the steps in its `Blocked by` that are done, dropped
 * or in review go, and so does a `Waits for` whose every step is; each with a History line naming the blocker.
 */
function clearedAtTake(item, w) {
  const passed = id => PASSED_AT_TAKE.includes(stateOf(w.store.items.get(id) ?? { head: new Map() }))
  const words = id => `${id} is ${stateOf(w.store.items.get(id))}`
  let cleared = item
  const before = idsIn(valueOf(item, 'Blocked by'))
  const gone = before.filter(passed)
  if (gone.length > 0) {
    const left = before.filter(one => !gone.includes(one))
    cleared = said(put(copy(cleared), 'Blocked by', left.length === 0 ? null : left.join(' and ')), w, `no longer blocked by ${gone.join(', ')} at its take (${gone.map(words).join(', ')})`)
  }
  const waits = waitIds(item)
  if (waits.length > 0 && rethinkWords(item) === null && waits.every(one => STEP_ID.test(one) && passed(one))) {
    cleared = said(put(copy(cleared), 'Waits for', null), w, `no longer waits for: ${valueOf(item, 'Waits for')} at its take (${waits.map(words).join(', ')})`)
  }
  return cleared
}

/** The states of a step nobody holds yet, where a hold in words may stand (with no owner). */
const UNHELD_STATES = ['new', 'refined', 'queued']
const isUnheld = item => UNHELD_STATES.includes(stateOf(item)) && [null, '-', ''].includes(valueOf(item, 'Owner'))

/**
 * refine-stop-tone (chat 1, 2026-11-11: no chat could write B1030's deliberate hold, so its card stayed red "stopped · Send again"):
 * `work block id=<step> on="<words>"` on a step nobody holds yet (new, refined or queued with no owner) writes `Waits for: <words>`,
 * by the main chat, the partner or the person; never a worker (P1's `Waits on` for a holder's own step stays its own). The hand-out
 * holds the step on it (guards.mjs `waitWords`), its status reads "held: waits for <words>". The words name no id (an id is a
 * Blocked by: on=B12) and are never a rethink hold's: the person's Stop and rethink keeps its own words beside them ("; ").
 */
async function holdInWords(found, on, w, body) {
  const id = valueOf(found.item, 'Id')
  if (!['main', 'advisor', 'person'].includes(w.role)) return refuse(403, `${id}: only the main chat, the partner or the person records a hold in words on a step nobody holds yet.`)
  const words = line(on, 200)
  if (/\b[BQ]\d+\b/.test(words)) return refuse(400, `${id}: a hold in words names no step or ask id; for a step it waits on, work block ${id} on=B12.`)
  if (rethinkHolds(words).length > 0) return refuse(400, `${id}: those are the words of a rethink hold; only the person's Stop and rethink writes one.`)
  const before = valueOf(found.item, 'Waits for')
  const kept = rethinkHolds(before)
  if (wordHoldOf(before) === words) return { ok: true, result: { id, text: `${id} waits for ${words} already: the hold stands; work unblock ${id} clears it.`, changed: false } }
  const why = line(body.why, 200)
  const value = [words, ...kept].join('; ')
  const item = ordered(said(put(copy(found.item), 'Waits for', value), w, `held: waits for ${words}${why === '' ? '' : ` (${why})`}`))
  const done = await save(item, found.text, w)
  return done.ok ? changed(item, `${id} is held: waits for ${words}. The board hands it to nobody until work unblock ${id} clears it.`) : done
}

/** The words of a `Waits for` that are not a rethink hold (the hold in words, or B306's older words), or null. */
const wordHoldOf = value => {
  const rest = String(value ?? '').replace(new RegExp(rethinkHolds(value).map(one => one.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') || '(?!)', 'g'), '')
    .replace(/\s*;\s*(?:;\s*)*/g, '; ').replace(/^[;\s]+|[;\s]+$/g, '').trim()
  return rest === '' ? null : rest
}

/**
 * B306: the main chat, the partner or the person clears a step's `Waits for`: it no longer holds the step; the History says what it
 * was. refine-stop-tone: a rethink hold is the person's: the main chat's and the partner's clear lifts only the words beside it, and
 * is refused when the rethink is all there is.
 */
async function clearWaits(found, w) {
  const id = valueOf(found.item, 'Id')
  if (!['main', 'advisor', 'person'].includes(w.role)) return refuse(403, `Only the main chat, the partner or the person clears what ${id} waits for.`)
  const words = valueOf(found.item, 'Waits for')
  if (words === null) return { ok: true, result: { id, text: `${id} waits for nothing: nothing to clear.`, changed: false } }
  const rethink = rethinkHolds(words)
  const isPerson = w.role === 'person'
  if (!isPerson && rethink.length > 0 && wordHoldOf(words) === null) return refuse(409, `${id} waits for ${rethink.join('; ')}: the person's Stop and rethink holds it, and only its end or the person lifts it.`)
  const gone = isPerson ? words : wordHoldOf(words)
  const left = isPerson || rethink.length === 0 ? null : rethink.join('; ')
  const item = said(put(copy(found.item), 'Waits for', left), w, `no longer waits for: ${gone}`)
  const done = await save(ordered(item), found.text, w)
  return done.ok ? changed(ordered(item), `${standsWords(ordered(item), w)}\nNo longer waits for: ${gone}.`) : done
}

/**
 * A new step `B<n>` in state new, at the end of its activity. Focus 2 (the review): the partner's step from a how the
 * person agreed (`goal`, `summary`, `what`, and `picture`, `size` at will) is made refined at once, its block ready
 * and marked "from the how of G<n> by <partner>", so the board's refine gate sends no second round for it.
 */
async function make(call, w) {
  const body = withModel(withEffort(withStandard(call)))
  if ((body.kind ?? 'step') !== 'step') return refuse(400, 'Only a step is made with "new"; an ask with "ask", a note with "note".')
  const title = line(body.title, 200)
  if (title === '') return refuse(400, 'Give the step a title.')
  // Signals change 6 (B915, Addendum 7): the Supervisor files only an incident's fix, "Fix of X<n>: ...", and never its what:
  // the step goes to the Advisor's refine as any new step (a what would make it refined at once).
  if (w.role === 'supervisor' && !/^Fix of X\d+/.test(title)) return refuse(403, 'The supervisor chat files only the fix of an incident: a title "Fix of X<n>: ...".')
  if (w.role === 'supervisor' && body.what !== undefined) return refuse(400, 'Leave out "what": the Advisor refines the fix step as any new step.')
  const names = w.store.activities.map(one => one.name)
  const wanted = line(body.activity, 120).toLowerCase()
  const index = w.store.activities.findIndex(one => one.name.toLowerCase() === wanted)
  if (index < 0) return refuse(400, `Name its activity in "activity": ${names.join(', ')}.`)
  const goal = line(body.goal, 20)
  if (goal !== '' && !/^G\d+$/.test(goal)) return refuse(400, 'A goal is named by its id (G17).')
  // B354: a standard given is kept on the step; a step made ready at once names it when it makes a thing of a kind.
  const standard = body.standard === undefined ? null : parseStandard(body.standard, w.kinds)
  if (standard !== null && !standard.ok) return refuse(400, standard.why)
  // B518: a goal in its fundamental evaluation (and the steps made from the how that ends it) default to effort high;
  // the model stays as given (2026-10-25).
  const guarded = guardedDefaults(w, goal, body.what !== undefined)
  // B468: so is an effort given: the worker that takes the step runs at it.
  const effort = liftEffort(parseEffort(body.effort), guarded)
  if (effort !== null && !effort.ok) return refuse(400, effort.why)
  // Model per step: and so is a model given.
  const model = liftModel(parseModel(body.model), guarded)
  if (model !== null && !model.ok) return refuse(400, model.why)
  const fromHow = body.what === undefined ? null : howBlock(body, goal, w, standard?.line ?? null, effort?.line ?? null, model?.line ?? null)
  if (fromHow !== null && !fromHow.ok) return fromHow
  const named = fromHow === null || standard !== null ? [] : kindsNamed(`${title}\n${lines(body.text).join('\n')}`, w.kinds)
  if (named.length > 0) return refuse(409, standardWanted('This step', named))
  // B451: "none" is refused for a step that names a look kind (what the player sees).
  const looks = fromHow === null || standard === null ? [] : noneForLook(`${title}\n${lines(body.text).join('\n')}`, standard.line, w.kinds)
  if (looks.length > 0) return refuse(409, standardNoneRefused('This step', looks))
  const read = lineFields(title)
  if (read.title !== title || read.isYou || read.owner !== null || read.branch !== null || read.asks !== null || read.id !== null) {
    return refuse(400, 'The title would not read back as written: leave out an id at its start, "Verify:" and the like, brackets at its end and @you.')
  }
  const priority = priorityOf(body, w)
  if (!priority.ok) return priority
  // 2026-11-07: `of` names the step this is the next try of: the board links it (`Fix of`), so every earlier word on its row reaches it.
  const of = line(body.of, 20)
  if (/^G\d+$/i.test(of)) return refuse(400, 'Name the goal in "goal".')
  if (of !== '' && !(/^B\d+$/.test(of) && w.store.items.get(of) !== undefined && kindOf(w.store.items.get(of)) === 'step')) {
    return refuse(400, `"of" names the step this is the next try of (B<n>); ${of} is no step.`)
  }
  const activitiesText = await readActivitiesText(w.dir, w.fs)
  const id = await nextId(w.dir, 'B', w.fs)
  // B856: the Bugs tab names its pictures by the step's own id, which is only known here: STEP_ID_TOKEN becomes the id.
  const withId = text => text.replaceAll(STEP_ID_TOKEN, id)
  const context = lines(body.text).map(one => `  ${withId(one).trim()}`)
  let item = said(ordered({
    head: new Map([['Id', id], ['Kind', 'step'], ['Title', title], ['State', 'new'], ['Activity', names[index]], ...(goal === '' ? [] : [['Goal', goal]]), ['Since', stamp(w.now)], ...(of === '' ? [] : [['Fix of', of]])]),
    sections: new Map(context.length === 0 ? [] : [['Context', context]]),
    problem: null,
  }), w, of === '' ? 'made' : `made, the next try of ${of}`)
  // B856: a step made with a picture (not from a how, whose block holds its own) keeps it as its Picture, shown in its window.
  const picture = body.what === undefined ? line(body.picture, ROUND_LIMITS.picture) : ''
  if (picture !== '') item.sections.set('Picture', [withId(picture)])
  if (priority.fix) item = ordered(markedFix(item, w))
  if (standard !== null) item.sections.set('Standard', [standard.line])
  if (model !== null) item.sections.set('Model', [model.line])
  if (effort !== null) item.sections.set('Effort', [effort.line])
  if (fromHow !== null) {
    const ready = copy(item)
    for (const [name, value] of fromHow.sections) ready.sections.set(name, value)
    ready.sections.set('Context', withMark(item))
    put(ready, 'Refined', 'ready')
    const moved = move(ordered(said(ready, w, `refined is ready (from the how of ${goal})`)), 'refined', w.role, w)
    if (!moved.ok) return moved
    item = ordered(moved.item)
  }
  const wrote = await save(item, null, w)
  if (!wrote.ok) return wrote
  const activities = w.store.activities.map((one, place) => (place === index ? { ...one, steps: [...(one.steps ?? []), id] } : one))
  const listed = await writeActivities(w.dir, { preamble: w.store.preamble, activities }, w.fs, { expected: activitiesText })
  if (!listed.ok) {
    await removeItem(w.dir, id, w.fs)
    return refuse(409, `activities.json: ${listed.why}; try again.`)
  }
  return changed(item)
}

/**
 * B354: the call with its standard read: `standard` as given, else a line of `what` that starts with "Standard:" (a
 * chat whose work tool has no field "standard" yet writes it there), taken out of `what`.
 */
function withStandard(body) {
  if (body.standard !== undefined || body.what === undefined) return body
  // B1692: uncut, so the one call (`refine` with `what`) can refuse a line over 300 characters (cutsOf); `refined` cuts it as before.
  const all = lines(body.what, Infinity, { perEntry: true })
  const at = all.findIndex(one => /^(?:[-*]\s+)?Standard:\s*\S/i.test(one.trim()))
  if (at < 0) return body
  return { ...body, standard: all[at].trim().replace(/^(?:[-*]\s+)?Standard:\s*/i, ''), what: all.filter((one, index) => index !== at) }
}

/** Fix first: who marks a step as a fix for the worker board (`priority: 'fix'` on new and queue). Signals change 6: and the Supervisor, an incident's fix. */
const FIX_ROLES = ['main', 'advisor', 'person', 'supervisor']

/** Fix first: the call's `priority`: `{ ok, fix }`, or a refusal (another value; a chat that may not mark it). */
function priorityOf(body, w) {
  const value = line(body.priority, 20).toLowerCase()
  if (value === '') return { ok: true, fix: false }
  if (value !== 'fix') return refuse(400, '"priority" is fix, or left out.')
  if (!FIX_ROLES.includes(w.role)) return refuse(403, 'Only the main chat, the partner, the Supervisor or the person marks a step as a board fix.')
  return { ok: true, fix: true }
}

/** Fix first: the step marked as a board fix, with its History line; as it was when it is one already. */
const markedFix = (item, w) => (isFix(item) ? item : said(put(item, 'Priority', 'fix'), w, 'marked a board fix'))

/**
 * Redesign Part 2 (2026-10-25): Main's queue, requeue and unqueue are gone: the board hands out every task (the ready
 * list, work/handOut.mjs), and the person pins a task to a worker on the board (`pin`).
 */
const gone = action => async () => refuse(410, `"${action}" is gone: the board hands out all tasks (redesign Part 2); the person pins a task on the board.`)
const queue = gone('queue')
const requeue = gone('requeue')
const unqueue = gone('unqueue')

/** B424: why no task goes to the partner's helper. */
const helperNoTask = name => `${name} is the partner's helper: no task goes to it. The partner hands it the next refine or result check.`

/**
 * Redesign Part 2: the person pins a new or refined task to a worker of the list (`for`), or unpins it (`for` ''); the
 * board gives a pinned task to that worker only. The board unpins a task whose chat is gone (the supervisor). Not once
 * it is given or further: the pin is for the hand-out.
 */
async function pin(body, w) {
  const found = await load(body.id, w, { kind: ['step'] })
  if (!found.ok) return found
  const id = valueOf(found.item, 'Id')
  const state = stateOf(found.item)
  if (!['new', 'refined'].includes(state)) return refuse(409, `${id} is ${state}: only a new or refined task is pinned.`)
  const wanted = line(body.for, 80)
  const was = valueOf(found.item, 'Pinned')
  if (wanted === '') {
    if (was === null) return { ok: true, result: { id, text: `${id} is pinned to nobody.`, changed: false } }
    const next = ordered(said(put(copy(found.item), 'Pinned', null), w, 'unpinned'))
    const done = await save(next, found.text, w)
    return done.ok ? changed(next) : done
  }
  const named = chatName(wanted, w)
  const chat = named.name
  const role = w.roleOf?.(chat) ?? null
  if (role === 'helper') return refuse(409, helperNoTask(chat))
  if (role !== 'worker') return refuse(409, `${chat} is no worker of the list: a task is pinned to a worker.`)
  // B1619: never to a worker that leaves after its last step; nor while the marks can't be read.
  if ((w.store.leaving?.broken ?? null) !== null) return refuse(409, `${w.store.leaving.broken}: mend it first; nothing was pinned.`)
  const leaving = markOf(w.store.leaving, chat, w.prefix)
  if (leaving !== null) return refuse(409, `${chat} ${leavesWords(leaving)}: no task is pinned to it.`)
  // T9.1.1: a Quality Assurance task is never pinned to a chat that built the step it checks (or a fix of it): the give would refuse it.
  if (isQaTask(found.item) && barredFrom(found.item, w.store.items).some(name => plain(name, w.prefix) === plain(chat, w.prefix))) {
    return refuse(409, `${id} is a Quality Assurance task: ${chat} built ${valueOf(found.item, 'Checks')} (or a fix of it), so it is not pinned to ${chat}.`)
  }
  if (was !== null && plain(was, w.prefix) === plain(chat, w.prefix)) return { ok: true, result: { id, text: `${id} is pinned to ${was} already.`, changed: false } }
  const next = ordered(said(put(copy(found.item), 'Pinned', chat), w, `pinned to ${chat}`))
  const done = await save(next, found.text, w)
  return done.ok ? changed(next) : done
}

/**
 * The Backlog tab's blocks (2026-10-25): the person adds a refined task to the shared queue ("Add to queue"), for no
 * worker in particular: `Queued by: person, <stamp to the second>`, History "added to the queue". The ready list
 * (handOut.mjs `readyList`) then hands it out after the focus goal's tasks, in the order added, to the first free worker.
 * Only a refined task; once added, again changes nothing.
 */
async function addToQueue(body, w) {
  const found = await load(body.id, w, { kind: ['step'] })
  if (!found.ok) return found
  const id = valueOf(found.item, 'Id')
  const state = stateOf(found.item)
  if (state !== 'refined') return refuse(409, `${id} is ${state}: only a refined task is added to the queue.`)
  if (valueOf(found.item, 'Queued by') !== null) return { ok: true, result: { id, text: `${id} is in the queue already.`, changed: false } }
  const next = ordered(said(put(copy(found.item), 'Queued by', `person, ${toSecond(w.now)}`), w, 'added to the queue'))
  const done = await save(next, found.text, w)
  return done.ok ? changed(next, `${id}: added to the queue.`) : done
}

/**
 * The Backlog tab's blocks: the person's "Remove" takes their own placement off a new or refined task: their add to the
 * queue (`Queued by`) and their pin (`Pinned`), with one History line. A task of the focus goal or a fix stays on the
 * list by itself; any other waits for the person's choice again. Nothing of theirs on it: nothing changes. Not once it
 * is given or further: the queue is for the hand-out.
 */
async function removeFromQueue(body, w) {
  const found = await load(body.id, w, { kind: ['step'] })
  if (!found.ok) return found
  const id = valueOf(found.item, 'Id')
  const state = stateOf(found.item)
  if (!['new', 'refined'].includes(state)) return refuse(409, `${id} is ${state}: only a new or refined task leaves the queue.`)
  const added = valueOf(found.item, 'Queued by')
  const pinned = valueOf(found.item, 'Pinned')
  if (added === null && pinned === null) return { ok: true, result: { id, text: `${id} is not in the queue by you.`, changed: false } }
  const what = added === null ? `unpinned from ${pinned}` : pinned === null ? 'removed from the queue' : `removed from the queue and unpinned from ${pinned}`
  const next = ordered(said(put(put(copy(found.item), 'Queued by', null), 'Pinned', null), w, what))
  const done = await save(next, found.text, w)
  return done.ok ? changed(next, `${id}: ${what}.`) : done
}

/** An instruction is closed, and what came of it is said. */
async function close(body, w) {
  const found = await load(body.id, w, { kind: ['instruction'] })
  if (!found.ok) return found
  const as = line(body.as, 300)
  if (as === '') return refuse(400, 'Say what came of it in "as" ("made step B300").')
  if (stateOf(found.item) === 'closed') return refuse(409, `${valueOf(found.item, 'Id')} is closed already.`)
  const item = said(put(put(copy(found.item), 'State', 'closed'), 'Closed as', as), w, `closed: ${as}`)
  const done = await save(ordered(item), found.text, w)
  return done.ok ? changed(ordered(item), undefined, { open: openOf(valueOf(item, 'Chat'), w, [item]) }) : done
}

/** B298: a chat's open instructions, oldest first: `[{ id, turns, text }]`; `fresh` are items changed just now. */
function openOf(chat, w, fresh = []) {
  const items = new Map(w.store.items)
  for (const one of fresh) items.set(valueOf(one, 'Id'), one)
  return [...items.values()]
    .filter(one => kindOf(one) === 'instruction' && stateOf(one) === 'open' && plain(valueOf(one, 'Chat'), w.prefix) === plain(chat, w.prefix))
    .sort((a, b) => byId(valueOf(a, 'Id'), valueOf(b, 'Id')))
    .map(one => ({ id: valueOf(one, 'Id'), turns: Number(valueOf(one, 'Missed') ?? 0), text: valueOf(one, 'Text') ?? '' }))
}

/** The chat an action is about: the chat that asks, or the one the person or the board names. */
const chatOf = (body, w) => (w.role === 'person' || w.role === 'server' ? line(body.chat, 80) : w.who)

/**
 * B298: the person's words to a chat, filed the moment they arrive: an instruction `I<n>`, open until the chat closes
 * it. The Workers mod files what the person types in the chat's own box (Via: chat); the board files a line typed on
 * it (Via: board), as the person.
 */
async function instruction(body, w) {
  const chat = chatOf(body, w)
  if (chat === '') return refuse(400, 'Name the chat.')
  // B1704: only the board's own calls (as the person or the server) may reserve an id, or file under the one they reserved
  // (then the chat was checked when the id was reserved). From a chat, `reserve` and `id` do nothing.
  const isBoards = w.role === 'person' || w.role === 'server'
  const given = isBoards && /^I\d+$/.test(String(body.id ?? '')) ? body.id : null
  if (given === null && w.who !== chat && (w.roleOf?.(chat) ?? null) === null) return refuse(404, `${chat} is no chat of the list.`)
  const typed = lines(body.text, Infinity).join('\n')
  const text = lines(withoutAppBlocks(typed))
  if (text.length === 0) return refuse(400, typed.trim() !== '' ? 'Only the app\'s own notes: no words of the person\'s to file.' : 'Say it in "text".')
  // A reserved id files nothing: the line's word is written first, and its instruction is filed under this id once that word is on file.
  if (isBoards && body.reserve === true) return { ok: true, result: { id: await nextId(w.dir, 'I', w.fs), changed: false } }
  // Filed under a reserved id once: when that item is there already (a look beside this one, or the chat closed it), nothing changes.
  if (given !== null && (await readItemFile(w.dir, given, w.fs)) !== null) return { ok: true, result: { id: given, again: true, changed: false } }
  const id = given ?? await nextId(w.dir, 'I', w.fs)
  // The word's own time, so a turn that starts between the word and its filing still counts it right.
  const filedAt = given !== null && Number.isFinite(body.at) ? body.at : w.now
  const item = said({
    head: new Map([['Id', id], ['Kind', 'instruction'], ['Chat', chat], ['State', 'open'], ['Since', toSecond(filedAt)], ['Filed', String(filedAt)], ['Via', w.role === 'person' ? 'board' : 'chat'], ['Text', line(text.join(' '), LINE_CHARS)]]),
    sections: new Map([['Text', text]]),
    problem: null,
  }, w, 'filed')
  const done = await save(item, null, w)
  if (!done.ok) return done
  return changed(item, `Recorded as ${id}; close it with work close ${id} --as "what came of it" once it is done.`, { open: openOf(chat, w, [item]) })
}

/**
 * The person, 2026-10-28 ("1. yes built"): an instruction that started a turn in which its chat made a step (`work new`)
 * is closed by the board, "became step B<n>": the request lives on as that step, so none is lost. It was filed within
 * this long before the turn started (the prompt that started it), or a moment after.
 */
export const TURN_START_MS = 60_000
const STARTED_LATE_MS = 10_000
const MADE = /^- (\d{4}-\d\d-\d\d \d\d:\d\d) (.+?): made$/

/** The steps `chat` made from `since` on (to the minute, as History keeps it), by their first History line. */
export function stepsMadeSince(items, chat, since, prefix = '') {
  const minute = since - (since % 60_000)
  return [...items.values()].filter(one => kindOf(one) === 'step').filter(one => {
    const made = MADE.exec((one.sections.get('History') ?? [])[0] ?? '')
    // B1682: the line has the chat's name as `writerName` writes it.
    return made !== null && [plain(chat, prefix), plain(writerName(bare(chat, prefix)))].includes(plain(made[2], prefix)) && sinceMs(made[1]) >= minute
  }).map(one => valueOf(one, 'Id')).sort(byId)
}

/**
 * B298: a turn of the chat ended (the Workers mod says so, with `since`, when that turn started): every instruction of
 * the chat filed before then and still open is missed once more (`Missed`, a History line). Only the instruction that
 * started this turn is closed, and only when the chat made a step in it (`TURN_START_MS`).
 */
async function turnEnded(body, w) {
  const chat = chatOf(body, w)
  if (chat === '') return refuse(400, 'Name the chat.')
  const since = Number(body.since)
  if (body.since === undefined || body.since === null || !Number.isFinite(since)) return refuse(400, '"since" is when the turn started.')
  const mine = [...w.store.items.values()].filter(one => kindOf(one) === 'instruction' && stateOf(one) === 'open'
    && plain(valueOf(one, 'Chat'), w.prefix) === plain(chat, w.prefix))
    .sort((a, b) => byId(valueOf(a, 'Id'), valueOf(b, 'Id')))
  const made = stepsMadeSince(w.store.items, chat, since, w.prefix)
  const starting = made.length === 0 ? [] : mine.filter(one => filedMs(one) >= since - TURN_START_MS && filedMs(one) <= since + STARTED_LATE_MS)
  const closed = []
  const fresh = []
  for (const one of starting) {
    const found = await load(valueOf(one, 'Id'), w, { kind: ['instruction'] })
    if (!found.ok || stateOf(found.item) !== 'open') continue
    const as = `became step ${made.join(', ')}`
    const item = ordered(appendHistory(put(put(copy(found.item), 'State', 'closed'), 'Closed as', as), 'server', `closed: ${as}`, w.now))
    const done = await save(item, found.text, w)
    if (!done.ok) continue
    closed.push(`${valueOf(item, 'Id')} (${as})`)
    fresh.push(item)
  }
  const due = mine.filter(one => filedMs(one) <= since && !starting.includes(one))
  const missed = []
  for (const one of due) {
    const found = await load(valueOf(one, 'Id'), w, { kind: ['instruction'] })
    if (!found.ok || stateOf(found.item) !== 'open') continue
    const count = Number(valueOf(found.item, 'Missed') ?? 0) + 1
    const item = ordered(appendHistory(put(copy(found.item), 'Missed', String(count)), 'server', `missed: a turn of ${chat} ended without closing it`, w.now))
    const done = await save(item, found.text, w)
    if (!done.ok) continue
    missed.push(valueOf(item, 'Id'))
    fresh.push(item)
  }
  const open = openOf(chat, w, fresh)
  // B317: the items of the "For you" block the chat's answer ended with, that it filed no ask for: filed now.
  // The review: the supervisor's chat asks the person nothing: a "For you" block of its answer is not filed.
  // B417: the mod sends the answer's tail (`forYouText`) and the board reads the block, with the one grammar
  // (forYouGrammar.mjs); a mod from before sends the items it read itself (`forYou`), taken as they are.
  const block = typeof body.forYouText === 'string' ? forYouAsks(body.forYouText) : Array.isArray(body.forYou) ? { items: body.forYou.slice(0, 9), total: body.forYou.length } : null
  const fromBlock = block === null || w.role === 'person' || w.role === 'server' || w.role === 'supervisor' ? undefined : await askForYou(block, since, w)
  const asked = fromBlock?.asked
  const filedLine = asked === undefined || asked.length === 0 ? '' : ` Filed from your "For you" block: ${asked.join(', ')}; close one the person answers in the chat with work answered-in-chat.`
  // B474, the review: an item left out as asked already is named, so a chat whose new question looked alike can file it.
  const leftLine = (fromBlock?.left.length ?? 0) === 0 ? '' : ` Not filed from your "For you" block, as asked already: ${fromBlock.left.join('; ')}. If one is a new question, file it with work ask.`
  const keptLine = (fromBlock?.kept.length ?? 0) === 0 ? '' : ` Not filed for the person, as you check that step: ${fromBlock.kept.join('; ')}. Put each in work checked as "ask: ...".`
  const closedLine = closed.length === 0 ? '' : `Closed by the board: ${closed.join(', ')}. `
  const text = `${closedLine}${missed.length === 0 ? 'No instruction was left open.' : `Left open: ${missed.join(', ')}. Close each with work close <id> --as "what came of it", or say why it stays open.`}${filedLine}${leftLine}${keptLine}`
  // The review of B300: with `pull`, the same call answers the chat's pull (one call at a turn's end).
  const pulled = body.pull === true ? (({ changed: _, ...rest }) => rest)(pull(body, { ...w, who: chat }).result) : undefined
  // Pause and resume (spec 2026-10-18): the same call answers the pause state, so the mod needs no call of its own.
  const { text: _words, ...pause } = await pauseStateOf({ ...w, who: chat })
  // Clear after each step: the chat's role as the board knows it (the Workers mod clears a worker only, and compacts the
  // main chat and the partners at rest), and how many items of its "For you" block the board could not file.
  const role = w.roleOf?.(chat) ?? null
  return { ok: true, result: { text, missed, ...(closed.length === 0 ? {} : { closed }), open, changed: missed.length > 0 || closed.length > 0 || (asked?.length ?? 0) > 0 || (fromBlock?.kept.length ?? 0) > 0, ...(asked === undefined ? {} : { asked }), ...((fromBlock?.left.length ?? 0) === 0 ? {} : { left: fromBlock.left }), ...((fromBlock?.unfiled ?? 0) === 0 ? {} : { unfiled: fromBlock.unfiled }), ...(fromBlock === undefined ? {} : { asks: fromBlock.asks }), ...((fromBlock?.kept.length ?? 0) === 0 ? {} : { kept: fromBlock.kept }), ...(pulled === undefined ? {} : { pull: pulled }), pause, ...(role === null ? {} : { role }) } }
}

const ASK_REF = /^Q\d+$/
/**
 * B362: whether an item's lines name an open ask of the chat's own by its id, anywhere in them, as a word of its own.
 * The review: only its own, so a new question that names another chat's ask for context is still filed.
 */
const namesOpenAsk = (text, w) => text.some(words => askIdsIn(words).some(id => {
  const named = w.store.items.get(id)
  return named !== undefined && kindOf(named) === 'ask' && stateOf(named) === 'open' && isOwner(named, w.who, w.prefix)
}))

/**
 * B317: the items of the "For you" block a chat's answer ended with (the Workers mod reads them, hooks/foryou.ts:
 * `{ kind, text, options, advice, pictures, play, ref }`), filed as asks of that chat `Via: chat`, not blocking,
 * under the one step it holds in progress (none, or more than one: the ask stands alone, as the form's do). An item
 * is left out when it names an ask of the store (`ref`, the work tool's "(Q4, ...)"), or asks what an ask of the chat
 * filed since the turn began (`since`), or one still open, asks already. B474: `{ asked, left }`, the ids filed in
 * order and the items left out as asked already in other words (`forYouRepeat`), each its start and why.
 */
async function askForYou({ items: read, total }, since, w) {
  const items = read.filter(one => one !== null && typeof one === 'object' && !Array.isArray(one)).slice(0, 9)
  const all = [...w.store.items.values()]
  // Warnings (2026-10-19): an ask's time to the millisecond (`Filed`; an older one at the end of its minute).
  // B480: an ask withdrawn unanswered asked nothing, also in the same words.
  const known = all.filter(one => kindOf(one) === 'ask' && isOwner(one, w.who, w.prefix) && (stateOf(one) === 'open' || askFiledMs(one) >= since) && !isWithdrawn(one) && !isHeld(one))
    .map(one => askKey(askWordsOf(one)))
  // B474: the asks an item may repeat in other words: the chat's own filed this turn, its own still open, and the other
  // chats' open ones (Q193 before Q197). B480: a withdrawn ask was never answered, so asking it again is a new question
  // (Q83 then Q85, Q134 then Q135, Q264 then Q274).
  const asks = all.filter(one => kindOf(one) === 'ask')
  const repeats = {
    turn: asks.filter(one => isOwner(one, w.who, w.prefix) && askFiledMs(one) >= since && !isWithdrawn(one)).map(repeatFactsOf),
    own: asks.filter(one => isOwner(one, w.who, w.prefix) && stateOf(one) === 'open' && !isHeld(one)).map(repeatFactsOf),
    others: asks.filter(one => !isOwner(one, w.who, w.prefix) && stateOf(one) === 'open' && !isHeld(one)).map(repeatFactsOf),
  }
  const asked = []
  const left = []
  const kept = []
  // Clear after each step: items past the nine the board files stay the chat's questions only: they count as unfiled.
  let unfiled = Math.max(0, total - items.length)
  for (const one of items) {
    if (typeof one.ref === 'string' && ASK_REF.test(one.ref) && w.store.items.has(one.ref)) continue
    const kind = one.kind ?? 'decide'
    const text = lines(one.text)
    if (!ASK_KINDS.includes(kind) || text.length === 0) continue
    // B362: an item in the chat's own words that names an open ask of its own by its id ("(Q128, under B356)",
    // "Q128: ...") asks that question again: nothing new.
    if (namesOpenAsk(text, w)) continue
    const key = askKey(text[0])
    if (key === '' || known.some(other => sameAsk(other, key))) continue
    // B474: in other words, or pointing to it; the chat is told which and why (the review).
    const repeat = forYouRepeat({ text, kind }, repeats)
    if (repeat !== null) {
      left.push(`"${line(text[0], 100).trimEnd()}" ${repeat}`)
      continue
    }
    const fields = { kind, text, options: one.options, advice: one.advice, pictures: one.pictures, play: one.play, via: 'chat', blocking: false }
    // Your words (2026-10-30): the step the item's words name, else the chat's card step, else the one step it holds, also
    // one in review (Q520 stood under none while B497 was).
    const of = stepOfAskBy(w, text)
    // Under the step when the board takes it there, else on its own.
    let made = of === null ? await ask(fields, w, { alone: true }) : await ask({ ...fields, of }, w)
    // Your words: what the person answered on the step already is not filed again; the chat is told their answer.
    if (!made.ok && made.answeredBefore !== undefined) {
      left.push(`"${line(text[0], 100).trimEnd()}" the person answered on ${of} already (${made.answeredBefore.at}${made.answeredBefore.ask === null ? '' : `, ${made.answeredBefore.ask}`}): "${line(made.answeredBefore.answer, 300)}"`)
      continue
    }
    // A look the recap keeps without its form is refused with the form to copy: told to the chat, never filed alone instead.
    if (!made.ok && made.lookForm === true) {
      left.push(`"${line(text[0], 100).trimEnd()}" was refused: ${made.why}`)
      unfiled += 1
      continue
    }
    if (!made.ok && of !== null) made = await ask(fields, w, { alone: true })
    // Clear after each step: an item the board could not file stays the chat's question only: the Workers mod then
    // does not clear the chat.
    if (!made.ok) {
      unfiled += 1
      continue
    }
    // One question per task: an item a quality check keeps as an ask: point, or one that joined another chat's open ask.
    if (made.result.kept !== undefined) {
      kept.push(`"${line(text[0], 100).trimEnd()}" under ${made.result.step}: kept as an ask: point of your check ${made.result.kept}`)
      known.push(key)
      continue
    }
    if (made.result.merged !== undefined) {
      if (!asked.includes(made.result.merged)) asked.push(made.result.merged)
      known.push(key)
      continue
    }
    asked.push(made.result.id)
    known.push(key)
    // The review: two items of one block are one question only when as alike as an open ask.
    repeats.own.push({ id: made.result.id, words: text.join(' '), of })
  }
  return { asked, left, unfiled, kept, asks: items.filter(one => one.kind !== 'do').length }
}

/**
 * B685: an incident that is a false alarm or was handled already is closed (`work drop X<n>` with why): State closed, Since
 * now, the why and who in its History. Only one open, came back or with the supervisor (or, from before signals change 6, with
 * the advisor); one being fixed or fixed has its fix step to answer for it. Signals change 6 (B915, Addendum 7): the Supervisor
 * closes it, not the partner (one owner per alarm; the Advisor is refused).
 */
async function closeIncident(body, w, { person = false } = {}) {
  // B775: the person closes one too, from the obsolete check's ticks (`obsoleteClose`); `drop` is the Supervisor's.
  if (w.role !== 'supervisor' && !(person && w.role === 'person')) return refuse(403, 'Only the Supervisor closes an incident.')
  const found = await load(body.id, w, { kind: ['incident'] })
  if (!found.ok) return found
  const id = valueOf(found.item, 'Id')
  const why = line(body.why, 300)
  if (why === '') return refuse(400, 'Say why in "why".')
  const state = stateOf(found.item)
  if (!['open', 'came back', 'with the supervisor', 'with the advisor'].includes(state)) {
    return refuse(409, state === 'closed' ? `${id} is closed already.` : `${id} is ${state === 'fix' ? `being fixed by ${valueOf(found.item, 'Fix') ?? 'its fix step'}` : state}: its fix step answers for it, not a close.`)
  }
  const next = ordered(said(put(put(copy(found.item), 'State', 'closed'), 'Since', stamp(w.now)), w, `closed: ${why}`))
  const done = await save(next, found.text, w)
  return done.ok ? changed(next, `${id}: closed: ${why}`) : done
}

/**
 * B775: the person's click on "Find obsolete items": the open items Needs your attention holds, each with the evidence the
 * board gathers (`w.obsoleteEvidence(items)`, the server's git and chat facts), are written as a check waiting for the
 * Advisor's verdicts (`obsolete-check.json`). One check at a time; one the Advisor did not answer in 15 minutes is late and
 * may be asked again. The server then types the word to the Advisor (`result.obsoleteCheck`, not `check`: that field starts the board's check of a reported step); nothing is closed here.
 * `by: 'autopilot'` (2026-11-02, the switch-on of Autopilot): kept in the record, and the check judges only the asks that stand
 * for the person (no Route, or Route person; the board's routes are its own answer) and the open incidents; never a refine
 * question (Autopilot answers those itself, and a close would tick their step done). It never replaces a check the person
 * started: one still checking (late or not), or answered with items left in it, stays theirs.
 */
async function obsoleteCheck(body, w) {
  const file = await readObsoleteFile(w.dir, w.fs)
  if (file.record?.state === 'checking' && !isLate(file.record, w.now)) return refuse(409, 'The Advisor is checking already: one check at a time.')
  const by = body.by === 'autopilot' ? 'autopilot' : null
  if (by === 'autopilot' && file.record !== null && file.record.by !== 'autopilot' && (file.record.state === 'checking' || file.record.items.length > 0)) return refuse(409, 'The person\'s own check is open: Autopilot starts none beside it.')
  const open = openItemsOf(w.store.items).filter(one => by === null || (one.kind !== 'refine' && [null, 'person'].includes(valueOf(w.store.items.get(one.id), 'Route'))))
  if (open.length === 0) return { ok: true, result: { text: 'Nothing is open: nothing to check.', none: true, changed: false } }
  const evidence = await Promise.resolve(w.obsoleteEvidence?.(open, w.store.items)).catch(() => null)
  const record = {
    state: 'checking', at: w.now, answeredAt: null, verdicts: {}, last: null, ...(by === null ? {} : { by }),
    items: open.map(one => ({ id: one.id, kind: one.kind, title: one.title, of: one.of, owner: one.owner, at: Number.isFinite(one.at) ? one.at : null, evidence: evidence?.get(one.id) ?? [] })),
  }
  const done = await writeObsoleteFile(w.dir, record, w.fs, { expected: file.text })
  if (!done.ok) return refuse(409, `${done.why}; try again.`)
  return { ok: true, result: { text: `The Advisor is checking ${open.length} open item${open.length === 1 ? '' : 's'}.`, changed: true, obsoleteCheck: { ids: open.map(one => one.id), at: w.now } } }
}

/**
 * B775: the Advisor's verdicts of the check (`points`: "obsolete|unsure|open: <id> · <why> · <evidence>", one line per item),
 * kept once. Without `points` it reads: the items with their evidence. A line for an id the check does not hold refuses the
 * whole answer; an item that is not open any more is left out. The person, 2026-10-31 ("i asked it to remove items from my
 * needs attention if it considers it obsolete otherwise to leave it"): the obsolete ones close at once, as the person's
 * close would (`closeFromCheck`); unsure and open ones stay, listed with their verdict. The check the switch-on of Autopilot started
 * (`by: 'autopilot'`) also keeps each id it closed for the Undo (`autopilot-cleared.json`, how "closed", the Advisor's why).
 */
async function obsolete(body, w) {
  const file = await readObsoleteFile(w.dir, w.fs)
  const record = file.record
  if (record?.state !== 'checking') return refuse(409, record === null ? 'No check was asked: nothing to judge.' : 'The last check is answered already: the person starts the next.')
  const given = Array.isArray(body.points) ? body.points : typeof body.points === 'string' ? body.points.split('\n') : []
  if (given.every(one => typeof one !== 'string' || one.trim() === '')) return { ok: true, result: { text: checkWords(record), changed: false } }
  const parsed = obsoletePointsOf(given)
  if (parsed.bad !== null) return refuse(400, `"${parsed.bad}" is no line of the form obsolete|unsure|open: <id> · <why> · <evidence>.`)
  const asked = new Set(record.items.map(one => one.id))
  const unknown = Object.keys(parsed.verdicts).filter(id => !asked.has(id))
  if (unknown.length > 0) return refuse(400, `${unknown.join(', ')} ${unknown.length === 1 ? 'is' : 'are'} not in this check (it holds ${[...asked].join(', ')}): nothing was recorded.`)
  const open = new Set(openItemsOf(w.store.items).map(one => one.id))
  const items = record.items.filter(one => open.has(one.id))
  const verdicts = Object.fromEntries(Object.entries(parsed.verdicts).filter(([id]) => open.has(id)))
  const answered = { ...record, state: 'done', answeredAt: w.now, items, verdicts }
  const done = await writeObsoleteFile(w.dir, answered, w.fs, { expected: file.text })
  if (!done.ok) return refuse(409, `${done.why}; try again.`)
  const count = which => Object.values(verdicts).filter(one => one.verdict === which).length
  // The person's standing word does the close: as theirs (the role), written in the partner's name (who).
  const gone = await closeFromCheck(Object.keys(verdicts).filter(id => verdicts[id].verdict === 'obsolete'), answered, { ...w, role: 'person' })
  let keptWhy = ''
  if (answered.by === 'autopilot' && gone.closed.length > 0) {
    const cleared = await readAutopilotClearedFile(w.dir, w.fs)
    const added = gone.closed.map(id => clearedItem(id, answered.items.find(one => one.id === id)?.title ?? id, 'closed', verdicts[id]?.why ?? ''))
    const saved = await writeAutopilotClearedFile(w.dir, addedCleared(cleared.record, added, w.now), w.fs, { expected: cleared.text })
    // The items are closed already: a record that could not be kept is told, not refused.
    if (!saved.ok) keptWhy = ` The list for Undo could not be updated: ${saved.why}.`
  }
  const closedWords = `closed ${gone.closed.length} obsolete${gone.failed.length === 0 ? '' : `; not closed: ${gone.failed.map(one => `${one.id} (${one.why})`).join('; ')}`}`
  return { ok: true, result: { text: `Recorded ${Object.keys(verdicts).length} verdicts: ${count('obsolete')} obsolete, ${count('unsure')} unsure, ${count('open')} open; ${closedWords}. Unsure and open ones stay for the person.${keptWhy}`, closed: gone.closed, failed: gone.failed, changed: true } }
}

/**
 * B775: closes the given ids of an answered check (`record`), each as the person would (`closeObsolete`), and writes the
 * check without the closed ones (`last`: when, how many). `{ closed, failed, saved }`.
 */
async function closeFromCheck(ids, record, w) {
  const closed = []
  const failed = []
  for (const id of ids) {
    w.store = { ok: true, dir: w.dir, ...(await readStore(w.dir, w.fs)) }
    const why = line(`obsolete: ${record.verdicts[id]?.why ?? 'the check found it obsolete'}`, 300)
    const done = await closeObsolete(id, why, w)
    if (done.ok) closed.push(id)
    else failed.push({ id, why: done.why })
  }
  const gone = new Set(closed)
  const left = { ...record, items: record.items.filter(one => !gone.has(one.id)), verdicts: Object.fromEntries(Object.entries(record.verdicts).filter(([id]) => !gone.has(id))), last: { at: w.now, closed: closed.length } }
  const saved = await writeObsoleteFile(w.dir, left, w.fs)
  return { closed, failed, saved }
}

/**
 * B775: the person's "Close the ticked": each id they kept ticked, and only those, closed as the person would. A refine
 * question: its step done (a tick) while no chat holds it, and the question withdrawn; any other ask: withdrawn with the why
 * (its chat is not woken; a step waiting on it goes on); an incident: closed with the why. An id the check does not hold
 * refuses the whole call. `closed` and `failed` (`{ id, why }`) are answered; the closed ones leave the check.
 */
async function obsoleteClose(body, w) {
  const ids = [...new Set((Array.isArray(body.ids) ? body.ids : []).map(one => line(one, 20)).filter(one => one !== ''))]
  if (ids.length === 0) return refuse(400, 'Tick at least one item to close.')
  const file = await readObsoleteFile(w.dir, w.fs)
  const record = file.record
  if (record?.state !== 'done') return refuse(409, 'There is no answered check to close from.')
  const listed = new Set(record.items.map(one => one.id))
  const unknown = ids.filter(id => !listed.has(id))
  if (unknown.length > 0) return refuse(400, `${unknown.join(', ')}: not in the check; nothing was closed.`)
  const { closed, failed, saved } = await closeFromCheck(ids, record, w)
  const text = `Closed ${closed.length}${closed.length === 0 ? '' : `: ${closed.join(', ')}`}${failed.length === 0 ? '' : `; not closed: ${failed.map(one => `${one.id} (${one.why})`).join('; ')}`}.`
  return { ok: true, result: { text: saved.ok ? text : `${text} The check list could not be updated: ${saved.why}.`, closed, failed, changed: closed.length > 0 } }
}

/** B775: one ticked item closed (see `obsoleteClose`). */
async function closeObsolete(id, why, w) {
  const item = w.store.items.get(id)
  if (item === undefined) return refuse(404, `${id}: no such item in the store.`)
  if (kindOf(item) === 'incident') return closeIncident({ id, why }, w, { person: true })
  if (kindOf(item) !== 'ask') return refuse(409, `${id} is neither an ask nor an incident.`)
  if (stateOf(item) !== 'open') return refuse(409, `${id} is not open any more.`)
  const of = valueOf(item, 'Of')
  if (valueOf(item, 'Via') === 'refine' && of !== null && STEP_ID.test(of)) {
    const step = w.store.items.get(of)
    // Only a step no chat holds is ticked; one at work, in review, done or dropped keeps its state.
    if (step !== undefined && ['new', 'refined', 'queued'].includes(stateOf(step))) {
      const ticked = await tick({ id: of, line: `${id} was obsolete: closed from the obsolete check` }, w)
      if (!ticked.ok) return ticked
    }
  }
  return withdraw({ id, why }, w)
}

/**
 * Autopilot's Undo (2026-11-02; the person: "if autopilot is turned on, the outstanding, needing for attentions get reevaluated
 * and possible resolved if autopilot would answer them"): everything the switch-on cleared (`autopilot-cleared.json`) goes back
 * to the person with one click, once. An ask the Advisor closed (State withdrawn) is open again, `Route: person` with a line on its
 * card that says the person took it back (so the board never routes it again), its step told in one line; an incident it closed
 * is open again in the state it had before (`was`); an ask the switch-on moved into the recap goes back to the person. A blocking ask
 * comes back non-blocking: its step went on when it was closed, and the Undo moves no step. What is not as it was cleared stays as
 * it is (`skipped`, with why): a refine question whose step is done now, an item answered or gone since. Answers
 * `{ text, undone: [ids], skipped: [{ id, why }] }`; a second Undo is refused, and so is one a day or more after the last clear.
 */
async function autopilotUndo(body, w) {
  const file = await readAutopilotClearedFile(w.dir, w.fs)
  const record = file.record
  if (record === null || record.items.length === 0) return refuse(404, 'Autopilot cleared nothing: there is nothing to undo.')
  if (record.undoneAt !== null) return refuse(409, 'Undone already.')
  if (w.now - record.at >= SHOWN_MS) return refuse(409, 'Older than 24 h: nothing undone.')
  const undone = []
  const skipped = []
  for (const one of record.items) {
    const done = await undoCleared(one, w)
    if (done.ok) undone.push(one.id)
    else skipped.push({ id: one.id, why: done.why })
  }
  const text = undoWords(undone, skipped)
  const saved = await writeAutopilotClearedFile(w.dir, { ...record, undoneAt: w.now }, w.fs, { expected: file.text })
  if (!saved.ok) return refuse(409, `${text} The list could not be marked undone (${saved.why}): press Undo once more.`)
  return { ok: true, result: { text, undone, skipped, changed: true } }
}

/** Autopilot's Undo of one cleared item (`one`: `{ id, how }`): `{ ok: true }`, or `{ ok: false, why }` when it is not as it was cleared. */
async function undoCleared(one, w) {
  const found = await load(one.id, w)
  if (!found.ok) return { ok: false, why: found.status === 404 ? 'it is not in the store any more' : found.why }
  const id = valueOf(found.item, 'Id')
  const kind = kindOf(found.item)
  const state = stateOf(found.item)
  if (one.how === 'recap') {
    if (kind !== 'ask' || state !== 'open' || valueOf(found.item, 'Route') !== 'recap') return { ok: false, why: kind === 'ask' && state !== 'open' ? `it is ${state} now` : 'it does not wait in the recap any more' }
    const item = ordered(said(put(copy(found.item), 'Route', 'person'), w, UNDONE_WORDS))
    item.sections.set('Route', [UNDO_ROUTE_LINE])
    const done = await save(item, found.text, w)
    return done.ok ? { ok: true } : { ok: false, why: done.why }
  }
  // Signals change 6: the check holds no incident (the Supervisor judges them), so the Undo opens asks only.
  if (kind !== 'ask') return { ok: false, why: `${id} is no ask` }
  if (state !== 'withdrawn') return { ok: false, why: `it is ${state} now` }
  const of = valueOf(found.item, 'Of')
  const under = of !== null && STEP_ID.test(of) ? w.store.items.get(of) : undefined
  // A refine question closed because its step was ticked done: the step stays done, so the question has nothing to ask.
  if (valueOf(found.item, 'Via') === 'refine' && under !== undefined && stateOf(under) === 'done') return { ok: false, why: 'its step is done' }
  let item = put(put(put(copy(found.item), 'State', 'open'), 'Route', 'person'), 'Since', stamp(w.now))
  item.sections.set('Route', [UNDO_ROUTE_LINE])
  item = said(item, w, REOPENED_WORDS)
  // Its step went on when the ask was closed (the Undo moves no step): a blocking ask is blocking no more.
  if (valueOf(found.item, 'Blocking') === 'yes') item = said(put(item, 'Blocking', 'no'), w, NON_BLOCKING_WORDS)
  item = ordered(item)
  const done = await answerStep(w, item, found.text, under === undefined ? null : of, step => said(underStep(step, [`${id} reopened by the person's Undo`]), w, `${id} reopened`))
  return done.ok ? { ok: true } : { ok: false, why: done.why }
}

/** A step is dropped, and why. */
async function drop(body, w) {
  if (/^X\d+$/.test(line(body.id, 20))) return closeIncident(body, w)
  const found = await load(body.id, w, { kind: ['step'] })
  if (!found.ok) return found
  const why = line(body.why, 300)
  if (why === '') return refuse(400, 'Say why in "why".')
  // T9.1.1: the board drops its own Quality Assurance task when the step it checks left review (the flow lets the person and the
  // main chat drop a step): as the person would, its History naming the board.
  const moved = move(found.item, 'dropped', isQaTask(found.item) && w.role === 'server' ? 'person' : w.role, w)
  if (!moved.ok) return moved
  const item = underStep(moved.item, [`Dropped by ${w.who} on ${at(w.now)}: ${why}`])
  const done = await save(item, found.text, w)
  if (!done.ok) return done
  // Drop asks go to the person (2026-11-11): the main chat's own drop, with its why, is store bookkeeping and needs no ask; its
  // answer says where that ends (a drop of planned work is the person's: src/work/dropAsk.mjs).
  return w.role === 'main' ? changed(item, `${BOOKKEEPING_DROP_WORDS}\n\n${recordOf(item)}`) : changed(item)
}

/** The round number of a refine block's head, 0 when there is none. */
const roundOf = item => Number((item.sections.get('Refined') ?? [''])[0].match(/\bround\s+(\d+)/i)?.[1] ?? ((item.sections.get('Refined') ?? []).length > 0 ? 1 : 0))
/**
 * B518: the effort the goal guard sets (src/goalGuard.mjs): a step of a goal whose fundamental evaluation runs
 * (`w.evaluationOf(goal, step)` is 'running'; for a goal whose evaluation is of one part, only that part's steps), and the steps made from the how that ended it ('ended', only with `isFromHow`)
 * default to effort high when none is given. Null otherwise; `{ effort }` as parseEffort reads it. The person,
 * 2026-10-25: the evaluation no longer forces the model (Opus cost about $4.60 a step against $1.81 on Sonnet): a step
 * keeps the model it is given, as any step.
 */
function guardedDefaults(w, goal, isFromHow, stepId = '') {
  // B669: an evaluation of one part of the goal covers the steps of that part (and those no part claims) only.
  const state = goal === '' ? null : w.evaluationOf?.(goal, stepId, w.store?.items) ?? null
  if (state !== 'running' && !(state === 'ended' && isFromHow)) return null
  const why = state === 'running' ? `the goal guard: ${goal} is in its fundamental evaluation` : `the goal guard: ${goal}'s evaluation just ended with a new how`
  return { effort: parseEffort(`high: ${why}`) }
}

/**
 * B525: the guard lifts, it does not only fill in: an effort below high (given, or the step's earlier one) becomes the
 * guard's; high and anything above stay. `guarded` is guardedDefaults' answer, or null. 2026-10-25: the model is not
 * lifted: `liftModel` and `liftModelLine` return the model (or line) as given, so the call sites stay the same.
 */
const liftModel = (model, _guarded) => model ?? null
const liftEffort = (effort, guarded) => (guarded === null || guarded === undefined || (effort !== null && effort !== undefined && (!effort.ok || EFFORTS.indexOf(effort.level) >= EFFORTS.indexOf('high'))) ? effort ?? null : guarded.effort)
const liftModelLine = (line, _guarded) => line
const liftEffortLine = (line, guarded) => (line === null ? liftEffort(null, guarded)?.line ?? null : liftEffort(parseEffort(line), guarded)?.line ?? line)
/** B468: the effort a step was given, as the store keeps it ("medium · a board fix"), or null when it has none. */
const effortLineOf = item => {
  const effort = effortOf(item)
  return effort.isSet ? `${effort.level} · ${effort.why}` : null
}
/** Model per step: the model a step was given, as the store keeps it ("opus · a guard"), or null when it has none. */
const modelLineOf = item => {
  const model = modelOf(item)
  return model.isSet ? `${model.family} · ${model.why}` : null
}
/** The Context with the mark where the refine block stands: where it stood, else at the end. */
const withMark = item => {
  const context = item.sections.get('Context') ?? []
  return context.some(one => one.trim() === REFINED_MARK.trim()) ? context : [...context, REFINED_MARK]
}

/**
 * Focus 2: the ready refine block of a step made from an agreed how, by its sections; refused when it cannot be one.
 * B354: with its Standard line (`standard`) after the size. B468: and its Effort line (`effort`) after that; model per
 * step: its Model line (`model`) right before it.
 */
function howBlock(body, goal, w, standard = null, effort = null, model = null) {
  if (w.role !== 'advisor') return refuse(403, 'Only the partner makes a step refined at once, from the how the person agreed.')
  if (goal === '') return refuse(400, 'A step from the agreed how names its goal in "goal" (G17).')
  const summary = line(body.summary, ROUND_LIMITS.summary)
  if (summary === '') return refuse(400, 'Give the summary in "summary".')
  const what = lines(body.what, ROUND_LIMITS.what, { perEntry: true }).map(one => `- ${one.replace(/^[-*]\s+/, '').trim()}`)
  if (what.length === 0) return refuse(400, 'Say what we build in "what", one line per part.')
  const picture = line(body.picture, ROUND_LIMITS.picture)
  const size = line(body.size, ROUND_LIMITS.size).replace(/^about\s+/i, '')
  const unsized = sizeProblem(size)
  if (unsized !== null) return refuse(400, unsized)
  const block = [
    `Refined (${stamp(w.now)}; ready; ${HOW_MARK} ${goal} by ${w.who}):`,
    `Summary: ${summary}`,
    ...(picture === '' ? [] : [`Picture: ${picture}`]),
    `Part of: ${goal}`,
    ...(size === '' ? [] : [`Size: about ${size}`]),
    ...(standard === null ? [] : [`Standard: ${standard}`]),
    ...(model === null ? [] : [`Model: ${model}`]),
    ...(effort === null ? [] : [`Effort: ${effort}`]),
    'What we build:',
    ...what,
  ].map(one => `  ${one}`)
  return { ok: true, sections: [['Summary', [summary]], ...(picture === '' ? [] : [['Picture', [picture]]]), ['What we build', what], ['Refined', block]] }
}

/** B1629: the states of a step its worker reported, until it is done: in review, and in the go-live line (a flow may have none). */
const REPORTED_STATES = ['review', 'in line']

/**
 * B1629 (B1582 and B1567, closed unchecked while a refine changed one point of each): a reported step is not refined: its result
 * check reads the points it was built and reported to. The refusal (409) says what to do instead, with the worker that checks
 * the step by name; null for any other step. First in `refine` and `refined`, so nothing is written: no ask made or withdrawn.
 * The person's own answers (`refineText`, the refine's asks, Autopilot's advice) go on as before.
 */
function refineRefused(item, w) {
  if (!REPORTED_STATES.includes(stateOf(item))) return null
  const id = valueOf(item, 'Id')
  return refuse(409, `${id} is ${stateOf(item) === 'review' ? 'in review' : stateOf(item)}: a reported step is not refined, because its result check reads the points it was built to. Nothing changed. Write the change in a work note of ${id} (work note, to main, of ${id}), with two lines for each point: "Changes point: <its first words>" and "Now: <what counts instead>". Then tell ${checkerWords(item, w)}.${stateOf(item) === 'in line' ? ' If the line gives it back, call refined then.' : ''}`)
}

/**
 * B1629: whom a change of a reported step is told: the worker that holds its check task. A step that waits for its fix
 * (`reviewWaitOf`) gets no check task of its own (B1567, with B1620 checking its fix B1582): the one at its last open fix, the
 * holder of that fix's check task or else its builder.
 */
function checkerWords(item, w) {
  const wait = reviewWaitOf(item, w.store.items)
  const at = wait?.kind === 'fix' ? wait.end : valueOf(item, 'Id')
  const whose = wait?.kind === 'fix' ? `the check task of its fix ${at}` : 'its check task'
  const qa = openQaTaskOf(w.store.items, at)
  const holder = qa === null ? null : valueOf(qa, 'Owner')
  if (holder !== null) return `${holder}, who holds ${whose} (${valueOf(qa, 'Id')})`
  const builder = qa === null && wait?.kind === 'fix' ? valueOf(w.store.items.get(at), 'Owner') : null
  if (builder !== null) return `${builder}, who builds its fix ${at}`
  return `the worker that gets ${whose}${qa === null ? '' : ` (${valueOf(qa, 'Id')})`}`
}

/**
 * The Advisor's refine: the block in today's form (round, summary, picture, goal, size, questions); Refined: open. B468:
 * with its effort, given now or in an earlier round; model per step: and its model. B1692: with `what` (and no questions) it is
 * also made ready (`readyOnto`), in the same save: Refined: ready, or nothing written. Its answer is short (`standsWords`).
 */
async function refine(call, w) {
  // B1692: the one call is this round as `refine` writes it without `what`, then its ready form as `refined` writes it with
  // `what` (`ready`: the call with the Standard, Effort and Model lines of what read): one file, the same byte for byte.
  const isWhole = lines(call.what).length > 0
  const body = withModel(withEffort(isWhole ? { ...call, what: undefined } : call))
  const ready = isWhole ? withModel(withEffort(withStandard(call))) : null
  const found = await load(body.id, w, { kind: ['step'] })
  if (!found.ok) return found
  const reported = refineRefused(found.item, w)
  if (reported !== null) return reported
  const summary = line(body.summary, ROUND_LIMITS.summary)
  if (summary === '') return refuse(400, 'Give the summary in "summary".')
  const picture = line(body.picture, ROUND_LIMITS.picture)
  const goal = line(body.goal, 20)
  if (goal !== '' && !/^G\d+$/.test(goal)) return refuse(400, 'A goal is named by its id (G17).')
  const size = line(body.size, ROUND_LIMITS.size).replace(/^about\s+/i, '')
  const questions = lines(body.questions, ROUND_LIMITS.questions, { perEntry: true }).map(one => one.replace(/^[-*]\s+/, '').trim())
  // B462: each question is an ask, so it leads with an ask's short title.
  const long = questions.findIndex(one => refineQuestionProblem(one) !== null)
  if (long >= 0) return refuse(400, `Question ${long + 1} ${refineQuestionProblem(questions[long])}`)
  if (isWhole) {
    if (questions.length > 0) return refuse(400, 'A round with questions is not ready: leave out "what" (or the questions). Nothing changed.')
    // The Advisor's addition: a ready step may go to a worker within seconds, so a text over its limit is refused, never cut.
    const cuts = [...cutsOf(call, body, ['summary', 'picture', 'size']), ...cutsOf(call, ready, ['standard', 'what'])]
    const notText = cuts.filter(one => / is not text /.test(one)).map(one => one.replace(/ is not text and was left out$/, ''))
    if (notText.length > 0) return refuse(400, `Not text: ${notText.join(', ')}. Nothing changed.`)
    if (cuts.length > 0) return refuse(400, `Too long: ${cuts.join('; ')}. Nothing changed.`)
    const words = rowWordsBlock(found.item, w)
    if (words !== '') return refuse(409, `${body.id} goes in two calls (refine, then refined), so you read the person's earlier words first. Nothing changed.${words}`)
  }
  // B354: the standard given, else the one the step had.
  const given = body.standard === undefined ? null : parseStandard(body.standard, w.kinds)
  if (given !== null && !given.ok) return refuse(400, given.why)
  const standard = given?.line ?? standardOf(found.item)
  const guarded = guardedDefaults(w, goal !== '' ? goal : valueOf(found.item, 'Goal') ?? '', false, valueOf(found.item, 'Id') ?? '')
  const effort = parseEffort(body.effort)
  if (effort !== null && !effort.ok) return refuse(400, effort.why)
  const effortLine = liftEffortLine(effort?.line ?? effortLineOf(found.item), guarded)
  const raised = effortLine !== (effort?.line ?? effortLineOf(found.item)) ? effortLine : null
  const model = parseModel(body.model)
  if (model !== null && !model.ok) return refuse(400, model.why)
  const modelLine = liftModelLine(model?.line ?? modelLineOf(found.item), guarded)
  const round = roundOf(found.item) + 1
  const block = [
    `Refined (round ${round}, by ${w.who}, ${stamp(w.now)}):`,
    `Summary: ${summary}`,
    ...(picture === '' ? [] : [`Picture: ${picture}`]),
    ...(goal === '' ? [] : [`Part of: ${goal}`]),
    ...(size === '' ? [] : [`Size: about ${size}`]),
    ...(standard === null ? [] : [`Standard: ${standard}`]),
    ...(modelLine === null ? [] : [`Model: ${modelLine}`]),
    ...(effortLine === null ? [] : [`Effort: ${effortLine}`]),
    ...(questions.length === 0 ? [] : ['Questions:', ...questions.map(one => `- ${one}`)]),
  ].map(one => `  ${one}`)
  const item = copy(found.item)
  if (standard !== null) item.sections.set('Standard', [standard])
  if (modelLine !== null) item.sections.set('Model', [modelLine])
  if (effortLine !== null) item.sections.set('Effort', [effortLine])
  // B1629: the last agreed points stay in the file until `refined` writes the new ones.
  setRefine(item.sections, new Map([['Summary', [summary]], ...(picture === '' ? [] : [['Picture', [picture]]]), ['Refined', block]]))
  item.sections.set('Context', withMark(found.item))
  put(item, 'Refined', 'open')
  if (goal !== '') put(item, 'Goal', goal)
  let next = ordered(said(item, w, `refined, round ${round}`))
  let readyRaised = null
  if (isWhole) {
    // B1692: the one call. The ready part reads this item, with its new round (a how's mark is gone from it), never the stored one;
    // the open questions of the step's own earlier round do not stop it: this round replaces them, and they are withdrawn after the save.
    const id = valueOf(next, 'Id')
    const own = new Set(refineAsksOf(w, id).map(one => valueOf(one, 'Id')))
    const made = readyOnto({ item: next }, ready, w, openAsksUnder(w.store.items, id, next).filter(one => !own.has(valueOf(one, 'Id'))))
    if (!made.ok) return made
    next = made.item
    readyRaised = made.raised
  }
  // One save: the round and, with `what`, its ready form. A failed save changed nothing and withdrew nothing.
  const done = await save(next, found.text, w)
  if (!done.ok) return done
  // B299: each question is an ask of kind decide under the step, so it stands under Needs your attention; the open
  // ones of an earlier round are withdrawn, replaced by this round.
  const stepId = valueOf(next, 'Id')
  const withdrawn = []
  const stillOpen = []
  for (const old of refineAsksOf(w, stepId)) (await settleAsk(w, old, 'withdrawn', null, `replaced by round ${round}`) ? withdrawn : stillOpen).push(valueOf(old, 'Id'))
  const asked = []
  for (const question of questions) {
    const made = await makeAsk(w, { of: next, kind: 'decide', text: [question], via: 'refine', title: refineTitleOf(question) })
    if (made.ok) asked.push(made.id)
  }
  const more = [
    ...(call.what !== undefined && !isWhole ? ['"what" was empty: the round stays open.'] : []),
    ...readAsLines(call, ready ?? body),
    ...raisedLines(raised ?? readyRaised),
    ...(asked.length === 0 ? [] : [`Asked: ${asked.join(', ')}.`]),
    ...(withdrawn.length === 0 ? [] : [`Withdrawn: ${withdrawn.join(', ')} (replaced by round ${round}).`]),
    ...stillOpenLines(stillOpen, round),
  ]
  return changed(next, `${standsWords(next, w, cutsOf(call, body, isWhole ? [] : ['summary', 'picture', 'size', 'standard', 'questions']), more, withdrawn)}${rowWordsBlock(next, w)}`, { asks: asked })
}

/** B299: the open asks of a step's refine (`Via: refine`), oldest first. */
function refineAsksOf(w, stepId) {
  return [...w.store.items.values()]
    .filter(one => kindOf(one) === 'ask' && valueOf(one, 'Of') === stepId && valueOf(one, 'Via') === 'refine' && stateOf(one) === 'open')
    .sort((a, b) => byId(valueOf(a, 'Id'), valueOf(b, 'Id')))
}

/** B299: an ask of a refine answered (with the person's words) or withdrawn, as its file holds it now. B1692: true once it is no longer open. */
async function settleAsk(w, ask, state, text, why) {
  const found = await load(valueOf(ask, 'Id'), w, { kind: ['ask'] })
  if (!found.ok) return false
  if (stateOf(found.item) !== 'open') return true
  const item = put(put(copy(found.item), 'State', state), 'Since', stamp(w.now))
  if (text !== null) item.sections.set('Answer', [text])
  const done = await save(said(item, w, why), found.text, w)
  return done.ok
}

/**
 * B464: a refine question that asks to drop the step, answered yes: a note to the main chat at once, as the partner
 * cannot drop a step (B17's "yes" waited two days for it). `question` may carry an earlier answer behind it.
 * B810: the question names the step itself ("Drop B7?", "drop it", "drop this step"); one that drops a part of the step
 * ("Drop the one-minute guess once ...?", B804's: its yes had Main drop the whole step) makes no note.
 */
async function dropNote(w, stepId, question, answer) {
  const asked = question.replace(/ Answer: [\s\S]*$/, '').trim()
  // The review: only a question that drops this step ("Drop B7 ...", "Should we drop it?"), and a plain yes, without a
  // "but", "not" or "keep" after it.
  const dropsIt = new RegExp(`\\bdrop (?:it|this step|${stepId})\\b`, 'i').test(asked)
  const isYes = /^\s*(?:yes|yep|yeah|ja|ok|okay|sure|drop)\b/i.test(answer) && !/\b(?:but|not|don'?t|keep)\b/i.test(answer)
  if (!dropsIt || /\b(?:don'?t|not)\s+drop\b/i.test(asked) || !isYes) return
  await makeNote(w, 'main', [`${stepId}: the person answered "${line(answer, 200)}" to "${line(asked, 300)}": drop it; the partner cannot drop a step.`], stepId)
}

/** B299: the questions of a refine block as written, without the answers written after them. */
function blockQuestions(item) {
  const out = []
  let isIn = false
  for (const one of item.sections.get('Refined') ?? []) {
    const named = one.trim().match(/^([A-Z][A-Za-z /]{1,28}):/)
    if (named !== null) isIn = named[1] === 'Questions'
    // The review: kept with the answer written behind it, if any; questionIndex reads the question off its start, so a
    // question that holds " Answer: " itself is never cut.
    else if (isIn && /^\s*[-*]\s+/.test(one)) out.push(line(one.trim().replace(/^[-*]\s+/, ''), TEXT_CHARS))
  }
  return out
}

/** The whole words of an ask's question (its Text). */
const askWords = ask => line((ask.sections.get('Text') ?? [])[0] ?? '', TEXT_CHARS)

/**
 * Focus 3: the place of an ask's question among a refine block's questions (blockQuestions), or -1. By its whole words
 * (the ask's Text), with or without an answer behind it, else by its title: a title is cut at 200 characters, and a cut
 * at a space once matched no question. The review: equal questions match by their place: the newest asks of the step's
 * refine with these words (`w`'s store), in id order, are the block's equal questions in order.
 */
function questionIndex(questions, ask, w) {
  const whole = askWords(ask)
  const title = line(valueOf(ask, 'Title') ?? '', 200)
  const isIt = question => whole !== '' && (question === whole || question.startsWith(`${whole} Answer: `))
  let found = questions.flatMap((question, index) => (isIt(question) ? [index] : []))
  if (found.length === 0) found = questions.flatMap((question, index) => (title !== '' && question.slice(0, 200).trim() === title ? [index] : []))
  if (found.length <= 1) return found[0] ?? -1
  const twins = [...w.store.items.values()]
    .filter(one => kindOf(one) === 'ask' && valueOf(one, 'Of') === valueOf(ask, 'Of') && valueOf(one, 'Via') === 'refine' && stateOf(one) !== 'withdrawn' && askWords(one) === whole)
    .map(one => valueOf(one, 'Id')).sort(byId).slice(-found.length)
  const at = twins.indexOf(valueOf(ask, 'Id'))
  return at >= 0 ? found[at] : found[0]
}

/** The Advisor folded every answer in: the block says "ready", What we build is written, and the step is refined. */
async function refined(call, w) {
  const body = withModel(withEffort(withStandard(call)))
  const found = await load(body.id, w, { kind: ['step'] })
  if (!found.ok) return found
  const reported = refineRefused(found.item, w)
  if (reported !== null) return reported
  const made = readyOnto(found, body, w, openAsksUnder(w.store.items, valueOf(found.item, 'Id'), found.item))
  if (!made.ok) return made
  const done = await save(made.item, found.text, w)
  if (!done.ok) return done
  // B1692: a short answer, never the record (its what twice cost ~12,900 characters a round in the Advisor's chat).
  return changed(made.item, `${standsWords(made.item, w, cutsOf(call, body, ['what', 'size', 'standard']), [...readAsLines(call, body), ...raisedLines(made.raised)])}${rowWordsBlock(made.item, w)}`)
}

/**
 * B1692: the ready form on `found.item`, as `refined` and the one call (`refine` with `what`) write it: `{ ok, item, raised }`
 * (`raised`: the effort line the goal guard lifted to, or null), or a refusal. Writes nothing; `waiting`: the open asks that stop it.
 */
function readyOnto(found, body, w, waiting) {
  const id = valueOf(found.item, 'Id')
  const block = found.item.sections.get('Refined') ?? []
  if (block.length === 0) return refuse(409, `${id} has no refine block yet: refine it first.`)
  // B299: a refine is ready only once the person answered its questions. B309: every ask under the step counts, also
  // one its worker filed.
  if (waiting.length > 0) return refuse(409, `${id}: ${waiting.map(one => `${valueOf(one, 'Id')} ("${valueOf(one, 'Title')}")`).join(', ')} ${waiting.length === 1 ? 'is' : 'are'} still open: the person answers first.`)
  const what = lines(body.what, ROUND_LIMITS.what, { perEntry: true }).map(one => `- ${one.replace(/^[-*]\s+/, '').trim()}`)
  if (what.length === 0) return refuse(400, 'Say what we build in "what", one line per part.')
  // B354: a step that names a kind of work of the settings is ready only with its standard (given now, or before).
  const given = body.standard === undefined ? null : parseStandard(body.standard, w.kinds)
  if (given !== null && !given.ok) return refuse(400, given.why)
  const standard = given?.line ?? standardOf(found.item)
  const named = standard === null ? kindsNamed(`${valueOf(found.item, 'Title') ?? ''}\n${(found.item.sections.get('Context') ?? []).join('\n')}`, w.kinds) : []
  if (named.length > 0) return refuse(409, standardWanted(id, named))
  // B451: "none" is refused for a step that names a look kind (what the player sees).
  const looks = standard === null ? [] : noneForLook(`${valueOf(found.item, 'Title') ?? ''}\n${(found.item.sections.get('Context') ?? []).join('\n')}`, standard, w.kinds)
  if (looks.length > 0) return refuse(409, standardNoneRefused(id, looks))
  // B468: the effort given now, else the one the step had.
  const guarded = guardedDefaults(w, valueOf(found.item, 'Goal') ?? '', false, valueOf(found.item, 'Id') ?? '')
  const effort = parseEffort(body.effort)
  if (effort !== null && !effort.ok) return refuse(400, effort.why)
  const effortLine = liftEffortLine(effort?.line ?? effortLineOf(found.item), guarded)
  const raised = effortLine !== (effort?.line ?? effortLineOf(found.item)) ? effortLine : null
  // Model per step: the model given now, else the one the step had.
  const model = parseModel(body.model)
  if (model !== null && !model.ok) return refuse(400, model.why)
  const modelLine = liftModelLine(model?.line ?? modelLineOf(found.item), guarded)
  const head = block[0].match(/^(\s*)Refined\s*(?:\(([^)]*)\))?\s*:\s*$/)
  if (head === null) return refuse(409, `${id}: its refine block does not start with "Refined (...):"; fix it by hand first.`)
  const inside = (head[2] ?? '').split(';').map(one => one.trim()).filter(one => one !== '' && !/^ready$/i.test(one))
  const indent = head[1] || '  '
  // The ready form (roles/partner.md): the questions, their answers and the feedback are folded in and go; What we
  // build stands last, once.
  const kept = []
  let isDropped = false
  for (const one of block.slice(1)) {
    const named = one.trim().match(/^([A-Z][A-Za-z /]{1,28}):/)
    // B354: the Standard line is written anew after the rest, before What we build; B468: the Effort line after it, and
    // model per step the Model line before that.
    if (named !== null) isDropped = ['Questions', 'Feedback', 'What we build', 'Problem', 'Goal', 'Standard', 'Model', 'Effort'].includes(named[1])
    if (!isDropped) kept.push(one)
  }
  // B832: a step ready for a worker carries a size the board reads as minutes (its Size line, kept from the round).
  // A "size" given now replaces the one of the round.
  const givenSize = line(body.size, ROUND_LIMITS.size).replace(/^about\s+/i, '')
  if (givenSize !== '') {
    const at = kept.findIndex(one => /^\s*Size:/.test(one))
    const written = `${indent}Size: about ${givenSize}`
    if (at >= 0) kept[at] = written
    else kept.push(written)
  }
  const sizeLine = kept.map(one => one.trim().match(/^Size:\s*(.*)$/)?.[1]).find(one => one !== undefined)
  if (sizeProblem(sizeLine ?? '') !== null) return refuse(409, `${id}: its refine block has no Size line the board reads as minutes. Give "size" (about 45 min, about 2 hours) with it.`)
  const item = copy(found.item)
  const standardLine = standard === null ? [] : [`${indent}Standard: ${standard}`]
  if (standard !== null) item.sections.set('Standard', [standard])
  const modelLines = modelLine === null ? [] : [`${indent}Model: ${modelLine}`]
  if (modelLine !== null) item.sections.set('Model', [modelLine])
  const effortLines = effortLine === null ? [] : [`${indent}Effort: ${effortLine}`]
  if (effortLine !== null) item.sections.set('Effort', [effortLine])
  item.sections.set('Refined', [`${indent}Refined (${[...inside, 'ready'].join('; ')}):`, ...kept, ...standardLine, ...modelLines, ...effortLines, `${indent}What we build:`, ...what.map(one => `${indent}${one}`)])
  item.sections.set('What we build', what)
  // B1236 (X202): a fix that is a third try or later is another way: its what names the ways tried before.
  const patch = noTriedBefore(item, w.store.items)
  if (patch !== null) return refuse(409, triedBeforeWanted(id, patch))
  item.sections.set('Context', withMark(found.item))
  put(item, 'Refined', 'ready')
  let next = said(ordered(item), w, 'refined is ready')
  if (stateOf(next) === 'new') {
    const moved = move(next, 'refined', w.role, w)
    if (!moved.ok) return moved
    next = moved.item
  }
  return { ok: true, item: next, raised }
}

/** B1692: the board's limits of the texts of a refine round (`line` and `lines` cut at them). */
const ROUND_LIMITS = { summary: 600, picture: 200, size: 40, standard: STANDARD_CHARS, what: 300, questions: 600 }

/**
 * B1692: what a call's texts lose to the board's limits, one line each: a text over its limit (its length), and a list entry that is
 * no text (left out). `call` as given (for the entries left out), `body` with the Standard, Effort and Model lines taken out of it.
 */
function cutsOf(call, body, names) {
  const out = []
  for (const name of names) {
    if (name === 'what' || name === 'questions') {
      // Each entry by its number as sent (a list's place, or a text's line); an entry read as the standard, effort or model is the
      // field's (its length is checked as that field's), and a blank one is left out quietly, as `lines` does.
      const raw = Array.isArray(call[name]) ? call[name] : typeof call[name] === 'string' ? call[name].split(LINE_ENDS) : []
      raw.forEach((one, at) => {
        if (typeof one !== 'string') {
          if (one !== undefined && one !== null) out.push(`${name} entry ${at + 1} is not text and was left out`)
          return
        }
        const words = lines([one], Infinity, { perEntry: true })[0]
        if (words === undefined || isFieldLine(call, one)) return
        if (words.length > ROUND_LIMITS[name]) out.push(`${name} entry ${at + 1} ("${line(words, 30)}...") has ${words.length} of at most ${ROUND_LIMITS[name]} characters`)
      })
    } else {
      const length = line(body[name], Infinity).length
      if (length > ROUND_LIMITS[name]) out.push(`${name} has ${length} of at most ${ROUND_LIMITS[name]} characters`)
    }
  }
  return out
}

/** B1692: the patterns withStandard, withEffort and withModel read a field from a line of `what` (and `questions`) by. */
const FIELD_LINES = { standard: /^(?:[-*]\s+)?Standard:\s*\S/i, effort: /^(?:[-*]\s+)?Effort:\s*\S/i, model: /^(?:[-*]\s+)?Model:\s*(?:sonnet|opus)(?![\w-])/i }
/** B1692: whether `entry` is the line the board reads a field from: the first that matches it, while the call gives no such field. */
function isFieldLine(call, entry) {
  return Object.entries(FIELD_LINES).some(([key, pattern]) => call[key] === undefined && pattern.test(entry.trim())
    && ['what', 'questions'].map(name => (Array.isArray(call[name]) ? call[name] : typeof call[name] === 'string' ? call[name].split(LINE_ENDS) : [])
      .find(one => typeof one === 'string' && pattern.test(one.trim()))).find(one => one !== undefined) === entry)
}

/** B1692: a line of `what` or `questions` that the board read as the step's standard, effort or model (withStandard, withEffort, withModel). */
function readAsLines(call, body) {
  return ['standard', 'effort', 'model'].filter(key => call[key] === undefined && body[key] !== undefined)
    .map(key => {
      const list = ['what', 'questions'].find(name => lines(call[name], Infinity).some(one => new RegExp(`^(?:[-*]\\s+)?${key}:`, 'i').test(one.trim()))) ?? 'what'
      return `A line of ${list} was read as the ${key}: ${line(body[key], 120)}.`
    })
}

/** B1692: the effort the goal guard raised, as a line of the short answer. */
const raisedLines = raised => (raised === null || raised === undefined ? [] : [`Effort raised by the goal guard: ${line(raised, 160)}.`])

/** B1692: the old questions a new round could not withdraw: the step goes to nobody while one is open, so each is named with its way out. */
const stillOpenLines = (ids, round) => (ids.length === 0 ? [] : [`Still open: ${ids.join(', ')}: the board gives the step to nobody while ${ids.length === 1 ? 'it is' : 'they are'} open; withdraw ${ids.length === 1 ? 'it' : 'each'}: ${ids.map(id => `work withdraw ${id} why="replaced by round ${round}"`).join('; ')}.`])

/**
 * B1692: the short answer of refine, refined and unblock: where the step stands, what holds it, what was cut. Never the record.
 * What holds a ready step is the hand-out's own rule (guards.mjs `readyHold`: open blockers, words to clear, a blocking ask, a refine
 * question open or not folded in), read on a store with this step as it is now and `closed` (the asks this call withdrew, which the
 * call's snapshot still lists open) closed; an open round's holds are the same rule's blockers and words. `Waits on` (a holder's wait
 * on a chat, which holds no hand-out) from its field.
 */
function standsWords(item, w, cuts = [], more = [], closed = []) {
  const round = roundOf(item)
  const isReady = valueOf(item, 'Refined') === 'ready'
  const items = new Map(w.store.items)
  items.set(valueOf(item, 'Id'), item)
  for (const id of closed) if (items.has(id)) items.set(id, put(copy(items.get(id)), 'State', 'withdrawn'))
  const ctx = { store: { items } }
  const open = blockersOpen(item, ctx)
  const hold = isReady ? readyHold(item, ctx) : [...(open.length === 0 ? [] : [`blocked by ${open.join(', ')}`]), ...(waitWords(item) === null ? [] : [`waits for: ${waitWords(item)}`])].join('; ') || null
  const holds = [...(hold === null ? [] : [hold]), ...(valueOf(item, 'Waits on') === null ? [] : [`waits on ${valueOf(item, 'Waits on')}`])]
  const what = (item.sections.get('What we build') ?? []).length
  return [
    `${valueOf(item, 'Id')}: ${stateOf(item)}${round === 0 ? '' : `, round ${round} ${isReady ? `ready (${what} lines)` : 'open'}`}${holds.length === 0 ? '' : ` · held: ${holds.join('; ')}`}`,
    ...more,
    ...(cuts.length === 0 ? [] : [`Cut off: ${cuts.join('; ')}.`]),
  ].join('\n')
}

/** The person answers an ask; a step that waited only on its asks goes on (the flow's move by the server). */
async function answer(body, w) {
  const found = await load(body.id, w, { kind: ['ask'] })
  if (!found.ok) return found
  const id = valueOf(found.item, 'Id')
  if (stateOf(found.item) !== 'open') return refuse(409, `${id} is ${stateOf(found.item)} already.`)
  // B299: a question asked with the app's own form is answered there, in its chat.
  if (valueOf(found.item, 'Via') === 'form') return refuse(409, `${id} was asked with the app's question form: answer it in ${valueOf(found.item, 'Owner') ?? 'its'}'s chat.`)
  // B299: a look is approved or rejected, a do is done; the person's words follow the verdict.
  const verdict = { approve: 'Approved', reject: 'Rejected', done: 'Done' }[body.verdict] ?? null
  const words = lines(body.text)
  if (body.verdict === 'reject' && words.length === 0) return refuse(400, 'Say why you reject it.')
  const text = verdict === null ? words : [`${verdict}.${words.length === 0 ? '' : ` ${words[0].trim()}`}`, ...words.slice(1)]
  if (text.length === 0) return refuse(400, 'Give the answer in "text".')
  // B883: the person's card for a step nothing else closes: a Send back needs their note and a partner to take it.
  const card = valueOf(found.item, 'Via') === ACCEPT_VIA ? acceptPlan(found.item, text) : null
  if (card !== null && !card.ok) return card
  const short = line(text.join(' '), 200)
  const of = valueOf(found.item, 'Of')
  let item = put(copy(found.item), 'State', 'answered')
  put(item, 'Since', stamp(w.now))
  item.sections.set('Answer', text)
  // An ask that stands on the backlog itself (an @you step) shows the answer under its line.
  if (of === null && !/^Q\d+$/.test(id)) item = underStep(item, [`Answered by you on the worker board on ${at(w.now)}: ${short}`])
  item = said(item, w, `answered: ${short}`)
  const isRefine = valueOf(found.item, 'Via') === 'refine'
  // Focus 3, the review: the owner of the step this answer frees.
  let freed = null
  let parked = null
  const asker = valueOf(found.item, 'Owner')
  const done = await answerStep(w, item, found.text, of, step => {
    // A look the partner handed over that Autopilot kept for the recap (the person's "A", 2026-11-02): the step's `Recap verdict` line
    // reads approved or sent back, as the recap's own answer writes it (`recapAnswered`). B1270 (F34, the person, 2026-11-19: "i need a
    // agree or disagree button if u want my verdict"): so does every ask held for the recap under a step, answered before the recap opens.
    const early = recapEarlyVerdict(found.item, body.verdict, text)
    const verdictLine = early === null ? [] : [recapVerdictWords(early, id)]
    let mine = said(underStep(step, [`${id} answered by you on ${at(w.now)}: ${short}`, ...verdictLine]), w, `${id} answered`)
    // Your words: the answer, rejection or approval lands on the step with the question it answered.
    mine = withYourWords(mine, askPoint(found.item, { at: stamp(w.now), how: `answer to ${id}`, by: asker === null ? '' : bare(asker, w.prefix), answer: text }))
    // B293: a refine question answered here is answered in the step's refine block too, as in the step's window.
    if (isRefine) mine = withRefineAnswer(mine, found.item, short, w)
    if (stateOf(mine) === 'waiting on you') {
      const goes = goOnOrPark(mine, w, flowCtx(w, [item, mine]), ` (${id} answered)`)
      mine = goes.item
      if (goes.freed) freed = valueOf(mine, 'Owner')
      parked = goes.parked === null ? null : { step: of, after: goes.parked }
    }
    return mine
  })
  // B299: the chat that asked is woken with the answer (the server sends it); an ask the person made wakes nobody.
  const owner = asker
  const told = { id, title: valueOf(found.item, 'Title') ?? '', text: `${text.join('\n')}${parkedWords(parked)}` }
  const wake =owner === null || !/^Q\d+$/.test(id) ? null : { to: owner, ...told }
  // B464: a "yes" to a refine question that drops its step goes to the main chat at once.
  if (done.ok && isRefine && of !== null) await dropNote(w, of, askWords(found.item), short)
  // Focus 3, the review: the step goes on, so its owner is woken too (the flow's "wake Owner") when another chat asked.
  const wakeOwner = freed !== null && (owner === null || plain(freed, w.prefix) !== plain(owner, w.prefix)) ? { to: freed, ...told } : null
  // B449: the ask point of a result check that waits for the person: the check is filed again, or the partner woken.
  const refiled = done.ok && of !== null && /^B\d+$/.test(of) ? await refileCheck(of, w) : {}
  if (done.ok && card !== null) return { ok: true, result: { ...done.result, ...(await acceptAnswer(found.item, card, short, w)), wakeOwner, ...refiled } }
  return done.ok ? { ok: true, result: { ...done.result, wake, wakeOwner, ...refiled } } : done
}

/**
 * B1270 (F34): the `Recap verdict` an answer given before the goal's recap writes on the step, as the recap's own answer would
 * (`recapAnswered`): 'approved' or 'sent back' for an open ask routed to the recap under a step (a kept look, a look, a do, a decide or an
 * Accept card); null for any other ask (the goal's own recap ask has no step). A verdict given reads as it says (reject: sent back); an
 * Accept card answered with its A or B line as its card reads. A decide answered with one of its options is no verdict (chat 1's review:
 * "A Redraw the model sheet" is neither): null, so no line says approved for it; its answer stands on the step as any answer does.
 */
export function recapEarlyVerdict(ask, verdict, text) {
  if (valueOf(ask, 'Route') !== 'recap' || !STEP_ID.test(valueOf(ask, 'Of') ?? '')) return null
  if (verdict === 'reject') return 'sent back'
  if (verdict === 'approve' || verdict === 'done') return 'approved'
  if (valueOf(ask, 'Via') === ACCEPT_VIA) return acceptReading(text) === 'accept' ? 'approved' : 'sent back'
  return null
}

/**
 * B883: what the person's answer to a card does once it is written (`acceptPlan`): Accept ticks the step done, "accepted by you
 * in Q<n>" in its History; Send back makes the step's next try from their note, a fix of it left open (not refined), so the
 * board's refine word takes their words to the partner, who refines it (refineGate.mjs; the rule open-fix watches it) and
 * the step waits for that fix. `{ accepted }` or `{ fix }`.
 */
async function acceptAnswer(ask, card, short, w, by = 'person') {
  const id = valueOf(ask, 'Id')
  // The partner's answer on the person's earlier choice (the person's "B", 2026-11-02) does the same, as the partner's, with its Undo on the ask.
  const who = by === 'partner' ? 'for you by your partner' : 'by you'
  const fresh = { ...w, role: 'person', store: { ok: true, dir: w.dir, ...(await readStore(w.dir, w.fs)) } }
  const step = fresh.store.items.get(card.step)
  const score = step === undefined ? null : checkedOf(step)?.score ?? null
  if (card.reading === 'accept') {
    const ticked = await tick({ id: card.step, verdict: `accepted ${who} in ${id}${score === null ? '' : ` at ${score}`}: ${short}` }, fresh)
    return ticked.ok ? { accepted: card.step } : { accepted: null, acceptRefused: ticked.why }
  }
  if (step === undefined || stateOf(step) !== 'review') return { fix: null }
  const made = await fixStep(step, [{ text: line(card.note, 1000) }], fresh, undefined, '', {
    open: true, context: `Fix of ${card.step}: ${by === 'partner' ? 'your partner sent it back for you' : 'you sent it back'} in ${id}${score === null ? '' : ` at ${score}`}, after its fix was dropped.`, history: `made by ${by === 'partner' ? 'your partner\'s' : 'your'} Send back in ${id}, open: the partner refines it from ${by === 'partner' ? 'the' : 'your'} words`,
  })
  return { fix: made.ok ? made.id : null, ...(made.ok ? {} : { fixRefused: made.why }) }
}

/**
 * B449 (G11's re-check: B364, B383 and B376 sat in review for 31 to 35 hours after the person answered the one point of
 * their result check that was theirs, and nobody was woken): once the person answered the last open ask under a step
 * in review whose result check waits for them, the board files that check again by itself. All their answers read as
 * yes: the ask points pass, and the step is done. Any reads as no: the ask points fail with their words, and the fix
 * step is made as for any failed point. Words the board cannot read as yes or no (or fewer answers than ask points)
 * make the step's Quality Assurance task (T9.1.1; its Context carries the person's words), whose worker files the check.
 * `{}` when the step is not waiting for that.
 */
async function refileCheck(stepId, w) {
  const read = await readStore(w.dir, w.fs).catch(() => null)
  const step = read?.items.get(stepId)
  if (step === undefined || stateOf(step) !== 'review' || resultCheckOf(step) !== 'waits') return {}
  const fresh = { ...w, store: { ok: true, dir: w.dir, ...read } }
  const check = checkedOf(step)
  const points = check?.points.filter(one => one.verdict === 'ask') ?? []
  if (points.length === 0) return {}
  const asks = [...read.items.values()].filter(one => kindOf(one) === 'ask' && valueOf(one, 'Of') === stepId)
  if (asks.some(one => stateOf(one) === 'open')) return {}
  const filedAt = resultCheckAtMs(step)
  const answered = asks.filter(one => stateOf(one) === 'answered' && !(sinceMs(valueOf(one, 'Since')) < filedAt))
  if (answered.length === 0) return {}
  const words = answered.map(one => (one.sections.get('Answer') ?? []).join(' ').trim())
  const readings = words.map(answerReading)
  const ids = answered.map(one => valueOf(one, 'Id')).join(', ')
  // T9.1.1: what the board cannot file itself is a Quality Assurance task: a worker that did not build the step reads the
  // person's words and files the check (the task's Context holds them).
  const tell = async () => (await qaAsk(step, fresh, { personSaid: words.filter(Boolean).join(' | ') })) ?? {}
  if (readings.includes(null) || answered.length < points.length) return tell()
  const isNo = readings.includes('no')
  const spoken = words.filter(Boolean).join(' | ')
  const filed = await checked({
    id: stepId,
    evidence: check.evidence ?? `none (the person answered ${ids})`,
    ...(check.score === null ? {} : { score: check.score }),
    points: check.points.map(one => (one.verdict !== 'ask' ? `${one.verdict}: ${one.text}` : isNo ? `fail: ${withAnswer(one.text, spoken)}` : `pass: ${one.text}`)),
  }, { ...fresh, boardFiles: true })
  if (!filed.ok) return tell()
  const { fix, qa } = filed.result
  return { ...(fix === undefined ? {} : { fix }), ...(qa === undefined ? {} : { qa }) }
}

/**
 * B293: the step with the person's answer to the question of the refine ask `ask` (Focus 3: questionIndex) written into its refine block (" Answer:
 * ..." behind the question, refineText.mjs), read back as refineText does; the step as it was when the question is
 * no longer in the block.
 */
function withRefineAnswer(step, ask, words, w) {
  const index = questionIndex(blockQuestions(step), ask, w)
  if (index < 0) return step
  const id = valueOf(step, 'Id')
  const written = answerRefine(`## -\n${stepLine(step)}\n${stepNotes(step).join('\n')}\n`, id, [{ index, answer: words }], '')
  const back = written.ok ? migrateBacklog(written.text, { now: w.now }).items.get(id) : undefined
  if (back === undefined || !back.sections.has('Refined')) return step
  const next = copy(step)
  next.sections.set('Refined', back.sections.get('Refined'))
  put(next, 'Refined', valueOf(back, 'Refined'))
  return next
}

/** B299: the person read a note under Information: it is read, and leaves the list. */
async function read(body, w) {
  const found = await load(body.id, w, { kind: ['note'] })
  if (!found.ok) return found
  // B360, the review: a recap is not read away: it is overturned, marked seen (B390), or approves itself.
  if (isRecap(found.item)) return refuse(409, `${valueOf(found.item, 'Id')} is a recap: overturn it, mark it seen, or let it approve itself.`)
  if (stateOf(found.item) === 'read') return { ok: true, result: { id: valueOf(found.item, 'Id'), text: 'Read already.', changed: false } }
  const item = said(put(put(copy(found.item), 'State', 'read'), 'Since', stamp(w.now)), w, 'read')
  const done = await save(item, found.text, w)
  return done.ok ? changed(item) : done
}

/**
 * The person closes a step on the Backlog tab, or approves or marks done what only they could do: it stands ticked,
 * with their line under it (`line`). A step is done (review 5: dropped only through `drop`), as the flow lets the
 * person; an ask is answered. B878: `verdict`, the person's verdict that closed the step elsewhere ("approved in the recap of
 * G60, round 1"), stands in its History after the move.
 */
async function tick(body, w) {
  const found = await load(body.id, w, { kind: ['step', 'ask'] })
  if (!found.ok) return found
  const id = valueOf(found.item, 'Id')
  const under = line(body.line, 600)
  let item
  if (kindOf(found.item) === 'ask') {
    if (stateOf(found.item) !== 'open') return refuse(409, `${id} is ticked already.`)
    item = said(put(put(copy(found.item), 'State', 'answered'), 'Since', stamp(w.now)), w, 'answered on the board')
  } else {
    if (['done', 'dropped'].includes(stateOf(found.item))) return refuse(409, `${id} is ticked already.`)
    const moved = move(found.item, 'done', 'person', w)
    if (!moved.ok) return moved
    item = moved.item
    const verdict = line(body.verdict, 300)
    if (verdict !== '') item = appendHistory(item, 'person', verdict, w.now)
  }
  if (under !== '') item = underStep(item, [under])
  // Your words: the person's line on a ticked ask lands on its step with the question it answered, written with the ask
  // as an answer is.
  const of = kindOf(found.item) === 'ask' ? valueOf(found.item, 'Of') : null
  if (under !== '' && of !== null && STEP_ID.test(of)) {
    const asker = valueOf(found.item, 'Owner')
    const point = askPoint(found.item, { at: stamp(w.now), how: `answer to ${id}, ticked on the board`, by: asker === null ? '' : bare(asker, w.prefix), answer: under })
    return answerStep(w, item, found.text, of, step => said(withYourWords(step, point), w, `${id} answered on the board`))
  }
  const done = await save(item, found.text, w)
  if (done.ok && kindOf(item) === 'step') await unblockDependants(item, w)
  return done.ok ? changed(item) : done
}

/** The person deletes a step on the Backlog tab: its file goes and its activity no longer lists it; its id stays given. */
async function remove(body, w) {
  const found = await load(body.id, w, { kind: ['step', 'ask'] })
  if (!found.ok) return found
  const id = valueOf(found.item, 'Id')
  const activitiesText = await readActivitiesText(w.dir, w.fs)
  const activities = w.store.activities.map(one => ({ ...one, steps: (one.steps ?? []).filter(step => step !== id), loose: (one.loose ?? []).map(loose => (loose.after === id ? { ...loose, after: one.steps[one.steps.indexOf(id) - 1] ?? null } : loose)) }))
  const listed = await writeActivities(w.dir, { preamble: w.store.preamble, activities }, w.fs, { expected: activitiesText })
  if (!listed.ok) return refuse(409, `activities.json: ${listed.why}; try again.`)
  const gone = await removeItem(w.dir, id, w.fs, { expected: found.text })
  if (!gone.ok) return refuse(409, `${gone.why}; try again.`)
  return { ok: true, result: { id, text: `${id} is deleted.`, changed: true } }
}

/**
 * The person's answers to a step's refine questions and their feedback, or their "accepted": written into its refine
 * block (refineText.mjs) on the step's lines as the store holds them, then read back into the item.
 */
async function refineText(body, w) {
  const found = await load(body.id, w, { kind: ['step'] })
  if (!found.ok) return found
  const id = valueOf(found.item, 'Id')
  const text = `## -\n${stepLine(found.item)}\n${stepNotes(found.item).join('\n')}\n`
  let written = w.action === 'refine-accept'
    ? acceptRefine(text, id, stamp(w.now))
    : answerRefine(text, id, Array.isArray(body.answers) ? body.answers : [], line(body.feedback, 1000))
  // The board's own request to the chat that refines (the page's "Ask for pictures"): one Feedback line marked "Asked by the
  // board", written once for the round (a retry does not repeat it), and never a point of the person's Your words.
  const request = w.action === 'refine-accept' || !written.ok ? '' : line(body.request, 1000)
  let isAsked = false
  if (request !== '') {
    const marked = `Asked by the board: ${request}`
    const block = found.item.sections.get('Refined') ?? []
    const round = Number(/\bround\s+(\d+)/i.exec(block[0] ?? '')?.[1] ?? 1)
    if (!block.some(one => one.includes(`Round ${round}: ${marked}`))) {
      const more = answerRefine(written.text, id, [], marked)
      if (more.ok) {
        written = more
        isAsked = true
      }
    }
  }
  if (!written.ok) return refuse(409, { none: `${id} has not been refined yet.`, question: 'The questions changed in the meantime: open the step again.' }[written.why] ?? `${id}: ${written.why}.`)
  const back = migrateBacklog(written.text, { now: w.now }).items.get(id)
  if (back === undefined) return refuse(409, `${id}: its refine block could not be read back.`)
  const item = copy(found.item)
  setRefine(item.sections, back.sections)
  put(item, 'Refined', valueOf(back, 'Refined'))
  const questions = blockQuestions(found.item)
  const answers = Array.isArray(body.answers) ? body.answers : []
  const noted = w.action === 'refine-accept' ? item : refineWords(item, found.item, questions, answers, line(body.feedback, 1000), w)
  // The person's history line only for what the person gave; the board's request has its own, once.
  const isPersons = w.action === 'refine-accept' || answers.length > 0 || line(body.feedback, 1000) !== '' || request === ''
  const spoken = isPersons ? said(noted, w, w.action === 'refine-accept' ? 'accepted the refine' : 'answered the refine questions') : noted
  const next = isAsked ? appendHistory(spoken, 'board', 'asked for pictures, one per option', w.now) : spoken
  const done = await save(next, found.text, w)
  if (!done.ok) return done
  // B299: the refine's asks follow: each question answered here is answered; accepting answers the rest.
  for (const ask of refineAsksOf(w, id)) {
    if (w.action === 'refine-accept') await settleAsk(w, ask, 'answered', 'Accepted as refined.', 'accepted as refined')
    else {
      const index = questionIndex(questions, ask, w)
      const given = answers.find(one => one !== null && typeof one === 'object' && one.index === index)?.answer
      if (index >= 0 && typeof given === 'string' && given.trim() !== '') await settleAsk(w, ask, 'answered', line(given, 1000), `answered in the step's window: ${line(given, 200)}`)
    }
  }
  // B464: a "yes" to dropping it goes to the main chat; a question answered before told it then.
  if (w.action !== 'refine-accept') {
    for (const one of answers) {
      const question = questions[one?.index]
      if (typeof question === 'string' && !question.includes(' Answer: ') && typeof one.answer === 'string') await dropNote(w, id, question, one.answer)
    }
  }
  return changed(next)
}

/**
 * Your words (2026-10-30): the person's answers in a step's refine window as points of its "Your words": one per question
 * answered (with the question, who refined it and the ask that carried it), one for the round's feedback (with the
 * refine's summary it answers). `before` is the step as it was, `questions` its block's questions (blockQuestions).
 */
function refineWords(item, before, questions, answers, feedback, w) {
  const head = (before.sections.get('Refined') ?? [])[0] ?? ''
  const by = /\bby ([^,;)]+)/.exec(head)?.[1]?.trim() ?? ''
  const round = /\bround\s+(\d+)/i.exec(head)?.[1] ?? null
  const asks = new Map(refineAsksOf(w, valueOf(before, 'Id')).map(one => [questionIndex(questions, one, w), valueOf(one, 'Id')]))
  let next = item
  for (const one of answers) {
    const question = questions[one?.index]
    const given = typeof one?.answer === 'string' ? one.answer.trim() : ''
    if (typeof question !== 'string' || given === '') continue
    const asked = question.replace(/\s+Answer:\s[\s\S]*$/, '').trim()
    const ask = asks.get(one.index) ?? null
    next = withYourWords(next, { at: stamp(w.now), how: `answer to ${ask === null ? 'a refine question' : `${ask}, a refine question`}${round === null ? '' : ` of round ${round}`}`, ask: { by, question: asked }, answer: given })
  }
  if (feedback !== '') {
    const summary = (before.sections.get('Summary') ?? []).join(' ')
    next = withYourWords(next, { at: stamp(w.now), how: `feedback on the refine${round === null ? '' : ` of round ${round}`}`, about: summary, answer: feedback })
  }
  return next
}

/**
 * B300: a chat that holds no step asks for its next one at the end of a turn (the Workers mod): the line that wakes it
 * (`work: B286 is yours; run work next`, with `wake`) when a step queued for it may be taken now, else nothing. It
 * changes nothing: the server sends the line once (src/work/deliver.mjs), and the chat's own take moves the step.
 */
function pull(body, w) {
  // The review of Pause 2: while the person pauses no step is handed out (2026-10-19: pausing only; while resuming
  // as when running).
  if (isHolding(w.store.pause)) return { ok: true, result: { text: '', id: null, since: null, wake: null, changed: false } }
  const steps = [...w.store.items.values()].filter(item => kindOf(item) === 'step' && isOwner(item, w.who, w.prefix))
  // B567: a step waiting on the person (or parked) holds the chat no longer: it takes its next queued step meanwhile.
  const held = steps.find(item => ACTIVE.includes(stateOf(item)))
  if (held !== undefined) return { ok: true, result: { text: '', id: valueOf(held, 'Id'), since: null, wake: null, changed: false } }
  for (const item of steps.filter(one => stateOf(one) === 'queued').sort((a, b) => fixFirst(a, b) || byId(valueOf(a, 'Id'), valueOf(b, 'Id')))) {
    if (!mayMove(w.store.flow, item, 'taken', 'server', flowCtx(w, [item], [w.who])).ok) continue
    const id = valueOf(item, 'Id')
    // When it was queued for this chat: a step queued anew is delivered anew (work/deliver.mjs, deliveryKey).
    return { ok: true, result: { text: workWords(w.who, id).text, id, since: valueOf(item, 'Since'), wake: { to: w.who, id }, changed: false } }
  }
  return { ok: true, result: { text: '', id: null, since: null, wake: null, changed: false } }
}

/** B300: the board moves a step as the flow lets the server (the reconciler's moves). */
async function advance(body, w) {
  const found = await load(body.id, w, { kind: ['step'] })
  if (!found.ok) return found
  const to = line(body.to, 40)
  // P3 (chat 1's review of B1629): a step in the go-live line moves only by the line's own actions (line-landed, line-returned, line-out).
  if (stateOf(found.item) === 'in line') return refuse(409, `${valueOf(found.item, 'Id')} is in the go-live line: only the line moves it (line-landed, line-returned, line-out).`)
  // Redesign Part 2 (2026-10-25): the board gives a ready task to a worker (`for`), or takes a given one back.
  if (to === 'queued') return give(found, body, w)
  if (to === 'refined' && body.takeBack !== undefined) return takeBackGiven(found, body.takeBack, w)
  // Signals change 3: the board gives a held step back (its holder did not go on, or left the list).
  if (to === 'refined' && body.giveBack !== undefined) return giveBackHeld(found, body.giveBack, w)
  // Signals change 3: the board's "go on" line to a stopped holder, one History line (no move).
  if (body.goOn !== undefined) return goOnNoted(found, body.goOn, w)
  // B567: a step whose worker rests on an open ask says which (the reconciler names it).
  const ask = /^Q\d+$/.test(line(body.ask, 20)) ? line(body.ask, 20) : null
  const moved = move(found.item, to, 'server', w, undefined, to === 'waiting on you' && ask !== null ? ` (rests for ${ask})` : '')
  if (!moved.ok) return moved
  const done = await save(ordered(moved.item), found.text, w)
  // B360, the review: a step the reconciler moves to done (say once the person answered its look) gets its recap too.
  if (done.ok) await afterDone(ordered(moved.item), w)
  return done.ok ? changed(ordered(moved.item)) : done
}

/** Signals change 3: the states a give-back takes a step from: the holder's work; for a holder gone from the list, waiting on you too. */
const GIVE_BACK_FROM = ['taken', 'in progress']
const GIVE_BACK_GONE = [...GIVE_BACK_FROM, 'waiting on you']
/**
 * B1657 (F106): whether the step is back with `chat` after a failed check by the one rule (clearOwed.mjs `backStepsOf`), read from the
 * store as it is now, in the store's turn: such a step in review is given back, or noted asked to go on, as a held step is.
 */
const isBackWith = (item, chat, w) => stateOf(item) === 'review' && backStepsOf(w.store.items, chat, w.prefix).some(one => one.id === valueOf(item, 'Id'))
/**
 * B1657 (chat 1's advice C): whether the landing lock names the step's branch now (`w.landingNow`, the server's read of the lock; as
 * putDownWaiting reads it): null when it does not, the branch when it does, 'unknown' when the lock could not be read.
 */
async function landingOfStep(item, w) {
  const branch = valueOf(item, 'Branch')
  if (typeof w.landingNow !== 'function' || typeof branch !== 'string' || logBranchName(branch) === '') return null
  try {
    const landing = await Promise.resolve().then(() => w.landingNow())
    return typeof landing === 'string' && landing !== '' && logBranchName(landing) === logBranchName(branch) ? branch : null
  } catch {
    return 'unknown'
  }
}

/**
 * Signals change 3, the second half (the person's yes on the flow.json give-back rule): the board gives a held step back
 * to refined by the flow's server move "the board gives it back" (its guard holds only here: the context names the step).
 * Only a step taken or in progress for `chat` (with `gone`, its holder left the list of chats: waiting on you too). The
 * move's why is `why` (holderTimers.mjs `giveBackWords` or `goneWords`); Owner cleared; Checkpoint, Branch and Plan
 * kept; a Pinned naming that chat cleared, with its own History line. The answer's `givenBack` is `{ id, chat, at }`.
 */
async function giveBackHeld(found, back, w) {
  const id = valueOf(found.item, 'Id')
  const chat = line(back?.chat, 80)
  const why = line(back?.why, 200)
  if (chat === '' || why === '') return refuse(400, `${id}: a give-back names the chat ("chat") and why ("why").`)
  const states = back?.gone === true ? GIVE_BACK_GONE : GIVE_BACK_FROM
  // B1657: or a step in review back with that chat by the one rule (its check failed, no report, check or re-run since), read again now.
  const isBack = isBackWith(found.item, chat, w)
  if (!isOwner(found.item, chat, w.prefix) || !(states.includes(stateOf(found.item)) || isBack)) return refuse(409, `${id} is ${stateOf(found.item)} for ${valueOf(found.item, 'Owner') ?? 'nobody'}: only a step ${states.join(' or ')} for ${chat}, or one back with it after a failed check, is given back.`)
  // B1657 (chat 1's advice C): never while its branch is landing (the landing would finish on a step held by nobody).
  const landing = await landingOfStep(found.item, w)
  if (landing !== null) return refuse(409, landing === 'unknown' ? `${id}: the landing lock could not be read: not given back now.` : `${id}: its branch ${landing} is landing now: not given back.`)
  const moved = move(found.item, 'refined', 'server', w, { ...flowCtx(w, [found.item]), giveBack: id }, ` (${why})`)
  if (!moved.ok) return moved
  // P1: a give-back ends the holder's wait on a chat with the step. F74: a put-down keeps the record (it holds the step off the ready list)
  // and writes the head line that names the builder (holderTimers.mjs `putDownLine`).
  let next = put(moved.item, 'Owner', null)
  next = back?.putDown === true ? put(next, 'Put down', putDownLine(chat, w.now)) : put(next, 'Waits on', null)
  const pinned = valueOf(found.item, 'Pinned')
  // F74: a put-down keeps the person's pin (the step was started; the pin is its pick), as a QA task is never held for the pick.
  if (pinned !== null && back?.putDown !== true && plain(pinned, w.prefix) === plain(chat, w.prefix)) next = said(put(next, 'Pinned', null), w, `unpinned from ${pinned}: given back by the board`)
  next = ordered(next)
  const done = await save(next, found.text, w)
  return done.ok ? changed(next, `${id}: given back by the board from ${chat}.`, { givenBack: { id, chat, at: w.now } }) : done
}

/**
 * Signals change 3: the board wrote its "go on" line to the stopped holder of a step (handover.mjs, holderTimers.mjs):
 * one History line, "the board asked Worker N to go on (stopped since HH:MM)". Only for a step that chat holds (taken or
 * in progress).
 */
async function goOnNoted(found, goOn, w) {
  const id = valueOf(found.item, 'Id')
  const chat = line(goOn?.chat, 80)
  const since = Number(goOn?.since)
  if (chat === '' || !Number.isFinite(since)) return refuse(400, `${id}: name the chat and since when it stopped.`)
  if (!isOwner(found.item, chat, w.prefix) || !(TIMED_STATES.includes(stateOf(found.item)) || isBackWith(found.item, chat, w))) return refuse(409, `${id} is not taken or in progress for ${chat}, nor back with it after a failed check.`)
  const next = ordered(said(copy(found.item), w, goOnWords(chat, since)))
  const done = await save(next, found.text, w)
  return done.ok ? changed(next) : done
}

/** Redesign Part 2, at rollout: the History words of a task queued before the redesign, put back on the ready list. */
const RETIRED_WORDS = 'back on the ready list: the board hands out all tasks now'
/** The person's placement of a queued step (the page's queue or "Move to"): the chat it was placed with. */
const PERSON_PLACED = /^-\s+\S+ \S+ person: (?:re)?queued for (.+?)(?:;| \(|$)/
/** A History line that gave a step its worker: a queue or a requeue by anyone, or the board's queue of an incident fix. */
const PLACED = /^-\s+\S+ \S+ [^:]+: (?:queued for |requeued for |queued by the board for )/

/**
 * Redesign Part 2, at rollout (plan Question 2): a task queued before the redesign goes back on the ready list
 * (work/handOut.mjs `oldQueued`, the reconciler's `retired`): a queued step to refined when its refine is ready, else to
 * new, no Owner; a placement the person made last ("Move to", their queue) becomes its pin; a queue kept until its
 * refine (`Queue when refined`) goes. One History line. A step the board gave, or one with nothing of the kind, is left.
 */
async function retireQueue(body, w) {
  const found = await load(body.id, w, { kind: ['step'] })
  if (!found.ok) return found
  const id = valueOf(found.item, 'Id')
  const history = found.item.sections.get('History') ?? []
  const isQueued = isPlacedBefore(found.item)
  const wish = valueOf(found.item, 'Queue when refined')
  if (!isQueued && wish === null) return { ok: true, result: { id, text: `${id}: nothing queued before the redesign.`, changed: false } }
  let next
  if (isQueued) {
    const to = valueOf(found.item, 'Refined') === 'ready' ? 'refined' : 'new'
    const moved = move(found.item, to, 'server', w, flowCtx(w, [found.item]), ` (${RETIRED_WORDS})`)
    if (!moved.ok) return moved
    const placedBy = history.findLast(one => PLACED.test(one))?.match(PERSON_PLACED)?.[1]?.trim() ?? null
    next = put(put(moved.item, 'Owner', null), 'Pinned', placedBy ?? valueOf(found.item, 'Pinned'))
  } else next = said(copy(found.item), w, RETIRED_WORDS)
  next.head.delete('Queue when refined')
  next = ordered(next)
  const done = await save(next, found.text, w)
  return done.ok ? changed(next) : done
}

/**
 * B1619: why `chat` may not get `item` because it leaves (leaving.mjs `mayGet`, the one rule: its mark in this call's read of the store,
 * leaving.json; or its removal under way, the lane's `removal`), in plain words; null when it may. `broken`: a leaving.json that can't be
 * read refuses too (the marks are not known: a give could reach a leaving worker).
 */
function leavingRefusal(chat, item, w, { broken = false } = {}) {
  const leaving = w.store.leaving ?? { marks: [], broken: null }
  if (broken && leaving.broken !== null) return `${leaving.broken}: no step is given until it is mended`
  const mark = markOf(leaving, chat, w.prefix)
  const removalOpen = isRemovalOpen((w.lanes ?? []).find(one => plain(one?.name, w.prefix) === plain(chat, w.prefix)))
  if (mark === null && !removalOpen) return null
  if (mayGet(mark, item, w.store.items, { prefix: w.prefix, removalOpen })) return null
  return `${chat} ${removalOpen ? 'is being removed' : leavesWords(mark)}: it gets nothing new`
}

/** Redesign Part 2: the states in which a worker holds a task for the give: given (queued) or under way. */
const HOLDS_FOR_GIVE = ['queued', 'taken', 'in progress']

/**
 * Redesign Part 2: the board gives a ready task to a worker (since T8.5 step 6 the hand-over's decision, handover.mjs), by the flow's
 * server move "the board hands it out". Checked anew here, so two refreshes or two idle reports at once give one task to
 * one worker (Review Focus 4): refused when the guard does not hold (no longer ready, its Touches overlap one given or
 * under way), its standard holds it, it is pinned to another chat, or the worker holds a task given or under way.
 * Owner the worker, Since now, History "refined → queued (given by the board to <chat>)"; the answer's `given` is
 * `{ id, chat, since }`.
 */
async function give(found, body, w) {
  const id = valueOf(found.item, 'Id')
  if (!flowHandsOut(w.store.flow)) return refuse(409, `${id}: the flow lets the board hand out no task (flow.json lacks the move refined → queued by server when "${GIVE_GUARD}").`)
  if (line(body.for, 80) === '') return refuse(409, `${id}: the board gives a task to a worker ("for").`)
  const chat = chatName(line(body.for, 80), w).name
  const role = w.roleOf?.(chat) ?? null
  if (role === 'helper') return refuse(409, helperNoTask(chat))
  if (w.roleOf !== undefined && role !== 'worker') return refuse(409, `${chat} is no worker of the list.`)
  const pinned = valueOf(found.item, 'Pinned')
  if (pinned !== null && plain(pinned, w.prefix) !== plain(chat, w.prefix)) return refuse(409, `${id} is pinned to ${pinned}, not given to ${chat}.`)
  // T9.1.1: a Quality Assurance task is never given to a chat that built the step it checks.
  if (isQaTask(found.item) && barredFrom(found.item, w.store.items).some(name => plain(name, w.prefix) === plain(chat, w.prefix))) return refuse(409, `${id} is a Quality Assurance task: ${chat} built ${valueOf(found.item, 'Checks')} (or a fix of it), so it does not check it.`)
  const holds = [...w.store.items.values()].find(one => kindOf(one) === 'step' && HOLDS_FOR_GIVE.includes(stateOf(one)) && isOwner(one, chat, w.prefix))
  if (holds !== undefined) return refuse(409, `${chat} holds ${valueOf(holds, 'Id')} (${stateOf(holds)}): no second task.`)
  // B1619 (chat 1's review, finding 89): the authoritative check: the click and the hand-over run in two queues, so a mark written between
  // the hand-over's read and this give refuses it here; handOver's retry decides again from a fresh read.
  const leaves = leavingRefusal(chat, found.item, w, { broken: true })
  if (leaves !== null) return refuse(409, `${id}: ${leaves}.`)
  const hold = w.standardHold?.(found.item) ?? null
  if (hold !== null) return refuse(409, hold)
  const ctx = flowCtx(w, [found.item])
  const moved = move(found.item, 'queued', 'server', w, ctx, ` (given by the board to ${chat})`)
  if (!moved.ok) return moved
  const next = ordered(put(moved.item, 'Owner', chat))
  next.head.delete('Queue note')
  const done = await save(next, found.text, w)
  return done.ok ? changed(next, `${id}: given by the board to ${chat}.`, { given: { id, chat, since: stamp(w.now) } }) : done
}

/**
 * Redesign Part 2: the board takes a given task back (since T8.5 step 6 only the hand-over's decision does, handover.mjs:
 * not taken in its turn, a failed envelope, the net, a pause): only one queued for the chat named (a task given anew
 * meanwhile stays where it is). Back to refined, no Owner; History "queued → refined (taken back from <chat>: <why>)",
 * with "; stuck" when the caller says so.
 */
async function takeBackGiven(found, back, w) {
  const id = valueOf(found.item, 'Id')
  const chat = line(back?.chat, 80)
  const why = line(back?.why, 200) || 'taken back'
  if (stateOf(found.item) !== 'queued') return refuse(409, `${id} is ${stateOf(found.item)}: only a given (queued) task is taken back.`)
  if (chat === '' || !isOwner(found.item, chat, w.prefix)) return refuse(409, `${id} is given to ${valueOf(found.item, 'Owner') ?? 'nobody'}, not to ${chat || 'nobody'}.`)
  const moved = move(found.item, 'refined', 'server', w, flowCtx(w, [found.item]), ` (taken back from ${chat}: ${why}${back?.stuck === true ? '; stuck' : ''})`)
  if (!moved.ok) return moved
  const next = ordered(put(put(moved.item, 'Owner', null), 'Waits on', null))
  const done = await save(next, found.text, w)
  return done.ok ? changed(next) : done
}

/**
 * B313: a chat goes on under a new name: every open item naming `from` (a step not done or dropped, an open ask, an open
 * instruction, an unread note, a queue asked before the refine) names `to`, one History line each. The board does it
 * when it sees a session renamed (`same`: "(same chat)", src/work/rename.mjs); the main chat and the person for a rename
 * the board could not see (a chat replaced by a new one). Theirs also clears the board's held line for `from`.
 */
async function rename(body, w) {
  if (line(body.from, 80) === '' || line(body.to, 80) === '') return refuse(400, 'Name the old name in "from" and the new one in "to".')
  // Focus 4: both without the list's prefix; the new one as the list names it, when it does.
  const from = chatName(line(body.from, 80), w, { mayBeGone: true }).name
  const to = chatName(line(body.to, 80), w, { mayBeGone: true }).name
  if (plain(from, w.prefix) === plain(to, w.prefix)) return refuse(400, `${from} and ${to} are one name.`)
  const same = body.same === true && w.role === 'server' ? ' (same chat)' : ''
  const moved = []
  const failed = []
  for (const id of openNaming(w.store.items, from, w.prefix)) {
    const found = await load(id, w)
    const next = found.ok ? renamedItem(found.item, from, to, w.prefix) : null
    if (!found.ok) failed.push(found.why)
    if (next === null) continue
    // B1727 (the early core review, finding 1): the names without move marks, so no title makes this line read as the board's move.
    const done = await save(said(next, w, `${nameInLine(from)} renamed to ${nameInLine(to)}${same}`), found.text, w)
    if (done.ok) moved.push(id)
    else failed.push(done.why)
  }
  // B1619 (chat 1's review, findings 76 and 88): a leaving worker's mark follows its name, in the same queue turn.
  const leavingFile = await readLeavingFile(w.dir, w.fs)
  const leavingMark = leavingFile.record.broken === null ? markOf(leavingFile.record, from, w.prefix) : null
  if (leavingFile.record.broken !== null && leavingFile.text !== null) failed.push(`its leave mark: ${leavingFile.record.broken}`)
  else if (leavingMark !== null && markOf(leavingFile.record, to, w.prefix) !== null) failed.push(`its leave mark: ${to} is already marked to leave; Undo that mark first`)
  else if (leavingMark !== null) {
    const written = await writeLeaving(w.dir, leavingFile.record.marks.map(one => (one === leavingMark ? { ...one, chat: to } : one)), w.fs, { expected: leavingFile.text })
    if (written.ok) moved.push('its leave mark')
    else failed.push(`its leave mark: ${written.why}`)
  }
  if (w.role !== 'server') {
    const names = await readNamesFile(w.dir, w.fs)
    const held = names.record.held.filter(one => plain(one.from, w.prefix) !== plain(from, w.prefix))
    if (held.length !== names.record.held.length) await writeNames(w.dir, { ...names.record, held }, w.fs, { expected: names.text })
  }
  const unknown = w.role === 'main' && (w.roleOf?.(to) ?? null) === null ? ` ${to} is no chat of the list yet.` : ''
  const text = moved.length + failed.length === 0 ? `Nothing open names ${from}.`
    : `${from} renamed to ${to}: ${moved.length === 0 ? 'nothing' : moved.join(', ')} moved.${failed.length === 0 ? '' : ` Not moved: ${failed.join(' ')}`}${unknown}`
  return { ok: true, result: { text, moved, failed, changed: moved.length > 0 } }
}

/** B49: the longest Touches line the main chat may write. */
const TOUCHES_CHARS = 1000
const isTouchesLine = one => /^Touches:/.test(one.trim())

/**
 * B49: the main chat replaces the Touches of a step not done or dropped ("id", "text", "why"): a line written too wide held
 * other steps on a false overlap, and nobody could clear it. Every Touches line of Context and any Touches section become
 * the one new line, in the first one's place; History keeps the old line, the new one and the why. A line in which
 * touchesOf reads no path is refused: it would switch the overlap guard off for this step. The guard itself is unchanged:
 * the next hand-out reads the new line.
 */
async function touches(body, w) {
  const found = await load(body.id, w, { kind: ['step'] })
  if (!found.ok) return found
  const id = valueOf(found.item, 'Id')
  if (['done', 'dropped'].includes(stateOf(found.item))) return refuse(409, `${id} is ${stateOf(found.item)}: its Touches stay as they were.`)
  const why = line(body.why, 300)
  if (why === '') return refuse(400, 'Say why in "why".')
  const given = typeof body.text === 'string' ? body.text.replace(/\s+/g, ' ').trim().replace(/^Touches:\s*/i, '') : ''
  if (given.length > TOUCHES_CHARS) return refuse(400, `A Touches line holds at most ${TOUCHES_CHARS} characters.`)
  const wanted = `  Touches: ${given}`
  if (touchesOf({ sections: new Map([['Context', [wanted]]]) }).length === 0) return refuse(400, 'Name at least one path in "text" (a bare test folder is none): a line without one switches the overlap guard off for this step.')
  const context = found.item.sections.get('Context') ?? []
  const section = found.item.sections.get('Touches') ?? []
  const old = [...context.filter(isTouchesLine).map(one => one.trim().replace(/^Touches:\s*/, '')), ...section.map(one => one.trim())].join('; ')
  if (old === given) return { ok: true, result: { id, text: `${id}'s Touches already read: ${given}`, changed: false } }
  const first = context.findIndex(isTouchesLine)
  const kept = first < 0 ? underStep(found.item, [wanted]) : copy(found.item)
  if (first >= 0) kept.sections.set('Context', context.flatMap((one, at) => (at === first ? [wanted] : isTouchesLine(one) ? [] : [one])))
  kept.sections.delete('Touches')
  const item = said(kept, w, `Touches corrected: "${old === '' ? '(none)' : old}" → "${given}" (${why})`)
  const done = await save(item, found.text, w)
  return done.ok ? changed(item) : done
}

// ---- incidents (the supervisor, spec 2026-10-24) ----

/** The incident a finding's key counts: the store's incident of that Key (the lowest id when there were two), or undefined. */
const incidentOfKey = (items, key) => [...items.values()]
  .filter(item => kindOf(item) === 'incident' && valueOf(item, 'Key') === key)
  .sort((a, b) => byId(valueOf(a, 'Id'), valueOf(b, 'Id')))[0]

/**
 * The supervisor (spec 2026-10-24, "Incidents"): a finding filed as an incident, by the board (its watch rules: `source`
 * the rule's id) or by the supervisor chat (its sweep: Source "sweep", `rule` the rule that could catch it). `title` one
 * line of what was found, `subject` the chat or step, `evidence` what was seen, `key` the finding's key (the sweep's
 * may leave it out: its subject and title make it). A new key opens `X<n>`; the same key again only counts (Count, Last
 * seen, the newest title and evidence; no History line: Review Focus 2); a fixed one's key again makes it "came back",
 * unless the finding's `since` (when its case began) is before its fix was done: that old case still standing only counts
 * (B584), for up to two hours after the fix.
 */
async function incident(body, w) {
  const isSweep = w.role === 'supervisor'
  const title = line(body.title)
  if (title === '') return refuse(400, 'Say what was found in "title", in one line.')
  const subject = line(body.subject, 80)
  // Signals change 6 (B915, Addendum 6): the sweep's fallback key ("sweep <subject>: <title>") is gone: a finding of the sweep
  // names its own key and the rule that could catch it next time, which the lead turns into a code rule.
  const key = line(body.key, 200)
  if (key === '') return refuse(400, isSweep ? 'Give the finding a "key" of your own (the same key counts the same incident; search the rule list first).' : 'Give the finding\'s "key": the same key counts the same incident.')
  const evidence = line(body.evidence, INCIDENT_EVIDENCE_CHARS)
  const source = isSweep ? 'sweep' : line(body.source ?? body.rule, 60) || 'sweep'
  const wanted = isSweep ? line(body.rule) : ''
  if (isSweep && wanted === '') return refuse(400, 'Say in "rule" the rule that could catch it next time (roles/supervisor.md).')
  const found = incidentOfKey(w.store.items, key)
  // B915 4b.4 (X74, X84, X85, X92, X94: the sweep filed what a rule had missed under that rule's own key): a key whose first
  // word is a live rule's (`w.ruleKeys`: the rule ids, fix-dropped, rule-failed) is the rule's to file, refused in one line that
  // says to file the rule's miss under a key of its own instead; a key the sweep filed before counts as today (B571).
  const prefix = key.split(' ')[0]
  if (isSweep && Array.isArray(w.ruleKeys) && w.ruleKeys.includes(prefix) && (found === undefined || valueOf(found, 'Source') !== 'sweep')) {
    return refuse(409, `"${key}" is the rule ${prefix}'s key: a code rule files it. If the rule missed it, file its miss under a key of your own, "rule-miss ${prefix} ${subject || 'board'}", with how the rule must change in "rule".`)
  }
  if (found === undefined) {
    const id = await nextId(w.dir, 'X', w.fs)
    const head = new Map([
      ['Id', id], ['Kind', 'incident'], ['Title', title], ['State', 'open'], ['Source', source], ['Subject', subject || '-'], ['Key', key],
      ['Since', stamp(w.now)], ['First seen', stamp(w.now)], ['Last seen', stamp(w.now)], ['Count', '1'],
      ...(wanted === '' ? [] : [['Rule wanted', wanted]]), ...(evidence === '' ? [] : [['Evidence', evidence]]),
    ])
    const item = said({ head, sections: new Map(), problem: null }, w, source === 'sweep' ? 'opened by the sweep' : `opened by the rule ${source}`)
    const done = await save(item, null, w)
    return done.ok ? changed(item, `${id}: opened: ${title}`, { opened: true }) : done
  }
  const loaded = await load(valueOf(found, 'Id'), w, { kind: ['incident'] })
  if (!loaded.ok) return loaded
  const id = valueOf(loaded.item, 'Id')
  const count = (Number(valueOf(loaded.item, 'Count')) || 0) + 1
  let next = put(put(put(copy(loaded.item), 'Title', title), 'Last seen', stamp(w.now)), 'Count', String(count))
  if (evidence !== '') put(next, 'Evidence', evidence)
  if (wanted !== '') put(next, 'Rule wanted', wanted)
  // B685: a closed incident comes back like a fixed one: a case that began after the close is a new one. Signals change 6
  // (Addendum 3): so does one in fix whose fix step is done (it waits there for its 60 min unseen): found again, it came back
  // unless its case began before the step was done (B584's old case, for two hours); and one gone by itself, always.
  const state = stateOf(loaded.item)
  const isGone = state === 'gone'
  const fixDone = state === 'fix' && stateOf(w.store.items.get(valueOf(loaded.item, 'Fix') ?? '') ?? { head: new Map() }) === 'done'
  const wasEnded = state === 'fixed' || state === 'closed' || fixDone || isGone
  const old = wasEnded && !isGone ? oldCaseOf(loaded.item, sinceOf(body.since), w) : null
  const isBack = wasEnded && old?.standing !== true
  if (old?.standing === true) {
    const why = `old case still standing (began ${clock(old.since)}, before ${old.fix === null ? 'it was closed' : `${old.fix} was done`} at ${clock(old.doneAt)})`
    // B1728 (entry 37): once, by the line's own words, whole (whoever filed the finding wrote it, as its "came back"); before, any line
    // that ENDED in these words (a close's why, a re-key's) kept the board from writing its own.
    if (!(loaded.item.sections.get('History') ?? []).some(entry => lineWordsOf(entry).trimEnd() === why)) next = said(next, w, why)
  }
  if (isBack) next = said(put(put(next, 'State', 'came back'), 'Since', stamp(w.now)), w, `came back (seen ${count} times${old === null ? '' : `; old case outlived its ${old.fix === null ? 'close' : 'fix'}`})`)
  next = ordered(next)
  const done = await save(next, loaded.text, w)
  if (!done.ok) return done
  return changed(next, `${id}: ${isBack ? 'came back' : `seen ${count} times`}: ${title}`, isBack ? { returned: true } : { counted: true, ...(old === null ? {} : { oldCase: true }) })
}

/** How long a fixed incident's old case may still stand after its fix was done before it counts as back (B584). */
const OLD_CASE_MS = 2 * 60 * 60_000

/** A finding's `since` (when its case began): ms, or a stamp; NaN for none. */
const sinceOf = value => (typeof value === 'number' ? value : typeof value === 'string' ? sinceMs(value.trim()) : Number.NaN)

/** "HH:MM" of a time on this PC's clock. */
const clock = ms => stamp(ms).slice(11)

/**
 * When a step was done: its last History move to done, else its Since while it is done; NaN when it is not done. B1715 (entry 19): the
 * move as the line's own words (reportLines.mjs `doneMoveAt`, the one rule), never "→ done" in a checkpoint or a why. Failing would look like: a fixed
 * incident's "old case still standing" counted from a later quote (a new case read as the old one), or from its Since.
 */
export function doneAtOf(step) {
  if (step === undefined || stateOf(step) !== 'done') return Number.NaN
  const moved = (step.sections?.get('History') ?? []).map(doneMoveAt).findLast(one => one !== null)
  const at = sinceMs(moved ?? '')
  return Number.isFinite(at) ? at : sinceMs(valueOf(step, 'Since'))
}

/**
 * B584 (X29): a fixed incident seen again for a case that began (`since`) before its fix step was done is the old case
 * still standing, not a new one: `{ since, fix, doneAt, standing }`, `standing` false once it outlived the fix by
 * OLD_CASE_MS. Null when the finding names no since, its case began after the fix, or the fix's done time is unknown:
 * then it came back.
 */
function oldCaseOf(item, since, w) {
  if (!Number.isFinite(since)) return null
  // B685: a closed incident ended when it was closed (its Since), with no fix step.
  const isClosed = stateOf(item) === 'closed'
  const fix = isClosed ? null : valueOf(item, 'Fix')
  const doneAt = isClosed ? sinceMs(valueOf(item, 'Since')) : fix === null ? Number.NaN : doneAtOf(w.store.items.get(fix))
  if (!Number.isFinite(doneAt) || since >= doneAt) return null
  return { since, fix, doneAt, standing: w.now - doneAt < OLD_CASE_MS }
}

/**
 * The supervisor: the Supervisor (signals change 6; the partner before it) names the step that fixes an incident (`id` X<n>,
 * `fix` B<n>): Fix and the state "fix"; the board marks it fixed once that step is done and the incident is not seen for the
 * gone time (`incident-gone`; a sweep's on its done step alone, `incidentsFixed`).
 */
async function incidentFix(body, w) {
  const fix = line(body.fix, 20)
  if (!STEP_ID.test(fix)) return refuse(400, 'Name the step that fixes it: "fix" B<n>.')
  const loaded = await load(line(body.id, 20), w, { kind: ['incident'] })
  if (!loaded.ok) return loaded
  const id = valueOf(loaded.item, 'Id')
  if (stateOf(loaded.item) === 'fixed') return refuse(409, `${id} is fixed already; when it comes back, name its fix then.`)
  if (stateOf(loaded.item) === 'closed') return refuse(409, `${id} is closed already; when it comes back, name its fix then.`)
  if (stateOf(loaded.item) === 'gone') return refuse(409, `${id} went by itself; when it comes back, name its fix then.`)
  const step = w.store.items.get(fix)
  if (step === undefined || kindOf(step) !== 'step') return refuse(404, `${fix}: no such step in the store.`)
  const next = ordered(said(put(put(put(copy(loaded.item), 'Fix', fix), 'State', 'fix'), 'Since', stamp(w.now)), w, `fix ${fix}`))
  const done = await save(next, loaded.text, w)
  return done.ok ? changed(next, `${id}: fix ${fix}; the board marks it fixed once ${fix} is done.`) : done
}

/**
 * The supervisor's Part 2 (Task 7): the board handed an incident that opened or came back to the Supervisor (signals change 6:
 * its judge word arrived in the Supervisor's chat): it is "with the supervisor" now, until the Supervisor closes it or names
 * its fix (`incident-fix`). One in another state is left as it is. `to` the Supervisor's name, for the History line.
 * Signals change 6's migration (B915, Addendum 9): `migrate` moves one "with the advisor" (the state before the change) to
 * "with the supervisor" with one line; a second run finds none.
 */
async function incidentTold(body, w) {
  const loaded = await load(line(body.id, 20), w, { kind: ['incident'] })
  if (!loaded.ok) return loaded
  const id = valueOf(loaded.item, 'Id')
  const state = stateOf(loaded.item)
  const isMove = body.migrate === true && state === 'with the advisor'
  if (state !== 'open' && state !== 'came back' && !isMove) return { ok: true, result: { text: `${id} is ${state}: nothing to hand on.`, id, changed: false } }
  const to = line(body.to, 80)
  const why = isMove ? 'with the supervisor now: the Supervisor judges incidents, not the Advisor (signals change 6)' : `handed to ${to === '' ? 'the Supervisor' : to}`
  const next = ordered(said(put(put(copy(loaded.item), 'State', 'with the supervisor'), 'Since', stamp(w.now)), w, why))
  const done = await save(next, loaded.text, w)
  return done.ok ? changed(next, `${id}: with the supervisor.`) : done
}

/**
 * Signals change 4's follow-up (2026-11-02): the board's own re-keying of standing incidents after a rule's key form changed
 * (src/supervisor/rekey.mjs `rekeyPlan`): `moves` `[{ id, key, why }]` get the new Key with one History line; `closes`
 * `[{ id, why }]` are closed as superseded (State closed, Since now, the why in the History). Only the board (`server`).
 * Answers the ids `moved` and `closed`; an id that is no standing incident is left out.
 */
async function incidentsRekey(body, w) {
  const moved = []
  const closed = []
  for (const one of Array.isArray(body.moves) ? body.moves : []) {
    const loaded = await load(line(one?.id, 20), w, { kind: ['incident'] })
    const key = line(one?.key, 200)
    if (!loaded.ok || key === '' || !REKEY_STANDING.includes(stateOf(loaded.item))) continue
    const next = ordered(said(put(copy(loaded.item), 'Key', key), w, line(one?.why, 300) || `re-keyed to "${key}"`))
    const done = await save(next, loaded.text, w)
    if (done.ok) moved.push(valueOf(next, 'Id'))
  }
  for (const one of Array.isArray(body.closes) ? body.closes : []) {
    const loaded = await load(line(one?.id, 20), w, { kind: ['incident'] })
    if (!loaded.ok || !REKEY_STANDING.includes(stateOf(loaded.item))) continue
    const next = ordered(said(put(put(copy(loaded.item), 'State', 'closed'), 'Since', stamp(w.now)), w, `closed: ${line(one?.why, 300) || 'superseded: its rule\'s key form changed'}`))
    const done = await save(next, loaded.text, w)
    if (done.ok) closed.push(valueOf(next, 'Id'))
  }
  return { ok: true, result: { moved, closed, text: `${moved.length} re-keyed, ${closed.length} closed as superseded.`, changed: moved.length + closed.length > 0 } }
}
/**
 * Signals change 6 (B915, the lead's Addendum 2 and 3): the board's own close of what went by itself (src/supervisor/gone.mjs
 * `gonePlan`): `gone` `[{ id, notSeenSince }]`, an incident not judged yet, or judged and waiting, whose key its rule has not
 * found for `minutes` of running time (the start-up check may give its own `why`, "gone after the check at HH:MM"): State gone, Since now, History "gone by itself: not seen since HH:MM (60 min of running
 * time)"; `fixed` `[{ id, notSeenSince }]`, an incident in fix whose step is done and whose key is not seen as long: fixed,
 * with both in its line. Only the board (`server`). An id in another state is left out; answers the ids `gone` and `fixed`.
 */
async function incidentGone(body, w) {
  const minutes = Number.isFinite(body.minutes) && body.minutes > 0 ? body.minutes : 60
  const when = ms => (Number.isFinite(ms) ? (stamp(ms).slice(0, 10) === stamp(w.now).slice(0, 10) ? clock(ms) : stamp(ms)) : 'a time not known')
  const gone = []
  const fixed = []
  for (const one of Array.isArray(body.gone) ? body.gone : []) {
    const loaded = await load(line(one?.id, 20), w, { kind: ['incident'] })
    if (!loaded.ok || !GONE_FROM.includes(stateOf(loaded.item))) continue
    // Start-up check: the check closes what its look found answering again, with its own words (`why`).
    const why = typeof one?.why === 'string' && one.why.trim() !== '' ? one.why.replace(/\s+/g, ' ').trim().slice(0, 160) : null
    const next = ordered(said(put(put(copy(loaded.item), 'State', 'gone'), 'Since', stamp(w.now)), w, why ?? `gone by itself: not seen since ${when(sinceOf(one?.notSeenSince))} (${minutes} min of running time)`))
    const done = await save(next, loaded.text, w)
    if (done.ok) gone.push(valueOf(next, 'Id'))
  }
  for (const one of Array.isArray(body.fixed) ? body.fixed : []) {
    const loaded = await load(line(one?.id, 20), w, { kind: ['incident'] })
    if (!loaded.ok || stateOf(loaded.item) !== 'fix') continue
    const fix = valueOf(loaded.item, 'Fix')
    if (stateOf(w.store.items.get(fix ?? '') ?? { head: new Map() }) !== 'done') continue
    const next = ordered(said(put(put(copy(loaded.item), 'State', 'fixed'), 'Since', stamp(w.now)), w, `fixed: ${fix} is done and not seen since ${when(sinceOf(one?.notSeenSince))} (${minutes} min of running time)`))
    const done = await save(next, loaded.text, w)
    if (done.ok) fixed.push(valueOf(next, 'Id'))
  }
  const all = [...gone, ...fixed]
  return { ok: true, result: { gone, fixed, text: all.length === 0 ? 'No incident changed.' : `Gone by itself: ${gone.join(', ') || 'none'}; fixed: ${fixed.join(', ') || 'none'}.`, changed: all.length > 0 } }
}
/**
 * Start-up check, MUST 2 (the person's screenshot, 2026-11-05 23:23: Q666 asked about B1051 for 1 h 42 after B1051 was done): the
 * board's own withdrawal of an open ask routed to the person whose step is over. `withdraw` `[{ id }]`; each is checked here, not
 * trusted: an open ask, `Route: person`, about a step (its `Of`, else the first B<n> in its title) that is done or dropped. It is
 * withdrawn as the person's own pass does (`withdraw` with the person's role: the board runs as `server`, which `withdraw` refuses for an
 * ask another chat asked), the why "its step B<n> is done". Only the board (`server`). Answers the ids `withdrawn`.
 */
async function asksWithdrawn(body, w) {
  const withdrawn = []
  for (const one of Array.isArray(body.withdraw) ? body.withdraw : []) {
    const loaded = await load(line(one?.id, 20), w, { kind: ['ask'] })
    if (!loaded.ok || stateOf(loaded.item) !== 'open') continue
    // P5 (2026-11-09, still-true): the board's re-check of every item passes `anyRoute`: an ask of any Route about an ended step is stale, but
    // never what `stillTrueLeaves` names (the recap's asks, a taken-back one, popups, refine questions: the work API checks them again itself). Without it only the person's asks, as the start-up check sends them.
    if (body.anyRoute === true ? stillTrueLeaves(loaded.item) : valueOf(loaded.item, 'Route') !== 'person') continue
    const step = body.anyRoute === true ? stillTrueStep(loaded.item) : askStepOf(valueOf(loaded.item, 'Of'), valueOf(loaded.item, 'Title'))
    const state = step === null || !w.store.items.has(step) ? null : stateOf(w.store.items.get(step))
    if (state !== 'done' && state !== 'dropped') continue
    // The step must have ended after the ask was put: an ask that names an old done step as context is still a question.
    if (!(sinceMs(valueOf(w.store.items.get(step), 'Since')) > sinceMs(valueOf(loaded.item, 'Since')))) continue
    const done = await withdraw({ id: valueOf(loaded.item, 'Id'), why: `its step ${step} is ${state}${body.anyRoute === true ? ' (still-true)' : ''}` }, { ...w, role: 'person' })
    if (done.ok) withdrawn.push(valueOf(loaded.item, 'Id'))
  }
  return { ok: true, result: { withdrawn, text: withdrawn.length === 0 ? 'No ask withdrawn.' : `Withdrawn: ${withdrawn.join(', ')}.`, changed: withdrawn.length > 0 } }
}
/**
 * P5 (the review of 2026-11-11): the board's own mark of the Supervisor's alarm notes whose incidents are over (src/stillTrue.mjs), in ONE call.
 * `notes` the ids; each is checked here, not trusted (`noteCameDownWords`: an unread note Via supervisor whose every `Incidents` entry is fixed,
 * gone, closed or dropped), then marked read with its "came down: X1 fixed, X2 gone" in its History. Only the board (`server`); `read` itself stays
 * the person's. Answers the ids `read` and their words `whys`.
 */
async function notesCameDown(body, w) {
  const read = []
  const whys = {}
  for (const id of Array.isArray(body.notes) ? body.notes : []) {
    const loaded = await load(line(id, 20), w, { kind: ['note'] })
    if (!loaded.ok) continue
    const why = noteCameDownWords(loaded.item, w.store.items)
    if (why === null) continue
    const item = said(put(put(copy(loaded.item), 'State', 'read'), 'Since', stamp(w.now)), w, why)
    const done = await save(item, loaded.text, w)
    if (done.ok) {
      read.push(valueOf(item, 'Id'))
      whys[valueOf(item, 'Id')] = why
    }
  }
  return { ok: true, result: { read, whys, text: read.length === 0 ? 'No note came down.' : `Read: ${read.join(', ')}.`, changed: read.length > 0 } }
}
/** Signals change 6: the states an incident goes gone from (src/supervisor/gone.mjs GONE_FROM): never `fix`, whose step answers for it. */
const GONE_FROM = ['open', 'came back', 'with the supervisor', 'with the advisor']

/** The incident states `incidents-rekey` touches: the standing ones (rekey.mjs STANDING). */
const REKEY_STANDING = ['open', 'came back', 'with the advisor', 'with the supervisor', 'fix']

/**
 * The supervisor: the board's own pass over the incidents being fixed (from its reconcile): one whose Fix step is done
 * is fixed; one whose Fix step was dropped, or is gone, is open again. Answers the ids `fixed` and `reopened`.
 */
async function incidentsFixed(body, w) {
  const fixed = []
  const reopened = []
  const fixing = [...w.store.items.values()].filter(item => kindOf(item) === 'incident' && stateOf(item) === 'fix')
    .sort((a, b) => byId(valueOf(a, 'Id'), valueOf(b, 'Id')))
  for (const item of fixing) {
    const fix = valueOf(item, 'Fix')
    const step = fix === null ? undefined : w.store.items.get(fix)
    const state = step === undefined ? null : stateOf(step)
    if (state !== 'done' && state !== 'dropped' && step !== undefined) continue
    // Signals change 6 (Addendum 3): an incident of a rule is fixed only once its step is done AND its key went unseen for
    // the gone time: the supervisor's loop marks that (`incident-gone`). Only a sweep's (no rule looks for it) is fixed here
    // on its done step alone, as before.
    if (state === 'done' && (valueOf(item, 'Source') ?? 'sweep') !== 'sweep') continue
    const loaded = await load(valueOf(item, 'Id'), w, { kind: ['incident'] })
    if (!loaded.ok) continue
    const isDone = state === 'done'
    const why = isDone ? `fixed: ${fix} is done` : step === undefined ? `open again: its fix ${fix ?? '(none)'} is not in the store` : `open again: its fix ${fix} was dropped`
    const next = ordered(said(put(put(copy(loaded.item), 'State', isDone ? 'fixed' : 'open'), 'Since', stamp(w.now)), w, why))
    const done = await save(next, loaded.text, w)
    if (done.ok) (isDone ? fixed : reopened).push(valueOf(item, 'Id'))
  }
  // Signals change 3: an incident of a watch rule that is retired (unknown-lane, holder-not-running) and still open is
  // closed, with one line: the hand-over's own timers act on what it named.
  const closed = []
  const retired = [...w.store.items.values()].filter(item => kindOf(item) === 'incident' && RETIRED_WATCH_RULES.includes(valueOf(item, 'Source')) && !['fixed', 'closed', 'gone'].includes(stateOf(item)))
    .sort((a, b) => byId(valueOf(a, 'Id'), valueOf(b, 'Id')))
  for (const item of retired) {
    const loaded = await load(valueOf(item, 'Id'), w, { kind: ['incident'] })
    if (!loaded.ok) continue
    const next = ordered(said(put(put(copy(loaded.item), 'State', 'closed'), 'Since', stamp(w.now)), w, retiredWords(valueOf(item, 'Source'))))
    const done = await save(next, loaded.text, w)
    if (done.ok) closed.push(valueOf(item, 'Id'))
  }
  const all = [...fixed, ...reopened, ...closed]
  return { ok: true, result: { text: all.length === 0 ? 'No incident changed.' : `Fixed: ${fixed.join(', ') || 'none'}; open again: ${reopened.join(', ') || 'none'}${closed.length === 0 ? '' : `; closed (rule retired): ${closed.join(', ')}`}.`, fixed, reopened, closed, changed: all.length > 0 } }
}

const CHANGE = {
  asset,
  incident,
  'incident-fix': incidentFix,
  'incident-told': incidentTold,
  'incidents-fixed': incidentsFixed,
  'incidents-rekey': incidentsRekey,
  'incident-gone': incidentGone,
  'asks-withdrawn': asksWithdrawn,
  'notes-came-down': notesCameDown,
  take, step, ask, withdraw, note, words, 'rethink-hold': rethinkHold, 'rethink-free': rethinkFree, report, check, checked, recheck, new: make, queue, requeue, unqueue, pin, 'add-to-queue': addToQueue, 'remove-from-queue': removeFromQueue, 'retire-queue': retireQueue, close, drop, refine, refined, answer, tick, instruction, pull, advance,
  'turn-ended': turnEnded,
  'answered-in-chat': answeredInChat,
  read,
  block: (body, w) => blockOn(body, w, true),
  unblock: (body, w) => blockOn(body, w, false),
  delete: remove,
  'refine-answer': refineText,
  'refine-accept': refineText,
  undo,
  touches,
  rename,
  'leave-after': leaveAfter,
  'leave-undo': leaveChange,
  'leave-filed': leaveChange,
  'leave-end': leaveChange,
  'pause-all': pauseWrite,
  'resume-all': pauseWrite,
  resumed: pauseWrite,
  'end-resume': pauseWrite,
  overturn: recapAnswer,
  seen: recapAnswer,
  'approve-recaps': approveRecaps,
  'accept-cards': acceptCards,
  'popup-asks': popupAsks,
  'landed-waits': landedWaits,
  line: lineUp,
  'line-hold': lineHold,
  'line-said': lineSaid,
  'line-move': lineMove,
  'line-out': lineOut,
  'line-go': lineGo,
  'line-stopped': lineStopped,
  'line-landed': lineLanded,
  'line-returned': lineReturned,
  'holds-ended': holdsEnded,
  'recheck-stuck': recheckStuck,
  'recheck-base': recheckBase,
  'qa-task': qaTask,
  'qa-end': qaEnd,
  'partner-answer': partnerAnswer,
  escalate,
  autopilot,
  'autopilot-undo': autopilotUndo,
  'recap-answered': recapAnswered,
  'partner-answers': partnerSetting,
  'obsolete-check': obsoleteCheck,
  obsolete,
  'obsolete-close': obsoleteClose,
}
