// The worker board's server: one page, `GET /api/state`, `GET /api/picture`, `POST /api/say`,
// `POST /api/game` and, for the Workers mod, `POST /api/bridge/take`; on this machine only. B297: the work store's API,
// `POST /api/work` for the page and `POST /api/bridge/work` for the Workers mod's work tool.
//
//   node server.mjs                       real data
//   node server.mjs --demo --port 4311    made-up data from fixtures/, to judge the page without the real files
//   node server.mjs --launch-entry        writes this folder's entry into <project>\.claude\launch.json and ends
//   node server.mjs --port 4311 --history-from ..\worker-board\data
//                                         a second board next to the running one: it shows that one's history
//                                         and records none of its own
//
// The port: the board in the repository's main folder has the one of config.json (4310). Started from another
// working folder, a copy takes a port of its own by itself, the same one every time, and says which
// (src/ports.mjs); `--port` still wins.
//
// The Design tab adds `POST /api/design` and `POST /api/design/reference`: an idea becomes a picture made by Codex
// (src/codex.mjs), only on the person's click on the board's own page.
//
// It never prints or logs what a chat said. What is sent from the page will be typed into a chat that can change
// files, and `/api/game` starts a branch's game, so both are refused unless they come from the board's own page
// (see `mayUse` and `maySend`).

import './src/gitEnv.mjs' // first (F125)
import './src/testAppsHome.mjs' // a test board's app folders in Temp (B1789)
import { spawn } from 'node:child_process'
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { appendFileSync, closeSync, existsSync, openSync, readFileSync, rmSync } from 'node:fs'
import { appendFile, copyFile, mkdir, open, readdir, readFile, rename, rm, stat } from 'node:fs/promises'
import { createServer } from 'node:http'
import { constants as osConstants, cpus as osCpus, homedir, setPriority } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'


import { minutesOf } from './src/backlog.mjs'
import { answerReport, answerWhoami, appOfShown, bridgeNote, checkTake, checkTyped, clearRefusal, fitsMod, isUnknownSession, laneRole, messageText, modSaid, movedHere, noteCall, noteReport, noteWhoami, shownChats, shownSessions, sideWordsOf, whoamiOf, whoamiSession, withModHeader } from './src/bridge.mjs'
import { cardFiledUnder } from './src/chatCards.mjs'
import { hasCompactingMoved, hasMoved } from './src/chatReport.mjs'
import { landedLines, runningLanding } from './src/landing.mjs'
import { unknownFields } from './src/work/actions.mjs'
import { landedWaitOf } from './src/work/landedWait.mjs'
import { chatLogKeeper, isReadOut, leftSubjects } from './src/chatLogs.mjs'
import { backgroundOf } from './src/chatReport.mjs'
import { findCodex, makePicture } from './src/codex.mjs'
import { checkSetting, panelSettings, rebuildsApproved, settingChanged, settingNow, TEST_SLOTS_ELSEWHERE, TEST_SLOTS_KEYS, testSlotsNow, testSlotsWhy } from './src/boardSettings.mjs'
import { mainAskWords } from './src/work/autopilot.mjs'
import { askCardOf, notesToMain } from './src/work/lists.mjs'
import { plainName } from './src/work/names.mjs'
import { listRetros, mayRun, readRetro, retroWords, runView, strandedWord } from './src/retro.mjs'
import { cpuLimiter, helperMask, levelWho, isFreshStart, logicalCores, powershell, sessionsOfCards, sessionsOfTranscripts, windowsProcesses } from './src/cpu.mjs'
import { EVERY_MS as LAG_EVERY_MS, lagRecorder, nvidiaGpu, probeChild, threadsOf } from './src/lag.mjs'
import { endAwayAtShutdown, keepers, leftoverFile, WORK_PAIR_NAME } from './src/away.mjs'
import { landingInFlight, workAwake, workInFlight } from './src/workAwake.mjs'
import { awayBackKeeper, awayBackRecords } from './src/awayBack.mjs'
import { masksOf, modeFileOf, modeWriter, TOPOLOGY_SCRIPT, topologyOf, writesModeOf } from './src/cpuTopology.mjs'
import { BrokenConfig, configProblem, readProviders, settingFileFor, settingsFileOf, firstStart, followApp, isOwnWork, loadConfig, namesPartner, ownMapNow, projectFile, workFolder } from './src/config.mjs'
// T5.2 P2: where the project's things live (the chats' home, the data home, the stored paths): one table, today's paths with the settings empty.
import { fixHomeFile, homeFilesNow } from './src/homeFiles.mjs'
import { assetsOf, backlogViewOf, chatFile, chatHomeOf, storedOfChatPath, chatsFolderOf, dataOf, keepAwakeDirOf, localFile, picturesOf, resolveStored, retroFolderOf, retroSkillOf, routineFolderOf, storedOfWholePath, wordsPath } from './src/projectPaths.mjs'
import { REFERENCE_BYTES, ideasFolder, referencesFolder, checkDesign, designActivity, designState, picturesActivity, inTurn, parseDesignSettings, promptFor } from './src/design.mjs'
import { bugsState, fileBug, waitingFolder } from './src/bugs.mjs'
import { ideasFile, ideasOver, placeReferences } from './src/ideas.mjs'
import { REST_LIMIT_MS, boardView, countedLater, guardedRun, keptStart, lastStopOf, leavingNoticeMs, namedCut, openWork, restLine, stopWhy, waitedWork, writeStop } from './src/boardSelf.mjs'
import { START_ANEW, keep, startEnv } from './src/keeper.mjs'
import { SHUTDOWN_REASON_WORDS, shutdownReason, shutdownSign, shutdownView } from './src/shutdown.mjs'
import { boardAddress, gamePortFor, workerPort, boardsFile, readBoards, recordingBoardPort, launchEntry, registerHome, resolvePort, withEntry } from './src/ports.mjs'
import { findClaude, marketsFile, modVersions, pluginsFile } from './src/setup.mjs'
import { dayRecaps } from './src/dayRecap.mjs'
import { dayOf, doneSteps, isDay, lastDays, recapText, stepsOfDay } from './src/work/doneDays.mjs'
import { makeProject } from './src/newProject.mjs'
import { readHead } from './src/files.mjs'
import { chatsByRole, oldModNeed } from './src/oldMods.mjs'
import { cached, gitRunner, readBranches } from './src/folders.mjs'
import { checkGame, createGames, folderPlace, gameLauncher } from './src/games.mjs'
import { gapsNow, keptSinceJump, readAfterSleep } from './src/afterSleep.mjs'
import { parseHistory } from './src/history.mjs'
import { hearingLog, seedHeldCalls, sentAtOf } from './src/hearing.mjs'
import { callTracer, outsideCall, pcTop, runLaterOf, slowCause, timed, waitPart } from './src/callTrace.mjs'
import { stallLog, watchLoop } from './src/stalls.mjs'
import { rebuildMarks } from './src/rebuildMarks.mjs'
import { callFrom, workCallRecord } from './src/workCalls.mjs'
import { KEPT_STATE_MS, keptStateWhy } from './src/keptState.mjs'
import { keptDecideWhy, keptFacts, pausedTold } from './src/work/keptDecide.mjs'
import { readReports, reportsSaver } from './src/reportsKept.mjs'
import { seenFromState } from './src/finished.mjs'
import { areaOf, freshScan, keptTasks, listText, readOn, withStepSizes } from './src/taskTimes.mjs'
import { sizeOf } from './src/work/held.mjs'
import { createSpendingCollector } from './src/work/routing/collector.mjs'
import { readRoutingRecord } from './src/work/routing/records.mjs'
import { parseRoutingPolicy } from './src/work/routing/policy.mjs'
import { adoptPicture, findDemo, findPicture, readDemo, writeFeedback, PICTURE_BYTES as SHOWN_PICTURE_BYTES, pictureProblem, pictureTooBig, shownFolders, shownRoots } from './src/pictures.mjs'
import { recapFeedbackWords, recapRoundWords, answerWords, boardLanes, checkSay, fileInstructions, focusWords, goalStepFor, goalStepOf, recommendYesAnswer, obsoleteWords, recommendYesOf, reportedBackgroundDue, resumesDue, sayStopWords, spawnWhenAlone, wakesStopped, withInstruction, workWords } from './src/say.mjs'
import { keepTalkPicture } from './src/talkPicture.mjs'
import { firstLook, refineQueue, refineWhenDue } from './src/refineGate.mjs'
import { recheckText, roundText, roundsNow } from './src/rounds.mjs'
import { cpuOff } from './src/testApps.mjs'
import { editStep, settleByBoard } from './src/tick.mjs'
import { editThread, fixesToTell, strandedToTell } from './src/brainstorm.mjs'
import { CLASH, brainstormClickOf, clickIdOf, clickLedger, hhmm, movedOn, oneClick, retryClick } from './src/clicks.mjs'
import { addDoneWhenStep, addPartStep, changeGoalsFile, editGoals, keepGoalWords, setBackup, setGoalSteps } from './src/goalsWrite.mjs'
import { parseGoals } from './src/goals.mjs'
import { activityFor, askToStep, missingToSteps, stepMadeFrom } from './src/goalSteps.mjs'
import { PLAN_MOVES, planDecide } from './src/planMoves.mjs'
import { checkSend, roundPage, rowsOf as rowsOfDemo, stampOf, withRound, wordsOfRound } from './src/demoFeedback.mjs'
import { FOCUS_DRAFTS, FOCUS_MOVES, backupDue, demoAgain, evaluationsAgain, evaluationsMode, evaluationsRunning, focusAllDone, focusMove, goalChecked, goalReopened, guardGoal, guardTrips, guardsAsking, partDropRefusal, rethinkTalkWords, startEvaluation, undoLine } from './src/focus.mjs'
import { goalsToFree, rethinkHolds } from './src/work/rethink.mjs'
import { rowWordsOf, rowWordsText } from './src/work/rowWords.mjs'
import { PARTNER_MODES, effortBack, fableBack, partnerEffortWords } from './src/partnerEffort.mjs'
import { evaluationFor } from './src/goalGuard.mjs'
import { guardWaiting, keepTripped, lookAtWaiting } from './src/guardWaiting.mjs'
import { appChatsKeptOf, keptRows, productPlanFile, readMove, recapRowsNow } from './src/sources.mjs'
import { backgroundRunning, parseTail, readTail } from './src/transcript.mjs'
import { modAtLeast } from './src/clearOwed.mjs'
import { ARCHIVE_MOD, archiveJobId, archivedBy, hasNothingUncommitted, replacedChats } from './src/replacedChats.mjs'
import { keptReadings as keptLimitReadings, readingOfAnswer } from './src/limits.mjs'
import { keptReadingsForWrite, readingsKeeper, writeBackReadings } from './src/limitReadings.mjs'
import { readSetup, setupAction, startSetup, FINISHED as SETUP_FINISHED } from './src/providers/setup.mjs'
import { providerCards, mayUse as mayUseProvider, verifyOne, checkKey } from './src/providers/choose.mjs'
import { KEY_VARIABLE, keyChecked, saveKey } from './src/providers/elevenlabs-key.mjs'
import { ASSET_KINDS, PROVIDERS, checkProvidersFull, providerFor } from './src/providers/index.mjs'
import { assetReader, listAssets } from './src/assets.mjs'
import { assetQueue, providerAskTitle } from './src/assetQueue.mjs'
import { titleProblem } from './src/work/askWords.mjs'
import { recapRoundDue } from './src/recapCard.mjs'
import { fullStepOf, lightState } from './src/state.mjs'
import { holdBuild, stateThread } from './src/stateThread.mjs'
import { buildFrom } from './src/stateBuild.mjs'
import { minuteKeeper, stabilityKeeper } from './src/stability.mjs'
import { handedWithStatuses } from './src/chatStatus.mjs'
import { withRefineQueue } from './src/work/advisorWork.mjs'
import { WAKES_AFTER, isReadAction, keepPersonAction, lineSwitchOf, workApi } from './src/work/api.mjs'
import { effortOf, setsRefusedOf } from './src/work/effort.mjs'
import { PAUSE_FILE, chatsAsking, chatsWithoutProcess, checkpointOf, isHolding, isWakeLook, parsePause, pauseAnswer, resumeEnds, resumeRetypeTo, resumeTypeTo, withAway } from './src/work/pause.mjs'
import { allowCodeJobs, codeJobsView, readCodeJobs, taskWords } from './src/codeJobs.mjs'
import { partnerWhy } from './src/partnerWhy.mjs'
import { OWNER_JOB, OWNER_ROLE, ownerFirst, ownerStartWords, talkPartnerOf } from './src/talkPartner.mjs'
import { HAND_LINE, isAppId as isHandAppId, STOP_MOD, handJobs, handResults, isForHandsYet, isHandWord, isMootSpawn, isTaskStopWord, isWaitingSpawn, mootWhy, maySend, nextSpawn, nextWorker, notFoundIds, usableTasks, aboveLimitWhy, rememberNotFound, notFoundOf, stopSettleWhy, stopStep, stopTaskOf, atRest, usageDue, workerNames } from './src/hands.mjs'
import { HANDS_GONE_MS, OPEN_CHECK_MS, OPEN_FIRST_MS, chatToOpen, handsGone, isFolder, isProgram, newestSender, openChat } from './src/opener.mjs'
import { BOARD_KEY, SLOW_START_WHY, WAKE_JOB, WORDS_LINE, claim as claimWake, isSlowStart, outcomeOf as wakeOutcomeOf, emptyWakes, handMayTakeOver, inFirstTurn, isWakeOnItsWay, launchPlan, takeLine, wakeCarriedTake, failedToSend as wakeFailedToSend, givenBack as wakeGivenBack, handTried, carrierWords, carryAfterSilent, carryPlan, heard as wakeHeard, heardClaim as wakeHeardClaim, newSpell, nextPath as wakeNextPath, nobodyRunsSpell, pass as wakeVerdicts, pathsOf as wakePathsOf, reopenLanesOf, noteRun as wakeNoteRun, personAgain, readWakes, reopenSpells as wakeReopen, rowOf as wakeRow, sent as wakeSent, spellOf, triedWords, turnEnded as wakeTurnEnded, verdictMsOf, wakeJobId, wakeNeeds, wakesSaver } from './src/wake.mjs'
import { wakeIdsOf } from './src/ownChat.mjs'
import { markOf, ownAppIdOf } from './src/work/leaving.mjs'
import { leavePass, leaveUndo } from './src/work/leavePass.mjs'
import { isHeldForLink, linkGoneNames, wordLanesOf } from './src/modGone.mjs'
import { CARRY_BY_MODEL, COURIER, NO_HANDS_MS, isCarriedWord, isSendThatWent, noHandsOf, carryPaused, closeWay, mainCoversResume, PROBE_JOB, PROBE_LINE, canCarry, carriedChats, freeChatOf, carrierOf, carryCloses, carryTurnBegan, carryWord, carryingOf, courierAlive, courierSends, dueEntry, dueOf, isCarryWord, isSendRefusal, handRefused, keepHandWent, noteHandRefused, noteHandRefusedAlone, noteHandSent, noteSendLifted, noteSendRefused, probeDue, sendsRefusedOf } from './src/wakeCarry.mjs'
import { AGAIN_BY, FREE_KINDS, WAITS_KEEP_MS, lastGoodWaits, splitSeen, stuckTalksOf, waitsOf } from './src/waitLine.mjs'
import { goLiveNow, landingRestarts, landingRuns, lockHolder, lockPidOf, STALE_LOCK_MS } from './src/landing.mjs'
import { startDailySteps } from './src/goliveDailySteps.mjs'
import { gitCall, goliveRunner, LINE_EVERY_MS, lineApply, lineReads, modeLevel } from './src/goliveRunner.mjs'
import { awakeRecordOf, lineFileOf } from './src/work/goliveLine.mjs'
import { goFileOf } from './src/work/goliveGo.mjs'
import { patientReportCheck } from './src/work/check.mjs'
import { ownerRule } from './src/testOwner.mjs'
import { readTestQueue, testQueueKeeper, TEST_READ_EVERY_MS, TEST_READ_JOB } from './src/testQueue.mjs'
import { deliverWork, mayWake, pullFor, sendOnce, sendWord } from './src/work/deliver.mjs'
import { listedWhere, parseList, readAccountFolders } from './src/appChats.mjs'
import { SIDE_CHATS_FILE, SIDE_WORD, sideChatsOf, sideFullMarkOf, sideKeepOf, sideKeptFor, sideKeptOf, sideKeyOf, sideSessionOf, sideWordFor, sideWordOf } from './src/work/sideWord.mjs'
import { accountWatch } from './src/appAccount.mjs'
import { asksOf, checkLaneOf, liftBan } from './src/startupCheck.mjs'
import { createChecker } from './src/startupCheckRun.mjs'
import { stillTruePass } from './src/stillTrue.mjs'
import { HANDOVER_COMMAND, envelopesOf, onSequence, outcomeOf, stagesOf } from './src/work/handover.mjs'
import { addStages, closeClearOnly, deliverAndPass, handOut, handOver, handoverPass, inTurn as handoverTurn, settle as settleEnvelope } from './src/work/handoverBoard.mjs'
import { coalesce } from './src/work/again.mjs'
import { REFUSED_MS, SUPERVISOR_RULES, SUPERVISOR_RULE_KEYS, claimFileOf, claimPorts, closeLeaked, closeWordsIn, createSupervisor, incidentCards, loopGate, loopNoWhy, loopOwner, owedStretch, replacesOnGain, syncPorts, syncRuns, tokensOfTurn, wordJudge } from './src/supervisor/index.mjs'
import { FILES as WORKTREE_FILES, cleanLeftover, stepLeftovers } from './src/work/worktrees.mjs'
import { followRenames } from './src/work/rename.mjs'
import { standardHold } from './src/work/standardHold.mjs'
import { itemsOf, storeKeeper } from './src/work/read.mjs'
import { requestKeeper } from './src/work/requests.mjs'
import { readAutopilotClearedFile, readItemFile, readLeavingFile, readObsoleteFile, readStore } from './src/work/store.mjs'
import { obsoleteView, openItemsOf } from './src/work/obsolete.mjs'
import { evidenceLanes, obsoleteEvidence } from './src/work/obsoleteEvidence.mjs'
import { giveBackHeld, stoppedChats, takeFor } from './src/work/outboxSweep.mjs'
import { UNREAD, dismissCopied, fileStore, isLate, memoryStore, outboxKnown, outboxNow, tick, unreadWhy } from './src/store.mjs'
import { loads, readVersion } from './src/version.mjs'
import { activePages, blockersOf, reportedNotLogged, selfUpdater } from './src/selfUpdate.mjs'
import { findGameFile } from './src/gameFile.mjs'
import { absentAs, readKept, sweepBeside, writeAtomic, writeUnflushed } from './src/write.mjs'
import { readOwed } from './src/owedRead.mjs'
import { claimUntilWritten } from './src/bridgeClaim.mjs'
import { afterError, failingLine, fileLog, loopRecord, restBeforeEnd, settleWithin } from './src/loops.mjs'
import { fileHolders } from './src/work/holders.mjs'
import { isNoBranch } from './src/work/noBranch.mjs'
import { ranDirectly } from './src/startedDirectly.mjs' // B1689: the one started-directly rule

// F24b (2026-11-14, chat 1's diagnosis): a chat's mod (re)started the board and Windows handed the chat's CPU "Low" on to it: Idle
// priority on two cores that carry a hundred processes, so the board's thread got no CPU at all (the page in 8-11 s, /api/state in 30 s).
// The keeper and the board take Normal back as their first act, before anything waits on a starved thread; the cores come back in
// the CPU job's first pass (src/cpu.mjs once(): the board's own changes first, before the listing).
try {
  setPriority(osConstants.priority.PRIORITY_NORMAL)
} catch {
  // not allowed here: the CPU job tries again with Windows' own tools
}

const HERE = dirname(fileURLToPath(import.meta.url))

/**
 * Chat 1's core review of the combo (2026-11-30): the go-live line's git for `branch` in `cwd`: origin's head of it (ls-remote) and the
 * worktrees that hold it, `{ remoteHead, worktrees }`, or `{ error }`. B1718 (chat 1's review, finding 3): the one network git inside a
 * work call, each command timed as the wait `git` (callTrace.mjs), so a slow GitHub reads as git, not "cause not known". `git` the tests'.
 */
export async function lineGitIn({ branch }, { timeout, cwd, git = gitCall } = {}) {
  if (!/^[A-Za-z0-9._][A-Za-z0-9._/-]*$/.test(branch)) return { remoteHead: null, worktrees: [] }
  const remote = await waitPart('git', () => git(['ls-remote', 'origin', `refs/heads/${branch}`], { cwd, timeout }))
  if (remote.code !== 0) return { error: `git ls-remote: ${remote.err || remote.code}` }
  const listed = await waitPart('git', () => git(['worktree', 'list', '--porcelain'], { cwd, timeout }))
  if (listed.code !== 0) return { error: `git worktree list: ${listed.err || listed.code}` }
  const worktrees = listed.out.split(/\r?\n\r?\n/).filter(block => block.split(/\r?\n/).includes(`branch refs/heads/${branch}`))
    .map(block => block.split(/\r?\n/).find(one => one.startsWith('worktree '))?.slice('worktree '.length)).filter(Boolean)
  return { remoteHead: remote.out.split(/\s+/)[0] || null, worktrees }
}
/** The board's own writes into the product plan (src/planWrite.mjs): a data file, so the record survives a restart. */
const PLAN_WRITES_FILE = join(HERE, 'data', 'plan-writes.json')
/** Never 0.0.0.0: the board shows private chats and can type into one. */
const HOST = '127.0.0.1'
const BODY_BYTES = 16 * 1024
const PICTURE_BYTES = REFERENCE_BYTES
const FOLDERS_MS = 60_000
// B917 (X93): 2 s rarely covered the chats' 5-second pings and the page's 10-second polls (207 rebuilds in 10 min on
// 2026-11-02); every change through the board still resets it, so a change shows at once.
const STATE_MS = Number(process.env.WORKER_BOARD_STATE_MS) > 0 ? Number(process.env.WORKER_BOARD_STATE_MS) : 5_000
/**
 * B1011: a test's file that gets one line for each rebuild of the state, so a copy of the board shows end to end what forces a
 * rebuild (with WORKER_BOARD_STATE_MS long, only a reset does). '' (none) on a real board.
 */
const READ_LOG = process.env.WORKER_BOARD_READ_LOG ?? ''
/** B1579: the tests' log of what each build hands the state thread (one JSON line per build); '' (none) on a real board. */
const SENT_LOG = process.env.WORKER_BOARD_SENT_LOG ?? ''
/** Light state: what `GET /api/step?id=` takes, a step's key: its id (B12), or "<activity>:<place>" for an old line without one. */
const STEP_KEY = /^(?:[A-Za-z][A-Za-z0-9-]{0,40}|\d{1,4}:\d{1,5})$/
/**
 * Clear after each step: a session the board shows under no name is read anew at most this often (src/bridge.mjs). B1502: not
 * one whose chat's card chain ends at it (`movedHere`): that is the chat after its clear, checked against the kept state.
 * F166 (chat 1, 2026-12-11): a board copy's env alone may shorten it (WORKER_BOARD_FRESH_MS, a time over 0, as WORKER_BOARD_TICK_MS),
 * for test/rebuildsBoard.test.mjs; no config or land.ps1 sets it, so a real board keeps 30 s (also for a value that is no finite time over 0).
 */
const FRESH_ENV = Number(process.env.WORKER_BOARD_FRESH_MS)
const FRESH_MS = Number.isFinite(FRESH_ENV) && FRESH_ENV > 0 ? FRESH_ENV : 30_000
/** 2026-10-28: how soon a whoami of a session the board shows under no name reads the state anew. */
const WHO_FRESH_MS = 1_000
const TICK_MS = Number(process.env.WORKER_BOARD_TICK_MS) > 0 ? Number(process.env.WORKER_BOARD_TICK_MS) : 60_000
/**
 * B760: a test's whole read of the board's state and of the store made slow (as on the busy PC of 2026-10-27, X89), so a
 * copy of the board shows end to end that a chat's ping and work health never wait for one. 0 (none) on a real board.
 */
const READ_DELAY_MS = Number(process.env.WORKER_BOARD_READ_DELAY_MS) > 0 ? Number(process.env.WORKER_BOARD_READ_DELAY_MS) : 0
const slowRead = () => (READ_DELAY_MS > 0 ? new Promise(done => setTimeout(done, READ_DELAY_MS)) : undefined)
/** F156: how long a test's hold (below) may last before it fails loudly, and how often it looks at its file. */
const HOLD_CAP_MS = 60_000
const HOLD_LOOK_MS = 20
/** F156: the exit code of a board whose leave hold was never let go: not START_ANEW, so its keeper and the test see the failure. */
const LEAVE_HOLD_FAILED = 1
/** F156: true once `file` is gone; false when it is still there after HOLD_CAP_MS. */
const heldUntilGone = async file => {
  for (const end = performance.now() + HOLD_CAP_MS; existsSync(file);) {
    if (performance.now() >= end) return false
    await new Promise(done => setTimeout(done, HOLD_LOOK_MS))
  }
  return true
}
/**
 * F156: a test's hold on the board's whole read of its state: while the file WORKER_BOARD_READ_HOLD names is there, a read
 * waits, so a read the test started is still under way when its next call arrives, however busy the PC is (a fixed delay was
 * outrun under load). It throws after HOLD_CAP_MS. Unset (none) on a real board: it does nothing at all.
 */
const READ_HOLD = process.env.WORKER_BOARD_READ_HOLD ?? ''
const readHold = async () => {
  if (READ_HOLD === '') return
  if (!await heldUntilGone(READ_HOLD)) throw new Error(`F156: the read hold was never let go (${READ_HOLD} is still there after ${HOLD_CAP_MS / 1000} s)`)
}
/**
 * F156: a test's hold on the board's exit once it leaves (a restart or a shut down): while the file WORKER_BOARD_LEAVE_HOLD
 * names is there, the board keeps answering `leaving`, so a test on a busy PC sees that state before the board ends. After
 * HOLD_CAP_MS it says so and ends with LEAVE_HOLD_FAILED. Unset (none) on a real board: it does nothing at all.
 */
const LEAVE_HOLD = process.env.WORKER_BOARD_LEAVE_HOLD ?? ''
const leaveHold = async () => {
  if (LEAVE_HOLD === '' || await heldUntilGone(LEAVE_HOLD)) return
  console.log(`F156: the leave hold was never let go (${LEAVE_HOLD} is still there after ${HOLD_CAP_MS / 1000} s); the board ends with ${LEAVE_HOLD_FAILED}.`)
  process.exit(LEAVE_HOLD_FAILED)
}
/** B1726: a test's slow run after an answer, for the running-board checks and the measure: 0 (none) on a real board. */
const AFTER_ANSWER_DELAY_MS = Number(process.env.WORKER_BOARD_AFTER_ANSWER_DELAY_MS) > 0 ? Number(process.env.WORKER_BOARD_AFTER_ANSWER_DELAY_MS) : 0
/**
 * B934: a test's state rebuild that holds the event loop this long (as the stalls of 2026-11-02 did, X93), so a copy of the
 * board shows end to end that its stall log names the rebuild. 0 (none) on a real board.
 */
const READ_BLOCK_MS = Number(process.env.WORKER_BOARD_READ_BLOCK_MS) > 0 ? Number(process.env.WORKER_BOARD_READ_BLOCK_MS) : 0
const blockRead = () => {
  for (const end = Date.now() + READ_BLOCK_MS; Date.now() < end;) { /* held, as a long synchronous read holds it */ }
}
/** T9.3 part 1: how often the board checks whether each kind of asset's provider can work. */
const PROVIDERS_MS = 10 * 60_000
/** Part C of the asset providers: how often the board looks at the asset requests (a `work asset` looks at once too). */
const ASSETS_MS = 15_000
/** B142: how long the board's look at its folder's version is kept. */
const VERSION_MS = 30_000
const HISTORY_BYTES = 8 * 1024 * 1024

const FILES = {
  '/board.css': ['board.css', 'text/css; charset=utf-8'],
  '/board.js': ['board.js', 'text/javascript; charset=utf-8'],
  '/spending.js': ['spending.js', 'text/javascript; charset=utf-8'],
  // The Retrospective tab (chat 1's brief, 2026-11-27): its own script, as the Spending tab's.
  '/retro.js': ['retro.js', 'text/javascript; charset=utf-8'],
}
// B348: the help tour's six pictures, by name only. B375: drawings of the board (tools/help-pictures.mjs), as SVG.
for (const name of ['1-install', '2-initialise', '3-talk', '4-go', '5-workers', '6-check']) {
  FILES[`/help/${name}.svg`] = [join('help', `${name}.svg`), 'image/svg+xml']
}

// T2.1 part B: the logos of the asset providers' cards, by name only.
for (const name of ['openai.svg', 'elevenlabs.svg', 'library.svg', 'manual.svg', 'suno.png']) {
  FILES[`/providers/${name}`] = [join('providers', name), name.endsWith('.svg') ? 'image/svg+xml' : 'image/png']
}

// The page may load its own script and style sheet, talk to its own server, and show pictures it fetched from
// that server. Nothing else, so words from a chat that end up on the page can never run as code or call out.
const PAGE_RULES = [
  "default-src 'none'", "script-src 'self'", "style-src 'self'", "connect-src 'self'", "img-src 'self' blob:",
  "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'",
].join('; ')

function send(res, status, type, body, extra = {}) {
  res.writeHead(status, {
    'Content-Type': type,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    ...extra,
  })
  res.end(body)
}

const refuse = (res, status, why) => send(res, status, 'text/plain; charset=utf-8', `${why}\n`)
const json = (res, value) => send(res, 200, 'application/json; charset=utf-8', JSON.stringify(value))

function sameText(a, b) {
  const left = Buffer.from(String(a))
  const right = Buffer.from(String(b))
  return left.length === right.length && timingSafeEqual(left, right)
}

/** The body as text, or null when it is larger than the board accepts. */
function readBody(req) {
  return new Promise(done => {
    const chunks = []
    let size = 0
    req.on('data', chunk => {
      size += chunk.length
      if (size <= BODY_BYTES) chunks.push(chunk)
      else if (size > 64 * BODY_BYTES) req.destroy()
    })
    req.on('end', () => done(size > BODY_BYTES ? null : Buffer.concat(chunks).toString('utf8')))
    req.on('close', () => done(null))
  })
}

/** The body as bytes, or null when it is larger than `most`. */
function readBytes(req, most) {
  return new Promise(done => {
    const chunks = []
    let size = 0
    req.on('data', chunk => {
      size += chunk.length
      if (size <= most) chunks.push(chunk)
      else if (size > 4 * most) req.destroy()
    })
    req.on('end', () => done(size > most ? null : Buffer.concat(chunks)))
    req.on('close', () => done(null))
  })
}

/** The kind of picture some bytes are, by how they begin: never by what the sender calls them. */
export function pictureKind(bytes) {
  if (bytes.length >= 8 && bytes.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))) return 'png'
  if (bytes.length >= 3 && bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return 'jpg'
  if (bytes.length >= 12 && bytes.subarray(0, 4).toString('latin1') === 'RIFF' && bytes.subarray(8, 12).toString('latin1') === 'WEBP') return 'webp'
  return null
}

/**
 * B539: every POST route of the board, with how it is asked (`kind`: the Workers mod's `bridge` with its key, a
 * `picture` or `json` of the board's own page with its token) and whether the loop lock guards it (B488, B529): `lock`
 * is refused with 409 on a board process that does not run the loops, naming the page of the one that does; `free`
 * says why this process may do it itself. A route that is not here is not served (test/routeGuards.test.mjs).
 */
export const POST_ROUTES = Object.freeze({
  '/api/bridge/take': { kind: 'bridge', guard: 'lock' },
  // B753: the board's hands in code: a running chat's Workers mod claims the start, wake and resume jobs and says what it sent.
  '/api/bridge/hands': { kind: 'bridge', guard: 'lock' },
  '/api/bridge/hands-done': { kind: 'bridge', guard: 'lock' },
  // F17: the scheduled courier (tools/wake-courier.md): the wakes no awake chat carries, and its word that it sent them.
  '/api/bridge/wakes-due': { kind: 'bridge', guard: 'lock' },
  '/api/bridge/wakes-sent': { kind: 'bridge', guard: 'lock' },
  '/api/bridge/work': { kind: 'bridge', guard: 'lock' },
  '/api/bridge/typed': { kind: 'bridge', guard: 'lock' },
  '/api/bridge/report': { kind: 'bridge', guard: 'free', why: 'the chat\'s turn state, kept in memory only; the hand-out it wakes runs on the holder only' },
  '/api/bridge/whoami': { kind: 'bridge', guard: 'free', why: 'only reads: the name the board shows a session under and where its card is filed; it writes nothing' },
  '/api/design/reference': { kind: 'picture', guard: 'lock' },
  // B856: the Bugs tab: a screenshot waits in the picture folder's bugs/_new, and a report files a step with it.
  '/api/bugs/picture': { kind: 'picture', guard: 'lock' },
  '/api/talk/picture': { kind: 'picture', guard: 'lock' },
  '/api/say': { kind: 'json', guard: 'lock' },
  '/api/design': { kind: 'json', guard: 'lock' },
  '/api/bugs': { kind: 'json', guard: 'lock' },
  '/api/backlog': { kind: 'json', guard: 'lock' },
  '/api/goals': { kind: 'json', guard: 'lock' },
  '/api/plan': { kind: 'json', guard: 'lock' },
  '/api/brainstorm': { kind: 'json', guard: 'lock' },
  '/api/work': { kind: 'json', guard: 'lock' },
  // B860: the person's feedback on a goal demo's parts: feedback.json beside the demo, words on its step, one word to the partner.
  '/api/demo-feedback': { kind: 'json', guard: 'lock' },
  '/api/settings': { kind: 'json', guard: 'lock' },
  // Asset providers (spec 2026-11-01, part A): Verify, use and the key of a provider, on the Settings tab.
  '/api/providers': { kind: 'json', guard: 'lock' },
  // Asset providers, part D: the new board's first-run setup (src/providers/setup.mjs).
  '/api/setup': { kind: 'json', guard: 'lock' },
  '/api/game': { kind: 'json', guard: 'free', why: 'starts or stops a game process of this board\'s own; writes nothing of the project' },
  // The Retrospective tab's button: one word to the main chat into the outbox, and data/retro-run.json.
  '/api/retro-run': { kind: 'json', guard: 'lock' },
  '/api/cpu': { kind: 'json', guard: 'free', why: 'the CPU level kept in this board folder\'s own data, not the project\'s' },
  // Away part 6: the person's Seen on the summary of the last Away (src/awayBack.mjs).
  '/api/away-back/seen': { kind: 'json', guard: 'free', why: 'the summary of the last Away, kept in this board folder\'s own data beside cpu.json, not the project\'s' },
  // B767: the setup check's Allow: the missing tool rules into the project's own settings, on the person's click.
  '/api/code-jobs': { kind: 'json', guard: 'lock' },
  // T5.2 A6b: a home file's amber line, Write again or Copy this PC's into the template, on the person's click.
  '/api/home-file': { kind: 'json', guard: 'lock' },
  '/api/new-project': { kind: 'json', guard: 'free', why: 'makes another project\'s folder, one at a time; writes nothing of this project' },
  '/api/restart': { kind: 'json', guard: 'free', why: 'starts this process itself anew' },
  // The start-up check (2026-11-05): the Overview's Check everything. Only the board that runs the loops writes what the check fixes.
  '/api/check': { kind: 'json', guard: 'lock' },
})

/**
 * Away part 6: the two routes of the summary of the last Away, from its keeper (src/awayBack.mjs), or null on a board that keeps none (not
 * the mode writer): then GET gives null and Seen 409. Seen names the summary it marks (`{ to }`). The clean-up's review 3: GET says
 * `building`, whether a build for a newer end is queued or running, so the card keeps "being made" while it is.
 */
export function awayBackRoutes(keeper) {
  return {
    awayBack: async () => {
      const summary = keeper === null ? null : await keeper.view()
      if (summary === null || typeof summary !== 'object') return summary ?? null
      const building = keeper.building?.() ?? null
      return { ...summary, building: Number.isFinite(building) && building > summary.to }
    },
    awayBackSeen: async body => (keeper === null ? { ok: false, status: 409, why: 'Only the PC\'s first board keeps the summary of an Away.' } : keeper.seen(body)),
  }
}

/**
 * The server, not yet listening. Handed in, so the tests need no real files:
 *   `getState()`       the `/api/state` object
 *   `versionLight()`   B1771: `{ version: { commit, since, canRestart }, unread }`, what the process knows of itself without a state build (`GET /api/version`)
 *   `stateSent(ms)`    B1579: how long the state's JSON took (the rebuild marks)
 *   `step(key)`        light state: one step's full row of the backlog by its key (B12), as the state had it before it
 *                      went light; null for a key the board does not hold
 *   `say(body)`        checks and keeps what the page sent: `{ ok: true, message }` or `{ ok: false, status, why }`
 *   `picture(path)`    a picture the board may show: `{ type, body }`, or null
 *   `game(body)`       starts or stops a branch's game: `{ ok: true, result }` or `{ ok: false, status, why }`
 *   `take(body)`       hands the mod what waits for its chat, the same shape; only with `bridgeKey`
 *   `typed(body)`      takes the mod's word on what it typed, the same shape; only with `bridgeKey`
 *   `whoami(body)`     2026-10-28: names a session ({ name, role, card }), the same shape; only with `bridgeKey`
 *   `design(body)`     the Design tab's calls (make a picture, change it, agree, ask for the step), the same shape
 *   `reference(bytes)` keeps a reference picture the person added to an idea, the same shape
 *   `bugs(body)`       B856: the Bugs tab's report of a bug (files a step with its pictures), the same shape
 *   `bugPicture(bytes)` B856: keeps a screenshot the person added to a report of a bug, the same shape
 *   `talkPicture(bytes)` keeps a picture the person pasted into Talk to Main (B167), the same shape
 *   `goals(body)`      one change to the goal map (B256), the same shape; Focus 2: also a move of the Focus page
 *   `plan(body)`       2026-10-24: a move of the Vision tab, a word to the partner on the plan's own way, the same shape
 *   `work(body)`       B297: one action of the page on the work store (work/api.mjs), the same shape
 *   `bridgeWork(body)` B297: one action of a chat's work tool, the same shape; only with `bridgeKey`
 *   `cpu(body)`        B311: the level of "CPU for Claude" ({ level }), the same shape
 *   `codeJobs(body)`   B767: the setup check's Allow ({ action: 'allow' }), the same shape
 *   `mayWrite()`       B529: null while this process may take the page's writes, else why not (refused with 409)
 *   `heardActive(h)`   signals change 5: the X-Board-Active header of the page's poll of /api/state (null when none)
 */
export function createBoard({
  token, getState, versionLight = null, stateSent = () => {}, say, picture = async () => null, demo = async () => null, gameFile = async () => null, publicDir = join(HERE, 'public'),
  game = async () => ({ ok: false, status: 404, why: 'Not here.' }),
  bridgeKey = null, take = async () => ({ ok: false, status: 404, why: 'Not here.' }), typed = async () => ({ ok: false, status: 404, why: 'Not here.' }),
  report = async () => ({ ok: false, status: 404, why: 'Not here.' }),
  whoami = async () => ({ ok: false, status: 404, why: 'Not here.' }),
  hands = async () => ({ ok: false, status: 404, why: 'Not here.' }), handsDone = async () => ({ ok: false, status: 404, why: 'Not here.' }),
  wakesDue = async () => ({ ok: false, status: 404, why: 'Not here.' }), wakesSent = async () => ({ ok: false, status: 404, why: 'Not here.' }),
  design =async () => ({ ok: false, status: 404, why: 'Not here.' }), reference = async () => ({ ok: false, status: 404, why: 'Not here.' }),
  bugs = async () => ({ ok: false, status: 404, why: 'Not here.' }), bugPicture = async () => ({ ok: false, status: 404, why: 'Not here.' }),
  talkPicture = async () => ({ ok: false, status: 404, why: 'Not here.' }),
  plan = async () => ({ ok: false, status: 404, why: 'Not here.' }),
  check = async () => ({ ok: false, status: 404, why: 'Not here.' }),
  restart = async () => ({ ok: false, status: 404, why: 'Not here.' }), pageVersion = async () => '',
  onError = () => {}, onAnswered = () => {}, isClosing = () => false,
  backlog = async () => ({ ok: false, status: 404, why: 'Not here.' }),
  goals = async () => ({ ok: false, status: 404, why: 'Not here.' }),
  brainstorm = async () => ({ ok: false, status: 404, why: 'Not here.' }),
  work = async () => ({ ok: false, status: 404, why: 'Not here.' }),
  demoFeedback = async () => ({ ok: false, status: 404, why: 'Not here.' }),
  bridgeWork = async () => ({ ok: false, status: 404, why: 'Not here.' }),
  cpu = async () => ({ ok: false, status: 404, why: 'Not here.' }),
  awayBack = async () => null, awayBackSeen = async () => ({ ok: false, status: 404, why: 'Not here.' }),
  retro = async () => ({ ok: false, status: 404, why: 'Not here.' }),
  retroPage = async () => ({ ok: false, status: 404, why: 'Not here.' }),
  retroRun = async () => ({ ok: false, status: 404, why: 'Not here.' }),
  codeJobs = async () => ({ ok: false, status: 404, why: 'Not here.' }),
  homeFile = async () => ({ ok: false, status: 404, why: 'Not here.' }),
  settings = async () => ({ ok: false, status: 404, why: 'Not here.' }),
  providers = async () => ({ ok: false, status: 404, why: 'Not here.' }),
  providerList = async () => [],
  setup = async () => ({ ok: false, status: 404, why: 'Not here.' }),
  setupRead = async () => ({ done: [], finished: true }),
  newProject = async () => ({ ok: false, status: 404, why: 'Not here.' }),
  recap = async () => ({ ok: false, status: 404, why: 'Not here.' }),
  askCard = async () => null,
  step = async () => null,
  project = '',
  mayWrite = async () => null,
  // Stability (2026-11-05): `record({ via, action })` keeps the person's click on Restart and the typed words Check now, Start
  // and Resume in the actions log (data/actions.jsonl); the board's own restarts and words never come here.
  record = async () => {},
  heardActive = () => {},
  // B934: runs each request, so the stall log (src/stalls.mjs) names the requests that ran during a stall.
  track = (words, fn) => fn(),
  // B1139: a chat's work call's trace (src/callTrace.mjs `open`), by its request id; null when the board traces none.
  traceCall = () => null,
  // B1726: `openCall(name)` counts a call that writes until its handler ends (also when its page or chat is gone), answering
  // its end; a restart waits for it. A call the closing board refuses (below) is not counted, nor is a read.
  openCall = () => () => {},
}) {
  // B529: what the page or a chat's mod writes into the project or sends to the chats is taken only by the board process
  // that runs the loops; another one on the project names where that one is. B539: the routes say it in POST_ROUTES.
  const WRITES = new Set(Object.keys(POST_ROUTES).filter(path => POST_ROUTES[path].guard === 'lock'))
  const routeKind = pathname => (Object.hasOwn(POST_ROUTES, pathname) ? POST_ROUTES[pathname].kind : null)
  async function handle(req, res) {
    const self = `${HOST}:${req.socket.localPort}`
    const { pathname, searchParams } = new URL(req.url, `http://${self}`)

    // A page of another website can be made to reach this server under that website's name. The name the browser
    // asked for gives it away.
    if (req.headers.host !== self) {
      req.resume()
      if (req.method === 'GET' && pathname === '/' && req.headers.host === `localhost:${req.socket.localPort}`) {
        return send(res, 307, 'text/plain; charset=utf-8', '', { Location: `http://${self}/` })
      }
      return refuse(res, 403, `Open the board at http://${self}/`)
    }

    const mayUse = sameText(req.headers['x-board-token'] ?? '', token)

    if (routeKind(pathname) === 'bridge') {
      // The mod is no page: it knows the key from the file the board wrote for it, and it can only take.
      const mayTake = bridgeKey !== null && sameText(req.headers['x-board-key'] ?? '', bridgeKey)
      const isJson = /^application\/json\s*(;|$)/i.test(req.headers['content-type'] ?? '')
      if (req.method !== 'POST' || !mayTake || !isJson) {
        req.resume()
        if (req.method !== 'POST') return refuse(res, 405, 'Only POST.')
        return mayTake ? refuse(res, 415, 'Send JSON.') : refuse(res, 403, 'Only the Workers mod may take.')
      }
      // B1139: the work call's trace begins when the board's handler takes it, and ends when its answer is out (or cut off).
      const trace = pathname === '/api/bridge/work' ? traceCall(typeof req.headers['x-work-request'] === 'string' ? req.headers['x-work-request'] : null) : null
      // B1631: closed before its answer was out (the mod gave up): the line says so, and names the part it was in.
      if (trace !== null) res.once('close', () => trace.end({ isCut: !res.writableFinished }))
      // B404: a board that restarts takes no more work; the chat is told to try again in a moment.
      if (isClosing()) {
        req.resume()
        return refuse(res, 503, 'The board restarts: try again in a moment.')
      }
      // B539: the work tool, a take and a word typed change the store or the outbox: written by the holder only, never twice.
      const notHere = WRITES.has(pathname) ? await mayWrite() : null
      trace?.mark('lock')
      if (notHere !== null) {
        req.resume()
        return refuse(res, 409, notHere)
      }
      const body = await readBody(req)
      trace?.mark('body')
      if (body === null) return refuse(res, 413, 'Too large.')
      let parsed
      try {
        parsed = JSON.parse(body)
      } catch {
        return refuse(res, 400, 'Not JSON.')
      }
      // B412: a work call's request id comes in its header (the Workers mod's X-Work-Request); a body's own is not taken.
      if (pathname === '/api/bridge/work' && typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
        const { request: _ignored, ...rest } = parsed
        parsed = { ...rest, ...(typeof req.headers['x-work-request'] === 'string' ? { request: req.headers['x-work-request'] } : {}) }
      }
      // The supervisor's Part 2: the Workers mod says its version in its header (X-Workers-Mod, since 0.16.0); null for
      // an older one. A body's own is not taken. Fix 0.31.0: on every route, the typed one too (bridge.mjs `withModHeader`).
      parsed = withModHeader(parsed, req.headers['x-workers-mod'])
      const handler = (pathname === '/api/bridge/take' ? take : pathname === '/api/bridge/work' ? bridgeWork : pathname === '/api/bridge/report' ? report : pathname === '/api/bridge/whoami' ? whoami
        : pathname === '/api/bridge/hands' ? hands : pathname === '/api/bridge/hands-done' ? handsDone
          : pathname === '/api/bridge/wakes-due' ? wakesDue : pathname === '/api/bridge/wakes-sent' ? wakesSent : typed)
      // B1718: the work call's handler runs as the call (callTrace.mjs `within`), so every wait it awaits is timed for it.
      const taken = await (typeof trace?.within === 'function' ? trace.within(() => handler(parsed, trace)) : handler(parsed, trace))
      trace?.set({ status: taken.ok ? 200 : taken.status })
      return taken.ok ? json(res, taken.result) : refuse(res, taken.status, taken.why)
    }

    if (routeKind(pathname) === 'picture') {
      // A picture, not JSON: the token and the origin are what another website's page cannot bring.
      const maySend = mayUse && req.headers.origin === `http://${self}`
      const isPicture = /^image\/(png|jpeg|webp)\s*(;|$)/i.test(req.headers['content-type'] ?? '')
      if (req.method !== 'POST' || !maySend || !isPicture) {
        req.resume()
        if (req.method !== 'POST') return refuse(res, 405, 'Only POST.')
        return maySend ? refuse(res, 415, 'Send a PNG, JPEG or WebP picture.') : refuse(res, 403, 'Only the board\'s own page may send.')
      }
      const notHere = WRITES.has(pathname) ? await mayWrite() : null
      if (notHere !== null) {
        req.resume()
        return refuse(res, 409, notHere)
      }
      const bytes = await readBytes(req, PICTURE_BYTES)
      if (bytes === null) return refuse(res, 413, 'A picture of at most 8 MB.')
      const kept = await (pathname === '/api/talk/picture' ? talkPicture : pathname === '/api/bugs/picture' ? bugPicture : reference)(bytes)
      return kept.ok ? json(res, kept.result) : refuse(res, kept.status, kept.why)
    }

    // /api/providers is both: GET reads the Settings tab's cards, POST changes a provider.
    if (routeKind(pathname) === 'json' && !((pathname === '/api/providers' || pathname === '/api/setup') && req.method === 'GET')) {
      // Three things another website's page cannot do: know the token, carry this origin, and send JSON unasked.
      const maySend = mayUse && req.headers.origin === `http://${self}`
      const isJson = /^application\/json\s*(;|$)/i.test(req.headers['content-type'] ?? '')
      if (req.method !== 'POST' || !maySend || !isJson) {
        req.resume()
        if (req.method !== 'POST') return refuse(res, 405, 'Only POST.')
        return maySend ? refuse(res, 415, 'Send JSON.') : refuse(res, 403, 'Only the board\'s own page may send.')
      }
      // B483: a board that restarts takes no answer of the page either: it says so at once, and the page offers Try
      // again, instead of an answer that may be cut off by the restart.
      if (pathname === '/api/work' && isClosing()) {
        req.resume()
        return refuse(res, 503, 'The board restarts: try again in a moment.')
      }
      const notHere = WRITES.has(pathname) ? await mayWrite() : null
      if (notHere !== null) {
        req.resume()
        return refuse(res, 409, notHere)
      }
      const body = await readBody(req)
      if (body === null) return refuse(res, 413, 'Too large.')
      let parsed
      try {
        parsed = JSON.parse(body)
      } catch {
        return refuse(res, 400, 'Not JSON.')
      }
      if (pathname === '/api/game') {
        const started = await game(parsed)
        return started.ok ? json(res, started.result) : refuse(res, started.status, started.why)
      }
      if (pathname === '/api/backlog') {
        const done = await backlog(parsed)
        return done.ok ? json(res, done.result) : refuse(res, done.status, done.why)
      }
      if (pathname === '/api/demo-feedback') {
        const done = await demoFeedback(parsed)
        return done.ok ? json(res, done.result) : refuse(res, done.status, done.why)
      }
      if (pathname === '/api/work') {
        const done = await work(parsed)
        return done.ok ? json(res, done.result) : refuse(res, done.status, done.why)
      }
      if (pathname === '/api/retro-run') {
        // Who asked, as for the CPU level: a chat by name or session, else the board page, else a script.
        const done = await retroRun({ ...parsed, by: levelWho(req.headers, parsed) })
        return done.ok ? json(res, done.result) : refuse(res, done.status, done.why)
      }
      if (pathname === '/api/cpu') {
        // S4: who switched the level (F69's open part), from the call itself; a body's own `who` is not taken.
        const done = await cpu({ ...parsed, who: levelWho(req.headers, parsed) })
        return done.ok ? json(res, done.result) : refuse(res, done.status, done.why)
      }
      if (pathname === '/api/away-back/seen') {
        const done = await awayBackSeen(parsed)
        return done.ok ? json(res, done.result) : refuse(res, done.status, done.why)
      }
      if (pathname === '/api/home-file') {
        const done = await homeFile(parsed)
        return done.ok ? json(res, done.result) : refuse(res, done.status, done.why)
      }
      if (pathname === '/api/code-jobs') {
        const done = await codeJobs(parsed)
        return done.ok ? json(res, done.result) : refuse(res, done.status, done.why)
      }
      if (pathname === '/api/settings') {
        const done = await settings(parsed)
        return done.ok ? json(res, done.result) : refuse(res, done.status, done.why)
      }
      if (pathname === '/api/providers') {
        const done = await providers(parsed)
        return done.ok ? json(res, done.result) : refuse(res, done.status, done.why)
      }
      if (pathname === '/api/setup') {
        const done = await setup(parsed)
        return done.ok ? json(res, done.result) : refuse(res, done.status, done.why)
      }
      if (pathname === '/api/new-project') {
        const done = await newProject(parsed)
        return done.ok ? json(res, done.result) : refuse(res, done.status, done.why)
      }
      if (pathname === '/api/goals') {
        const done = await goals(parsed)
        return done.ok ? json(res, done.result) : refuse(res, done.status, done.why)
      }
      // 2026-10-24: the Vision tab's words to the partner, on their own way (src/planMoves.mjs): no focus on it.
      if (pathname === '/api/plan') {
        const done = await plan(parsed)
        return done.ok ? json(res, done.result) : refuse(res, done.status, done.why)
      }
      if (pathname === '/api/brainstorm') {
        const done = await brainstorm(parsed)
        return done.ok ? json(res, done.result) : refuse(res, done.status, done.why)
      }
      if (pathname === '/api/design') {
        const done = await design(parsed)
        return done.ok ? json(res, done.result) : refuse(res, done.status, done.why)
      }
      if (pathname === '/api/bugs') {
        const done = await bugs(parsed)
        return done.ok ? json(res, done.result) : refuse(res, done.status, done.why)
      }
      if (pathname === '/api/check') {
        const done = await check(parsed)
        return done.ok ? json(res, done.result) : refuse(res, done.status, done.why)
      }
      if (pathname === '/api/restart') {
        const done = await restart(parsed)
        if (!done.ok) return refuse(res, done.status, done.why)
        await record({ via: 'restart', action: 'restart' })
        // B142: the answer goes out first; then the board ends, and its keeper starts it anew.
        // B404: also when the page's connection drops before the answer is out, so a closing board always ends.
        let isAfter = false
        const after = () => {
          if (isAfter) return
          isAfter = true
          done.after?.()
        }
        res.on('finish', after)
        res.on('close', after)
        return json(res, done.result)
      }
      const answer = await say(parsed)
      if (answer.ok && ['sync', 'start', 'resume'].includes(parsed?.command)) await record({ via: 'say', action: parsed.command })
      return answer.ok ? json(res, answer.message) : refuse(res, answer.status, answer.why)
    }

    req.resume()
    if (req.method !== 'GET') return refuse(res, 405, 'Only GET.')

    // B1771: the light version read (tools/land.ps1's come-back check): the running process's own commit, since and canRestart, and the files
    // it could not read at its start (`board.unread`, as /api/state says them): nothing here builds the state, so it answers while the first
    // build is still slow under load. Same guard as /api/state.
    if (pathname === '/api/version') {
      if (!mayUse) return refuse(res, 403, 'Only the board\'s own page may read.')
      return versionLight === null ? refuse(res, 404, 'No light version read on this board.') : json(res, versionLight())
    }
    if (pathname === '/api/state') {
      if (!mayUse) return refuse(res, 403, 'Only the board\'s own page may read.')
      // Signals change 5: the poll says whether the person is busy on the page; the self-updater waits for that.
      heardActive(req.headers['x-board-active'] ?? null)
      // B1579: the state's JSON is made here, on the loop, in one block: timed for the rebuild marks.
      const value = await getState()
      const at = performance.now()
      const text = JSON.stringify(value)
      stateSent(performance.now() - at)
      return send(res, 200, 'application/json; charset=utf-8', text)
    }
    // Light state (2026-10-31): a finished step comes light in the state; its window reads its full row here.
    if (pathname === '/api/step') {
      if (!mayUse) return refuse(res, 403, 'Only the board\'s own page may read.')
      const key = searchParams.get('id') ?? ''
      if (!STEP_KEY.test(key)) return refuse(res, 400, 'A step\'s id, as B12.')
      const row = await step(key)
      return row === null ? refuse(res, 404, `No step ${key} on the board.`) : json(res, row)
    }
    // Asset providers (spec 2026-11-01, part A): the cards of the Settings tab, each kind with its providers and last checks.
    if (pathname === '/api/providers') {
      if (!mayUse) return refuse(res, 403, 'Only the board\'s own page may read.')
      return json(res, await providerList())
    }
    // Asset providers, part D: where the new board's first-run setup stands (finished on every board that is not new).
    if (pathname === '/api/setup') {
      if (!mayUse) return refuse(res, 403, "Only the board's own page may read.")
      return json(res, await setupRead())
    }
    // B579: a day of the Backlog tab's Completed by day, with its recap (src/dayRecap.mjs).
    if (pathname === '/api/recap') {
      if (!mayUse) return refuse(res, 403, 'Only the board\'s own page may read.')
      const done = await recap(searchParams.get('day') ?? '')
      return done.ok ? json(res, done.result) : refuse(res, done.status, done.why)
    }
    // Away part 6: the summary of the last Away (data/away-back.json), or null.
    if (pathname === '/api/away-back') {
      if (!mayUse) return refuse(res, 403, 'Only the board\'s own page may read.')
      return json(res, await awayBack())
    }
    // B319: whose board this is, for another board starting on this PC (src/ports.mjs, boardProject).
    if (pathname === '/api/board') return json(res, { board: 'worker-board', project })
    // B993: any ask by its id, whatever its state, for the window a link to it opens (an answered one is on no list of the state).
    if (pathname === '/api/ask') {
      if (!mayUse) return refuse(res, 403, "Only the board's own page may read.")
      const card = await askCard(searchParams.get('id') ?? '')
      return card === null ? refuse(res, 404, 'No such ask.') : json(res, card)
    }
    // The Retrospective tab: the list of pages with the button's state, and one page's text by its date.
    if (pathname === '/api/retro') {
      if (!mayUse) return refuse(res, 403, 'Only the board\'s own page may read.')
      const done = await retro()
      return done.ok ? json(res, done.result) : refuse(res, done.status, done.why)
    }
    if (pathname === '/api/retro-page') {
      if (!mayUse) return refuse(res, 403, 'Only the board\'s own page may read.')
      const done = await retroPage(searchParams.get('date') ?? '')
      return done.ok ? send(res, 200, 'text/plain; charset=utf-8', done.result) : refuse(res, done.status, done.why)
    }
    if (pathname === '/api/picture') {
      if (!mayUse) return refuse(res, 403, 'Only the board\'s own page may read.')
      const found = await picture(searchParams.get('path') ?? '')
      if (found !== null && found.tooBig === undefined) return send(res, 200, found.type, found.body)
      if (found === null) return refuse(res, 404, 'No such picture.')
      return refuse(res, 413, `Too big to show: ${(found.tooBig / 1048576).toFixed(1)} MB (the board shows pictures up to ${SHOWN_PICTURE_BYTES / 1048576} MB).`)
    }
    // B699: the goal demo a demo.json holds, as the page the board draws.
    if (pathname === '/api/demo') {
      if (!mayUse) return refuse(res, 403, 'Only the board\'s own page may read.')
      const found = await demo(searchParams.get('path') ?? '')
      if (found === null) return refuse(res, 404, 'No such goal demo.')
      return found.page === undefined ? refuse(res, 422, found.why) : json(res, found.page)
    }
    // B218: a file a link in the game plan names, read-only, from the game's folder only.
    if (pathname === '/api/game-file') {
      if (!mayUse) return refuse(res, 403, 'Only the board\'s own page may read.')
      const found = await gameFile(searchParams.get('path') ?? '', searchParams.get('alt'))
      return found === null ? refuse(res, 404, 'No such file in the game\'s or the project\'s folder, or not one the board shows.') : send(res, 200, found.type, found.body, { 'X-Board-File': found.where })
    }
    if (pathname === '/' || pathname === '/index.html') {
      const page = await readFile(join(publicDir, 'index.html'), 'utf8')
      return send(res, 200, 'text/html; charset=utf-8', page.replaceAll('{{token}}', token).replaceAll('{{page}}', await pageVersion()), {
        'Content-Security-Policy': PAGE_RULES,
        'X-Frame-Options': 'DENY',
      })
    }
    const file = FILES[pathname]
    if (file === undefined) return refuse(res, 404, 'Not here.')
    return send(res, 200, file[1], await readFile(join(publicDir, file[0])))
  }

  return createServer((req, res) => {
    const path = String(req.url ?? '').split('?')[0]
    const isCounted = req.method === 'POST' && WRITES.has(path) && !(isClosing() && (routeKind(path) === 'bridge' || path === '/api/work'))
    const ended = isCounted ? openCall(`the call ${path}`) : () => {}
    track(`${req.method} ${path.slice(0, 60)}`, () => handle(req, res)).finally(ended).then(() => {
      try { onAnswered() } catch { /* the record is no reason to fail the answer */ }
    }, error => {
      // B404: the error goes to the board's log; the answer has no details, as the error may quote a chat.
      try { onError(error) } catch { /* the log is no reason to fail the answer */ }
      if (!res.headersSent) refuse(res, 500, 'The board could not answer.')
      else res.destroy()
    })
  })
}

/**
 * Signals change 5 (2026-11-02, G4 and D2 of the code check): takes the board's port before the board opens its files and
 * answers every ask with 503 "starting" until `serve(server)` hands the requests to the board's own server (createBoard's,
 * which then never listens itself). Until now a second process on the port opened the store first (it took data/stop.json
 * and could write a second gap line) and only then failed on the port; and in the seconds between a board that ends for a
 * restart and the next one listening, a chat's Workers mod found no board and started one of its own, with a new token (a
 * 403 and a reload of the open page). The port is now taken within the start of node itself. Fails as `listen` does
 * (EADDRINUSE: the caller says it in one line and ends).
 * The lead's review (2026-11-02): a start that hangs after it took the port (a git call, a store read) would answer 503
 * for ever, and nobody would start another board: the keeper acts only on an exit, and the mod's keepBoards counts any
 * answer as a board. So when `serve` has not come within `timeoutMs` (START_TIMEOUT_MS), `onLate()` runs: the board says so
 * and ends with 1 (not up: its keeper ends with its line, and the mod's next refused ping starts a fresh keeper).
 * `setTimer`/`clearTimer` are the clock's, handed in for the tests.
 */
export function holdPort({ port, host, timeoutMs = START_TIMEOUT_MS, onLate = () => lateStart(port, timeoutMs), setTimer = setTimeout, clearTimer = clearTimeout, bindMs = BIND_RETRY_MS, bindEveryMs = BIND_EVERY_MS }) {
  let board = null
  const server = createServer((req, res) => {
    if (board !== null) return board.emit('request', req, res)
    req.resume()
    return send(res, 503, 'text/plain; charset=utf-8', 'The board is starting: ask again in a moment.\n', { 'Retry-After': '2' })
  })
  return new Promise((done, fail) => {
    // 2026-11-02 (the landing's race, three times today: a chat's mod started a board in the second between the old
    // board's end and the new keeper's bind, and the board then hung on that chat's process): a port still in use is tried
    // again every BIND_EVERY_MS for BIND_RETRY_MS, so a keeper started BEFORE the old board is stopped takes the port the
    // moment it is free. After that, as before: the caller says it in one line and ends.
    const started = Date.now()
    const onError = error => {
      if (error?.code === 'EADDRINUSE' && Date.now() - started < bindMs) {
        setTimer(() => server.listen(port, host), bindEveryMs)
        return
      }
      fail(error)
    }
    server.on('error', onError)
    server.listen(port, host, () => {
      server.off('error', onError)
      server.on('error', error => console.error(`The board's port: ${error?.code ?? 'unknown error'}.`))
      const late = setTimer(() => { if (board === null) onLate() }, timeoutMs)
      late?.unref?.()
      done({
        server,
        serve: own => {
          clearTimer(late)
          board = own
        },
      })
    })
  })
}

/** The lead's review (2026-11-02): how long a board may take from its port to serving before it ends (see `holdPort`). */
export const START_TIMEOUT_MS = 4 * 60_000
/** 2026-11-02: a port still in use (the board before us ending) is tried again this often, this long, before the start gives up. */
export const BIND_RETRY_MS = 8_000
export const BIND_EVERY_MS = 100

/** A start that did not come up in time: one line, and the board ends with 1 so its keeper and the chats see it off. */
function lateStart(port, timeoutMs) {
  console.error(`The board did not come up within ${Math.round(timeoutMs / 60_000)} minutes after taking port ${port}: it ends so its keeper and the chats see it off.`)
  process.exit(1)
}

/** B404: how long a shutdown gives Away's end (B1726: the board's own wait for its work is REST_LIMIT_MS, boardSelf.mjs). */
const AWAY_END_MS = 10_000
/** The restart route's answer while the board leaves already: one restart at a time. */
export const RESTART_UNDER_WAY = 'The board restarts already: one restart at a time; it comes back by itself.'

const argAfter = (args, name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined)
/** Whether `text` is valid JSON (after the byte-order mark a Windows editor may put first). */
const parses = text => {
  try {
    JSON.parse(text.replace(/^\uFEFF/, ''))
    return true
  } catch {
    return false
  }
}

async function main(args) {
  // F157 (testOwner's orphan board): a board its keeper runs (a channel to it: B142's canRestart, the same test as before) ends with
  // its keeper. Node says 'disconnect' once: the listener is in place before the first await and before the first word to the
  // keeper, and a channel already gone by now (the keeper ended while this file loaded) ends the board at once. Before, the
  // listener came after the start's awaits, so a keeper that ended in that time left a board with no keeper. No board is meant to
  // outlive its keeper (on Windows the keeper's board is in its job and ends with it anyway): a restart, the watcher and land.ps1
  // each start a new keeper.
  const canRestart = typeof process.send === 'function'
  if (canRestart) {
    if (!process.connected) process.exit(0)
    process.on('disconnect', () => process.exit(0))
  }
  // F157 (keeperGone.test, a keeper gone at once): a word into a channel the keeper has just closed failed with EPIPE, and with
  // no callback node threw it: the board crashed (1) instead of ending (0). Every word to the keeper goes through here: none
  // once the channel is gone, and a failed one is left to 'disconnect', which ends the board.
  const toKeeper = message => {
    if (process.connected) process.send(message, () => {})
  }
  const isDemo = args.includes('--demo')
  // Signals change 5 (2026-11-02): the page's token the keeper kept from the board before, taken out of the env first, before
  // anything is started (git, a game, a chat), so it goes no further than this process. A board its keeper started again
  // goes on with it, so the open page is answered 200 and does not reload (eight restarts on 2026-11-01, the recap popup's
  // text lost each time); a cold start makes a new one. Sent to the keeper at once, also by the demo and a board that only
  // shows (they send no key). How it was started goes into the gap line (`start`).
  const handed = keptStart({ token: process.env.WORKER_BOARD_TOKEN ?? '', key: process.env.WORKER_BOARD_KEY ?? '' })
  delete process.env.WORKER_BOARD_TOKEN
  const pageToken = handed.token ?? randomBytes(32).toString('hex')
  toKeeper({ token: pageToken })
  // B127: a new copy of the board makes its settings file and stops, to have its paths filled in. The demo needs none.
  const made = isDemo ? null : await firstStart(join(HERE, 'config.json'), join(HERE, 'examples', 'config.json'))
  if (made !== null) {
    console.log(made)
    process.exit(1)
  }
  // B128: a broken settings file stops the board with one line, instead of a board on the wrong defaults.
  const config = await loadConfig(join(HERE, 'config.json')).catch(error => {
    if (!(error instanceof BrokenConfig)) throw error
    console.error(error.message)
    process.exit(1)
  })
  // The board in the main folder keeps the configured port; a copy in another folder has its own; `--port 4311`
  // wins over both.
  // The port of the board that records, as the file names it: a second board points the person there.
  const homePort = config.port
  // B319: the PC's list of boards keeps each project's port and its games' range, so two projects' boards run side by
  // side; the demo is no project's and keeps out of it.
  const boards = isDemo || config.project === '' ? null : boardsFile()
  const asked = { port: config.port, gamePort: config.gamePort }
  // The CHATS' home as a whole path (T5.2 P2: the port is keyed by it, so it never drifts when the data moves): the list is the PC's,
  // read from every board's folder.
  const home = config.project === '' ? null : resolve(HERE, chatHomeOf(config))
  const chosen = await resolvePort({ here: HERE, given: argAfter(args, '--port'), configured: config.port, run: gitRunner(), project: home, gamePort: config.gamePort, boards })
  // B3: the "only shows" notices send the person to the board that records, on the port the PC's list of boards keeps for it.
  const recordingPort = await recordingBoardPort({ boards, project: home, fallback: homePort })
  config.port = chosen.port
  if (chosen.gamePort !== undefined) config.gamePort = chosen.gamePort
  /** The main folder's board, on the port it was not given by hand: the one that keeps its project's place in the list. */
  const isHome = boards !== null && chosen.isMain && chosen.why !== 'given'
  // Leaked headless browsers (2026-11-13): the PC-wide rule runs on ONE board, the first on the PC's list of boards (the main project's,
  // registered first), unless config.json's `browsersRule` says otherwise (true or false); never on a copy that only shows.
  const firstBoard = boards === null ? null : (await readBoards(boards).catch(error => { console.error(`The list of boards could not be read: ${error.message}`); return [] }))[0]?.folder ?? null
  const register = () => registerHome(boards, { project: home, folder: HERE, port: config.port, gamePort: config.gamePort, asked })
  if (args.includes('--launch-entry')) {
    // This folder's entry for the preview: named after the folder, with the port it listens on.
    if (config.project === '') return console.error('config.json names no project: there is no launch.json to write to.')
    // B319: the port the entry names is kept for the project from now on.
    if (isHome) await register().catch(error => console.error(`The list of boards could not be written: ${error.message}`))
    const file = chatFile(config, 'launch.json')
    const entry = launchEntry({ folder: HERE, port: config.port, node: process.execPath, main: chosen.main })
    await mkdir(chatFile(config), { recursive: true })
    // B406: a launch.json that is there but cannot be read or parsed is never written over: its other entries would be
    // lost.
    const before = await readFile(file, 'utf8').catch(error => error?.code === 'ENOENT' ? '' : null)
    const refuse = why => {
      process.exitCode = 1
      console.error(why)
    }
    if (before === null) return refuse(`${file} could not be read: it is left as it is.`)
    if (before.trim() !== '' && !parses(before)) return refuse(`${file} is not valid JSON: fix it by hand; it is left as it is.`)
    await writeAtomic(file, withEntry(before, entry))
    return console.log(`Launch entry "${entry.name}" in ${file}: ${entry.url}/`)
  }
  // Signals change 5 (2026-11-02, G4 and D2): the port first, before the board opens its files (see `holdPort`). A second
  // process on the port ends here, with one line, before it takes data/stop.json or writes a gap line.
  const held = await holdPort({ port: config.port, host: HOST }).catch(error => {
    console.error(error?.code === 'EADDRINUSE'
      ? `Port ${config.port} is in use: the board may be running already. This one ends before it opens its files.`
      : `The board could not start (${error?.code ?? 'unknown error'}).`)
    process.exit(1)
  })
  const historyFrom = argAfter(args, '--history-from')
  // WORKER_BOARD_FAIL_START: a test's way to a board that ends before it is up (test/startBoard.test.mjs, an early end that is no port race);
  // nothing else sets it, and the keeper never hands it on by itself (only the fallback route's child inherits the caller's env).
  if (process.env.WORKER_BOARD_FAIL_START === '1') {
    console.error('WORKER_BOARD_FAIL_START is set: this board ends before it is up (a test).')
    process.exit(3)
  }
  // F10: the watcher's start says so (tools/watch-boards.mjs START_ARGS), for the gap line and the page; a keeper's restart stays 'keeper'.
  const startedBy = argAfter(args, '--started-by') === 'watcher' ? 'watcher' : null
  const clock = Date.now

  const keep = { messageMs: config.messageKeepMinutes * 60_000, answerMs: config.answerKeepHours * 60 * 60_000 }
  const timeOf = at => new Date(at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
  // B404: every background loop runs through the record: its last success and error, and a log file of the errors
  // in the project's .claude folder (none for the demo).
  // B934 (X93): the board's stall log (src/stalls.mjs): every delay of the event loop over 2 s, and every work call answered
  // after 2 s, with the requests and the board's own jobs that ran then, in data/stalls.json; the rule board-slow cites it.
  // B1579 (X93): each state rebuild's parts on the loop (src/rebuildMarks.mjs; B1603: and the Supervisor's sync's), so a loop stall
  // reads which part held it; with WORKER_BOARD_PARTS_LOG each rebuild is a line of that file too (the measure). B1638: the stall log
  // saves each loop stall with its holder by these marks, so it stays after 10 minutes and a restart.
  const marks = rebuildMarks({ now: clock, logFile: process.env.WORKER_BOARD_PARTS_LOG || null })
  const stalls = stallLog({ now: clock, blocks: marks.blocks, file: isDemo || historyFrom !== undefined ? null : join(HERE, 'data', 'stalls.json') })
  const trackJob = (words, fn) => stalls.track('job', words, fn)
  // B1643: the worker rows' test status ("Running tests · 4 min", "Waiting for a test slot · 2nd") from one kept read of the PC's test
  // queue, made on a timer of its own every 15 s (never inside a state build or a work call), named in the stall log as the test queue's
  // read. A board copy without tools/ (the tests') or the demo reads none: no row shows a test status.
  let testQueueTool = null
  const testReads = testQueueKeeper({
    read: () => {
      if (testQueueTool === null) throw new Error('the queue tool is not loaded')
      return readTestQueue({ tool: testQueueTool, now: clock(), landing: lockHolder(join(HERE, 'data', 'landing.lock'), clock()) })
    },
    now: clock, begin: stalls.begin, block: marks.job(TEST_READ_JOB).block, log: line => console.log(line),
  })
  if (!isDemo && historyFrom === undefined) {
    import('./tools/one-at-a-time.mjs').then(tool => {
      testQueueTool = tool
      testReads.look()
      setInterval(() => testReads.look(), TEST_READ_EVERY_MS).unref()
    }).catch(error => console.log(`B1643: the test queue cannot be read (${error?.message ?? error}): the worker rows show no test status.`))
  }
  // board-fast-answer (B1030 way A, 2026-11-11): every work call's time by day and action (src/workCalls.mjs), with the whole state
  // rebuilds that started during it (`rebuilds`, counted below where the state is rebuilt): the proof that a call no longer waits for one.
  const workCalls = workCallRecord({ now: clock, file: isDemo || historyFrom !== undefined ? null : join(HERE, 'data', 'work-calls.json') })
  let rebuilds = 0
  /** B934: a chat's work call as the stall log names it (by its chat once checked); one answered after 2 s is a stall. */
  const callStall = (action, session, request = null) => {
    const begun = clock()
    const rebuildsBefore = rebuilds
    const what = by => `work ${String(action ?? 'call').slice(0, 30)} by ${by}`
    let words = what(`session ${String(session).slice(0, 8)}`)
    let chat = null
    const end = stalls.begin('request', words)
    return {
      by: name => end.as(words = what(chat = name)),
      // B1891: the chat the call is from (null before it was known), for the hearing log's held calls: a popup ask is tied to its own chat's call.
      chat: () => chat,
      done: () => {
        end()
        const answered = clock()
        stalls.slowCall(words, begun, answered)
        // B1139 (one clock): the day record times the call from the chat's send, as the chat waits (src/workCalls.mjs `callFrom`).
        const from = callFrom({ sent: sentAtOf(request), begun, answered, startedAt })
        workCalls.note({ action, chat, ms: answered - from, rebuilds: rebuilds - rebuildsBefore, at: begun, request })
      },
    }
  }
  // B1139 (X93): every chat work call cut into its parts, with the loop's and the file system's delay and the CPU, in a local file
  // (src/callTrace.mjs, data/call-trace.jsonl, the newest day): where a call waits between the chat's send and its answer.
  const traceFile = isDemo || historyFrom !== undefined ? null : join(HERE, 'data', 'call-trace.jsonl')
  // B1535: on a slow call the PC's busiest programs are looked up (at most every 2 min), for the rule board-slow's cause.
  const pcBusy = pcTop({ list: traceFile === null || process.platform !== 'win32' ? null : () => windowsProcesses.list(), now: clock })
  const tracer = traceFile === null ? null : callTracer({
    onSlow: () => void pcBusy.look(),
    now: clock, statProbe: () => stat(join(HERE, 'data')), cpus: osCpus, boardCpu: () => process.cpuUsage(),
    // B1718: a job of node's file threads that touches no file, beside the file probe; and the main thread's CPU apart.
    poolProbe: () => new Promise(done => randomBytes(1, () => done())),
    threadCpu: typeof process.threadCpuUsage === 'function' ? () => process.threadCpuUsage() : null,
    jobsDuring: (from, to) => stalls.jobsDuring(from, to), rebuildsNow: () => rebuilds,
    append: text => appendFile(traceFile, text), read: () => readFile(traceFile, 'utf8'), rewrite: text => writeUnflushed(traceFile, text),
  })
  if (!isDemo && historyFrom === undefined) {
    await stalls.load()
    await workCalls.load()
    watchLoop(stalls)
    // It never throws: a file it cannot cut is cut at the next trim.
    void tracer?.trim()
    tracer?.start()
  }
  /**
   * board-fast-answer: what a work call used to await after its store write (the goal guard, a wake, the supervisor's heard, the main
   * chat's pull line) runs after the answer, one after the other in the order the calls queued them, each through `loops.run` so a
   * failure is recorded; started on the next turn of the loop, so the answer is on its way first.
   */
  let afterQueue = Promise.resolve()
  /** A run that has not settled after this long no longer holds the queue (the core review: one hung guard would hold every later wake). */
  const AFTER_ANSWER_MS = 2 * 60_000
  /**
   * B1726: `what` names the run for the restart's line: it counts as open from here until it really ends, also past the 2
   * minutes after which the queue goes on (`onLate` says so then). A restart that comes first waits for it, REST_LIMIT_MS at most.
   */
  const afterAnswer = (run, what, onLate = () => {}) => {
    const ended = restOpen.begin(what)
    const timedRun = () => new Promise(settle => {
      const late = setTimeout(() => { onLate(); settle(loops.failed('after-answer', new Error(`a run after an answer did not settle within ${AFTER_ANSWER_MS / 60_000} min; the queue went on`))) }, AFTER_ANSWER_MS)
      late.unref?.()
      Promise.resolve().then(() => AFTER_ANSWER_DELAY_MS > 0 ? new Promise(done => setTimeout(done, AFTER_ANSWER_DELAY_MS)) : undefined).then(run)
        .then(() => { clearTimeout(late); settle() }, error => { clearTimeout(late); settle(loops.failed('after-answer', error)) }).finally(ended)
    })
    // B1718: work after the answer is no part of the call that queued it (callTrace.mjs `outsideCall`).
    afterQueue = outsideCall(() => afterQueue.then(() => new Promise(next => setImmediate(next))).then(timedRun, timedRun).catch(error => loops.failed('after-answer', error)))
    return afterQueue
  }
  const loops = loopRecord({ now: clock, holders: isDemo ? null : files => fileHolders(files), write: isDemo || config.project === '' ? () => {} : fileLog(resolve(HERE, localFile(config, 'board-errors.log'))), track: trackJob })
  /**
   * B1718 (chat 1's review, findings 2, 4, 5): a loop run nobody waits for (fire and forget), started outside every work call's measure
   * (callTrace.mjs `outsideCall`): a call that starts one is never charged for its reads, its queue or its writes. The one way to launch them.
   */
  /** B1726: the calls being answered, the runs after an answer and the runs above, by name: what a restart waits for. */
  const restOpen = openWork()
  const runLater = countedLater(runLaterOf(loops), restOpen)
  /** B404: the checks after a report that run now, by step id; a restart waits for them, the stuck-check pass skips them. */
  const runningChecks = new Map()
  /** B404: set once a restart was asked: the board takes no more work and its loops start nothing new. */
  let isClosing = false
  /** B404: the reconciler's pass that runs now, for the restart to wait on. */
  let reconciling = null
  // The demo has no chats to type into, so it has no bridge.
  // Neither has a board that only shows another one's history: the board that records is the one that delivers,
  // so of two boards on one project it is always the same one.
  // The same holds for a copy in another folder than the repository's main one: a branch that is being built
  // must never take the chats away from the person's board, also not while that board is stopped.
  const isShowOnly = historyFrom !== undefined || chosen.isMain === false
  // Chat 1's verifier of F8 (1): read here, after `isShowOnly` and `historyFrom` exist (before, every start on Windows threw in their
  // temporal dead zone); `firstBoard` was read above, where the list of boards is.
  const closesBrowsers = process.platform === 'win32' && !isShowOnly && historyFrom === undefined && (config.browsersRule ?? (firstBoard !== null && resolve(firstBoard).toLowerCase() === resolve(HERE).toLowerCase()))
  // Focus 2: the board that delivers writes the goal map, its brainstorms and the focus; a copy only a map of its own
  // (whole paths outside the project, by real paths, and not the live board's map), as its own work store. A copy's words
  // then wait in its own outbox: no chat takes from it.
  const writesMap = !isDemo && (!isShowOnly || await ownMapNow(config, { main: chosen.main }))
  // B142: a board its keeper started anew keeps the key it gave the chats' mod, so they reach it at once. The key
  // goes no further than this process: what the board starts does not get it.
  const keptKey = process.env.WORKER_BOARD_KEY ?? ''
  delete process.env.WORKER_BOARD_KEY
  const bridgeKey = isDemo || isShowOnly ? null : /^[0-9a-f]{64}$/.test(keptKey) ? keptKey : randomBytes(32).toString('hex')
  if (bridgeKey !== null) toKeeper({ key: bridgeKey })

  // B482, B488: one board process per project runs the loops (the reconciler, the look with its rounds, refine lines and
  // wakes, the outbox, the list): the one that holds this lock. A second process on the project (another --port) serves
  // the page and reads what the first wrote. The lock is checked at every run, so the other takes over within one run
  // when the holder ends (src/supervisor/loop.mjs loopOwner, loopGate). A copy that only shows runs its own loops, unlocked.
  const LOOP_LOCK = isDemo || isShowOnly || config.project === '' ? null : localFile(config, 'sync-loop.json')
  // F55: the claim file beside the lock, made exclusively (a hard link, src/supervisor/claimFile.mjs): of two processes that claim at
  // once, one has it (loopOwner).
  const LOOP_CLAIM = LOOP_LOCK === null ? null : claimFileOf(LOOP_LOCK)
  /** Set below, where the stores and the bridge note are: what this process does when it gains the loops. */
  let gainedLoops = async () => {}
  /**
   * B1721: the files the start could not read and that a write of the board could send something twice or lose something over
   * (`[{ file, code, since }]`): the store's outbox and history (src/store.mjs `unread`), and the rest of the start's files (`readStartFiles`, `owedFiles`).
   * Set below, where the store is. While any is owed, the start counts as a failed gain: the loops wait (loopGate `isOwed`) and every
   * write of the page and the chats gets a 409 with these words (`mayWrite`), until gainedLoops reads them all.
   */
  let owedNow = () => []
  const owedWhy = () => unreadWhy(owedNow())
  /** B1721: a failed gain because a file is not read yet shows as the loop "start-read" (gainedLoops), not as a fault of the lock. */
  const lockFailed = error => {
    if (error?.code !== UNREAD) loops.failed('loop-lock', error)
  }
  // B1721: a board without the lock (a copy that only shows, a project of none) runs the loops at once, but also not before its owed read.
  const ownsLoops = LOOP_LOCK === null ? loopGate({ owner: async () => true, now: clock, isOwed: () => owedNow().length > 0, onGained: gain => gainedLoops(gain), onFailed: lockFailed }) : loopGate({
    isOwed: () => owedNow().length > 0,
    owner: loopOwner({
      read: () => readFile(LOOP_LOCK, 'utf8'),
      write: async text => {
        await mkdir(dirname(LOOP_LOCK), { recursive: true })
        // B934: the lock's heartbeat, every second or so: no flush.
        await writeUnflushed(LOOP_LOCK, text)
      },
      claim: claimPorts(LOOP_CLAIM),
      alive: pid => {
        try {
          process.kill(pid, 0)
          return true
        } catch (error) {
          return error?.code === 'EPERM'
        }
      },
      pid: process.pid,
      port: config.port,
      now: clock,
    }),
    now: clock,
    // B1721 round 3 (chat 1's check): the gate's `{ afterOther }` goes through, so a gain after another's hold reads its files.
    onGained: gain => gainedLoops(gain),
    onFailed: lockFailed,
    // 2026-11-13: a good heartbeat ends the failure (a rename refused once at 20:59 showed as failing for over an hour).
    onSucceeded: () => loops.succeeded('loop-lock'),
  })
  // 2026-11-13: the files a cut-off write of the lock left beside it (13 that evening) go at the start.
  if (LOOP_LOCK !== null) void sweepBeside(LOOP_LOCK)
  /** B529: the port of the board process that holds the lock, or null. */
  const loopHolderPort = async () => {
    try {
      const port = JSON.parse(await readFile(LOOP_LOCK, 'utf8')).port
      return Number.isInteger(port) ? port : null
    } catch {
      return null
    }
  }
  /**
   * B1862: the words of the gate's no at `site` (src/supervisor/loop.mjs `loopNoWhy`): another process's only when it holds the loops.
   * B1864: the one order, in one place: the holder's words, then this board's owed read (`owedWhy`), then "not yet". No site checks
   * owedNow() before it: a second board process that owes a file names the holder's page.
   */
  const loopNo = async site => {
    const isOther = ownsLoops.heldByOther()
    return loopNoWhy({ heldByOther: isOther, owed: owedWhy(), site, port: isOther && LOOP_LOCK !== null ? await loopHolderPort() : null, host: HOST })
  }
  if (LOOP_LOCK !== null) {
    process.on('exit', () => {
      // F55: an own claim left at the exit (ended between claim and write) goes with the lock; another's stays.
      try {
        if (JSON.parse(readFileSync(LOOP_CLAIM, 'utf8')).pid === process.pid) rmSync(LOOP_CLAIM)
      } catch {
        // not there, or another board's
      }
      try {
        if (JSON.parse(readFileSync(LOOP_LOCK, 'utf8')).pid === process.pid) rmSync(LOOP_LOCK)
      } catch {
        // not there, or another board's by now
      }
    })
  }

  // The games started for a look at a branch. Each ends by itself; the board also ends them when it is closed.
  const games = createGames({
    launch: gameLauncher({
      command: config.runGame,
      board: HERE,
      cacheDir: join(HERE, 'data', 'game-cache'),
      idleSeconds: config.gameIdleSeconds,
      graceSeconds: config.gameOpenSeconds,
    }),
    now: clock,
  })
  // B110: the repositories whose branches say whether a step's work is merged: the game's, and the board's own.
  // B132: the game's repository only when the settings name one; `git -C ""` would read the board's own folder.
  const hasGame = config.gameRepo !== ''
  const branchRepos = () => (hasGame ? [config.gameRepo, HERE] : [HERE])
  const branchesNow = () => readBranches(branchRepos(), gitRunner())
  // B304: the repositories the board knows, each with the branch work is merged into: the game's, and the board's own.
  const knownRepos = () => [...(hasGame ? [{ dir: config.gameRepo, base: config.baseBranch }] : []), { dir: HERE, base: 'main' }]
  /**
   * Chat 1's last check of the combo (2026-11-30): the ONE git lookup of a commit's remote branches, for `isPushed` and `pushedAheadOf`
   * alike, so the branch match cannot drift apart: the first repository the board knows that answers, `{ repo, onBranch(name) }`
   * (`onBranch`: whether a remote branch of that name, origin/<name>, holds the commit; `onBranch(null)`: any remote branch), or null
   * when no repository knows the commit.
   */
  const remoteBranchesOf = async commit => {
    for (const repo of knownRepos()) {
      const out = await gitRunner()(['-C', repo.dir, 'branch', '-r', '--contains', commit])
      if (out === null) continue
      const lines = out.split(/\r?\n/).map(line => line.trim().replace(/^\*\s*/, '')).filter(Boolean)
      // F74 (chat 1's nit): with a branch named, the commit must be on THAT branch of a remote (origin/<branch>), not on any remote branch.
      return { repo, onBranch: name => (typeof name === 'string' && name !== '' ? lines.some(line => line.endsWith(`/${name}`)) : lines.length > 0) }
    }
    return null
  }
  /**
   * Signals change 3: whether a commit is on a remote branch of a repository the board knows (true, false), or null when
   * no repository knows it: the continuation line to a given-back step's next worker names a local-only commit.
   */
  const isPushed = async ({ commit, branch = null }) => {
    const found = await remoteBranchesOf(commit)
    return found === null ? null : found.onBranch(branch)
  }
  /** Signals change 3: whether a chat's process runs, by the board's last state (true, false, or null: not a lane, not known). */
  const runsNow = name => {
    const state = readState.last()
    const plainOf = one => String(one ?? '').trim().replace(state?.chatPrefix ?? '', '').trim().toLowerCase()
    const lane = (state?.chats ?? []).find(one => !one.isLeftover && plainOf(one.name) === plainOf(name))
    return lane === undefined ? null : lane.isRunning === false ? false : lane.isRunning === true ? true : null
  }

  // B110: an approval of merged work, and "Done" on what only the person could do, the board settles itself.
  const settle = (message, state) => settleByBoard(message, state, {
    work: workWriters,
    branchesNow,
    now: clock(),
    // B1668: the step is ticked by then, so nothing sends this word again.
    say: sent => store.sayKept([sent]),
    newId: () => randomBytes(8).toString('hex'),
  })

  // B296, B301: the work store, the one source of the work. Every board reads it; a store that is not there or cannot be
  // read is said on top of the page (work/read.mjs, `storeFault`), and nothing is drawn from the backlog file instead.
  // B1273 (F36a): which Claude account the app is on (src/appAccount.mjs). While it is not the board's, the store's pause reads
  // as the board's own hold ('away', pause.mjs `withAway`), so every reader holds: the state, the hand-out, the work API.
  const account = isDemo || config.project === '' ? null : accountWatch({
    appSessions: () => config.appSessions, setting: config.appAccount || null,
    record: join(HERE, 'data', 'app-account.json'), chatHome: resolve(HERE, chatHomeOf(config)), clock, log: line => console.log(line),
    // The tests' boards run fast (as WORKER_BOARD_TICK_MS); the board itself waits the minute after the app came back.
    ...(process.env.WORKER_BOARD_ACCOUNT_SETTLE_MS !== undefined && Number(process.env.WORKER_BOARD_ACCOUNT_SETTLE_MS) >= 0 ? { settleMs: Number(process.env.WORKER_BOARD_ACCOUNT_SETTLE_MS), everyMs: 500 } : {}),
    folders: () => readAccountFolders(config.appSessions, { keep: appChatsKeptOf(config) }),
    list: async () => parseList(await readFile(chatFile(config, 'chats', 'list.json'), 'utf8').catch(absentAs(''))),
    // B1283 (F37): the one ask per switch away, in the board's name (as the asset queue's), read back by its id; a copy that only shows asks nothing.
    ask: isShowOnly ? null : {
      file: async ({ title, text, options, advice }) => {
        const asked = await workAction({ action: 'ask', kind: 'decide', title, text: text.join('\n'), options, advice }, 'server')
        if (asked.ok) readState.reset()
        else console.error(`The account ask could not be filed: ${asked.why ?? asked.status}`)
        return asked.ok ? asked.result.id ?? null : null
      },
      close: async (id, why) => { await workAction({ action: 'withdraw', id, why }, 'server'); readState.reset() },
      stateOf: async id => {
        const item = (await readStore(workFolder(config))).items.get(id)
        return item === undefined ? null : { state: item.head.get('State'), answer: item.sections.get('Answer') ?? [] }
      },
    },
  })
  const storeWork = isDemo || config.project === '' ? null : storeKeeper({ dir: workFolder(config), clock })
  // Every store read asks the account first (cached a few seconds): a loop that reads the store before the first state read (the
  // hand-over's sequence at start) holds too. A failed read holds nothing (the board goes on as before).
  const accountNow = async () => {
    if (account === null) return null
    try {
      return await account.read()
    } catch (error) {
      loops.failed('app-account', error)
      return account.now()
    }
  }
  const work = storeWork === null ? async () => undefined : async () => withAway(await storeWork(), await accountNow())
  // The keeper's own calls stay (a write resets the kept read; the health summary reads the last one without waiting).
  // B1579: how often the store read was reset: the state thread keeps a read of its own and reads anew once this grew.
  let storeGen = 0
  if (storeWork !== null) {
    work.reset = () => {
      storeGen += 1
      storeWork.reset()
    }
    work.last = () => withAway(storeWork.last(), account?.now() ?? null)
  }
  // B297: the work store's API (work/api.mjs): the page's actions as the person, the work tool's as its chat. Each
  // change writes backlog.md anew as the store's view: the board that delivers writes the project's file; a copy with a
  // store of its own (outside the project) writes the view into that folder, never the project's backlog. A copy
  // without one only reads.
  const workDir = isDemo || config.project === '' ? null : workFolder(config)
  // Part C of the asset providers: where the chats' asset requests are kept (`.claude/assets`, beside the work store); none on a
  // board that only shows.
  // T5.2 P3: `<data>/pictures/assets` once the data moves, else `assets` beside the store (assetsFolderOf), as before.
  const assetsDir = workDir === null || isShowOnly ? null : resolve(HERE, assetsOf(config))
  /** B949: the asset requests by id, for the judges of the asset words (workLines.mjs); null when there is no folder or it cannot be read: such a word then holds. */
  const assetRequests = async () => {
    if (assetsDir === null) return null
    try {
      return new Map((await listAssets(assetsDir)).map(record => [record.id, record]))
    } catch {
      return null
    }
  }
  // T5.2 A1: the generated view is a runtime file (`backlogViewOf`: `<data>/local/backlog.md` once the data moves), never written into the game checkout.
  const viewFile = workDir === null ? null : !isShowOnly ? backlogViewOf(config) : isOwnWork(config) ? join(workDir, 'backlog.md') : null
  const workWriters = viewFile === null ? null : { dir: workDir, viewFile }
  // P3, the go-live line (src/goliveRunner.mjs): run by the board that writes the CPU mode file (the person's board) alone.
  const lineRuns = writesModeOf({ config, isDemo, isShowOnly, historyFrom }) && workDir !== null
  /** The go-live line's git check's limit, per git call: short, since every work call of that moment waits for the answer. */
  const LINE_GIT_MS = 15_000
  /** P3: the board's git for `line`: the branch's head on origin (null when origin has none) and the worktrees that have it checked out. */
  // Chat 1's core review of the combo (2026-11-30): asked in `workAction` BEFORE the call enters the store's queue, within LINE_GIT_MS, so a
  // slow GitHub never holds every other work call (F74's push check does the same).
  const lineGitOf = (args, { timeout = LINE_GIT_MS } = {}) => lineGitIn(args, { timeout, cwd: HERE })
  /**
   * Focus 2 (spec 2026-10-18, sections 3 and 6): a move of the Focus page, or a draft of the partner's (the page's route,
   * or the work tool's definition-draft and how-draft through the work API), written into the
   * goal map (src/focus.mjs); the person's word to the partner goes into the outbox as every other board word, the
   * partner woken through the main chat when its chat is not running (Review Focus 5). B1274: without the Workers mod it
   * waits, as a word to a chat that is not running (the copy-paste mode is gone).
   */
  /**
   * 2026-10-24: a move of the Vision tab, a word to the partner on the plan's own way: checked (src/planMoves.mjs) and
   * typed to the partner, a partner not running woken. No focus, evaluation or effort on it: a project with no focus yet
   * plans its product all the same (the user: "we have nothing so it should not rely on a focus").
   */
  const planNow = async body => {
    const state = await readState()
    // 2026-11-09 (reactive board, brief A): the person's own decisions are written into the plan file first, at once; the word then says so.
    const done = await planDecide(body, { canWrite: writesMap, partner: state.advisor ?? null, hasPartner: state.hasPartner, job: join(HERE, 'roles', 'partner.md'), file: productPlanFile(config), writesFile: PLAN_WRITES_FILE, now: clock() })
    if (!done.ok) return done
    // Written, and no partner chat to tell: the result carries the quiet note for the page.
    if (done.words === null) return { ok: true, result: done.result }
    return toPartner(done.words, done.result, state)
  }
  const focusNow = async body => {
    const state = await readState()
    const done = await focusMove(body, {
      canWrite: writesMap,
      goalsFile: projectFile(config, 'goals'),
      historyDir: projectFile(config, 'goalsHistory'),
      brainstormDir: projectFile(config, 'brainstorms'),
      brainstormFolder: config.brainstorms,
      now: clock(),
      partner: state.advisor ?? null,
      hasPartner: state.hasPartner,
      job: join(HERE, 'roles', 'partner.md'),
      // The Product owner (2026-10-31): the talk words go to the talk partner, with its job (src/talkPartner.mjs).
      talkPartner: talkPartnerOf(state),
      talkJob: join(HERE, 'roles', talkPartnerOf(state)?.role === OWNER_ROLE ? OWNER_JOB : 'partner.md'),
      // Focus 3: "Did we reach the goal?" is answered only once every part of the how is done, as the store says.
      allDone: focusAllDone(state.focus ?? null, body?.id),
      // Autopilot (the coordinator's ruling, 2026-10-31): the goal demo is asked with the steps that wait for its recap, each its own row.
      demoReady: focusAllDone(state.focus ?? null, body?.id, { forDemo: true }), recapRows: state.focus?.recapRows ?? [],
    })
    readState.reset()
    // 2026-10-24: a move that ended the goal guard's trip while the board still asked (Go, a tick) withdraws its ask. Not
    // awaited: this may run inside the work API's turn (a draft through the work tool), whose turn the withdraw waits on.
    if (done.ok) withdrawGuardAsk(done.result?.withdraw, `${body?.id ?? 'the goal'}: ${body?.command === 'how-go' ? 'Go on the how' : 'its tick'} ended the trip`)
    // B382: a goal that is not the focus may be evaluated meanwhile: while an evaluation runs, the partner stays on high effort.
    // B467: a goal map it cannot read is not "none running": the partner's effort stays as it is (shown and logged).
    const running = done.ok ? await loops.run('evaluations', () => evaluationsRunning({ goalsFile: projectFile(config, 'goals') })) : []
    const isKnown = Array.isArray(running)
    // B359: the partner's how-draft ended the goal guard's evaluation: back to the usual partner, unless another runs.
    // Stop and rethink: and the steps held for it go free (not awaited: this may run inside the work API's turn).
    if (done.ok && done.result?.evaluated === true) runLater('rethink-free', () => rethinkFreeNow(state))
    if (done.ok && done.result?.evaluated === true && isKnown && running.length === 0) await partnerMode(state, 'usual', 'the evaluation ended with the how: back to the usual partner')
    // 2026-10-24: Fable was for the evaluation that ended only: one that still runs keeps its own mode (Opus unless the person's A).
    else if (done.ok && done.result?.evaluated === true && isKnown) await loops.run('evaluations', async () => partnerModeNow(state, mode => `the evaluation ended with the how; another still runs, on ${PARTNER_MODES[mode].label}`))
    if (!done.ok || done.words === null) return done.ok ? { ok: true, result: done.result } : done
    // B352: Go on the how, and another goal as the focus, switch the partner back to the usual mode (the talk about the
    // same goal started again keeps it).
    // B354: something new waits in the map for its Done when: the focus did not change, so neither does the partner.
    const isSameFocus = body.command === 'focus' && (body.id === state.focus?.id || done.result?.isFocus === false)
    const back = isSameFocus || !isKnown || running.length > 0 ? null : effortBack(body.command, state.advisor?.effort)
    const main = state.restart?.main ?? null
    if (back !== null && main !== null) {
      const words = partnerEffortWords({ to: main, partner: state.advisor.name, session: state.advisor.appSession ?? null, mode: 'usual', why: back, forModel: setsRefusedOf(store.outbox(), clock()) })
      // B1274: it waits, also without the Workers mod (the copy-paste mode is gone). B1668: kept: the goal map is written by then.
      await store.sayKept([{ id: randomBytes(8).toString('hex'), at: clock(), ...words, state: 'waiting' }])
    }
    return toPartner(done.words, done.result, state)
  }
  /**
   * B352, B359: a word to the main chat to set the partner's mode, unless it runs on that mode already: it waits as every
   * board word. 2026-10-24: mode fable only with `yes`, the guard's ask the person answered A
   * (partnerEffortWords refuses it otherwise).
   */
  const partnerMode = async (state, mode, why, yes = null) => {
    const main = state.restart?.main ?? null
    if (main === null || (state.advisor ?? null) === null || (state.advisor.effort?.mode ?? 'usual') === mode) return
    const words = partnerEffortWords({ to: main, partner: state.advisor.name, session: state.advisor.appSession ?? null, mode, why, yes, forModel: setsRefusedOf(store.outbox(), clock()) })
    // B1668: kept: what it goes with (an evaluation's start or end) is written by then.
    await store.sayKept([{ id: randomBytes(8).toString('hex'), at: clock(), ...words, state: 'waiting' }])
  }
  /**
   * 2026-10-24: the partner's mode while the guard's evaluations run (src/focus.mjs `evaluationsMode`): Fable only when
   * every one that runs had the person's yes, else Opus at max; none running changes nothing here. `whyOf(mode, yes)`
   * says why, with the mode actually used.
   */
  const partnerModeNow = async (state, whyOf) => {
    const { mode, yes } = await evaluationsMode({ goalsFile: projectFile(config, 'goals'), items: async () => [...(await readStore(workDir)).items.values()] })
    if (mode !== 'usual') await partnerMode(state, mode, whyOf(mode, yes), yes)
  }
  /**
   * 2026-10-24: the board withdraws its own ask before an evaluation once the trip ended without it (Go, a tick, a goal
   * changed meanwhile). Never awaited inside a turn: it runs as a loop of its own.
   */
  /**
   * B754 (the person, 2026-10-28: phase out the main chat): a ticked step of a created proposal, written by the board
   * itself as the person (the work API's `new`, under the activity most of its goal's steps are in) and linked in its
   * goal's Steps line, as the main chat did. Answers `{ ok, result: { step } }` or why not.
   */
  const goalStepNow = async (body, state) => {
    if (isShowOnly || workDir === null) return { ok: false, status: 409, why: 'This board cannot write a step.' }
    const step = goalStepOf(body, state)
    if (!step.ok) return step
    return writeGoalStep(step)
  }
  /**
   * The step `goalStepOf` / `goalStepFor` worked out, written as the person and linked under its goal (and the Done when
   * bullets it is for). 2026-10-31: also what Create of a proposal does for each ticked step (`step` of the brainstorm route),
   * so the thread's Created line names the ids.
   */
  const writeGoalStep = async step => {
    const stored = await readStore(workDir)
    const activity = step.goal === null ? stored?.activities?.[0]?.name ?? null : activityFor(step.goal, stored?.items, stored?.activities)
    if (activity === null) return { ok: false, status: 409, why: 'The work store has no activity to put the step under.' }
    const made = await workAction({ action: 'new', title: step.title, activity, ...(step.goal === null ? {} : { goal: step.goal }), text: [`Description: ${step.description}`, ...(step.cost === '' ? [] : [`Time: ${step.cost}`]), 'From the goal map.', ...(step.mark === undefined ? [] : [step.mark])] }, 'person')
    if (!made.ok) return made
    // "Change this goal" (2026-10-31): a step of a change is also named under the Done when bullets it is for; work blocks
    // (2026-10-31): in a proposal of work blocks, on the Part lines of the blocks it is for.
    await linkUnderGoal(step.goal, made.result.id, step.blocks === undefined ? step.for ?? [] : [], step.blocks ?? [])
    readState.reset()
    return { ok: true, result: { step: made.result.id } }
  }
  /**
   * B754: a step the board wrote, added to its goal's Steps line in the goal map (the one link between the two).
   * "Change this goal": and to the goal's `Done when <n>:` bullets it is for (`bullets`); work blocks (2026-10-31): and to the
   * Part lines of the blocks it is for (`blocks`, their titles).
   */
  const linkUnderGoal = async (goal, id, bullets = [], blocks = []) => {
    if (goal === null || !writesMap) return
    const goalsAt = { file: projectFile(config, 'goals'), historyDir: projectFile(config, 'goalsHistory'), now: clock() }
    await changeGoalsFile(text => {
      const node = parseGoals(text).byId.get(goal)
      if (node === undefined) return { ok: true, text }
      let out = setGoalSteps(text, goal, [...node.steps, id])
      for (const n of bullets) if (out.ok) out = addDoneWhenStep(out.text, goal, n, id)
      for (const title of blocks) if (out.ok) out = addPartStep(out.text, goal, title, id)
      return out
    }, goalsAt)
  }
  /**
   * Phasing out the main chat (the person, 2026-10-28: "A, and send note"): a yes to the Advisor's recommendation,
   * carried out by the board itself, as the main chat did: the step written as the person under the goal the
   * recommendation is on and linked in its Steps line, or, when the recommendation names a step the store holds, that
   * step left to the hand-out. The answer is kept as delivered, so it closes the recommendation.
   */
  const recommendYesNow = async (body, state) => {
    const stored = await readStore(workDir)
    const checked = recommendYesOf(body, state, id => stored?.items?.has(id) === true)
    if (!checked.ok) return checked
    let step = checked.rec.step
    if (checked.step !== null) {
      const goalsFile = projectFile(config, 'goals')
      const text = existsSync(goalsFile) ? await readFile(goalsFile, 'utf8') : null
      const goal = text === null ? null : parseGoals(text).nodes.find(node => node.recommendation?.id === checked.rec.id)?.id ?? null
      const activity = goal === null ? stored?.activities?.[0]?.name ?? null : activityFor(goal, stored?.items, stored?.activities)
      if (activity === null) return { ok: false, status: 409, why: 'The work store has no activity to put the step under.' }
      const time = checked.step.cost === '' ? [] : [`Time: ${checked.step.cost}`]
      const made = await workAction({ action: 'new', title: checked.step.title, activity, ...(goal === null ? {} : { goal }), text: [`Description: ${checked.step.description}`, ...time, 'From the Advisor\'s recommendation.'] }, 'person')
      if (!made.ok) return made
      step = made.result.id
      await linkUnderGoal(goal, step)
    }
    const message = recommendYesAnswer({ rec: checked.rec, step, id: randomBytes(8).toString('hex'), now: clock() })
    // B1668: kept: the step is made by then, and a second yes would make another.
    await store.sayKept([message])
    readState.reset()
    return { ok: true, message }
  }
  /** Goals whose rethink is being started right now: the sweep below frees no hold of them in the meantime. */
  const rethinking = new Set()
  /**
   * Stop and rethink (docs/stop-and-rethink.md, T13.2.1): the person's POST /api/goals {command: 'rethink', id, part | of, text, pictures}.
   * In order: the holds and the person's words (the work API's rethink-hold, as the person), a stop for each worker on a held step
   * (the Stop button's own word, `sayNow` with command 'stop': no second copy of the stop logic), the evaluation of that topic
   * (src/focus.mjs startEvaluation), and one talk word to the talk partner. Answers `{ ok, result: { topic, held, stopped, notStopped,
   * evaluation: 'started' | 'running' } }`; `running`: an evaluation of the goal ran already, the words went to the partner as more.
   */
  const rethinkNow = async body => {
    if (!writesMap || workWriters === null || workDir === null) return { ok: false, status: 403, why: 'This board only shows: stop and rethink on the board that delivers.' }
    const id = typeof body?.id === 'string' ? body.id.trim() : ''
    if (!/^G\d+$/.test(id)) return { ok: false, status: 400, why: 'Name the goal by its id (G12).' }
    const text = String(body?.text ?? '').replace(/\s+/g, ' ').trim()
    if (text === '') return { ok: false, status: 400, why: 'Say what is wrong, in your words.' }
    const state = await readState()
    const talker = talkPartnerOf(state)
    if ((state.advisor ?? null) === null || talker === null) return { ok: false, status: 409, why: partnerWhy(state.hasPartner) }
    const pictures = (Array.isArray(body.pictures) ? body.pictures : []).filter(one => typeof one === 'string' && one.trim() !== '').map(one => one.trim()).slice(0, 8)
    for (const path of pictures) {
      if (!(await stat(inProject(config.project, path)).then(file => file.isFile(), () => false))) return { ok: false, status: 409, why: 'A picture is not there any more: paste it again.' }
    }
    rethinking.add(id)
    try {
      const part = typeof body.part === 'string' && body.part.trim() !== '' ? body.part.trim() : null
      const of = typeof body.of === 'string' && body.of.trim() !== '' ? body.of.trim() : null
      const held = await workAction({ action: 'rethink-hold', goal: id, ...(part === null ? {} : { title: part }), ...(of === null ? {} : { of }), text, pictures }, 'person')
      if (!held.ok) return held
      const { topic, held: ids, stop, evaluationPart, steps: topicSteps, minute } = held.result
      // The Stop button's word, once per worker (an earlier stop of that worker still open is refused by it, and said).
      const main = state.workers?.main ?? state.restart?.main ?? null
      const stopped = []
      const notStopped = []
      for (const owner of new Set(stop.map(one => one.owner))) {
        const sent = main === null ? { ok: false, why: 'No main chat is on the board.' } : await sayNow({ to: main, command: 'stop', chat: owner, sure: true })
        for (const one of stop.filter(other => other.owner === owner)) (sent.ok ? stopped : notStopped).push(sent.ok ? one : { ...one, why: sent.why })
      }
      const store = (await readStore(workDir)).items
      const newest = [...topicSteps].sort((a, b) => Number(b.slice(1)) - Number(a.slice(1)))[0]
      const found = newest === undefined ? null : rowWordsOf(newest, store, state.recapRows ?? [], { includeOwn: true })
      // The words just given stand on the held steps too: they are no "earlier" words. The Workers mod refuses a line over maxMessageChars, so the
      // earlier words get what the rest of the evaluate word leaves (the older ones are named by file, rowWordsText).
      const earlier = found === null ? '' : rowWordsText({ ...found, words: found.words.filter(one => !(one.at === minute && String(one.words).replace(/\s+/g, ' ').trim() === text)) }, { workPrefix: `${wordsPath(config, workFolder(config))}/`, budget: Math.max(300, config.maxMessageChars - 1500 - text.length), chars: 400 })
      const started = await startEvaluation(id, {
        canWrite: writesMap, goalsFile: projectFile(config, 'goals'), historyDir: projectFile(config, 'goalsHistory'), now: clock(),
        partner: state.advisor, hasPartner: state.hasPartner, job: join(HERE, 'roles', 'partner.md'), items: async () => [...(await readStore(workDir)).items.values()],
        approveRebuilds: rebuildsApproved(config), maxChars: config.maxMessageChars,
        part: evaluationPart, topic, held: ids, asked: { text, pictures, earlier },
      })
      readState.reset()
      if (!started.ok) {
        // The evaluation did not start, so there is no end to wait for: the holds go at once.
        await workAction({ action: 'rethink-free', goal: id }, 'server')
        return started
      }
      if (started.result.started) await partnerModeNow(state, mode => `a rethink the person asked for: ${id} "${topic}" on ${PARTNER_MODES[mode].label}`)
      if (started.words !== null) await toPartner(started.words, {}, state)
      await toPartner(rethinkTalkWords({ to: talker.name, goal: { id }, topic, held: ids, stopped, text, pictures }), {}, state)
      return { ok: true, result: { topic, held: ids, stopped, notStopped, evaluation: started.result.running ? 'running' : 'started' } }
    } finally {
      rethinking.delete(id)
    }
  }
  /**
   * Stop and rethink, the end: a goal whose steps hold `Waits for: the rethink of G<n> ...` and whose evaluation no longer runs (its
   * marked how-draft, a Go, the goal ticked) gets them cleared (the work API's rethink-free), and the partner one line: "held for
   * the rethink, now free: B.., B..; drop or keep each". Not for a goal whose rethink is being started (`rethinking`).
   */
  const rethinkFreeNow = async state => {
    if (!writesMap || workWriters === null || workDir === null) return
    // Only an end that is recorded frees a hold: the goal is in the map and no longer has its evaluation lines (src/work/rethink.mjs goalsToFree).
    const mapText = await readFile(projectFile(config, 'goals'), 'utf8')
    const nodes = parseGoals(mapText).nodes
    const goals = new Set()
    for (const item of (await readStore(workDir)).items.values()) {
      if (item.head.get('Kind') !== 'step') continue
      for (const hold of rethinkHolds(item.head.get('Waits for'))) goals.add(/ (G\d+) /.exec(hold)[1])
    }
    for (const goal of goalsToFree(nodes, goals, rethinking)) {
      const done = await workAction({ action: 'rethink-free', goal }, 'server')
      if (!done.ok) throw new Error(`The rethink of ${goal} could not be freed: ${done.why}`)
      if (done.result.freed.length > 0 && (state.advisor ?? null) !== null) await toPartner(workWords(state.advisor.name, goal, `held for the rethink, now free: ${done.result.freed.join(', ')}; drop or keep each`), {}, state)
    }
  }
  const withdrawGuardAsk = (id, why) => {
    if (typeof id !== 'string' || !/^Q\d+$/.test(id)) return
    runLater('guard', async () => {
      const done = await workAction({ action: 'withdraw', id, why }, 'server')
      // One that is no longer open (answered meanwhile) needs nothing.
      if (!done.ok && done.status !== 409) throw new Error(`${id} could not be withdrawn: ${done.why}`)
    })
  }
  /**
   * B359: the goal guard, after a failed check of goal `id` (a step's result check or the goal's re-check), or an answer
   * of one of its asks: when a part trips (B752: its second failed check without real progress, else its third, since
   * Go, else since its first refined step) the partner is switched to Opus at max and asked for the fundamental
   * evaluation at once, with what was tried: no model question to the person (the person, 2026-10-28).
   * B1669: with the partner's chat missing (the settings name one) it can't ask it, so a goal that trips the guard now is kept until
   * the chat is back (`waitingGuards`, run by waitingGuardsNow); until then nothing ran the guard again before another failed check
   * or answer. One whose map or store can't be read is kept too. A board whose settings name no partner keeps none. Answers true
   * when it ran to its end.
   */
  const waitingGuards = guardWaiting({ file: join(HERE, 'data', 'guard-waiting.json') })
  const guardNow = async id => {
    if (!writesMap || workDir === null || id === null) return false
    const state = await readState()
    // B446: a store it cannot read fails the guard's loop (shown and logged) instead of counting no attempt.
    const items = async () => [...(await readStore(workDir)).items.values()]
    if ((state.advisor ?? null) === null) {
      if (namesPartner(config)) await keepTripped(waitingGuards, id, () => guardTrips(id, { goalsFile: projectFile(config, 'goals'), items }))
      return false
    }
    // The review of 2026-10-24: an ask from before B752 that stood open is withdrawn outside the goal map's turn
    // (src/focus.mjs `guardGoal`), reading the store anew at each step.
    const done = await guardGoal(id, {
      canWrite: writesMap, goalsFile: projectFile(config, 'goals'), historyDir: projectFile(config, 'goalsHistory'), now: clock(),
      partner: state.advisor, job: join(HERE, 'roles', 'partner.md'), items, approveRebuilds: rebuildsApproved(config), maxChars: config.maxMessageChars,
      withdrawAsk: async (ask, why) => withdrawGuardAsk(ask, why),
    })
    if (!done.ok) throw new Error(done.why ?? `the goal guard of ${id} failed`)
    if (done.words === null) return true
    await partnerModeNow(state, (mode, yes) => `the goal guard: ${id} keeps failing its checks: a fundamental evaluation on ${PARTNER_MODES[mode].label}${mode === 'fable' ? `, the person's yes on ${yes}` : ''}`)
    await toPartner(done.words, {}, state)
    return true
  }
  /**
   * B528: while an evaluation runs and has not ended, its word goes to the partner again every 30 minutes (src/focus.mjs
   * `evaluationsAgain`), so a word that did not arrive (refused, expired, lost) never leaves it waiting unseen. Not while
   * the person pauses. B1669: the goals kept while the partner's chat was missing are waitingGuardsNow's, after this one.
   */
  const evaluateAgainNow = async state => {
    if (!writesMap || workDir === null || (state.advisor ?? null) === null || isHolding(state.pause)) return
    // 2026-10-24: a guard whose ask to the person stands: its answer starts the evaluation, also one the board missed.
    for (const id of await guardsAsking({ goalsFile: projectFile(config, 'goals') })) await loops.run('guard', () => guardNow(id))
    // 2026-10-24: Fable never stays on: a partner the board set on Fable goes back once no evaluation with the person's yes
    // runs (the goal ticked meanwhile, or another without a yes).
    if (state.advisor.effort?.mode === 'fable') {
      const back = fableBack(state.advisor.effort ?? null, await evaluationsMode({ goalsFile: projectFile(config, 'goals'), items: async () => [...(await readStore(workDir)).items.values()] }))
      if (back !== null) await partnerMode(state, back.mode, back.why)
    }
    const again = await evaluationsAgain({
      canWrite: writesMap, goalsFile: projectFile(config, 'goals'), now: clock(), outbox: store.outbox(), partner: state.advisor,
      items: async () => [...(await readStore(workDir)).items.values()], job: join(HERE, 'roles', 'partner.md'),
      approveRebuilds: rebuildsApproved(config), maxChars: config.maxMessageChars,
    })
    if (again.length === 0) return
    await partnerModeNow(state, mode => `the goal guard: the evaluation of ${again.map(words => words.about).join(', ')} has not ended (${PARTNER_MODES[mode].label})`)
    for (const words of again) await toPartner(words, {}, state)
  }
  /**
   * B1669: at every pass, the goals kept while the partner's chat was missing (guardNow): the guard runs for each once the chat is
   * back and the person does not pause. Before that, a goal whose write failed is written again, so a restart keeps it. Nobody
   * waits for it (`lookAtWaiting`), so a file that hangs holds no pass. Only for those goals, never for every open one: failed
   * checks from before a Go count again once the person's No reopens the how (src/guardWaiting.mjs). A closing board starts none.
   */
  const waitingGuardsNow = state => {
    if (!writesMap || workDir === null || isClosing) return
    lookAtWaiting({ goals: waitingGuards, loops, canRun: (state.advisor ?? null) !== null && !isHolding(state.pause), run: guardNow })
  }
  /**
   * B677: every part of the focus goal is done and it has no Demo line: the word `goal demo:` goes to the partner once, then
   * every hour while it is not answered, three times at most (src/focus.mjs demoAgain). Not while the person pauses.
   */
  const demoNow = async state => {
    if (!writesMap || workDir === null || (state.advisor ?? null) === null || isHolding(state.pause)) return
    const words = await demoAgain({
      canWrite: writesMap, goalsFile: projectFile(config, 'goals'), historyDir: projectFile(config, 'goalsHistory'), now: clock(),
      partner: state.advisor, job: join(HERE, 'roles', 'partner.md'), focus: state.focus ?? null,
    })
    for (const one of words) await toPartner(one, {}, state)
  }
  /**
   * The backup focus (the person, 2026-11-24, their yes to "the backup becomes the focus by itself"): once the focus is done
   * or gone, the backup is picked as the person's Pick would (the partner gets its `focus:` word); a backup that is done or gone
   * loses its line. Not while the person pauses, and only on the board that writes the map with a partner on it.
   */
  const BACKUP_RETRY_MS = 10 * 60_000
  const backupNow = async state => {
    if (!writesMap || workDir === null || (state.advisor ?? null) === null || isHolding(state.pause)) return
    const text = await readFile(projectFile(config, 'goals'), 'utf8').catch(error => (error.code === 'ENOENT' ? null : Promise.reject(error)))
    if (text === null) return
    const due = backupDue(parseGoals(text))
    if (due === null) return
    if (due.clear === true) {
      const cleared = await changeGoalsFile(one => setBackup(one, null), { file: projectFile(config, 'goals'), historyDir: projectFile(config, 'goalsHistory'), now: clock() })
      if (!cleared.ok) throw new Error(`the backup line could not be taken out: ${cleared.why}`)
      readState.reset()
      return
    }
    // Principle 8: a pick the board refused is said once and tried again after BACKUP_RETRY_MS, never at every pass.
    if (backupRefused !== null && backupRefused.id === due.pick && clock() - backupRefused.at < BACKUP_RETRY_MS) return
    const picked = await focusNow({ command: 'focus', id: due.pick })
    if (!picked.ok) {
      backupRefused = { id: due.pick, at: clock() }
      console.error(`The backup ${due.pick} could not become the focus: ${picked.why ?? picked.status}. Tried again in ${BACKUP_RETRY_MS / 60_000} minutes.`)
      return
    }
    backupRefused = null
    console.error(`The focus is done: the backup ${due.pick} is the focus now.`)
  }
  /** The backup pick the board was refused last (`{ id, at }`), so it is not tried at every pass. */
  let backupRefused = null
  /**
   * T17.1 (the coordinator's review of 6f197a4): while the focus goal's recap has its next round being made, each next try (a step of
   * the goal filed or reopened after the person's Send, no Quality Assurance task) that turned done is told to the partner, once per
   * step: it writes the round with that row and `pending` for the rest, so the person can judge what is ready. Not while the person pauses.
   */
  const recapRoundNow = async state => {
    const making = state.recapMaking ?? null
    const waiting = state.recapWaiting ?? null
    if (!writesMap || workDir === null || (state.advisor ?? null) === null || isHolding(state.pause) || (making === null && waiting === null)) return
    // 2026-11-05: a row sent back in an earlier round whose try is in is told the same way ("is in"), once per step.
    const told = new Set()
    const lists = [
      [making, making === null ? [] : recapRoundDue(making, store.outbox()), false],
      [waiting, waiting === null ? [] : recapRoundDue({ goal: waiting.goal, doneSteps: waiting.steps }, store.outbox()), true],
    ]
    for (const [one, due, isIn] of lists) {
      for (const step of due) {
        if (told.has(step)) continue
        told.add(step)
        await toPartner(recapRoundWords(state.advisor.name, { goal: one.goal, round: one.round, step, path: one.path, job: join(HERE, 'roles', 'partner.md'), isIn }), {}, state)
      }
    }
  }
  /**
   * Autopilot (2026-10-31, src/work/autopilot.mjs): the board's pass over the asks (the work API's `autopilot`), then what it
   * names: the chats an answer wakes, the Advisor's refine word for a step whose questions it answered or sent back (as the
   * page's "Take the advice" does), and the main chat's word for each ask routed to it. `sweep` (the switch-on only, 2026-11-02):
   * the pass also judges the asks it routed to the person anew and keeps what it moved into the recap for the Undo (work API
   * `autopilot`); answers the pass's result.
   */
  const autopilotNow = async (state, { sweep = false } = {}) => {
    if (workDir === null || isShowOnly) return undefined
    const done = await workAction({ action: 'autopilot', on: config.autopilot === true, ...(sweep ? { sweep: true } : {}) }, 'server')
    if (!done.ok) throw new Error(done.why ?? 'autopilot was refused')
    for (const wake of done.result.wakes ?? []) await sendWakes({ ok: true, result: { wake } })
    const advisor = state.advisor?.name ?? null
    for (const one of done.result.refines ?? []) {
      if (advisor !== null && sayNow !== null) await sayNow({ to: advisor, command: 'refine', step: one.step, isAuto: true }, { isOnce: true })
    }
    await mainAsksNow(await readState(), done.result.mainAsks ?? [])
    return done
  }
  /**
   * Autopilot: the main chat is woken for an ask routed to it as the partner is for one routed to it: the work line through
   * the delivery's `sendOnce` (command `work`, kind `main-ask`), once per ask (once more when its word was closed). Only while
   * the main chat runs and is free: a word for it never waits for a main chat that does not run (it is closed here), so it is
   * never a reason to open a chat by itself (src/wake.mjs `nobodyRunsSpell`). Its answer comes by `work partner-answer` or `work escalate`;
   * after the partner's 30 minutes the board hands the ask to the person (work API `autopilot`).
   */
  const MAIN_ASK = 'main-ask'
  const mainAsksNow = async (state, ids) => {
    const main = (state.chats ?? []).find(lane => lane.isMain && !lane.isLeftover) ?? null
    const runs = main !== null && main.isRunning === true
    // B978: the state is read anew only when this pass changed the outbox: it runs on every server tick, and an unconditional
    // reset forced a whole rebuild each time (103 of 372 rebuilds in 16 min on the live board).
    let changed = 0
    for (const message of store.outbox().filter(one => one.kind === MAIN_ASK && one.state === 'waiting' && (!runs || one.to !== main.name))) {
      await store.update(message.id, { state: 'dropped', why: 'the main chat does not run: Autopilot asks it again once it is free', closedAt: clock() })
      changed += 1
    }
    if (runs && mayWake(state, main.name)) {
      for (const id of ids) {
        const words = store.outbox().filter(one => one.kind === MAIN_ASK && one.about === id)
        if (words.length >= 2 || words.some(one => ['waiting', 'taken', 'delivered'].includes(one.state))) continue
        const sent = await sendOnce({
          dir: workDir, key: `main-ask ${id} ${main.name}${words.length > 0 ? ' again' : ''}`, words: { ...workWords(main.name, id, mainAskWords(id)), kind: MAIN_ASK },
          outbox: store, state, now: clock(), maxChars: config.maxMessageChars, newId: () => randomBytes(8).toString('hex'), keep,
        })
        if (sent !== null) changed += 1
      }
    }
    if (changed > 0) readState.reset()
  }
  /**
   * T20.1 (the person, 2026-11-04: "These numbers are all over the place and non consistent"): what the board knows of a recap beyond its file,
   * for the page of its popup: the rows being reworked (a step of the row, or a fix in its chains, is under way) and the kept looks of the
   * goal, from the state's one reading of the focus goal's recap round (src/recapRound.mjs). null for any other recap.
   */
  const recapStoreOf = (state, goal, path) => {
    const round = state.recapRound ?? null
    const same = value => String(value ?? '').replaceAll('\\', '/')
    if (round === null || round.goal !== goal || same(round.path) !== same(path)) return null
    return { rework: new Map(Object.entries(round.rework ?? {})), looks: round.looks ?? [] }
  }
  /** B860: why the person's feedback on a goal demo cannot be taken here, or null. */
  const demoFeedbackWhyNot = async () => {
    if (isDemo) return 'This is the demo: it keeps no feedback.'
    if (!writesMap) return `This board only shows. Send your feedback on the board that delivers: http://${HOST}:${recordingPort}/`
    if (((await readState()).advisor ?? null) === null) return 'No partner chat is on the board to take your feedback: start it first.'
    return null
  }
  /**
   * B860: the person's Send on a goal demo: each part Approved or Sent back with a comment. Checked against the round the demo
   * shows (a round sent already, a part the demo lacks, a part sent back without words: refused, nothing written); then
   * feedback.json beside the demo, the person's words on the demo's step (once), and one word to the partner. One Send at a time.
   */
  let demoTurn = Promise.resolve()
  const demoFeedbackNow = body => {
    const run = async () => {
      const why = await demoFeedbackWhyNot()
      if (why !== null) return { ok: false, status: 409, why }
      const state = await readState()
      const found = await readDemo(pictureHome(state.project), shownRoots(config), body?.path)
      if (found === null) return { ok: false, status: 404, why: 'No such goal demo.' }
      if (found.why !== undefined) return { ok: false, status: 422, why: found.why }
      const store = recapStoreOf(state, found.base.goal, body?.path)
      const checked = checkSend(roundPage(found.base, found.feedback, { changedAt: found.changedAt, rework: store?.rework, looks: store?.looks }), body)
      if (!checked.ok) return checked
      // T20.1: the kept looks the person judged in this Send are answered as their window's form answers them (approve: "Looks right
      // (your recap, round N)"; send back: "Send back: <note>"), and the chat that asked is woken with it. A Send of looks alone writes no round.
      const looked = []
      const lookFailed = []
      for (const look of checked.looks) {
        const note = look.comment === '' ? '' : `: ${look.comment}`
        // A kept do (an own-senses do the main chat or the partner handed on) is answered "Done", as its window's form does.
        const isDo = (store?.looks ?? []).find(one => one.ask === look.ask)?.asks === 'do'
        const verdictWords = isDo ? `Marked done in your recap, round ${checked.round}` : `Looks right (your recap, round ${checked.round})`
        const text = look.verdict === 'approved' ? `${verdictWords}${note}` : `Send back: ${look.comment}`
        const answered = workDir === null ? { ok: false } : await workAction({ action: 'answer', id: look.ask, verdict: look.verdict === 'approved' ? (isDo ? 'done' : 'approve') : 'reject', text }, 'person')
        if (answered.ok) {
          looked.push(look.ask)
          await sendWakes(answered)
        } else lookFailed.push(look.ask)
      }
      if (checked.parts.length === 0) {
        readState.reset()
        const looksLeft = (store?.looks ?? []).filter(look => !looked.includes(look.ask)).length
        // Every row approved before and the last looks answered now: the recap is done (the review of 2026-11-04).
        const isDone = roundPage(found.base, found.feedback, { rework: store?.rework }).feedback.done && looksLeft === 0
        return { ok: true, result: { round: checked.round, approved: 0, sentBack: 0, looks: looked.length, lookFailed, looksLeft, done: isDone, notedOn: null, closed: [], said: null } }
      }
      await writeFeedback(found.file, withRound(found.feedback, checked.round, checked.parts, stampOf(clock())))
      readState.reset()
      const said = wordsOfRound(found.base, checked.round, checked.parts)
      const after = roundPage(found.base, withRound(found.feedback, checked.round, checked.parts, ''), { rework: store?.rework })
      // The person's words stand on the demo's step; a step that is gone does not stop the feedback (it is kept and the partner has it).
      let notedOn = null
      if (found.base.step !== null && workDir !== null) {
        const noted = await workAction({ action: 'words', id: found.base.step, text: said.lines.join('\n'), where: 'in the goal demo', recheck: false }, 'person')
        if (noted.ok) notedOn = found.base.step
      }
      // B878 (X116): the person's Approve closes the steps the part shows that wait in review (done, their verdict in the
      // History); a step sent back gets their words, and the partner's word names it, so the partner makes its fix.
      const closed = []
      // The wait line (T22): the steps of the parts sent back that wait in review: their next tries filed is this Send's own result.
      const backSteps = []
      // Autopilot (2026-10-31): each ask that waits for this recap (Route: recap) under a step of a part they judged closes with
      // their verdict first, and its chat is told.
      if (workDir !== null) {
        const parts = checked.parts.map(part => ({ ...part, steps: rowsOfDemo(found.base).find(row => row.key === part.key)?.steps ?? [], title: rowsOfDemo(found.base).find(row => row.key === part.key)?.title ?? '' }))
        const answered = await workAction({ action: 'recap-answered', goal: found.base.goal, round: checked.round, path: body.path, parts }, 'server')
        for (const wake of answered.ok ? answered.result.wakes ?? [] : []) await sendWakes({ ok: true, result: { wake } })
      }
      if (workDir !== null) {
        const stored = await readStore(workDir)
        const inReview = id => stored.items.get(id)?.head.get('State') === 'review'
        const verdict = `approved in the recap of ${found.base.goal}, round ${checked.round}`
        for (const id of said.closes.filter(inReview)) {
          const ticked = await workAction({ action: 'tick', id, verdict }, 'person')
          if (ticked.ok) closed.push(id)
        }
        for (const part of said.back) {
          for (const id of part.steps.filter(inReview)) {
            await workAction({ action: 'words', id, recheck: false, text: `Sent back in the recap of ${found.base.goal}, round ${checked.round}: ${part.title}: "${part.comment}"`, where: 'in the goal demo' }, 'person')
            backSteps.push(id)
          }
        }
      }
      const left = after.sections.flatMap(section => section.rows).filter(row => row.said === undefined).length
      // The review of 2026-11-04: the recap is done only when no kept look or do still waits for them: every row approved leaves the looks they
      // did not judge in this Send still to answer (`looksLeft`), and neither the page nor the partner's word says "approved, done" then.
      const looksLeft = (store?.looks ?? []).filter(look => !looked.includes(look.ask)).length
      const isDone = after.feedback.done && looksLeft === 0
      const told = await toPartner({
        ...recapFeedbackWords(state.advisor.name, {
          goal: found.base.goal, title: found.base.title, step: notedOn ?? found.base.step, round: checked.round, approved: said.approved, back: said.back,
          done: isDone, left, looksLeft, path: body.path, job: join(HERE, 'roles', 'partner.md'),
        }),
        // T22: the steps whose next tries make this Send done (src/waitLine.mjs `recapDone`); the page finds its line by `said`.
        ...(backSteps.length === 0 ? {} : { backSteps: [...new Set(backSteps)] }),
      }, {}, state)
      return { ok: true, result: { round: checked.round, approved: said.approved.length, sentBack: said.back.length, looks: looked.length, lookFailed, looksLeft, done: isDone, notedOn, closed, said: told.result?.said ?? null } }
    }
    const turn = demoTurn.then(run, run)
    // The caller has the turn itself, with its error; the next Send only waits for this one to end.
    demoTurn = turn.then(() => undefined, error => { console.error(`The goal demo's feedback failed: ${error?.message ?? error}`) })
    return turn
  }
  /**
   * Focus 2: the person's word to the partner into the outbox (B1274: it waits, also without the Workers mod); a partner not running is
   * woken. B1668: kept when it can't be written: what it tells of (a move, feedback, an evaluation) is on file by then.
   */
  const toPartner = async (words, result, state) => {
    const message = { id: randomBytes(8).toString('hex'), at: clock(), ...words, state: 'waiting' }
    await store.sayKept([message])
    readState.reset()
    // Signals change 4: a partner that does not run is woken by the wake procedure (src/wake.mjs), no start word.
    return { ok: true, result: { ...result, said: message.id } }
  }
  /**
   * B775: the person's "Find obsolete items": the work API writes the check with each open item's evidence, then the board
   * types one word to the partner (`obsolete-check`: the ids; the partner reads the evidence with `work obsolete`). A partner
   * not running is woken as for any word to it; a board with no partner chat refuses before the check is written.
   */
  const obsoleteStart = async ({ by = null } = {}) => {
    const state = await readState()
    const partner = state.advisor ?? null
    if (partner === null) return { ok: false, status: 409, why: partnerWhy(state.hasPartner) }
    const done = await workAction({ action: 'obsolete-check', ...(by === null ? {} : { by }) }, 'person')
    if (!done.ok || done.result.obsoleteCheck === undefined) return done
    return toPartner(obsoleteWords(partner.name, { ids: done.result.obsoleteCheck.ids, job: join(HERE, 'roles', 'partner.md') }), done.result, state)
  }
  /**
   * The wait line (T22, the board-dev chat's condition 2: "Send again re-runs the wake procedure through the wake record (one
   * counter per chat and spell), never a bare resend; hidden while a wake is pending"): the person's Send again on a word its
   * chat did not pick up. ONE new attempt (wake.mjs `personAgain`, change 7: outside the cap of one try per path, refused while
   * any attempt of the spell is pending): the message way when a chat that may send claims and the chat has an app id (the
   * record holds it for the next hand, which carries it with the job id the hands route gives a claim, `wakeJobId`), else
   * the launch at once. Code: it answers at once; the line then reads the record ("waking X (message on its way)").
   */
  const wakeAgainNow = async body => {
    if (isShowOnly || bridgeKey === null) return { ok: false, status: 409, why: 'This board wakes no chat.' }
    // The review of 2026-11-02 (3): as the wake pass, never while the board ends, never where another board process of the
    // project runs the loops, and never while the person pauses the chats (the resume wakes them).
    if (isClosing) return { ok: false, status: 503, why: 'The board restarts: try again in a moment.' }
    // B1864: behind mayWrite's guard of its route; the words in one order all the same (`loopNo`).
    if (!(await ownsLoops())) return { ok: false, status: 409, why: await loopNo('wake') }
    const state = await readState()
    if (isHolding(state.pause) || state.pause?.state === 'resuming') return { ok: false, status: 409, why: 'You paused the chats: Resume all wakes them.' }
    const chat = typeof body?.chat === 'string' ? body.chat : ''
    const lane = boardLanes(state).find(one => one.name === chat && one.isLeftover !== true) ?? null
    if (lane === null) return { ok: false, status: 404, why: 'That chat is not on the board.' }
    const spell = spellOf(lane)
    if (spell === null) return { ok: false, status: 409, why: `${chat} runs: there is nothing to wake. Its word waits in its queue.` }
    // The review of 2026-11-02 (6): only into the record's newest entry of the chat, the one the hands route and the pass read:
    // an older kept spell (A, B, then A again) would hold the attempt where no hand ever finds it.
    const newest = wakes.wakes.get(chat)?.at(-1) ?? null
    if (newest !== null && newest.spell !== spell) return { ok: false, status: 409, why: `The board's wake record of ${chat} is on a newer sleep than its chat shows: open its chat.` }
    const facts = wakeFacts()
    const paths = wakePathsOf(lane, facts.canLaunch)
    const now = clock()
    // F17 review 4, 15: while the app refuses the hands' sends, Send again is one carry word (a free chat's model, else the courier while it
    // calls), as its own attempt; with neither, the launch way below.
    // B1271 (chat 1's review 2): also while every hand that claims is refused: an AGAIN_BY message no refused hand may take would fail.
    const refused = carryingNow(now)
    if (refused !== null && paths.includes('message')) {
      const carrier = carrierOf(carriersOf(state), { target: chat, main: state.restart?.main ?? null, now, outbox: store.outbox() })
      if (carrier !== null || courierAlive(lastCourierAt, now)) {
        if (carriedChats(store.outbox()).has(chat)) return { ok: false, status: 409, why: `A wake of ${chat} is on its way already.` }
        const id = randomBytes(8).toString('hex')
        const attempt = personAgain(wakes, { chat, spell, path: 'message', by: carrier?.name ?? COURIER, jobId: id, now, runBefore: reports?.get(chat)?.run ?? null, carry: carrier === null ? 'courier' : 'model' })
        if (attempt === false) return { ok: false, status: 409, why: `A wake of ${chat} is on its way already.` }
        // B1668: kept: the attempt stands in the wake record by then, so a second press is refused.
        await store.sayKept([carryWord({ id, at: now, need: { chat, spell, appSession: wakeIdsOf(lane).appSession, text: WORDS_LINE }, carrier: carrier?.name ?? null })])
        wakesChanged()
        console.log(`Wake: the person asked to wake ${chat} again at ${timeOf(now)}: through ${carrierWords(attempt.by)}.`)
        return { ok: true, message: { command: 'wake-again', chat, path: 'message' } }
      }
    }
    if (facts.senderClaims && refused === null && paths.includes('message')) {
      const attempt = personAgain(wakes, { chat, spell, path: 'message', by: AGAIN_BY, jobId: wakeJobId(spell, chat), now, runBefore: reports?.get(chat)?.run ?? null })
      if (attempt === false) return { ok: false, status: 409, why: `A wake of ${chat} is on its way already.` }
      wakesChanged()
      console.log(`Wake: the person asked to wake ${chat} again at ${timeOf(now)}: a message, for the next chat that can send.`)
      return { ok: true, message: { command: 'wake-again', chat, path: 'message' } }
    }
    if (paths.includes('launch')) {
      if (isOpening) return { ok: false, status: 409, why: 'The board is launching a chat now: try again in a moment.' }
      // B986: the lane's own chat (ownChat.mjs), never the title's.
      const launched = await launchFor({ target: { chat, session: wakeIdsOf(lane).session }, key: chat, spell, now, again: true })
      if (!launched) return { ok: false, status: 409, why: openBlocked === null ? `A wake of ${chat} is on its way already.` : `The board cannot launch ${chat}: ${openBlocked}. Open its chat.` }
      return { ok: true, message: { command: 'wake-again', chat, path: 'launch' } }
    }
    return { ok: false, status: 409, why: `The board has no way to wake ${chat} now (no chat that can send, and no launch): open its chat.` }
  }
  /**
   * The wait line (T22): the state's `waits` (src/waitLine.mjs `waitsOf`) from the raw outbox (as rule 8 reads it), the board's
   * kept turn reports, the store, the obsolete check's record and the supervisor's last sweep. `{}` on the demo, and when the
   * view cannot be made (a line is information: it never stops the state).
   */
  // T22 wave 2 (the review of 2026-11-04): the first moment each result without a time of its own was seen (a stop, a remove), so a line never
  // reads the clock of each draw, also on a board process that does not write the outbox.
  const waitsFirstSeen = new Map()
  // P3 (no silent end): the last lines that were made well and when. A pass that fails gives these back with `asOf`, so the page draws the
  // last lines under "as of HH:MM" and a card never loses its line (nor reads a missing one as done) because one pass threw.
  const waitsGood = lastGoodWaits()
  /** `{ waits, asOf }`: asOf null when this pass went well; else the time of the lines kept. */
  const waitsNow = async (state, stored, supervised) => {
    if (isDemo || state === null) return { waits: {}, asOf: null }
    try {
      const now = clock()
      const items = stored?.ok === true ? stored.items : new Map()
      const outbox = store.outbox()
      const judge = wordJudge({ state, items, outbox, keep, settings: config.supervisor ?? {}, assets: await assetRequests(), now })
      const obsolete = workDir === null ? null : (await readObsoleteFile(workDir)).record
      const { waits, seen } = splitSeen(waitsOf({ state, outbox, now, keep, judge, reports, items, obsolete, sweep: supervised?.lastSweep ?? null, firstSeen: waitsFirstSeen, unknownMs: (Number.isFinite(config.unknownAfterSeconds) ? config.unknownAfterSeconds : 30) * 1000, startedAt }))
      // The review of 2026-11-02 (2a): a turn seen ended, an action's own result seen, is kept on its word once and read first
      // from then on (a later turn of the chat never makes it "on it" again). Only the board process that runs the loops of
      // the board that delivers writes the outbox.
      if (!isShowOnly && await ownsLoops()) {
        for (const { id, fields } of seen) {
          const word = outbox.find(one => one.id === id)
          // pickedUpAt is written once, when the word has none (P3); the turn's end and the result as before.
          const isNew = Object.hasOwn(fields, 'pickedUpAt') ? !Number.isFinite(word?.pickedUpAt) : Number.isFinite(fields.doneAt) ? !Number.isFinite(word?.doneAt) : !Number.isFinite(word?.answeredAt) && !Number.isFinite(word?.doneAt)
          if (word !== undefined && isNew) await store.update(id, fields)
        }
      }
      loops.succeeded('waits')
      return waitsGood.made(waits, now)
    } catch (error) {
      loops.failed('waits', error)
      return waitsGood.failed(clock())
    }
  }
  /**
   * The wait line's keep (T22): one pass of `waitsNow` over the last state and store as the board holds them, which writes what
   * the lines saw on their words once. Every 30 s while no page asks, and at once when a chat's report moves (`keepReport`). One
   * at a time (`loops.single`), so the clock and a move never run two; not on the demo, a board that only shows, or one that stops.
   */
  const keepWaitsNow = () => (isDemo || isShowOnly || bridgeKey === null || isClosing ? undefined : loops.single('waits-keep', () => waitsNow(readState.last() ?? null, work.last?.() ?? null, null)))
  /** B775: the check as the page draws it (src/work/obsolete.mjs `obsoleteView`), null where the board has no store. */
  const obsoleteNow = async state => {
    if (workDir === null || isDemo) return null
    const stored = await work()
    const open = stored?.ok === true ? openItemsOf(stored.items).map(one => one.id) : []
    const view = obsoleteView((await readObsoleteFile(workDir)).record, { now: clock(), openCount: open.length, openIds: open })
    const why = isShowOnly ? `This board only shows. Do this on the board that delivers: http://${HOST}:${recordingPort}/` : (state.advisor ?? null) === null ? 'No partner chat is on the board to judge the items.' : null
    return { ...view, canCheck: why === null, whyNot: why }
  }
  /**
   * What Autopilot cleared when the person switched it on (src/work/autopilotCleared.mjs): the record as the page draws it
   * ("Autopilot cleared N", with an Undo), null where there is none, and on a board that only shows (it clears nothing there).
   */
  const autopilotClearedNow = async () => {
    if (workDir === null || isDemo || isShowOnly) return null
    return (await readAutopilotClearedFile(workDir)).record
  }
  /**
   * Focus 3 (spec 2026-10-18, sections 5 and 6): the person's Undo of a line the partner decided for them, from the Focus
   * page (`note-undo` on /api/goals, or `undo` on /api/work; `note` the daily note, `line` its words): the board types
   * `undo: <line>` to the partner, then the store marks it "undo asked" (work/api.mjs `undo`); a second Undo types
   * nothing (Review Focus 4), and a word not kept leaves the line unmarked (the review).
   */
  const undoNow = async body => {
    const state = await readState()
    const partner = state.advisor ?? null
    // The review: typed first, marked after (src/focus.mjs `undoLine`); a word not kept leaves the line unmarked.
    // Partner answers (2026-10-19): a partner's answer of an ask is taken back in the store, and its asking chat told.
    return undoLine({ note: body?.note, line: body?.line }, {
      work: action => workAction(action, 'person'),
      type: ({ of, line }) => {
        if (partner === null) return { ok: false, status: 409, why: partnerWhy(state.hasPartner) }
        const title = (state.goals?.nodes ?? []).find(node => node.id === of)?.title ?? ''
        return toPartner(focusWords('undo', { to: partner.name, goal: { id: of, title }, words: line, note: body?.note }), {}, state)
      },
      tell: wake => sendWakes({ ok: true, result: { wake } }),
    })
  }
  // The supervisor (spec 2026-10-24): the board's own check of itself, B465's list of stuck states among it
  // (src/supervisor), set up with the reconciler on a board that writes; null on a board that never runs it. B482,
  // B488: it runs where the board's loops run (`ownsLoops`, its port `owns`).
  let supervisor = null
  /** Rule 15: whether the state shows an ask held for the person's words (a quiet `held` need, src/state.mjs). */
  const heldIn = state => (state?.forYou ?? []).some(need => need.kind === 'held')
  /**
   * B299: the chats an action on the store wakes (`wake`, `wakeOwner`): the chat that asked, with the answer to its ask
   * (bridge.mjs, as the person's answer reads), and the owner of the step the answer frees. Partner answers (2026-10-19):
   * also from the work tool (the partner's answer), and a line of its own (`line`: the person took a partner's answer
   * back). Only to a chat the board shows (B1274: the words wait, also without the Workers mod). B1668: a word that can't be written is
   * kept and counts as gone (the answer is on file, so nothing sends it again). Whether a word went.
   */
  const sendWakes = async done => (await sendWakesWith(done)).said
  /** The same, with whether a word went (`said`): the asset queue's `tell` tells again at its next pass when none did (the A245 case). */
  const sendWakesWith = async done => {
    // Rule 15: and `wakes`, a word to each asking chat whose ask the person's words held (work `words`), or whose hold ended.
    const wakes = done?.ok === true ? [done.result.wake ?? null, done.result.wakeOwner ?? null, ...(done.result.wakes ?? [])].filter(one => one !== null) : []
    // The state is read once per call and reset once after the last word (the person's words on a goal wake several chats at once: a
    // read and a reset per word made each of them wait for a whole new reading of the board).
    const state = wakes.length === 0 || isShowOnly ? null : await readState()
    // B1668: all in one go, so a write that hangs holds the caller once, not once for each word.
    const said = []
    for (const wake of state === null ? [] : wakes) {
      const shown = shownChats(state).some(chat => chat.name === wake.to)
      if (!shown) continue
      const words = typeof wake.line === 'string' ? { ...workWords(wake.to, wake.id, wake.line), kind: wake.kind ?? 'taken-back' } : answerWords(wake)
      said.push({ id: randomBytes(8).toString('hex'), at: clock(), ...words, state: 'waiting' })
    }
    if (said.length > 0) {
      await store.sayKept(said)
      readState.reset()
    }
    return { said: said.length > 0 }
  }
  /** What the API goes by: who is who in the list of chats, who is free, where the view goes. */
  // B736 (X89): `kept`, the state the board has however old, for a read that must answer at once (work health).
  /**
   * board-fast-answer (B1030 way A, 2026-11-11; the stall log of X93: every work call waited for a whole state rebuild of 2 to 4.5 s
   * inside its answer, 18 s on 11-04): the work API answers from the store write it makes and the KEPT state's slow facts (the chats'
   * names and roles, the prefix, the sessions, the step a chat's card names), never from a rebuild of its own. It never answers from a
   * stale list: a caller the kept state does not know (a chat just added or cleared into a new session: B736's case) or a kept state
   * older than KEPT_STATE_MS (no page, no loop ran) reads once, as before; and there is no kept state in the first seconds after a start.
   */
  const keptStateFor = async (chat, action, of = null, forYou = false) => {
    const last = readState.last() ?? null
    // B1139, B1767: pause-state reads the state fresh after a write only for the main chat's resume list (keptState.mjs pauseReadsLanes):
    // while the store's pause (pause.json, read now) is resuming, or is there but cannot be read now (Windows holds it: it may be resuming).
    const pause = action !== 'pause-state' || workDir === null ? null
      : await readFile(join(workDir, PAUSE_FILE), 'utf8').then(text => parsePause(text)?.state ?? null, error => (error?.code === 'ENOENT' ? null : 'unreadable'))
    // `dirty`: a write reset the state since it was read (folders.mjs `cached`: readAt -Infinity until the next whole read).
    const why = keptStateWhy({ last, now: clock(), chat, action, of, forYou, dirty: readState.readAt() === -Infinity, roleOf: laneRole, maxMs: KEPT_STATE_MS, pause })
    // B1502 (chat 1's third review): `why` goes to the call's trace, so a call answered from the kept state shows apart
    // from one that waited for a read (`stateWhy`: kept, or why it read: none, old, unknown, dirty).
    return { state: why === 'kept' ? last : await readState(), why }
  }
  const workCtx = async ({ kept = false, chat = null, action = null, of = null, forYou = false, trace = null } = {}) => {
    const found = kept ? { state: readState.last() ?? await readState(), why: 'kept' } : await keptStateFor(chat, action, of, forYou)
    trace?.set({ stateWhy: found.why })
    const state = found.state
    // B1749 (X93): `next` answers from the kept state also after a write (keptState.mjs KEPT_SAFE_ACTIONS); the one store-derived fact
    // its answer must show fresh, the recap rows' verdicts (its row words), it reads now itself, by the state build's own rule
    // (sources.mjs `recapRowsNow`); a recap that read gives no rows for keeps the kept state's rows (sources.mjs `keptRows`).
    const recapRows = action === 'next' && found.why === 'kept'
      ? keptRows(await recapRowsNow(config), state.recapRows)
      : state.recapRows ?? null
    const lanes = (state.chats ?? []).filter(lane => !lane.isLeftover)
    const roles = new Map(lanes.map(lane => [lane.name, lane.isMain ? 'main' : 'worker']))
    if (state.advisor) roles.set(state.advisor.name, 'advisor')
    // B424: the partner's helper refines and checks as the partner does; no step is queued for it.
    if (state.advisorHelper) roles.set(state.advisorHelper.name, 'helper')
    // The supervisor (spec 2026-10-24): its chat reads (work health) and files incidents, nothing else.
    if (state.supervisorChat) roles.set(state.supervisorChat.name, 'supervisor')
    // The Product owner (2026-10-31): its talks' drafts, asks and notes (work/api.mjs OWNER_MAY), nothing of a worker's.
    if (state.productOwner) roles.set(state.productOwner.name, 'owner')
    return {
      // T5.2 A3 (chat 1's review, finding 11): the store's path as the chat reaches it, for the step files a take or next answer names
      // (work/api.mjs rowWordsBlock); before, only the evaluate word had it and the answers fell back to the default prefix.
      workPrefix: `${wordsPath(config, workFolder(config))}/`,
      // The supervisor's Task 5: the board's health summary for the supervisor chat's sweep (src/supervisor/health.mjs).
      ...(supervisor === null ? {} : { health: () => supervisor.health() }),
      // P1 of the one wait system: the limit of a recorded wait on a chat, for the work API's answer (src/work/waitsOn.mjs).
      waitOnMinutes: config.waitOnMinutes,
      // Focus 2: the partner's drafts of the focus (the work tool's definition-draft and how-draft) go into the goal map.
      goalDraft: body => focusNow(body),
      // Rule 15: the person's words from any chat, kept under the goal as a point of its Your words (the work tool's words of a G<n>).
      goalWords: async body => {
        const done = await keepGoalWords(body, { canWrite: writesMap, file: projectFile(config, 'goals'), historyDir: projectFile(config, 'goalsHistory'), now: clock() })
        readState.reset()
        return done
      },
      // B358: the partner's re-check of a goal (the work tool's checked of a G<n>), written into the goal map.
      goalChecked: async body => {
        const done = await goalChecked(body, {
          canWrite: writesMap, goalsFile: projectFile(config, 'goals'), historyDir: projectFile(config, 'goalsHistory'), now: clock(),
        })
        readState.reset()
        // 2026-10-24: inside the work API's turn: the withdraw runs after it, never awaited here.
        if (done.ok) withdrawGuardAsk(done.result?.withdraw, `${body.id} was ticked: the trip ended`)
        return done
      },
      dir: workDir, now: clock(), prefix: state.chatPrefix ?? '', roleOf: chat => roles.get(chat) ?? null,
      // F74: the put-down's checks (api.mjs `putDownWaiting`): the branch a landing runs for now, and whether a commit is on the remote.
      landingNow: () => waitPart('lock', () => runningLanding({ dir: join(HERE, 'data'), now: clock() })),
      // One question per task (2026-10-31): the step a chat's card names at that moment (the lane's task), for an ask that names none.
      cardStepOf: chat => [...lanes, ...(state.advisor ? [state.advisor] : []), ...(state.advisorHelper ? [state.advisorHelper] : [])].find(lane => lane.name === chat)?.task?.stepId ?? null,
      routingPolicy: config.routing,
      routingCapabilities: null,
      sessionOf: name => {
        const subject = (state.spendingSubjects ?? []).find(one => one.name === name)
        return subject ? { sessionId: subject.session, appSessionId: subject.appSession, model: subject.model, effort: subject.effort, sampledAt: state.readAt } : null
      },
      // Pause and resume (spec 2026-10-18): the lanes' facts, for pause-state's list of whom the main chat wakes.
      lanes: [...lanes, ...(state.advisor ? [state.advisor] : []), ...(state.advisorHelper ? [state.advisorHelper] : [])],
      // Focus 4: the list's chat names: a name given with the prefix or in another case is the list's.
      chats: [...roles.keys()],
      freeChats: new Set(lanes.filter(lane => lane.state === 'free').map(lane => lane.name)), overlapsOfStore: true,
      viewFile, boardUrl: boardAddress(HOST, config), backlogFile: backlogViewOf(config),
      // Part C of the asset providers: the requests' folder and the provider in use for each kind (the work tool's `asset`).
      ...(assetsDir === null ? {} : { assets: { dir: assetsDir, project: resolve(HERE, config.project), base: resolve(HERE, chatHomeOf(config)), abs: path => resolve(HERE, resolveStored(config, path, { boardDir: HERE })), providerOf: kind => providerFor(config, kind), tools: () => assetTools() } }),
      // Focus 3, the review: the goals of the map the board reads, for an ask or a daily note of a goal.
      hasGoal: id => (state.goals?.nodes ?? []).some(node => node.id === id),
      // Stop and rethink: the goal's parts, for the topic of a rethink-hold (src/work/rethinkTopic.mjs).
      goalNode: id => (state.goals?.nodes ?? []).find(node => node.id === id) ?? null,
      // B518: a goal in its fundamental evaluation ('running') or that ended one ('ended'): its steps default to effort high (the model stays as given, 2026-10-25).
      // B669: when the evaluation is of one part of the goal, only that part's steps (`stepId`, of the store's `items`) get it.
      evaluationOf: (id, stepId, items) => evaluationFor((state.goals?.nodes ?? []).find(one => one.id === id), items, stepId),
      // B354: the project's kinds of work: a refined step that names one carries its standard.
      kinds: config.kinds,
      // 2026-10-24: an ask's picture the board cannot show is refused with where to put it (api.mjs ask).
      pictureProblem: path => pictureProblem(pictureHome(), shownRoots(config), path),
      shownFolders: shownFolders(config),
      // T5.2 A6a: a chat's picture path (from its own folder) in the stored form, and the shown folders as a chat reaches them.
      storedPicture: path => storedOfChatPath(config, path),
      shownFoldersWords: shownFolders(config).map(folder => wordsPath(config, resolveStored(config, folder, { boardDir: HERE }))),
      // Q311: a picture a chat's For you block names outside them is copied into the picture folder instead.
      // T5.2 A6a: with the data moved, a picture in the chat home (a worker's worktree there) is copied in as well.
      adoptPicture: async (path, subject) => (await adoptPicture(pictureHome(), shownFolders(config)[0], subject, path))
        ?? (dataOf(config) === null ? null : await adoptPicture(pictureHome(), shownFolders(config)[0], subject, path, resolve(HERE, chatHomeOf(config)))),
      // B814: the port of a worker's own test server, named in its take answer.
      testPort: who => workerPort(config.gamePort, who),
      // The guard (2026-10-21): a step of a kind waits for its standard's confirm and its foundation (the product plan).
      standardHold: item => standardHold(item, state.plan?.standards ?? []),
      // B356: a board whose settings name no partner makes no result check: its own check closes a step. B1634: by the settings,
      // never by whether its chat is in the list now.
      hasPartner: namesPartner(config),
      // Worktree clean-up (2026-10-24): a result check is filed only once its own check-<id> worktrees are gone.
      checkWorktrees: id => stepLeftovers({ id, which: 'check', repos: knownRepos(), project: chatHomeOf(config), run: gitRunner(), fs: WORKTREE_FILES }),
      // P3, the go-live line: only the board that runs it (the mode writer) takes a step in; the board's git says whether the branch
      // is on origin at the named head and whether a worktree of it is left.
      // Review 10: and the gos file, so an item whose exact head already has a go says so from its entry.
      ...(lineRuns ? { lineFile: lineFileOf(join(HERE, 'data')), goFile: goFileOf(join(HERE, 'data')) } : {}),
      // Partner answers (2026-10-19): the focus goal, whose daily note lists the partner's answers of the day.
      focusGoal: state.focus?.id ?? null,
      // Autopilot (2026-10-31): whether it is on; an ask a chat files is routed at once (src/work/autopilot.mjs). A recap wait
      // needs the focus goal's demo still to come, or a recap that names the step (`recaps` above).
      autopilot: config.autopilot === true,
      focusHasDemo: (state.focus?.demo ?? null) !== null,
      // B1240 (chat 1's review): the steps the focus goal's work blocks list: a recap ask of a step in none of them is routed as one at work.
      focusSteps: (state.focus?.parts ?? []).flatMap(part => (part.steps ?? []).map(one => one?.id)).filter(one => typeof one === 'string'),
      // B656: the ready list's held steps, so a step in review whose fix it holds says why in work next and list.
      readyHeld: state.readyList?.held ?? null,
      // B878: the steps the goals' recaps show, so a step whose part waits for the person's verdict says so in work next and list.
      recaps: state.recapWaits ?? null,
      // The person's "Yes, clear them" (2026-11-04): every row of the recaps and its standing verdict (src/recaps.mjs `recapVerdictsOf`), for the asks the recap has answered.
      recapRows,
      // Signals change 6 (B915 4b.4): the first words of the keys the code rules file: a sweep's finding under one is refused.
      ruleKeys: SUPERVISOR_RULE_KEYS,
      // B775: the facts the obsolete check hands the Advisor for each open item: its step, the commits naming it since, its chat.
      obsoleteEvidence: async (open, items) => obsoleteEvidence(open, {
        // 2026-11-02: every chat of the roles map (the Advisor, Supervisor and Product owner too), with what it holds by the store.
        items, lanes: evidenceLanes(state),
        prefix: state.chatPrefix ?? '', repos: knownRepos(), run: gitRunner(), board: { startedAt }, mod: (await modNow())?.installed ?? null,
      }),
    }
  }
  /** B1726: the goal guard after a check or an answer (`what`), run after the answer (boardSelf.mjs `guardedRun`: its log lines). */
  const guardAfter = (what, id) => {
    const guarded = guardedRun({ what, id, goalOf: goalOfChecked, guard: guardNow, log: line => console.log(line), afterMs: AFTER_ANSWER_MS })
    afterAnswer(() => loops.run('guard', guarded.run), `the guard after ${what}`, guarded.late)
  }
  /** B359: the goal a checked item counts for: the goal itself (G<n>), or the step's Goal in the store. */
  const goalOfChecked = async id => {
    const plain = String(id ?? '').trim()
    if (/^G\d+$/.test(plain)) return plain
    const store = (await readStore(workDir)).items
    const item = store.get(plain)
    // B450: an ask counts for the goal it is of, or for the goal of the step it is of.
    const of = item?.head.get('Kind') === 'ask' ? item.head.get('Of') ?? null : null
    if (of !== null) return /^G\d+$/.test(of) ? of : store.get(of)?.head.get('Goal') ?? null
    return item?.head.get('Goal') ?? null
  }
  /**
   * B360: the person's Overturn of an open recap of a goal, with words: the goal opens again in the goal map first (the
   * board that writes the map only). Null when it is no such Overturn; the outcome otherwise, a refusal kept for the page.
   */
  const openOverturnedGoal = async body => {
    if (workDir === null) return null
    // B467: a store it cannot read fails the call (the page gets an error, the log a line), never "no such recap".
    const recap = (await readStore(workDir)).items.get(String(body.id ?? '').trim())
    const about = recap?.sections.get('About')?.[0] ?? ''
    if (recap?.head.get('Recap') !== 'open' || !/^G\d+$/.test(about) || String(body.text ?? '').trim() === '') return null
    if (!writesMap) return { ok: false, status: 409, why: `This board does not write the goal map: overturn ${about} on the board that delivers.` }
    const opened = await goalReopened({ id: about, words: String(body.text) }, { canWrite: writesMap, goalsFile: projectFile(config, 'goals'), historyDir: projectFile(config, 'goalsHistory'), now: clock() })
      .catch(() => ({ ok: false, status: 500, why: `${about} could not be opened again: try once more.` }))
    readState.reset()
    return opened
  }
  // Stability (2026-11-05): the person's actions log. Not on the demo, nor on a board that only shows: they write nothing.
  const actionsFile = isDemo || isShowOnly || workWriters === null ? null : join(HERE, 'data', 'actions.jsonl')
  // Reactive board, brief P4a: one click is one server action. The click's record (data/clicks.jsonl) holds its word's id or
  // `not sent: <why>, HH:MM`; its one line in the actions log carries the click id (src/clicks.mjs).
  const clicks = clickLedger({ file: isDemo || isShowOnly || workWriters === null ? null : join(HERE, 'data', 'clicks.jsonl') })
  /**
   * B1721 round 2 (chat 1's review, 2): the clicks not sent, for the state. A clicks record that can't be read is owed (the loops and the
   * writes wait for it) and counts as none here, so the state, and with it "can't read its messages", still shows.
   */
  const clicksUnsentNow = async state => {
    try {
      // Not while a start file is owed: an outbox not read would say a click's word moved on, and that would be written.
      if (owedNow().length === 0) await clicks.settle(one => movedOn(one, state, store.outbox()), clock())
      return await clicks.unsent()
    } catch (error) {
      owe(join(HERE, 'data', 'clicks.jsonl'), typeof error?.code === 'string' ? error.code : 'not readable')
      return []
    }
  }
  const logClick = actionsFile === null ? null : entry => keepPersonAction(actionsFile, entry, clock())
  const sayLine = value => String(value ?? '').replace(/\s+/g, ' ').trim()
  /** What input a click id was for: the body without the id (the same id with another input is refused). */
  const bodyHash = body => createHash('sha1').update(JSON.stringify({ ...body, click: undefined })).digest('hex')
  /** The kind of free message each page click makes (src/waitLine.mjs `FREE_KINDS`). */
  const FREE_OF_VIA = { 'talk-send': 'talk-send', 'main-talk-send': 'main-send', nudge: 'nudge', 'ask-pictures': 'ask-pictures' }
  const NOT_A_CLICK = { ok: false, status: 400, why: 'A click id is 8 to 64 letters, digits, - or _.' }
  /** One action of a click; the state is read anew after it, so the cards draw its record (the "not sent" line, its Retry). */
  const clickNow = async args => {
    const done = await oneClick(args)
    readState.reset()
    return done
  }
  /** The click's word, typed as every word of the page: `sayNow` checks it against the state read anew after the write. */
  const clickSay = async (body, role = 'talk') => {
    // The chat is found when the word is queued, so a retry reaches a partner that joined the board after the click.
    const state = await readState()
    const to = body.to ?? (role === 'advisor' ? state.advisor?.name ?? null : talkPartnerOf(state)?.name ?? null)
    return to === null ? { ok: false, status: 409, why: 'no chat on the board takes it' } : sayNow({ ...body, to })
  }
  /** The retry of a click whose word was not queued: the input stands, the word is typed once more. */
  const retryNow = async body => {
    const click = clickIdOf(body)
    if (typeof click !== 'string') return NOT_A_CLICK
    const done = await retryClick({ ledger: clicks, click, now: clock, say: clickSay, log: logClick })
    readState.reset()
    return done
  }
  // Stability (2026-11-05): the per-minute record of idle-with-work, written by the look below where the board owns the loops.
  const keepMinute = isDemo || isShowOnly || workDir === null ? null : minuteKeeper({ file: join(HERE, 'data', 'ready-minutes.jsonl'), clock })
  // Stability (2026-11-05, task 3): the day line (data/stability.jsonl), made in the same loop as the minute record.
  const keepStability = isDemo || isShowOnly || workDir === null ? null : stabilityKeeper({ dir: join(HERE, 'data'), clock })
  const workReads = new Set(['next', 'list', 'pause-state', 'route-state', 'health'])
  /** One action on the store; after a change the board reads it anew, and after a report (or a recheck) it runs its own check. */
  /**
   * F74: the commit a `step` or `block` call may put a step down on (the body's, else the step's checkpoint), and whether git finds it
   * on a remote branch. A store or git that fails is no silent null (B467): the loop 'put-down-push' records it, and the API counts
   * no answer as not pushed.
   */
  const pushedAheadOf = async body => {
    if (workDir === null || !['step', 'block'].includes(body?.action) || typeof body?.id !== 'string') return null
    if (body.action === 'block' && !/^b\d+$/i.test(String(body.on ?? ''))) return null
    const item = (await readStore(workDir)).items.get(body.id) ?? null
    const commit = /^[0-9a-f]{4,40}$/i.test(String(body.commit ?? '')) ? String(body.commit) : checkpointOf(item)?.commit ?? null
    if (item === null || commit === null || !/^[0-9a-f]{4,40}$/i.test(commit)) return null
    const branch = item.head.get('Branch') ?? null
    // B1833: the one no-branch rule (src/work/noBranch.mjs), so ' none ' or 'None ' is no branch here either.
    const named = isNoBranch(branch) ? null : String(branch).trim()
    // Chat 1's re-check of the combo (2026-11-30): one git lookup (`remoteBranchesOf`) answers both: on the step's branch of a remote
    // (`pushed`), and on the repository's base already (`onMain`: the branch landed and was removed, or a branch not pushed yet whose
    // start is the base's). No repository knows the commit: not pushed, not on main.
    const found = await remoteBranchesOf(commit)
    if (found === null) return { commit, pushed: false, onMain: false }
    return { commit, pushed: found.onBranch(named), onMain: found.onBranch(found.repo.base) }
  }
  /**
   * B1704: the instructions of the typed words that are on file and have none yet, filed as the person under the id each word
   * reserved. Right after a word is written, and at each look. Only on the board that writes the store. Throws what failed.
   */
  const fileTypedInstructions = async () => {
    if (workDir === null || workWriters === null || isShowOnly) return
    const words = store.outbox().filter(word => typeof word.instruction === 'string')
    if (words.length === 0) return
    const failed = await fileInstructions({ words, items: (await work())?.items ?? new Map(), isWritten: word => store.isWritten(word), file: body => workAction(body, 'person'), now: clock() })
    if (failed.length > 0) throw new Error(failed.join('; '))
  }
  const workAction = async (body, as, trace = null, { kept = false } = {}) => {
    if (workDir === null) return { ok: false, status: 404, why: 'This board has no work store.' }
    if (workWriters === null && !workReads.has(body?.action)) return { ok: false, status: 409, why: `This board only shows. Change the work on the board that delivers: http://${HOST}:${recordingPort}/` }
    // Focus 4: a board that only shows reads the main chat's notes without marking them read.
    // B1598: `kept`, the hand-over's own moves of a decision made from the kept state (decideFor): their answer reads the store (the
    // give's guard, its holds), the chats' roles and the standards, as that decision did; never a whole read of their own.
    const ctx = await workCtx({ kept: kept || body?.action === 'health', chat: as === undefined && typeof body?.chat === 'string' ? body.chat : null, action: body?.action ?? null, of: typeof body?.of === 'string' ? body.of : null, forYou: (Array.isArray(body?.forYou) && body.forYou.length > 0) || (typeof body?.forYouText === 'string' && body.forYouText !== ''), trace })
    // B1139: the call's context is there (a kept state, or the rebuild it waited for).
    trace?.mark('ctx')
    // F74 (chat 1's re-check): the put-down's push check asks git here, before the call enters the store's queue, for the one commit the
    // call is about (the checkpoint's); the API reads the answer, and none counts as not pushed.
    const pushedAhead = (await loops.run('put-down-push', () => pushedAheadOf(body))) ?? null
    // Chat 1's core review of the combo (2026-11-30): the go-live line's git check (the branch on origin at its head, no worktree left) runs
    // here too, before the queue and within LINE_GIT_MS; the API compares the answer for that branch, and none answers 503.
    // Review 10: a call that leaves `branch` out means the step's own Branch (the API's fallback): read fresh here, so git is asked for it.
    const lineBranch = lineRuns && body?.action === 'line' ? (typeof body?.branch === 'string' && body.branch.trim() !== '' ? body.branch.trim() : await lineStepBranch(body?.id)) : null
    const lineGit = typeof lineBranch === 'string'
      ? { branch: lineBranch, ...((await loops.run('line-git', () => lineGitOf({ branch: lineBranch }))) ?? { error: "the board's git did not answer in time" }) } : null
    const done = await workApi(body, { ...ctx, ...(lineGit === null ? {} : { lineGit }), ...(as === undefined ? {} : { as }), ...(workWriters === null ? { onlyShows: true } : {}), ...(actionsFile === null ? {} : { actionsFile }), ...(pushedAhead === null ? {} : { isPushed: ({ commit }) => (commit === pushedAhead.commit ? pushedAhead.pushed : null), onMain: ({ commit }) => (commit === pushedAhead.commit ? pushedAhead.onMain : null) }) })
    trace?.mark('action')
    // T9.1.1: a result check is a Quality Assurance task the work API makes itself (api.mjs `qaStep`): no word to the Advisor.
    // B359: a failed check counts an attempt of its goal: the guard looks whether it fires.
    // board-fast-answer: the guard runs after the answer (`afterAnswer`, in order): it is eventual, the store's truth is the call's write.
    if (done.ok && body?.action === 'checked' && (done.result.fix !== undefined || done.result.ticked === false)) guardAfter(`the check of ${body.id}`, body.id)
    // B450: and your no to a look of one of its steps counts an attempt too.
    if (done.ok && body?.action === 'answer') guardAfter(`the answer to ${body.id}`, body.id)
    if (done.ok && done.result.changed !== false) {
      work.reset?.()
      readState.reset()
    }
    // Part C: a new asset request starts at once when its provider is free (the queue's own loop looks every 15 s too).
    // B1718: started here, run on after the answer: no part of the call (callTrace.mjs `outsideCall`).
    if (done.ok && body?.action === 'asset') outsideCall(() => void lookAtAssets())
    if (done.ok && done.result.check !== undefined) {
      const { id, branch, result, merged, touches, cut } = done.result.check
      // B304: the repositories the board knows; the check finds the one the step's work is in among them.
      outsideCall(() => void runCheck({ id, branch, result, merged, touches, cut, repos: knownRepos() }))
    }
    return done
  }
  /**
   * The board's check of a reported step (B304), run in the background. B404: kept in runningChecks while it runs, and
   * its errors recorded (loop "check") instead of swallowed; a check that never finished is run again by the reconciler.
   */
  function runCheck({ id, branch, result, merged, touches, cut = null, repos = knownRepos() }) {
    if (runningChecks.has(id)) return runningChecks.get(id)
    // B404: a closing board starts no check; the stuck-check pass of the next board runs it.
    if (isClosing) return Promise.resolve()
    // B363: work outside git is checked by its files, in the project's folder or a repository's.
    const exists = path => stat(path).then(() => true, () => false)
    const running = loops.run(`check:${id}`, async () => {
      // Worktree clean-up (2026-10-24): no worktree of the step, nor its folder, is left in the project folder.
      const outcome = await patientReportCheck({ id, branch, result, merged, repos, run: gitRunner(), project: chatHomeOf(config), touches, exists, fs: WORKTREE_FILES, cut, abs: path => inProject(config.project, path), homes: [config.project, chatHomeOf(config)], outside: dataOf(config) === null ? [] : [dataOf(config), picturesOf(config)] })
      const checked = await workApi({ action: 'check', id, ...outcome }, { ...(await workCtx()), as: 'server' })
      if (checked?.ok !== true) throw new Error(`the check of ${id} could not be written: ${checked?.why ?? 'no answer'}`)
      work.reset?.()
      readState.reset()
    }).finally(() => runningChecks.delete(id))
    runningChecks.set(id, running)
    return running
  }

  let store
  /** B1579: what the loop hands the state build for its reading of the sources (src/stateBuild.mjs `rawOf`'s facts, but the assets). */
  let readRaw
  /** B1579: the facts of a board with sources: where the thread reads the working folders and branches, the account, the store's folder and reset count. */
  const sourceFacts = async accountNow => ({
    config: { ...config },
    // B1579: the git reads of the working folders and branches are made in the thread too (src/stateBuild.mjs `gitFacts`): 15 git
    // starts each minute held the loop 3-7 s (a start blocks the loop on Windows). The game's start takes a folder's place from the state.
    git: { gameRepo: hasGame ? config.gameRepo : null, base: config.baseBranch, repos: branchRepos(), ms: FOLDERS_MS },
    account: accountNow,
    workDir: storeWork === null ? null : workFolder(config),
    gen: storeGen,
  })
  // The asset wait (2026-11-11, the B1124 case): the asset requests go into the raw (src/work/assetWait.mjs reads the open ones of a
  // holder as its wait), with the provider's time limit for a job (the Design tab's seconds, once read below) for the Late past it.
  let assetSecondsNow = () => null
  // The trial copy and a branch board show the wait too: the requests are read wherever they are kept; only the queue is the delivering board's.
  // T5.2 A2 (chat 1's review, finding 7): the same folder the requests are written to (`assetsOf`: `<data>/pictures/assets` once the data
  // moves), never `assets` beside the store by itself.
  const assetsRead = workDir === null ? null : assetReader(resolve(HERE, assetsOf(config)))
  // B467: a folder of requests that cannot be read is shown as a failed loop, and the state goes on without the requests.
  // Review 10: the step's Branch read fresh for a `work line` call without `branch`; set once the line's reads are made.
  let lineStepBranch = async () => null
  // B1612: and the go-live that runs now (its lock), which holds the pause's Safe.
  const withAssets = async sources => ({ ...sources, goLive: goLiveNow(join(HERE, 'data'), clock()), lineAwake: lineRuns ? awakeRecordOf(gapsNow(store, clock())) : null, assets: assetsRead === null ? [] : await assetsRead().catch(error => { loops.failed('asset-requests', error); return [] }), assetSeconds: assetSecondsNow(),
    // P3: the go-live line, for the place a step in it shows ("in the go-live line, place 2").
    // Chat 1's re-check of the combo: the line read as the runner's other reads are (goliveRunner.mjs lineReads): a busy file tried again, a
    // failure shown until the next good read clears it.
    goliveLine: lineRuns ? await lineReads({ lineFile: lineFileOf(join(HERE, 'data')), loops }).line() : null })
  let readLines = raw => raw.historyLines ?? store.lines()
  // B155: when the board first saw each step ticked, kept in its data folder from now on; null before its first look.
  const FINISHED_FILE = join(HERE, 'data', 'finished.json')
  let finishedSeen = {}
  // B173: what the clock of the Advisor's rounds wrote down; null before its first look.
  const ROUNDS_FILE = join(HERE, 'data', 'rounds.json')
  let roundsKept = null
  // B285: what the board wrote down when it began refining steps by itself (refineGate.mjs `firstLook`): the highest
  // step then, above which a step is new and gets one refine, and the steps queued then unrefined. Null before.
  const REFINE_FILE = join(HERE, 'data', 'refine-gate.json')
  let refineKept = null
  /**
   * B406: the data files the board started without: `{ file, aside, why }`, `aside` the copy a torn one was kept as, or
   * null when it could not be read or kept aside (`why`).
   */
  const setAside = []
  /**
   * B1721: the start's files (`readStartFiles`, DESIGN.md "A start that can't read its messages") other than the store's that the start could not read, by name (`{ code,
   * since }`), until the owed read (gainedLoops) reads them. A file that is there but can't be read is never taken for an empty one.
   */
  const owedFiles = new Map()
  /** B1721: notes the read of one of the start's files: owed while it fails (`code`, the first failure's time kept), else no longer. */
  const owe = (file, code) => {
    const name = basename(file)
    if (code === null) owedFiles.delete(name)
    else if (owedFiles.has(name)) owedFiles.get(name).code = code
    else owedFiles.set(name, { code, since: clock() })
    // B1864 (chat 1's review): a file owed now ends the gate's held answer (a yes of up to a second): the next check answers no.
    if (code !== null) ownsLoops.recheck()
  }
  owedNow = () => [...(store?.unread?.() ?? []), ...[...owedFiles].map(([file, one]) => ({ file, ...one }))]
  /**
   * B406: a kept data file as the board reads it at its start (src/write.mjs, readKept); what it starts without is noted. B1721: one
   * of the start's files (`isOwed`) that could not be read is owed instead (the loops wait for it), never noted as started without.
   */
  /**
   * B1721: the rounds and the refine gate, read at the start and at each gain (`readStartFiles`), one read: a file that can't be read
   * is owed and what was known stays.
   */
  /** B1864 (one rule, one place): the rounds' files, `{ file, set }`, walked by the gain's read (`readRoundFiles`) and the owed read (`readOwedFiles`). */
  const roundReads = [
    { file: ROUNDS_FILE, set: value => { roundsKept = value } },
    { file: REFINE_FILE, set: value => { refineKept = value } },
  ]
  const readRoundFiles = async () => {
    for (const { file, set } of roundReads) {
      const value = await kept(file, undefined, null, { isOwed: true })
      if (!owedFiles.has(basename(file))) set(value)
    }
  }
  const kept = async (file, parse = JSON.parse, report = null, { isOwed = false } = {}) => {
    const read = await readKept(file, clock(), undefined, { parse })
    // B1708: the caller may ask whether a null is a file that is not there (ENOENT), or one that is there and could not be read or was torn.
    report?.({ missing: read.missing === true })
    if (isOwed) owe(file, typeof read.code === 'string' ? read.code : null)
    if (read.setAside !== null) setAside.push({ file: basename(file), aside: basename(read.setAside), why: null })
    else if (read.unread !== null && !(isOwed && typeof read.code === 'string')) setAside.push({ file: basename(file), aside: null, why: read.unread })
    return read.value
  }
  // B185: how long the tasks really took, read from the workers' transcripts and kept in the data folder, with the
  // list the chats read when they give a time. A board that shows another's history starts from that one's file
  // and measures in memory only.
  const TASK_TIMES_FILE = join(HERE, 'data', 'task-times.json')
  const TASK_LIST_FILE = join(HERE, 'data', 'task-times.md')
  // Spending counts every chat: the cards name the sessions cleared chats left.
  const spending = createSpendingCollector({ dir: join(HERE, 'data'), transcripts: config.transcripts, chats: config.project ? chatsFolderOf(config) : null, appSessions: config.appSessions || null, clock })
  await spending.load()
  let taskTimes = { scans: {}, tasks: [] }
  // The supervisor's section on the demo: made-up rules, incidents and a check of its own (fixtures/demo.mjs).
  let demoSupervisor = () => null
  // B541: the demo's Workers mods: two of its chats on an older one, so its card shows.
  let demoMods = () => null
  // Stability numbers (task 4): the demo's made-up days.
  let demoStability = () => null
  // Away part 6: the demo's made-up summary of the last Away and its Seen (fixtures/demo.mjs, DEMO ONLY), or null.
  let demoBack = null
  if (isDemo) {
    const { demoSources, demoStability: madeUpDays, demoSupervisor: madeUp, demoAwayBack, ROOTS } = await import('./fixtures/demo.mjs')
    demoBack = demoAwayBack(clock)
    demoStability = madeUpDays
    config.pictureRoots = ROOTS
    store = memoryStore()
    // B1579: the demo's made-up sources go in as they are (src/stateBuild.mjs `rawOf`).
    readRaw = async () => ({ config: { ...config }, sources: await demoSources(clock()) })
    demoSupervisor = madeUp
    demoMods = () => ({ installed: '0.16.0', chats: { Main: '0.16.0', Features: null, Advisor: null } })
  } else {
    readRaw = async (mark = marks.begin()) => {
      await mark.part('app', async () => {
        // B273: the app may move its folder while the board runs: the board follows it.
        // B467: as a loop: a failed search shows and is logged; the board reads where it read before.
        await loops.run('app-folder', () => followApp(config, process.env, process.platform))
        // B1273: the app's account first (the store read below holds while it is another), then, while away, the board's chats the
        // app's account alone lists are copied into the board's (at most every minute; never on a copy that only shows).
        const accountNow = account === null ? null : await loops.run('app-account', () => account.read())
        // B1283, chat 1's review (the deadlock): the ask is filed and kept AFTER the read, not awaited: it writes through the work API,
        // whose write waits for a state read, which is this read.
        if (account !== null && !isShowOnly) runLater('app-account-ask', () => account.tend())
        if (accountNow?.away === true && !isShowOnly) await loops.run('app-account-import', () => account.importMissing())
      })
      // B1579: the loop hands the thread only these small results it keeps itself; the thread reads the sources (src/stateBuild.mjs).
      return mark.part('sources', () => sourceFacts(account?.now() ?? null))
    }
    if (historyFrom === undefined) {
      store = await fileStore(join(HERE, 'data'), clock(), { start: handed.start === 'keeper' ? 'keeper' : startedBy ?? handed.start })
      // The lazy clear (D8): no clear goes alone since Workers mod 0.31.0; one an older board left waiting is closed with its
      // reason at every start (the landing's sweep: the first start on this version closes them, later ones find none).
      if (!isShowOnly) await closeClearOnly(store, clock()).catch(error => loops.failed('clear-only-sweep', error))
      // B406: a file torn by a restart or a power cut is set aside, and the board starts without it (the page says so).
      finishedSeen = await kept(FINISHED_FILE)
      // B1721: a round that was due, or the refine gate's first step, read as none would lose a round or a step's word: owed instead.
      await readRoundFiles()
      taskTimes = await kept(TASK_TIMES_FILE) ?? taskTimes
    } else {
      // The history of the board that is running; this one records nothing and keeps what is sent in memory.
      store = memoryStore()
      // B467: none there is none yet; one it cannot read or parse is shown (it is the other board's: never moved here).
      taskTimes = await readFile(join(resolve(historyFrom), 'task-times.json'), 'utf8').then(text => JSON.parse(text))
        .catch(absentAs(null)).catch(error => { loops.failed('history', error); return null }) ?? taskTimes
      const shared = cached(async () => parseHistory((await readHead(join(resolve(historyFrom), 'history.jsonl'), HISTORY_BYTES))?.text ?? ''), TICK_MS / 2)
      const lines = { now: [] }
      readLines = () => lines.now
      readRaw = async (mark = marks.begin()) => {
        lines.now = await shared()
        return mark.part('sources', () => sourceFacts(null))
      }
    }
  }

  // When this board started, and since when it had been off: after a restart of the app both boards and every
  // chat were gone for that long.
  const startedAt = clock()
  let lastAlive = store.aliveAt?.() ?? null
  if (historyFrom !== undefined) {
    try {
      lastAlive = JSON.parse((await readHead(join(resolve(historyFrom), 'alive.json'), 1024))?.text ?? '').at
    } catch {
      lastAlive = null
    }
  }
  const offSince = Number.isFinite(lastAlive) && startedAt - lastAlive > 3 * 60_000 ? lastAlive : null

  // B142: the version this board runs (the commit its folder was on when it started), and whether the folder holds
  // a newer one. A board its keeper runs (canRestart, at main's top) can be started anew from its page; it ends when its keeper
  // is gone (main's top, F157).
  const running = (await gitRunner()(['-C', HERE, 'rev-parse', '--short', 'HEAD']))?.trim() || null
  const versionNow = cached(() => readVersion(gitRunner(), HERE, running), VERSION_MS)
  // B1771: what the running process knows of itself from its start, with no git call and no state build: the one place both /api/state's
  // `version` and the light /api/version (the go-live's come-back check) take their commit, since and canRestart from.
  const versionOwn = () => ({ commit: running, since: startedAt, canRestart })
  // B454: a new server version is started by the board itself at a safe moment (src/selfUpdate.mjs): what it waits for
  // is shown on the page's note; the calls of the chats being answered now and the last chat log asked for are counted here.
  const selfUpdate = selfUpdater({ now: clock })
  // Signals change 5: what the pages' polls said about the person (X-Board-Active), by page.
  const pagesActive = activePages()
  let updateShown = null
  // Signals change 1: set where the exit for a new version is decided (restartNow), before the wait; the state says it.
  let leaving = null
  // Shut down (src/shutdown.mjs): the person's shutdown on its way, `{ at, isNow }`, or null; `stopBy` the sign's `by` the exit writes.
  let shutdown = null
  let stopBy = null
  // Signals change 1: set once the server listens: only then the board's exit is written as a stop (data/stop.json).
  let isUp = false
  let callsNow = 0
  let lastLogAt = null
  const loggedAt = new Map()
  const counted = answer => async (body, ...more) => {
    callsNow += 1
    try {
      return await answer(body, ...more)
    } finally {
      callsNow -= 1
      // B1502 (chat 1's reviews): a call taken by its card chain was answered from the kept state; now the state is read again in the
      // background (stale while revalidate), never reset: a reset would make the chat's next `work next` wait for a whole read.
      // Chat 1's third review: only while the kept state still lacks the session (a take, hands or typed call often waited for a
      // read that shows it), and as a loop, so one failed read shows until the next good one and no longer.
      if (body !== null && typeof body === 'object' && movedBodies.delete(body) && isUnknownSession(body, readState.last() ?? {})) runLater('state-revalidate', () => readState.revalidate())
    }
  }
  // B319: the Workers mod this folder carries against the one the PC runs (one per PC, for every project's board).
  // Only the board that delivers says so: a copy or a board that shows another's history is no install of the mod.
  const modNow = isDemo || isShowOnly ? async () => null
    : cached(() => modVersions({ modsDir: join(HERE, 'mods'), file: pluginsFile(), markets: marketsFile() }), VERSION_MS)
  // B320: true while the New project button's project is being made.
  let makingProject = false

  // When each chat's mod last asked this board, by the chat's name: who asks runs. The demo has no bridge.
  const seen = bridgeKey === null ? null : { shown: {}, other: {} }
  // Redesign Part 1: each chat's last report of its turn state, by the name the board shows (bridge.mjs `noteReport`):
  // `{ state, since, background, at, session, mod }`. T13: also in data/reports.json (src/reportsKept.mjs), read here once, so
  // a restart keeps each chat's last state until its next ping; the demo and a board that shows another's history have none.
  const REPORTS_FILE = join(HERE, 'data', 'reports.json')
  const savedReports = bridgeKey === null ? null : await readReports(REPORTS_FILE, clock())
  if (savedReports?.setAside != null) setAside.push({ file: basename(REPORTS_FILE), aside: basename(savedReports.setAside), why: null })
  else if (savedReports?.unread != null) setAside.push({ file: basename(REPORTS_FILE), aside: null, why: savedReports.unread })
  const reports = savedReports === null ? null : savedReports.reports
  const reportsSave = reports === null ? null : reportsSaver({ file: REPORTS_FILE, reports, onError: error => loops.failed('reports-file', error), onSaved: () => loops.succeeded('reports-file') })
  // Signals change 4, B908 (2026-11-02): the one wake record (src/wake.mjs): every attempt to wake a chat, by chat and
  // spell, with its verdict; in data/wakes.json, read here once and written a moment after a change (as reports.json).
  /** The start-up check's runner (null on a demo or a board that only shows); set where the wake pass is defined. */
  let checker = null
  const WAKES_FILE = join(HERE, 'data', 'wakes.json')
  /** P2.1: one line per wake verdict (src/wake.mjs `outcomeOf`), appended; the weekly retrospective reads it. */
  const OUTCOMES_FILE = join(HERE, 'data', 'wake-outcomes.jsonl')
  const savedWakes = bridgeKey === null || isShowOnly ? null : await readWakes(WAKES_FILE, clock())
  if (savedWakes?.setAside != null) setAside.push({ file: basename(WAKES_FILE), aside: basename(savedWakes.setAside), why: null })
  // B1721: one that could not be read is owed (a chat could be woken twice on an empty record, and its next change would replace it).
  else if (typeof savedWakes?.code === 'string') owe(WAKES_FILE, savedWakes.code)
  else if (savedWakes?.unread != null) setAside.push({ file: basename(WAKES_FILE), aside: null, why: savedWakes.unread })
  const wakes = savedWakes?.record ?? emptyWakes()
  // B1721: never written while it is owed: the record meanwhile stands on none of the file's spells; the owed read puts the file's in.
  const wakesWrite = (file, text) => (owedFiles.has(basename(WAKES_FILE)) ? Promise.reject(new Error(`not written: ${basename(WAKES_FILE)} is not read yet`)) : writeUnflushed(file, text))
  const wakesSave = savedWakes === null ? null : wakesSaver({ file: WAKES_FILE, record: wakes, write: wakesWrite, onError: error => loops.failed('wakes-file', error), onSaved: () => loops.succeeded('wakes-file') })
  // B767: what each chat's mod said its code may do at its last claim of the hands (`{ can, at, mod, since }` by name; T14:
  // with its mod's version, null for none said; change 4: `since`, when its claims began, for decision 8's "new sender").
  const codeClaims = new Map()
  // T13 part 4: only the board that delivers, on Windows, launches a chat (the wake's second path).
  const canOpen = !isShowOnly && bridgeKey !== null && config.project !== '' && process.platform === 'win32'
  /** Why the board could not launch the app's program at its last try (no program found, a folder refused), or null. */
  let openBlocked = null
  /** The review of 2026-11-02 (4a): the launch path counts only while the board can launch, so a blocked launch is no silent hold. */
  const canLaunchNow = () => canOpen && openBlocked === null
  /**
   * F17 review 7, 18: when the scheduled courier last asked for wakes (wakes-due), or null: the board counts on it only while it calls.
   * F59 review 5: kept in data/wakes.json (`courierAt`), so a restarted board still counts on a courier that called lately.
   */
  let lastCourierAt = Number.isFinite(wakes.courierAt) ? wakes.courierAt : null
  /** F59 review 2: the quiet after which no hand is "no hands" for the courier's words (a board copy under test may shorten it). */
  const noHandsMs = Number(process.env.WORKER_BOARD_NO_HANDS_MS) > 0 ? Number(process.env.WORKER_BOARD_NO_HANDS_MS) : NO_HANDS_MS
  /**
   * F59: whether a sender claims for the wake's order: a hand that may send, or the courier while it calls and no hand claimed in the
   * hands' window (a launch that failed leaves the message way open: no "could not wake"; review 2: before NO_HANDS_MS the launch waits
   * for a hand that may be back, after it the courier's words go).
   */
  const sendersNow = (now, hands = handsNow(now)) => hands.senders || courierSends({ gone: hands.gone, courierAt: lastCourierAt, now })
  /**
   * Change 4: the facts the state reads the wake record with: whether a sender claims (F59: the courier too), whether a hand that may
   * send claims (review 4: `handsClaim`, the hands' own, for "nobody answers" and a chat nothing needs a wake for), whether the board can launch.
   */
  const wakeFacts = () => {
    const now = clock()
    const hands = handsNow(now)
    // Re-check a: `noHands`, no hand at all answers now (a hand in one long round is no hand gone), for "nobody answers" and its rule.
    return { record: wakes, senderClaims: sendersNow(now, hands), handsClaim: hands.senders, noHands: noHandsOf(hands), canLaunch: canLaunchNow(), courierAt: lastCourierAt }
  }
  /**
   * B1271 (X203; chat 1's review 1, 2): the hands now. `gone` (`handsGone`); `able`: a hand that may send by code (`maySend`) claims and
   * the app did not refuse it (`handRefused`); `allRefused`: hands that may send claim, every one refused, past the board's start-up
   * grace (HANDS_GONE_MS: another hand may be seconds away); `senders`: a sender claims for the wake's order (decision 8) and the state's
   * wake facts: never a refused hand alone, so a spell only refused hands could send ends final ("could not wake", wake-failed).
   */
  const handsNow = now => {
    const gone = handsGone({ claims: codeClaims, now, startedAt, calls: seen?.shown ?? {} })
    // F59 review 2: no hand for NO_HANDS_MS (a hand pausing just over the minute is no hand gone).
    const quiet = gone && handsGone({ claims: codeClaims, now, startedAt, calls: seen?.shown ?? {}, quietMs: noHandsMs })
    const fresh = [...codeClaims].filter(([, claim]) => Number.isFinite(claim?.at) && now - claim.at < HANDS_GONE_MS && maySend(claim))
    const able = fresh.some(([chat]) => !handRefused(wakes, chat))
    const inGrace = now - startedAt < HANDS_GONE_MS
    return { gone, quiet, able, allRefused: fresh.length > 0 && !able && !inGrace, senders: !gone && (able || fresh.length === 0 || inGrace) }
  }
  /**
   * B1271: the refusal the wake pass carries words for: the board's (`sendsRefusedOf`), or every hand that claims refused (not saved).
   * F59: or no hand at all while the courier calls (`noHands`, src/wakeCarry.mjs `carryingOf`): the wake pass and Send again then carry
   * the wakes as while refused.
   */
  const carryingNow = now => {
    const hands = handsNow(now)
    return carryingOf({ refused: sendsRefusedOf(wakes, store.outbox()), allRefused: hands.allRefused, gone: hands.quiet, courierAt: lastCourierAt, now })
  }
  /** The setting `unknownAfterSeconds` in milliseconds: how old a chat's report may be before its lane is unknown. */
  const unknownAfterMs = () => (Number.isFinite(config.unknownAfterSeconds) ? config.unknownAfterSeconds : 30) * 1000
  // B736 (X73, X87, X89): when the board heard no chat at all, and the work calls it answered after the chat's mod gave up.
  const hearing = bridgeKey === null ? null : hearingLog({ startedAt, quietMs: unknownAfterMs() })
  // B1891 (chat 1's review): the held calls of the last 10 minutes from the call trace, so a popup ask for one stays its chat's after a new start.
  if (hearing !== null && traceFile !== null) await readFile(traceFile, 'utf8').then(text => seedHeldCalls(hearing, text, clock()), error => {
    // No trace yet is a first start: nothing to seed. Any other failure is said, and the board starts without the held calls.
    if (error?.code !== 'ENOENT') console.error(`The call trace could not be read for the held calls: ${error?.message ?? error}`)
  })
  /**
   * Redesign Part 2 (2026-10-25): the reconciler at once, for a chat whose report just turned idle: the board gives it a
   * ready task the moment it is free (principle 1). Set below on a board that writes the store; nothing elsewhere.
   */
  let reconcileSoon = () => {}
  /** Redesign Part 2: a chat's report kept; when it turned idle (from anything else, or none), the board reads anew and hands out. */
  const keepReport = (body, checked, keepIt) => {
    const entryBefore = checked?.ok === true && reports !== null ? reports.get(checked.chat) : undefined
    const before = entryBefore?.state ?? null
    const answer = keepIt()
    if (checked?.ok === true) hearing?.heard(clock())
    const entryAfter = checked?.ok === true && reports !== null ? reports.get(checked.chat) : undefined
    // T13: a kept report is written to data/reports.json a moment later.
    if (entryAfter !== entryBefore) outsideCall(() => reportsSave?.changed())
    const after = entryAfter?.state ?? null
    if (before !== 'idle' && after === 'idle') {
      readState.reset()
      void reconcileSoon()
    } else if (checked?.ok === true && hasCompactingMoved(entryBefore, entryAfter)) {
      // B1653: a compaction that began or ended reaches the page as fast as a turn's end; it starts nothing (no hand-out, no word).
      readState.reset()
    }
    // The wait line (T22, the signals lead's decision of 2026-11-02): what the lines saw (a turn that ended) is kept on its word at
    // the moment the report moves (its state, the turn it began, the word it runs on), not only every 30 s; never on the 5-second
    // ping, which repeats them, and never awaited here (one pass at a time, loops.single).
    if (checked?.ok === true && hasMoved(entryBefore, entryAfter)) void keepWaitsNow()
    // Signals change 4 (C.4): the woken chat's own report after a wake attempt, from a new process: the verdict "woke".
    // The hand-over decides for it once, so its task's net counts from the verdict (the 5-second ping is the earliest).
    // G1 (2026-11-05): a report with a new run from any chat says the app is back; a spell that failed as "not found" (or is spent)
    // is tried again once its chat is listed (wake.mjs `reopenSpells`).
    if (checked?.ok === true && entryAfter !== undefined && entryAfter.run != null && entryAfter.run !== entryBefore?.run) {
      // The start-up check (2026-11-05): a chat whose kept report had another run id: some session started; one check follows for all
      // within 10 s. A chat's first report (nothing kept before) says nothing of the app: no check for it.
      if (entryBefore !== undefined) checker?.newRun(clock())
      if (wakeNoteRun(wakes, clock())) {
        wakesChanged()
        reopenWakes(readState.last())
      }
    }
    if (checked?.ok === true && entryAfter !== undefined) {
      const woke = wakeHeard(wakes, checked.chat, entryAfter, clock())
      if (woke !== null) {
        sayVerdict(checked.chat, woke)
        wakesChanged()
        void decideFor(checked.chat, body?.mod, { kind: 'pass' }).catch(error => loops.failed('handover', error))
      }
    }
    return answer
  }
  // The supervisor's Part 2: the version of each chat's Workers mod, by the chat's name, as its last call to the bridge
  // said it (null: a mod older than 0.16.0, which says none), for the rule old-mod and the supervisor's own chat.
  const modOf = new Map()
  const noteMod = (body, checked) => {
    // Fix 0.31.0: a call that says no version keeps the one known (bridge.mjs `modSaid`).
    modSaid(modOf, body, checked, clock())
    // B566 (X22): every accepted call of a chat says it runs, not its take alone (bridge.mjs `noteCall`).
    noteCall(seen, body, checked, clock())
  }
  // The Workers mod installed, and the version each chat's mod said with its last call (Part 2: since 0.16.0), for the
  // rule old-mod and B541's card. The review: only chats whose mod asked in the last 2 minutes (it asks every 5 s while
  // its chat runs); one that asked without the header (null) runs a mod older than the first that says its version.
  const modsNow = async () => ({ installed: (await modNow())?.installed ?? null, chats: Object.fromEntries([...modOf].filter(([, one]) => clock() - one.at < 2 * 60_000).map(([name, one]) => [name, one.version])) })
  // B465: the names a chat's mod was refused under lately, with its session, for the sync check's "old name".
  const refusedNames = new Map()
  const noteRefused = (body, checked) => {
    if (checked.ok || checked.status !== 409 || typeof body?.chat !== 'string' || typeof body?.session !== 'string') return
    const name = body.chat.trim().slice(0, 80)
    const session = body.session.trim().slice(0, 120)
    // The review: since when it asks under that name, so one refusal the mod then follows is no case (the rule old-name).
    const before = refusedNames.get(`${name} ${session}`)
    refusedNames.set(`${name} ${session}`, { name, session, first: before?.first ?? clock(), at: clock() })
    for (const [key, one] of refusedNames) if (clock() - one.at >= REFUSED_MS) refusedNames.delete(key)
  }

  // The Design tab: an idea becomes a picture that Codex makes. Only here does the board start a program that
  // makes something: on the person's click, one at a time, with a time limit (see src/codex.mjs).
  // B133: the kinds of idea are the project's own (the setting designKinds); the demo has its made-up ones.
  const kindsFile = isDemo ? join(HERE, 'fixtures', 'demo-design.json') : config.project === '' ? null : projectFile(config, 'designKinds')
  // B467: no file gives the usual kinds; one it cannot read gives them too, and says so.
  const settings = parseDesignSettings(kindsFile === null ? '' : await readFile(kindsFile, 'utf8').catch(absentAs('')).catch(error => { loops.failed('design-kinds', error); return '' }))
  assetSecondsNow = () => settings.seconds
  // B198: new ideas go into the project's picture folder.
  const IDEAS_FILE = join(HERE, 'data', 'ideas.json')
  const ideas = isDemo ? ideasOver((await import('./fixtures/demo.mjs')).demoIdeas(clock()), undefined, { pictures: config.pictureRoots[0] })
    // B406: a torn ideas file is set aside like the other data files, never written over with no ideas in it; a board
    // showing another's history reads its own as it is.
    // B1721: one that can't be read is owed: the ideas are none meanwhile and nothing is written over the file until it is read.
    : await ideasFile(IDEAS_FILE, { pictures: config.pictureRoots[0], ...(historyFrom === undefined ? { kept: await kept(IDEAS_FILE, undefined, null, { isOwed: true }), unread: owedFiles.get('ideas.json')?.code ?? null } : {}) })
  const codex = isDemo ? null : await findCodex({ given: settings.codex })
  // T9.3 part 1 (spec 2026-10-25): whether the provider of each kind of asset can work now (src/providers), checked at
  // the start and every 10 minutes, not at every refresh; the state carries the last answer. The demo has none.
  let providers = []
  // Spec 2026-11-01, part A: the last check of each provider the Settings tab asked about, in memory, keyed `${kind}|${name}`
  // (src/providers/choose.mjs). The loop's checks of the providers in use land here too.
  const providerChecks = new Map()
  // Part D: a board with no `providers` in its settings and no setup.json is new: its setup starts now.
  const setupFile = join(HERE, 'data', 'setup.json')
  if (!isDemo && !isShowOnly) {
    // The settings were read already (loadConfig); a file it cannot read now simply names no providers, and the setup starts.
    // T5.2 P4: whether the merged settings (the project's board-settings.json over this PC's config.json) name providers (loadConfig), so the
    // split never starts the providers setup again.
    await startSetup(setupFile, { hasProvidersKey: config.hasProvidersKey === true }).catch(error => loops.failed('setup', error))
  }
  const providerTools = () => ({ project: config.project, codexPath: settings.codex })
  const lookAtProviders = () => loops.run('providers', async () => {
    const rows = await checkProvidersFull(config, providerTools())
    providers = rows.map(({ state, detail, ...line }) => line)
    const at = clock()
    for (const { kind, provider, ok, state, why, detail } of rows) if (provider !== null) providerChecks.set(checkKey(kind, provider), { state, ok, why, detail, at })
  })
  if (!isDemo) {
    await lookAtProviders()
    setInterval(lookAtProviders, PROVIDERS_MS)
  }
  // Part C of the asset providers (spec 2026-11-01, part 4): the chats' asset requests, kept in `.claude/assets` beside the
  // work store (src/assets.mjs) and worked off by the board's queue (src/assetQueue.mjs): one at a time per provider, the
  // provider's check first, one ask per provider that fails it, the word to the asking chat once a request is ready or
  // failed. Only the board that runs the loops makes anything; one that only shows keeps no requests.
  /** What the providers check and make with: the providers' tools, the whole project and the Design tab's time limit. */
  const assetTools = () => ({ ...providerTools(), project: resolve(HERE, config.project), seconds: settings.seconds })
  const assetsQueue = assetsDir === null ? null : assetQueue({
    dir: assetsDir,
    tools: assetTools,
    now: clock,
    // The person's one ask for a provider whose check fails, in the board's name, linking the Settings tab.
    fileAsk: async ({ title, kind, why }) => {
      const full = providerAskTitle(title, kind, why)
      const asked = await workAction({
        action: 'ask', kind: 'do', title: titleProblem(full) === null ? full : `${title} does not work for ${kind}`,
        text: [full, `The requests for ${kind} wait until it works. On the Settings tab (${boardAddress(HOST, config)}/#settings) verify it, or choose another provider for ${kind}.`].join('\n'),
      }, 'server')
      return asked.ok ? asked.result.id ?? null : null
    },
    closeAsk: (id, why) => workAction({ action: 'withdraw', id, why }, 'server'),
    askOpen: async id => {
      try {
        const item = (await readStore(workDir)).items.get(id)
        return item === undefined ? false : item.head.get('State') === 'open'
      } catch {
        return null
      }
    },
    // The asset-stop rerun: false when the word went to nobody (the chat not shown yet, right after a start): the queue tells again.
    tell: async record => (await sendWakesWith({ ok: true, result: { wake: { to: record.who, id: record.id, kind: 'asset', line: record.state === 'ready' ? `asset ${record.id} ready: ${join(assetsDir, record.id)}` : `asset ${record.id} failed: ${record.why}` } } })).said,
  })
  let assetsRecovered = false
  /** One look of the queue, where the board's loops run; the first one fails what a stop cut off. */
  const lookAtAssets = () => loops.run('assets', async () => {
    // B1726: a board that leaves starts no try of a provider, which the exit would cut.
    if (isClosing || assetsQueue === null || !(await ownsLoops())) return
    if (!assetsRecovered) {
      assetsRecovered = true
      await assetsQueue.recover()
    }
    await assetsQueue.pass()
  })
  if (assetsQueue !== null) setInterval(lookAtAssets, ASSETS_MS)
  // T5.2 P2: a stored path's place, through the table (today: `join(project, path)`; P3 moves the pictures and the store with it).
  const inProject = (project, path) => resolveStored({ ...config, project }, path, { boardDir: HERE })
  /** The picture readers' and writers' home: `root` the boundary, `abs` the table's answer for a stored path (src/pictures.mjs). */
  const pictureHome = (root = config.project) => ({ root, abs: path => inProject(root, path) })
  /** The picture being made: which idea and version, since when, and how to stop it. */
  let making = null
  /** The reference pictures the settings name that are not there, looked for once a minute. */
  const missingReferences = cached(async () => {
    const paths = [...new Set(settings.kinds.flatMap(kind => kind.references))]
    const found = await Promise.all(paths.map(path => stat(inProject(config.project, path)).then(file => file.isFile(), () => false)))
    return paths.filter((_path, index) => !found[index])
  }, 60_000)
  const canMake = !isDemo && codex !== null && settings.kinds.length > 0 && config.project !== ''
  const whyNoPicture = isDemo ? 'This is the demo: it makes no picture.'
    : kindsFile === null ? 'config.json names no project.'
      : settings.kinds.length === 0 ? `${kindsFile} names no kinds of idea: copy examples/design.json there and write the project's own.`
        : codex === null ? `Codex was not found on this PC (see "codex" in ${kindsFile}).` : 'config.json names no project.'
  /** What a picture took lately, for the page's "about a minute". */
  const typicalSeconds = () => {
    const took = ideas.all().flatMap(idea => idea.versions).filter(version => version.state === 'done' && Number.isFinite(version.seconds)).map(version => version.seconds).sort((a, b) => a - b)
    return took.length === 0 ? 60 : took[Math.floor(took.length / 2)]
  }
  /** Everything that was sent, with what waited too long marked so. */
  const sentNow = () => {
    const now = clock()
    // F23: a word held for a chat whose board link is gone is no expired word: it waits for the restart (src/modGone.mjs), so the round
    // and refine words are not written again beside it.
    const gone = linkGoneNames(wordLanesOf(readState.last() ?? {}))
    return store.outbox().map(message => (message.state === 'waiting' && isLate(message, now, keep) && !isHeldForLink(message, gone) ? { ...message, state: 'expired' } : message))
  }
  /** The Design tab's calls, one after the other. */
  const designTurn = inTurn()
  /** B856: the Bugs tab's reports, one after the other. */
  const bugsTurn = inTurn()
  /** B856: whether the Bugs tab can file a step here, and why not. */
  const bugsCan = { canSend: !isDemo && !isShowOnly && workDir !== null, whyNot: isDemo ? 'This is the demo: it files nothing.' : isShowOnly ? `This board only shows. Report the bug on the board that delivers: http://${HOST}:${recordingPort}/` : 'This board has no work store to write the step into.' }
  /** What the checks of the Design tab's calls go by. */
  const designNow = state => ({
    // An idea that was handed to the main chat carries how that word fared: one that did not arrive can be sent again.
    ideas: ideas.all().map(idea => (idea.sent === null ? idea : { ...idea, sent: { ...idea.sent, state: sentNow().find(message => message.id === idea.sent.message)?.state ?? 'delivered' } })),
    maxChars: config.maxMessageChars,
    kinds: settings.kinds,
    pictures: config.pictureRoots[0],
    canMake,
    why: whyNoPicture,
    busy: making === null ? null : { idea: making.idea, version: making.version, since: making.since },
    // Asking the main chat for the step is sending: only the board that delivers does it.
    canSend: !isDemo && !isShowOnly,
    whyNot: isDemo ? 'This is the demo: it asks nobody.' : `This board only shows. Do this on the board that delivers: http://${HOST}:${recordingPort}/`,
    main: state.restart?.main ?? null,
    workers: (state.chats ?? []).filter(chat => !chat.isLeftover && !chat.isMain).map(chat => chat.name),
  })

  /** Has Codex make one version of an idea; the answer to the page does not wait for it. */
  function startPicture(idea, version) {
    const kind = settings.kinds.find(one => one.id === idea.kind)
    making = { idea: idea.id, version: version.n, since: clock(), stop: () => {}, dir: null }
    const mine = making
    const work = async () => {
      const missing = await missingReferences()
      const before = version.from === null ? null : idea.versions.find(one => one.n === version.from)?.picture ?? null
      const looks = [...(kind?.references ?? []).filter(path => !missing.includes(path)), ...idea.references]
      const prompt = promptFor({
        opening: kind?.opening ?? '',
        text: idea.text,
        // What was asked before still holds; the change itself is named apart.
        changes: idea.versions.filter(one => one.n < version.n && one.state === 'done' && one.change).map(one => one.change),
        change: version.change,
        isEdit: before !== null,
        references: looks.length,
      })
      const picture = `${idea.folder}/v${version.n}.png`
      const made = await makePicture({
        command: [codex],
        prompt,
        // The picture to change comes first, then the references for the look.
        images: [...(before === null ? [] : [before]), ...looks].map(path => inProject(config.project, path)),
        to: inProject(config.project, picture),
        seconds: settings.seconds,
        onChild: (stop, dir) => Object.assign(mine, { stop, dir }),
      })
      await ideas.finish(idea.id, version.n, made.ok ? { picture, seconds: made.seconds } : { why: made.why, seconds: made.seconds })
    }
    // B446: a making that fails still ends the idea's version; the error is kept as a loop's, with the end's when that
    // fails too.
    loops.run('picture', () => work().catch(async error => {
      await ideas.finish(idea.id, version.n, { why: 'The picture could not be made.' })
        .catch(ending => { throw afterError(error, ending, 'and the end of the picture could not be written') })
      throw error
    })).finally(() => {
      if (making === mine) making = null
    })
  }

  // B579: the recaps of Completed by day, kept in the data folder.
  const recaps = dayRecaps({ file: join(HERE, 'data', 'recaps.json'), findCommand: async () => { const found = await findClaude(); return found === null ? null : [found] }, clock })

  // B640: the newest limit reading of each window, kept with the project: the supervisor chat looks the limits up and is
  // cleared after its turn, and the board reads only a chat's new transcript, so the lookup would be lost at once.
  const READINGS_FILE = isDemo || config.project === '' ? null : localFile(config, 'limit-readings.json')
  // B1707 (chat 1's review): both reads of the kept readings are written back, so only a file that is not there (or does not parse,
  // as before) is none; any other error throws (tried again first), so the kept readings are never replaced by the new one alone.
  const readingsOnDisk = async () => (READINGS_FILE === null ? [] : keptReadingsForWrite(READINGS_FILE))
  // B1707 (chat 1's review of 8929fb65): a read that failed builds the state with the last readings read successfully.
  const readingsKept = readingsKeeper(readingsOnDisk)
  // B1725: what the board keeps of a list of readings now (src/limits.mjs `keptReadings`), whose each is by the app's account as last read.
  const keptNow = list => keptLimitReadings({ readings: list, seen: account?.now()?.seen ?? null, now: clock(), weekStopAt: config.weekStopAt, fiveHourStopAt: config.fiveHourStopAt })
  // Signals change 7 (B914, 2026-11-02): the board's own memory of when each worker's plan words changed (state.mjs
  // `planLineOf`), in memory as the asleep map was kept: a restart forgets it, which only makes the words look new.
  let planSeen = {}
  // P7, the review: the none-ready episode (state.mjs `noWorkSeen`), in memory as planSeen: a restart starts it from the
  // longest-free worker's since again.
  let noWorkSeen = null
  // B1535 (X93, chat 1's way A): the state is built in a thread of its own, so the loop answers every other call meanwhile; when
  // the thread fails it builds in the loop as before, and the loops line says so once ("state-thread"). B1579: it is handed the
  // loop's small facts and reads the sources itself (src/stateBuild.mjs); the fallback reads them the same way, in the loop.
  const builder = stateThread({
    // B1579: the same build in the loop, its sources read here with the loop's own read of the store (src/stateBuild.mjs).
    inLoop: (input, options) => buildFrom(input, options, { readWork: storeWork ?? (async () => undefined), hold: () => holdBuild() }),
    failed: error => loops.failed('state-thread', error),
    // B1579: the tests' board with no thread (every build in the loop, its fallback).
    ...(process.env.WORKER_BOARD_STATE_THREAD === 'off' ? { start: () => { throw new Error('the state thread is off (WORKER_BOARD_STATE_THREAD)') } } : {}),
    // B1605: Maps and Sets written out in full (JSON prints them {}), so a store read handed in shows its items in the log.
    sent: SENT_LOG === '' ? null : input => appendFileSync(SENT_LOG, `${JSON.stringify(input, (key, value) => value instanceof Map ? { map: [...value] } : value instanceof Set ? { set: [...value] } : value)}\n`),
    recovered: () => loops.succeeded('state-thread'),
    // Chat 1's core review: off for good is said on a line of its own.
    offForGood: error => loops.failed('state-thread-off', error),
    // Chat 1's core review: a new thread loads src/ from the folder; while the folder holds a newer server than this one (a landing or
    // a self-update before its restart, src/version.mjs, read fresh before a start), the builds are made in the loop instead.
    mayStart: async () => (await readVersion(gitRunner(), HERE, running).catch(error => {
      loops.failed('state-thread-version', error)
      return null
    }))?.isServerNewer !== true,
  })
  // F42: an answer built before a PC sleep is read again (src/afterSleep.mjs).
  /** B1579: the light rows of /api/state (src/state.mjs `lightState`), timed as a part of the newest rebuild. */
  const lightTimed = state => {
    const at = performance.now()
    try {
      return lightState(state)
    } finally {
      marks.after('light', performance.now() - at)
    }
  }
  /** One rebuild of the state (`readState` below), its parts on the loop marked on `mark` (B1579). */
  const rebuild = async (built, mark) => {
    rebuilds += 1
    if (READ_LOG !== '') appendFileSync(READ_LOG, `${Date.now()}\n`)
    await slowRead()
    // F156: a test's hold, so its read is surely still under way (nothing on a real board).
    await readHold()
    blockRead()
    // B1579 (X93): the loop hands in small facts (src/stateBuild.mjs); the sources are read where the state is built, in its thread.
    const given = await readRaw(mark)
    const facts = await mark.part('assets', () => withAssets({ ...given, planWrites: PLAN_WRITES_FILE }))
    const demoRaw = facts.sources ?? null
    // B1707 (chat 1's review): these readings are written back below, so a read that failed (not a file that is not there) keeps
    // the write from replacing them, and the state takes the last readings read successfully, so no limit's stop ends for a look.
    const readingsLook = await readingsKept.look()
    const keptReadings = readingsLook.readings
    // The review of Pause 2: a line the person's pause holds does not grow late (store.mjs isLate, pause.mjs heldMs). B1579: the
    // loop's own read of the store (the store's items are no longer read here for the build).
    keep.pause = (demoRaw === null ? (await mark.part('store', () => work()))?.pause : demoRaw.work?.pause) ?? null
    const project = demoRaw?.project ?? config.project
    // B1535: the build, in its thread (the loop runs on), or in the loop when the thread failed; the job's words say where it was made
    // (named again after the build, as a thread may fail during it).
    const buildJob = stalls.begin('job', builder.off() === null ? 'state build (thread)' : 'state build (loop)')
    const state = await (async () => builder.build({ facts }, {
      lines: readLines(demoRaw ?? {}),
      outbox: outboxNow(store.outbox(), clock(), keep),
      // P7 (the review): every word, also long ago, timed as outboxNow times them, for the one status per step (src/stepStatus.mjs),
      // and the refine gate's kept first look, for the refines in its line (src/refineGate.mjs `refineQueue`).
      words: outboxKnown(store.outbox(), clock(), keep),
      refineKept,
      runs: games.list(),
      board: { startedAt, offSince },
      // B714: when the board last looked, so a read before the tick that follows a wake already counts the sleep as off time.
      aliveAt: historyFrom === undefined ? store.aliveAt?.() ?? null : null,
      seen,
      reports,
      wakes: wakeFacts(),
      hearing: hearing?.view(clock()) ?? null,
      // B934: the newest stalls of the board's own loop and calls (src/stalls.mjs), for the rule board-slow.
      // B1579, B1638: each loop stall with the part that held the loop then, as it was saved with it.
      stalls: stalls.recent(),
      // board-fast-answer: the day's work-call figures for the Supervisor's health line (src/workCalls.mjs).
      workCalls: workCalls.today(clock()),
      finishedSeen: finishedSeen ?? {},
      // F42: a kept task without an estimate counts its step's size (B1579: where the store is read, src/stateBuild.mjs).
      taskTimes: taskTimes.tasks,
      // Stability numbers (2026-11-05, task 4): what the loop above last recorded; the demo shows made-up days.
      stability: isDemo ? demoStability(clock()) : keepStability?.latest() ?? null,
      // B547: the Workers mod each chat's last call said, so a clear owed is named only to a mod that can run it.
      mods: Object.fromEntries([...modOf].map(([name, one]) => [name, one.version])),
      // B570: the Workers mod installed and the version each chat's mod said lately, for the restarts between steps.
      modsLately: isDemo ? demoMods() : await modsNow(),
      keptReadings,
      providers,
      // B1643: the kept read of the test queue (`{ runs, at }`, or null), for the worker rows' test status; never read here.
      testQueue: testReads.view(),
      // Signals change 7 (B914): when each worker's own plan words last changed, as the last read saw them (memory only).
      planSeen,
      noWorkSeen,
      now: built(clock()),
      config: { ...config, project },
    }, mark))().finally(() => {
      buildJob.as(builder.lastWay() === 'loop' ? 'state build (loop)' : 'state build (thread)')
      buildJob()
    })
    const afterFrom = performance.eventLoopUtilization()
    // Chat 1's check of the core review fixes: a slow build is awaited here, never answered with the kept state (a caller that may take
    // the kept state never waits for this read: keptState.mjs). A hang (stateThread.mjs LATE) fails this read, and the next is built
    // in the loop.
    planSeen = state.planSeen ?? {}
    noWorkSeen = state.noWorkSeen ?? null
    // Only the board that runs the loops writes; a copy beside it reads what that one kept.
    // B1707 (chat 1's review of 8929fb65): one loop run, so a failed read or write shows, and a look that read and needs no write
    // (or wrote) clears it.
    // B1725 (chat 1's review, finding 5): the file is read again in the same run and merged with the build's readings, so a lookup the
    // hand wrote meanwhile is never written over.
    if (READINGS_FILE !== null && !isShowOnly) await loops.run('limit-readings', () => writeBackReadings({ look: readingsLook, now: state.limitReadings, write: text => writeAtomic(READINGS_FILE, text), reread: readingsOnDisk, merge: keptNow }))
    // B173: the Advisor's rounds as the clock has them, for the Advice & Chat tab.
    const rounds = { morningRound: config.morningRound, weeklyRound: config.weeklyRound, last: roundsKept, group: config.advisorSuggestions }
    // B132: whether the project has a game to run; the demo has its made-up one.
    // B273: where the board found the app's folder after the app moved it, for the note on top.
    // B406: the data files the board started without, for the note on top: a copy kept aside only while it is there
    // (the person deletes it once read).
    const shownAside = []
    for (const one of setAside) if (one.aside === null || await stat(join(HERE, 'data', one.aside)).then(() => true, () => false)) shownAside.push(one)
    // B1535: what the slow work calls of the last 10 min waited on, the build's way and the PC's busiest programs (the rule board-slow).
    // B1579: and who held the loop in its stalls then (the rebuild part by its marks, or another job).
    const cause = tracer === null ? null : slowCause(tracer.lines(), { from: clock() - 10 * 60_000, pc: pcBusy.latest(), stalls: stalls.recent() })
    const whole = { ...state, slowCause: cause === null ? null : { ...cause, build: builder.lastWay() ?? 'thread' }, spending: { periods: { ...Object.fromEntries([1, 7, 30, null].map(days => [days ?? 'all', spending.summary(days)])), today: spending.summary((Date.now() - new Date().setHours(0, 0, 0, 0)) / 86400000) } }, isDemo, project, rounds, name: config.name, hasGame: isDemo || hasGame, appMoved: isDemo ? null : config.appMoved ?? null, setAside: shownAside,
      // T5.2 A7: the project keys config.json still holds while the project's settings file is in use (ignored: the amber line).
      settingsIgnored: isDemo || typeof config.settingsFile !== 'string' ? null : { file: basename(config.settingsFile), keys: config.settingsIgnored ?? [] }, check: checker?.view() ?? null, clicksUnsent: await clicksUnsentNow(state) }
    mark.busy('after', performance.eventLoopUtilization(afterFrom).active)
    return whole
  }
  const readState = cached(() => readAfterSleep(built => trackJob('state rebuild', async () => {
    const mark = marks.begin()
    try {
      return await rebuild(built, mark)
    } finally {
      mark.end()
    }
  })), STATE_MS, undefined, { part: 'build' })

  // B185: what the workers' transcripts gained since the last look, read on from where it stopped; the past is read
  // at the first look. Tasks a worker reported are added to the list, and the list the chats read is written anew.
  let measuring = false
  let hasList = false
  const measureTasks = async state => {
    if (measuring || typeof config.transcripts !== 'string' || workDir === null) return
    measuring = true
    try {
      // B301: a step's area and estimate as the store holds them; B468: and its effort.
      // B467: a store it cannot read fails this measuring (shown and logged); the transcripts are read on next time.
      const items = (await readStore(workDir)).items
      const stepOf = id => {
        const item = items.get(id)
        if (item === undefined) return null
        const words = [item.head.get('Title') ?? '', ...(item.sections.get('Context') ?? []), ...(item.sections.get('Touches') ?? []).map(one => `Touches: ${one}`)].join('\n')
        return { area: areaOf(words), estimateMin: minutesOf(`about ${item.head.get('Estimate') ?? ''}`) ?? sizeOf(item), effort: effortOf(item).level }
      }
      const added = []
      const routingRecords = [...items.values()].map(item => ({ item, read: readRoutingRecord(item) }))
      // Clear after each step: the sessions cleared chats left are read on to their ends (the report's line, the last
      // minutes), for the task times and the spending, which read a lane's session only.
      const lanes = (state.spendingSubjects ?? []).map(one => one.session)
      const left = leftSubjects(chatLogs === null ? [] : await chatLogs.leftSessions(), state.movedFrom ?? [], lanes)
      const leftSpending = left.map(one => ({ session: one.session, appSession: null, name: one.name, model: null, effort: null, role: 'worker' }))
      await spending.scan([...(state.spendingSubjects ?? []), ...leftSpending], {
        assignments: routingRecords.filter(one => one.read.ok).flatMap(one => one.read.record.assignments),
        results: routingRecords.filter(one => one.item.head.get('Kind') === 'step').map(({ item, read }) => ({ id: item.head.get('Id'), title: item.head.get('Title'), accepted: item.head.get('State') === 'done', attempts: read.ok ? read.record.repair?.lifetimeAttempts ?? null : null, risk: read.ok ? read.record.contract?.risk?.class ?? null : null })),
      })
      for (const chat of state.chats) {
        if (chat.isMain || chat.isLeftover || typeof chat.session !== 'string' || !/^[\w-]+$/.test(chat.session)) continue
        const scan = taskTimes.scans[chat.session] ?? freshScan(chat.name)
        scan.worker = chat.name
        taskTimes.scans[chat.session] = scan
        added.push(...await readOn(join(config.transcripts, `${chat.session}.jsonl`), scan, stepOf))
      }
      for (const one of left) {
        const path = join(config.transcripts, `${one.session}.jsonl`)
        const scan = taskTimes.scans[one.session] ?? freshScan(one.name)
        scan.worker = one.name
        taskTimes.scans[one.session] = scan
        added.push(...await trackJob(`reading the left session of ${one.name}`, () => readOn(path, scan, stepOf)))
        const size = await stat(path).then(file => file.size, () => null)
        if (isReadOut({ size, taskOffset: scan.offset, spendingOffset: spending.offsetOf(one.session) })) await chatLogs?.readOut(one.session)
      }
      if (added.length > 0) taskTimes.tasks = keptTasks(taskTimes.tasks, added)
      if (historyFrom === undefined) {
        // B934: the board's own measure, made again from the transcripts: no flush.
        await writeUnflushed(TASK_TIMES_FILE, JSON.stringify(taskTimes))
        if (added.length > 0 || !hasList) await writeUnflushed(TASK_LIST_FILE, listText(withStepSizes(taskTimes.tasks, items), clock()))
        hasList = true
      }
      if (added.length > 0) readState.reset()
    } finally {
      measuring = false
    }
  }
  if (!isDemo && historyFrom !== undefined) {
    const measure = () => loops.run('measure', () => readState().then(measureTasks))
    measure()
    setInterval(measure, TICK_MS)
  }

  // B311: "CPU for Claude": the project's chats, the board and what they started run at a lower priority, on fewer cores, while
  // the person plays (src/cpu.mjs). Every board but the demo and one that only shows another's history; a copy beside
  // the person's board starts at Full whatever config.json says, and applies only what was clicked on it.
  const chatSessions = async () => {
    // B467: no folder of cards is none; anything else fails this pass of the CPU loop (shown and logged). A state it
    // cannot read is a loop of its own: the chats of the cards are still limited, and a click on a level still works.
    const cards = await readdir(chatsFolderOf(config)).catch(absentAs([]))
    const listed = (await loops.run('chat-list', () => readState()))?.chats ?? []
    return [...new Set([...sessionsOfCards(cards), ...listed.filter(chat => !chat.isLeftover && typeof chat.session === 'string').map(chat => chat.session), ...await transcriptSessions()])]
  }
  // F87 (chat 1's review): every chat of this project, with a card or not: its transcript is in the transcripts folder. Read at most
  // once a minute (the folder holds every chat's transcript).
  let transcriptNames = { at: -Infinity, sessions: [] }
  // F87 (chat 1's second review): when each transcript was born (ms), each file asked once; a session-less chat CLI is matched to it.
  const transcriptBirth = new Map()
  const transcriptSessions = async () => {
    if (typeof config.transcripts !== 'string' || config.transcripts === '') return []
    if (Date.now() - transcriptNames.at < 60_000) return transcriptNames.sessions
    const names = await readdir(config.transcripts).catch(absentAs([]))
    transcriptNames = { at: Date.now(), sessions: sessionsOfTranscripts(names) }
    for (const session of transcriptNames.sessions) {
      if (transcriptBirth.has(session)) continue
      const path = join(config.transcripts, `${session}.jsonl`)
      try {
        const info = await stat(path)
        // Chat 1's third check: only a fresh start is a new CLI's birth; a /clear continuation or a named launch is not. Only a
        // transcript born in the last day is opened (its first 4 KB), so the board's first pass reads no old ones.
        const recent = Date.now() - info.birthtimeMs < 24 * 60 * 60 * 1000
        const first = recent ? await firstLineOf(path) : ''
        transcriptBirth.set(session, recent && isFreshStart(first) ? info.birthtimeMs : NaN)
      } catch (error) {
        // Gone: it has no birth. Unreadable just now (another program holds it): asked again in a minute, and the CPU pass goes on.
        if (error?.code === 'ENOENT') transcriptBirth.set(session, NaN)
      }
    }
    return transcriptNames.sessions
  }
  const firstLineOf = async path => {
    const handle = await open(path, 'r')
    try {
      const { buffer, bytesRead } = await handle.read(Buffer.alloc(4096), 0, 4096, 0)
      return buffer.subarray(0, bytesRead).toString('utf8').split(/\r?\n/)[0]
    } finally {
      await handle.close()
    }
  }
  const transcriptBirths = async () => {
    await transcriptSessions()
    return [...transcriptBirth.values()].filter(Number.isFinite)
  }
  // S4 (PC plan): the heavy-run queue's mode file (level, masks, since, who, owner, beat), written by the person's board alone
  // (`heavyModeWriter: true`, chat 1's review): at start, on every level change and as a beat on every CPU pass; removed on a
  // clean stop. Only that board reads the core map (once per PC, cached also when there is none). No map: no file, and the
  // queue keeps today's behaviour; the CPU line says so as information.
  const heavyMode = writesModeOf({ config, isDemo, isShowOnly, historyFrom }) ? modeWriter({ file: modeFileOf(), owner: { pid: process.pid, port: config.port, project: config.project }, slots: ({ away, at }) => testSlotsNow(config, away, at).slots, run: fn => loops.run('cpu-mode', fn) }) : null
  let coreMapNote = null
  // Test-slots: how many heavy runs the queue lets go at once now, by the queue tool's own rule, for the CPU line.
  let queueSlots = () => null
  // S8: the work cores' mask (a decimal string, as cpu.mjs sets it), for Full's pass over what the chats started; null: Full fences nothing.
  let workMask = null
  // The cores of a heavy run's own fence in Full (S5: all the work cores), for the runs that are going when Low ends.
  let heavyMask = null
  // The person's threads (the core map's), for the lag recorder; none without a core map.
  let personThreads = []
  if (heavyMode !== null) {
    process.on('exit', () => heavyMode.stop())
    loops.run('cpu-topology', async () => {
      const found = await topologyOf({ file: join(HERE, 'data', 'cpu-topology.json'), logical: logicalCores(), read: () => powershell(TOPOLOGY_SCRIPT, '', 60_000) })
      const masks = found.topology ? masksOf(found.topology) : null
      if (masks === null) coreMapNote = `No core map (${found.none ?? 'no room beside your cores'}): heavy runs are not fenced.`
      workMask = masks === null ? null : helperMask(masks.work, masks.low)
      heavyMask = masks === null ? null : BigInt.asIntN(64, masks.work).toString()
      personThreads = masks === null ? [] : threadsOf(masks.person)
      await heavyMode.masks(masks)
    })
  }
  // The lag recorder (chat 1's brief, 2026-11-27): the person's board only (the mode writer), one line a minute in data/perf/lag.jsonl,
  // from the CPU limiter's own listings and a probe child that sleeps between its seconds.
  const lagProbe = heavyMode === null ? null : probeChild()
  let lag = null
  // The Away switch's keepers (the person's keeper pair): the mode-writer board only; they start through the hidden PowerShell helper.
  const awayKeepers = heavyMode === null ? null : keepers({ dir: keepAwakeDirOf(config, HERE), run: script => powershell(script, '', 30_000), leftover: leftoverFile(join(HERE, 'data', 'away-keepers.json')) })
  // F148: the work pair holds the PC awake while a landing or a test run is in flight, and 15 minutes after (src/workAwake.mjs). The queue's
  // tool is read once (a board folder without tools/ has no queue to read: then only the landing lock counts).
  let queueTool = null
  if (heavyMode !== null) import('./tools/one-at-a-time.mjs').then(tool => { queueTool = tool }).catch(error => console.log(`F148: the test queue cannot be read (${error?.message ?? error}): only a landing counts as work for the keep-awake pair "work".`))
  const workKeepers = heavyMode === null ? null : workAwake({
    pair: keepers({ dir: keepAwakeDirOf(config, HERE), run: script => powershell(script, '', 30_000), name: WORK_PAIR_NAME }),
    inFlight: () => workInFlight({ landing: landingInFlight(join(HERE, 'data'), clock()), queue: queueTool === null ? [] : readTestQueue({ tool: queueTool }) }),
    log: line => console.log(line),
  })
  // Away part 6 ("I'm back"): the summary of the last Away, data/away-back.json, on the mode-writer board only (src/awayBack.mjs). Its
  // records are read when an Away ends: the store and what needs the person (the state), the go-lives and the chats' history.
  const awayBack = heavyMode === null ? null : awayBackKeeper({
    file: join(HERE, 'data', 'away-back.json'), now: clock, log: line => console.log(line),
    // The clean-up's review 4: the sleep read's thread marks a start it makes on the loop, as the sync's does.
    block: marks.job('away summary').block,
    // R1: the records in src/awayBack.mjs (awayBackRecords), so the last look and the listed workers are tested where they are chosen.
    records: () => awayBackRecords({
      work, readState, store,
      text: async name => {
        try {
          return await readFile(join(HERE, 'data', name), 'utf8')
        } catch (error) {
          if (error?.code !== 'ENOENT') console.log(`Away's summary: data/${name} could not be read (${error?.code ?? error?.message}).`)
          return null
        }
      },
    }),
  })
  // S6 (PC plan): a test board runs none (WORKER_BOARD_CPU=off, given by tools/test.mjs; src/testApps.mjs cpuOff).
  const cpu = isDemo || historyFrom !== undefined || config.project === '' || cpuOff(process.env) ? null : cpuLimiter({
    file: join(HERE, 'data', 'cpu.json'),
    fallback: isShowOnly ? 'full' : config.cpuLimit,
    // 2026-10-19: the PC's cores, never the board's own, which a chat that started the board may have narrowed; and the
    // board and its keeper are limited with the rest under Low, and given Normal and all cores back under Full.
    cores: logicalCores(),
    sessions: chatSessions,
    // B440: the parent is the keeper only when there is one (it talks to the board); otherwise it may be a chat.
    spare: typeof process.send === 'function' ? [process.pid, process.ppid] : [process.pid],
    log: line => console.log(line),
    onLevel: state => {
      const written = heavyMode?.level(state)
      awayKeepers?.sync(state.away, null)
      return written
    },
    // Away part 6: an end of Away that cpu.json holds makes its summary, in the background (src/awayBack.mjs); the switch never waits.
    // R2: the hearing's answer goes back (never awaited): null, nothing kept, and the limiter tells that end again at its next pass.
    onEnded: ended => awayBack?.hear(ended),
    note: () => coreMapNote,
    awayNote: () => awayKeepers?.note() ?? null,
    awayInfo: () => awayKeepers?.info() ?? null,
    awayHere: awayKeepers !== null,
    // F148: also while the work pair is wanted (each pass looks for work in flight).
    listFor: () => (workKeepers?.wanted() ?? false) || (awayKeepers?.wantsListing() ?? false),
    fence: () => workMask,
    heavyFence: () => heavyMask,
    testSlots: () => queueSlots(),
    testSlotsWhy: (counts, now) => testSlotsWhy(config, heavyMode?.written(), counts, now),
    project: config.project,
    onList: listing => {
      lag?.hear(listing)
      awayKeepers?.sync(listing.away, listing)
      workKeepers?.hear(listing)
    },
    seenFile: heavyMode === null ? null : join(HERE, 'data', 'cpu-seen.json'),
    births: transcriptBirths,
  })
  if (cpu !== null && cpu.available) {
    const applyCpu = () => loops.run('cpu', () => cpu.apply()).then(() => heavyMode?.beat())
    applyCpu()
    setInterval(applyCpu, Math.max(5, config.refreshSeconds) * 1000)
    if (lagProbe !== null) {
      const { slotsOf } = await import('./tools/one-at-a-time.mjs')
      queueSlots = () => slotsOf()
      lag = lagRecorder({
        file: join(HERE, 'data', 'perf', 'lag.jsonl'), cores: logicalCores(), probe: lagProbe.run, gpu: nvidiaGpu(),
        cpus: osCpus, threads: () => personThreads,
        // The test runs that hold a slot, as the board's own view of the queue counts them (a stale lock is none).
        runs: async () => readTestQueue({ tool: await import('./tools/one-at-a-time.mjs') }).filter(one => one.state === 'running').length,
        level: () => cpu.view().level, boardPids: typeof process.send === 'function' ? [process.pid, process.ppid] : [process.pid],
        log: line => console.log(line),
      })
      process.on('exit', () => lagProbe.stop())
      setInterval(() => { lag.minute().catch(error => console.log(`Lag recorder: the minute's line was not written (${error.message}).`)) }, LAG_EVERY_MS).unref()
    }
  }
  // P3, the go-live line's runner: every ~30 s on the person's board; never while Pause all is on, the CPU mode is not full or a landing
  // holds the lock. land.ps1 runs detached, so its own restart of this board cuts nothing: the line's file keeps the landing.
  if (lineRuns && workWriters !== null) {
    const lockFile = join(HERE, 'data', 'landing.lock')
    // Chat 1's core review of the combo: both reads tried again on a busy file, cleared on the page by a good read; an unreadable pause
    // file counts as paused (src/goliveRunner.mjs `lineReads`).
    const reads = lineReads({ pauseFile: join(workDir, PAUSE_FILE), readItem: id => readItemFile(workDir, id), loops })
    lineStepBranch = reads.stepBranch
    const runner = goliveRunner({
      dataDir: join(HERE, 'data'), boardDir: HERE, now: clock,
      // Review 6: the board's off stretches (the history's gap lines) are the line's record of sleeps: the landing's age in awake time.
      gaps: () => gapsNow(store, clock()),
      paused: reads.paused,
      level: () => modeLevel({ modeFile: modeFileOf(), fallback: () => cpu?.view().level ?? 'full' }),
      lockBusy: () => {
        // F170, review P2: the board's one rule (src/landing.mjs landingRuns): fresh, and its pid runs the process that took the lock.
        const holder = lockHolder(lockFile, clock())
        if (!landingRuns(holder)) return null
        return `${holder.by} lands ${holder.branch}`
      },
      // Chat 1's core review of the combo: the pid that holds the landing lock now (null for none): a landing counts as running only while
      // its own process also holds the lock, so a pid another program got after a restart never leaves the line on 'landing'.
      // Review 9: the same rule as lockBusy: a lock not refreshed for STALE_LOCK_MS is nobody's, so a dead landing's pid, reused by another
      // program after a restart, never counts as a running landing. F170, review P2: nor one whose pid runs another process than the lock's
      // (its start time; landing.mjs lockPidOf through holderRuns, the board's kept reads).
      lockPid: () => lockPidOf(lockHolder(lockFile, clock())),
      // Chat 1's small check, 2, and its read of the one-fact head, 2: the lock as it is (a landing without its pid on the item is found by
      // the lock's -By, goliveRunner.mjs `lockPidFor`, by the same age rule).
      lockHolder: () => lockHolder(lockFile, clock()),
      // Chat 1's small check, 3: a step git gives no coverage answer for CANNOT_LOOKS looks in a row shows as a failure with its id and
      // git's words, apart from the line's own loop (the others go on); cleared once every step has an answer again.
      warn: (step, why) => (step === null ? loops.succeeded('golive-coverage') : loops.failed('golive-coverage', new Error(why))),
      // Chat 1's review (1): the step's state read fresh from its own file, never from the kept store read (30 s old, or a read in flight).
      stepState: reads.stepState,
      // Part B's last check (2026-12-05, 2 and 3): the step's own History (a leftover item of a step the hand-out moved on), and the line's
      // switch, the person's flow.json in the WORK store, read fresh at every look and before land.ps1 (never main()'s history store, which
      // has no flow: the short check, 3): off, nothing new starts.
      stepLeftLine: reads.stepLeftLine,
      lineOn: lineSwitchOf(workDir),
      apply: lineApply({
        workAction,
        reset: () => {
          work.reset?.()
          readState.reset()
        },
      }),
    })
    const lookAtLine = () => {
      if (isClosing) return
      runLater('golive-line', async () => {
        const done = await runner.pass()
        if (done.did === 'error') throw new Error(typeof done.step === 'string' ? `${done.step}: ${done.why}` : String(done.why))
      })
    }
    setInterval(lookAtLine, LINE_EVERY_MS)
  }
  // One check (2026-11-30): files the fix step of a go-live's daily run of the go-live script's test, on the person's board only.
  startDailySteps({
    runs: lineRuns && workWriters !== null, dataDir: join(HERE, 'data'), loops, ownsLoops, now: clock, isClosing: () => isClosing,
    make: call => workAction(call, 'person'), read: () => readStore(workDir), say: line => console.error(line),
    changed: () => {
      work.reset?.()
      readState.reset()
    },
  })

  /**
   * The Retrospective tab (chat 1's brief, 2026-11-27): the pages of the project's weekly retrospective and the button that asks
   * the main chat to run one now. The word waits in the outbox as every board word, and is delivered or woken as they are; what
   * the board knows of the run is kept in data/retro-run.json, the button's state comes from it, the word and the pages.
   */
  const RETRO_RUN = join(HERE, 'data', 'retro-run.json')
  const RETRO_SKILL = retroSkillOf()
  const retroFolder = () => (config.project ? retroFolderOf(config) : null)
  const readRetroRun = async () => readFile(RETRO_RUN, 'utf8').then(text => JSON.parse(text), error => (error?.code === 'ENOENT' ? null : Promise.reject(error)))
  const retroNow = async () => {
    const folder = retroFolder()
    const pages = folder === null ? [] : await listRetros(folder)
    const run = await readRetroRun()
    const outbox = store.outbox()
    // The word may leave the outbox some time after it was taken: when it was taken is kept with the run.
    const word = run === null ? null : outbox.find(one => one.id === run.wordId) ?? null
    if (run !== null && word?.takenAt && run.takenAt !== word.takenAt) await writeAtomic(RETRO_RUN, `${JSON.stringify({ ...run, takenAt: word.takenAt })}\n`)
    return { pages: pages.map(({ date, oneLine, at }) => ({ date, oneLine, at })), run: runView({ run: run === null ? null : { ...run, takenAt: word?.takenAt ?? run.takenAt }, pages, outbox, now: clock() }) }
  }
  const retroActions = () => ({
    retro: async () => ({ ok: true, result: await retroNow() }),
    retroPage: async date => {
      const folder = retroFolder()
      const text = folder === null ? null : await readRetro(folder, date)
      return text === null ? { ok: false, status: 404, why: 'No retrospective of that date.' } : { ok: true, result: text }
    },
    retroRun: async body => {
      if (isDemo || isShowOnly || historyFrom !== undefined) return { ok: false, status: 409, why: 'This board runs no retrospective: use the board that delivers.' }
      const state = await readState()
      const main = state.restart?.main ?? null
      if (main === null) return { ok: false, status: 409, why: 'No main chat on the board to run it.' }
      const now = await retroNow()
      if (!mayRun(now.run)) return { ok: false, status: 409, why: `A retrospective is ${now.run.state === 'requested' ? 'asked for' : 'running'} already, since ${timeOf(now.run.since)}.` }
      // B1886: a word of its own that an earlier press left (the run file could not be written) is the one this press carries on with.
      const stranded = strandedWord({ outbox: store.outbox(), pages: now.pages, now: clock() })
      const message = stranded ?? { id: randomBytes(8).toString('hex'), at: clock(), ...retroWords(main, RETRO_SKILL), state: 'waiting' }
      if (stranded === null) await store.say(message)
      await mkdir(dirname(RETRO_RUN), { recursive: true })
      await writeAtomic(RETRO_RUN, `${JSON.stringify({ requestedAt: message.at, by: typeof body?.by === 'string' ? body.by : null, to: message.to, wordId: message.id })}\n`)
      readState.reset()
      return { ok: true, result: await retroNow() }
    },
  })

  /** The person's words to a chat (POST /api/say), also for the board's own "resume" after Resume all. */
  let sayNow = null
  /**
   * B1619 (chat 1's review, finding 91): the lane's own app chat id for its mark, only when the board heard it from the chat's own report
   * and the app lists it (ownChat.mjs `wakeIdsOf`); else null (the mark goes by its name alone).
   */
  const ownAppIdNow = async name => ownAppIdOf(((await readState()).chats ?? []).find(one => one.name === name && !one.isLeftover && !one.isMain))
  /** B1619 (chat 1's review, findings 92 and 114): the leave's filing and Undo run one after the other, never across each other. */
  let leaveTurn = Promise.resolve()
  const inLeaveTurn = work => {
    const run = leaveTurn.then(work, work)
    leaveTurn = run.catch(error => console.error(`B1619: a leave turn failed: ${error?.message ?? error}`))
    return run
  }
  /** B1619: ends the leave mark of `name` (a new worker takes the name), with a board.log line; nothing when there is none. */
  const endMarkOfName = async (name, why) => {
    if (workDir === null || isShowOnly || workWriters === null) return
    const read = await readLeavingFile(workDir)
    if (read.record.broken !== null || markOf(read.record, name, (await readState()).chatPrefix ?? '') === null) return
    const done = await workAction({ action: 'leave-end', chat: name, why }, 'server')
    if (done.ok && done.result.changed !== false) console.log(`B1619: ${name} is no longer marked to leave (${why}).`)
  }
  /**
   * B1619 (chat 1's review, findings 95, 10 and 114): the person's Undo of a leave. Every leave word about it that waits, or failed and
   * waits for its retry, is closed first (the worker stays); one a hand or the main chat holds is refused ("being removed now") and the
   * mark stays; the mark ends only when every close went through.
   */
  const leaveUndoNow = body => inLeaveTurn(async () => {
    const chat = typeof body?.chat === 'string' ? body.chat.slice(0, 80) : ''
    if (chat === '') return { ok: false, status: 400, why: 'Name the worker.' }
    return leaveUndo({ chat, outbox: store.outbox(), close: (id, why) => store.close(id, 'dropped', why, clock()), undo: () => workAction({ action: 'leave-undo', chat }, 'person'), changed: () => readState.reset() })
  })
  /**
   * B1619: the leave of the workers the person marked "Finish its task, then remove", once per look of the board that runs the loops
   * (src/work/leavePass.mjs, with this board's own sayNow, work API, loop lock and clock).
   */
  const leaveNow = state => inLeaveTurn(async () => {
    if (workDir === null || isShowOnly || workWriters === null || sayNow === null) return
    const file = await readLeavingFile(workDir)
    if (file.record.broken !== null || file.record.marks.length === 0) return
    const read = await readStore(workDir)
    // A lane as fresh as this look's own state: its rest is judged on it.
    await leavePass({
      read, state, sent: () => store.outbox(), now: clock(), startedAt, unknownAfterMs: unknownAfterMs(), ownsLoops,
      say: body => sayNow(body, { isOnce: true }), work: body => workAction(body, 'server'), close: (id, why) => store.close(id, 'dropped', why, clock()),
      recaps: state.recapWaits ?? null, log: line => console.log(line),
    })
  })
  // B361: the settings panel's "Approve rebuilds by itself" and the other settings, one change at a time.
  const SETTINGS_WHY_NOT = 'This board shows the history of another board: change its settings on that board.'
  const boardSettingsNow = () => panelSettings(config, { canSet: historyFrom === undefined, whyNot: SETTINGS_WHY_NOT, slotsHere: heavyMode !== null })
  let settingsQueue = Promise.resolve()
  const settingsTurn = run => {
    const turn = settingsQueue.then(run, run)
    settingsQueue = turn.catch(() => {})
    return turn
  }
  // B412: the answers of the chats' work calls, kept by their request id (see `requestKeeper`).
  const requests = requestKeeper({ file: isDemo ? null : join(HERE, 'data', 'work-requests.json'), clock })
  // Clear after each step: the logs of the conversations the Workers mod clears, written by the board (src/chatLogs.mjs).
  // A log the board did not finish before it stopped is finished now; B529: by the board process that runs the loops
  // only (at its start, below; or when it gains them), so two never write the same log.
  const chatLogs = isDemo || isShowOnly || config.project === '' ? null : chatLogKeeper({
    file: join(HERE, 'data', 'chat-logs.json'), project: chatHomeOf(config), transcripts: config.transcripts, clock,
    failed: job => console.error(`A chat log was given up: ${job.log} (${job.why ?? 'unknown'}).`),
    track: trackJob,
  })
  /** Clear after each step: the mod asks to keep the conversation before it clears a worker (`save-log`, `stepId`). */
  const saveLog = async (body, checked, state) => {
    if (chatLogs === null) return { ok: false, status: 503, why: 'This board keeps no chat logs.' }
    // B529: the journal is written by the board process that runs the loops only
    // B1721: the real reason while the start's read is owed. B1864: behind mayWrite's guard of its route; the words in one order (`loopNo`).
    if (LOOP_LOCK === null ? owedNow().length > 0 : !(await ownsLoops())) return { ok: false, status: 503, why: await loopNo('chat-logs') }
    lastLogAt = clock()
    loggedAt.set(String(checked.chat), lastLogAt)
    const session = String(body.session ?? '').trim()
    const refused = clearRefusal(state, checked.chat, await backgroundNow(checked.chat, session))
    if (refused !== null) return refused
    return chatLogs.save({ chat: checked.chat, session, step: body.stepId })
  }
  /**
   * How many things a chat's session started in the background still run. B930 (X131): from the one source the hold's
   * release and the lane read too (chatReport.mjs `backgroundOf`): its mod's fresh idle report, else its transcript's tail
   * (0 when unread).
   */
  const backgroundNow = (chat, session) => backgroundOf(reports?.get(chat) ?? null, {
    session, now: clock(), freshMs: unknownAfterMs(),
    transcript: async () => {
      const tail = /^[A-Za-z0-9_-]{1,120}$/.test(session) ? await readTail(join(config.transcripts, `${session}.jsonl`)) : null
      return tail === null ? 0 : backgroundRunning(parseTail(tail.text, tail.isCut))
    },
  })
  /**
   * T8.5 (spec 2026-10-31, part 4): whether the chat that calls is a worker on the sequence: the one predicate
   * (handover.mjs `onSequence`), with the version its mod says in this very call. Its lane, or null for none.
   */
  const sequenceLane = async (chat, mod) => {
    const lane = ((readState.last() ?? await readState()).chats ?? []).find(one => one.name === chat && !one.isLeftover) ?? null
    return lane !== null && onSequence({ ...lane, mod: typeof mod === 'string' ? mod : lane.mod ?? null }, config) ? lane : null
  }
  /**
   * T8.5: one decision for a worker on the sequence, carried out (src/work/handoverBoard.mjs), one at a time per store
   * with the refresh's. `{ decision, envelope }`. B1598 (X93, B1496's way): from the KEPT state (the last whole read), with what a write
   * since changes read anew for the decision itself: the store and the outbox (handOver), the ready list and the owed clear made from
   * them, the chats' reports as the board holds them now (src/work/keptDecide.mjs). Before, each decision reset the state and waited
   * for a whole rebuild (2 to 9 of them in one call at 17:23 on 11-28, when 8 turn ends waited 6 to 21 s for their answers one after
   * another). Only a turn end, and a whole rebuild where `keptDecideWhy` says so (no kept state, older than KEPT_STATE_MS, the chat
   * unknown to it or calling from another session, its "paused for the limit" line in its transcript tail, no ready inputs); the
   * call's trace names which (`decideWhy`).
   */
  const decideFor = async (chat, mod, event, trace = null, session = null) => {
    if (workDir === null || isShowOnly || workWriters === null) return null
    return handoverTurn(workDir, () => trackJob(`hand-over ${chat} (${String(event?.kind ?? 'turn').slice(0, 30)})`, async () => {
      const last = readState.last() ?? null
      const ask = { last, now: clock(), chat, roleOf: laneRole, maxMs: KEPT_STATE_MS, event, session }
      // The core review (finding 1, chat 1's fix): a chat that told the main chat it paused for the limit (limits.mjs `toldPause`, the
      // state's own reader, on its transcript tail and its notes in the store) is decided after a whole read. A tail that cannot be read
      // (none for a known session) is no "not paused": that decision reads anew too (`tail unread`).
      const first = keptDecideWhy(ask)
      const lanes = first !== 'kept' ? [] : last.chats ?? []
      const own = lanes.find(one => one.name === chat && !one.isLeftover)?.session ?? null
      const canRead = typeof own === 'string' && typeof config.transcripts === 'string' && /^[A-Za-z0-9_-]{1,120}$/.test(own)
      // B1718: timed as the wait `transcript` for the work call under way, one read of its file.
      const tail = canRead ? await timed(() => readTail(join(config.transcripts, `${own}.jsonl`)), { wait: 'transcript', op: 'read', file: `${own}.jsonl` }) : null
      let why = first
      if (first === 'kept' && canRead && tail === null) why = 'tail unread'
      else if (first === 'kept' && tail !== null) {
        const mainLane = lanes.find(one => one.isMain && !one.isLeftover) ?? null
        const mains = [last.workers?.mainTitle ?? null, mainLane?.appSession ?? null].filter(Boolean)
        const notes = notesToMain(await readStore(workDir), { prefix: last.chatPrefix ?? '', main: last.workers?.main ?? 'main' }).get(plainName(chat, last.chatPrefix ?? '')) ?? null
        why = keptDecideWhy({ ...ask, paused: pausedTold({ entries: parseTail(tail.text, tail.isCut), notes, mains }) })
      }
      if (why === 'tail unread') console.log(`Hand-over: ${chat}'s transcript tail could not be read; decided after a whole read.`)
      const decideBy = async how => {
        trace?.set({ decideWhy: how })
        if (how !== 'kept') readState.reset()
        const state = how === 'kept' ? last : await readState()
        const lane = (state.chats ?? []).find(one => one.name === chat && !one.isLeftover) ?? null
        if (lane === null || !onSequence({ ...lane, mod: typeof mod === 'string' ? mod : lane.mod ?? null }, config)) return null
        // The core review (lens 2, 4): a throw while the kept facts are made fresh comes before any write; that decision is made again
        // after a whole read (`kept failed`), never lost.
        const freshen = how !== 'kept' ? null : ({ state: kept, lane: own, items, sent }) => {
          try {
            // Its test (stateThreadBoard.test.mjs) makes the kept facts fail on a copy of the board: WORKER_BOARD_KEPT_FACTS_FAIL.
            if (process.env.WORKER_BOARD_KEPT_FACTS_FAIL === '1') throw new Error('the kept facts failed (test)')
            return keptFacts({ state: kept, lane: own, items, sent, event, mod, reports, now: clock(), routing: config.routing })
          } catch (error) {
            throw Object.assign(new Error(String(error?.message ?? error)), { isKeptFacts: true })
          }
        }
        const apply = how === 'kept' ? body => workAction(body, 'server', null, { kept: true }) : body => workAction(body, 'server')
        return handOver({ lane: { ...lane, mod: typeof mod === 'string' ? mod : lane.mod }, state, dir: workDir, outbox: store, apply, config, installed: (await modNow())?.installed ?? null, now: clock(), newId: () => randomBytes(8).toString('hex'), event, isPushed, wakes: wakeFacts(), landingNow: () => waitPart('lock', () => runningLanding({ dir: join(HERE, 'data'), now: clock() })), landingsOf: () => landedLines({ dir: join(HERE, 'data') }), freshen })
      }
      let done
      try {
        done = await decideBy(why)
      } catch (error) {
        if (error?.isKeptFacts !== true) throw error
        console.log(`Hand-over: ${chat}'s decision from the kept state failed (${error.message}); decided after a whole read.`)
        done = await decideBy('kept failed')
      }
      if (done === null) return null
      // B1703: a take-back that failed at a turn's end fails no call: nothing was given, and the next pass takes the step back.
      if (typeof done.failed === 'string') console.log(`Hand-over: ${done.failed}; the next pass tries again.`)
      if (done.envelope !== null || done.decision.takeBack !== null || done.decision.give !== null || done.decision.net !== null || typeof done.failed === 'string') {
        work.reset?.()
        readState.reset()
      }
      return done
    }))
  }
  /**
   * Clear after each step: a session the state shows under no name may be a chat that went on under a new id a moment
   * ago (its card moved): the state is read anew once before the bridge refuses it.
   */
  const freshFor = new Map()
  /** 2026-10-28: the same for the whoami call, kept apart: a session's whoami never uses up the read its first take needs. */
  const freshWho = new Map()
  /** B978: since when a session's whoami finds it under no name (its reads anew slow down after FRESH_MS). */
  const whoMissSince = new Map()
  /** B847: when a word to archive a replaced chat last went, by the chat's app id, and why it went (for board.log). */
  const archiveGiven = new Map()
  const archiveWhy = new Map()
  // B767: the last new worker that failed (`{ at, why }`), for the setup check (the claims are above, with the wake record).
  let spawnFail = null
  // B768: when the last lookup of the limits was given to a hand.
  let usageGivenAt = -Infinity
  // Signals change 4, B908 (2026-11-02): the wake's minute (in place of 4a's openCheck and openAsleep). On the board that
  // owns the loops: 1. the verdicts by the clock (src/wake.mjs `pass`: a wake sent 2 minutes ago without the chat's own
  // report failed) and the board-wide spell's (a hand that may send claimed after its launch); 2. on Windows, ONE launch per
  // check: the board-wide spell first (nobody runs, no sender claims: the main chat first, `chatToOpen`), and while its
  // launch is pending nothing else; else the first chat that needs a wake whose next path is the launch (decision 8: never
  // first while a sender claims). The claim comes before the await of the launch; board.log says "launched", never
  // "started": a launch is no verdict.
  let isOpening = false
  /** Change 4: one board.log line per verdict, with what was tried. */
  /** P2.1: the verdict's line in data/wake-outcomes.jsonl, on the board that delivers only. */
  const noteOutcome = (chat, attempt) => {
    const line = wakeOutcomeOf(wakes, chat, attempt)
    if (line === null || wakesSave === null) return
    appendFile(OUTCOMES_FILE, `${JSON.stringify(line)}\n`).catch(error => loops.failed('wake-outcomes', error))
  }
  const sayVerdict = (chat, attempt) => {
    noteOutcome(chat, attempt)
    const who = chat === BOARD_KEY ? 'the board-wide wake (nobody ran)' : chat
    if (attempt.verdict === 'woke') console.log(`Wake: ${who} woke at ${timeOf(attempt.verdictAt)} (its own report after the ${attempt.path} of ${timeOf(attempt.at)}${attempt.path === 'message' ? ` by ${attempt.by}` : ''}).`)
    else console.log(`Wake: could not wake ${who} at ${timeOf(attempt.verdictAt)}: ${triedWords([attempt], timeOf).join('; ')}.`)
  }
  const wakesChanged = () => {
    // B1718: the save's timer is armed outside any call (its file calls are no call's own).
    outsideCall(() => wakesSave?.changed())
    readState.reset()
  }
  /** Change 4: the resume list while the person resumes (pause.mjs `pauseAnswer`), for the needs of case B.2. */
  const resumeListOf = async state => {
    if (workDir === null || state?.pause?.state !== 'resuming') return []
    const read = await readStore(workDir)
    const pause = read?.pause ?? null
    if (pause?.state !== 'resuming') return []
    return pauseAnswer({ pause, items: read.items, lanes: shownChats(state), prefix: state.chatPrefix ?? '', chat: state.restart?.main ?? '', role: 'main', assets: Array.isArray(state.assets) ? state.assets : [] }).resumeList
  }
  /**
   * Change 4: one launch, claimed in the wake record before the await; `key` the record's chat (BOARD_KEY for the board-wide
   * spell). T22: `again` the person's Send again (wake.mjs `personAgain`, outside the cap of one try per path).
   */
  const launchFor = async ({ target, key, spell, now, again = false }) => {
    const jobId = `launch:${now}:${key}`
    const runBefore = key === BOARD_KEY ? null : reports?.get(key)?.run ?? null
    const attempt = again ? personAgain(wakes, { chat: key, spell, path: 'launch', by: 'board', jobId, now, runBefore })
      : claimWake(wakes, { chat: key, spell, path: 'launch', by: 'board', jobId, now, runBefore, paths: ['launch'] })
    if (attempt === false) return false
    wakesChanged()
    isOpening = true
    try {
      // B1304 (chat 1's review, minor): a board copy under test records its launches in this file instead of starting the real program.
      const stub = process.env.WORKER_BOARD_OPEN_STUB ?? ''
      const done = stub !== '' ? await appendFile(stub, `${JSON.stringify({ chat: target.chat, session: target.session, at: now })}
`).then(() => ({ launched: true, ok: true, why: null }))
        : await openChat({ exe: await findClaude(), session: target.session, cwd: resolve(HERE, chatHomeOf(config)) })
      if (!done.launched) {
        // Nothing was launched: no try spent (the ⚙ row says why).
        wakeGivenBack(wakes, key, jobId)
        if (openBlocked !== done.why) console.log(`Wake: the board cannot launch a chat: ${done.why}.`)
        openBlocked = done.why
        return false
      }
      openBlocked = null
      if (done.ok) wakeSent(wakes, key, jobId, clock())
      else noteOutcome(key, wakeFailedToSend(wakes, key, jobId, done.why, clock()))
      console.log(`Wake: launched ${target.chat} (${target.session}) at ${timeOf(now)}${key === BOARD_KEY ? ' (nobody ran)' : ''}${done.ok ? '; the verdict waits for its own report' : `: ${done.why}`}.`)
      return true
    } finally {
      isOpening = false
      wakesChanged()
    }
  }
  /** G1: re-open the spells of the lanes that do not run whose failure the app's return may have mended; true when one was. */
  const reopenWakes = state => {
    if (state === null || state === undefined) return false
    const lanes = reopenLanesOf(boardLanes(state), canLaunchNow())
    const opened = wakeReopen(wakes, lanes, clock())
    for (const chat of opened) console.log(`Wake: ${chat} is tried again: its chat is listed and the app is back (a report with a new run).`)
    if (opened.length > 0) wakesChanged()
    return opened.length > 0
  }
  /** F17: the record's attempt of a carry word (its job id is the word's id), or null. */
  const carriedAttemptOf = word => (wakes.wakes.get(word.about) ?? []).flatMap(entry => entry.attempts).findLast(one => one.jobId === word.id) ?? null
  /** F17, chat 1's re-check 1: whether the main chat covers Resume all's list itself: it runs, or its own wake is on its way. */
  const mainCoversOf = state => {
    const main = boardLanes(state).find(lane => lane.name === state.restart?.main && lane.isLeftover !== true) ?? null
    if (main === null) return false
    if (main.isRunning === true) return true
    const spell = spellOf(main)
    return spell !== null && isWakeOnItsWay(wakes, main.name, spell)
  }
  /** F17, chat 1's re-check 1: the needs a carry word or a launch may take now (a resume-list need waits while the main chat covers it). */
  const wakeNeedsNow = (state, needs, now) => {
    const mainCovers = mainCoversOf(state)
    return needs.filter(need => !mainCoversResume(need, { pause: state.pause, now, mainCovers }))
  }
  /** F17: the chats that may carry a wake: the board's lanes but the helper and the Product owner (as say.mjs `wakerOrder`). */
  const carriersOf = state => boardLanes(state).filter(lane => lane.name !== state.advisorHelper?.name && lane.name !== state.productOwner?.name)
  /**
   * F17 (src/wakeCarry.mjs `carryCloses`): the carry words whose purpose ended are closed, each against its state at that moment (review 21:
   * a waiting one with `close`, a taken one with `closeTaken`); a carrier that can no longer carry gives its attempt back only when its
   * waiting word's close applied. True when one closed.
   */
  const applyCarryCloses = async (state, now, { handSends = false } = {}) => {
    let changed = false
    const paused = carryPaused(state.pause)
    for (const close of carryCloses({ outbox: store.outbox(), lanes: boardLanes(state), attemptOf: carriedAttemptOf, now, paused, handSends, handTakes: word => handMayTakeOver(wakes, word.about, word.id), courierGone: !courierAlive(lastCourierAt, now) })) {
      const word = store.outbox().find(one => one.id === close.id)
      if (word === undefined) continue
      // Verifier 8: the word's state before the close; a give-back only through a close of a word that still waits (a take in between
      // made it its carrier's: then nothing is closed).
      const was = word.state
      const way = closeWay(close, was)
      if (way === null) continue
      const extra = close.state === 'delivered' ? { deliveredAt: now } : {}
      const applied = way === 'close' ? await store.close(word.id, close.state, close.why, now, extra)
        : way === 'update' ? await store.update(word.id, { state: 'delivered', why: close.why, closedAt: now, ...extra })
          : (await store.closeTaken([{ id: word.id, state: close.state, why: close.why }], now)) > 0
      if (!applied) continue
      if (close.giveBack && way === 'close') wakeGivenBack(wakes, word.about, word.id)
      changed = true
    }
    return changed
  }
  /**
   * F17 review 1, 2: a carrier's turn on the carry word it took began (its report busy on the word, or on a turn begun after the take):
   * only then is the wake sent (the minutes of its verdict count from now); a word that carries a start or wake word closes that word.
   */
  const carryBegunBy = async chat => {
    const report = reports?.get(chat) ?? null
    let changed = false
    for (const word of store.outbox().filter(one => isCarryWord(one) && one.state === 'taken' && one.to === chat && one.takenBy !== COURIER)) {
      if (!carryTurnBegan(word, report)) continue
      if (typeof word.of === 'string') {
        if (await store.close(word.of, 'delivered', `carried by ${chat}'s turn`, clock(), { deliveredAt: clock() })) readState.reset()
      } else if (wakeSent(wakes, word.about, word.id, clock()) !== null) changed = true
    }
    if (changed) wakesChanged()
  }
  /**
   * F17: first the carry words whose purpose ended are closed; then, while the app refuses the hands' sends and the person does not
   * pause, every chat that needs a wake whose next path is the message gets ONE word, to a free chat's model or the courier (only while
   * it calls), claimed in the record in the same tick as the word is made; and every waiting start or wake word (review 8) gets one word
   * too. The refusal (`{ since }`) or null.
   */
  const carryPass = async (state, now) => {
    let changed = await applyCarryCloses(state, now)
    // B1279: a hand's send the attempts prove is kept as the record's own fact before the attempts are pruned.
    if (keepHandWent(wakes)) changed = true
    const refused = sendsRefusedOf(wakes, store.outbox())
    // Verifier 7, 11: the refusal the record's attempts or the outbox show becomes the record's own fact, so pruned spells never lift it.
    if (refused !== null && noteSendRefused(wakes, refused.since)) changed = true
    // B1271 (X203): every hand that claims now is one the app refused: the message goes as carry words too (never written as the board's
    // refusal: a hand that may send claims again, and its next pass sends by code). F59: no hand at all while the courier calls: the same
    // (`noHands`), so each wake due gets ONE courier word at once; the claim in the record keeps a hand that comes back off it.
    const carrying = refused ?? carryingNow(now)
    // F17 check 3: also while Resume all runs (its list is a need): held only while the person pauses.
    if (carrying !== null && !isHolding(state.pause)) {
      const outbox = store.outbox().filter(message => !isLate(message, now, keep))
      const carriers = carriersOf(state)
      const main = state.restart?.main ?? null
      const alive = courierAlive(lastCourierAt, now)
      const newId = () => randomBytes(8).toString('hex')
      const needs = wakeNeedsNow(state, wakeNeeds(state, outbox, { resumeList: await resumeListOf(state), canLaunch: canLaunchNow() }), now)
      // Claimed in the record before any await (`carryPlan`): a hand or a second pass in between finds the claim.
      const words = carryPlan(wakes, { needs, lanes: carriers, main, now, newId, runOf: chat => reports?.get(chat)?.run ?? null, outbox: store.outbox(), courierAlive: alive })
      // Review 8: a start or wake word no hand may send now (the reconciler's start of a free worker, B577's wake of a stopped chat): one
      // word for a model that types the hands' line into that chat; the word itself waits until its carrier's turn began.
      const open = carriedChats([...store.outbox(), ...words], { ofWords: true })
      // F59 review 3: never a word in doubt (B891: a hand's call that gave no answer may have sent it; `isCarriedWord`).
      for (const message of outbox.filter(one => isCarriedWord(one, now))) {
        // Checked per word (the list is made once): two start or wake words of one chat in one pass get ONE carry word.
        if (open.has(message.about)) continue
        const lane = boardLanes(state).find(one => one.name === message.about && one.isLeftover !== true)
        const ids = wakeIdsOf(lane)
        if (lane === undefined || ids.why !== null || !isHandAppId(ids.appSession)) continue
        const spell = spellOf(lane)
        if (spell !== null && isWakeOnItsWay(wakes, lane.name, spell)) continue
        const carrier = carrierOf(carriers, { target: lane.name, main, now, outbox: store.outbox() })
        if (carrier === null && !alive) continue
        words.push(carryWord({ id: newId(), at: now, need: { chat: lane.name, spell: null, appSession: ids.appSession, text: HAND_LINE }, carrier: carrier?.name ?? null, of: message.id }))
        open.add(lane.name)
      }
      if (words.length > 0) {
        changed = true
        // B1668: kept: their attempts stand in the wake record by then, one for each spell.
        await store.sayKept(words)
      }
      for (const word of words) console.log(`Wake: ${carrying.noHands === true ? 'no chat\'s hands run' : 'the app refuses the hands\' sends'}: the message to ${word.about} goes through ${carrierWords(word.to)} at ${timeOf(now)}.`)
    } else if (carrying === null && !isHolding(state.pause)) {
      // B1279 (X205): the hands may send, but a hand's send went and brought no report: ONE carry word for that spell before the launch.
      const outbox = store.outbox().filter(message => !isLate(message, now, keep))
      const needs = wakeNeedsNow(state, wakeNeeds(state, outbox, { resumeList: await resumeListOf(state), canLaunch: canLaunchNow() }), now)
        .filter(need => carryAfterSilent(wakes, need))
      if (needs.length > 0) {
        const words = carryPlan(wakes, { needs, lanes: carriersOf(state), main: state.restart?.main ?? null, now, newId: () => randomBytes(8).toString('hex'), runOf: chat => reports?.get(chat)?.run ?? null, outbox: store.outbox(), courierAlive: courierAlive(lastCourierAt, now) })
        if (words.length > 0) {
          changed = true
          await store.sayKept(words)
        }
        for (const word of words) console.log(`Wake: the hand's message to ${word.about} brought no report: it goes again through ${carrierWords(word.to)} at ${timeOf(now)}.`)
      }
    }
    if (changed) wakesChanged()
    return carrying
  }
  /**
   * B1611: whether this board process wakes chats at all, and whether it made its first wake pass that counts: a board
   * started during Resume all ends the resume for "every chat has started" only after it (pause.mjs `resumeEnds`). A pass
   * counts once it ran to its end, with nothing paused, on a state read past the transcripts' reading (`isWakeLook`).
   */
  const wakesChats = !isDemo && bridgeKey !== null && !isShowOnly
  let wakeLooked = false
  const wakePass = async (given = null) => {
    if (isClosing || isOpening || bridgeKey === null || isShowOnly) return
    if (!(await ownsLoops())) return
    const looked = await wakeLook(given)
    if (isWakeLook(looked, { startedAt, unknownAfterMs: unknownAfterMs() })) wakeLooked = true
  }
  /** F115: the verdict window (the real one unless a board copy under test shortens it; wake.mjs `verdictMsOf`). */
  const wakeVerdictMs = verdictMsOf(process.env.WORKER_BOARD_WAKE_VERDICT_MS)
  /** One wake pass, on the state it answers. */
  const wakeLook = async given => {
    const now = clock()
    let changed = false
    for (const { chat, attempt } of wakeVerdicts(wakes, now, { verdictMs: wakeVerdictMs })) {
      sayVerdict(chat, attempt)
      changed = true
    }
    const board = wakeHeardClaim(wakes, newestSender(codeClaims), now)
    if (board !== null) {
      sayVerdict(BOARD_KEY, board)
      changed = true
    }
    const state = given ?? readState.last() ?? await readState()
    // Life came, or a new sleep began: a new spell entry for a chat the record knows.
    for (const lane of boardLanes(state)) {
      const spell = spellOf(lane)
      if (spell !== null && wakes.wakes.has(lane.name) && newSpell(wakes, lane.name, spell, now, { move: true })) changed = true
    }
    if (reopenWakes(state)) changed = true
    if (changed) wakesChanged()
    // F17: while the app refuses the hands' sends, a wake's message goes as one word for an awake chat's model (or the courier's).
    const refused = await carryPass(state, now)
    if (!canOpen || isHolding(state.pause)) return state
    // The review of 2026-11-02 (4a): a launch the board could not make waits until its program and folder pass again.
    if (openBlocked !== null) {
      if (isProgram(await findClaude()) && isFolder(resolve(HERE, chatHomeOf(config)))) openBlocked = null
      else return state
    }
    const outbox = store.outbox().filter(message => !isLate(message, now, keep))
    const gone = handsGone({ claims: codeClaims, now, startedAt, calls: seen?.shown ?? {} })
    const nobody = gone ? nobodyRunsSpell(state, outbox) : null
    const needs = wakeNeedsNow(state, wakeNeeds(state, outbox, { resumeList: await resumeListOf(state), canLaunch: canLaunchNow() }), now)
    // One launch per check (src/wake.mjs `launchPlan`): the next waits for the next minute's look.
    // F17: a carried message is a sender too (a model's turn, or the courier): the launch waits for its verdict, as for a hand's.
    // Review 7, 18: while refused, the message way has a sender only through a free carrier or a courier that calls; else the launch goes at once.
    // B1271: a refused hand alone is no sender (`handsNow`); while every claiming hand is refused the carry branch below decides.
    // F59 (point 2, 5): while no hand runs and the courier calls (`refused` is the carry pass's `noHands`), the courier is the sender: no
    // board-wide launch, and a chat's own launch only once its courier word failed (untaken in COURIER_WAIT_MS, or no report after it).
    // Review 2: and from the hands' window to NO_HANDS_MS (`sendersNow`), the launch waits for a hand that may be back.
    const senders = refused === null ? sendersNow(now) : courierAlive(lastCourierAt, now) || (CARRY_BY_MODEL && carriersOf(state).some(lane => canCarry(lane, null, now, store.outbox())))
    const plan = launchPlan(wakes, { needs, nobody: senders ? null : nobodyRunsSpell(state, outbox), senderClaims: senders, target: chatToOpen(state, outbox) })
    if (plan !== null) await launchFor({ target: { chat: plan.chat, session: plan.session }, key: plan.key, spell: plan.spell, now })
    return state
  }
  // The start-up check (2026-11-05, src/startupCheck.mjs and startupCheckRun.mjs): one moment where the board re-reads reality
  // (the app's chat folders of every account, the lanes' processes, the wake record, the outbox's bans, the open wake incidents),
  // mends what it can and tells the rest in one line (`state.check`, `data/check.json`). At the board's start, on the Overview's
  // button, and when a new run id shows that a session started.
  const CHECK_FILE = join(HERE, 'data', 'check.json')
  checker = isDemo || isShowOnly || bridgeKey === null || workDir === null ? null : createChecker({
    clock,
    readSources: async () => {
      const state = await readState()
      const prefix = state.chatPrefix ?? ''
      const reportsNow = reports === null ? {} : Object.fromEntries(reports)
      const outbox = store.outbox()
      const lanes = boardLanes(state).map(lane => checkLaneOf(lane, reportsNow[lane.name], canLaunchNow()))
      const stored = await readStore(workDir)
      const incidents = [...stored.items.values()].filter(item => item.head.get('Kind') === 'incident')
        .map(item => ({ id: item.head.get('Id'), key: item.head.get('Key'), source: item.head.get('Source'), subject: item.head.get('Subject'), state: item.head.get('State'), since: item.head.get('Since') }))
      return {
        lanes, reports: reportsNow, wakes, pause: state.pause ?? null, account: state.account ?? null, ready: (state.readyList?.ready ?? []).map(one => one.id),
        envelopes: Object.fromEntries(lanes.map(lane => [lane.name, envelopesOf(outbox, lane.name, prefix)])), incidents,
        // MUST 2: the open asks routed to the person, with the state of the step each is about.
        asks: asksOf(stored.items),
      }
    },
    readFolders: () => readAccountFolders(config.appSessions, { keep: appChatsKeptOf(config) }),
    writers: {
      wakes,
      saveWakes: async () => wakesChanged(),
      // The outbox's whole outcome object (store.update merges one level): a partial one would wipe its why.
      liftBan: async (drop, now) => {
        const envelope = store.outbox().find(one => one.id === drop.envelope)
        if (envelope?.outcome === undefined || envelope.outcome === null) return false
        await store.update(envelope.id, { outcome: { ...envelope.outcome, set: true, liftedBy: 'check', liftedAt: now } })
        readState.reset()
        return true
      },
      closeIncidents: async list => {
        const done = await workAction({ action: 'incident-gone', gone: list.map(one => ({ id: one.id, why: one.why })) }, 'server')
        return done.ok ? done.result.gone : []
      },
      // MUST 2: the work API's `asks-withdrawn` (the board's own role; it checks each ask against its step again).
      withdrawAsks: async list => {
        const done = await workAction({ action: 'asks-withdrawn', withdraw: list.map(one => ({ id: one.id })) }, 'server')
        return done.ok ? done.result.withdrawn : []
      },
      writeCheck: async result => writeAtomic(CHECK_FILE, `${JSON.stringify(result)}\n`),
    },
    // A wake that was re-opened is sent in the same minute, not the next.
    afterApply: async () => { await wakePass() },
    onChange: () => readState.reset(),
    log: text => console.log(text),
  })
  /** The ⚙ panel's row of the wake (src/wake.mjs `rowOf`). */
  const wakeRowNow = () => wakeRow(wakes, {
    blocked: !canOpen ? (isShowOnly ? 'only the board that delivers launches a chat' : 'only on Windows can the board launch a chat') : openBlocked,
    timeOf,
  })
  /** T5.2 A6b: the chat home's rules files against their copies with the data (src/homeFiles.mjs); read at most every 30 seconds. [] with `data` unset. */
  let homeRead = { at: -Infinity, files: [] }
  const homeFilesShown = async () => {
    if (isDemo || isShowOnly || dataOf(config) === null) return []
    if (clock() - homeRead.at < 30_000) return homeRead.files
    homeRead = { at: clock(), files: (await loops.run('home-files', () => homeFilesNow(config))) ?? [] }
    return homeRead.files
  }
  /** B767: the setup check as the page shows it; the files are read at most every 30 seconds. */
  let codeRead = { at: -Infinity, max: null, read: null }
  /**
   * The setup check's reading of this PC (allow rules, stored tasks and their times), read again when 30 s old, the worker
   * limit changed, `fresh`, or (B1586) a worker number `upTo` above what the last read covered is asked for.
   */
  const codeReadNow = async (fresh = false, upTo = 0) => {
    const want = Math.max(upTo, config.maxWorkers ?? 0)
    if (fresh || clock() - codeRead.at >= 30_000 || codeRead.max !== config.maxWorkers || (codeRead.upTo ?? 0) < want) codeRead = { at: clock(), max: config.maxWorkers, upTo: want, read: await readCodeJobs({ project: resolve(HERE, chatHomeOf(config)), folder: routineFolderOf(config), maxWorkers: config.maxWorkers, upTo: want }) }
    return codeRead.read
  }
  // B1586 (chat 1's review 1): the stored task ids a hand found missing on its login, each with its SKILL.md's time then, kept
  // with the project: the task folders hold every login's routines, so only a hand's "not found" tells this login has none.
  // Such an id is sent no more until its file changes (hands.mjs `usableTasks`). Chat 1's re-review 1: per account (the
  // board's, `account.now().board`, at hand-out time), as each login has its own task list: `{ <account>: { <id>: <time> } }`.
  // `spawnTasks` each spawn job's ids, worker number and account.
  const NOT_FOUND_FILE = isDemo || config.project === '' ? null : localFile(config, 'spawn-not-found.json')
  let notFoundTasks = null
  const loginNow = () => { try { return account?.now()?.board ?? 'unknown' } catch { return 'unknown' } }
  // Chat 1's third check: the first load is one promise every caller awaits (single flight), so a second caller right after a
  // board start never gets an empty map while the first still reads the file.
  let notFoundLoading = null
  const notFoundNow = async (login = loginNow()) => {
    notFoundLoading ??= (async () => {
      const text = NOT_FOUND_FILE === null ? '' : (await readHead(NOT_FOUND_FILE, 16 * 1024).catch(error => { if (error?.code !== 'ENOENT') loops.failed('spawn-not-found', error); return null }))?.text ?? ''
      notFoundTasks = notFoundOf(text)
    })()
    await notFoundLoading
    notFoundTasks[login] ??= {}
    return notFoundTasks[login]
  }
  const spawnTasks = new Map()
  const codeJobsNow = async (prefix = '', owner = null) => {
    if (isDemo || config.project === '') return null
    // T12: one routine per worker slot up to `maxWorkers`, so a changed limit is read again at once.
    const folder = routineFolderOf(config)
    const read = await codeReadNow()
    // B1586 (chat 1's re-review 2): the stored tasks as a spawn sees them, the ones a hand found missing on this login left out,
    // so the row and its line name the routines the spawn's why points to.
    const tasks = usableTasks(read.tasks, read.times, await notFoundNow())
    // The Product owner (2026-10-31): once the list names one, its own routine is checked and made the same way.
    const view = codeJobsView({ claims: codeClaims, ...read, tasks, folder, maxWorkers: config.maxWorkers, spawnFail, now: clock(), owner: typeof owner === 'string' && owner !== '' })
    // T13 part 4: and the board's own opening of a chat when none runs.
    return { ...view, rows: [...view.rows, wakeRowNow()], canAllow: !isShowOnly, taskLine: view.needsTask ? taskWords({ folder, prefix, board: HERE, slots: view.missingRoutines, owner }) : null }
  }
  /**
   * B1502: the calls taken by their card chain (`movedCall`), by their body. Such a call is answered from the kept state, which
   * still shows the chat's old session: once its answer is made, while the kept state still lacks the session, `counted` starts
   * a read in the background (`revalidate`, loop `state-revalidate`) whose answer replaces the kept state when it lands: the new
   * session shows and the old one is refused again. When a read is already under way it starts none; should that read have begun
   * before the card moved, it lands without the session, and the chat's next moved call starts the read again (it heals itself:
   * meanwhile the card chain serves the new session). Never a reset (chat 1's second review): every call of the new session (its
   * report, its take ping, the typed clear stage) is a moved one, and a reset would make its next `work next` wait for a whole read.
   */
  const movedBodies = new WeakSet()
  const movedCall = async (body, state) => {
    const claude = chatFile(config)
    if (claude === '' || !await movedHere(body, state, id => readMove(claude, id))) return false
    movedBodies.add(body)
    return true
  }
  const checkFresh = async body => {
    // B736 (X73, X87: no chat's report was kept from 21:12 to 21:21 while each waited for a whole read of the board): a
    // chat the board knows is checked against the state it has, however busy it is; only one it does not know waits.
    const state = readState.last() ?? await readState()
    const checked = checkTake(body, state)
    if (checked.ok || checked.status !== 409 || !isUnknownSession(body, state)) return { checked, state }
    // B1502 (X93: a worker's first call after its clear waited 1.3 to 11.2 s here for a whole read): the chat's card chain,
    // followed from the session the kept state shows it under, ends at the asking session: the same chat after its clear,
    // checked against the kept state with no read anew. Anything else (another end, no card, a loop, too long) reads anew below.
    if (await movedCall(body, state)) return { checked: { ok: true, chat: body.chat.trim() }, state, moved: true }
    // Once in a while per session: a chat the board never shows asks every few seconds, and is not read anew each time.
    const session = String(body.session)
    if (clock() - (freshFor.get(session) ?? -Infinity) < FRESH_MS) return { checked, state }
    freshFor.set(session, clock())
    for (const [one, at] of freshFor) if (clock() - at >= FRESH_MS) freshFor.delete(one)
    readState.reset()
    const fresh = await readState()
    return { checked: checkTake(body, fresh), state: fresh }
  }
  /**
   * Rule 15 (2026-11-09): a side chat of the app (no chat of the list: the board shows no lane for its session) may give the
   * person's words, and only those: the one call the bridge takes from a chat it does not show (the work API gives it the role
   * `side` when it is called `as: 'side'`, which may do nothing else). Its name is the title its mod sends; it counts as no refused
   * call. Only a session the board does not know under a name no shown chat has (bridge.mjs `sideWordsOf`).
   */
  const checkedOrSide = (fresh, asked, body) => (sideWordsOf(fresh.checked, asked, body, fresh.state) ? { ok: true, chat: body.chat.trim().slice(0, 80), isSide: true } : fresh.checked)
  /** B297: one call of a chat's work tool, made once (B412: `requests` gives a repeat of it the same answer). */
  const toldFields = new Set()
  const bridgeWorkOnce = async (body, checked, trace = null) => {
    // T8.5: the version its mod said with this very call (noteMod keeps it before the call is answered).
    // B421: a field the board's table does not know (a mod newer or older than the board: chats keep their mod until their process
    // restarts) is never a refusal: it is left out of the call and said once on the console.
    const unknown = unknownFields(body)
    if (unknown.length > 0) {
      for (const key of unknown) {
        if (toldFields.has(key)) continue
        toldFields.add(key)
        console.error(`Work call field "${String(key).slice(0, 40)}" is not in the board's table of actions: ignored (the chat's Workers mod runs another version).`)
      }
      body = Object.fromEntries(Object.entries(body).filter(([key]) => !unknown.includes(key)))
    }
    const mod = modOf.get(checked.chat)?.version ?? null
    const done = await workAction({ ...body, chat: checked.chat }, checked.isSide === true ? 'side' : undefined, trace)
    // The supervisor's Part 2: its chat's health read, incidents and turn's end tell the sweep that runs how it went.
    // B760: by the state the board has, as the check of the call: work health's answer never waits for a whole read.
    if (supervisor !== null && ['health', 'incident', 'turn-ended'].includes(body?.action) && done.ok && laneRole(readState.last() ?? await readState(), checked.chat) === 'supervisor') {
      // Workers mod 0.32.0, point 5: `word`, the outbox id of the word the turn ran on, so the judge word that ended is the named one.
      afterAnswer(() => loops.run('supervisor-heard', () => supervisor.heard({ action: body.action, ok: true, session: typeof body.session === 'string' ? body.session : null, since: body.since ?? null, word: typeof body.word === 'string' ? body.word : null })), 'the supervisor\'s record of a chat\'s action')
    }
    // Partner answers (2026-10-19): the partner's answer wakes the chat that asked, as the person's answer on the page does.
    // And the partner's hand-over of a look that Autopilot keeps for the recap: the worker its blocking ask held goes on (`wake`).
    // board-fast-answer: the wake of the chat the answer frees goes after the answer (the wake path itself is unchanged).
    // B1726: its name: the action and, when the call names one, the item's id.
    const itemId = /^[BQGIX]\d+$/.test(body?.id ?? '') ? ` of ${body.id}` : ''
    if (WAKES_AFTER.has(body?.action)) afterAnswer(() => loops.run('wake-after-answer', () => sendWakes(done)), `the wake after ${body.action}${itemId}`)
    // T8.5: a worker on the sequence: its turn end is the trigger. The board decides once and answers the envelope (or, while
    // its set is on its way, that it comes with a take); the mod clears only when an envelope says so. No pull line.
    if (body?.action === 'turn-ended' && done.ok && await sequenceLane(checked.chat, mod) !== null) {
      const since = Number(body.since)
      const decided = await decideFor(checked.chat, mod, { kind: 'turn-ended', since }, trace, typeof body?.session === 'string' ? body.session : null)
      trace?.mark('decide')
      // Change 4 (B.2): the woken chat's first turn end was seen, right after the decision that read it.
      if (wakeTurnEnded(wakes, checked.chat, clock())) wakesChanged()
      if (decided !== null) {
        const envelope = await handOut(store, checked.chat, clock(), keep, { holdClear: inFirstTurn(wakes, checked.chat, reports?.get(checked.chat) ?? null), waiveLine: step => wakeCarriedTake(wakes, checked.chat, step) })
        trace?.mark('handout')
        if (envelope !== null) readState.reset()
        const { pull: _pull, ...rest } = done.result
        const waits = envelope === null && decided.envelope !== null && typeof decided.envelope.waitsFor === 'string' ? 'set' : null
        return { ok: true, result: { ...rest, handover: { state: decided.decision.state, why: decided.decision.why, step: decided.decision.step, envelope, waits } } }
      }
    }
    // B300: the main chat's pull at the end of its turn (with its turn-ended, or alone): its line goes into the outbox
    // once per step, chat and queueing (as the reconciler's delivery), and the mod takes it at once. Nothing for a chat
    // that is held by the limit or busy, as the board reads it anew now, or when the line went before. T8.5 step 6: never
    // for a worker: its line comes only in its hand-over's envelope (a worker not on the sequence is handed nothing).
    if (body?.action === 'turn-ended' && done.ok && wakeTurnEnded(wakes, checked.chat, clock())) wakesChanged()
    const pulled = !done.ok ? null : body?.action === 'pull' ? done.result : done.result.pull ?? null
    if (pulled === null || (pulled.wake ?? null) === null) return done
    const none = { ...pulled, text: '', wake: null }
    if (workerNames(readState.last() ?? await readState()).has(checked.chat)) return { ok: true, result: body?.action === 'pull' ? none : { ...done.result, pull: none } }
    // board-fast-answer (chat 1's review): the main chat's line goes into the outbox after the answer (`pullFor`, with the state read
    // anew then), and the main chat takes it at its next take, within about 5 s; the answer carries no text and waits for no rebuild.
    afterAnswer(() => loops.run('pull-after-answer', async () => {
      readState.reset()
      const answered = await pullFor({
        dir: workDir, result: pulled, state: await readState(), outbox: store, now: clock(), maxChars: config.maxMessageChars,
        newId: () => randomBytes(8).toString('hex'), keep,
      })
      if (answered.text !== '') readState.reset()
    }), 'the main chat\'s line')
    return { ok: true, result: body?.action === 'pull' ? none : { ...done.result, pull: none } }
  }
  // B142: started anew on the person's click, once the version its folder holds loads. B454: also by the board itself,
  // at a safe moment (src/selfUpdate.mjs).
  const restartNow = async () => {
    if (!canRestart) return { ok: false, status: 409, why: 'This board was started without its keeper: start it once from where it was started.' }
    // One restart per landing (2026-11-21 00:34, B1283's rollback): land.ps1's POST /api/restart and the B454 self-update both fired
    // around one fast-forward, two restarts in a row, and the second new board was not up within the landing's 90 s. While this board
    // leaves, a second ask is refused, whoever asks first (land.ps1 reads the refusal as "it comes back by itself" and waits).
    if (isClosing) return { ok: false, status: 409, why: RESTART_UNDER_WAY }
    // B128: a new start on a broken settings file would stop the board: this one keeps running instead.
    // B467: one Windows holds is not "not there": its own words, and the board keeps running.
    const settings = await readFile(join(HERE, 'config.json'), 'utf8').then(configProblem, error => (error?.code === 'ENOENT' ? 'it is not there' : `it cannot be read (${error?.code ?? error?.message ?? 'unknown'})`))
    if (settings !== null) return { ok: false, status: 409, why: `The settings file config.json is broken: ${settings}. Fix it first; this board keeps running.` }
    // T5.2 P4: the project's settings file too (only with `data` set), which loadConfig refuses as well when it is broken.
    const projectSettings = settingsFileOf(JSON.parse((await readFile(join(HERE, 'config.json'), 'utf8')).replace(/^\uFEFF/, '')) ?? {}, HERE, process.env)
    const projectProblem = projectSettings === null ? null : await readFile(projectSettings, 'utf8').then(configProblem, error => (error?.code === 'ENOENT' ? null : `it cannot be read (${error?.code ?? error?.message ?? 'unknown'})`))
    if (projectProblem !== null) return { ok: false, status: 409, why: `The project's settings file ${basename(projectSettings)} is broken: ${projectProblem}. Fix it first; this board keeps running.` }
    const check = await loads(join(HERE, 'server.mjs'))
    if (!check.ok) return { ok: false, status: 500, why: `The new version does not start: ${check.why}` }
    // B404: the board stops taking work; B1726: it waits, REST_LIMIT_MS at most, for what still runs or is not on file.
    isClosing = true
    leaving = { at: clock(), why: 'new-version' }
    return { ok: true, result: { at: clock() }, after: async () => {
      await restBeforeExit('Restart')
      process.exit(START_ANEW)
    } }
  }
  /** B1726: what a restart or a shutdown still waits for, by name (boardSelf.mjs `waitedWork`). */
  const pendingWork = waitedWork({
    isReconciling: () => reconciling !== null, checks: () => [...runningChecks.keys()], open: restOpen, now: clock,
    keptCount: () => store.keptCount(), writeKept: () => runLater('kept-words', () => store.writeKept()),
  })
  /**
   * B1726: from deciding to leave to the exit: waits for the open work and the page's notice (Gap 2 of the live proof: the
   * page asks every refreshSeconds, so the board answers `leaving` for one refresh and a second at least), then puts on file
   * what the work changed, and writes one line saying what it waited for and cut. `before` is started at once (`restBeforeEnd`).
   * The caller exits right after.
   */
  const restBeforeExit = async (lead, before) => {
    const rest = await restBeforeEnd({
      pending: pendingWork, before, from: leaving.at, notBefore: leavingNoticeMs(config.refreshSeconds), limitMs: REST_LIMIT_MS, now: clock,
      flush: async () => {
        // T13: the last reports are on disk before the new board reads them.
        await reportsSave?.flush()
        // board-fast-answer: the day's work-call figures are on disk before the new board reads them.
        await workCalls.flush()
        await tracer?.flush()
        await wakesSave?.flush()
        // F156: a test's hold keeps the board `leaving` until the test has seen it (nothing on a real board).
        await leaveHold()
      },
    })
    console.log(restLine({ lead, ...rest, cut: namedCut(rest.cut, store.keptTo()) }))
  }
  // Shut down (2026-11-21, src/shutdown.mjs): Pause all first, then the board ends once the pause is safe and no chat's background
  // work runs (isShutdownDue), after SHUTDOWN_WAIT_MS at the latest, or at once for "Shut down now"; its stop sign (`by: 'command'`) holds it down until the person starts it again.
  let shutdownTimer = null
  const shutdownLook = async () => {
    if (shutdown === null || leaving !== null) return
    let pause = null
    try {
      pause = (await readState()).pause ?? null
    } catch {
      // the state could not be read: the wait's end still stops the board
    }
    const reason = shutdownReason({ shutdown, pause, now: clock() })
    if (reason === null) return
    clearInterval(shutdownTimer)
    isClosing = true
    leaving = { at: clock(), why: 'shutdown' }
    console.log(`Shut down: ${SHUTDOWN_REASON_WORDS[reason]}; the board stops and stays down until it is started again (npm run resume, or its icon).`)
    await restBeforeExit('Shut down', () => endAwayAtShutdown({ cpu, keepers: awayKeepers, settle: settleWithin, ms: AWAY_END_MS, log: line => console.log(line) }))
    stopBy = 'command'
    process.exit(0)
  }
  const shutdownNow = async body => {
    if (isDemo) return { ok: false, status: 409, why: 'This is the demo: stop it where it was started.' }
    if (isShowOnly) return { ok: false, status: 409, why: `This board only shows. Shut down the board that delivers: http://${HOST}:${recordingPort}/` }
    if (leaving !== null) return { ok: true, result: shutdownView(shutdown ?? { at: leaving.at, isNow: true }) }
    const state = await readState()
    // Pause all first, unless the chats are paused already: nothing is handed out, woken or reopened from here on.
    if (workDir !== null && state.pause?.state !== 'pausing') {
      const paused = await workAction({ action: 'pause-all' }, 'person')
      if (!paused.ok) return paused
      readState.reset()
    }
    shutdown = { at: shutdown?.at ?? clock(), isNow: body?.now === true || shutdown?.isNow === true }
    if (shutdownTimer === null) shutdownTimer = setInterval(() => void shutdownLook(), 5_000)
    // B1726: after the answer, so the look does not wait for this call itself and say so.
    setImmediate(() => void shutdownLook())
    return { ok: true, result: shutdownView(shutdown) }
  }
  const server = createBoard({
    stateSent: ms => marks.after('json', ms),
    token: pageToken,
    // B319: the demo is no project's.
    project: isDemo ? '' : home ?? '',
    versionLight: () => ({ version: versionOwn(), unread: owedNow() }),
    getState: async () => {
      const { project, ...state } = await readState()
      const design = designState({
        ideas: ideas.all(),
        settings,
        canMake,
        why: whyNoPicture,
        busy: making === null ? null : { idea: making.idea, version: making.version, since: making.since },
        // B754: the board writes the step itself: no main chat is needed.
        canSend: !isDemo && !isShowOnly && workDir !== null,
        whyNot: isDemo ? 'This is the demo: it asks nobody.' : isShowOnly ? `This board only shows. Do this on the board that delivers: http://${HOST}:${recordingPort}/` : 'This board has no work store to write the step into.',
        outbox: sentNow(),
        backlog: state.backlog,
        missing: isDemo ? [] : await missingReferences(),
        typical: typicalSeconds(),
      })
      // B856: the Bugs tab: its limits, the two places and the person's reports so far (the steps it filed).
      const bugsStore = isDemo || config.project === '' ? undefined : await work()
      const bugs = bugsState({ items: bugsStore?.ok === true ? bugsStore.items : undefined, ...bugsCan, game: config.name })
      // B256: whether the Goals part may change the map: only the board that delivers writes it.
      const goalsEdit = { canWrite: writesMap, whyNot: isDemo ? 'This is the demo: it changes no file.' : !writesMap ? `This board only shows. Change the map on the board that delivers: http://${HOST}:${recordingPort}/` : null }
      // B541: chats on an older Workers mod than the one installed: one card first under Needs your attention, with the
      // one way to bring them up to date; gone once every chat that asked lately runs the installed one.
      const oldMods = oldModNeed(isDemo ? demoMods() : await modsNow(), chatsByRole(state), clock(), store.outbox())
      // The supervisor's incident cards follow the work store as its keeper holds it (a change through the board drops that
      // read, a hand edit shows within 30 seconds), the board's chats and the Advisor's name, so a card's state moves with
      // every refresh, not at the supervisor's next check.
      const stored = supervisor === null ? undefined : await work()
      const supervised = supervisor === null ? null : supervisor.view(clock(), {
        items: stored?.ok === true ? stored.items : null,
        lanes: [...(state.chats ?? []), ...(state.advisor ? [state.advisor] : []), ...(state.advisorHelper ? [state.advisorHelper] : [])],
        // Signals change 6: the Supervisor judges the incidents; its chat's name for the cards' words.
        supervisor: state.supervisorChat?.name ?? null,
        flow: stored?.ok === true ? stored.flow : null,
        // Pause truth item 6: while the pause holds, a new step waits for Resume all, not for the Advisor.
        pause: state.pause ?? null,
        // P7: every step's one status (state.mjs `stepStatus`), which a card of a new or refined fix step says.
        statuses: state.stepStatus ?? null,
      })
      // 2026-10-28: the Advisor's "Next for it" ends with the steps the board will ask it to refine next (only the board holds the refine gate).
      const refineGateNow = Array.isArray(state.advisor?.next) ? firstLook(refineKept, state) : null
      const advisor = refineGateNow === null ? state.advisor : { ...state.advisor, next: withRefineQueue(state.advisor.next, refineQueue(state, sentNow(), refineGateNow, clock()), state.advisor.on) }
      // The Product owner (2026-10-31): the talk partner as the page draws it, the Advisor with its whole queue when it is the one.
      const talkPartner = talkPartnerOf({ ...state, advisor })
      // The wait line (T22, the person, 2026-11-02: "the status if its being picked up or not. I want to know whats going on"):
      // the line of every word an action of the person typed in the last 24 h, by its id (src/waitLine.mjs), judged with
      // the supervisor's own view of this moment, so a card's "Not picked up" and rule 8's alarm read one function.
      const { waits, asOf: waitsAsOf } = await waitsNow(state, stored ?? (workDir === null ? undefined : await work()), supervised)
      // Light state (2026-10-31): the finished steps go light to the page (src/state.mjs lightState); `step` gives one whole.
      return lightTimed({ ...state, advisor, talkPartner, waits, waitsAsOf, waitAgain: !isDemo && !isShowOnly && bridgeKey !== null, stuckTalks: stuckTalksOf({ state, outbox: store.outbox(), now: clock() }), forYou: oldMods === null ? state.forYou : [oldMods, ...(state.forYou ?? [])], design, bugs, goalsEdit, cpu: cpu?.view() ?? null, loops: { failing: loops.failing(), line: failingLine(loops.failing(), timeOf), passes: loops.passes(), since: startedAt }, supervisor: supervised ?? (isDemo ? demoSupervisor(clock(), SUPERVISOR_RULES, incidentCards) : null), boardSettings: boardSettingsNow(), obsolete: await obsoleteNow(state), autopilotCleared: await autopilotClearedNow(), version: { ...versionOwn(), ...(await versionNow()), selfUpdate: updateShown },
        // Signals change 1: the board's own clock, its work loop's last run, a restart on its way, and why it was off.
        board: { ...boardView({ now: clock(), startedAt, aliveAt: store.aliveAt?.() ?? null, leaving, waiting: updateShown?.state === 'waiting' ? updateShown : null, lastStop: lastStopOf(store.startedGap ?? null, startedAt) }), unread: owedNow() }, mod: await modNow(),
        // Shut down: the shutdown on its way (`{ at, until, isNow }`), and whether this board can be shut down from the page.
        shutdown: shutdownView(shutdown), canShutdown: !isDemo && !isShowOnly,
        // B320: where the New project button suggests a new project's folder, and whether this board makes one.
        newProject: { parent: home === null ? null : dirname(home), canMake: !isDemo && !isShowOnly, isMaking: makingProject },
        // B767: which of the main chat's routine jobs run by code on this PC, and what is missing.
        codeJobs: await codeJobsNow(state.chatPrefix ?? '', state.ownerName ?? null),
        // T5.2 A6b: the home files that differ from what they should be (the amber line with its two buttons).
        homeFiles: (await homeFilesShown()).filter(one => one.state === 'differs'),
        // B322: what the page needs to open a new project's first chats in the Claude app: the board's folder (their
        // job texts), the project's name and the Advisor's; only the board that delivers opens chats.
        openChats: isDemo || isShowOnly ? null : { board: HERE, name: config.name, advisor: namesPartner(config) ? config.advisor : null } })
    },
    // Light state (2026-10-31): a finished step's full row, from the same state the page's light row came from.
    step: async key => fullStepOf(await readState(), key),
    // B579: a day of Completed by day: its finished steps, the last days with their counts, and its recap. Only the board
    // that runs the loops calls for a recap, never while the person paused all chats or a limit is near.
    askCard: async id => {
      const stored = await work()
      return stored?.ok === true ? askCardOf(stored, id) : null
    },
    recap: async asked => {
      const stored = await work()
      if (stored?.ok !== true) return { ok: false, status: 409, why: 'The work store cannot be read.' }
      const now = clock()
      const today = dayOf(now)
      const day = asked === '' ? today : asked
      if (!isDay(day)) return { ok: false, status: 400, why: 'A day as YYYY-MM-DD.' }
      const state = await readState()
      const steps = doneSteps([...stored.items.values()], { prefix: state.chatPrefix ?? '' })
      const ofDay = stepsOfDay(steps, day)
      const goalTitles = new Map((state.goals?.nodes ?? []).map(node => [node.id, node.title]))
      const isNear = ['fiveHour', 'week'].some(kind => ['warn', 'full'].includes(state.limits?.[kind]?.level))
      const whyNot = isDemo ? 'This is the demo: it calls nobody.'
        : isShowOnly || (LOOP_LOCK !== null && !await ownsLoops()) ? 'Only the board that runs the loops writes recaps.'
          : isHolding(state.pause) ? 'All chats are paused.'
            : isNear ? 'A usage limit is near.' : null
      const { recap: shown, isWriting } = await recaps.view(day, ofDay, { today, goalTitles, whyNot })
      return { ok: true, result: {
        day, today, first: steps.at(-1)?.day ?? today,
        steps: ofDay.map(({ id, title, at, by, goal }) => ({ id, title, at, by, goal, goalTitle: goalTitles.get(goal) ?? null })),
        days: lastDays(steps, today), recap: shown, isWriting, copy: shown === null ? '' : recapText(day, shown.points),
      } }
    },
    // B320: a new project, from the New project button (src/newProject.mjs); one at a time, and only on the board that
    // delivers, so it is made from the version of the board the person works with.
    // B529: a board process that does not run the loops takes no write of its page: its words would wait in an outbox
    // no chat takes from. It names the page of the one that runs them.
    mayWrite: async () => {
      // B1721: a board that could not read its start's files takes no write. B1864: but another process that holds the loops comes
      // first (`loopNo`'s one order): a second board process that owes a file names the holder's page. A board without the lock asks
      // no gate (its owed read is the gate's, run by its loops): its owed files alone decide.
      if (LOOP_LOCK === null) return owedNow().length > 0 ? loopNo('write') : null
      if (await ownsLoops()) return null
      // B1862: another process's words only when it holds the loops; any other no is this board's own (loopNo).
      return loopNo('write')
    },
    newProject: async body => {
      if (isDemo) return { ok: false, status: 409, why: 'This is the demo: it makes no project.' }
      if (isShowOnly) return { ok: false, status: 409, why: `This board only shows. Make the project on the board that delivers: http://${HOST}:${recordingPort}/` }
      if (makingProject) return { ok: false, status: 409, why: 'A project is being made: wait until it is done.' }
      makingProject = true
      try {
        const made = await makeProject({ name: body?.name, folder: body?.folder, prefix: body?.prefix, here: HERE })
        return made.ok ? { ok: true, result: { url: made.url, project: made.project, lines: made.lines, warnings: made.warnings } } : made
      } finally {
        makingProject = false
      }
    },
    // B361: "Approve rebuilds by itself" and the other settings from the settings panel: into config.json, and at once into
    // the settings the board runs on. The demo changes them in memory only. B-max: "Workers at most" goes the same way
    // (`config.maxWorkers`), the next pass of the hand-out reads it.
    settings: body => settingsTurn(async () => {
      const checked = checkSetting(body)
      if (!checked.ok) return checked
      if (historyFrom !== undefined) return { ok: false, status: 409, why: SETTINGS_WHY_NOT }
      if (TEST_SLOTS_KEYS.includes(checked.key) && heavyMode === null) return { ok: false, status: 409, why: TEST_SLOTS_ELSEWHERE }
      if (!isDemo) {
        // T5.2 P4: into the project's board-settings.json when it has one (this PC's keys still into config.json).
        const file = settingFileFor(config, join(HERE, 'config.json'), checked.key)
        const shown = basename(file)
        // B467: only a file that is not there is "not there"; one it cannot read fails the call.
        const text = await readFile(file, 'utf8').catch(absentAs(null))
        if (text === null) return { ok: false, status: 409, why: `The settings file ${shown} is not there.` }
        const changed = settingChanged(text, checked.key, checked.value)
        if (!changed.ok) return changed
        try {
          // B406: beside and in place, tried again while Windows holds the file (a virus scanner).
          await writeAtomic(file, changed.text)
        } catch (error) {
          return { ok: false, status: 500, why: `${shown} not written: ${error instanceof Error ? error.message : 'unknown'}` }
        }
      }
      if (checked.key === 'routingMode') config.routing = parseRoutingPolicy({ ...(config.routing?.policy ?? {}), mode: checked.value })
      // Test-slots: into the queue's mode file at once, so a waiting run reads it at its next look.
      else await settingNow(config, checked.key, checked.value, () => heavyMode.beat())
      readState.reset()
      // Autopilot (2026-10-31): switched on, the open asks are routed at once; switched off, nothing is routed back by itself.
      // 2026-11-02 (the person: "if autopilot is turned on, the outstanding, needing for attentions get reevaluated and possible
      // resolved if autopilot would answer them"): the pass also judges anew what it routed to the person before (`sweep`), then
      // the Advisor is asked for what is obsolete among what still stands for the person (the check `by: 'autopilot'`, in the
      // background: the switch answers at once; a check running already, no partner chat or nothing open is skipped quietly).
      if (checked.key === 'autopilot' && checked.value === true && workDir !== null && !isShowOnly) {
        await loops.run('autopilot', async () => autopilotNow(await readState(), { sweep: true }))
        runLater('autopilot', async () => { await obsoleteStart({ by: 'autopilot' }) })
      }
      return { ok: true, result: boardSettingsNow() }
    }),
    // Spec 2026-11-01, part A: the Settings tab's providers. `verify` runs a provider's check and keeps it; `use` switches a kind
    // to a provider whose kept check is fresh and works (writing config.json like a setting); `key` saves an ElevenLabs key
    // in the user variables of Windows and in this process, then verifies. The key is in no answer, log or error.
    providers: body => settingsTurn(async () => {
      const kind = typeof body?.kind === 'string' ? body.kind : ''
      const name = typeof body?.provider === 'string' ? body.provider : ''
      if (!ASSET_KINDS.includes(kind)) return { ok: false, status: 400, why: `Send a kind: ${ASSET_KINDS.join(', ')}.` }
      if (PROVIDERS[name] === undefined) return { ok: false, status: 400, why: 'Send a provider the board knows.' }
      const verify = async () => {
        const record = await verifyOne(config, kind, name, { ...providerTools(), now: clock() })
        providerChecks.set(checkKey(kind, name), record)
        return { ok: true, result: record }
      }
      if (body.action === 'verify') return verify()
      if (body.action !== 'use' && body.action !== 'key') return { ok: false, status: 400, why: 'Send action "verify", "use" or "key".' }
      if (historyFrom !== undefined) return { ok: false, status: 409, why: SETTINGS_WHY_NOT }
      if (isDemo) return { ok: false, status: 409, why: 'This is the demo: it changes no provider.' }
      if (body.action === 'key') {
        if (PROVIDERS[name].keyVariable !== KEY_VARIABLE) return { ok: false, status: 400, why: `${PROVIDERS[name].card.title} takes no key.` }
        const key = keyChecked(body.key)
        if (!key.ok) return { ok: false, status: 400, why: key.why }
        const saved = await saveKey(key.key)
        if (!saved.ok) return { ok: false, status: 500, why: saved.why }
        return verify()
      }
      const may = mayUseProvider(providerChecks, kind, name, clock())
      if (!may.ok) return { ok: false, status: 409, why: may.why }
      const checked = checkSetting({ key: 'providers', value: { kind, provider: name } })
      if (!checked.ok) return checked
      // T5.2 P4: the providers are the project's: into its board-settings.json when it has one.
      const file = settingFileFor(config, join(HERE, 'config.json'), checked.key)
      const shown = basename(file)
      // B467: only a file that is not there is "not there"; one it cannot read fails the call.
      const text = await readFile(file, 'utf8').catch(absentAs(null))
      if (text === null) return { ok: false, status: 409, why: `The settings file ${shown} is not there.` }
      const changed = settingChanged(text, checked.key, checked.value)
      if (!changed.ok) return changed
      try {
        await writeAtomic(file, changed.text)
      } catch (error) {
        return { ok: false, status: 500, why: `${shown} not written: ${error instanceof Error ? error.message : 'unknown'}` }
      }
      config.providers = readProviders(JSON.parse(changed.text).providers).providers
      await lookAtProviders()
      readState.reset()
      return { ok: true, result: providerCards(config, providerChecks) }
    }),
    providerList: async () => providerCards(config, providerChecks),
    // Part D: the first-run setup. Only a board that records, not the demo, keeps one.
    setupRead: async () => (isDemo || isShowOnly ? { ...SETUP_FINISHED, done: [...SETUP_FINISHED.done] } : readSetup(setupFile)),
    setup: body => settingsTurn(async () => {
      if (historyFrom !== undefined) return { ok: false, status: 409, why: SETTINGS_WHY_NOT }
      if (isDemo || isShowOnly) return { ok: false, status: 409, why: 'This board keeps no setup.' }
      return setupAction(setupFile, body, { config, checks: providerChecks, now: clock() })
    }),
    ...retroActions(),
    // Away part 6: the summary of the last Away, and the person's Seen (null and 409 on a board that keeps none).
    ...awayBackRoutes(demoBack ?? awayBack),
    cpu: async body => (cpu === null ? { ok: false, status: 409, why: 'This board sets no CPU: it is the demo, it shows the history of another board, or it is a test board (WORKER_BOARD_CPU=off).' } : body?.away !== undefined && body?.level !== undefined ? { ok: false, status: 400, why: 'Send level or away, not both.' } : body?.away !== undefined ? cpu.away({ on: body.away, until: body.until, weekStopAt: body.weekStopAt }, body?.who ?? null) : cpu.set(body?.level, body?.who ?? null)),
    // T5.2 A6b: the person's click on a home file's line; the board never writes these by itself.
    homeFile: async body => {
      if (isDemo || isShowOnly || dataOf(config) === null) return { ok: false, status: 409, why: 'This board keeps no home files: its data is in the project folder.' }
      const done = await fixHomeFile(config, { name: body?.name, action: body?.action }).catch(error => ({ ok: false, status: 500, why: `Not written: ${error instanceof Error ? error.message : 'unknown'}` }))
      homeRead = { at: -Infinity, files: [] }
      return done
    },
    // B767: the setup check's Allow: only the tool rules the check finds missing, into the project's own settings.
    codeJobs: async body => {
      if (body?.action !== 'allow') return { ok: false, status: 400, why: 'Allow only.' }
      if (isDemo || isShowOnly || config.project === '') return { ok: false, status: 409, why: 'This board writes no project settings.' }
      codeRead = { at: -Infinity, read: null }
      const read = await readState()
      const view = await codeJobsNow(read.chatPrefix ?? '', read.ownerName ?? null)
      const done = await allowCodeJobs({ project: resolve(HERE, chatHomeOf(config)), tools: view?.missing ?? [] })
      if (!done.ok) return { ok: false, status: 409, why: done.why }
      codeRead = { at: -Infinity, read: null }
      readState.reset()
      return { ok: true, result: { added: done.added } }
    },
    design: body => designTurn(async () => {
      const state = await readState()
      const checked = checkDesign(body, designNow(state))
      if (!checked.ok) return checked
      const now = clock()
      if (checked.action === 'make') {
        // The folders that are there already, also a copy's: a new idea gets one of its own.
        const taken = await readdir(inProject(config.project, ideasFolder(config.pictureRoots[0]))).catch(absentAs([]))
        // B156: a reference the page still names must be there: it may have gone with an idea that was not kept.
        const gone = await Promise.all(checked.references.map(path => stat(inProject(config.project, path)).then(file => !file.isFile(), () => true)))
        if (gone.some(Boolean)) return { ok: false, status: 409, why: 'A reference picture is not there any more: take it away and add it again.' }
        // B156: the references move into the idea's own folder, beside its pictures.
        const place = (paths, folder) => placeReferences(pictureHome(), paths, folder)
        const idea = await ideas.add({ id: `i${randomBytes(6).toString('hex')}`, kind: checked.kind, text: checked.text, references: checked.references, now, taken, place })
        startPicture(idea, idea.versions[0])
        return { ok: true, result: { idea: idea.id } }
      }
      if (checked.action === 'again') {
        const version = await ideas.again(checked.idea, { change: checked.change, from: checked.from, now })
        startPicture(ideas.all().find(idea => idea.id === checked.idea), version)
        return { ok: true, result: { idea: checked.idea, version: version.n } }
      }
      if (checked.action === 'agree') await ideas.agree(checked.idea, checked.version)
      if (checked.action === 'drop') await ideas.drop(checked.idea, now)
      if (checked.action === 'send') {
        // B754 (the person, 2026-10-28: phase out the main chat): the board writes the step itself, as the person,
        // through its own work API: the same lines the main chat wrote, under the activity the idea's kind names. The
        // click answers with the step, or with why there is none; nothing waits on a chat.
        const stored = await readStore(workDir)
        const activity = designActivity(checked.kind, stored?.activities, picturesActivity(stored?.items))
        if (activity === null) return { ok: false, status: 409, why: 'The work store has no activity to put the step under.' }
        const made = await workAction({ action: 'new', title: checked.title, activity, text: checked.lines }, 'person')
        if (!made.ok) return made
        // B368: a step asked without an idea has no idea to mark.
        if (checked.idea !== null) await ideas.send(checked.idea, { at: now, where: checked.where, worker: checked.worker, title: checked.title, message: null, step: made.result.id })
        readState.reset()
        return { ok: true, result: { step: made.result.id } }
      }
      return { ok: true, result: {} }
    }),
    // B856 (the person, 2026-10-31: "make a new tab for bugs"): a report of a bug becomes a step in the person's own words, with
    // the pictures they pasted, filed through the work API as the person: a board bug as a fix (first in line), a game bug as a
    // normal step with no goal. The pictures wait in bugs/_new and move into bugs/<the step's id> once it has one.
    bugs: body => bugsTurn(async () => {
      const done = await fileBug(body, {
        ctx: { ...bugsCan, pictures: config.pictureRoots[0], game: config.name },
        read: () => readStore(workDir), make: call => workAction(call, 'person'), abs: path => inProject(config.project, path), workPrefix: `${wordsPath(config, workFolder(config))}/`,
        files: { stat, mkdir, rename, copyFile, rm },
      })
      if (done.ok || done.status === 500) readState.reset()
      return done
    }),
    bugPicture: async bytes => {
      if (!bugsCan.canSend) return { ok: false, status: 409, why: bugsCan.whyNot }
      const kind = pictureKind(bytes)
      if (kind === null) return { ok: false, status: 415, why: 'That is no PNG, JPEG or WebP picture.' }
      // A name of the board's own choosing: nothing of the sender's reaches the path.
      const path = `${waitingFolder(config.pictureRoots[0])}/${randomBytes(8).toString('hex')}.${kind}`
      const file = inProject(config.project, path)
      await mkdir(dirname(file), { recursive: true })
      await writeAtomic(file, bytes)
      return { ok: true, result: { path } }
    },
    reference: async bytes => {
      if (!canMake) return { ok: false, status: 409, why: whyNoPicture }
      const kind = pictureKind(bytes)
      if (kind === null) return { ok: false, status: 415, why: 'That is no PNG, JPEG or WebP picture.' }
      // A name of the board's own choosing: nothing of the sender's reaches the path.
      const path = `${referencesFolder(config.pictureRoots[0])}/${randomBytes(8).toString('hex')}.${kind}`
      const file = inProject(config.project, path)
      await mkdir(dirname(file), { recursive: true })
      await writeAtomic(file, bytes)
      return { ok: true, result: { path } }
    },
    // B167: a picture pasted into Talk to Main, kept in the project's picture folder (see keepTalkPicture).
    talkPicture: async bytes => {
      if (isDemo) return { ok: false, status: 409, why: 'This is the demo: it keeps no picture.' }
      if (isShowOnly) return { ok: false, status: 409, why: `This board only shows. Send it on the board that delivers: http://${HOST}:${recordingPort}/` }
      if (config.project === '') return { ok: false, status: 409, why: 'This board knows no project folder to keep the picture in.' }
      const kind = pictureKind(bytes)
      if (kind === null) return { ok: false, status: 415, why: 'That is no PNG, JPEG or WebP picture.' }
      const path = await keepTalkPicture(pictureHome(), bytes, kind, clock(), config.pictureRoots[0])
      return path === null ? { ok: false, status: 409, why: 'Too many pictures in this minute: wait a minute.' } : { ok: true, result: { path } }
    },
    // B1668: `isOnce` (the board's own calls, never the page's): the caller never sends this word again, so one that can't be written is kept.
    say: sayNow = async (body, { isOnce = false, clickOf = null } = {}) => {
      // Reactive board, brief P4a: a plain word of the page (the talk's Send, Talk to Main, the re-check) that carries a click id
      // is queued once: the same id again answers the first word and queues no second. Its one line goes to the actions log.
      const click = clickIdOf(body)
      if (click === false) return NOT_A_CLICK
      if (click !== null) {
        return clicks.once(click, async () => {
          const before = await clicks.get(click)
          if (before !== null && typeof before.hash === 'string' && before.hash !== bodyHash(body)) return CLASH
          if (before !== null && typeof before.word === 'string') return { ok: true, message: { id: before.word, again: true } }
          const via = ['talk-send', 'main-talk-send', 'recheck', 'nudge', 'ask-pictures', 'recommend'].includes(body.via) ? body.via : 'say'
          // B1704: a word of this click is on file already (the board ended before the click's record was written): that word
          // is the answer, so the line is never sent twice. Other input under the click was refused above only when its record
          // was there; here the word's own hash says it.
          const sent = store.outbox().find(word => word.click === click)
          if (sent !== undefined) {
            if (typeof sent.inputHash === 'string' && sent.inputHash !== bodyHash(body)) return CLASH
            await clicks.put({ click, via, key: null, route: null, hash: bodyHash(body), at: clock(), word: sent.id })
            return { ok: true, message: { id: sent.id, again: true } }
          }
          // Reactive board, brief P4c: a free message of the person (no command) keeps its kind on its word, so its line is drawn where its button was.
          const done = await sayNow({ ...body, click: undefined, via: undefined, free: FREE_OF_VIA[body.via], freeAbout: typeof body.freeAbout === 'string' ? body.freeAbout.slice(0, 120) : undefined }, { clickOf: { click, hash: bodyHash(body) } })
          if (done.ok && typeof done.message?.id === 'string') {
            await clicks.put({ click, via, key: null, route: null, hash: bodyHash(body), at: clock(), word: done.message.id })
            if (logClick !== null) await logClick({ via, action: 'say', id: null, click })
          }
          return done
        })
      }
      // What is answered here would never arrive: this board has no bridge.
      // Focus 2: a copy with a goal map of its own keeps the words of its brainstorms in its own outbox.
      const isOwnTalk = writesMap && typeof body?.command === 'string' && body.command.startsWith('brainstorm')
      if (isShowOnly && !isOwnTalk) return { ok: false, status: 409, why: `This board only shows. Answer on the board that delivers: http://${HOST}:${recordingPort}/` }
      // The person's "Dismiss" on the restart banner's copied word: kept on that word in the outbox.
      if (body?.command === 'dismiss copied') return dismissCopied(store, body.id, clock())
      // T22: the person's Send again on a word its chat was not woken for: a new attempt through the wake record.
      if (body?.command === 'wake-again') return wakeAgainNow(body)
      // B465: "Out of sync?" runs the board's own list at once (its answer stands on the page). The supervisor's Part 2:
      // "Check now" runs the rules and starts a sweep of the supervisor's chat, or says plainly why none runs (Review
      // Focus 4); the main chat is no longer asked. A worker's menu names that worker as what the check is about.
      const subject = typeof body?.chat === 'string' && body.chat !== 'board' ? body.chat.slice(0, 80) : null
      if (body?.command === 'sync' && supervisor !== null) {
        const before = await readState()
        if (subject !== null && !(before.chats ?? []).some(chat => chat.name === subject && !chat.isLeftover && !chat.isMain)) return { ok: false, status: 409, why: 'That is no worker on the board.' }
        const done = await supervisor.checkNow({ subject })
        readState.reset()
        return { ok: true, message: { command: 'sync', checkedAt: done.run?.at ?? null, sweep: done.sweep } }
      }
      const state = await readState()
      // B754: a ticked step of a created proposal is written by the board itself, as the person, and linked under its
      // goal in the goal map; the main chat is no longer asked.
      if (body?.command === 'goal-step') return goalStepNow(body, state)
      // A yes to the Advisor's recommendation the board carries out itself where it writes the store; a copy that does not
      // sends it to the main chat as before.
      if (body?.command === 'recommend' && body?.answer === 'yes' && !isShowOnly && workDir !== null) return recommendYesNow(body, state)
      const checked = checkSay(body, state, config.maxMessageChars)
      if (!checked.ok) return checked
      // B167: the picture is named to the main chat by where it is, so it has to be there.
      if (typeof checked.message.picture === 'string' && !(await stat(inProject(config.project, checked.message.picture)).then(file => file.isFile(), () => false))) {
        return { ok: false, status: 409, why: 'That picture is not there any more: paste it again.' }
      }
      // B258: so are the pictures of an ask from the goal map, each.
      for (const path of checked.message.pictures ?? []) {
        if (!(await stat(inProject(config.project, path)).then(file => file.isFile(), () => false))) return { ok: false, status: 409, why: 'A picture of the ask is not there any more: paste it again.' }
      }
      // B1274: without a Workers mod the words wait, as for a chat that is not running (the copy-paste mode of B212 is gone).
      // B285: a queue ask for a step that is not refined yet waits on the board until it is (refineGate.mjs).
      // B288: the words of a re-check of the goals name the board's folder and the project's settings. A second ask
      // made before the first was written down (a double click) finds the first in the store and is refused.
      const isRound = message => message.to === checked.message.to && (message.command === 'round' || message.command === 'recheck') && (message.state === 'waiting' || message.state === 'taken')
      if (checked.message.command === 'recheck' && store.outbox().some(isRound)) return { ok: false, status: 409, why: 'A round runs: wait until the Advisor has finished it.' }
      const words = checked.message.command === 'recheck' ? { text: recheckText({ board: HERE, config }) } : {}
      const isFree = (checked.message.command ?? null) === null && (checked.message.ask ?? null) === null && FREE_KINDS.includes(body.free)
      let message = { id: randomBytes(8).toString('hex'), at: clock(), ...checked.message, ...words, ...(isFree ? { free: body.free, ...(typeof body.freeAbout === 'string' && body.freeAbout !== '' ? { freeAbout: body.freeAbout } : {}) } : {}), state: checked.message.held === true ? 'held' : 'waiting' }
      // B110: the approval of a step whose work is merged is the board's own to tick: no chat is woken for it.
      const ticked = await settle(message, state)
      if (ticked !== null) {
        readState.reset()
        return ticked
      }
      // B298: a line to a chat carries an instruction id. B1704: the id is only reserved; the instruction is filed once the word is on file.
      message = await withInstruction(message, body => workAction(body, 'person'))
      // B1704: the word keeps its click and the hash of its input, so a Send again after a stop finds it (no second word).
      if (clickOf !== null) message = { ...message, click: clickOf.click, inputHash: clickOf.hash }
      // B769: Stop task and Remove worker go by code for a worker whose mod can (told at its next tool call), and a
      // remove also for one whose chat does not run (a hand closes it); else the main chat does them, as before.
      // B1619 (chat 1's review, finding 7): every remove word carries the rest the board itself sees the worker in now (hands.mjs `atRest`),
      // never one from the request: a hand then removes a worker already at rest (stopStep), the person's Remove and the leave alike.
      if (message.command === 'remove') {
        const lane = (state.chats ?? []).find(one => one.name === message.about && !one.isLeftover && !one.isMain)
        const rest = lane === undefined ? null : atRest(lane, clock(), unknownAfterMs())
        const { restSince: _, ...rest0 } = message
        message = rest === null ? rest0 : { ...rest0, restSince: rest.since }
      }
      if (message.command === 'stop' || message.command === 'remove') {
        const runs = modOf.get(message.about)
        const isNew = runs !== undefined && clock() - runs.at < 2 * 60_000 && modAtLeast(runs.version, STOP_MOD)
        const isOff = message.command === 'remove' && (state.chats ?? []).some(lane => lane.name === message.about && lane.isRunning === false)
        if (isNew || isOff) message = { ...message, byCode: true }
      }
      await (isOnce ? store.sayKept([message]) : store.say(message))
      // B1704: the word is on file: now its instruction. A failure never fails the send; the look files it again.
      if (typeof message.instruction === 'string') await fileTypedInstructions().catch(error => loops.failed('typed-instructions', error))
      // Sent to a chat that is not running: signals change 4, the wake procedure wakes it (src/wake.mjs), no start word.
      // What was sent shows at once.
      readState.reset()
      return { ok: true, message }
    },
    gameFile: (path, alt) => findGameFile(config, path, alt),
    // B860: the page of the round the person answers, with whether they may send feedback (and why not).
    demo: async path => {
      const state = await readState()
      const found = await findDemo(pictureHome(state.project), shownRoots(config), path, { of: (goal, at) => recapStoreOf(state, goal, at) })
      if (found?.page === undefined) return found
      const whyNot = await demoFeedbackWhyNot()
      const feedback = found.page.feedback
      // T17.1: nothing to send while the next round is being made, or while every part left is still being reworked.
      // T20.1: a kept look is something to answer too, also when every row is approved.
      return { page: { ...found.page, feedback: { ...feedback, canSend: whyNot === null && (feedback.parts > 0 || feedback.looks > 0) && (!feedback.done || feedback.looks > 0) && feedback.making === null && feedback.toJudge > 0, whyNot } } }
    },
    demoFeedback: async body => demoFeedbackNow(body),
    picture: async asked => {
      const { project } = await readState()
      // F49: a whole path inside the project (a check's Evidence line) is read as its stored path; the checks below stay the only door.
      const path = storedOfWholePath({ ...config, project }, asked)
      const found = await findPicture(pictureHome(project), shownRoots(config), path)
      if (found !== null) return { type: found.type, body: await readFile(found.file) }
      const size = await pictureTooBig(pictureHome(project), shownRoots(config), path)
      return size === null ? null : { tooBig: size }
    },
    // B221: the person closes or deletes a step on the Backlog tab, through the work API (the store, then its view).
    // B285: the state is read anew after a change, so an ask made next (Send answers · refine again) knows the block.
    backlog: async function backlogRoute(body) {
      // Reactive board, brief P4a: "Send answers" and "Ask for pictures" of a refine are ONE action: the answers written into
      // the step's block, then the refine word to the Advisor (`action: 'refine-send'`, with a click id).
      const click = clickIdOf(body)
      if (click === false) return NOT_A_CLICK
      if (body?.action === 'click-retry') return retryNow({ click: body.click })
      if (body?.action === 'refine-send') {
        if (click === null) return { ok: false, status: 400, why: 'A click id is needed.' }
        const nothing = (!Array.isArray(body.answers) || body.answers.length === 0) && String(body.feedback ?? '').trim() === '' && String(body.request ?? '').trim() === ''
        return clickNow({
          ledger: clicks, click, via: body.via === 'refine-pictures' ? 'refine-pictures' : 'refine-send', action: 'refine-answer', key: typeof body.step === 'string' ? body.step : null, route: '/api/backlog', hash: bodyHash(body), now: clock, log: logClick,
          write: async () => (nothing ? { ok: true, result: { step: body.step } } : backlogRoute({ ...body, action: 'refine-answer', click: undefined, via: undefined })),
          toRole: 'advisor',
          sayBody: () => ({ to: null, command: 'refine', step: body.step }),
          say: clickSay,
        })
      }
      const done = await editStep(body, { now: clock(), work: workWriters })
      work.reset?.()
      readState.reset()
      return done
    },
    // B256: the person changes the goal map on the Goals part. Only the board that delivers writes it; then the state
    // is read anew, so the page draws the file as it now is: also after a refusal, often a change made elsewhere.
    plan: async body => planNow(body),
    goals: async function goalsRoute(body) {
      // Reactive board, brief P4a: "Ask the Advisor" is ONE action: the Ask line under the goal, then its word to the Advisor.
      const click = clickIdOf(body)
      if (click === false) return NOT_A_CLICK
      if (body?.command === 'click-retry') return retryNow(body)
      if (click !== null && body?.command === 'ask') {
        return clickNow({
          ledger: clicks, click, via: 'goal-ask', action: 'ask', key: result => `${body.id}:${result?.id ?? ''}`, route: '/api/goals', hash: bodyHash(body), now: clock, log: logClick,
          write: async () => goalsRoute({ ...body, click: undefined }),
          toRole: 'advisor',
          sayBody: result => (typeof result?.id !== 'string' ? null : { to: null, command: 'goal-ask', goal: body.id, ask: result.id, text: String(body.text ?? ''), pictures: Array.isArray(body.pictures) ? body.pictures : [] }),
          say: clickSay,
        })
      }
      // A page from before the plan's own way sends its Vision words here: they take that way all the same.
      if (PLAN_MOVES.includes(body?.command)) return planNow(body)
      if ([...FOCUS_MOVES, ...FOCUS_DRAFTS].includes(body?.command)) return focusNow(body)
      if (body?.command === 'note-undo') return undoNow(body)
      // Stop and rethink (docs/stop-and-rethink.md): holds, stops, the evaluation and a word to the talk partner.
      if (body?.command === 'rethink') return rethinkNow(body)
      // B680: only a Stopped part of the focus goal is dropped (the store says which is Stopped).
      if (body?.command === 'part-drop') {
        const refused = partDropRefusal((await readState()).focus ?? null, body)
        if (refused !== null) return { ok: false, status: 409, why: refused }
      }
      // B383: the Goals page's right panel: a Missing line (or all of them) made into a new step under the goal.
      if (body?.command === 'missing-add') {
        if (!writesMap || workWriters === null) return { ok: false, status: 403, why: 'This board only shows: add steps on the board that delivers.' }
        const goalsAt = { file: projectFile(config, 'goals'), historyDir: projectFile(config, 'goalsHistory'), now: clock() }
        // B467: a store or map it cannot read fails the call, never a step made under no activity or from no map.
        const store = await readStore(workDir)
        const done = await missingToSteps({ id: body.id, index: body.index, line: typeof body.line === 'string' ? body.line : undefined, all: body.all === true }, {
          readMap: () => readFile(goalsAt.file, 'utf8').catch(absentAs('')),
          makeStep: step => workAction(step, 'person'),
          changeMap: change => changeGoalsFile(change, goalsAt),
          activity: goal => activityFor(goal, store?.items, store?.activities),
        })
        readState.reset()
        return done
      }
      // Reactive board, brief B: "Make a step from this" on an Advisor's answer: the board files the step itself (the B754
      // maker), once per answer; no word goes to any chat.
      if (body?.command === 'ask-step') {
        if (!writesMap || workWriters === null || isShowOnly || workDir === null) return { ok: false, status: 403, why: 'This board only shows: make the step on the board that delivers.' }
        const done = await askToStep({ id: body.id, ask: body.ask }, {
          readMap: () => readFile(projectFile(config, 'goals'), 'utf8').catch(absentAs('')),
          existing: async (goal, ask) => stepMadeFrom((await readStore(workDir))?.items, goal, ask),
          make: step => writeGoalStep(step),
        })
        readState.reset()
        return done
      }
      // B358: a goal ticked on the Goals part gets its re-check by the partner first, when the settings name one (B1634:
      // `namesPartner`). While that partner's chat is missing the move is refused; only a board that names none ticks at once.
      if (body?.command === 'state' && body?.state === 'done' && namesPartner(config)) return focusNow({ command: 'goal-done', id: body.id, overturn: body.overturn === true })
      const done = await editGoals(body, {
        canWrite: writesMap,
        file: projectFile(config, 'goals'),
        historyDir: projectFile(config, 'goalsHistory'),
        now: clock(),
      })
      readState.reset()
      return done
    },
    // B259: the person's brainstorm on the Brainstorm part: its thread, and on Create the goal map. Only the board that
    // delivers writes; then the state is read anew.
    brainstorm: async body => {
      // Reactive board, brief P4a: a click that carries its id is ONE action: the input stored and its word queued.
      const click = clickIdOf(body)
      if (click === false) return NOT_A_CLICK
      if (body?.command === 'click-retry') return retryNow(body)
      const write = async () => {
        const done = await editThread(body, {
          canWrite: writesMap,
          dir: projectFile(config, 'brainstorms'),
          folder: config.brainstorms,
          goalsFile: projectFile(config, 'goals'),
          historyDir: projectFile(config, 'goalsHistory'),
          now: clock(),
          // "Change this goal" (2026-10-31): a ticked drop of a change's proposal is the work store's drop, as the person.
          drop: (id, why) => workAction({ action: 'drop', id, why }, 'person'),
          // 2026-10-31: a ticked step of the proposal is written by the board while it creates, so the Created line names its id.
          step: async ({ thread, index, goal }) => {
            if (isShowOnly || workDir === null) return { ok: false, why: 'This board cannot write a step.' }
            const made = await writeGoalStep(goalStepFor(thread, index, goal))
            return made.ok ? { ok: true, result: { id: made.result.step } } : { ok: false, why: made.why }
          },
        })
        readState.reset()
        return done
      }
      const clicked = click === null ? null : brainstormClickOf(body)
      if (clicked === null) return write()
      if (clicked.noWrite === true) {
        if (!writesMap) return { ok: false, status: 403, why: 'This board only shows: brainstorm on the board that delivers.' }
        if (body.command === 'change' && sayLine(body.text) === '') return { ok: false, status: 400, why: 'Say what to change.' }
      }
      return clickNow({
        ledger: clicks, click, via: clicked.via, action: body.command, key: clicked.key ?? (result => result.path ?? body.path ?? null), route: '/api/brainstorm', now: clock, log: logClick,
        hash: bodyHash(body), write: clicked.noWrite === true ? async () => ({ ok: true, result: body.command === 'change' ? { path: body.path, text: sayLine(body.text) } : { path: body.path } }) : write,
        sayBody: result => clicked.word({ ...result, path: result.path ?? body.path }, null),
        say: clickSay,
      })
    },
    onError: error => loops.failed('request', error),
    onAnswered: () => loops.succeeded('request'),
    track: (words, fn) => stalls.track('request', words, fn),
    traceCall: request => tracer?.open({ request, arrived: clock() }) ?? null,
    openCall: name => restOpen.begin(name),
    isClosing: () => isClosing,
    heardActive: header => pagesActive.heard(header, clock()),
    check: async () => {
      if (checker === null) return { ok: false, status: 409, why: 'This board does not check.' }
      const begun = checker.start('button')
      return { ok: true, result: { running: true, at: begun.view.at } }
    },
    restart: restartNow,
    record: actionsFile === null ? undefined : entry => keepPersonAction(actionsFile, entry, clock()),
    // The page's own version goes into the page, so it can tell when the folder holds a newer one.
    pageVersion: async () => {
      const { page } = await versionNow()
      return typeof page === 'string' && /^[0-9a-f]{4,40}$/.test(page) ? page : ''
    },
    bridgeKey,
    // B297: the page's actions on the work store, as the person. B299: an answer to an ask wakes the chat that asked.
    work: async body => {
      // Focus 3, the review: the person's Undo goes the one way that types the word before it marks the line.
      if (body?.action === 'undo') return undoNow({ note: body.id, line: body.line })
      // Shut down: the person's button on the page (src/shutdown.mjs).
      if (body?.action === 'shutdown') return shutdownNow(body)
      // B775: the check's start types a word to the partner after the store has written it.
      if (body?.action === 'obsolete-check') return obsoleteStart()
      // B1619: Undo of "Finish its task, then remove" closes a remove word the board filed for it first; the mark with the lane's own chat.
      if (body?.action === 'leave-undo') return leaveUndoNow(body)
      if (body?.action === 'leave-after') return workAction({ ...body, appSession: await ownAppIdNow(body.chat) }, 'person')
      // B360, the review: an Overturn of a goal's recap opens the goal first; the recap closes only once it is open.
      if (body?.action === 'overturn') {
        const opened = await openOverturnedGoal(body)
        if (opened !== null && !opened.ok) return opened
      }
      const done = await workAction(body, 'person')
      // Pause and resume (spec 2026-10-18): after Resume all the board types "resume" into the main chat when it runs;
      // when it does not, the banner opens it, and its Workers mod reads the resume from pause.json.
      if (done.ok && body?.action === 'resume-all' && !isShowOnly) {
        const state = await readState()
        // T13 part 4, change 4: and the wake's minute at once (a launch when no chat runs; the hands wake the rest).
        runLater('opener', () => wakePass(state))
        const main = resumeTypeTo(state)
        const typed = main === null ? null : await sayNow({ to: main, command: 'resume' }, { isOnce: true })
        return { ok: true, result: { ...done.result, typed: typed?.ok === true } }
      }
      // Focus 3, the review: and the owner of the step the answer frees, when another chat asked (`wakeOwner`).
      await sendWakes(done)
      return done
    },
    // B297: a chat's work tool: only the chat the board shows under that name, with its session, as for taking.
    bridgeWork: counted(async (body, trace = null) => {
      // B412: a call the mod repeats with its request id (its answer was slow or cut off) gets the first answer, before
      // anything else is looked at: right after a restart the board may not show the chat yet. The id is the session's.
      const { request, mod: _mod, ...asked } = body ?? {}
      const session = String(body?.session ?? '')
      // B1139: the trace names the action at once, and marks each part of the call (src/callTrace.mjs).
      trace?.set({ action: String(asked.action ?? 'call').slice(0, 30) })
      const kept = await requests.known(session, request)
      trace?.mark('known')
      if (kept !== undefined) {
        trace?.set({ repeat: true })
        return kept
      }
      const stall = callStall(asked.action, session, request)
      trace?.mark('begin')
      const rebuildsAt = rebuilds
      // B736 (X89): a call answered after its mod gave up on it is counted for the rule board-slow.
      try {
        const fresh = await checkFresh(body)
        trace?.mark('fresh')
        // B1502: the first call of a chat after its clear, taken by its card chain (the live proof counts these).
        if (fresh.moved === true) trace?.set({ moved: true })
        const checked = checkedOrSide(fresh, asked, body)
        if (checked.isSide !== true) noteMod(body, checked)
        if (checked.isSide !== true) noteRefused(body, checked)
        const state = fresh.state
        if (!checked.ok) return checked
        stall.by(checked.chat)
        trace?.set({ chat: String(checked.chat).slice(0, 80) })
        if (asked.action === 'save-log') return await requests.answer(session, request, () => saveLog(asked, checked, state))
        if (isReadAction(asked.action)) return await bridgeWorkOnce(asked, checked, trace)
        return await requests.answer(session, request, () => bridgeWorkOnce(asked, checked, trace))
      } finally {
        stall.done()
        // B1767 (X93 after Resume all): whether the call was held in its chat's own process (callTrace.mjs heldInChat: all its time before the
        // board took it, while the board took another chat's calls at once and its loop ran free); the hearing log counts no such call late.
        hearing?.answered(request, clock(), { held: trace?.held?.() ?? null, chat: stall.chat() })
        // B1631: from its begin to its handler's end, never to its close: its answer may start a read after it, which is not the call's.
        // A call cut off before this gets the tracer's count instead (callTrace.mjs `rebuildsNow`: from its arrival to its cut).
        trace?.set({ rebuilds: rebuilds - rebuildsAt })
      }
    }),
    take: counted(async body => {
      const { checked, state: takeState } = await checkFresh(body)
      // Who asks runs, also a chat the board shows another session for.
      if (seen !== null && typeof body?.chat === 'string' && (checked.ok || checked.status === 409)) (checked.ok ? seen.shown : seen.other)[body.chat.trim().slice(0, 80)] = clock()
      noteRefused(body, checked)
      noteMod(body, checked)
      if (!checked.ok) return checked
      // Redesign Part 1: the take is the mod's 5-second ping, and carries its report (from 0.19.0). Part 2: an idle one hands out.
      keepReport(body, checked, () => noteReport(reports, body, checked, clock(), appOfShown(takeState, checked)))
      // B1653 (chat 1's review, 1): a chat that compacts takes with `hold` (Workers mod 0.43.0): it types nothing in now, so nothing is
      // handed out (its words and its envelope wait here) and the answer is the statuses alone, so its own Workers pane stays current.
      if (body?.hold === true) {
        const { statuses } = await handedWithStatuses({ hand: async () => null, readState, now: clock(), mod: body?.mod ?? null })
        return { ok: true, result: { messages: [], startedAt, ...(statuses.length === 0 ? {} : { statuses }) } }
      }
      // The review of Pause 2: while the person pauses no chat takes what would start a turn; only the board's own
      // "resume" to the main chat goes. The rest waits in the outbox, held until the resume (2026-10-19: Resume all, no
      // longer running: while resuming every line goes, so an answer to a chat that has not started reaches it).
      // T8.5: a worker on the sequence gets its envelope (below); step 6: no clear is named at a take any more and no line
      // is held for one (the envelope clears it first).
      const onIt = await sequenceLane(checked.chat, body?.mod) !== null
      // B755: a hand's word goes to the hands first, to the chat it is addressed to only once none claimed it in a minute.
      const now = clock()
      const workers = workerNames(await readState())
      const base = isHolding((await readState()).pause) ? message => message.command === 'resume' : message => !isForHandsYet(message, now, workers)
      // T8.5: an envelope is no word to type: it goes as `handover` (below), once its set is done; never while the person pauses.
      // B1160 round 3, item 6: the probe is a hand's alone (its point is a hand's answer): never typed into Main.
      // F17 review 1, 2: a carry word only into a carrier whose report is idle now (the mod would queue it behind a running turn).
      const mine = reports?.get(checked.chat) ?? null
      const carrierIdle = mine?.state === 'idle' && mine.background !== true && Number.isFinite(mine.at) && now - mine.at <= 60_000
      const only = message => message.command !== HANDOVER_COMMAND && message.probe !== true && (!isCarryWord(message) || carrierIdle) && base(message)
      // B532: what no longer matters is closed first, so a chat is never handed a word whose purpose is gone.
      const taken = await takeFor({ dir: workDir, outbox: store, state: await readState(), now: clock(), keep, chat: checked.chat, only })
      // What was taken shows as on its way at once.
      if (taken.length > 0) readState.reset()
      // F17 review 1, 2: a carrier's turn on a carry word it took began: sent from then.
      await carryBegunBy(checked.chat)
      const handed = taken.map(message => ({ id: message.id, text: messageText(message, timeOf, path => inProject(config.project, path)) }))
      // B532: a word longer than the Workers mod types is never handed out: it fails at once, for good, with its why
      // (2026-10-24: the goal guard's evaluate word of 9459 characters was refused and nobody saw why).
      const fit = fitsMod(handed)
      if (fit.refused.length > 0) await store.settle(checked.chat, fit, clock())
      // B738: the chats the board shows as not running: the mod's list words them the same ("Not running"), from this one verdict.
      // T13 part 3: not an asleep chat: free, or resuming by itself, as the board's page says.
      const off = ((await readState()).chats ?? []).filter(lane => !lane.isLeftover && lane.isRunning === false && lane.asleep !== true).map(lane => lane.name)
      // B769: a stop or remove of this worker the board carries out by code: its mod tells it at its next tool call. B1668: once it is on file.
      const stopping = store.outbox().findLast(message => isTaskStopWord(message) && message.about === checked.chat && message.state === 'waiting' && store.isWritten(message))
      const stop = stopping === undefined ? {} : { stop: { id: stopping.id, kind: stopping.command, task: stopTaskOf(stopping) } }
      // B1071 (review): the time it was first handed to the worker, so a turn that ends after it settles it (stopStep).
      if (stopping !== undefined && stopping.command === 'stop' && await store.tell(stopping.id, clock())) readState.reset()
      // Signals change 2c: and the board's status of every chat of the roles map's set, read AFTER the hand-out and the state's reset
      // (src/chatStatus.mjs handedWithStatuses), so a worker just handed an envelope sees its new status. `off` stays one more
      // release for a mod older than 0.28.0.
      const { envelope, statuses } = await handedWithStatuses({
        // Signals change 4, D.4: an envelope with a clear waits while the chat's first turn after a wake runs.
        hand: async () => (!onIt || isHolding((await readState()).pause) ? null : await handOut(store, checked.chat, clock(), keep, { holdClear: inFirstTurn(wakes, checked.chat, reports?.get(checked.chat) ?? null), waiveLine: step => wakeCarriedTake(wakes, checked.chat, step) })),
        readState,
        // Signals 7c: the held step's time in the row's words, at this moment.
        now: clock(),
        // B1643: the test statuses only to a Workers mod that knows them (chatStatus.mjs TEST_STATUS_MOD); an older one gets the chat's own.
        mod: body?.mod ?? null,
      })
      // Workers mod 0.32.0, point 2: when this board started, so the mod clears no card on a verdict of the board's first two minutes.
      return { ok: true, result: { messages: fit.messages, startedAt, ...(off.length === 0 ? {} : { off }), ...stop, ...(envelope === null ? {} : { handover: envelope }), ...(statuses.length === 0 ? {} : { statuses }) } }
    }),
    // B753: the board's hands in code. A running chat's Workers mod claims the start and wake words (whoever they are
    // addressed to) and, while resuming, a resume line for each chat that has not started; it sends each with the app's
    // send-message tool and says what it sent (`handsDone`). A word it cannot send goes back to waiting for the main chat.
    // B755: and the words that set a chat's model and effort, which it sets with the app's session tools. B766: and a
    // worker's restart for a new mod, and a new worker (the stored start-worker task, renamed and run).
    hands: counted(async body => {
      const { checked } = await checkFresh(body)
      noteMod(body, checked)
      if (!checked.ok) return checked
      const state = await readState()
      const lanes = shownChats(state)
      // While the person pauses no chat is started or woken: the words wait for the resume, as for a take.
      // B755: the model and effort words only to a chat whose app lets its code set them (its mod says `can: ['set']`).
      // B766: a worker's restart only to one that may close and reopen chats ('restart'), a new worker only to one that
      // may rename and run the stored task ('spawn').
      // T14: the start, wake and resume lines only to a chat that may send by code (its mod says `can: ['send']`, or is
      // older than the first that says it): the app puts an Auto-mode chat's send to its classifier, which denies it.
      const can = new Set(Array.isArray(body?.can) ? body.can.filter(one => typeof one === 'string') : [])
      const before = codeClaims.get(checked.chat)
      // Change 4: since when this chat claims without a break, for decision 8's "new sender".
      const claimSince = Number.isFinite(before?.at) && clock() - before.at < HANDS_GONE_MS ? before.since ?? before.at : clock()
      const claim = { can: [...can].slice(0, 10), at: clock(), mod: typeof body?.mod === 'string' ? body.mod : null, since: claimSince }
      codeClaims.set(checked.chat, claim)
      // F17: while the app refuses the hands' sends no hand gets a message job (the carry pass's words go to a model instead); the
      // claim's own facts (the board-wide launch's verdict below) still count it as a sender.
      const mayCode = maySend(claim)
      // B1271 (X203): nor a hand the app refused (its own mark, wakeCarry.mjs `noteHandRefused`): no message, start or wake job until its own send went.
      const canSend = mayCode && sendsRefusedOf(wakes, store.outbox()) === null && !handRefused(wakes, checked.chat)
      // F17 review 16: while refused, once a day ONE send by a hand that may send, to a free chat (never a real wake): its answer lifts or renews it.
      // B1271: and once a day for a hand refused alone, so its own send can lift its mark.
      // Chat 1's review (minor): the board's probe goes to a hand not refused when one claims, never to the refused hand that would renew it.
      const probeHand = !(sendsRefusedOf(wakes, store.outbox()) !== null && handRefused(wakes, checked.chat) && handsNow(clock()).able)
      const probeTo = !canSend && mayCode && probeHand && !isHolding(state.pause) && probeDue(wakes, store.outbox(), clock(), checked.chat) ? freeChatOf(carriersOf(state), { target: checked.chat, now: clock(), outbox: store.outbox() }) : null
      // Change 4 (C.3): a hand that may send claims after the board-wide launch: that launch woke a chat.
      if (mayCode) {
        const board = wakeHeardClaim(wakes, claim.at, clock())
        if (board !== null) {
          sayVerdict(BOARD_KEY, board)
          wakesChanged()
        }
      }
      // F59 review 1: a hand that may send is back: the courier's words not yet taken go back unspent (a word the courier holds stays its
      // own), so this claim takes those wakes (a hand locked out behind a late courier made "could not wake" final while it could send).
      if (canSend && !isHolding(state.pause) && (await applyCarryCloses(state, clock(), { handSends: true }))) {
        wakesChanged()
        readState.reset()
      }
      const workers = workerNames(state)
      // B880 (X2): a word a hand has held without a word of it for HAND_HOLD_MS goes back first (its call never answered, or
      // its process ended; the outbox sweep does it at every refresh too), and a start word for a chat on the board is no
      // hand's: the sweep closes it as moot.
      if ((await giveBackHeld(store, clock())) > 0) readState.reset()
      const onBoard = new Set(lanes.map(lane => lane.name))
      for (const message of store.outbox().filter(one => one.state === 'waiting' && isMootSpawn(one, onBoard))) {
        if (await store.close(message.id, 'dropped', mootWhy(message), clock())) readState.reset()
      }
      // The review of 2026-11-02 (5): a start or wake word for a chat whose wake is on its way or done in this spell is never
      // a second message beside it (old wakeFor start words still waiting at the first start after change 4): closed.
      for (const message of store.outbox().filter(one => one.state === 'waiting' && ['start', 'wake'].includes(one.command) && typeof one.about === 'string')) {
        const spell = spellOf(lanes.find(lane => lane.name === message.about))
        if (spell !== null && isWakeOnItsWay(wakes, message.about, spell) && await store.close(message.id, 'dropped', 'the wake procedure wakes it', clock())) readState.reset()
      }
      // B1160 part 2 (B1164): while the app refuses the board's set calls no hand claims a set job, but the daily probe (effort.mjs `probeOf`).
      const setsRefusedNow = setsRefusedOf(store.outbox(), clock())
      // B1271 (chat 1's review, minor): a start or wake word a carry word carries is never a hand's too (the carry may switch on and off).
      const carried = new Set(store.outbox().filter(one => isCarryWord(one) && ['waiting', 'taken'].includes(one.state) && typeof one.of === 'string').map(one => one.of))
      // B1307 (chat 1's review 1): a side word starts a model turn, so none goes while a limit is full.
      // F63 (chat 1's review of 40da0260, 2): nor one this state closes (its window over, or its wait ended), before the look closes it.
      // T12: the new worker's own routine first, the shared start-worker task only as the fallback. B1586 (X2): only the task
      // ids stored on this PC; with none for the next worker its spawn word closes at once with the why, shown on the setup check.
      const prefix = state.chatPrefix ?? ''
      // B1586 (chat 1's review 1, 3): minus the ids a hand found missing on its login; read up to the next worker's number.
      const names = (state.chats ?? []).map(lane => lane.name)
      const spawnOf = async fresh => {
        const read = await codeReadNow(fresh, nextWorker(names, prefix).n)
        return nextSpawn(names, prefix, routineFolderOf(config), usableTasks(read.tasks, read.times, await notFoundNow()))
      }
      let spawn = can.has('spawn') && config.project !== '' ? await spawnOf(false) : null
      // A routine made in the last 30 s counts: the files are read again before a word is closed.
      if (spawn !== null && spawn.tasks.length === 0 && store.outbox().some(isWaitingSpawn)) spawn = await spawnOf(true)
      // Chat 1's re-review 2: the setup check's line covers workers up to maxWorkers only: above it the why says so.
      if (spawn !== null && spawn.tasks.length === 0 && nextWorker(names, prefix).n > (Number.isInteger(config.maxWorkers) ? config.maxWorkers : 5)) spawn = { ...spawn, why: aboveLimitWhy(nextWorker(names, prefix).n, config.maxWorkers) }
      if (spawn !== null && spawn.tasks.length === 0) {
        for (const message of store.outbox().filter(one => isWaitingSpawn(one) && !isMootSpawn(one, onBoard))) {
          if (!(await store.close(message.id, 'dropped', spawn.why, clock()))) continue
          spawnFail = { at: clock(), why: spawn.why, tasks: [] }
          console.log(`B1586: the spawn word ${message.id} closed at ${timeOf(clock())}: ${spawn.why}.`)
          readState.reset()
        }
      }
      // B1586 (chat 1's review 5): a failure stands only while nothing new may be tried: a routine stored since (or one found
      // missing whose file changed) clears it, so the row no longer says the main chat does it.
      if (spawn !== null && spawnFail !== null && Array.isArray(spawnFail.tasks) && spawn.tasks.some(id => !spawnFail.tasks.includes(id))) spawnFail = null
      const isHand = message => !carried.has(message?.id) && !isMootSpawn(message, onBoard) && isHandWord(message, { canSend, canSet: can.has('set') && (!setsRefusedNow || message?.probe === true), canRestart: can.has('restart'), canSpawn: can.has('spawn'), workers, isFull: state.limitFull === true, sideCloses: state.sideWordsClose })
      const taken = isHolding(state.pause) ? [] : await store.takeHands(checked.chat, clock(), keep, isHand)
      const read = workDir === null ? null : await readStore(workDir)
      const pause = read?.pause ?? null
      const resumeList = pause?.state === 'resuming' ? pauseAnswer({ pause, items: read.items, lanes, prefix: state.chatPrefix ?? '', chat: checked.chat, role: 'main', assets: Array.isArray(state.assets) ? state.assets : [] }).resumeList : []
      // B769: the person's stop and remove words carried out by code: a stop is settled once its worker's turn ended; a
      // remove is a job for a chat that may close chats (never the worker itself), once its worker is idle or off.
      const removing = []
      for (const message of store.outbox().filter(one => isTaskStopWord(one) && one.state === 'waiting' && one.about !== checked.chat)) {
        const lane = lanes.find(one => one.name === message.about)
        const step = stopStep(message, lane, clock(), unknownAfterMs())
        // B1071 (X2): closed delivered with its why, as the outbox sweep does at every refresh; `store.settle` touches taken words
        // only, so this word (waiting) was never settled here.
        if (step === 'settle') {
          if (await store.close(message.id, 'delivered', stopSettleWhy(message, lane), clock(), { deliveredAt: clock() })) readState.reset()
        } else if (step === 'remove' && can.has('restart')) removing.push(message.id)
      }
      const removed = removing.length === 0 ? [] : await store.takeHands(checked.chat, clock(), keep, message => removing.includes(message.id))
      // B768: a lookup of the limits when the newest reading is old, to one chat that may (its mod says `can: ['usage']`).
      // B1725 point 9: and soon after a switch of the app's account, until the account in use has a reading of its own.
      const usage = can.has('usage') && READINGS_FILE !== null && !isShowOnly && usageDue({ readings: state.limitReadings ?? [], givenAt: usageGivenAt, now: clock(), seen: state.account?.seen ?? null })
      if (usage) usageGivenAt = clock()
      // The Product owner (2026-10-31): its start, wake and resume go first: the person waits for its talk.
      const { jobs, back } = handJobs({ caller: checked.chat, taken, lanes, now: clock(), spawn, usage, canSend, first: state.productOwner?.name ?? null })
      for (const job of jobs) if (job.spawn !== undefined) spawnTasks.set(job.id, { tasks: job.spawn.tasks, n: nextWorker(names, prefix).n, login: loginNow() })
      // B1619 (chat 1's review, finding 6): a new worker takes a name: a leave mark that still stands for that name is ended first, so the
      // new chat is never barred nor filed for removal by its old one.
      if (jobs.some(job => job.spawn !== undefined)) await endMarkOfName(nextWorker(names, prefix).title, 'a new worker takes its name')
      // Signals change 4, B.4: a start or wake word a hand took (the page's start, a closed worker's start, B577's wake of a
      // stopped chat) is a message that wakes a chat: claimed in the wake record too, by the word's id. A word whose chat
      // runs still goes (it is the person's or B577's), unrecorded; one whose chat has a wake on its way was closed above.
      let wakeClaimed = false
      for (const job of jobs) {
        const word = taken.find(one => one.id === job.id && ['start', 'wake'].includes(one.command))
        if (word === undefined || typeof job.text !== 'string') continue
        const spell = spellOf(lanes.find(lane => lane.name === word.about))
        if (spell === null) continue
        if (claimWake(wakes, { chat: word.about, spell, path: 'message', by: checked.chat, jobId: word.id, now: clock(), runBefore: reports?.get(word.about)?.run ?? null, senderSince: claim.since, paths: ['message'] })) wakeClaimed = true
      }
      // Signals change 4 (C.1): the wake jobs. Every chat that needs a wake (src/wake.mjs `wakeNeeds`: its envelope, the
      // pause's resume list, its cut turn, words for it, a queued step) and whose next path is the message gets one job,
      // with the line it must act on first, claimed in the record in the same step as the job is made (no await between):
      // a second hand in the same window finds the claim. Never the caller itself; only a caller that may send.
      if (canSend && !isHolding(state.pause)) {
        const outboxNow = store.outbox().filter(message => !isLate(message, clock(), keep))
        for (const need of wakeNeeds(state, outboxNow, { resumeList, canLaunch: canLaunchNow() })) {
          if (need.chat === checked.chat || !need.paths.includes('message') || !Number.isFinite(need.spell)) continue
          if (wakeNextPath(wakes, { chat: need.chat, spell: need.spell, senderClaims: true, senderSince: claim.since, paths: need.paths }) !== 'message') continue
          // B1271 (X203): a hand that tried this message in the spell (refused, or no report) never gets it again: another way goes next.
          if (handTried(wakes, { chat: need.chat, spell: need.spell, hand: checked.chat })) continue
          const id = wakeJobId(need.spell, need.chat)
          // X107/X3 (2026-11-02): the step whose take line the message carries, so the envelope's own line is not typed a second time.
          const carries = typeof need.step === 'string' && need.text === takeLine(need.step) ? need.step : null
          if (!claimWake(wakes, { chat: need.chat, spell: need.spell, path: 'message', by: checked.chat, jobId: id, now: clock(), runBefore: reports?.get(need.chat)?.run ?? null, senderSince: claim.since, paths: need.paths, step: carries })) continue
          jobs.push({ id, to: need.appSession, chat: need.chat, text: need.text })
          wakeClaimed = true
          console.log(`Wake: a message to ${need.chat} given to ${checked.chat}'s hands at ${timeOf(clock())} (${need.why}): "${need.text}".`)
        }
        // T22: the person's Send again on the message way (`wakeAgainNow`): the attempt the record holds for the next hand that
        // may send (`by` AGAIN_BY until one takes it), given to this one with its job id, as a claim's job is; the need's line, else
        // the plain one. Never to the chat itself.
        for (const [chat, entries] of wakes.wakes) {
          const attempt = (entries.at(-1)?.attempts ?? []).find(one => one.again === 'person' && one.path === 'message' && one.verdict === null && one.sentAt === null && one.by === AGAIN_BY)
          const lane = lanes.find(one => one.name === chat)
          // B986: the lane's own chat (ownChat.mjs), never the title's.
          const to = wakeIdsOf(lane).appSession
          if (attempt === undefined || chat === checked.chat || typeof to !== 'string') continue
          attempt.by = checked.chat
          // X107/X3: never a take line here (`personAgain` records no carried step, so the envelope's own line would be typed a
          // second time): the plain line, and the chat takes its envelope with `work next`.
          const need = wakeNeeds(state, outboxNow, { resumeList, canLaunch: canLaunchNow() }).find(one => one.chat === chat)
          const text = need === undefined || (typeof need.step === 'string' && need.text === takeLine(need.step)) ? WORDS_LINE : need.text
          jobs.push({ id: attempt.jobId, to, chat, text })
          wakeClaimed = true
          console.log(`Wake: the person's Send again to ${chat} given to ${checked.chat}'s hands at ${timeOf(clock())}: "${text}".`)
        }
      }
      if (probeTo !== null) {
        // B1271: a hand refused alone keeps its own probe time; the board's refusal the board's.
        if (sendsRefusedOf(wakes, store.outbox()) === null) wakes.probeBy = { ...(wakes.probeBy ?? {}), [checked.chat]: clock() }
        else wakes.probeAt = clock()
        jobs.push({ id: `send-probe:${clock()}`, to: probeTo.appSession, chat: probeTo.name, text: PROBE_LINE })
        wakeClaimed = true
        console.log(`Wake: the daily check whether the hands may send again goes to ${checked.chat}'s hands at ${timeOf(clock())} (to ${probeTo.name}).`)
      }
      if (wakeClaimed) wakesChanged()
      for (const message of removed) {
        const lane = lanes.find(one => one.name === message.about)
        jobs.push({ id: message.id, ...(typeof lane?.appSession === 'string' && /^local_[\w-]{1,80}$/.test(lane.appSession) ? { to: lane.appSession } : {}), chat: message.about, remove: true })
      }
      // B847: the older chats of a worker that a newer run of its routine replaced, archived by a chat whose mod can.
      if (can.has('restart') && modAtLeast(claim.mod, ARCHIVE_MOD) && !isHolding(state.pause)) {
        // Pause truth item 8: what a leftover's summary says it needs counts no more once the steps it names are done.
        const storedSteps = await work()
        const stepStateOf = id => (storedSteps?.ok === true ? storedSteps.items.get(id)?.head?.get('State') ?? null : null)
        const stepEndedAtOf = id => {
          const since = storedSteps?.ok === true ? storedSteps.items.get(id)?.head?.get('Since') : null
          const at = typeof since === 'string' ? Date.parse(since.replace(' ', 'T')) : Number.NaN
          return Number.isFinite(at) ? at : null
        }
        for (const one of replacedChats({ lanes: state.chats ?? [], now: clock(), given: archiveGiven, stepState: stepStateOf, stepEndedAt: stepEndedAtOf })) {
          archiveGiven.set(one.session, clock())
          if (!(await hasNothingUncommitted(one.cwd, gitRunner()))) continue
          archiveWhy.set(one.session, one.why)
          jobs.push({ id: archiveJobId(one.session), to: one.session, chat: one.chat, archive: true })
        }
      }
      if (back.length > 0) await store.back(back)
      // B891: the worker a spawn's job makes (its name on the board: the title without the prefix), so the sweep knows the
      // spawn went should its call give no answer.
      const making = jobs.filter(job => job.spawn !== undefined).map(job => [job.id, prefix !== '' && job.chat.startsWith(prefix) ? job.chat.slice(prefix.length) : job.chat])
      if (making.length > 0) await store.handChats(making)
      if (taken.length > back.length) readState.reset()
      // The Product owner (2026-10-31): its jobs first, the wake job too.
      return { ok: true, result: { jobs: ownerFirst(jobs, state.productOwner?.name ?? null) } }
    }),
    // F17 (B, the fallback): the scheduled courier (tools/wake-courier.md) asks for the wakes no free chat carries. Each word is handed to it
    // ONCE (review 17), taken in the same step as it is checked (review 6), with a fresh window from now (review 3, 11); only for a target
    // that still sleeps with its attempt pending (review 12), and nothing while the person pauses (review 13). Nothing due: an empty list.
    wakesDue: counted(async () => {
      if (isShowOnly || bridgeKey === null) return { ok: true, result: { wakes: [] } }
      const now = clock()
      lastCourierAt = now
      // F59 review 5: kept in the record's file, for a board that restarts.
      wakes.courierAt = now
      wakesChanged()
      const state = await readState()
      if (isHolding(state.pause)) return { ok: true, result: { wakes: [] } }
      // F59 (point 3): no hand runs: the words this courier may carry are made in this very call (a spell whose launch failed has its
      // message way still untried; a courier back after a while), so it takes them now, not at its next run. The claims keep it to one.
      if (!isClosing && handsNow(now).quiet && (await ownsLoops())) {
        try {
          await carryPass(state, now)
        } catch (error) {
          loops.failed('courier-words', error)
        }
      }
      let changed = await applyCarryCloses(state, now)
      const lanes = boardLanes(state)
      const anyRuns = lanes.some(lane => lane.isLeftover !== true && lane.isRunning === true)
      const handed = []
      for (const word of dueOf(store.outbox(), now, { anyRuns })) {
        const target = lanes.find(lane => lane.name === word.about && lane.isLeftover !== true)
        const attempt = typeof word.of === 'string' ? null : carriedAttemptOf(word)
        if (target === undefined || (typeof word.of !== 'string' && (attempt === null || attempt.verdict !== null || target.isRunning !== false))) continue
        // F17 check 1: a start or wake word's carry for a chat whose wake is on its way or done (a message or a launch) goes no more.
        const spell = typeof word.of === 'string' ? spellOf(target) : null
        if (spell !== null && isWakeOnItsWay(wakes, target.name, spell)) {
          if (await store.close(word.id, 'dropped', `a wake of ${target.name} is on its way`, now)) changed = true
          continue
        }
        // Checked and taken in one step (no await between): a take of its carrier in the meantime finds it taken.
        // B1668: only once it is on file, as with a take: else neither it nor its attempt is touched, and a later call gets it.
        if (word.state !== 'waiting' || !store.isWritten(word)) continue
        const marking = store.update(word.id, { state: 'taken', takenBy: COURIER, takenAt: now })
        // Verifier 3, 4: handed to the courier is sent: its run sends at once, and the target's report may come before its wakes-sent; the
        // verdict's minutes count from now (no launch inside them).
        if (attempt !== null) {
          Object.assign(attempt, { by: COURIER, carry: 'courier', heldAt: now })
          wakeSent(wakes, word.about, word.id, now)
        }
        handed.push(dueEntry(word))
        await marking
        changed = true
      }
      if (changed) wakesChanged()
      return { ok: true, result: { wakes: handed } }
    }),
    // F17: the courier sent these (`ids`): each closed delivered once, its attempt sent (the verdict waits for the chat's own report); a word
    // that carried a start or wake word closes that word too.
    wakesSent: counted(async body => {
      const ids = Array.isArray(body?.ids) ? body.ids.filter(id => typeof id === 'string').slice(0, 50) : []
      const now = clock()
      let closed = 0
      for (const id of ids) {
        const word = store.outbox().find(message => message.id === id)
        if (!isCarryWord(word) || word.state !== 'taken' || word.takenBy !== COURIER) continue
        await store.update(id, { state: 'delivered', deliveredAt: now, why: 'the courier sent it' })
        if (typeof word.of === 'string') await store.close(word.of, 'delivered', 'carried by the courier', now, { deliveredAt: now })
        else wakeSent(wakes, word.about, id, now)
        closed += 1
      }
      if (closed > 0) wakesChanged()
      return { ok: true, result: { closed } }
    }),
    handsDone: counted(async body => {
      const { checked } = await checkFresh(body)
      if (!checked.ok) return checked
      const { sent, failed, back, doubt, why, texts } = handResults(body)
      // Signals change 4: the hand's results of the wake messages (its wake jobs, and the start and wake words the record
      // holds): sent, failed with why, or given back (B880: no try spent; B891: one in doubt may have gone, so it counts as sent).
      const wakeChatOf = id => WAKE_JOB.exec(id)?.[2] ?? store.outbox().find(one => one.id === id && ['start', 'wake'].includes(one.command))?.about ?? null
      let woke = false
      // P2.1: the wake words whose failed result was the app's slow answer: they went (the record says sent), so the word settles as typed.
      const slow = new Set()
      for (const id of [...sent, ...failed, ...back]) {
        // F17 review 16: the probe's answer: sent lifts the refusal, refused renews it; given back changes nothing.
        if (PROBE_JOB.test(id)) {
          if (sent.includes(id) && !doubt.includes(id)) woke = [noteHandSent(wakes, checked.chat, clock()), noteSendLifted(wakes, clock())].includes(true) || woke
          else if (failed.includes(id) && isSendRefusal(why[id])) woke = noteHandRefused(wakes, checked.chat, clock()) || woke
          continue
        }
        // B1307 (chat 1's crossing 2): a side word's send counts for this hand alone: one that went lifts its own mark, one the app
        // refused marks it, never the board-wide refusal and never a start or wake try (it is no wake: no attempt in the record).
        if (store.outbox().some(one => one.id === id && one.command === SIDE_WORD)) {
          if (sent.includes(id) && !doubt.includes(id) && noteHandSent(wakes, checked.chat, clock())) woke = true
          if (failed.includes(id) && isSendRefusal(why[id]) && noteHandRefusedAlone(wakes, checked.chat, clock())) woke = true
          continue
        }
        const chat = wakeChatOf(id)
        if (chat === null) continue
        // B1271 (X203): a send of this hand that went lifts its own mark; one the app refused marks it (the board's only when no hand's send
        // went since the last lift), also for a start or wake word of a chat that runs (no attempt in the record).
        if (sent.includes(id) && !doubt.includes(id) && noteHandSent(wakes, checked.chat, clock())) woke = true
        if (failed.includes(id) && isSendRefusal(why[id]) && noteHandRefused(wakes, checked.chat, clock())) woke = true
        const done = sent.includes(id) || doubt.includes(id) ? wakeSent(wakes, chat, id, clock())
          : failed.includes(id) ? wakeFailedToSend(wakes, chat, id, why[id], clock()) : (wakeGivenBack(wakes, chat, id) ? true : null)
        // P2.1 (chat 1's review, c): the app's 20-second answer is a send that went (wakeCarry.mjs `isSendThatWent`, wake.mjs `isSlowStart`): its
        // verdict waits for the chat's report, it lifts this hand's refusal mark as the hand's ok does above, and its word settles as typed,
        // also when the answer comes after the chat already reported (no pending attempt then: nothing else to do for it).
        const slowAnswer = failed.includes(id) && isSlowStart(why[id])
        if (slowAnswer) slow.add(id)
        if (done === null) continue
        woke = true
        if (failed.includes(id) && isSendThatWent(done) && noteHandSent(wakes, checked.chat, clock())) woke = true
        if (slowAnswer) console.log(`Wake: the message to ${chat} went at ${timeOf(clock())} (${checked.chat}'s hands): ${SLOW_START_WHY}; the verdict waits for its own report.`)
        else if (failed.includes(id)) {
          noteOutcome(chat, done)
          console.log(`Wake: the message to ${chat} could not go at ${timeOf(clock())} (${checked.chat}'s hands): ${why[id] ?? 'not sent'}.`)
        }
      }
      if (woke) wakesChanged()
      // B880: the words this hand gives back unsent (the app gave no answer in time, or its process cannot call tools) wait again,
      // for another hand or their addressee; a word it gave back that the app sent after all is kept as delivered.
      // B891: one whose call gave no answer (`doubt`) waits in doubt first: no one else takes it while that answer may come.
      const givenBack = back.length === 0 ? 0 : await store.back(store.outbox().filter(one => back.includes(one.id) && one.state === 'taken' && one.takenBy === checked.chat).map(one => one.id), checked.chat, clock(), doubt)
      const late = sent.length === 0 ? 0 : await store.deliveredLate(sent, checked.chat, clock())
      if (givenBack + late > 0) readState.reset()
      // B768: a lookup of the limits by code is kept as the supervisor's lookups are (B640): in the project's limit-readings file, which
      // every reading of the state takes in (B1725: by account, src/limits.mjs `keptReadings`; whose it is, the next build tells).
      for (const [id, text] of Object.entries(texts)) {
        const reading = READINGS_FILE === null || isShowOnly ? null : readingOfAnswer(text, Number(id.slice('usage:'.length)) || clock())
        if (reading === null) continue
        // B1707 (chat 1's review of 8929fb65): the read and the write in one loop run: a failure shows and skips this reading, and
        // never stops what the hand reports (its words are settled below).
        // B1725 (chat 1's review, finding 1): stamped with the hand-out time, and when it arrived: whose it is needs the app on one
        // account from a minute before the one until a minute after the other.
        await loops.run('limit-readings', async () => writeAtomic(READINGS_FILE, JSON.stringify(keptNow([...(await readingsOnDisk()), { ...reading, gotAt: Math.max(reading.at, clock()) }]))))
        readState.reset()
      }
      // B847: one line in board.log for each replaced chat archived (or refused, with why); the lane leaves the leftovers.
      for (const id of [...sent, ...failed]) {
        const session = archivedBy(id)
        if (session === null) continue
        console.log(`B847: ${sent.includes(id) ? 'archived' : `could not archive (${why[id] ?? 'not done'})`} the replaced chat ${session} at ${timeOf(clock())}: ${archiveWhy.get(session) ?? 'a newer chat of its name has checked in'}.`)
        archiveWhy.delete(session)
        readState.reset()
      }
      const words = [...sent, ...failed].filter(id => !WAKE_JOB.test(id))
      // B767: a new worker that failed shows on the setup check with its why, until one is started.
      // The Product owner's own routine (its spawn word names `routine`) is no new worker: its result leaves the row alone.
      for (const message of store.outbox().filter(one => one.command === 'spawn' && (one.routine ?? null) === null && words.includes(one.id))) {
        spawnFail = failed.includes(message.id) ? { at: clock(), why: why[message.id] ?? 'not started', tasks: spawnTasks.get(message.id)?.tasks ?? [] } : null
      }
      // B1586 (chat 1's review 1): the ids a failed spawn's hand did not find on its login are remembered with their files' times.
      for (const id of words.filter(one => spawnTasks.has(one))) {
        const sentAs = spawnTasks.get(id)
        const missing = failed.includes(id) ? notFoundIds(why[id], sentAs.tasks) : []
        spawnTasks.delete(id)
        if (missing.length === 0) continue
        // Chat 1's re-review, minor: read up to the worker number it was sent for; kept under the account it was sent on.
        const times = (await codeReadNow(true, sentAs.n)).times ?? {}
        await notFoundNow(sentAs.login)
        notFoundTasks = rememberNotFound(notFoundTasks, sentAs.login, missing, times)
        if (NOT_FOUND_FILE !== null && !isShowOnly) await writeAtomic(NOT_FOUND_FILE, JSON.stringify(notFoundTasks))
        console.log(`B1586: not on this login, sent no more until made again: ${missing.join(', ')} (${timeOf(clock())}).`)
      }
      const byTo = new Map()
      // B880: only the words this hand holds: one given back and taken by another meanwhile is that one's to report.
      for (const message of store.outbox().filter(one => words.includes(one.id) && one.state === 'taken' && one.takenBy === checked.chat)) {
        if (!byTo.has(message.to)) byTo.set(message.to, [])
        byTo.get(message.to).push(message.id)
      }
      let changed = 0
      for (const [to, ids] of byTo) changed += await store.settle(to, { typed: [...sent, ...slow].filter(id => ids.includes(id)), failed: failed.filter(id => ids.includes(id) && !slow.has(id)), why }, clock())
      if (changed > 0) readState.reset()
      return { ok: true, result: { settled: changed } }
    }),
    // Redesign Part 1: the mod's report of its turn state the moment it changes; refused as a take is.
    report: counted(async body => {
      const { checked, state: reportState } = await checkFresh(body)
      if (seen !== null && typeof body?.chat === 'string' && (checked.ok || checked.status === 409)) (checked.ok ? seen.shown : seen.other)[body.chat.trim().slice(0, 80)] = clock()
      noteRefused(body, checked)
      noteMod(body, checked)
      const answered = await keepReport(body, checked, () => answerReport(reports, body, checked, clock(), appOfShown(reportState, checked)))
      // F17 review 1, 2: a carrier's turn on its carry word began.
      if (checked.ok) await carryBegunBy(checked.chat)
      return answered
    }),
    // 2026-10-28 (the person: "'which chat you' are by session id even seems more robust"): a chat's mod asks by its session
    // id who it is: the name and role the board shows it under (the app's chat list, as a refused take names it), and the
    // session its card is filed under when that is another (a chat cleared in a new process). It reads and writes nothing;
    // it counts as a call of the mod (`seen`, its version), also for a session the board shows under no name.
    whoami: counted(async body => {
      const session = whoamiSession(body)
      let state = readState.last() ?? await readState()
      // As `checkFresh`: a session the board shows under no name may be a chat the app just made or moved: the state is read
      // anew once in a while before the answer is "no chat".
      // The person's test (2026-10-28 11:08): a chat started anew asked at its start, 0.3 s before its first prompt, while the
      // app had not yet written the new session into its list; a second read only 30 s on left that prompt unnamed. A session
      // the board shows under no name is read anew at most once a second.
      // B978: for its first 30 s unnamed; after that at most once in 30 s (a side chat outside the board's list asks on every
      // tool call: 122 of 372 rebuilds in 16 min on the live board). And a state read less than a second ago, or about to be
      // read, is new enough: it is not thrown away for everyone else.
      if (session !== null && whoamiOf(state, session) === null) {
        const since = whoMissSince.get(session) ?? clock()
        whoMissSince.set(session, since)
        const every = clock() - since < FRESH_MS ? WHO_FRESH_MS : FRESH_MS
        if (clock() - (freshWho.get(session) ?? -Infinity) >= every) {
          freshWho.set(session, clock())
          for (const [one, at] of freshWho) if (clock() - at >= 2 * FRESH_MS) { freshWho.delete(one); whoMissSince.delete(one) }
          if (clock() - readState.readAt() >= WHO_FRESH_MS && readState.readAt() !== -Infinity) readState.reset()
          state = await readState()
        }
      } else if (session !== null) whoMissSince.delete(session)
      const name = session === null ? null : whoamiOf(state, session)
      if (session !== null) {
        if (name !== null) noteMod(body, { ok: true, chat: name })
        noteWhoami(seen, session, name, clock())
      }
      const card = name === null ? null : await cardFiledUnder(chatsFolderOf(config), { name, session, shown: shownSessions(state) })
      return answerWhoami(state, body, card)
    }),
    typed: counted(async body => {
      // B1502 (chat 1's review): the mod's outcome and clear stages come from the chat's NEW session right after its clear, maybe
      // while the state still shows the old one (a build begun before the card moved): its card chain makes it the chat, as for a
      // work call, so the outcome is not refused and lost.
      const typedState = await readState()
      const checked = checkTyped(body, typedState, checkTake(body, typedState).ok !== true && await movedCall(body, typedState))
      noteMod(body, checked)
      if (!checked.ok) return checked
      if (await store.settle(checked.chat, checked, clock()) > 0) readState.reset()
      // T8.5: an envelope's outcome, once (D): settled, and the worker's decision runs at once (a failed set takes its task
      // back now, not after a clock). The lazy clear (D1): the clear's stages as they happen (`stages`, top-level beside
      // `handover`), alone or with the outcome, merged in the same turn as the settle, so two quick posts never lose each other.
      const outcome = outcomeOf(body?.outcome)
      // Whenever `stages` came as a list the answer says `staged` (false: none taken), so the mod tells "dropped" from an older board.
      const hasStages = Array.isArray(body?.stages)
      const stages = stagesOf(body?.stages, clock())
      if (typeof body?.handover === 'string' && (outcome !== null || hasStages)) {
        const done = await handoverTurn(workDir ?? HERE, async () => ({
          staged: stages === null ? false : await addStages(store, checked.chat, body.handover, stages),
          settled: outcome === null ? false : await settleEnvelope(store, checked.chat, body.handover, outcome, clock()),
        }))
        if (done.staged || done.settled) readState.reset()
        if (done.settled) await decideFor(checked.chat, body?.mod ?? null, { kind: 'pass' })
        return { ok: true, result: { settled: done.settled, ...(hasStages ? { staged: done.staged } : {}) } }
      }
      return { ok: true, result: {} }
    }),
    game: async body => {
      const gameState = await readState()
      const checked = checkGame(body, gameState)
      if (!checked.ok) return checked
      if (isDemo) return { ok: false, status: 409, why: 'This is the demo: it starts no game.' }
      // B197: how the game starts is the project's to say.
      if (checked.action === 'start' && config.runGame.length === 0) return { ok: false, status: 409, why: 'The board\'s settings name no command that starts the game ("runGame"): examples/config.json has one for a Vite game.' }
      if (checked.action === 'stop') {
        games.stop(checked.path)
        readState.reset()
        return { ok: true, result: { url: null } }
      }
      try {
        // A folder keeps its port from one start to the next, so the game finds what it saved in the browser.
        // Chat 1's core review of B1579: from the state's own list of the folders (made in its thread), never git on the loop.
        const place = folderPlace(gameState, checked.path)
        // B319: inside its project's range, which no other project's board uses.
        const url = await games.start({ path: checked.path, port: gamePortFor(config.gamePort, place) })
        readState.reset()
        // B675: a page of the game: only a file the game's folder holds.
        if (checked.page !== undefined) {
          if (!existsSync(join(checked.path, `${checked.page}.html`))) return { ok: false, status: 409, why: `The game on ${checked.branch} has no ${checked.page}.html page.` }
          return { ok: true, result: { url: new URL(`/${checked.page}.html`, url).href } }
        }
        return { ok: true, result: { url } }
      } catch (error) {
        // The reason is the board's own, or the last line of the game's own tools: never words from a chat.
        return { ok: false, status: 502, why: error instanceof Error ? error.message : 'The game did not start.' }
      }
    },
  })

  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => process.exit(0))
  process.on('exit', code => {
    // Signals change 1: why the board ended, for the next start's gap line (a board that records, once it listened).
    // F10: the sign names the start it belongs to (`started`), so the watcher tells a stale sign from the last board's (G4).
    // Shut down: the person's stop (`by: 'command'`), which holds the board down (src/shutdown.mjs `shutdownSign`).
    if (isUp && !isDemo && historyFrom === undefined) writeStop(join(HERE, 'data', 'stop.json'), stopBy === 'command' && code === 0 ? shutdownSign({ at: clock(), started: startedAt }) : { at: clock(), why: stopWhy({ code }), started: startedAt })
    games.stopAll()
    // A picture that is being made ends with the board, and its folder under the temporary folder goes with it.
    making?.stop()
    if (typeof making?.dir === 'string' && making.dir.includes('worker-board-design-')) rmSync(making.dir, { recursive: true, force: true })
  })

  // Where the mod finds the board. The file goes when the board does, so no chat asks a board that is gone.
  const noteFile = chatFile(config, 'board.json')
  process.on('exit', () => {
    try {
      if (bridgeKey !== null && JSON.parse(readFileSync(noteFile, 'utf8')).key === bridgeKey) rmSync(noteFile)
    } catch {
      // Not there, or another board's by now.
    }
  })
  /**
   * True when the file names another board that still delivers: it takes the key the file holds. The chats are
   * that board's, and stay so. A board that is gone, or one that was started anew and only shows, has let go.
   */
  async function isTaken() {
    try {
      const note = JSON.parse(await readFile(noteFile, 'utf8'))
      const other = new URL(note.url)
      if (other.hostname !== HOST || Number(other.port) === config.port) return false
      const answer = await fetch(new URL('/api/bridge/take', other), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Board-Key': String(note.key) },
        body: '{}',
        signal: AbortSignal.timeout(1500),
      })
      return answer.status !== 403 && answer.status !== 404
    } catch {
      return false
    }
  }
  /**
   * Writes where the mod finds this board, unless another board still delivers. 2026-11-13: tried until it is written (src/bridgeClaim.mjs,
   * a backoff up to a minute; a rename refused once at 20:59 had left the note unwritten and its line failing for over an hour), and its
   * success ends the failure: the line says "answers will not reach the chats" only while the note really is missing or stale.
   */
  let claiming = null
  /** Resolves after the claim's FIRST try (the note written, or one refusal): the start and the loops' gain wait for that alone. */
  function claimBridge() {
    if (bridgeKey === null || config.project === '') return Promise.resolve()
    if (claiming === null) claiming = claimUntilWritten({
      isTaken: async () => {
        if (!(await isTaken())) return false
        console.error('Another worker board already delivers to the chats (.claude/board.json): answers given on this one will not arrive.')
        return true
      },
      write: async () => {
        await mkdir(chatFile(config), { recursive: true })
        await writeAtomic(noteFile, bridgeNote({ port: config.port, key: bridgeKey, at: clock() }))
      },
      onFailed: (error, tries) => {
        // B467: shown on the page too, until it is written: the chats cannot find the board.
        loops.failed('bridge-note', error)
        if (tries === 1) console.error('The board could not write .claude/board.json: answers will not reach the chats until it is written (tried again).')
      },
      onSucceeded: () => loops.succeeded('bridge-note'),
      isClosing: () => isClosing,
    })
    const claim = claiming
    void claim.done.then(() => { if (claiming === claim) claiming = null }, error => loops.failed('bridge-note', error))
    return claim.first
  }
  void sweepBeside(noteFile)
  // B488: this process gains the loops when the one that ran them ended: it reads again what that one wrote (the
  // outbox and the notes of what was sent and seen), so it sends nothing twice and writes no old state over a new
  // one, and the mod finds it at once.
  // B529: and the journal of the chat logs, whose open logs it finishes (a holder that died left them).
  // B1721: and every file of the start (`readStartFiles`): the start's read that failed is owed, and is this read. B1864: the files are
  // in two tables (`roundReads`, `lazyReads`) and two named entries (the ideas, the wake record), walked by the gain's read and by the
  // owed read of a process without the loops (`readOwedFiles`) alike.
  const REQUESTS_FILE = join(HERE, 'data', 'work-requests.json')
  const CLICKS_FILE = join(HERE, 'data', 'clicks.jsonl')
  const CHAT_LOGS_FILE = join(HERE, 'data', 'chat-logs.json')
  /** B1721: a read of one of the start's files through its keeper's own load (`load()` throws when it can't be read): owed while it fails. */
  const loadOwed = async (file, load) => {
    try {
      await load()
      owe(file, null)
    } catch (error) {
      owe(file, typeof error?.code === 'string' ? error.code : 'not readable')
    }
  }
  /**
   * B1721: the files read only at their first use (the work calls' answers, the clicks, the journal of the chat logs), read at the
   * start, so one that can't be read is owed before anything uses it.
   */
  /** B1864 (one rule, one place): the files read at first use, `{ file, load }` (`load` throws when it can't read), walked by both reads. */
  const lazyReads = [
    { file: REQUESTS_FILE, load: () => requests.reload() },
    ...(!isShowOnly && workWriters !== null ? [{ file: CLICKS_FILE, load: () => clicks.load() }] : []),
    ...(chatLogs === null ? [] : [{
      file: CHAT_LOGS_FILE,
      load: async () => {
        await chatLogs.reload()
        await chatLogs.load()
      },
    }]),
  ]
  const readLazyFiles = async () => {
    if (isDemo || historyFrom !== undefined) return
    for (const { file, load } of lazyReads) await loadOwed(file, load)
  }
  /**
   * B1721: reads every file of the start but the store's into the memory again: at each gain (the board that ran the loops wrote
   * them last, so what this one read at its start is old) and as the start's owed read. A file that can't be read changes nothing
   * of what is known, and is owed: the gain fails, so nothing writes over it, and the next check reads it again.
   */
  const readStartFiles = async ({ afterOther = false } = {}) => {
    if (isDemo || historyFrom !== undefined) return
    await readRoundFiles()
    // Round 2 (chat 1's review, 1): the ideas and the wake record are read again only when owed, or after another process's hold
    // (src/supervisor/loop.mjs `replacesOnGain`); a gain of its own (one failed lock check) keeps what this process holds. Round 3:
    // the ideas merge (src/ideas.mjs `reread`: one being made or not on file stays); the wake record: the file first, and it wins.
    if (typeof ideas.reread === 'function' && replacesOnGain({ isOwed: owedFiles.has(basename(IDEAS_FILE)), afterOther })) {
      const value = await kept(IDEAS_FILE, undefined, null, { isOwed: true })
      if (!owedFiles.has(basename(IDEAS_FILE))) ideas.reread(value)
    }
    const readsWakes = wakesSave !== null && replacesOnGain({ isOwed: owedFiles.has(basename(WAKES_FILE)), afterOther })
    // A gain of its own: a change not saved yet (the saver waits a moment, or its save failed) is saved; the file is not read.
    if (wakesSave !== null && !readsWakes) await wakesSave.flush()
    if (readsWakes) {
      // Round 3 (chat 1's check, 2): the file first, never this process's record written over the other's before it is read.
      const read = await readWakes(WAKES_FILE, clock())
      if (typeof read.code === 'string') owe(WAKES_FILE, read.code)
      else {
        owe(WAKES_FILE, null)
        if (read.setAside !== null) setAside.push({ file: basename(WAKES_FILE), aside: basename(read.setAside), why: null })
        takeWakes(read.record)
      }
    }
    await readLazyFiles()
  }
  /** B1721 round 3: the wake record read from the file takes the place of this process's (B1864: one place, the gain's and the owed read's). */
  const takeWakes = record => {
    // A change of its own not saved yet: the file wins (no merge of spells is simple), and one line names what goes.
    if (!wakesSave.isSaved()) console.error(`Wake record: the change this board had not saved yet is dropped, the other board's file wins (${wakesDiff(wakes, record)}).`)
    // In place: the wake pass and the state hold this object.
    for (const key of Object.keys(wakes)) delete wakes[key]
    Object.assign(wakes, record)
    wakesSave.forget()
    if (Number.isFinite(wakes.courierAt) && !(lastCourierAt > wakes.courierAt)) lastCourierAt = wakes.courierAt
  }
  /**
   * B1864: the owed read of a board process that does not run the loops (its look, beside the store's reload; src/owedRead.mjs): only
   * the start files still owed, each applied only while still owed and another process holds the loops, so a gain that lands meanwhile
   * reads them itself. It writes nothing: no wake save, nothing moved aside (a torn file stays owed, `keepAside` false); Main's line,
   * the clear-only sweep and the start-up check stay the gain's. The lazy files' keepers read into themselves as they load (a read only).
   */
  const readOwedFiles = async () => {
    if (isDemo || historyFrom !== undefined || owedFiles.size === 0) return
    const json = file => async () => {
      const read = await readKept(file, clock(), undefined, { keepAside: false })
      return typeof read.code === 'string' ? { code: read.code } : { value: read.value }
    }
    const load = run => async () => {
      await run()
      return { value: null }
    }
    await readOwed({
      isOwed: file => owedFiles.has(basename(file)),
      mayApply: () => ownsLoops.heldByOther(),
      owe,
      reads: [
        ...roundReads.map(({ file, set }) => ({ file, read: json(file), apply: set })),
        ...(typeof ideas.reread === 'function' ? [{ file: IDEAS_FILE, read: json(IDEAS_FILE), apply: value => ideas.reread(value) }] : []),
        ...(wakesSave === null ? [] : [{
          file: WAKES_FILE,
          read: async () => {
            const read = await readWakes(WAKES_FILE, clock(), undefined, { keepAside: false })
            return typeof read.code === 'string' ? { code: read.code } : { value: read.record }
          },
          apply: takeWakes,
        }]),
        ...lazyReads.map(({ file, load: run }) => ({ file, read: load(run) })),
      ],
    })
  }
  /** B1721 round 3: what a wake record has that another has not, in a few words: the chats whose spells differ, and the facts. */
  const wakesDiff = (mine, theirs) => {
    const chats = [...new Set([...mine.wakes.keys(), ...theirs.wakes.keys()])].filter(chat => JSON.stringify(mine.wakes.get(chat) ?? null) !== JSON.stringify(theirs.wakes.get(chat) ?? null))
    const facts = Object.keys(mine).filter(key => key !== 'wakes' && JSON.stringify(mine[key] ?? null) !== JSON.stringify(theirs[key] ?? null))
    return [chats.length === 0 ? null : `chats ${chats.join(', ')}`, facts.length === 0 ? null : facts.join(', ')].filter(Boolean).join('; ') || 'nothing that differs'
  }
  /** B1721: the start's read was owed and works now: Main gets one line (`since` the first failure, `owed` what failed). */
  const tellMainRead = async (owed, since) => {
    const now = clock()
    // Round 2 (chat 1's review, 4): a state that can't be read now is no "no main chat": the gain fails and the line is tried again.
    const main = await readState().then(state => state?.restart?.main ?? null, error => {
      loops.failed('start-read-line', error)
      throw Object.assign(new Error(`Main's line waits: the state could not be read (${error?.message ?? error})`), { code: UNREAD })
    })
    const text = `Note from the worker board: it could not read its messages (${owed.map(one => `${one.file}, ${one.code}`).join('; ')}) from ${hhmm(since)} to ${hhmm(now)} (${Math.max(1, Math.round((now - since) / 60_000))} min). It sent and wrote nothing meanwhile, and goes on now. Please tell chat 1.`
    console.error(text)
    if (main === null) return
    loops.succeeded('start-read-line')
    await store.sayKept([{ id: randomBytes(8).toString('hex'), at: now, to: main, text, state: 'waiting' }])
  }
  /** B1721: whether the start-up check ran; one whose start's read was owed runs it once the read works. */
  let startChecked = false
  /**
   * B1721: the stretch in which a file was owed, for Main's one line once every file is read: since its first failure, with every file
   * that failed in it (by name, its last code). A file may come free and be held again meanwhile (a virus scanner after the holder):
   * the stretch ends only once all are read.
   */
  const owedSpan = owedStretch()
  const noteOwed = () => owedSpan.note(owedNow())
  gainedLoops = async ({ afterOther = false } = {}) => {
    // Chat 1's last check: before the first await of a gain after another's hold, no wake save of this process's older record may
    // still start or run: it would land over the other's file before readStartFiles reads it.
    if (afterOther) await wakesSave?.pause()
    noteOwed()
    let failure = null
    try {
      await store.reload?.()
    } catch (error) {
      failure = error
    }
    await readStartFiles({ afterOther })
    noteOwed()
    if (owedNow().length > 0) {
      const error = Object.assign(new Error(`${owedWhy()} (since ${hhmm(owedSpan.since())})`), { code: UNREAD })
      loops.failed('start-read', error)
      throw error
    }
    if (failure !== null) throw failure
    const wasOwed = owedSpan.open()
    if (wasOwed) loops.succeeded('start-read')
    // Round 2 (chat 1's review, 4): the stretch ends only once its line is said; a line that could not be made keeps it for the next gain.
    if (await owedSpan.end(({ since, files }) => tellMainRead(files, since))) {
      // The lone-clear sweep the start could not run on an outbox it had not read.
      if (!isShowOnly) await closeClearOnly(store, clock()).catch(error => loops.failed('clear-only-sweep', error))
    }
    finishedSeen = await kept(FINISHED_FILE)
    taskTimes = await kept(TASK_TIMES_FILE) ?? taskTimes
    await spending.load()
    readState.reset()
    if (chatLogs !== null) void chatLogs.resume().catch(error => loops.failed('chat-logs', error))
    // 2026-11-13 (chat 1): the FIRST try alone is waited for (the note is there for the chats before the loops run, as before); the
    // tries after a refusal run on their own, so a lasting refusal holds the loops' gain no more than one write.
    await claimBridge()
    if (wasOwed && !startChecked && checker !== null) {
      startChecked = true
      void readState().then(() => checker.start('start')).catch(error => console.error(`Check: ${error.message}`))
    }
  }
  // B1721: read before the server answers, so a file that can't be read is owed before any call uses it.
  await readLazyFiles()
  // Signals change 5: the port was held since the start (`holdPort`); from here the board's own server answers, and the
  // keeper hears that this board is up: only a board that was up is started again after a crash.
  held.serve(server)
  void (async () => {
    isUp = true
    toKeeper({ up: true })
    // F10: when this board started (data/started.json), for the watcher's reading of a stop sign (src/boardWatcher.mjs).
    if (!isDemo && historyFrom === undefined) void writeUnflushed(join(HERE, 'data', 'started.json'), JSON.stringify({ at: startedAt, pid: process.pid })).catch(error => loops.failed('started-file', error))
    // B529: the loops' first owner finishes the open chat logs; one that gains the loops later does it then.
    const owns = await ownsLoops()
    if (owns) void chatLogs?.resume().catch(error => loops.failed('chat-logs', error))
    if (bridgeKey !== null && config.project !== '') {
      // The first try alone (chat 1): the note is written before the start goes on (the tests read it right after the start), and a
      // lasting refusal holds the start no more than one write; the tries after it run on their own.
      if (owns) await claimBridge()
      // B1721, B1864: a start whose read is owed says so, unless another board process runs the loops: then that one (`loopNo`).
      else console.error(await loopNo('start'))
    }
    // The start-up check (2026-11-05): once, when the first state can be read; it does not wait for the board's other looks.
    if (owns && checker !== null) {
      startChecked = true
      void readState().then(() => checker.start('start')).catch(error => console.error(`Check: ${error.message}`))
    }
    // B319: listening, it keeps its port and games' range for its project in the PC's list of boards.
    if (isHome && historyFrom === undefined) await register().catch(error => console.error(`The list of boards could not be written: ${error.message}`))
    console.log(`Worker board: http://${HOST}:${config.port}/${isDemo ? '  (demo data)' : historyFrom === undefined ? '' : '  (shows another board\'s history, records none)'}`)
    if (chosen.why === 'moved') console.log(`  Port ${homePort} belongs to the board of ${chosen.holder ?? 'another program'}: this project's board has ${config.port}, its games ${config.gamePort} up.`)
    else if (chosen.why === 'kept') console.log(`  Port ${config.port} is this project's own in the PC's list of boards (${boards}); config.json asks for ${homePort}.`)
    // B135: which of the Claude app's folders it reads, found by itself or set.
    if (!isDemo) console.log(`  The Claude app's chats: ${config.appSessions || '(none found: set "appSessions")'}${typeof config.appFolder === 'string' ? ' (found by itself)' : ''}`)
    if (chosen.why === 'own' || chosen.why === 'new') console.log(`  Port ${config.port} is this folder's own (data/port.json); the board in the main folder has ${homePort}.`)
  })()

  // B454: a new server version is started by the board itself at a safe moment; until then the page says what it waits for,
  // and after 10 minutes without one the note on top asks for the person's click as before (B142).
  if (!isDemo && canRestart) {
    const lookAtUpdate = () => loops.run('self-update', async () => {
      if (isClosing) return
      const version = await versionNow()
      const state = await readState()
      const blockers = blockersOf({
        now: clock(), outbox: store.outbox(), checks: runningChecks.size, isReconciling: reconciling !== null,
        logs: chatLogs === null ? 0 : (await chatLogs.pending()).length, calls: callsNow, lastLogAt, isPaused: isHolding(state.pause),
        reported: reportedNotLogged({ items: itemsOf(await work()), now: clock(), loggedAt }),
        personActive: pagesActive.personActive(clock()),
      })
      const seen = selfUpdate.look({ isNewer: version.isServerNewer === true, canRestart, blockers })
      updateShown = seen.shown
      if (!seen.restart) return
      const done = await restartNow()
      if (!done.ok) {
        // Refused because a restart is under way already (land.ps1's POST came first): no refusal to remember, the board leaves.
        if (isClosing) return
        selfUpdate.refused(done.why)
        updateShown = selfUpdate.look({ isNewer: true, canRestart, blockers: ['the new version'] }).shown
        return
      }
      console.log('Restart: the new version of the board starts by itself.')
      done.after?.()
    })
    setInterval(lookAtUpdate, 3000)
  }

  // T13 part 4: the board opens a chat when none runs and work waits: its own timer, once a minute and once 10 s after the
  // start (not at every refresh), and at once after Resume all (above). Never on the demo or a board that only shows.
  if (!isDemo && bridgeKey !== null && !isShowOnly) {
    const lookToOpen = () => loops.run('opener', () => wakePass())
    setTimeout(lookToOpen, OPEN_FIRST_MS)
    setInterval(lookToOpen, OPEN_CHECK_MS)
    // The wait line (T22, the review of 2026-11-02, 2a): the turns and results the lines see are kept on their words also while
    // no page asks for the state (a turn that ended at night is still "answered" in the morning, never "on it" again).
    setInterval(() => void keepWaitsNow(), WAITS_KEEP_MS)
  }

  if (!isDemo && historyFrom === undefined) {
    // B826 (X109): one look at a time: a tick while the last look still runs (a slow CPU) starts none, so no two looks
    // say the same word; one that runs over 10 min shows as failing and the next tick runs again (loops.mjs `single`).
    const look = () => isClosing ? Promise.resolve() : loops.single('look', () => ownsLoops().then(async owns => {
      // B488: a board process that does not run the loops reads what the one that does has written, and shows it.
      if (!owns) {
        // B1721 round 2 (chat 1's review, 5): an owed read this reload pays is noted first, so the gain later still says it to Main.
        noteOwed()
        // B1717: a file that could not be read keeps what was known and shows in this loop; what was read is shown all the same.
        try {
          await store.reload?.()
        } finally {
          // B1864: and the start's other files it still owes, once per look, only while one is owed and another process holds the
          // loops (`readOwedFiles`): a process without the loops never gains, so this is its owed read. It writes nothing.
          try {
            if (owedFiles.size > 0 && ownsLoops.heldByOther()) await readOwedFiles()
          } finally {
            readState.reset()
          }
        }
        return
      }
      // B1668: the words no sender sends again and that could not be written are written again; until then nobody can take them.
      await loops.run('kept-words', () => store.writeKept())
      // B1704: a loop of its own: the instruction of each typed word that is on file and has none yet (a failed filing, or a stop in between).
      await loops.run('typed-instructions', () => fileTypedInstructions())
      const state = await readState()
      await tick(store, state, clock())
      // B446: a loop of its own: its failure shows and is logged, and the look goes on.
      await loops.run('measure', () => measureTasks(state))
      // Stability (2026-11-05): one line a minute of the free workers beside a ready step they could take (src/stability.mjs).
      if (keepMinute !== null) {
        await loops.run('stability', async () => {
          const items = (await work())?.items ?? new Map()
          await keepMinute(state, items, state.chatPrefix ?? '')
          await keepStability?.(state, items)
        })
      }
      // B1619: the leave of the workers marked "Finish its task, then remove": a loop of its own, so its failure shows.
      await loops.run('leave', () => leaveNow(state))
      // B155: the steps it sees ticked for the first time, with when. B301: only from a store it can read, and with
      // the store's own time of each step's move to done.
      const next = seenFromState(finishedSeen, state, clock())
      if (next !== finishedSeen) {
        await writeAtomic(FINISHED_FILE, JSON.stringify(next))
        finishedSeen = next
      }
      // B173: the Advisor's rounds, typed into its chat on the board's clock. Only the board that delivers, and only
      // while there is an Advisor; a chat that is not running is started through the main chat, as for a message.
      // B288: not while a round runs (one the person asked for a moment ago): the clock's comes at a later look.
      if (bridgeKey !== null && (state.advisor ?? null) !== null && state.advisor.roundRuns !== true) {
        const now = clock()
        const week = state.limits?.week ?? null
        const next = roundsNow({
          now, kept: roundsKept, morningRound: config.morningRound, weeklyRound: config.weeklyRound, skipPercent: config.morningSkipPercent,
          weekReset: week?.resetsAt ?? week?.resetAt ?? null, fiveHour: state.limits?.fiveHour?.used ?? null,
        })
        if (next.round !== null) {
          const message = { id: randomBytes(8).toString('hex'), at: now, to: state.advisor.name, ask: null, step: null, title: null, version: null, verdict: null, command: 'round', round: next.round, text: roundText(next.round, { board: HERE, config, focus: state.focus ?? null }), state: 'waiting' }
          await store.say(message)
          readState.reset()
        }
        if (JSON.stringify(next.kept) !== JSON.stringify(roundsKept)) {
          await writeAtomic(ROUNDS_FILE, JSON.stringify(next.kept))
          roundsKept = next.kept
        }
      }
      // B285: steps are refined before they go into a queue. The board sends a step to the Advisor by itself, one at a
      // time; lets a held queue ask go to the main chat once its step is refined; and tells the main chat when a step it
      // queued unrefined is refined. Only the board that delivers.
      if (bridgeKey !== null && state.bridge?.isMissing !== true) {
        const now = clock()
        const begun = firstLook(refineKept, state)
        const due0 = begun === null ? { release: [], drop: [], refine: null, notice: null, kept: null } : refineWhenDue(state, sentNow(), begun, now)
        // F23 review 7: no new refine while the Advisor's board link is gone (one held refine is enough; the gate would open every 30 min).
        const due = (state.advisor?.modGone ?? null) !== null ? { ...due0, refine: null } : due0
        if (due.kept !== null && JSON.stringify(due.kept) !== JSON.stringify(refineKept)) {
          await writeAtomic(REFINE_FILE, JSON.stringify(due.kept))
          refineKept = due.kept
        }
        for (const id of due.release) await store.update(id, { state: 'waiting', at: now, releasedAt: now })
        for (const id of due.drop) await store.update(id, { state: 'dropped' })
        for (const words of [due.refine, due.notice]) {
          if (words === null) continue
          const message = { id: randomBytes(8).toString('hex'), at: now, ...words, state: 'waiting' }
          await store.say(message)
        }
        if (due.release.length + due.drop.length > 0 || due.refine !== null || due.notice !== null) readState.reset()
      }
      // 2026-10-26 (the crash at 09:16): a worker that holds a step and is known not to run gets the board's word to resume it,
      // so the wake-up below has a chat that runs start it, or the page says nobody runs (say.mjs resumesDue). Also while no
      // chat has called the board yet (a rebooted PC): the word then waits, and the page line says why. Only the board that delivers.
      if (bridgeKey !== null) {
        const now = clock()
        const resumes = resumesDue(state, sentNow())
        for (const resume of resumes) await store.say({ id: randomBytes(8).toString('hex'), at: now, ...resume, state: 'waiting' })
        if (resumes.length > 0) readState.reset()
        // B739 (X91): a worker that reported its step and ended its turn with background work still running is told once.
        const running = reportedBackgroundDue(state, sentNow(), now)
        for (const words of running) await store.say({ id: randomBytes(8).toString('hex'), at: now, ...words, state: 'waiting' })
        if (running.length > 0) readState.reset()
        // B742 (X95, X96): the week reached the person's stop line: each working worker is told once to bring its work to a safe point.
        // B758 (X99): so does the 5-hour limit's stop line, while its reset is far off: the same word once per window, with the time it goes on.
        // B812 (X109): checked and put in the outbox in one go, so a look that runs beside this one says none again.
        const stops = await sayStopWords(state, store, sentNow, now, () => randomBytes(8).toString('hex'))
        if (stops.length > 0) readState.reset()
        // B1307 (F40): a late wait on a side chat: one word to that chat by a hand (its app id from the local side-chats.json, the one the
        // app lists under the board's account), checked against the outbox and said in one go; none found: the record of why, so the
        // person's card comes at once. A word whose wait ended, or that no hand sent within 10 min of running time, is closed (state.mjs).
        if (!isHolding(state.pause)) {
          let sides = 0
          for (const { id, why } of state.sideWordsClose ?? []) if (await store.close(id, 'dropped', why, now)) sides += 1
          // F63: a side word is stamped once when this look sees a limit full (`fullAt`, a word still to go) and once when it sees it
          // back (`backAt`, also a word a hand took or gave back in doubt: its hand window restarts then), each checked against the
          // outbox right before the write (`sideFullMarkOf`).
          for (const { id, mark } of state.sideFullMarks ?? []) {
            const fresh = sideFullMarkOf({ word: store.outbox().find(one => one.id === id), isFull: Number.isFinite(mark?.fullAt), now })
            if (fresh === null) continue
            await store.update(id, fresh)
            sides += 1
          }
          // F53 (b): a card shown because a limit is full is written down once per wait, checked against the outbox: keepCard on the
          // word still to go, or a record of its own, so the card stays until the one word went (a restart too).
          for (const one of state.sideCardsKept ?? []) {
            const key = sideKeyOf(one.id, one.wait)
            const keep = sideKeepOf({ side: { full: true }, word: sideWordOf(store.outbox(), key), kept: sideKeptOf(store.outbox(), key) })
            if (keep === null) continue
            if (keep.word === null) await store.say({ id: randomBytes(8).toString('hex'), ...sideKeptFor({ late: one, worker: one.chat, wait: one.wait, now }) })
            else await store.update(keep.word, { keepCard: true })
            sides += 1
          }
          const due = (state.sideWordsDue ?? []).filter(one => sideWordOf(store.outbox(), sideKeyOf(one.id, one.wait)) === null)
          if (due.length > 0) {
            const chats = sideChatsOf((await readHead(localFile(config, SIDE_CHATS_FILE), 16 * 1024).catch(error => { loops.failed('side-chats', error); return null }))?.text ?? '')
            const folders = await readAccountFolders(config.appSessions, { keep: appChatsKeptOf(config) }).catch(error => { loops.failed('side-chats-folders', error); return null })
            const whereOf = folders === null ? null : id => listedWhere(id, folders, { account: state.account?.board ?? null })
            for (const one of due) {
              if (sideWordOf(store.outbox(), sideKeyOf(one.id, one.wait)) !== null) continue
              const word = sideWordFor({ late: one, worker: one.chat, wait: one.wait, found: sideSessionOf(one.who, chats, whereOf), now, overdue: one.overdue === true })
              await store.say({ id: randomBytes(8).toString('hex'), ...word })
              console.log(`B1307: ${word.state === 'waiting' ? `a word to ${one.who} about ${one.chat}'s late wait on ${one.id}` : `no word to ${one.who} about ${one.id} (${word.why})`} at ${timeOf(now)}.`)
              sides += 1
            }
          }
          if (sides > 0) readState.reset()
        }
      }
      // Signals change 4: words that wait for a chat that is not running are the wake procedure's need (src/wake.mjs), no
      // start word by the clock any more. Only the board that delivers.
      if (bridgeKey !== null && state.bridge?.isMissing !== true) {
        const now = clock()
        // B577: a chat whose session was stopped takes nothing until it gets input: the main chat is asked once per stop
        // to wake it by its session id.
        const wakes = wakesStopped(state, stoppedChats(store.outbox(), state), store.outbox(), timeOf)
        for (const one of wakes) await store.say({ id: randomBytes(8).toString('hex'), at: now, ...one, state: 'waiting' })
        if (wakes.length > 0) readState.reset()
      }
      // B491: the open brainstorm question whose title the board refuses (over 12 words, or none) goes back to the
      // Advisor at once, once for each wording. Only the board that delivers, and only while there is an Advisor.
      // The Product owner (2026-10-31): a talk's fix and stranded words go to the talk partner, the owner when there is one.
      const talker = talkPartnerOf(state)
      if (bridgeKey !== null && talker !== null) {
        const now = clock()
        // B716: and the open question of a talk that cannot reach the person, once for each question.
        for (const words of [...fixesToTell(state.brainstorms?.threads, store.outbox(), talker), ...strandedToTell(state.brainstorms?.threads, store.outbox(), talker, state.goals?.nodes ?? null, state.brainstorms?.asks ?? [])]) {
          const message = { id: randomBytes(8).toString('hex'), at: now, ...words, state: 'waiting' }
          await store.say(message)
          readState.reset()
        }
      }
      // The Product owner (2026-10-31, T12): the list names one and no chat of it is on the board: a hand runs its own routine.
      const ownerStart = bridgeKey === null || config.project === '' ? null : ownerStartWords({ state, outbox: store.outbox(), now: clock(), folder: routineFolderOf(config), isPaused: isHolding(state.pause) })
      if (ownerStart !== null) {
        await store.say({ id: randomBytes(8).toString('hex'), at: clock(), ...ownerStart, state: 'waiting' })
        readState.reset()
      }
      // B124: the main chat alone in the list is asked for workers, once. Only the board that delivers asks.
      const ask = bridgeKey === null ? null : spawnWhenAlone(state, store.outbox(), store.lines())
      if (ask !== null) {
        await store.say({ id: randomBytes(8).toString('hex'), at: clock(), ...ask, state: 'waiting' })
        readState.reset()
      }
    }))
    look()
    setInterval(look, TICK_MS)
  }

  // B300: the reconciler at every refresh: the server's moves through the work API, and
  // each chat's line that a step is its own, once (src/work/deliver.mjs). Only a board that writes the store: the one
  // that delivers, or a copy with a store of its own (whose outbox no chat takes from).
  if (!isDemo && historyFrom === undefined && workWriters !== null) {
    /** The review of Pause 2: the main chats the board typed "resume" into by itself, per resume (its since). */
    const retyped = new Set()
    /** P5 (src/stillTrue.mjs): what the re-check of the person's lists found on the passes before (its hysteresis), for this board process. */
    const stillTrueMemory = new Map()
    // Redesign Part 2 (2026-10-25): one pass at a time; a call while one runs (the refresh, a chat's idle report) makes
    // one more after it (work/again.mjs), so no idle report is lost and two passes never run side by side (principle 5).
    const reconcilePass = async () => {
      if (isClosing) return
      let finish = () => {}
      reconciling = new Promise(done => { finish = done })
      // B1907: the pass is counted (loops.pass: its health stays with the succeeded/failed below), ok only when it ran to its end.
      const endPass = loops.pass('reconcile')
      let ranThrough = false
      try {
        // B488: only the board process that runs the loops reconciles (a refused one leaves it to the next refresh)
        if (!(await ownsLoops())) return
        const state = await readState()
        // B313: a chat renamed (its session under another name) takes its open items along, once.
        const renamed = await followRenames({
          dir: workDir, chats: [...(state.chats ?? []), ...(state.advisor ? [state.advisor] : []), ...(state.advisorHelper ? [state.advisorHelper] : []), ...(state.supervisorChat ? [state.supervisorChat] : [])].map(chat => ({ session: chat.session, name: chat.name })),
          apply: body => workAction(body, 'server'), now: clock(), prefix: state.chatPrefix ?? '',
        })
        if (renamed.moved.length > 0) {
          work.reset?.()
          readState.reset()
        }
        // Pause and resume (spec 2026-10-18): once every chat holding a step has started a turn since Resume all, the
        // board sets running, and the banner goes. 2026-10-19: or 20 minutes after Resume all, whichever is first; the
        // banner then names for an hour who did not start, as information. B1611: a board that wakes chats waits for its
        // own first wake pass that counts (about a minute after its start) before it takes "every chat has started".
        if (resumeEnds(state.pause, clock(), { wakeLooked: wakeLooked || !wakesChats })) {
          const set = await workAction({ action: 'resumed' }, 'server')
          if (set.ok && set.result.changed !== false) readState.reset()
        }
        // The review of Pause 2: after "Open <main>" its process runs while resuming and it has done nothing: the board
        // types "resume" into it now, once (the bridge is there then; the state's `typedAt` says it went).
        const retype = isShowOnly ? null : resumeRetypeTo(state)
        if (retype !== null && sayNow !== null && !retyped.has(`${retype} ${state.pause.since}`)) {
          retyped.add(`${retype} ${state.pause.since}`)
          const typed = await sayNow({ to: retype, command: 'resume' }, { isOnce: true })
          if (typed?.ok === true) readState.reset()
        }
        // B360: a recap left alone for its 24 hours approves itself and moves to the closed items. B404: on its own, so
        // an odd recap that makes it throw stops no delivery.
        await loops.run('approve-recaps', async () => {
          const approved = await workAction({ action: 'approve-recaps' }, 'server')
          if (!approved.ok) throw new Error(approved.why ?? 'approve-recaps was refused')
        })
        // B883 (X117): a step in review that nothing else closes gets the person's card (Accept or Send back); a card whose step
        // went on is withdrawn. On its own, so a failure stops no delivery.
        await loops.run('accept-cards', async () => {
          const carded = await workAction({ action: 'accept-cards' }, 'server')
          if (!carded.ok) throw new Error(carded.why ?? 'accept-cards was refused')
        })
        // Pause truth item 3: a popup ask whose step is done, or whose chat has no process (`isRunning === false`, never an unknown
        // one), is withdrawn: nobody is left to withdraw it. On its own, so a failure stops no delivery.
        await loops.run('popup-asks', async () => {
          // Review 2: the Advisor, its helper, the Supervisor chat and the Product owner file popup asks too: they count as chats here.
          const every = [...(state.chats ?? []), ...[state.advisor, state.advisorHelper, state.supervisorChat, state.productOwner].filter(one => one !== null && typeof one === 'object' && typeof one.name === 'string')]
          const gone = chatsWithoutProcess(every)
          const swept = await workAction({ action: 'popup-asks', gone, asking: chatsAsking(every) }, 'server')
          if (!swept.ok) throw new Error(swept.why ?? 'popup-asks was refused')
          if (swept.result.changed === true) readState.reset()
        })
        // The supervisor (spec 2026-10-24): an incident whose fix step is done is fixed; one whose fix was dropped, open again.
        // Only while the supervisor's view holds one being fixed: each work call reads the whole store.
        if (supervisor !== null && supervisor.view(clock()).incidents.some(one => one.state === 'fix')) {
          await loops.run('incidents-fixed', async () => {
            const fixed = await workAction({ action: 'incidents-fixed' }, 'server')
            if (!fixed.ok) throw new Error(fixed.why ?? 'incidents-fixed was refused')
          })
        }
        // F33 (B1256): a landing of a step's own branch ends its recorded wait for the landing, and its owner is told once to report it
        // (src/work/landedWait.mjs). On its own, so a failure stops no delivery.
        await loops.run('landed-waits', async () => {
          if (isShowOnly || workDir === null) return
          const landings = landedLines({ dir: join(HERE, 'data') })
          // The kept work read first: a work call reads the whole store, so it runs only when a step's wait matches a landing.
          const stored = await work()
          if (stored?.ok !== true || stored.exists !== true || ![...stored.items.values()].some(item => landedWaitOf(item, landings) !== null)) return
          const landed = await workAction({ action: 'landed-waits', landings }, 'server')
          if (!landed.ok) throw new Error(landed.why ?? 'landed-waits was refused')
          for (const wake of landed.result.wakes ?? []) await sendWakes({ ok: true, result: { wake } })
          if (landed.result.changed === true) {
            work.reset?.()
            readState.reset()
          }
        })
        // Autopilot (2026-10-31): the board routes the open asks, takes the advice, wakes the main chat for its asks and hands on
        // what waited too long (src/work/autopilot.mjs); on its own, so a failure stops no delivery.
        await loops.run('autopilot', () => autopilotNow(state))
        // T8.5: the sequence's events at the refresh (a ready task for a free worker, the check's end, a pause or a resume,
        // a limit, a new mod, a report gone idle, the net), for every worker on it, after the delivery; on its own, so a failure
        // stops no delivery. B1703 (handoverBoard.mjs `deliverAndPass`): a failed delivery no longer keeps the pass from running, and
        // still fails this look; the pass's failures show as the loop's, after the reads are reset.
        const resetReads = () => {
          work.reset?.()
          readState.reset()
        }
        await deliverAndPass({
          deliver: () => deliverWork({
            state, dir: workDir, assetsDir, outbox: store, apply: body => workAction(body, 'server'), now: clock(), maxChars: config.maxMessageChars,
            newId: () => randomBytes(8).toString('hex'), keep,
          }),
          reset: resetReads,
          runPass: config.handover !== 'sequence' ? null : pass => loops.run('handover', pass),
          pass: async () => handoverPass({ state: await readState(), dir: workDir, outbox: store, apply: body => workAction(body, 'server'), config, installed: (await modNow())?.installed ?? null, now: clock(), newId: () => randomBytes(8).toString('hex'), isPushed, wakes: wakeFacts(), landingNow: () => waitPart('lock', () => runningLanding({ dir: join(HERE, 'data'), now: clock() })), landingsOf: () => landedLines({ dir: join(HERE, 'data') }) }),
        })
        loops.succeeded('reconcile')
        // P5 (2026-11-09): every item on the person's lists re-checks itself with a test the board already has (an ask whose step ended, a wake line
        // of a chat that ran since, a Supervisor's alarm whose incidents are over); what is not true comes down with a record of why. On its own,
        // so a failure stops no delivery.
        await loops.run('still-true', async () => {
          // Never while the board closes (a test's teardown removes its folder under the pass: EBUSY on rmdir).
          if (isClosing || workDir === null) return
          // What the board already read: the kept work read (`work()`, a deep copy only when its kept read ran out) and the state last built.
          const stored = await work()
          if (stored?.ok !== true || stored.exists !== true) return
          const came = await stillTruePass({
            facts: { state: readState.last() ?? await readState(), items: stored.items, outbox: store.outbox(), wakes: wakeFacts(), reports: reports ?? new Map(), now: clock() },
            memory: stillTrueMemory, apply: body => workAction(body, 'server'), log: line => console.error(line), history: lines => store.record(lines),
          })
          // Only what was written in the store changes the page's reading: a wake line's record is a history line alone.
          if (came.some(one => one.kind !== 'wake')) {
            work.reset?.()
            readState.reset()
          }
        })
        // B528: an evaluation that has not ended is asked of the partner again; on its own, so a failure stops no delivery.
        await loops.run('evaluate-again', () => evaluateAgainNow(state))
        // B1669: the goals whose guard waits for the partner's chat; after the evaluations asked again, and never waited for.
        waitingGuardsNow(state)
        // Stop and rethink: the holds of a rethink whose evaluation ended are freed.
        await loops.run('rethink-free', () => rethinkFreeNow(state))
        // B677: the goal demo asked of the partner once every part of the focus is done.
        await loops.run('goal-demo', () => demoNow(state))
        // The backup focus (2026-11-24): the backup becomes the focus once the focus is done.
        await loops.run('backup-focus', () => backupNow(state))
        // T17.1: a next try of the recap's round that turned done is told to the partner (once per step).
        await loops.run('recap-round', () => recapRoundNow(state))
        // Rule 15: a hold the asking chat left alone for 60 minutes of the board's running time ends: the ask goes back to its route. On its
        // own, so a failure stops no delivery; the word to the chat is the normal wake.
        // Only when the state this pass read shows a held ask (its quiet `held` line): with nothing held the call would be a full work call every 10 seconds.
        await loops.run('holds-ended', async () => {
          if (!heldIn(state)) return
          const ended = await workAction({ action: 'holds-ended', gaps: gapsNow(store, clock()) }, 'server')
          if (!ended.ok) throw new Error(ended.why ?? 'holds-ended was refused')
          await sendWakes(ended)
          if (ended.result.changed === true) readState.reset()
        })
        // B404: a step that has stood on "check pending" for more than 2 minutes (a restart right after a report ended
        // its check) is checked again; the checks that run now are skipped.
        await loops.run('stuck-checks', async () => {
          const stuck = await workAction({ action: 'recheck-stuck', skip: [...runningChecks.keys()] }, 'server')
          if (!stuck.ok) throw new Error(stuck.why ?? 'recheck-stuck was refused')
          for (const check of stuck.result.checks ?? []) void runCheck(check)
        })
        ranThrough = true
      } catch (error) {
        // Tried again at the next refresh; B404: recorded, so the page shows a delivery that keeps failing.
        loops.failed('reconcile', error)
      } finally {
        endPass(ranThrough)
        reconciling = null
        finish()
      }
    }
    const reconcileNow = coalesce(async () => {
      await reconcilePass()
    })
    reconcileSoon = reconcileNow
    setInterval(reconcileNow, Math.max(5, config.refreshSeconds) * 1000)

    // The supervisor (spec 2026-10-24), with B465's list of stuck states: every few minutes and on "Out of sync?", the
    // safe fixes it makes itself (through the work API as the board, and its lines once per finding), the rest to the
    // main chat in one note, never twice for the same thing (the project's .claude/sync.json keeps what it was told).
    // Not on a copy beside the person's board.
    if (!isShowOnly) {
      // B482, the review: kept with the project, beside the loop's lock, so every board of it reads the same
      const SYNC_FILE = localFile(config, 'sync.json')
      // The supervisor's own memory (its watch, the day's repairs, the rules' trips), beside sync.json and apart from it
      const SUPERVISOR_FILE = localFile(config, 'supervisor.json')
      supervisor = createSupervisor({
        // B1603 (X93): sync's reads off the loop (its git and process listing from a thread, the store as the board keeps it), and its
        // parts in the marks. B1638: in one function (src/supervisor/syncPorts.mjs), where a test sees them; a line per run
        // (src/supervisor/syncRuns.mjs). Not on a board that shows another's history: it logs no stalls.
        ...syncPorts({
          marks, keeper: storeWork, readFresh: ({ mark }) => readStore(workDir, undefined, { mark }), before: async () => slowRead(),
          repos: knownRepos,
          // Worktree clean-up (2026-10-24): and the empty folders the worktrees left in the project folder; the safe ones removed,
          // never a main checkout nor the board's folder.
          leftoverRules: () => ({
            project: config.project, keep: [HERE, config.project, ...(hasGame ? [config.gameRepo] : [])],
            // Signals change 3: a given-back step's old worktree is finished once its old worker's process is gone.
            runs: runsNow,
          }),
          listsProcesses: closesBrowsers,
          files: { sync: SYNC_FILE, syncBefore: join(HERE, 'data', 'sync.json'), supervisor: SUPERVISOR_FILE },
          kept, write: (file, text) => writeAtomic(file, text),
        }),
        runs: historyFrom === undefined ? syncRuns({ file: join(HERE, 'data', 'sync-runs.jsonl'), blocks: marks.blocks, delays: stalls.delaysDuring, now: clock }) : null,
        state: () => readState(),
        // B736 (X89: work health timed out twice while the board was busy): the health summary reads what the board has.
        assets: () => assetRequests(),
        keptState: () => keptSinceJump(readState, clock()),
        keptItems: () => work.last?.()?.items ?? null,
        outbox: () => store.outbox(),
        keep,
        refused: () => [...refusedNames.values()],
        apply: async body => {
          const done = await workAction(body, 'server')
          if (done.ok && done.result?.changed !== false) {
            work.reset?.()
            readState.reset()
          }
          return done
        },
        // B1705: a word that could not be written is a wake that failed (the loop tells it and tries again), never "woken before".
        wake: async ({ chat, id, text, key }) => {
          const { message, failed } = await sendWord({
            dir: workDir, key: `sync ${key}`, words: { ...workWords(chat, id, text), kind: 'sync', syncKey: key }, outbox: store, state: await readState(),
            now: clock(), maxChars: config.maxMessageChars, newId: () => randomBytes(8).toString('hex'), keep,
          })
          if (failed !== null) throw new Error(`its word could not be written: ${failed}`)
          return message
        },
        // B1693 (chat 1's review): old-hold's failed words closed as dropped before its note to Main; false when one could not be (taken or
        // sent again meanwhile): the rule decides anew at its next look.
        closeWords: async (ids, why) => {
          const closed = await closeWordsIn(store, ids, why, clock())
          if (closed) readState.reset()
          return closed
        },
        clean: one => cleanLeftover(one),
        // Leaked headless browsers (2026-11-13): the close of one (its tree, each process while its creation time holds; the tool's own folder); Windows only, and only on
        // the PC's first board (chat 1's review: three boards on this PC would each close the same browser and split the leak count), the
        // landing read right before the kill.
        ...(closesBrowsers ? { closeBrowser: one => closeLeaked(one, { landing: () => landingRestarts(lockHolder(join(HERE, 'data', 'landing.lock'), clock()), { staleMs: STALE_LOCK_MS }) }) } : {}),
        // B1302 (X211): the PC's one-at-a-time test queue, read only (src/testQueue.mjs), so a worker that waits its turn for a test run is no stale checkpoint.
        // F56: a run of a landing gate's folder (land-gate-xxxxxxxx) is read as the landing lock's branch, so a worker that waits for its own gate is excused too.
        testQueue: async () => readTestQueue({ tool: await import('./tools/one-at-a-time.mjs'), now: clock(), landing: lockHolder(join(HERE, 'data', 'landing.lock'), clock()) }),
        // B598: a step's check run again once the base branches are equal (the rule base-equal); workAction runs the check that the
        // action answers
        recheck: (id, why, more = {}) => workAction({ action: 'recheck-base', id, why, ...more }, 'server'),
        // P2 (T2.11), the rule faults-gone: whether a landing runs (data/landing.lock, a lock not stale), when this board started, and
        // the steps whose check runs now.
        // F39, review 7: only a landing in its 'land' phase whose process runs (a gate can take an hour).
        landing: () => landingRestarts(lockHolder(join(HERE, 'data', 'landing.lock'), clock()), { staleMs: STALE_LOCK_MS }),
        startedAt: () => startedAt,
        checking: () => [...runningChecks.keys()],
        // The Workers mod installed, and the version each chat's mod said lately (modsNow, above).
        mods: modsNow,
        // The supervisor's Part 2: a board word into the outbox, as every board word goes (the sweep's word to the
        // supervisor's chat, an incident's word to the partner); the main chat is asked to start a chat that does not run.
        tell: async words => {
          const state = await readState()
          const message = { id: randomBytes(8).toString('hex'), at: clock(), ...words, state: 'waiting' }
          await store.say(message)
          readState.reset()
          // Signals change 4: a chat that does not run is woken by the wake procedure (src/wake.mjs), no start word.
          return { ok: true, id: message.id, started: false, copied: false }
        },
        // Signals change 6 (B915 4b.1): the judge word's record says when the Supervisor's turn after it ended (`endedAt`).
        markWord: (id, fields) => store.update(id, fields),
        // The review: how long a word waits in the outbox before it is lost, as the outbox keeps it.
        keep,
        // The supervisor's Part 2: the sweep of the supervisor's chat (the list of chats' "supervisor").
        sweep: {
          chat: async () => {
            const state = await readState()
            const card = state.supervisorChat ?? null
            // Only what its mod said in the last 2 minutes (the review): an older word may be from before its chat restarted.
            const said = card === null ? undefined : modOf.get(card.name)
            const mod = said !== undefined && clock() - said.at < 2 * 60_000 ? said : undefined
            return {
              named: state.supervisorName ?? null, title: `${state.chatPrefix ?? ''}${card?.name ?? state.supervisorName ?? ''}`, card,
              withoutMod: state.bridge?.isMissing === true, mod: mod === undefined ? undefined : mod.version,
            }
          },
          job: join(HERE, 'roles', 'supervisor.md'),
          // What a sweep's turn cost: the supervisor chat's transcript of that turn (its old one stays after the clear).
          tokens: async ({ session, from }) => {
            if (!/^[A-Za-z0-9_-]{1,120}$/.test(String(session ?? ''))) return null
            const tail = await readTail(join(config.transcripts, `${session}.jsonl`), 8 * 1024 * 1024)
            return tail === null ? null : tokensOfTurn(tail.text, tail.isCut, from)
          },
          memory: {
            load: () => kept(localFile(config, 'supervisor-sweep.json')),
            save: value => writeAtomic(localFile(config, 'supervisor-sweep.json'), JSON.stringify(value)),
          },
        },
        now: clock,
        // B482, B488: the list runs where the loops run (ownsLoops, above); a board without the lock runs it as its own
        owns: ownsLoops,
        heldByOther: ownsLoops.heldByOther,
        loops,
        closing: () => isClosing,
        settings: config,
      })
      supervisor.start()
    }
  }
}

/**
 * B142: what was started keeps the board. It runs the board as its child, with a channel, and starts it anew when the
 * board ends asking for that; stopping it stops the board. `--launch-entry` writes a file and ends: it needs none.
 */
function keepBoard(args) {
  // F10 (2026-11-14): `--log`: a keeper started through WMI (src/keeperStart.mjs, no shell, no redirect) opens data/board.log itself
  // and gives it to its child as its output; its own lines go there too. Without the flag the output is the keeper's own (the old
  // detached spawn gave it the log).
  const isOwnLog = args.includes('--log')
  // F134: `--owner <pid>` on a test's demo board: only this keeper reads it (src/testOwner.mjs); the board never gets the word.
  const owner = ownerRule({ args: args.filter(arg => arg !== '--log'), say: line => say(line) })
  const passed = owner.rest
  const logFile = join(HERE, 'data', 'board.log')
  const openLog = () => {
    try {
      return openSync(logFile, 'a')
    } catch {
      return 'ignore'
    }
  }
  const say = line => {
    if (!isOwnLog) return console.error(line)
    try {
      appendFileSync(logFile, `${new Date().toISOString()} keeper: ${line}\n`)
    } catch {
      console.error(line)
    }
  }
  const keeper = keep({
    // Signals change 5 (2026-11-02): the page's token goes to the next board as the chats' key does, so the open page is
    // answered 200 after a restart and does not reload (eight restarts on 2026-11-01, the recap popup's text lost each time).
    start: ({ key, token }) => {
      const log = isOwnLog ? openLog() : null
      const child = spawn(process.execPath, [...process.execArgv, fileURLToPath(import.meta.url), ...passed], {
        stdio: isOwnLog ? ['ignore', log, log, 'ipc'] : ['inherit', 'inherit', 'inherit', 'ipc'],
        env: { ...startEnv(process.env), WORKER_BOARD_CHILD: '1', ...(key === null ? {} : { WORKER_BOARD_KEY: key }), ...(token === null ? {} : { WORKER_BOARD_TOKEN: token }) },
        windowsHide: true,
      })
      // The child has its own copy of the descriptor.
      if (typeof log === 'number') closeSync(log)
      return child
    },
    done: code => process.exit(code),
    say,
  })
  owner.start(() => {
    keeper.stop()
    process.exit(0)
  })
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.on(signal, () => {
      keeper.stop()
      process.exit(0)
    })
  }
}

if (ranDirectly(import.meta)) {
  const args = process.argv.slice(2)
  if (process.env.WORKER_BOARD_CHILD === '1' || args.includes('--launch-entry')) await main(args)
  else keepBoard(args)
}
