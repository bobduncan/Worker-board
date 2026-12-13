// workers: two side panes. "Git": the folders directly inside the session's folder, each with the git branch
// checked out in it, or "no git"; a folder in git unfolds to its local branches; /git opens it and answers the list
// as text. "Workers": the chats of the project, one main chat that hands out work and the workers that do it, each
// with what it is doing now (its task, the step it is on, the time it expects; your turn; free); /workers opens it,
// and a tool keeps a chat's own line.
import { atom, read, update } from 'claude-code'
import type { EngineInterface, FsEntry, Register, Timer } from 'claude-code'

import type { BoardRole, BoardStatus, ChatFile, ChatList, ChatRole, ChatRow, ChatsView, FolderRow, FoldersView } from '../types'
import { BOARD_FILE, BOARD_NOTE, LAUNCH_FILE, MOD_HEADER, MOD_VERSION, TYPED_MOST, contextForTake, restoredDropped, takeWordsOf, typedWordsKey, MOST_CHARS, MOST_STAGES, NO_OUTCOME, GAVE_WAY_WHY, TAKEN_ALREADY_WHY, heldLineVerdict, isTurnOrPromptWhy, NO_TURN_WORDS, REPORT_PATH, REQUEST_HEADER, TAKE_PATH, TASK_ID, TYPED_PATH, WHOAMI_PATH, WORK_ACTIONS, WORK_PATH, backgroundStartOf, boardLook, parseRunRecord, recordEnd, runOf, clearTicket, launchArgv, mayStartBackground, monitorEndsAt, parsePendingClear, pendingClearKey, boardStarts, compactingNow, endsCompaction, isOwnCompaction, typingHeld, isPaused, parseBoard, parseHandover, parsePause, parseTaken, parseWhoami, pauseContexts, reportBody, reportOf, shownName, startsHelper, stopLine, stoppedTask, turnBegan, typedWhy, wordSettled, wordTyping, wordsCleared, wordsIn, workFieldsOf, workCallRefusal, takeDue, statusVerdict } from './board'
import type { RecordEnd, RunRecord, WorkflowRun } from './board'
import type { Board, BoardStart, ClearStage, Compacting, Envelope, Handover, Outcome, PauseState, PauseWhere, PendingClear, Running, StopAsk, TurnContext, TurnReport, TurnWords, TypedWord, Whoami } from './board'
import {
  BEAT_MS, CHATS_DIR, LEFT_MAX_SIZE, LEFT_TEXT, LIST_FILE, afterTurn, atTurnStart, chatNote, clearWhy, clearedStart, compactKeep, compactWhy, chatText, chatsSummary, fileName,
  boardReading, cardStep, foldersAbove, formAnswer, formQuestions, hasLeft, instructionsLine, isAgentId, isFiled, isNameOk, isOwnerChat, lineOf, modNote, movedText, NAME_COLON_WHY, nameFromTitle, openFrom, orderChats, parseChat, personsWords, parseList, recordedLine, roleFrom, roleOrOwner, sessionOf, uniqueByName,
  unfiledAsk, withDone, withPlan, withSend, withState, withStep, workCard,
} from './chats'
import type { OpenInstruction, TaskChange } from './chats'
import { clearRun } from './clearrun'
import { blockAsksLine, forYouTail, isForYouCut, leftOutLine } from './foryou'
import { KEPT_FRESH_MS, backgroundIn, beginOf, callsNamed, callsOpen, endedTasks, isCallOpen, parseKept, seqAhead } from './kept'
import type { AtLoad, KeptCopy, KeptLine, OpenTask, SeenRow } from './kept'
import { STUCK_SHOWN_MS, isShownForTime, popupText } from './popup'
import { ARCHIVE_TOOL, CAN_SET_MS, CAN_TOOLS, EFFORT_TOOL, HAND_CALL_MS, HANDS_DONE_PATH, HANDS_MS, HANDS_PATH, LIST_TOOL, MODEL_TOOL, NO_SESSION_MS, NO_SESSION_WHY, NOT_TRIED_WHY, SEND_TOOL, TASK_RUN_TOOL, TASK_UPDATE_TOOL, UNARCHIVE_TOOL, USAGE_TOOL, archivedOf, canFrom, mayClaim, parseJobs, plainResult, raceJob, sendResult, setResult, spawnWhy, usageResult } from './hands'
import type { HandJob, HandResult, HandSet } from './hands'
import {
  SELF, UNKNOWN, branchAt, branchList, branchName, folderName, inFolder, isListed, ordered, summary,
} from './folders'

const PANE = 'git'
const WORKERS = 'workers'
const TOOL = 'mcp__workers__chat'
/** B297: the tool a chat works the store's items with, on the worker board. */
const WORK = 'mcp__workers__work'
/** How often the folders are read again while the pane is open, so a branch switched in a terminal shows in it: half a minute. */
const REFRESH_MS = 30000
/** F99: how long an open row's local branches stand while the pane is shown, before git is asked for them again. */
const BRANCHES_MS = 10 * 60_000
/** How often the chat list is read again, so another chat's change shows in the pane. */
const CHATS_MS = 5000
/** How often a chat looks whether the project's boards answer, and how long it waits before it starts one again. */
const BOARDS_MS = 15000
const BOARD_RETRY_MS = 60000
/** How long one git question may take. */
const GIT_MS = 5000
/** 5c: how long the board's launcher may take: it starts the board and exits at once. */
const LAUNCH_MS = 15000

const EMPTY: FoldersView = { root: null, rows: [], error: null }
const NO_CHATS: ChatsView = { me: null, now: 0, rows: [] }
const NONE: string[] = []

const viewAtom = atom({ plugin: 'workers', key: 'view' } as const, EMPTY)
const expandedAtom = atom({ plugin: 'workers', key: 'expanded' } as const, NONE)
const chatsAtom = atom({ plugin: 'workers', key: 'chats' } as const, NO_CHATS)

// 0.38.1: the app loads the mod anew inside a running process when a plugin was updated (it sends every chat `reload_plugins`). It
// waits for a chat it sees busy, until its own Stop hook says the turn is over, which is just before `turn.complete`; but the CLI
// serves the request in a turn too, so a load in the middle of one, or while one starts, cannot be ruled out. Every value below
// then starts over, and the old copy's `every` timers stop. What the next copy needs is in the record of
// `copyNow` and goes on (`takeOver`); what is not in it is lost, and costs nothing (DESIGN.md, 0.38.1, has the list).
let watch: Timer | null = null
let chatWatch: Timer | null = null
/** B753: the timer of the board's hands in this process, and whether a round of them runs. */
let handsWatch: Timer | null = null
/** B769: the person's stop or remove for this worker as the board's last take named it, and where it was told. */
let stopAsked: StopAsk | null = null
const stopGiven = new Set<string>()
/** B755, B766: what the app lets this chat's code do (`CAN_TOOLS`'s keys), and when it was last asked. */
let canHere: { at: number; can: string[] } = { at: -Infinity, can: [] }
let isHanding = false
/** B880: the calls of this process that gave no answer in time and still run; their late results for the board; no claims until. */
let handsHung = 0
let handsLate: HandResult[] = []
let handsOffUntil = -Infinity
let isReading = false
let isReadingChats = false
/** The folder that holds the project's chat files; null when the project has none. */
let chatsDir: string | null = null
/** True once the folder was looked for: a project without a list is not asked again at every turn. */
let hasLooked = false
/** When this session last wrote its own chat file. */
let lastBeat = 0
/** The changes to this session's own chat file, one after the other. */
let mine: Promise<unknown> = Promise.resolve()
/** True while a turn of this session's main conversation runs, as this process saw it start and end. */
let isInTurn = false
/**
 * Redesign Part 1: this chat's turn state as the board is told it, at once on every change (`setReport`) and with every
 * take. The questions to the person still open (the chat stays asking until the last is answered), whether background
 * work of the turn now ending still runs, and since when a report at a ping is under way.
 */
let turnReport: TurnReport = { state: 'idle', since: 0, background: false }
/**
 * The review of chat-reports: the order of this process's reports, for the board (no clock is compared): `reportRun`
 * names the process (the time its session started here), `reportSeq` rises by one with every report and take sent.
 */
let reportRun = 0
let reportSeq = 0
/** 8c (0.30.0): the words of ours on their way, the word the current or last turn ran on, and that turn's start (board.ts `TurnWords`). */
let turnWords: TurnWords = NO_TURN_WORDS
/** 0.32.0, point 4: what the last turn's end left for an envelope that comes with a later take (board.ts `contextForTake`). */
let lastTurn: TurnContext | null = null
/**
 * 2c (0.28.0): the board's status of every chat of its list, as its last answer to a take gave them, and when that was. A take
 * the board does not answer (down, or a 409 after a rename) leaves the statuses to stand for 120 s (chats.ts `boardReading`):
 * a board that blinks must not turn every line to the pane's own reading and back. 2c (0.30.0): the take's `off` (B738) is no
 * longer read: the board's status says "Not running" itself, and the pane's own reading no longer mixes in the board's word.
 */
let boardStatuses: BoardStatus[] = []
/** 2c (0.30.0): the board's statuses as the pane was last drawn for them, so a take redraws it only when they changed. */
let shownVerdict = '[]'
let statusesAt: number | null = null
/** 2c: when the board last answered a take without statuses (an older board): its lines are today's, with no mark. */
let answeredAt: number | null = null
/** 2c: when this process first looked at the list (the 120 s of a fresh chat count from here), and whether it has read a board file. */
let bootAt: number | null = null
let isBoardKnown = false
let openForms = 0
/** The popup asks this chat filed (popup.ts), by the call's tool_use_id, the ask's id once the board gave it, until closed. */
const openPopups = new Map<string, Promise<string | null>>()
let reportingSince: number | null = null
/** This session as the list names it, as last read or written; null while it is not in the list. */
let myself: { name: string; role: ChatRole } | null = null
/**
 * Clear after each step: the clear the mod decided after a reported step, from that moment until the conversation
 * after it has started: the session it clears (`from`), the card, the step, the log the board keeps (in the project,
 * and its full path), and what the chat had seen then (its prompts and turns), so a prompt that comes in before the
 * clear runs stops it.
 */
type Clearing = { from: string; chat: ChatFile; step: string | null; log: string | null; file: string | null; at: number; prompts: number; turn: number; ticket: number; kept?: string }
/** The chat a /clear ended, with its card: the conversation that follows it is the same chat, under a new session id. */
type Carried = { from: string; chat: ChatFile; clearing: Clearing | null }
let carried: Carried | null = null
let clearing: Clearing | null = null
/** Clear after each step: the step this turn reported (its id), for the log's name and the card's line. */
let reportedStep: string | null = null
/** Clear after each step: the prompts that entered this session's main conversation, counted (no slash command). */
let promptCount = 0
/** Clear after each step: the turn the main chat or a partner was last looked at for a compaction at rest. */
let restTurn = -1
/** Clear after each step: the start's words for a conversation after a clear, for its first prompt. */
let pendingStart: string[] = []
/**
 * Clear after each step: the /clear commands this process queued and its hook has not seen yet, oldest first, by
 * their ticket. B944: a /clear of this mod runs the clear still on its way whatever the order (the engine's queue and
 * this one fell out of step); its ticket and every older one are used up then.
 */
const queuedClears: number[] = []
let clearTickets = 0
/** B944 (0.30.0): the ticket of a clear an earlier process kept in the store and this one runs (its envelope comes with it). */
const KEPT_TICKET = -1
/** B944: the stored clear a new process found at its first look (`settleStoredClear`), until it is settled. */
let storedClear: PendingClear | null = null
let isStoreLooked = false
/** Clear after each step: a /compact this process queued is on its way: no other is queued meanwhile. */
let compactQueued = false
/**
 * B1653 (F103 part 2): the compaction of this chat's own conversation that runs now (board.ts `Compacting`), or null: nothing is
 * typed in meanwhile (`typingHeld`) and the board is told when it began (`reportBody`). Never kept across a load or a process:
 * a new copy starts with none. `compactToken` counts the compactions this copy heard begin, `compactEnded` the last one ended.
 */
let compacting: Compacting | null = null
let compactToken = 0
let compactEnded = 0
/** B1653 (chat 1's review, 8): what a take brought while a compaction began (its words, its envelope), typed once it ended. */
let heldTake: { board: Board; taken: NonNullable<ReturnType<typeof parseTaken>> } | null = null
/**
 * T8.5 (Workers mod 0.27.0, the hand-over as one sequence): the board's envelopes this mod has carried out, by id, also kept
 * in the mod's store across its processes (`CARRIED_KEY`, the newest `CARRIED_KEEP`): an id carried out before never again.
 */
const carriedEnvelopes = new Set<string>()
const CARRIED_KEY = 'handover-carried'
const CARRIED_KEEP = 50
/** T8.5: the envelopes this process settled (told the board their outcome), by id: each once. */
const settledEnvelopes = new Set<string>()
/** T8.5: how often, and how far apart, an outcome the board did not answer is posted again (the board settles an id once). */
const SETTLE_TRIES = 3
const SETTLE_AGAIN_MS = 2000
/**
 * T8.5: the envelope whose /clear is on its way (the ticket of that clear): once the clear has run, its line is typed into
 * the fresh conversation and it is settled; a clear that is dropped or does not run settles it as failed.
 */
type Handing = { envelope: Envelope; outcome: Outcome; ticket: number }
let handing: Handing | null = null
/**
 * T8.5: an envelope whose /clear has run: its line waits for the next ping (`tick`), as a line after a clear always has: the
 * app takes no prompt from inside the clear's own hook, nor from a prompt's. The lazy clear (0.31.0): also the line of an
 * envelope whose clear was dropped inside such a hook (`isCleared` false: no start's words go with it).
 */
let lineWaiting: (Handing & { isCleared: boolean }) | null = null
/**
 * B1228 (X201): the line of an envelope whose clear a turn or a prompt refused (`isTurnOrPromptWhy`): it is not typed at once
 * (it would wait behind that turn in the app's queue and refuse the next clear too) but waits here until the chat's turn has
 * ended (`retryHeldLine`): then its clear is tried again first, with every guard, and the line follows; a line whose step the
 * chat took meanwhile is not typed at all (TAKEN_ALREADY_WHY). Kept in this process only (0.38.1: over a load of the mod inside
 * it too): a new process loses it, and the board's net, which holds while the chat's turn runs, takes its task back once the chat
 * has been idle that long.
 */
type HeldLine = { envelope: Envelope; outcome: Outcome; session: string | null; isPauseSeen: boolean }
let heldLine: HeldLine | null = null
/** B1228, lens 1 (3): a turn's end is being told and decided: the ping leaves a waiting line to it. */
let isEndingTurn = false
/** B1228, lens 1 (2): how long the board's status of this chat counts as fresh for the stale check. */
const STATUS_FRESH_MS = 30_000
/** B1228: the chat's takes in this process, counted (`takeCount`), with the number of each step's newest take. */
let takeCount = 0
const stepTakes = new Map<string, number>()
/** B1228: the take count when each envelope was carried (its line is stale once its step was taken after that). */
const envelopeTakes = new Map<string, number>()
const TAKES_KEEP = 50
/** B1228: how long the chat is idle before a waiting line is tried at a ping, when no turn's end tried it (a hook gone late). */
const HELD_IDLE_MS = 15_000
/** The lazy clear (0.31.0, D1): the stages of each envelope's clear this process told the board, by id (its final settle carries them). */
const envelopeStages = new Map<string, ClearStage[]>()
const STAGES_KEEP = 20
/**
 * T8.5: the board answered this chat's last turn's end with `handover`: a worker on the sequence, whose turn's end pulls
 * nothing (the board decides what it gets). Any answer without it (an older board, the setting "timers") sets it back.
 */
let isOnSequence = false
/**
 * The lazy clear (the Task 2 review, D5): whether this session is on the sequence is kept in the mod's store too (one file
 * for every chat of the plugin: by session id, the newest SEQUENCE_KEEP), so a new process whose first turn's end the board
 * refuses (its restart at a landing) never falls back to a lone clear of its own.
 */
const SEQUENCE_KEY = 'handover-sequence'
const SEQUENCE_KEEP = 50
async function setOnSequence($: EngineInterface, value: boolean): Promise<void> {
  const was = isOnSequence
  isOnSequence = value
  if (was === value) return
  try {
    const session = await $.session.id()
    const kept: unknown = await $.store.get(SEQUENCE_KEY)
    const sessions = (typeof kept === 'object' && kept !== null && !Array.isArray(kept) ? Object.entries(kept as Record<string, unknown>) : [])
      .filter((one): one is [string, number] => typeof one[1] === 'number' && one[0] !== session)
    const next = value ? [...sessions, [session, await $.clock.now()] as [string, number]] : sessions
    await $.store.set(SEQUENCE_KEY, Object.fromEntries(next.sort((a, b) => a[1] - b[1]).slice(-SEQUENCE_KEEP)))
  } catch {
    // this process keeps it all the same
  }
}
/** The Task 2 review: a new process reads whether its session was on the sequence. */
async function onSequenceKept($: EngineInterface): Promise<boolean> {
  try {
    const kept: unknown = await $.store.get(SEQUENCE_KEY)
    return typeof kept === 'object' && kept !== null && typeof (kept as Record<string, unknown>)[await $.session.id()] === 'number'
  } catch {
    return false
  }
}
/** Clear after each step: the clear's decision waits for the board's late answer: nothing is typed in meanwhile. */
let isDecidingClear = false
/** Clear after each step: the role the board last named for this chat, in its answer to a turn's end. */
let lastRole: BoardRole | null = null
/** 2026-10-31: the Supervisor chat as the board last named it in a whoami answer: its name and app session id (local_...). */
let supervisorChat: { name: string; session: string } | null = null
/** Clear after each step: the move of the card after a clear, on its way: the tick and a prompt never move it twice. */
let movingAfterClear: Promise<void> | null = null
/** Clear after each step: a turn the engine runs for a /clear or /compact of the mod's, should it run one: no turn of the chat's. */
let isCommandTurn = false
/** The plugin's own name, as the engine gives it on what the plugin started (`origin.name`). */
const PLUGIN = 'workers'
/** Clear after each step: the words a turn of a slash command begins with (a /clear or /compact the engine runs as a turn). */
const COMMAND_TURN = /^\s*(?:\/(?:clear|compact)\b|<command-(?:name|message)>\/?(?:clear|compact)\b)/
/** When this process last looked at the boards, and when it last tried to start each. */
let lastBoardsLook = -Infinity
let isLookingAtBoards = false
const startTried = new Map<string, number>()
/** 5c (0.30.0): the looks in a row that found each board down (board.ts `boardLook`): it is started at the second. */
const boardMisses = new Map<string, number>()
/** How long the line about a compaction stays up: the person may be looking at another chat when it happens. */
const TELL_MS = 20000
/** True once the chat sent another chat a note or a question in this turn: it then waits for that chat. */
let hasAsked = false
/** B301: true once the chat reported its step with the work tool in this turn (`work report`, taken by the board). */
let hasReported = false
/**
 * B301: true when the board answered that report with the chat's next step (it holds another step queued or taken):
 * more of the same work follows, so no compaction after it. Not kept over a restart of the app: the chat is then
 * compacted between the two after all, which costs it a second reading and nothing else.
 */
let moreFollows = false
/** True while the worker board is asked, so two ticks never take at once. */
let isTaking = false
/**
 * B566 (X21, X22): when the take that runs began, and its number. The engine's fetch has no time limit of its own: a
 * board that never answers (one closing for a restart) left isTaking set for good, so the chat took nothing again. A
 * take older than TAKE_MS counts as given up: the next tick takes anew, and the old one's end no longer frees the new.
 */
let takingSince = 0
let takeNumber = 0
const TAKE_MS = 15_000
/** The board's messages typed in this process: one the board hands out again is not typed again. */
const typedIds = new Set<string>()
/** 0.32.0, point 1: the words the running turn's prompt held (reported at its start; told again at its end when that failed). */
let enteredThisTurn: string[] = []
/**
 * Chat 1's verifier 2 (finding 8): this process's run, stamped on the words it types; a restored word of another run is judged at the
 * first own turn. 0.38.1: the process's, not the copy's: a load inside the process keeps it (the app's queue still holds those words).
 */
let processRun = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
let isRestoredJudged = false
/**
 * 0.32.0, point 1: the words of ours on their way, kept in the mod's store so the next process still knows them (a restart, a clear).
 * Under this chat's session (the plugin's store is one file for every chat, as `pendingClearKey`): another chat's words are never this one's.
 */
async function keepTypedWords($: EngineInterface): Promise<void> {
  const typed = turnWords.typed
  // Round 4: one write after the other (a late earlier write would else put a stale list back after the delete).
  keptWrites = keptWrites.then(async () => {
    try {
      const key = typedWordsKey(await $.session.id())
      if (typed.length === 0) await $.store.delete(key)
      else await $.store.set(key, typed)
    } catch {
      // this process keeps them all the same
    }
  })
  return keptWrites
}
let keptWrites: Promise<void> = Promise.resolve()
/** 0.32.0: the typed words a previous process left in the store, as `TypedWord`s; none when there are none or they cannot be read. */
function typedWordsKept(kept: unknown): TypedWord[] {
  if (!Array.isArray(kept)) return []
  return kept.filter((one): one is TypedWord => typeof one === 'object' && one !== null && typeof (one as TypedWord).id === 'string' && typeof (one as TypedWord).text === 'string' && typeof (one as TypedWord).isEntered === 'boolean').slice(-TYPED_MOST)
}
/** B298: when this session's running turn started; null between turns. */
let turnStartedAt: number | null = null
/** B298: true once the board was told that this turn ended: a second end of the same turn tells it nothing. */
let isTurnEndTold = true
/** B317: the asks the board filed from the chat's last "For you" block, named beside its next prompt once. */
let blockAsks: string[] = []
/** B480: the items of the last "For you" block the board left out as asked already, as it named them. */
let blockLeft: string[] = []
/** Review of B298: true once the board named this chat's open instructions in this process. */
let isOpenKnown = false
/** B298: this chat's open instructions, as the board last answered them. */
let openInstructions: OpenInstruction[] = []
/** The ids and names of this session's own agents, as seen so far: a message to one of them is no report. */
const ownAgents = new Set<string>()
/**
 * Pause 2 (spec 2026-10-18-pause-resume-design.md): the person's pause as the board last answered it (its
 * `pause-state`, or turn-ended's `pause`), and when; null before the first reading. A reading is kept this long, so
 * a batch of tool calls asks the board at most once in that time.
 * B763: a turn marks it old at its start and its first batch reads anew, but nothing refreshes it between turns: an idle
 * chat keeps the reading of its last turn's end for as long as it rests, the person's pause and resume between. So
 * every clear's decision (`clearAfter`: the owed clear of B547 runs outside any turn, a late turn's end's decision
 * seconds after its answer) reads it anew, and the pull at a turn's end through `pauseNow`, never the kept reading
 * itself. Only a prompt keeps a "running" reading (`pauseLines`): its turn's first batch reads anew.
 * B786: only an answer that names a pause replaces it; a silent board leaves the last reading (hold when in doubt).
 */
let pauseRead: { pause: PauseState | null; at: number } | null = null
const PAUSE_MS = 20000
/** Pause 2: the pause's lines this process gave its chat (`pauseContexts`), so each is given once. */
const pauseGiven = new Set<string>()
/** Pause 2: true until the first prompt of this process went in: a chat that holds a step learns its checkpoint then. */
let isFirstPrompt = true
/**
 * The review of Pause 2: the turns of this session's main conversation, counted, so the stop line is said at the first
 * batch of every turn while the person pauses; and whether the prompt that starts the next turn read the pause already
 * (the turn's start then keeps that reading instead of dropping it: one reading per turn's start).
 */
let turnNumber = 0
let isReadForTurn = false
/** B412: how many work calls this process made: the last part of each call's request id. */
let requestCount = 0
/** The review of Pause 2: where the mod's store keeps the resume a main chat was told of, so a new process says it no more. */
const resumeGivenKey = (session: string): string => `pause-resume-given:${session}`

function reason(err: unknown): string {
  const text = err instanceof Error ? err.message : String(err)
  return text.length > 300 ? `${text.slice(0, 299)}…` : text
}

/** What git prints for a question about a folder; null when it fails or cannot be run. */
async function git($: EngineInterface, folder: string, args: readonly string[]): Promise<string | null> {
  try {
    const ran = await $.process.run(['git', '-C', folder, ...args], { timeoutMs: GIT_MS })
    return ran.exitCode === 0 ? ran.stdout : null
  } catch {
    return null
  }
}

/** True for a git checkout's own folder: it holds `.git` (a folder, or a worktree's file). */
async function hasGit($: EngineInterface, folder: string): Promise<boolean> {
  try {
    return await $.fs.exists(inFolder(folder, '.git'))
  } catch {
    return false
  }
}

/** True for a folder, and for a link that leads to one. */
async function isFolder($: EngineInterface, parent: string, entry: FsEntry): Promise<boolean> {
  if (entry.kind === 'dir') return true
  if (!entry.isLink) return false
  try {
    return (await $.fs.stat(inFolder(parent, entry.name))).kind === 'dir'
  } catch {
    return false
  }
}

/**
 * F99 (2026-11-30: every chat's mod asked git twice or more in each of 26 folders every 30 s and at every turn's end, also with the
 * pane closed: 51 to 63% of all program starts on the PC). Nothing that runs by itself starts a program any more:
 * - the branch of each folder is read from the checkout's own files (`branchAt`), and only while the pane is open (`look`);
 * - a row's local branches are asked of git when the row is opened, again when another branch is checked out in it, and after
 *   BRANCHES_MS while the pane is shown: one program for that one row (`readBranches`);
 * - a folder whose files do not say its branch (a reftable, a broken checkout) is asked of git on /git and when a row of it is
 *   opened, and its answer stands until then.
 * The folders in git are found by their `.git` in the folder the session was opened in, as before: no list of worktrees is needed.
 * Only the pane and /git use any of this.
 */
const branchesRead = new Map<string, { branch: string; at: number; branches: string[] }>()
/** F99: what git said of a folder whose files do not say its branch, by the folder's row. */
const branchTold = new Map<string, string>()

/** F99: the branch git names for a folder whose files do not say it (`branch` then is `UNKNOWN` or what git said before); else `branch`. */
async function toldBranch($: EngineInterface, id: string, folder: string, branch: string): Promise<string> {
  if (branch !== UNKNOWN && !branchTold.has(id)) return branch
  const told = await git($, folder, ['branch', '--show-current'])
  if (told === null) return branch
  branchTold.set(id, branchName(told) ?? '(none)')
  return branchName(told) ?? '(none)'
}

/** The row of a git checkout: the branch checked out in it, and its local branches once its row was opened. */
async function checkout($: EngineInterface, id: string, name: string, folder: string, isAsked: boolean): Promise<FolderRow> {
  const read = await branchAt(folder, path => $.fs.read(path))
  if (read !== UNKNOWN) branchTold.delete(id)
  const branch = read !== UNKNOWN ? read : isAsked ? await toldBranch($, id, folder, UNKNOWN) : branchTold.get(id) ?? UNKNOWN
  return { id, name, branch, branches: branchesRead.get(id)?.branches ?? null }
}

/**
 * The folders directly inside the folder the session was opened in (a shell `cd` does not move it). When that
 * folder is itself a checkout it comes first, and the folders inside it that are no checkout of their own are left
 * out: they are part of it.
 */
async function readFolders($: EngineInterface, isAsked: boolean): Promise<FoldersView> {
  const root = await $.session.root()
  let entries: FsEntry[]
  try {
    entries = await $.fs.list(root)
  } catch (err) {
    return { root, rows: [], error: reason(err) }
  }
  const rows: FolderRow[] = []
  const isCheckout = await hasGit($, root)
  if (isCheckout) rows.push(await checkout($, SELF, `${folderName(root)} (this folder)`, root, isAsked))
  for (const entry of entries) {
    if (!isListed(entry.name) || !(await isFolder($, root, entry))) continue
    const folder = inFolder(root, entry.name)
    if (await hasGit($, folder)) rows.push(await checkout($, entry.name, entry.name, folder, isAsked))
    else if (!isCheckout) rows.push({ id: entry.name, name: entry.name, branch: null, branches: [] })
  }

  return { root, rows: ordered(rows), error: null }
}

/**
 * Reads the folders into the state the pane draws from; the state is written only when something changed. No program is started
 * but for a folder whose files do not say its branch, when `isAsked` (/git).
 */
async function load($: EngineInterface, isAsked = false): Promise<FoldersView> {
  const folders = await readFolders($, isAsked)
  // B1640 (remark 3): a row's branches git told while the folders were read (a row opened meanwhile, `readBranches`) are newer than
  // the list this read began with: a folder in git takes the ones read by the time it is written. What failing would look like: an
  // opened row shows "Reading its branches…" again for up to 30 s after git answered.
  const withRead = (view: FoldersView): FoldersView => ({ ...view, rows: view.rows.map(row => (row.branch === null ? row : { ...row, branches: branchesRead.get(row.id)?.branches ?? row.branches })) })
  const before = await read($, viewAtom)
  if (JSON.stringify(before) !== JSON.stringify(withRead(folders))) {
    hasOwnPanes = true
    await update($, viewAtom, () => withRead(folders))
  }
  return withRead(folders)
}

/**
 * F99: a look at the folders (a turn's end, the timer), one at a time, only for a pane that is open and has a place to be drawn:
 * a closed one ends the timer (opening it starts it again), one with no window now only keeps it. While the pane is shown, the
 * open rows whose branches are BRANCHES_MS old, or whose checked-out branch changed, are asked of git, each by one program.
 */
async function look($: EngineInterface): Promise<void> {
  if (isReading || watch === null) return
  isReading = true
  try {
    const pane = (await $.ui.panes()).find(one => one.id === PANE)
    if (pane === undefined) {
      watch?.cancel()
      watch = null
      return
    }
    if (!pane.isPlaced) return
    await load($)
    if (pane.isShown) await openRows($)
  } catch {
    // a reading that failed leaves the pane as it was
  } finally {
    isReading = false
  }
}

/** F99: asks git for the branches of the open rows that were never read here, are old, or whose checked-out branch changed. */
async function openRows($: EngineInterface): Promise<void> {
  const expanded = await read($, expandedAtom)
  const now = await $.clock.now()
  for (const row of (await read($, viewAtom)).rows) {
    const known = branchesRead.get(row.id)
    if (!expanded.includes(row.id) || row.branch === null) continue
    if (known === undefined || known.branch !== row.branch || now - known.at >= BRANCHES_MS) await readBranches($, row.id)
  }
}

/** F99: asks git for one row's local branches and puts them into the pane. */
async function readBranches($: EngineInterface, id: string): Promise<void> {
  const root = await $.session.root()
  const folder = id === SELF ? root : inFolder(root, id)
  const listed = await git($, folder, ['for-each-ref', '--format=%(refname:short)', 'refs/heads'])
  const row = (await read($, viewAtom)).rows.find(one => one.id === id)
  if (row === undefined || row.branch === null) return
  const branch = await toldBranch($, id, folder, row.branch)
  const branches = listed === null ? [] : branchList(listed)
  branchesRead.set(id, { branch, at: await $.clock.now(), branches })
  hasOwnPanes = true
  await update($, viewAtom, view => ({ ...view, rows: view.rows.map(one => (one.id === id ? { ...one, branch, branches } : one)) }))
}

/** A press on a folder's row: it opens, and git is asked for its branches then, or it closes. */
async function pressRow($: EngineInterface, id: string): Promise<void> {
  const isOpen = (await read($, expandedAtom)).includes(id)
  await update($, expandedAtom, list => (isOpen ? list.filter(one => one !== id) : [...list.filter(one => one !== id), id]))
  if (!isOpen) await readBranches($, id)
}

/** Keeps the pane in step with the folders while it is open (`look`). */
function ensureWatch($: EngineInterface): void {
  if (watch !== null) return
  watch = $.clock.every(REFRESH_MS, () => {
    void look($)
  })
}

/**
 * The folder with the project's chat files: `.claude/chats` of the folder the session was opened in or, shared, of
 * the nearest folder above it that has one. Null when there is none; `again` looks once more for a project that had
 * none.
 */
async function findChatsDir($: EngineInterface, again = false): Promise<string | null> {
  if (chatsDir !== null || (hasLooked && !again)) return chatsDir
  hasLooked = true
  for (const folder of foldersAbove(await $.session.root())) {
    const dir = inFolder(folder, CHATS_DIR)
    try {
      if (await $.fs.exists(dir)) {
        chatsDir = dir
        return dir
      }
    } catch {
      // not a folder this session may ask about: look a folder up
    }
  }
  return null
}

/** One chat's file; null when it has none, or the file describes no chat. */
async function readChat($: EngineInterface, dir: string, id: string): Promise<ChatFile | null> {
  try {
    return parseChat(await $.fs.read(inFolder(dir, fileName(id))))
  } catch {
    return null
  }
}

/**
 * Every file of the project's list that describes a chat, the ones a newer file took the name of included. 0.31.1 (F4): the folder
 * held 855 files, 766 of them not written for over a week, and every tick, say and setTask read and parsed them all (the parsing is
 * the mod's own time under the hook's budget): a file not written for CARD_STALE_MS is skipped (a live chat writes its card at every
 * change and heartbeat), and a file whose size and time are the last reading's is answered from that reading.
 */
async function readFiles($: EngineInterface, { all = false, warm = false } = {}): Promise<ChatRow[]> {
  const dir = await findChatsDir($)
  if (dir === null) return []
  let entries: FsEntry[]
  try {
    entries = await $.fs.list(dir)
  } catch {
    return []
  }
  const now = await $.clock.now()
  const own = await $.session.id().catch(() => null)
  // Chat 1's guard: a chat named in list.json (the main chat, the supervisor, the Product owner) stays whatever its card's age (a role chat
  // asleep over a week is still the list's); the age skips only cards of chats the list does not name.
  const list = parseList(await $.fs.read(inFolder(dir, LIST_FILE)).catch(() => ''))
  const named = new Set([list?.main, list?.supervisor, list?.owner].filter((name): name is string => typeof name === 'string' && name !== '').map(name => name.toLowerCase()))
  const rows: ChatRow[] = []
  const seen = new Set<string>()
  for (const entry of entries) {
    // The file of a chat that left is a few bytes: it is not opened again at every reading.
    const id = entry.kind === 'file' && entry.size > LEFT_MAX_SIZE ? sessionOf(entry.name) : null
    if (id === null) continue
    const isStale = !all && id !== own && Number.isFinite(entry.mtimeMs) && now - entry.mtimeMs > CARD_STALE_MS
    seen.add(id)
    const kept = cardsRead.get(id)
    if (kept !== undefined && kept.size === entry.size && kept.mtimeMs === entry.mtimeMs) {
      if (kept.chat !== null && (!isStale || named.has(kept.chat.name.toLowerCase()))) rows.push({ ...kept.chat, id })
      continue
    }
    // Chat 1's review (13): a stale card is not read on a hook's path (766 reads at every new process); the tick reads them one by one
    // (`warm`), so a listed chat whose card is old shows within minutes, and a leave or list with `all` reads them now.
    if (isStale && !warm) {
      staleUnread.add(id)
      continue
    }
    const chat = await readChat($, dir, id)
    cardsRead.set(id, { size: entry.size, mtimeMs: entry.mtimeMs, chat })
    staleUnread.delete(id)
    if (chat !== null && (!isStale || named.has(chat.name.toLowerCase()))) rows.push({ ...chat, id })
  }
  for (const id of [...staleUnread]) if (!seen.has(id)) staleUnread.delete(id)
  for (const id of [...cardsRead.keys()]) if (!seen.has(id)) cardsRead.delete(id)

  return rows
}
/** 0.31.1: a card not written for this long is a chat that is gone (a live one writes at every change and heartbeat), unless list.json names it. */
const CARD_STALE_MS = 7 * 24 * 60 * 60_000
/** 0.31.1: the last reading of each card, by session: its size and time, and the chat it held (null: no chat). */
const cardsRead = new Map<string, { size: number; mtimeMs: number; chat: ChatFile | null }>()
/** 0.31.1: the stale cards not read yet (the tick reads them, a few per tick). */
const staleUnread = new Set<string>()
/** How many stale cards a tick reads. */
const WARM_PER_TICK = 40
/** Chat 1's review (13): the tick warms the cache with a few stale cards at a time, so a listed chat whose card is old shows within minutes without a cold pass in any hook. */
async function warmStaleCards($: EngineInterface): Promise<void> {
  if (staleUnread.size === 0 || chatsDir === null) return
  const dir = chatsDir
  let entries: FsEntry[]
  try {
    entries = await $.fs.list(dir)
  } catch {
    return
  }
  for (const id of [...staleUnread].slice(0, WARM_PER_TICK)) {
    const entry = entries.find(one => sessionOf(one.name) === id)
    if (entry === undefined) {
      staleUnread.delete(id)
      continue
    }
    const chat = await readChat($, dir, id)
    cardsRead.set(id, { size: entry.size, mtimeMs: entry.mtimeMs, chat })
    staleUnread.delete(id)
  }
}

/** The chats of the project's list, each name once, in the list's order (`all`: the week-old cards too, read now). */
async function readChats($: EngineInterface, options: { all?: boolean } = {}): Promise<ChatRow[]> {
  return orderChats(uniqueByName(await readFiles($, options)))
}

/** What the pane shows of a reading: who is listed and each line's words, not the times the files were written. */
function shown(view: ChatsView): string {
  return JSON.stringify([view.me, view.reading ?? 'plain', view.rows.map(row => [row.id, row.name, lineOf(row, view.rows, view.now, view.off, view)])])
}

/**
 * Reads the chat list into the state the pane draws from. The reading is kept only when a line's words changed, so
 * the pane is not drawn again each time a working chat writes its file.
 */
async function loadChats($: EngineInterface, options: { all?: boolean } = {}): Promise<ChatsView> {
  // Chat 1's review (13): one reading at a time, whoever asks (the start's first pass and a say's refresh ran side by side before).
  // Chat 1's verifier (5, 14): shared only with a caller that wants the same cards: `chat list` (all) waits for a plain reading in
  // flight and reads anew, so a week-old chat never drops out of it at random; a plain caller never gets an all reading.
  const all = options.all === true
  while (reading !== null && reading.all !== all) await reading.run.catch(() => undefined)
  if (reading !== null) return reading.run
  const run = loadChatsNow($, options).finally(() => { if (reading?.run === run) reading = null })
  reading = { all, run }
  return run
}
let reading: { all: boolean; run: Promise<ChatsView> } | null = null
async function loadChatsNow($: EngineInterface, options: { all?: boolean }): Promise<ChatsView> {
  isReadingChats = true
  try {
    return await readView($, options)
  } finally {
    isReadingChats = false
  }
}
async function readView($: EngineInterface, options: { all?: boolean }): Promise<ChatsView> {
  const rows = await readChats($, options)
  const now = await $.clock.now()
  bootAt ??= now
  const reading = boardReading({ now, bootAt, statusesAt, answeredAt, isMember: myself !== null, isBoardKnown })
  const next: ChatsView = { me: await $.session.id(), now, rows, off: [], statuses: boardStatuses, statusesAt, reading }
  // Chat 1's verifier (14): an all reading (the week-old cards too) is the chat tool's answer alone, never the pane's.
  if (options.all === true) return next
  const before = await read($, chatsAtom)
  if (shown(before) !== shown(next)) {
    hasOwnPanes = true
    await update($, chatsAtom, () => next)
  }
  return next
}

/** Reads the chat list again for the pane: one reading at a time. */
async function refreshChats($: EngineInterface): Promise<void> {
  if (isReadingChats) return
  try {
    await loadChats($)
  } catch {
    // a reading that failed leaves the pane as it was
  }
}

/**
 * Reads this session's own chat file, changes it and writes it; null when this chat is not in the list. While a
 * turn runs the chat is first brought up to now (the time it worked comes off its estimate), so every write says
 * the turn is alive. `change` answers the chat to write, or null to leave the file as it is.
 */
async function applyMine(
  $: EngineInterface, change: (chat: ChatFile, now: number) => ChatFile | null,
): Promise<ChatFile | null> {
  const dir = await findChatsDir($)
  if (dir === null) return null
  const id = await $.session.id()
  const found = await readChat($, dir, id)
  myself = found === null ? null : { name: found.name, role: found.role }
  if (found === null) {
    projected = null
    return null
  }
  const now = await $.clock.now()
  const chat = isInTurn && found.state !== 'waiting' ? withState(found, found.state, now) : found
  const next = change(chat, now)
  // Chat 1's verifier (10), final check (2, 5): the projection follows what is written only at the queue's tail: a write queued ahead
  // of a setTask that projected (a plan said Pending) never replaces that projection with the card as it was before the plan.
  if (chainPending <= 1) projected = next ?? chat
  if (next === null) return found
  // B570: each write says the mod this process runs, so the list shows a chat on an older one.
  await $.fs.write(inFolder(dir, fileName(id)), chatText({ ...next, mod: MOD_VERSION }))
  lastBeat = now
  return next
}

/** Changes this session's own chat file, one change after the other, so a timer's write and a tool's never cross. */
function changeMine(
  $: EngineInterface, change: (chat: ChatFile, now: number) => ChatFile | null,
): Promise<ChatFile | null> {
  return queued(() => applyMine($, change))
}

/** 0.31.1: how many writes stand on the card chain now (ours among them); one is an idle chain. */
let chainPending = 0
/** Puts `work` on the card chain after everything queued before it, and counts it while it stands there. */
function queued<T>(work: () => Promise<T>): Promise<T> {
  chainPending += 1
  const run = mine.then(work, work).finally(() => { chainPending -= 1 })
  mine = run.catch(() => undefined)
  return run
}
/**
 * 0.31.1 (chat 1's review, 2 and 4): a hook's wait for its own card write, bounded: waited for `waitMs` at most, then left to finish
 * on its own (`null`): a backed-up chain (writes queued before it) and a write held by a slow file system are both the F4 case.
 */
async function awaitWrite<T>($: EngineInterface, run: Promise<T>, waitMs: number): Promise<T | null> {
  // Always bounded: one write held by a slow file system is the F4 case too (the chain's count is for the pane's words alone).
  return withinTime($, run, waitMs)
}

/** 0.32.0, point 2: the board's first two minutes after a start, while its state is still being built: no verdict of "holds nothing" counts. */
const BOARD_START_WINDOW_MS = 120_000
/** 0.32.0, point 2: the step the board last said this chat holds (`held.id`), null for none, undefined before the first verdict. */
let heldByBoard: string | null | undefined
/** 0.32.0, point 2: the card's task text as it stood when the board last named that held step: the one task a later "holds nothing" may clear. */
let heldTask: string | null = null
/** Chat 1's verifier (G2 race): counts the verdicts; a clear decided on one verdict never acts after a newer one came in. */
let verdicts = 0
/**
 * 0.32.0, point 2 (chat 1's review): the board's FRESH verdict that this chat holds nothing (`held` null in this take's statuses, from a
 * board of 0.30.0 or newer) while the card still names a task: the task was given back, stopped or dropped on the board, so the card is
 * cleared once, with why. Never in the board's start window, never while the person pauses, never in a turn of this chat (it may be
 * about to report), nothing for an older board (no `held`, no start time).
 */
async function clearStaleCard($: EngineInterface, taken: TakenAnswer, now: number): Promise<void> {
  if (myself === null || chatsDir === null) return
  const mine = taken.statuses?.find(one => one.name.toLowerCase() === myself?.name.toLowerCase())
  if (mine === undefined || mine.held === undefined) return
  // The review: only a WORKER's card, and only on the change from a step the board said it held to none (the main chat and the partners
  // never hold a step by the board, and their cards' tasks are their own); the step the board named is the task that went. The change is
  // used up only by a verdict that counts: one in the board's start window or under the person's pause leaves it for the next.
  const verdict = ++verdicts
  if (mine.held !== null) {
    // The verifier: the card's task as it stood at the LAST verdict that named this step is the one task a later "holds nothing" may
    // clear (a step given back in a turn that then took the next: the next step's task is not it; round 4: the card renamed by the
    // worker's own plan while the step is held, or empty at the first naming, is read again every time).
    heldByBoard = mine.held.id
    const text = (await readChat($, chatsDir, await $.session.id()))?.task?.text ?? null
    if (verdict === verdicts) heldTask = text
    return
  }
  if (myself.role !== 'worker' || typeof heldByBoard !== 'string' || isInTurn) return
  if (taken.boardStartedAt === null || now - taken.boardStartedAt < BOARD_START_WINDOW_MS) return
  // Bound to THIS verdict (G2 race): a newer verdict during the reads below (a take right after a clear) wins, and this one does nothing.
  const was = heldByBoard
  const gone = heldTask
  // The pause: the kept reading when it says a pause already, else read anew (the verifier: not one call per take under a pause).
  if (isPaused(await pauseNow($)) || isPaused(await pauseNow($, true))) return
  if (verdict !== verdicts) return
  const chat = await readChat($, chatsDir, await $.session.id())
  if (verdict !== verdicts) return
  // Chat 1's verifier 2 (finding 13): a turn that started during the reads leaves the change for the next verdict (no reset).
  if (isInTurn) return
  if (chat === null || chat.task === null || chat.task.isReported || gone === null || chat.task.text !== gone) {
    heldByBoard = null
    heldTask = null
    return
  }
  // The review: a take that lands in between (a new turn, a new task) is left alone: only the task seen is cleared, and never in a turn.
  let wrote = false
  await changeMine($, (me, at) => {
    if (me.task === null || me.task.text !== gone || isInTurn || verdict !== verdicts) return null
    wrote = true
    return { ...me, task: null, taskNote: { at, why: `the board gives this chat no task now: ${was} was given back, stopped or dropped` } }
  })
  if (verdict !== verdicts || !wrote) return
  heldByBoard = null
  heldTask = null
  void refreshChats($)
}

/** Says what this session is doing now, when it is in the list: a turn runs, it asks the person, or it waits. */
async function say($: EngineInterface, state: ChatFile['state'], ended?: string, asked = hasAsked): Promise<void> {
  try {
    // 0.31.1 (F4): the write waited for SAY_MS at most (the card chain is this mod's own time under the hook's budget; the hooks that
    // say run under `withinHook` besides), then left to finish on its own.
    // Chat 1's verifier (1): the turn's own asked, taken at its end (the chain may run this write beside the next turn).
    const write = changeMine($, (chat, now) => withState(ended === undefined ? chat : afterTurn(chat, ended, { asked }), state, now))
    const written = await awaitWrite($, write.then(chat => ({ chat })), SAY_MS)
    if (written === null) {
      write.then(chat => (chat === null ? undefined : refreshChats($))).catch(() => undefined)
      return
    }
    if (written.chat !== null) await refreshChats($)
  } catch {
    // the list is a convenience: a turn never fails over it
  }
}
/** 0.31.1: how long a say waits for its own card write. */
const SAY_MS = 1500

/**
 * Redesign Part 1: the chat's turn state changed: the board is told at once, not awaited (no turn waits on the board; a
 * report that does not arrive is carried by the next take, 5 s on). What still runs counts for idle only (board.ts `reportOf`).
 * B1648: a change of `agents` alone is told too (else the board would wait for a helper that ended while a command runs on), with
 * the time as it was: the chat is idle for as long as before.
 */
async function setReport($: EngineInterface, state: TurnReport['state'], running: Running = { background: false }): Promise<void> {
  const next = reportOf(state, turnReport.since, running)
  const isSame = turnReport.state === next.state && turnReport.background === next.background
  // B1640: a change of `unsure` alone is told too, with the time as it was (the guess ended while a task of its own runs on).
  if (isSame && turnReport.agents === next.agents && turnReport.unsure === next.unsure) return
  turnReport = isSame ? next : { ...next, since: await $.clock.now() }
  void reportToBoard($)
  void keepCopy($)
}

/** The report as the chat stands now, unless a question is open: busy in a turn, else idle with what still runs. */
async function reportNow($: EngineInterface): Promise<void> {
  const running = isInTurn || openForms > 0 ? undefined : await backgroundNow($)
  // Read again after the wait: a question may be open, or a turn may have begun.
  if (openForms === 0) await setReport($, isInTurn ? 'busy' : 'idle', running)
}

/** Redesign Part 1: tells the board this chat's turn state now (`REPORT_PATH`), as this chat. It never throws. */
async function reportToBoard($: EngineInterface): Promise<void> {
  if (myself === null || chatsDir === null) return
  try {
    const project = chatsDir.slice(0, chatsDir.length - CHATS_DIR.length - 1)
    const board = parseBoard(await $.fs.read(inFolder(project, BOARD_FILE)))
    if (board !== null) await askBoard($, board, REPORT_PATH)
  } catch {
    // no board runs, or it did not answer: the next ping tells it
  }
}

/**
 * Redesign Part 1, Review Focus 1: the ping while no take goes (a clear on its way): the report alone, so a clear that
 * takes longer than the board's `unknownAfterSeconds` does not turn the chat unknown. One at a time, as a take.
 */
async function pingReport($: EngineInterface): Promise<void> {
  const now = await $.clock.now()
  if (reportingSince !== null && now - reportingSince < TAKE_MS) return
  reportingSince = now
  try {
    await reportToBoard($)
  } finally {
    if (reportingSince === now) reportingSince = null
  }
}

/** Asks the board, as this chat: its name and its session, with the key from the board's file. */
async function askBoard($: EngineInterface, board: Board, path: string, more: Record<string, unknown> = {}): Promise<string | null> {
  if (myself === null) return null
  const answer = await $.http.fetch(`${board.url}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Board-Key': board.key, [MOD_HEADER]: MOD_VERSION },
    // Redesign Part 1: a take (the ping) and a report carry the chat's turn state as it stands when they go out. 8c (0.30.0):
    // with the word its turn runs on and the turn's own start (`reportBody`), for the board's wait line.
    body: JSON.stringify({ chat: myself.name, session: await $.session.id(), ...more, ...(path === TAKE_PATH || path === REPORT_PATH ? { report: reportBody(turnReport, turnWords, reportRun, (reportSeq += 1), compacting) } : {}) }),
  })
  // B463: a chat renamed in the app learns its new name here, at the next take, whatever wakes it.
  if (answer.status === 409) await followShown($, answer.text)

  return answer.ok ? answer.text : null
}

/**
 * B463: a chat renamed in the app goes on under its old name until it learns the new one. The board's refusal of that
 * name says the name it shows the session under: the chat joins under it as by its title (so a chat that was taken out
 * stays out), once. True when this chat's name changed.
 */
async function followShown($: EngineInterface, refusal: string): Promise<boolean> {
  try {
    const shown = shownName(refusal)
    if (shown === null || myself === null || shown === myself.name || chatsDir === null) return false
    const list = parseList(await $.fs.read(inFolder(chatsDir, LIST_FILE)).catch(() => ''))
    if (list === null) return false
    const before = myself.name
    // The review of B463: a rename keeps what the card says (a question open to the person stays theirs). Chat 1's review (4): the join
    // waits for its card write SET_TASK_MS at most (`join`); a quick one is followed by the call under the new name as before, a slow
    // one finishes on its own and the 409 is answered (the next call goes under the new name).
    await joinByTitle($, `${list.prefix}${shown}`, 'waiting')
    return myself !== null && myself.name !== before
  } catch {
    return false
  }
}

/**
 * B297: one call of the work tool, sent to the worker board as this chat: `{ ok, text }`, the board's answer or one
 * line saying why there is none. It never throws. B463: refused under a name the board no longer shows this chat
 * under, it follows the board's name and asks once more, with the same request id.
 */
async function workOnBoard($: EngineInterface, fields: Record<string, unknown>, request: string | null = null, limitMs: number | null = WORK_CALL_MS): Promise<WorkAnswer> {
  const answer = await workOnce($, fields, request, limitMs)
  if (answer.status !== 409 || !(await followShown($, answer.text))) return answer

  return workOnce($, fields, request, limitMs)
}

/**
 * 2026-10-31 (the person, on B799: "asking me when the board is off is suppose to be reported to the supervisor"): what the
 * work tool adds when the board does not answer. The Supervisor starts the board and files an incident; the chat goes on.
 */
const BOARD_DOWN = ' If it still does not answer in a minute, tell the Supervisor with mcp__ccd_session_mgmt__send_message (its session id is in the list of chats, mcp__workers__chat action list) and go on with your step; never ask the person to start the board.'

/** B297: one call of the work tool as `workOnBoard`, asked once. */
async function workOnce($: EngineInterface, fields: Record<string, unknown>, request: string | null, limitMs: number | null): Promise<WorkAnswer> {
  if (myself === null || chatsDir === null) return { ok: false, text: 'This chat is not in the list of chats: the work tool is for the chats of the list.' }
  try {
    const project = chatsDir.slice(0, chatsDir.length - CHATS_DIR.length - 1)
    const board = parseBoard(await $.fs.read(inFolder(project, BOARD_FILE)).catch(() => ''))
    if (board === null) return { ok: false, text: 'The worker board is not running: nothing was recorded. Try again once it runs.' + BOARD_DOWN }
    // B412: the call's request id: the board gives a repeat of it the first answer, so a call is recorded once.
    const asked = $.http.fetch(`${board.url}${WORK_PATH}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Board-Key': board.key, [MOD_HEADER]: MOD_VERSION, ...(request === null ? {} : { [REQUEST_HEADER]: request }) },
      // Who asks is the mod's to say, never the chat's.
      body: JSON.stringify({ ...fields, chat: myself.name, session: await $.session.id() }),
    })
    // B445: the engine's fetch has no time limit of its own: a board that holds the call is a time-out, said with its
    // seconds (a cut answer: B412 asks again with the same request id).
    let timer: { cancel: () => void } | null = null
    // The mod's own late calls (workLate) wait as long as the board takes (limitMs null): their answer closes a form's ask.
    const late = limitMs === null ? new Promise<null>(() => {}) : new Promise<null>(done => { timer = $.clock.after(limitMs, () => done(null)) })
    const answer = await Promise.race([asked, late]).finally(() => (timer as { cancel: () => void } | null)?.cancel())
    if (answer === null) {
      asked.catch(() => {})
      const why = `timed out after ${String((limitMs ?? WORK_CALL_MS) / 1000)} s`
      return { ok: false, text: `The worker board did not answer (${why}): nothing was recorded. Try again in a moment.${BOARD_DOWN}`, isCut: true, isRefused: false, why }
    }
    // B445: the board's own words with the HTTP status beside them.
    if (!answer.ok) return { ok: false, text: answer.text.trim() === '' ? `The worker board refused it (HTTP ${String(answer.status)}).` : `${answer.text.trim()} (HTTP ${String(answer.status)})`, status: answer.status }

    return { ok: true, text: answer.text, status: answer.status }
  } catch (error) {
    // B412: a board that took no connection has recorded nothing; one whose answer was cut off may have.
    const isRefused = /ECONNREFUSED/.test(String((error as { message?: unknown } | undefined)?.message ?? error))
    // B440: the reason, so a board that is slow, gone or on another port can be told apart (one line, no stack).
    let why = ''
    try {
      const cause = error instanceof Error ? (error as Error & { cause?: { code?: unknown } }).cause?.code : undefined
      const text = String(error instanceof Error ? error.message : error)
      why = (typeof cause === 'string' ? `${text}, ${cause}` : text).split('\n')[0].trim().slice(0, 200)
    } catch {
      // A thrown value that cannot be turned into text: the line without a reason.
    }
    const reason = why === '' ? '' : ' (' + why + ')'
    return { ok: false, text: 'The worker board did not answer' + reason + ': nothing was recorded. Try again in a moment.' + BOARD_DOWN, isCut: true, isRefused, why }
  }
}

/** B445: how long one work call may wait for the board's answer before it counts as timed out. */
const WORK_CALL_MS = 10_000

/** B412: one answer of the board to a work call; `isCut` when none came (`isRefused`: it took no connection). */
type WorkAnswer = { ok: boolean; text: string; status?: number; isCut?: boolean; isRefused?: boolean; why?: string }

/**
 * B412: a new request id for one work call: this session, the time, and the count of this process. B1631: the count is taken before
 * the waits: calls that start together, in the same millisecond, read the same later count after them and shared one id.
 */
async function newRequest($: EngineInterface): Promise<string> {
  const count = (requestCount += 1)
  return `${await $.session.id()}-${String(await $.clock.now())}-${String(count)}`.replace(/[^\w.:-]/g, '_').slice(-100)
}

/** B412: how often, and how far apart, the work tool asks again with the same request id when no answer came. */
const AGAIN_TRIES = 3
const AGAIN_MS = 2000

/**
 * B412: a call of the chat's own work tool: on an answer that was cut off (the board started anew, or took long) it is
 * asked again with the same request id, which the board answers with the first answer, also while the board starts
 * anew. Still without one, it says that it is not known whether the call was recorded, instead of "nothing was
 * recorded", so the chat looks first.
 */
async function workTool($: EngineInterface, fields: Record<string, unknown>, afterAnswer: (answer: WorkAnswer) => Promise<void> = async () => {}, got: WorkInFlight | null = null): Promise<{ answer: WorkAnswer; owns: boolean }> {
  // Chat 1's review (10): the same call again while its repeats are pending (the model asked once more before the board showed it)
  // reuses the request id, so the board records it once.
  const key = JSON.stringify(fields)
  const pending = repeating.get(key)
  const request = pending !== undefined ? pending.request : await newRequest($)
  if (got !== null) {
    got.key = key
    got.request = request
  }
  const answer = await workOnBoard($, fields, request)
  if (got !== null) got.answer = answer
  // A board that took no connection has recorded nothing: that is said at once. Only a cut answer is asked again.
  if (answer.isCut !== true || answer.isRefused === true) {
    // Chat 1's verifier (12): settling is a claim: the call's follow-up runs once, by this call or by the repeat that got the answer first.
    if (pending === undefined) return { answer, owns: true }
    const owns = answer.ok && !pending.settled
    if (answer.ok) pending.settled = true
    return { answer, owns }
  }
  // 0.31.1 (F4): the repeats run detached, so the tool's hook never sleeps (the sleeps were its own time, 6 s of a 10 s budget): the
  // board answers a repeat of the request id with the first answer, so the call is recorded once, and the chat is told to look.
  // Chat 1's review (9): a repeat that gets the board's answer runs the call's own follow-up (the card, the flags, the open instructions).
  if (pending === undefined) {
    const entry = { request, settled: false }
    repeating.set(key, entry)
    void repeatWork($, fields, request, entry, afterAnswer).catch(() => undefined).finally(() => { if (repeating.get(key) === entry) repeating.delete(key) })
  }
  const reason = answer.why === undefined || answer.why === '' ? '' : ` (${answer.why})`
  return { owns: false, answer: { ...answer, text: `${NOT_KNOWN}${reason} It is asked again in the background with the same request id, ${String(AGAIN_TRIES)} times; its result comes by itself (the card and the chat's own bookkeeping follow). Do not call again: run work next (or work list) to see whether it is there.${BOARD_DOWN}` } }
}

/** 0.31.1: the cut calls whose repeats are pending, by their fields: the request id to reuse, and whether an answer came. */
const repeating = new Map<string, { request: string; settled: boolean }>()
/** Chat 1's final check (7): what the work tool's hook knows of a call in flight when its deadline falls: the request and the board's answer, if in. */
type WorkInFlight = { key: string | null; request: string | null; answer: WorkAnswer | null; entry: { request: string; settled: boolean } | null }

/** 0.31.1: the cut call asked again, AGAIN_TRIES times AGAIN_MS apart, outside any hook; the board records a request id once; the board's answer runs the follow-up. */
async function repeatWork($: EngineInterface, fields: Record<string, unknown>, request: string, entry: { settled: boolean }, afterAnswer: (answer: WorkAnswer) => Promise<void>): Promise<void> {
  for (let tries = 0; tries < AGAIN_TRIES && !entry.settled; tries += 1) {
    await $.clock.sleep(AGAIN_MS)
    if (entry.settled) return
    const answer = await workOnBoard($, fields, request)
    if (answer.isCut === true) continue
    // Chat 1's verifier (12): the model's own call again may have claimed the answer meanwhile: then its follow-up ran, and this runs none.
    if (entry.settled) return
    entry.settled = true
    if (answer.ok) await afterAnswer(answer).catch(() => undefined)
    return
  }
}

/** B412: what the work tool says when the board's answer was cut off and asking again brought none. */
const NOT_KNOWN = 'The worker board did not answer in time: not known whether it was recorded.'

/**
 * B298: one call of the work tool made by the mod itself (an instruction filed, a turn ended): the board's answer as
 * fields, or null when there is none (no board, no work store, a refusal). Silent: nothing changes for the chat when
 * the board does not take it; the board says on its own page what is wrong.
 */
async function workQuietly($: EngineInterface, fields: Record<string, unknown>): Promise<Record<string, unknown> | null> {
  const call = await workLate($, fields)
  return call.read
}

/**
 * B412: a call of the mod's own as `workQuietly`, which also says whether the board refused it (`isRefused`) or took
 * longer than it may hold anything (`late`: the call itself, still running, which gives its fields once the board
 * answers). A call that was late is never filed a second time: the board may have recorded it.
 */
async function workLate($: EngineInterface, fields: Record<string, unknown>, waitMs = BOARD_WAIT_MS): Promise<{ read: Record<string, unknown> | null; isRefused: boolean; late: Promise<Record<string, unknown> | null> | null; request: string | null }> {
  try {
    if (myself === null) await withinTime($, changeMine($, () => null))
    // Review of B298: a board that hangs or starts anew holds the person's prompt a moment at most.
    const request = await newRequest($)
    const running = workOnBoard($, fields, request, null)
    const answer = await withinTime($, running, waitMs)
    if (answer === null) return { read: null, isRefused: false, late: running.then(late => fieldsOf(late), () => null), request }
    return { read: fieldsOf(answer), isRefused: !answer.ok && answer.isCut !== true, late: null, request }
  } catch {
    return { read: null, isRefused: false, late: null, request: null }
  }
}

/**
 * Clear after each step: a turn's end the board did not answer in time (`late`, the call still on its way), to be asked
 * again with the same request id (B412: the board answers a repeat with its kept answer and records nothing twice).
 */
type EndedRetry = { fields: Record<string, unknown>; request: string; late: Promise<Record<string, unknown> | null> | null }

/**
 * Clear after each step: how long the clear's decision waits for a slow answer to the report's turn's end (the board
 * runs the report's check then), how long it waits for the first call, and how often it asks again in between.
 */
const LATE_ENDED_MS = 15_000
const LATE_FIRST_MS = 4_000
const LATE_AGAIN_MS = 3_000

/** Clear after each step: the board's answer to a turn's end that came late: the first call's, else a repeat's; null for none in 15 s. */
async function endedLate($: EngineInterface, retry: EndedRetry): Promise<Record<string, unknown> | null> {
  const start = await $.clock.now()
  const left = async (): Promise<number> => LATE_ENDED_MS - ((await $.clock.now()) - start)
  let read = retry.late === null ? null : await Promise.race([retry.late, $.clock.sleep(LATE_FIRST_MS).then(() => null, () => null)])
  while (read === null && (await left()) > 0) {
    read = fieldsOf(await workOnBoard($, retry.fields, retry.request, Math.max(500, Math.min(2 * LATE_AGAIN_MS, await left()))))
    if (read === null && (await left()) > 0) await $.clock.sleep(Math.min(LATE_AGAIN_MS, await left()))
  }
  return read
}

/** What a turn's end the board answered brings: the pause, the asks it filed of the block, the role; true when it put out a line for this chat. */
async function tookEnded($: EngineInterface, ended: Record<string, unknown>): Promise<boolean> {
  // Pause 2: the same answer carries the pause state: the next batch needs no call of its own. B786: one that names
  // none leaves the last reading.
  pauseRead = { pause: parsePause(ended.pause) ?? pauseRead?.pause ?? null, at: await $.clock.now() }
  notePause(pauseRead.pause)
  const filed = ended.asked
  if (Array.isArray(filed)) blockAsks = filed.filter((id): id is string => typeof id === 'string')
  const left = ended.left
  blockLeft = Array.isArray(left) ? left.filter((one): one is string => typeof one === 'string') : []
  lastRole = roleFrom(ended) ?? lastRole
  // T8.5: an answer with `handover` is the sequence's; one without, today's path (an older board, "timers").
  await setOnSequence($, parseHandover(ended) !== null)
  const line = (ended.pull as { text?: unknown } | undefined)?.text
  return typeof line === 'string' && line !== ''
}

/** B412: the fields of the board's answer to a mod's own call, or null; the open instructions it names are kept. */
function fieldsOf(answer: WorkAnswer): Record<string, unknown> | null {
  try {
    if (!answer.ok) return null
    const read: unknown = JSON.parse(answer.text)
    if (typeof read !== 'object' || read === null || Array.isArray(read)) return null
    const open = openFrom(read)
    if (open !== null) {
      openInstructions = open
      isOpenKnown = true
    }
    return read as Record<string, unknown>
  } catch {
    return null
  }
}

/** Review of B298: how long the mod's own calls to the board may hold a prompt, a turn's end or a form. */
const BOARD_WAIT_MS = 1500

/** B484: how long a turn's end that hands the board a "For you" block may be held: the board files its asks then, and the chat learns which. */
const ASKED_WAIT_MS = 6000

/**
 * B484: the board's answer to a turn's end that came after the turn was let go: what it filed and left out still reaches
 * this chat, unless the chat was cleared (or is being decided on) meanwhile: then the answer is dropped, and said once.
 */
async function takeLateEnded($: EngineInterface, late: Promise<Record<string, unknown> | null>, session: string): Promise<void> {
  try {
    const read = await late
    if (read === null) return
    const files = Array.isArray(read.asked) && read.asked.length > 0 || Array.isArray(read.left) && read.left.length > 0
    if (!files) return
    // The decision on a clear takes the answer itself (clearWhenAnswered).
    if (isDecidingClear) return
    if (clearing !== null || (await $.session.id()) !== session) {
      await tell($, 'The worker board answered after this chat was cleared: what it filed from the "For you" block is on the board, not in this chat.')
      return
    }
    await tookEnded($, read)
  } catch {
    // the chat learns it from the board's page
  }
}

/** Review of B298: the answer of `run`, or null when it takes longer than the board may hold anything. */
async function withinTime<T>($: EngineInterface, run: Promise<T>, waitMs = BOARD_WAIT_MS): Promise<T | null> {
  return Promise.race([run, $.clock.sleep(waitMs).then(() => null, () => null)])
}

/**
 * 0.31.1 (F4, chats losing the mod): every hook of this mod runs under the engine's budget of its OWN time (10 s; a `next` or `$`
 * call in flight does not count, a clock wait and a wait on this mod's own promises do), and one still running 5 s after the budget
 * ran out counts toward a runaway that unloads the mod for the rest of the process. So a hook's work is raced against HOOK_MS and the
 * dispatch's own abort signal: past either, the hook answers `fallback` and the work finishes detached (its errors swallowed).
 */
const HOOK_MS = 5000
async function withinHook<T>($: EngineInterface, work: Promise<T>, fallback: () => T, next: HookNext | null = null, ms = HOOK_MS): Promise<T> {
  // Two bounds (chat 1's review, 2): the clock's timer (a main-thread op: a main stall holds it), and the dispatch's own abort signal,
  // which the hooks worker fires from its own timer when the budget ran out (and at the person's interrupt), so the hook settles inside
  // the linger whatever the main thread does. The test kit aborts the signal as soon as a hook beneath settles, with budget left: an
  // abort that leaves budget is the kit's, not the engine's, and is not read.
  let timer: Timer | null = null
  let onAbort: (() => void) | null = null
  const late = new Promise<typeof LATE>(done => {
    timer = $.clock.after(ms, () => done(LATE))
    if (next !== null) {
      // Chat 1's verifier (3): the person's interrupt aborts with budget left and carries a reason, as the engine's expiry does; a bare
      // abort with budget left is the kit's. Either way the work goes on detached.
      onAbort = () => { if ((next.budget?.remainingMs ?? 1) <= 0 || next.signal.reason !== undefined) done(LATE) }
      if (next.signal.aborted) onAbort()
      else next.signal.addEventListener('abort', onAbort)
    }
  })
  try {
    const out = await Promise.race([work.then(value => ({ value })), late])
    if (out === LATE) {
      work.catch(() => null)
      return fallback()
    }
    return out.value
  } finally {
    (timer as Timer | null)?.cancel()
    if (next !== null && onAbort !== null) next.signal.removeEventListener('abort', onAbort)
  }
}
/** What `withinHook` reads of a hook's `next`: its abort signal and its budget. */
type HookNext = { readonly signal: AbortSignal; readonly budget?: { readonly remainingMs?: number } }
const LATE = Symbol('late')

/**
 * Pause 2: the pause state, read from the board unless the last reading is younger than `PAUSE_MS`. Never throws.
 * B786: a board that names no pause (silent, late, an old board's refusal) is no reading: the last one stands, so a
 * pause is never taken as over before the board said so; the board is asked again after `PAUSE_MS`, as after a reading.
 */
async function pauseNow($: EngineInterface, isFresh = false, { noClock = false } = {}): Promise<PauseState | null> {
  try {
    // Chat 1's review (3): on a tool call's path no clock op (a main stall counts it): the tick's last reading of the clock stands in.
    const now = noClock && clockSeen !== null ? clockSeen : await $.clock.now()
    clockSeen = now
    if (!isFresh && pauseRead !== null && now - pauseRead.at < PAUSE_MS) return pauseRead.pause
    const pause = parsePause(await workQuietly($, { action: 'pause-state' }))
    pauseRead = { pause: pause ?? pauseRead?.pause ?? null, at: now }
    notePause(pauseRead.pause)
    return pauseRead.pause
  } catch {
    return pauseRead?.pause ?? null
  }
}
/** 0.31.1: the clock as last read by the tick or a hook, for the paths that may read no clock of their own. */
let clockSeen: number | null = null
/** 0.31.1: whether the tick's beat (its card write) is under way. */
let isBeating = false

/**
 * Pause 2: the pause's lines for this chat where it is (`pauseContexts`), each once. At a prompt the board is asked
 * only at the first one of this process, while the last reading was a pause or a resume, or when the words speak of a
 * resume (the board's "resume", the main chat's "resume your step": then anew); else the last reading stands.
 */
/**
 * The pause's lines for a hook: `commit` builds them where they are pushed, against what is given at that moment (a claim: two prompts
 * in flight give a once-line once), marks them given (in memory and, for the resume line, in the store) and uses the first prompt up.
 */
type PauseGiven = { commit: () => string[] }
const NO_PAUSE_LINES: PauseGiven = { commit: () => [] }
async function pauseLines($: EngineInterface, where: PauseWhere, text = ''): Promise<PauseGiven> {
  try {
    if (myself === null) await withinTime($, changeMine($, () => null))
    if (myself === null) return NO_PAUSE_LINES
    // Chat 1's check of 0.31.2 (2): the first prompt is used up by `commit`, so a first prompt dropped as late reads the pause again.
    const isFirst = where === 'prompt' && isFirstPrompt
    // Words of a resume come right after Resume all: they are read anew, whatever the last reading said.
    const isResume = where === 'prompt' && /\bresume\b/i.test(text)
    const isAsked = where !== 'prompt' || isFirst || isResume || pauseRead?.pause?.state !== 'running'
    const pause = isAsked ? await pauseNow($, isResume, { noClock: where === 'batch' }) : pauseRead?.pause ?? null
    if (where === 'prompt' && isAsked && !isInTurn) isReadForTurn = true
    // The review of Pause 2: the main chat is told whom to wake once per resume, also over a new process of its chat.
    const resumeKey = pause?.state === 'resuming' && myself.role === 'main' ? `resume:${String(pause.since ?? 0)}` : null
    const store = resumeKey === null ? null : resumeGivenKey(await $.session.id())
    if (store !== null && resumeKey !== null && !pauseGiven.has(resumeKey)) {
      const told = await withinTime($, $.store.get(store).catch(() => undefined))
      if (told === pause?.since) pauseGiven.add(resumeKey)
    }
    // Chat 1's verifier (4), final check (3, 6), check of 0.31.2 (2, 3): the lines are built by `commit`, which the caller runs in the
    // same step as it pushes them, against `pauseGiven` as it stands then (marking them there; the resume line in the store, detached):
    // a hook that went late drops nothing used up, so the next prompt builds the lines again; a second prompt in flight builds a
    // once-line no second time.
    const role = myself.role
    const since = pause?.since ?? 0
    const commit = (): string[] => {
      const hadResume = resumeKey !== null && pauseGiven.has(resumeKey)
      const lines = pauseContexts(pause, { role, where, given: pauseGiven, isFirst, turn: turnNumber })
      if (where === 'prompt') isFirstPrompt = false
      if (store !== null && resumeKey !== null && !hadResume && pauseGiven.has(resumeKey)) void $.store.set(store, since).catch(() => undefined)
      return lines
    }

    return { commit }
  } catch {
    return NO_PAUSE_LINES
  }
}

/** B300: whether this chat is a worker whose card holds no task, or only one it reported: it is free for the next. */
async function holdsNothing($: EngineInterface): Promise<boolean> {
  try {
    if (myself?.role !== 'worker') return false
    const dir = await findChatsDir($)
    const mine = dir === null ? null : await readChat($, dir, await $.session.id())

    return mine !== null && (mine.task === null || mine.task.isReported)
  } catch {
    return false
  }
}

/**
 * Chat 1's final check (4): the forms whose hook went late on the engine's budget and whose `next` threw (the engine ran the form
 * itself): their asks are closed with the real result by the catch-all tool.call hook, which awaits the form beneath (`closeOrphans`);
 * the turn's end is the last net (`closeOrphanForms`: answered in the chat).
 */
type OrphanForm = { filing: Promise<FiledForm[]>; filed: FiledForm[] }
let orphanForms: OrphanForm[] = []
function closeOrphans($: EngineInterface, result: unknown): void {
  for (const orphan of orphanForms.splice(0)) void afterForm($, { filed: orphan.filed, filing: orphan.filing, result, isAnswered: true }).catch(() => undefined)
}
async function closeOrphanForms($: EngineInterface): Promise<void> {
  const orphans = orphanForms.splice(0)
  for (const orphan of orphans) {
    const filed = await withinTime($, orphan.filing, ASKED_WAIT_MS)
    for (const one of filed ?? []) {
      const id = typeof one.id === 'string' ? one.id : await withinTime($, one.id)
      if (id !== null) await workQuietly($, { action: 'answered-in-chat', id, text: 'answered in the chat' })
    }
    openFiled.delete(orphan.filed)
  }
  void keepCopy($)
}
/** 0.38.1: the asks of every question form not closed on the board yet: a copy of the mod that loads meanwhile closes them (`copyNow`). */
const openFiled = new Set<FiledForm[]>()
/** 0.38.1: the ask of each popup that still stands, by the call's id, once the board gave it (`openPopups` holds the promise). */
const popupAsks = new Map<string, string>()

/** The question form opens: this chat asks (its report, its card). */
async function askingSaid($: EngineInterface): Promise<void> {
  await setReport($, 'asking')
  await say($, 'asking')
}

/** The question form returned: busy or idle again, the card working, every ask it filed closed with the answer (or withdrawn). */
async function afterForm($: EngineInterface, f: { filed: FiledForm[]; filing: Promise<FiledForm[]>; result: unknown; isAnswered: boolean }): Promise<void> {
  await reportNow($)
  // An interrupted turn has ended by now: its file is not set back to working.
  if (isInTurn) await say($, 'working')
  // Chat 1's review (6): the filing finished meanwhile, or is given its time now (a board call, outside any hook).
  await withinTime($, f.filing, ASKED_WAIT_MS)
  // Review of B299: a form that returned is answered, also in the person's own words; one closed unanswered goes.
  for (const one of f.filed) {
    const answer = formAnswer((f.result as { result?: unknown } | undefined)?.result, one.text)
    const close = (id: string): Promise<unknown> => workQuietly($, f.isAnswered ? { action: 'answered-in-chat', id, text: answer === '' ? 'answered in the chat' : answer } : { action: 'withdraw', id, why: 'the question form was closed without an answer' })
    if (typeof one.id === 'string') {
      await close(one.id)
      continue
    }
    // B412: an ask whose filing answered late is closed once its answer is there: at once when it is there within a
    // moment, else when it comes.
    const late = one.id
    const id = await withinTime($, late)
    if (id !== null) await close(id)
    else void late.then(lateId => (lateId === null ? null : close(lateId))).catch(() => null)
  }
  openFiled.delete(f.filed)
  void keepCopy($)
}

/** B299: files the questions of the app's question form on the board as asks: `[{ id, text }]` of those it took. */
/**
 * A popup that may wait for the person (popup.ts): a call that does not run long by itself and is still running after
 * STUCK_SHOWN_MS is filed on the board as an ask in the chat's name (under the card's step when the board takes it
 * there) and the chat reports itself asking; `stop` once the call goes on withdraws the ask first, then the chat is busy
 * again. 2026-10-30 (the person: "i got a popup for all workers ... they didnt need an approve"): no card for the
 * permission check's asks any more: in auto mode the mode settles them, often slowly, with no popup.
 */
function watchPopup($: EngineInterface, call: { tool: string; tool_use_id?: string; input: unknown }): { stop: () => Promise<void> } {
  const id = call.tool_use_id
  if (id === undefined || !isShownForTime(call.tool)) return { stop: async () => {} }
  let isStopped = false
  let isShown = false
  const show = async (): Promise<void> => {
    if (isStopped || isShown) return
    isShown = true
    openForms += 1
    const filing = filePopup($, call)
    openPopups.set(id, filing)
    void filing.then(ask => {
      if (ask !== null && openPopups.has(id)) popupAsks.set(id, ask)
      void keepCopy($)
    }).catch(() => undefined)
    await setReport($, 'asking')
    await say($, 'asking')
  }
  const timer = $.clock.after(STUCK_SHOWN_MS, () => { void show().catch(() => null) })
  return {
    stop: async () => {
      isStopped = true
      timer.cancel()
      if (!isShown) return
      // The ask goes first: a report that fails must not leave the card standing ("why dont the popups dissappear").
      closePopup($, id, 'the call went on')
      openForms -= 1
      await reportNow($)
      if (isInTurn) await say($, 'working')
    },
  }
}

/** Withdraws the popup ask of that call, once its id is known; nothing when it has none. */
function closePopup($: EngineInterface, id: string, why: string): void {
  const ask = openPopups.get(id)
  openPopups.delete(id)
  popupAsks.delete(id)
  if (ask !== undefined) void ask.then(askId => (askId === null ? null : workQuietly($, { action: 'withdraw', id: askId, why }))).catch(() => null)
}

/** The ask for a popup (popup.ts `popupText`), kind do, answered in the chat only; its id, or null when none was filed. */
async function filePopup($: EngineInterface, call: { tool: string; input: unknown }): Promise<string | null> {
  try {
    const dir = await findChatsDir($)
    const of = dir === null ? null : cardStep(await readChat($, dir, await $.session.id()))
    const ask = { action: 'ask', kind: 'do', via: 'form', text: popupText(call.tool, call.input) }
    let filed = of === null ? null : await workLate($, { ...ask, of })
    if (filed === null || filed.isRefused) filed = await workLate($, ask)
    return idOf(filed.read) ?? (filed.late === null ? null : idOf(await filed.late))
  } catch {
    return null
  }
}

async function fileForm($: EngineInterface, input: unknown, filed: FiledForm[] = []): Promise<FiledForm[]> {
  try {
    const questions = formQuestions(input)
    if (questions.length === 0) return filed
    const dir = await findChatsDir($)
    const of = dir === null ? null : cardStep(await readChat($, dir, await $.session.id()))
    for (const question of questions) {
      const ask = { action: 'ask', kind: 'decide', via: 'form', text: question.text, options: question.options }
      // Under the card's step when the board takes it there, else on its own. B412: only when the board refused it
      // under the step: one that answered late may have filed it, and its ask is closed once the late answer comes.
      let call = of === null ? null : await workLate($, { ...ask, of })
      if (call === null || call.isRefused) call = await workLate($, ask)
      const id = idOf(call.read)
      if (id !== null) filed.push({ id, text: question.text })
      else if (call.late !== null) filed.push({ id: call.late.then(idOf), text: question.text })
    }
  } catch {
    // the form is asked all the same
  }
  return filed
}

/** B412: an ask filed for a question of the form: its id, or the late answer that brings it. */
type FiledForm = { id: string | Promise<string | null>; text: string }

/** B412: the id of the ask a call filed, or null. */
const idOf = (read: Record<string, unknown> | null): string | null => (typeof read?.id === 'string' ? read.id : null)

/** 0.31.0, Task 6: the taken words whose fate this process told the board (typed or not), each once; the newest REPORTED_KEEP. */
const reportedWords = new Set<string>()
const REPORTED_KEEP = 200
/** True the first time a word is marked reported (it is told now), false when it was told before. */
function markReported(id: string): boolean {
  if (reportedWords.has(id)) return false
  reportedWords.add(id)
  while (reportedWords.size > REPORTED_KEEP) reportedWords.delete(reportedWords.values().next().value as string)
  return true
}

/**
 * 0.31.0, Task 6: taken words a turn's prompt holds (the app merged queued prompts into one, and only the last submit
 * resolves): reported typed, each once. The board's file unreadable: nothing was told, so the words are not marked told (a
 * later resolve of their own submit, or the board's own net, settles them).
 */
async function reportEntered($: EngineInterface, ids: string[]): Promise<void> {
  const told = ids.filter(markReported)
  if (told.length === 0) return
  const project = chatsDir === null ? null : chatsDir.slice(0, chatsDir.length - CHATS_DIR.length - 1)
  const board = project === null ? null : parseBoard(await $.fs.read(inFolder(project, BOARD_FILE)).catch(() => ''))
  if (board === null) {
    for (const id of told) reportedWords.delete(id)
    return
  }
  await reportTyped($, board, told, [])
}

/**
 * Tells the board what became of the messages this chat took: typed here, or not. B532: with `why` per id, and the ids
 * it `refused` for good (too long, no text), which the board does not try again; a failed one it does.
 */
async function reportTyped($: EngineInterface, board: Board, typed: string[], failed: string[], why: Record<string, string> = {}, refused: string[] = []): Promise<void> {
  try {
    await askBoard($, board, TYPED_PATH, { typed, failed, ...(refused.length > 0 ? { refused } : {}), ...(Object.keys(why).length > 0 ? { why } : {}) })
  } catch {
    // the board shows the message as handed to this chat; the chat itself shows whether it arrived
  }
}

/**
 * Takes from the worker board what the person answered or typed there for this chat, and types it here as their
 * own words; the engine runs it once the chat is idle. The board marks a message taken when it hands it out, and
 * is told afterwards whether it was typed. Only a chat in the list asks, under its own name and session. Without
 * the board's file no board runs, and none is asked.
 */
async function takeFromBoard($: EngineInterface): Promise<void> {
  // Clear after each step: nothing is typed in while a clear is on its way: it waits for the conversation after it.
  if (myself === null || chatsDir === null) return
  // Redesign Part 1, Review Focus 1: the board still hears the chat's report at every ping meanwhile.
  if (typingHeld({ isClearing: clearing !== null || isDecidingClear, compacting: null }) !== null) return pingReport($)
  // B1653 (chat 1's review, 8): what a take brought while a compaction began is typed now, before anything new, in its order.
  if (compacting === null && heldTake !== null) {
    const kept = heldTake
    heldTake = null
    useTaken($, kept.board, kept.taken)
  }
  const now = await $.clock.now()
  if (!takeDue(isTaking, takingSince, now, TAKE_MS)) return
  // B1653 (chat 1's review, 1): while it compacts the take still goes, with `hold`: the board hands out nothing (its words and its
  // envelope wait there) and answers the statuses, so this chat's own Workers pane shows Compacting, never "board not reached".
  const isHeld = typingHeld({ isClearing: false, compacting }) !== null
  isTaking = true
  takingSince = now
  const mine = (takeNumber += 1)
  try {
    // The project's folder is the one that holds `.claude/chats`.
    const project = chatsDir.slice(0, chatsDir.length - CHATS_DIR.length - 1)
    const board = parseBoard(await $.fs.read(inFolder(project, BOARD_FILE)))
    if (board === null) return
    isBoardKnown = true
    const answer = await askBoard($, board, TAKE_PATH, isHeld ? { hold: true } : {})
    // B738: a board that does not answer leaves the list as the files say; the list reads this, never waits for the board.
    const taken = answer === null ? null : parseTaken(answer)
    // 2c: the board's statuses of its chats, kept with the time they came. A null take (board down, a 409 after a rename) leaves
    // the statuses to stand for 120 s (`boardReading`). An answer without statuses is an older board's: today's line, no mark.
    let isFirstStatuses = false
    if (taken !== null && taken.statuses !== null) {
      isFirstStatuses = statusesAt === null
      boardStatuses = taken.statuses
      statusesAt = now
    } else if (taken !== null && taken.isAnswer) answeredAt = now
    // The pane is drawn again when the board's verdict changed (a status, its why or tone, the held step), not at every take.
    const verdict = statusVerdict(boardStatuses)
    if (verdict !== shownVerdict || isFirstStatuses) {
      shownVerdict = verdict
      void refreshChats($)
    }
    // 0.32.0, point 2: a card whose task the board no longer gives this chat is cleared (a give-back, a stop, a drop).
    if (taken !== null && taken.statuses !== null) void clearStaleCard($, taken, now).catch(() => null)
    if (taken === null) return
    if (taken.refused.length > 0) void reportTyped($, board, [], [], taken.why, taken.refused)
    // B1653: a held take's answer carries no stop (the board said nothing of it): the one asked stays.
    if (isHeld) {
      // An older board that handed words out anyway: they wait here, as below.
      if (taken.messages.length > 0 || taken.handover !== null) heldTake = { board, taken: mergedTaken(heldTake?.taken ?? null, taken) }
      return
    }
    // The lazy clear (0.31.0, D5): a clear the board names at a take (B547's, none since T8.5 step 6) is not acted on: a clear
    // never runs alone; the one a worker owes comes with its next task's envelope.
    // B769: the person's stop or remove for this worker, told at its next tool call and prompt (once each).
    stopAsked = taken.stop
    // B1653 (chat 1's review, 8): a compaction that began while this take was on its way: what it brought waits for its end
    // (`heldTake`, typed at the first take after it), never typed into the compaction and never lost.
    if (compacting !== null) {
      heldTake = { board, taken: mergedTaken(heldTake?.taken ?? null, taken) }
      return
    }
    useTaken($, board, taken)
  } catch {
    // no board runs, or it did not answer: it is asked again at the next tick
  } finally {
    if (takeNumber === mine) isTaking = false
  }
}

/** B1653: two takes' answers as one, in their order: the words of both, the newer envelope. */
function mergedTaken(older: ReturnType<typeof parseTaken> | null, newer: NonNullable<ReturnType<typeof parseTaken>>): NonNullable<ReturnType<typeof parseTaken>> {
  if (older === null) return newer
  return { ...newer, messages: [...older.messages, ...newer.messages], handover: newer.handover ?? older.handover }
}

/** What a take brought, typed in: its envelope carried out, then its words as the person's own (split out of `takeFromBoard`, B1653). */
function useTaken($: EngineInterface, board: Board, taken: NonNullable<ReturnType<typeof parseTaken>>): void {
  try {
    // T8.5: the board's envelope that waited for this worker (late answer, an asleep chat, its set done): carried out now.
    // 0.32.0, point 4: with the last turn's context when it still holds (no new prompt or turn since, the same step), else none as before.
    if (taken.handover !== null) void carryEnvelope($, taken.handover, contextForTake(lastTurn, taken.handover, { prompts: promptCount, turn: turnNumber }) ?? { answer: '', asked: false, ended: null, step: null }).catch(() => null)
    for (const message of taken.messages) {
      if (typedIds.has(message.id)) continue
      typedIds.add(message.id)
      void keepCopy($)
      // 8c: noted before the submit, in the order the board handed them out (its outbox order), so the turn it starts names it.
      turnWords = wordTyping(turnWords, message.id, message.text, false, { run: processRun, at: Date.now() })
      void keepTypedWords($)
      void $.prompt.submit({ text: message.text, asUser: true }).then(
        // A prompt a hook dropped did not enter the chat, though the call itself went well.
        entered => {
          turnWords = wordSettled(turnWords, message.id, entered.drop === undefined)
          void keepTypedWords($)
          // 0.31.0, Task 6: a word its turn's start already reported typed (a merged prompt) is not reported again.
          if (!markReported(message.id)) return undefined
          return entered.drop === undefined
            ? reportTyped($, board, [message.id], [])
            : reportTyped($, board, [], [message.id], { [message.id]: typedWhy(entered.drop, 'a hook dropped it') })
        },
        reason => {
          turnWords = wordSettled(turnWords, message.id, false)
          void keepTypedWords($)
          if (!markReported(message.id)) return undefined
          return reportTyped($, board, [], [message.id], { [message.id]: typedWhy(reason, 'the chat did not take it') })
        },
      )
    }
  } catch {
    // a word that could not be typed is reported by its own submit; the board hands out the rest again
  }
}

/**
 * Starts a board through the launcher (board.ts `launchArgv`, 5c of 0.30.0): detached, its output appended to its log, no
 * pipe left open; the board outlives this chat. Before, it ran as this chat's child through a pipe that stopped being read
 * at a reload and then blocked the board (21:40 and 22:16 on 2026-11-02: its port held, no answer for 8 s and more).
 */
async function runBoard($: EngineInterface, board: BoardStart, cwd: string): Promise<void> {
  try {
    await $.process.run(launchArgv(board, cwd), { cwd, timeoutMs: LAUNCH_MS })
  } catch {
    // it could not start, or another chat's copy has the port: it is looked at again
  }
}

/**
 * Keeps the project's boards running: the launch entries the list of chats names under "boards". After the app
 * was closed the boards are gone with it; the first chat of the project that opens starts them again. Only a chat
 * in the list does this, and a board that does not come up is tried once a minute, not at every look.
 */
async function keepBoards($: EngineInterface): Promise<void> {
  if (isLookingAtBoards || myself === null || chatsDir === null) return
  const now = await $.clock.now()
  if (now - lastBoardsLook < BOARDS_MS) return
  lastBoardsLook = now
  isLookingAtBoards = true
  try {
    const project = chatsDir.slice(0, chatsDir.length - CHATS_DIR.length - 1)
    const boards = boardStarts(await $.fs.read(inFolder(chatsDir, LIST_FILE)), await $.fs.read(inFolder(project, LAUNCH_FILE)))
    for (const board of boards) {
      let isUp = true
      try {
        await $.http.fetch(board.url)
      } catch {
        isUp = false
      }
      const look = boardLook({ missed: boardMisses.get(board.name) ?? 0, isUp, triedAt: startTried.get(board.name) ?? -Infinity, now, retryMs: BOARD_RETRY_MS })
      boardMisses.set(board.name, look.missed)
      if (!look.isStart) continue
      startTried.set(board.name, now)
      void runBoard($, board, project)
    }
  } catch {
    // no list, no launch entries: the project keeps no board
  } finally {
    isLookingAtBoards = false
  }
}

/** How large the conversation is, in tokens; null when the engine does not say. */
async function sizeNow($: EngineInterface): Promise<number | null> {
  const { context } = await $.session.usage()
  if (typeof context.tokens === 'number') return context.tokens
  return typeof context.percent === 'number' && typeof context.window === 'number' ? Math.round((context.percent / 100) * context.window) : null
}

/** One line for the person, for a while. Where none can be shown, nothing else fails for it. */
async function tell($: EngineInterface, text: string): Promise<void> {
  try {
    await $.ui.toast(text, { timeoutMs: TELL_MS })
  } catch {
    // nowhere to show it
  }
}

/**
 * B63: compacts this chat when the turn in which it reported its task has ended, if it is large and at rest (see
 * `compactWhy`). It says in one line what it did, and keeps the sizes in the chat's file for the board. A
 * compaction that is refused, or that cannot run, leaves the conversation as it is.
 */
async function compactAfter($: EngineInterface, at: { moreFollows: boolean }, given: BoardRole | null = null): Promise<void> {
  // Clear after each step: a worker after its reported task; the main chat and the partners while they rest.
  // 0.28.0: a role-less call is a worker's only when this chat is not known to be the Product owner (read below with the list).
  let role = given
  let isWorker = role === null || role === 'worker'
  // B227: every way out says why on the chat's card, so the board and the main chat can see it; the unexpected ones
  // also in one line on the screen.
  const note = async (why: string, isExpected = false): Promise<void> => {
    if (!isExpected) await tell($, `Not compacted ${isWorker ? 'after this task' : 'while it rests'}: ${why}`)
    try {
      const now = await $.clock.now()
      await changeMine($, mine => ({ ...mine, compactNote: { at: now, why } }))
    } catch {
      // only the card does not learn of it
    }
  }
  const dir = await findChatsDir($)
  if (dir === null) return
  const list = parseList(await $.fs.read(inFolder(dir, LIST_FILE)).catch(() => ''))
  const chat = await readChat($, dir, await $.session.id())
  if (list === null || chat === null) return note('the list of chats or this chat\'s card could not be read')
  if (role === null && isOwnerChat(list, chat, lastRole)) {
    role = 'owner'
    isWorker = false
  }
  const before = await sizeNow($).catch(() => null)
  const why = compactWhy(chat, { ...at, tokens: before, above: list.compactAbove ?? 0, role, afterStep: list.afterStep })
  if (why !== null || before === null) return note(why ?? 'its size is not known', /small enough|main chat|switched off/.test(why ?? ''))
  const keep = compactKeep(`${list.prefix}${chat.name}`, `${list.prefix}${list.main}`, role ?? chat.role)
  const what = isWorker ? 'after the reported task' : 'while it rests'
  let done: Awaited<ReturnType<EngineInterface['session']['compact']>>
  try {
    done = await $.session.compact({ instructions: keep })
  } catch (err) {
    // B227: in the desktop app's chats (SDK sessions) the engine compacts only inside a turn, as /compact: the mod
    // runs that command, queued for when this chat is idle, and does not wait for it (this turn would wait on it).
    if (/headless|\/compact/i.test(reason(err))) return compactByCommand($, keep, before, note, what)
    return note(reason(err))
  }
  if (typeof done.skip === 'string') {
    if (/headless|\/compact/i.test(done.skip)) return compactByCommand($, keep, before, note, what)
    return note(done.skip)
  }
  // The engine's own count when it has one: the status line's figure is from the last request, before the compaction.
  const sizes = { before: done.tokensBefore ?? before, after: done.tokensAfter ?? 0 }
  const thousands = (tokens: number): string => `${Math.round(tokens / 1000)},000`
  await tell($, `Compacted ${what}: ${thousands(sizes.before)} tokens before${sizes.after > 0 ? `, ${thousands(sizes.after)} after` : ''}.`)
  try {
    const now = await $.clock.now()
    await changeMine($, mine => ({ ...mine, compacted: { at: now, ...sizes }, compactNote: undefined }))
  } catch {
    // the conversation is compacted all the same; only the board does not learn of it
  }
}

/**
 * B227: the compaction as the person's /compact would run it, once this chat is idle: the card says it is on its way,
 * then the sizes, or why it did not run. `before` is the size when the report's turn ended.
 */
async function compactByCommand($: EngineInterface, instructions: string, before: number, note: (why: string) => Promise<void>, what = 'after the reported task'): Promise<void> {
  // Clear after each step: one /compact on its way at a time; with prompts waiting, each turn's end would queue another.
  if (compactQueued) return
  compactQueued = true
  try {
    const now = await $.clock.now()
    // B1653: from its queueing nothing is typed in: its words would go before the /compact or be merged into it.
    if (compacting === null) compacting = { at: now, started: false }
    await changeMine($, mine => ({ ...mine, compactNote: { at: now, why: 'compacting with /compact once this chat is idle' } }))
  } catch {
    // the card only learns of it later
  }
  void $.command.run({ command: 'compact', args: instructions }).then(async () => {
    const after = await sizeNow($).catch(() => null)
    const thousands = (tokens: number): string => `${Math.round(tokens / 1000)},000`
    const isSmaller = after !== null && after < before
    await tell($, `Compacted ${what}: ${thousands(before)} tokens before${isSmaller ? `, ${thousands(after)} after` : ''}.`)
    const at = await $.clock.now()
    await changeMine($, mine => ({ ...mine, compacted: { at, before, after: isSmaller ? after : 0 }, compactNote: undefined }))
  }, (err: unknown) => note(`/compact did not run: ${reason(err)}`)).catch(() => null).finally(() => {
    compactQueued = false
    // B1653: a /compact that ended with no compaction begun (refused before it, or not run) holds nothing more.
    if (compacting !== null && !compacting.started) compactEnds($, null)
  })
}

/** Clear after each step: how long the board may take to put the conversation's log in its journal before the clear. */
const SAVE_LOG_MS = 5000
/** Clear after each step: a card's mark of a clear on its way is followed this long (a reload between the two). */
const MARK_MS = 10 * 60_000
/** Clear after each step: a /clear that has neither run nor been stopped by now is let go, so nothing waits on it for ever. */
const CLEAR_WAIT_MS = 2 * 60_000
/**
 * The lazy clear (0.31.0, R3 with D2): an envelope's /clear that has not run this long after it was queued is dropped
 * completely (no clear on its way, no card mark, no stored record), and only then is the envelope's line typed into the
 * old conversation: a /clear the app runs later finds nothing to run, so it never clears mid-task. The app runs a queued
 * /clear at once while the chat is idle, so this is the net only.
 */
const CLEAR_NET_MS = 20_000
const NET_WHY = `not run in ${String(CLEAR_NET_MS / 1000)} s`
/** D3: the words of a clear refused in the person's pause, exactly the board's PAUSED_WHY (chats.ts `clearWhy` says the same). */
const PAUSED_CLEAR_WHY = 'the person pauses the chats'
/** The Task 2 review: the ticket of the clear whose /clear runs now (its hook passed it on): no net drops it meanwhile. */
let clearRunning: number | null = null

/**
 * Clear after each step, at every tick: a clear whose new conversation started without a start this process heard (a
 * new session id, no hook) moves the card now, its start's words kept for the first prompt; a clear that neither ran nor
 * was stopped within two minutes is let go, and the card says so. B944: a /clear of the mod's that came while the clear
 * was on its way ran it or dropped it at once, so this let-go means no /clear came at all.
 */
async function settleClear($: EngineInterface): Promise<void> {
  const decided = clearing
  if (decided === null) return settleStoredClear($)
  try {
    if ((await $.session.id()) !== decided.from) {
      if (!isInTurn) await moveAfterClear($)
      return
    }
    const age = (await $.clock.now()) - decided.at
    // The Task 2 review: its /clear runs right now: neither net drops it (its end moves the card and types the line).
    if (clearRunning !== null && clearRunning === decided.ticket) return
    // The lazy clear (D2): an envelope's /clear not run within CLEAR_NET_MS: dropped completely, then its line goes.
    if (handing !== null && handing.ticket === decided.ticket && age >= CLEAR_NET_MS) return await lineWithoutClear($, decided, handing)
    if (age < CLEAR_WAIT_MS) return
    // Its /clear, should it still come, is refused: it is no clear on its way any more.
    await dropClear($, '/clear did not run within two minutes')
  } catch {
    // looked at again at the next tick
  }
}

/**
 * The lazy clear (0.31.0, D2 with D9): the envelope's clear is dropped completely before its line goes: no clear on its way,
 * the card's mark taken off, the stored record marked `lineTyped` and then forgotten (a reload in between never types the
 * line twice, and its /clear finds no mark to run by). Only then the envelope's line is typed into the old conversation.
 * `lineTyped` is written before the line is submitted: at most once is the trade (a reload in that gap loses the line, and
 * the board's NET_MS shows the hand-over UNKNOWN), never twice.
 */
async function lineWithoutClear($: EngineInterface, decided: Clearing, handed: Handing): Promise<void> {
  clearing = null
  handing = null
  if (decided.kept !== undefined) await keepLineTyped($, decided.kept, decided.from)
  try {
    const now = await $.clock.now()
    await changeMine($, mine => ({ ...mine, clearing: undefined, clearNote: { at: now, why: NET_WHY } }))
  } catch {
    // only the card does not learn of it
  }
  await clearRefused($, handed.envelope, handed.outcome, NET_WHY)
  if (decided.kept !== undefined) void forgetClear($, decided.kept, decided.from)
}

/** D9: the stored clear of `ticket` is marked: its line went without the clear. */
async function keepLineTyped($: EngineInterface, ticket: string, from: string): Promise<void> {
  try {
    const key = pendingClearKey(from)
    const kept = parsePendingClear(await $.store.get(key))
    if (kept?.ticket === ticket) await $.store.set(key, { ...kept, lineTyped: true })
  } catch {
    // forgotten right after all the same
  }
}

/** Clear after each step: the clear decided on this session is dropped; its /clear, if it still comes, is refused. */
async function dropClear($: EngineInterface, why: string): Promise<void> {
  if (clearing === null) return
  const dropped = clearing
  clearing = null
  if (dropped.kept !== undefined) void forgetClear($, dropped.kept, dropped.from)
  // The lazy clear (0.31.0): the clear of an envelope that was dropped: told at once, and its line goes anyway, at the next
  // ping (this runs inside a prompt's or the /clear's own hook, where the app takes no prompt).
  if (handing !== null && handing.ticket === dropped.ticket) void clearRefused($, handing.envelope, handing.outcome, why, { atNextPing: true }).catch(() => null)
  // Chat 1's review (5): the card's note runs detached (the chain is own time under the hook's budget).
  void $.clock.now().then(now => changeMine($, mine => ({ ...mine, clearing: undefined, clearNote: { at: now, why } }))).catch(() => undefined)
}

/** Clear after each step: the clear a card's own mark stands for (written just before /clear), while it is fresh. */
function markOf(chat: ChatFile, from: string, now: number, within = MARK_MS): Clearing | null {
  const mark = chat.clearing
  if (mark === undefined || now - mark.at >= within) return null
  return { from, chat, step: mark.step, log: mark.log, file: null, at: mark.at, prompts: promptCount, turn: turnNumber, ticket: 0 }
}

/**
 * Clear after each step: a /clear this mod queued before it was loaded anew: the card's own mark is fresh, and nothing
 * came in since this copy of the mod started, nor (0.38.1, `isClearLate`) in the copy before it since it decided that clear.
 * The clear it stands for, or null.
 */
async function pendingMark($: EngineInterface): Promise<Clearing | null> {
  // Before the host's answer nothing is known of that copy: no clear.
  if (!isDecided || isInTurn || isClearLate || promptCount !== 0 || turnNumber !== 0) return null
  const dir = await findChatsDir($)
  const id = await $.session.id()
  const chat = dir === null ? null : await readChat($, dir, id)
  return chat === null ? null : markOf(chat, id, await $.clock.now(), CLEAR_WAIT_MS)
}

/**
 * How many subagents of this chat run, by the engine's own list (a workflow's agents are not in it); null when the list could not
 * be read. The one rule for it: the clear and the compaction go by it (`busyWhy`), and so does the report (`backgroundNow`).
 */
async function agentsRunning($: EngineInterface): Promise<number | null> {
  try {
    return (await $.agent.list()).filter(agent => agent.status === 'running' || agent.status === 'pending' || agent.status === 'waiting').length
  } catch {
    return null
  }
}

/** Clear after each step: what of this chat still runs after its turn ended (a subagent of its own); null for nothing, or not known. */
async function busyWhy($: EngineInterface): Promise<string | null> {
  const running = await agentsRunning($)
  return running === null || running === 0 ? null : `a subagent it started still runs (${String(running)})`
}

/**
 * Why the chat's own turn lets no clear out: one runs, or (0.38.1) one may, after a load (`isTurnDoubted`: a question may be open
 * in it); null for neither. The /clear would run right after that turn, and its conversation would be lost. A doubted turn is no
 * refusal that a turn's end settles (board.ts TURN_OR_PROMPT_WHYS; none may come): a hand-over's line goes without its clear.
 */
function turnWhy(): string | null {
  return isInTurn ? 'a turn is running' : isTurnDoubted ? 'a turn may still run: the mod was loaded anew' : null
}

/**
 * Clear after each step: what becomes of the chat when a turn of it has ended. A worker that reported its step in it is
 * cleared ("afterStep": "clear" in the list of chats) or compacted (the default); the main chat and the partners are
 * never cleared (nor the Product owner), and are compacted at rest above the list's threshold, once per turn. The supervisor's chat (the
 * board's role supervisor, or the list's "supervisor" when the board did not answer) is cleared after every turn,
 * without a log, so each sweep starts empty.
 */
async function whenTurnEnds($: EngineInterface, f: { isReported: boolean; moreFollows: boolean; step: string | null; answer: string; ended: Record<string, unknown> | null; asked: boolean; retry: EndedRetry | null; since: { prompts: number; turn: number } }): Promise<void> {
  const dir = await findChatsDir($)
  if (dir === null) return
  const list = parseList(await $.fs.read(inFolder(dir, LIST_FILE)).catch(() => ''))
  const chat = await readChat($, dir, await $.session.id())
  // 0.28.0: the Product owner is never a worker, also when the board's answer names no role (an older board): the list names it,
  // or the board named it before.
  const role = roleOrOwner(f.ended, list, chat, lastRole)
  if (role === 'supervisor' || (role === null && isSupervisorOf(list, chat))) return clearSupervisor($, chat)
  if ((role ?? chat?.role ?? 'worker') === 'worker') {
    // T8.5: a board slow to answer may still bring its envelope in that answer: carried out when it comes (the decision on
    // a reported step's clear below waits for it and reads it itself).
    const isClearLate = f.isReported && list !== null && chat !== null && list.afterStep === 'clear' && f.ended === null && f.retry !== null
    const late = f.retry?.late ?? null
    if (!isClearLate && f.ended === null && late !== null) void envelopeWhenAnswered($, late, { answer: f.answer, asked: f.asked, ended: null, step: f.step, since: f.since }).catch(() => null)
    if (!f.isReported) return
    // The lazy clear (0.31.0, D5): a worker on the sequence is never cleared by the mod alone, also when the board did not
    // answer its report's turn's end: the board names the clear it owes with its next task. A late answer may still bring
    // that envelope (`clearWhenAnswered` carries it).
    if (isOnSequence && f.retry === null && list?.afterStep === 'clear') return
    if (list !== null && chat !== null && list.afterStep === 'clear') {
      // The board was slow to answer the report's turn's end (it checks the report then): the decision waits for its
      // answer without holding the turn's end.
      if (f.ended === null && f.retry !== null) {
        void clearWhenAnswered($, { list, chat, ...f, retry: f.retry }).catch(() => null)
        return
      }
      return clearAfter($, { list, chat, role, ...f })
    }
    return compactAfter($, { moreFollows: f.moreFollows }, role)
  }
  return restCompact($, list, role ?? chat?.role ?? null)
}

/** The main chat and the partners: compacted at rest, once per turn, one /compact at a time, unless the list says not. */
async function restCompact($: EngineInterface, list: ChatList | null, role: BoardRole | null): Promise<void> {
  if (restTurn === turnNumber) return
  restTurn = turnNumber
  // The list may switch it off ("compactAtRest": false); one /compact on its way is enough.
  if (list?.compactAtRest === false || compactQueued) return
  // At rest: nothing of it runs on, and (0.38.1) no turn may still run after a load.
  if (isTurnDoubted || (await busyWhy($)) !== null) return
  return compactAfter($, { moreFollows: false }, role)
}

/**
 * Clear after each step: the decision on a reported step whose turn's end the board answered late. It waits up to 15 s
 * for the answer (the first call's, else a repeat with the same request id), nothing typed in meanwhile, and decides
 * then with every guard of that moment: a prompt or turn that came in meanwhile means no clear; a partner the answer
 * names is compacted at rest; no answer at all falls back as before (compacted, the card saying why).
 */
async function clearWhenAnswered($: EngineInterface, c: { list: ChatList; chat: ChatFile; isReported: boolean; moreFollows: boolean; step: string | null; answer: string; asked: boolean; retry: EndedRetry; since: { prompts: number; turn: number } }): Promise<void> {
  // Chat 1's verifier (11): the counts as the turn ended (its snapshot), not as they stand now: a turn that began meanwhile is what the guard is for.
  const since = c.since
  isDecidingClear = true
  let ended: Record<string, unknown> | null = null
  let pulled = false
  try {
    ended = await endedLate($, c.retry)
    if (ended !== null) pulled = await tookEnded($, ended)
  } catch {
    // no answer: decided as without one
  } finally {
    isDecidingClear = false
  }
  try {
    const role = roleOrOwner(ended, c.list, c.chat, lastRole)
    // T8.5: the late answer carries the board's hand-over: no clear of the mod's own; its envelope, if any, is carried out.
    const handover = parseHandover(ended)
    if (handover !== null) {
      if (handover.envelope !== null) await carryEnvelope($, handover.envelope, { answer: c.answer, asked: c.asked, ended, step: c.step, since })
      return
    }
    if (role !== null && role !== 'worker') await restCompact($, c.list, role)
    // The lazy clear (D5): no answer with an envelope for a worker on the sequence: no clear of the mod's own (no lone clear).
    else if (!isOnSequence) {
      if (isInTurn || promptCount !== since.prompts || turnNumber !== since.turn) {
        const now = await $.clock.now()
        await changeMine($, mine => ({ ...mine, clearNote: { at: now, why: 'a new prompt came in before the clear' } }))
      } else await clearAfter($, { ...c, role, ended, since })
    }
  } catch (err) {
    await tell($, `Not cleared after this task: ${reason(err)}`)
  }
  if (pulled && clearing === null && !isInTurn) await takeFromBoard($)
}

/**
 * Clear after each step: a worker whose turn reported its step is cleared: the board keeps its conversation as a log
 * first (`save-log`; no log, no clear), the card is marked, and /clear runs once the chat is idle. When it may not be
 * cleared (`clearWhy`: no worker as the board says, the person pauses, a question the board did not file, something
 * still running, or a prompt that came in meanwhile) it is compacted as before, and its card says why.
 *
 * T8.5: the clear of a board's envelope (`handover`) has every guard of this one; one that may not run is not compacted
 * instead: its card says why, and (the lazy clear, 0.31.0) its line goes anyway into the old conversation, the outcome
 * cleared false with its clearWhy (`clearRefused`). Once queued, the envelope waits for its /clear (`handing`): its line
 * follows in the fresh conversation, or without the clear after CLEAR_NET_MS.
 */
async function clearAfter($: EngineInterface, c: { list: ChatList; chat: ChatFile; role: BoardRole | null; isReported: boolean; moreFollows: boolean; step: string | null; answer: string; ended: Record<string, unknown> | null; asked: boolean; since?: { prompts: number; turn: number }; handover?: { envelope: Envelope; outcome: Outcome } }): Promise<void> {
  // The person's pause as read for this clear (below), once read: under it the envelope's line does not go either (D3).
  let isPausing: boolean | undefined
  const instead = async (why: string, isBackground = false): Promise<void> => {
    try {
      const now = await $.clock.now()
      await changeMine($, mine => ({ ...mine, clearNote: { at: now, why }, clearing: undefined }))
    } catch {
      // only the card does not learn of it
    }
    // The lazy clear (0.31.0): the envelope's clear did not run: told at once, and its line goes anyway (nothing compacted).
    if (c.handover !== undefined) return clearRefused($, c.handover.envelope, c.handover.outcome, why, { isBackground, isPaused: isPausing })
    await compactAfter($, { moreFollows: c.moreFollows }, 'worker')
  }
  // B1645 (chat 1's decision 2, A): every clear reads the turn's context as it stands now, also one decided on a late answer of the
  // board's: the host's late answer may have added the record's message to another chat and its step since (`takeTurnEnd`).
  if (c.since !== undefined) {
    const live = lastTurnOf({ answer: c.answer, asked: c.asked, ended: c.ended, step: c.step, since: c.since })
    c = { ...c, asked: live.asked, step: live.step }
  }
  // B417: the board read the block itself and says how many questions it read and could not file (a block with more,
  // past nine or too long for the call, leaves some unfiled).
  const isUnfiled = unfiledAsk(c.answer, c.ended) || isForYouCut(c.answer)
  // A message to another chat in this turn (a question to the main chat): its answer would come into a cleared conversation.
  const running = turnWhy() !== null || c.asked ? null : await busyWhy($)
  const busy = turnWhy() ?? (c.asked ? 'it sent another chat a message in this turn and waits for its answer' : running)
  // B763: the pause as it stands now, read anew: the kept reading may be the last turn's end's, inside a pause that has
  // ended since, or a late turn's end's, from before a pause that began while the decision waited. A board that does not
  // answer leaves the last reading (`pauseNow`, B786).
  const pause = await pauseNow($, true)
  isPausing = pause?.state === 'pausing'
  const why = clearWhy({ role: c.role, isReported: c.isReported, isPaused: isPausing, isUnfiled, busy })
  // T8.5: a subagent it started that still runs is background work it started (the outcome's `background`).
  if (why !== null) return instead(why, running !== null && why === running)
  const from = await $.session.id()
  // What the chat had seen when the decision began: at the turn's end, also when it waited for the board.
  const prompts = c.since?.prompts ?? promptCount
  const turn = c.since?.turn ?? turnNumber
  if (isInTurn || promptCount !== prompts || turnNumber !== turn) return instead('a new prompt came in before the clear')
  // The board writes the log, never the model; without the log there is no clear.
  const answer = await workOnBoard($, { action: 'save-log', stepId: c.step ?? '' }, await newRequest($), SAVE_LOG_MS)
  const saved = fieldsOf(answer)
  const log = typeof saved?.log === 'string' && saved.log !== '' ? saved.log : null
  const file = typeof saved?.file === 'string' && saved.file !== '' ? saved.file : null
  // T8.5: the board refuses the log (409) while background work the chat started still runs.
  if (log === null || file === null) {
    const said = c.handover === undefined ? `its conversation could not be saved as a log (${answer.ok ? 'the board named no log' : answer.text.slice(0, 160)})` : logRefusedWhy(answer)
    return instead(said, answer.status === 409 || (await backgroundNow($)).background)
  }
  if (c.handover !== undefined) await postStage($, c.handover.envelope.id, { stage: 'log-saved', log })
  if (isInTurn || promptCount !== prompts || turnNumber !== turn) return instead('a new prompt came in before the clear')
  const now = await $.clock.now()
  // The mark on the card, written just before /clear: the conversation after it finds its card by it (a reload between).
  const marked = await changeMine($, mine => ({ ...mine, clearing: { at: now, step: c.step, log }, clearNote: undefined }))
  if (marked === null) return instead('this chat\'s card could not be written')
  queueClear($, { from, chat: marked, step: c.step, log, file, at: now, prompts, turn }, instead, c.handover)
  await tell($, `Clearing this chat after ${c.step ?? 'its step'}: its conversation is kept in ${file}.`)
}

/**
 * Clear after each step: the /clear of a clear decided now (`c`, its mark on the card written), queued for when this chat
 * is idle, as /compact is; the command's own hook looks once more before it runs, and runs the clear still on its way
 * (B944: whichever /clear of the mod's comes first, its guards holding). One that does not run is said through `instead`. T8.5: the clear of an envelope
 * (`handover`) is kept with its ticket (`handing`) before the command goes, so the line follows that very /clear.
 */
function queueClear($: EngineInterface, c: Omit<Clearing, 'ticket'>, instead: (why: string) => Promise<void>, handover?: { envelope: Envelope; outcome: Outcome }): void {
  clearTickets += 1
  const ticket = clearTickets
  // B944 (0.30.0): the clear on its way is kept in the mod's store under a key of its own (this process's run and its
  // ticket), with its envelope, so a reload or a new process still runs it and settles the envelope.
  const key = clearTicket(reportRun, ticket)
  clearing = { ...c, ticket, kept: key }
  if (handover !== undefined) {
    handing = { ...handover, ticket }
    // The lazy clear (D1, D9): the stage told at once, with the clear's key as its ticket.
    void postStage($, handover.envelope.id, { stage: 'clear-queued', ticket: key }).catch(() => null)
  }
  queuedClears.push(ticket)
  void keepCopy($)
  const kept: PendingClear = { ticket: key, from: c.from, step: c.step, at: c.at, envelope: handover?.envelope ?? null, outcome: handover === undefined ? null : { ...handover.outcome }, lineTyped: false }
  void (async () => {
    await $.store.set(pendingClearKey(c.from), kept).catch(() => undefined)
    return $.command.run({ command: 'clear' })
  })().then(() => {
    // The app answered the /clear: it ran or the hook refused it; either way the store no longer keeps it on its way.
    void forgetClear($, key, c.from)
  }, async (err: unknown) => {
    const at = queuedClears.indexOf(ticket)
    if (at >= 0) queuedClears.splice(at, 1)
    void forgetClear($, key, c.from)
    if (clearing?.ticket !== ticket) return
    clearing = null
    await instead(`/clear did not run: ${reason(err)}`)
  }).catch(() => null)
}

/**
 * B944: the clear the mod's store keeps as on its way for this session (the round-2 review: one key per session, since the
 * store is one file for every chat of the plugin and a shared key let chats overwrite and delete each other's); null for none.
 */
async function pendingClearKept($: EngineInterface): Promise<PendingClear | null> {
  try {
    const kept = parsePendingClear(await $.store.get(pendingClearKey(await $.session.id())))
    return kept !== null && kept.from === (await $.session.id()) ? kept : null
  } catch {
    return null
  }
}

/** B944: the store no longer keeps the clear of `ticket` on its way (it ran, was dropped or settled). */
async function forgetClear($: EngineInterface, ticket: string, from: string): Promise<void> {
  try {
    const key = pendingClearKey(from)
    if (parsePendingClear(await $.store.get(key))?.ticket === ticket) await $.store.delete(key)
    if (storedClear?.ticket === ticket) storedClear = null
  } catch {
    // the next process finds it and settles it by the net
  }
}

/**
 * B944: at a tick with no clear of its own on its way, a process looks once at the clear the store keeps (one an earlier
 * process of this chat queued before a reload), under this session's key. Its /clear may still come (the hook runs it by the
 * card's mark); one that has not come within two minutes is settled: its envelope failed with the why, the record deleted.
 * Another session's record is never read here, nor deleted.
 */
async function settleStoredClear($: EngineInterface): Promise<void> {
  if (!isStoreLooked) {
    isStoreLooked = true
    storedClear = await pendingClearKept($)
  }
  const kept = storedClear
  if (kept === null) return
  const age = (await $.clock.now()) - kept.at
  // The lazy clear (D2, D9): a kept envelope whose /clear has not run within CLEAR_NET_MS: the clear dropped (marked, the
  // card's mark off, forgotten), then its line goes, once.
  const isNet = kept.envelope !== null && !kept.lineTyped && age >= CLEAR_NET_MS
  if (!isNet && age < CLEAR_WAIT_MS) return
  // The Task 2 review: this process is done with the record at once, before any await: a store that fails to forget it
  // never brings it (and its line) back at the next tick.
  storedClear = null
  if (isNet) await keepLineTyped($, kept.ticket, kept.from)
  await failKeptClear($, kept, isNet ? NET_WHY : '/clear did not run within two minutes')
}

/**
 * B944: a kept clear that will not run: the store emptied, the card's mark taken off. The lazy clear (0.31.0): then (D2's
 * order: the mark is gone before the line, so a late /clear finds nothing to run by) its envelope's line goes anyway, once
 * (never when the record says it went), and the clear stays owed.
 */
async function failKeptClear($: EngineInterface, kept: PendingClear, why: string): Promise<void> {
  await forgetClear($, kept.ticket, kept.from)
  try {
    const now = await $.clock.now()
    await changeMine($, mine => ({ ...mine, clearing: undefined, clearNote: { at: now, why } }))
  } catch {
    // only the card does not learn of it
  }
  if (kept.envelope !== null && !kept.lineTyped) await clearRefused($, kept.envelope, { ...NO_OUTCOME, ...(kept.outcome ?? {}) }, why).catch(() => null)
}

/**
 * T8.5: where an envelope is carried out from: the turn's end the board answered (its answer, the "For you" items and the
 * message to another chat of that turn, the step it reported, what the chat had seen then), or a take (none of these).
 */
type EnvelopeAt = { answer: string; asked: boolean; ended: Record<string, unknown> | null; step: string | null; since?: { prompts: number; turn: number } }

/**
 * T8.5 (Workers mod 0.27.0; DESIGN.md "The envelope's contract for the Workers mod"): carries out the board's envelope,
 * once per id, in this order, stopping at the first that fails:
 * 1. `restart`: the log kept, the card marked, and nothing else (the board's hands restart the chat);
 * 2. `clear`: the log kept, the card marked, /clear, with every guard of the clear after a step (`clearAfter`); the rest
 *    follows once the /clear has run (`lineAfterClear`);
 * 3. `set`: already done by the board's hands before the envelope was handed out (the app refuses a chat's own model and
 *    effort): nothing is set here, and the outcome says null;
 * 4. `line`: typed in as one prompt, with the words a cleared chat gets beside it in a fresh conversation.
 * Then the outcome is told to the board once (`settleEnvelope`). It never types before the clear has run or been dropped
 * (the lazy clear: a clear that does not run never holds the line; every stage of it is told as it happens).
 */
async function carryEnvelope($: EngineInterface, envelope: Envelope, at: EnvelopeAt): Promise<void> {
  if (!(await claimEnvelope($, envelope.id))) return
  // B1228: the takes so far: a take of its step after this makes its line stale, should the line have to wait.
  envelopeTakes.set(envelope.id, takeCount)
  while (envelopeTakes.size > TAKES_KEEP) envelopeTakes.delete(envelopeTakes.keys().next().value as string)
  // The verifier (A): a newer envelope (also one a take brings at a ping) means the board let go of the waiting one: it gives way.
  if (heldLine !== null && heldLine.envelope.id !== envelope.id) {
    const gone = heldLine
    heldLine = null
    await letHeldGo($, gone).catch(() => null)
  }
  const outcome: Outcome = { ...NO_OUTCOME }
  if (envelope.restart) return restartEnvelope($, envelope, outcome, at.step ?? envelope.clear?.step ?? null)
  if (envelope.clear !== null) return clearEnvelope($, envelope, outcome, at)
  // The line is typed once the chat is idle: never waited for here (a turn's end would wait on itself).
  void typeLine($, envelope, outcome).catch(() => null)
}

/** T8.5: true when this envelope was not carried out before (by this process, or one before it: the mod's store); it is noted now. */
async function claimEnvelope($: EngineInterface, id: string): Promise<boolean> {
  if (carriedEnvelopes.has(id)) return false
  carriedEnvelopes.add(id)
  try {
    const kept: unknown = await $.store.get(CARRIED_KEY)
    const ids = Array.isArray(kept) ? kept.filter((one): one is string => typeof one === 'string') : []
    if (ids.includes(id)) return false
    await $.store.set(CARRIED_KEY, [...ids, id].slice(-CARRIED_KEEP))
  } catch {
    // this process keeps it all the same
  }
  return true
}

/**
 * T8.5: the envelope's restart, the mod's part of it: the board keeps the conversation as a log, the card is marked as
 * before a clear (the step, the log), and the outcome says restarted; the board's hands then restart the chat. Nothing else
 * of the envelope is done. Without the log it fails, with whether background work it started was why.
 */
async function restartEnvelope($: EngineInterface, envelope: Envelope, outcome: Outcome, step: string | null): Promise<void> {
  const answer = await workOnBoard($, { action: 'save-log', stepId: step ?? '' }, await newRequest($), SAVE_LOG_MS)
  const saved = fieldsOf(answer)
  const log = typeof saved?.log === 'string' && saved.log !== '' ? saved.log : null
  const file = typeof saved?.file === 'string' && saved.file !== '' ? saved.file : null
  if (log === null || file === null) return failEnvelope($, envelope, outcome, 'restarted', `its conversation could not be saved as a log (${answer.ok ? 'the board named no log' : answer.text.slice(0, 160)})`, answer.status === 409 || (await backgroundNow($)).background)
  const now = await $.clock.now()
  const marked = await changeMine($, mine => ({ ...mine, clearing: { at: now, step, log }, clearNote: undefined })).catch(() => null)
  if (marked === null) return failEnvelope($, envelope, outcome, 'restarted', 'this chat\'s card could not be written')
  outcome.restarted = true
  await tell($, `Restarting for the Workers mod ${envelope.version ?? 'installed'}: its conversation is kept in ${file}.`)
  void settleEnvelope($, envelope.id, outcome).catch(() => null)
}

/**
 * T8.5: the envelope's clear, as the clear after a step (`clearAfter`, every guard of it: the pause read anew, no new
 * prompt in between, no question unfiled, nothing of it running), for the step the clear names. One that may not run
 * is refused (its line goes anyway, `clearRefused`); one queued waits for its /clear (`handing`).
 */
async function clearEnvelope($: EngineInterface, envelope: Envelope, outcome: Outcome, at: EnvelopeAt): Promise<void> {
  const step = envelope.clear?.step ?? null
  // The lazy clear (D9): these are refusals too: the line goes anyway, the clear stays owed.
  if (clearing !== null) return clearRefused($, envelope, outcome, 'a clear is already on its way')
  if (isDecidingClear) return clearRefused($, envelope, outcome, 'its clear waits for the board\'s answer to its turn\'s end')
  const dir = await findChatsDir($)
  const list = dir === null ? null : parseList(await $.fs.read(inFolder(dir, LIST_FILE)).catch(() => ''))
  const chat = dir === null ? null : await readChat($, dir, await $.session.id())
  if (list === null || chat === null) return clearRefused($, envelope, outcome, 'the list of chats or this chat\'s card could not be read')
  await clearAfter($, { list, chat, role: 'worker', isReported: true, moreFollows: false, step, answer: at.answer, ended: at.ended, asked: at.asked, since: at.since, handover: { envelope, outcome } })
}

/**
 * T8.5: at a ping, the line of an envelope whose /clear has run (`lineWaiting`), once the card has moved: typed in now, the
 * start's words beside it, then the outcome. It never waits for the prompt (the engine runs it once the chat is idle).
 */
function lineAfterClear($: EngineInterface): void {
  const waiting = lineWaiting
  if (waiting === null || typingHeld({ isClearing: clearing !== null, compacting }) !== null || movingAfterClear !== null) return
  lineWaiting = null
  // The app hands a mod's own prompt to none of its own hooks: the start's words go into the prompt's text, before the line.
  // The lazy clear: a line whose clear did not run goes into the old conversation, with no start's words.
  const words = waiting.envelope.line === null || !waiting.isCleared ? [] : pendingStart.splice(0)
  // 0.38.1: the record lets go of it first: a load right now loses the line (the board's net takes its task back), never types it twice.
  void keptFirst($).then(() => typeLine($, waiting.envelope, waiting.outcome, words)).catch(() => null)
}

/**
 * T8.5: the envelope's line typed in as the board's word (as a take types it), then the outcome told: typed, or why not.
 * In a conversation a clear just started, the start's words (`words`, who it is, its rules, its log) go in with this very
 * prompt, before the line.
 */
async function typeLine($: EngineInterface, envelope: Envelope, outcome: Outcome, words: string[] = []): Promise<void> {
  if (envelope.line !== null) {
    if (envelope.line.length > MOST_CHARS) {
      outcome.typed = false
      outcome.why = `its line is too long: ${envelope.line.length} > ${MOST_CHARS} characters`
    } else {
      const text = [...words, envelope.line].join('\n\n')
      // 8c: the envelope is an outbox message: its id is the word its turn runs on. 4c (0.30.0): the exact times in the outcome,
      // `typedAt` just before the submit and `enteredAt` when it resolved (the line entered the chat), so the board's take-back
      // rule compares a turn with the line's own entry, not the envelope's hand-out (the 11:07 case: handed out 11:01:57, entered
      // 11:07:22 after the wake's first turn of 11:06:56-11:07:21 had ended).
      turnWords = wordTyping(turnWords, envelope.id, text, true, { run: processRun, at: Date.now() })
      void keepTypedWords($)
      // The review of 0.30.0: each clock read is one that cannot throw, so neither the settle is skipped nor `typed` flipped.
      const typedAt = await Promise.resolve($.clock.now()).catch(() => null)
      if (typedAt !== null) outcome.typedAt = typedAt
      try {
        const entered = await $.prompt.submit({ text, asUser: true })
        outcome.typed = entered.drop === undefined
        turnWords = wordSettled(turnWords, envelope.id, outcome.typed)
        void keepTypedWords($)
        if (entered.drop === undefined) {
          // The review of 0.30.0: the submit resolves once the line entered and its turn started, so the clock now may be a few
          // ms past that turn's start, and the board's take-back (`turnSince >= enteredAt`) would never count the line's own
          // turn. When that turn has begun on this very line, its start (read before the busy) is the entry, at the latest.
          // The round-2 review: a clock read that fails leaves enteredAt out (0 would let any turn's end take the task back).
          const now = await Promise.resolve($.clock.now()).catch(() => null)
          if (now !== null) outcome.enteredAt = turnWords.word === envelope.id && turnWords.turn !== null ? Math.min(turnWords.turn, now) : now
        } else outcome.why = typedWhy(entered.drop, 'a hook dropped it')
      } catch (err) {
        turnWords = wordSettled(turnWords, envelope.id, false)
        void keepTypedWords($)
        outcome.typed = false
        outcome.why = typedWhy(err, 'the chat did not take it')
      }
    }
  }
  await settleEnvelope($, envelope.id, outcome)
}

/**
 * T8.5: a part of the envelope failed (`field`, with its why and whether background work the chat started was why): the
 * rest is not done, and the board is told at once (it takes the task back and holds the worker with the why).
 */
async function failEnvelope($: EngineInterface, envelope: Envelope, outcome: Outcome, field: 'cleared' | 'restarted' | 'typed', why: string, isBackground = false): Promise<void> {
  if (handing?.envelope.id === envelope.id) handing = null
  outcome[field] = false
  outcome.why = why.replace(/\s+/g, ' ').trim().slice(0, 200)
  outcome.background = isBackground
  // Never held for the board's answer: a turn's end or a take is not kept waiting on it.
  void settleEnvelope($, envelope.id, outcome).catch(() => null)
}

/**
 * T8.5: the envelope's outcome told to the board, once per id: `typed` with `handover` (its id) and `outcome`. A board that
 * does not answer is asked again a few times (it settles an id once, so a repeat changes nothing); then its net decides.
 * The lazy clear (0.31.0, D1): with every stage of its clear this process told (`stages`, top-level; a repeat is ignored).
 */
async function settleEnvelope($: EngineInterface, id: string, outcome: Outcome): Promise<void> {
  if (settledEnvelopes.has(id)) return
  settledEnvelopes.add(id)
  const stages = envelopeStages.get(id) ?? []
  await tellBoard($, { handover: id, outcome: { ...outcome }, ...(stages.length === 0 ? {} : { stages: stages.slice(0, MOST_STAGES) }) })
}

/** T8.5: one post of the settle route (`typed`), asked again a few times while the board does not answer. It never throws. */
async function tellBoard($: EngineInterface, body: Record<string, unknown>): Promise<void> {
  for (let tries = 1; tries <= SETTLE_TRIES; tries += 1) {
    try {
      const dir = chatsDir ?? await findChatsDir($)
      const project = dir === null ? null : dir.slice(0, dir.length - CHATS_DIR.length - 1)
      const board = project === null ? null : parseBoard(await $.fs.read(inFolder(project, BOARD_FILE)).catch(() => ''))
      if (board === null) return
      if (myself === null) await withinTime($, changeMine($, () => null))
      if (await askBoard($, board, TYPED_PATH, body) !== null) return
    } catch {
      // asked again below
    }
    if (tries < SETTLE_TRIES) await $.clock.sleep(SETTLE_AGAIN_MS)
  }
}

/**
 * The lazy clear (0.31.0, R3 with D1): a stage of the envelope's clear, dated by the mod's clock the moment it happens and
 * told to the board at once through the settle route (`typed` with `handover` and `stages`), never held for its answer.
 * Each stage name once per envelope; all of them go again with the final outcome.
 */
async function postStage($: EngineInterface, id: string, stage: Omit<ClearStage, 'at'>): Promise<void> {
  const at = await Promise.resolve($.clock.now()).catch(() => null)
  if (at === null) return
  const had = envelopeStages.get(id) ?? []
  if (had.some(one => one.stage === stage.stage)) return
  const one = { ...stage, at } as ClearStage
  envelopeStages.set(id, [...had, one])
  while (envelopeStages.size > STAGES_KEEP) envelopeStages.delete(envelopeStages.keys().next().value as string)
  void tellBoard($, { handover: id, stages: [one] }).catch(() => null)
}

/** The lazy clear (0.31.0): why the board kept no log before an envelope's clear, in the words the board shows. */
function logRefusedWhy(answer: WorkAnswer): string {
  if (answer.ok) return 'the board refused the log: it named no log'
  if (answer.isCut === true) return answer.why?.startsWith('timed out') === true ? `the board did not answer in ${String(SAVE_LOG_MS / 1000)} s` : `the board did not answer${answer.why === undefined || answer.why === '' ? '' : ` (${answer.why})`}`
  return `the board refused the log: ${answer.text.replace(/\s+/g, ' ').trim().slice(0, 160)}`
}

/**
 * The lazy clear (0.31.0, R2 with D3): the envelope's clear did not run (`why`): told at once as the stage `clear-refused`,
 * and its line goes anyway into the old conversation; the outcome says cleared false with its clearWhy (always words). The
 * clear stays owed: the board names it again with the next task, and never holds the worker for it. Under the person's
 * pause no line goes: the outcome says typed null with the pause's words (PAUSED_WHY on the board), and the board takes the
 * task back as at any pause. B1228 (X201, 0.33.0): refused for a turn or a prompt (`isTurnOrPromptWhy`), the line is not typed:
 * it waits for the turn's end (`holdLine`, `retryHeldLine`), where the clear is tried again first. `atNextPing`: the line waits for the next ping (inside a prompt's or the /clear's own hook the
 * app takes no prompt). The mod knows no usage limit: a full limit is the board's (it hands out nothing then).
 */
async function clearRefused($: EngineInterface, envelope: Envelope, outcome: Outcome, why: string, o: { isBackground?: boolean; isPaused?: boolean; atNextPing?: boolean } = {}): Promise<void> {
  if (handing?.envelope.id === envelope.id) handing = null
  const said = why.replace(/\s+/g, ' ').trim().slice(0, 200)
  const words = said === '' ? 'no reason given' : said
  const isPausing = o.isPaused ?? isPaused(await pauseNow($))
  // The landing order this relies on (the Task 2 review): a 0.31.0 mod settles cleared:false with its line typed, which a
  // board older than 0.31.0 reads as a failed clear (HELD, the task taken back while the worker is on it). The board lands
  // first and the mod reaches a chat only after it (at its own load or its process's restart); never roll the board back below 0.31.0 while 0.31.0
  // mods run.
  outcome.cleared = false
  // D3 (the Task 2 review): under the person's pause the outcome's clearWhy is exactly the board's PAUSED_WHY, whatever
  // refused the clear (the 20 s net, a drop, a kept clear): the board releases such a refusal at the resume by these words.
  // The refusal's own words stay in the stage.
  outcome.clearWhy = isPausing ? PAUSED_CLEAR_WHY : words
  outcome.background = o.isBackground === true
  await postStage($, envelope.id, { stage: 'clear-refused', why: words })
  if (isPausing) return settleEnvelope($, envelope.id, outcome)
  // B1228 (X201): refused for a turn or a prompt: the line waits for the turn's end, where the clear is tried again first.
  if (envelope.line !== null && isTurnOrPromptWhy(words)) return holdLine($, envelope, outcome, words)
  if (o.atNextPing === true && envelope.line !== null) {
    lineWaiting = { envelope, outcome, ticket: 0, isCleared: false }
    void keepCopy($)
    return
  }
  void typeLine($, envelope, outcome).catch(() => null)
}

/**
 * B1228 (X201): the line of an envelope whose clear a turn or a prompt refused waits in `heldLine`, told to the board at once as
 * the stage `line-waiting` (the board's net holds while the chat's turn runs). Nothing is typed now: the turn's end tries the
 * clear again first (`retryHeldLine`). A line of an earlier envelope still waiting gives way, untyped (`letHeldGo`).
 */
async function holdLine($: EngineInterface, envelope: Envelope, outcome: Outcome, why: string): Promise<void> {
  const earlier = heldLine
  const session = await Promise.resolve($.session.id()).catch(() => null)
  heldLine = { envelope, outcome, session, isPauseSeen: false }
  void keepCopy($)
  if (earlier !== null && earlier.envelope.id !== envelope.id) void letHeldGo($, earlier).catch(() => null)
  await postStage($, envelope.id, { stage: 'line-waiting', why })
}

/** B1228, lens 1 (1): a pause read while a line waits: the board took its task back then, so the line never goes (`retryHeldLine`). */
function notePause(pause: PauseState | null): void {
  // Chat 1's review (1): only 'pausing' takes the board's work back (its pause.mjs HOLDS); the resume window is no pause here.
  if (heldLine !== null && pause?.state === 'pausing') heldLine.isPauseSeen = true
}

/**
 * B1228: true when the waiting line's step was taken by this chat after its envelope was carried (`heldLineVerdict`), or, lens 1
 * (2): a take whose answer was cut, when the board's fresh status of this chat names that step as held.
 */
function isHeldStale(held: HeldLine): boolean {
  if (heldLineVerdict(held.envelope.step, carriedAt(held), stepTakes) === 'stale') return true
  const own = myself === null ? undefined : boardStatuses.find(one => one.name === myself?.name)
  const isFresh = statusesAt !== null && clockSeen !== null && clockSeen - statusesAt < STATUS_FRESH_MS
  return isFresh && held.envelope.step !== null && own?.held?.id === held.envelope.step
}

/** B1228: the take count when the waiting line's envelope was carried. */
function carriedAt(held: HeldLine): number {
  return envelopeTakes.get(held.envelope.id) ?? takeCount
}

/** B1228: a waiting line not typed (`why`): its outcome told so (the board settles TAKEN_ALREADY_WHY and GAVE_WAY_WHY delivered). */
async function settleUntyped($: EngineInterface, held: HeldLine, why: string): Promise<void> {
  await settleEnvelope($, held.envelope.id, { ...held.outcome, typed: null, why })
}

/**
 * B1228, lens 1 (1): a waiting line that gives way to a newer envelope is never typed (the board hands a second task only once it
 * let go of the first, so its line is stale): settled as taken already when it is, else GAVE_WAY_WHY.
 */
async function letHeldGo($: EngineInterface, held: HeldLine): Promise<void> {
  await settleUntyped($, held, isHeldStale(held) ? TAKEN_ALREADY_WHY : GAVE_WAY_WHY)
}

/**
 * B1228 (X201): the waiting line once the chat's turn has ended (`at`: that turn's answer, its message to another chat, the board's
 * answer to its end, its counts), in this order: its step taken meanwhile: not typed (TAKEN_ALREADY_WHY); a pause read while it
 * waited (the board took the task back then): not typed, the pause's words while it stands, else GAVE_WAY_WHY (a pause and its
 * resume with no reading between is not seen: the line then names a step no longer queued, and its take is refused); the person's stop or remove: not typed
 * (GAVE_WAY_WHY); no turn's context known (`at` null) or a /clear of the person's since (another session): the line alone, into the
 * conversation as it is; else its clear is tried again with every guard of the clear after a step (`clearEnvelope`, the pause read
 * anew), with a fresh outcome (the earlier refusal stays in the stages), and the line follows the clear, or goes without it when the
 * clear may not run. Refused again for a turn or a prompt, it waits again for the next turn's end. Nothing while a clear is on its way.
 */
async function retryHeldLine($: EngineInterface, at: EnvelopeAt | null): Promise<void> {
  const held = heldLine
  if (held === null || typingHeld({ isClearing: clearing !== null || isDecidingClear, compacting }) !== null || movingAfterClear !== null) return
  heldLine = null
  // 0.38.1: the record lets go of it first (see `lineAfterClear`).
  await keptFirst($)
  if (isHeldStale(held)) return settleUntyped($, held, TAKEN_ALREADY_WHY)
  // The verifier (C): the pause's words only while it still stands (the board releases them by its own pause record); one that
  // ended since gives way, as the board took the task back then and reads GAVE_WAY_WHY as no failure.
  if (pauseRead?.pause?.state === 'pausing') return settleEnvelope($, held.envelope.id, { ...held.outcome, typed: null, clearWhy: PAUSED_CLEAR_WHY })
  if (held.isPauseSeen) return settleUntyped($, held, GAVE_WAY_WHY)
  // Lens 2 (1): a take of another step since (the chat may hold it now): no clear, and the line gives way.
  if (stopAsked !== null || takeCount > carriedAt(held)) return settleUntyped($, held, GAVE_WAY_WHY)
  const session = await Promise.resolve($.session.id()).catch(() => null)
  if (at === null || session === null || session !== held.session) return typeLine($, held.envelope, held.outcome)
  const { clearWhy: _refused, ...outcome } = held.outcome
  try {
    await clearEnvelope($, held.envelope, { ...outcome, cleared: null, background: false }, at)
  } catch {
    // Lens 2 (nit): a retry that throws before the clear was queued: the line alone, as a clear that may not run (never lost).
    if (clearing === null && handing?.envelope.id !== held.envelope.id && !settledEnvelopes.has(held.envelope.id)) await typeLine($, held.envelope, held.outcome)
  }
}

/**
 * B1228: at a ping, a waiting line that no turn's end tried (a prompt with no turn after it): once the chat has been idle
 * HELD_IDLE_MS and no turn's end is on its way (lens 1, 3: `isEndingTurn`), with the last turn's context while nothing came in
 * since; without it (the guards would not see that turn's answer) the line alone, without the clear.
 */
async function heldLineAtPing($: EngineInterface): Promise<void> {
  if (heldLine === null || isInTurn || openForms > 0 || turnReport.state !== 'idle') return
  if (clockSeen === null || clockSeen - turnReport.since < HELD_IDLE_MS) return
  // A turn's end still being told (a slow board) tries it itself; one stuck past a minute leaves it to the ping.
  if (isEndingTurn && clockSeen - turnReport.since < 60_000) return
  const counts = { prompts: promptCount, turn: turnNumber }
  const isLast = lastTurn !== null && lastTurn.since.prompts === counts.prompts && lastTurn.since.turn === counts.turn
  await retryHeldLine($, isLast ? lastTurn : null)
}

/** T8.5: a turn's end the board answered late (not a reported step's clear, which reads it itself): its envelope, when it brings one. */
async function envelopeWhenAnswered($: EngineInterface, late: Promise<Record<string, unknown> | null>, at: EnvelopeAt): Promise<void> {
  const read = await late
  const handover = parseHandover(read)
  if (handover === null) return
  await setOnSequence($, true)
  if (handover.envelope !== null) await carryEnvelope($, handover.envelope, { ...at, ended: read })
}

/** The supervisor (spec 2026-10-24): true when the list of chats names this chat its supervisor ("supervisor"). */
function isSupervisorOf(list: ChatList | null, chat: { name: string; role: ChatRole } | null): boolean {
  // The review: never the main chat, whatever the list says.
  return list?.supervisor !== undefined && chat !== null && chat.role !== 'main' && chat.name.toLowerCase() === list.supervisor.toLowerCase()
}

/**
 * The supervisor (the review): whether this chat is the supervisor's, as the board last named its role, or as the list of
 * chats names it. Its answers file nothing for the person: their "For you" block is not handed to the board.
 */
async function isSupervisorNow($: EngineInterface): Promise<boolean> {
  if (lastRole === 'supervisor') return true
  if (lastRole !== null || chatsDir === null) return false
  try {
    return isSupervisorOf(parseList(await $.fs.read(inFolder(chatsDir, LIST_FILE)).catch(() => '')), myself)
  } catch {
    return false
  }
}

/**
 * The supervisor (spec 2026-10-24): its chat is cleared after every turn of its own, so each sweep starts empty and costs
 * little. No log is kept (nothing in a sweep is needed after it: what it found stands in the board's incidents), and
 * none of a worker's guards hold it but these: a turn or a subagent of it still running, or a prompt that came in
 * before the /clear ran (the command's own hook). Its turn's end reached the board before this. The card says why when
 * it is not cleared; the conversation after the clear is told nothing (the next sweep word says what to do).
 */
async function clearSupervisor($: EngineInterface, chat: ChatFile | null): Promise<void> {
  const note = async (why: string): Promise<void> => {
    try {
      const now = await $.clock.now()
      await changeMine($, mine => ({ ...mine, clearNote: { at: now, why }, clearing: undefined }))
    } catch {
      // only the card does not learn of it
    }
  }
  if (chat === null) return
  const busy = turnWhy() ?? await busyWhy($)
  if (busy !== null) return note(busy)
  const from = await $.session.id()
  const now = await $.clock.now()
  const marked = await changeMine($, mine => ({ ...mine, clearing: { at: now, step: null, log: null }, clearNote: undefined }))
  if (marked === null) return note('this chat\'s card could not be written')
  queueClear($, { from, chat: marked, step: null, log: null, file: null, at: now, prompts: promptCount, turn: turnNumber }, note)
}

/**
 * Clear after each step: the chat a /clear ended goes on under this session's id: its card (name, role, task, notes)
 * moves here, with the line "cleared after <step>" when the mod cleared it, and the old file says where it went
 * (`movedTo`), so the board follows it while the app still names the old session.
 */
async function moveCard($: EngineInterface, moving: Carried, to: string): Promise<ChatFile | null> {
  const dir = chatsDir ?? await findChatsDir($, true)
  // No new session id: nothing moves (the old file would say it moved onto itself).
  if (dir === null || to === moving.from) return null
  const now = await $.clock.now()
  // A new process of the mod before the clear ran: the card's own mark says what the clear was.
  const done = moving.clearing ?? markOf(moving.chat, moving.from, now)
  const { clearing: _mark, ...card } = moving.chat
  const next: ChatFile = { ...card, state: 'waiting', at: now, ...(done === null ? {} : { cleared: { at: now, step: done.step, log: done.log }, clearNote: undefined }) }
  const run = queued(async () => {
    await $.fs.write(inFolder(dir, fileName(to)), chatText({ ...next, mod: MOD_VERSION }))
    await $.fs.write(inFolder(dir, fileName(moving.from)), movedText(to, now))
  })
  await run
  chatsDir = dir
  lastBeat = now
  myself = { name: next.name, role: next.role }
  ensureChatWatch($)
  await refreshChats($)
  return next
}

/**
 * Clear after each step: the move after a clear, once: a second caller waits for the one on its way. The card moves to the
 * new session id, and the fresh conversation is told (`pendingStart`, given at its first prompt) who it is, where its rules
 * and its old conversation are, the person's instructions still open, and to run work next. Neither the clear nor the
 * start after it is a turn: no turn's end is told for them, so no instruction counts as missed for them.
 */
function moveAfterClear($: EngineInterface): Promise<void> {
  movingAfterClear ??= afterClear($).then(handed => {
    movingAfterClear = null
    // T8.5: the /clear of an envelope has run: its line goes into the fresh conversation at the next ping, the start's
    // words beside it.
    if (handed !== null) lineWaiting = { ...handed, outcome: { ...handed.outcome, cleared: true }, isCleared: true }
    void keepCopy($)
  }, () => {
    movingAfterClear = null
  })
  return movingAfterClear
}

/**
 * Clear after each step: moves the card after a clear and keeps the start's words in `pendingStart`. T8.5: the envelope
 * whose /clear this was (`handing`, by the clear's ticket), once the card has moved and the words stand ready; else null.
 */
async function afterClear($: EngineInterface): Promise<Handing | null> {
  let handed: Handing | null = null
  try {
    // The chat the /clear ended; when the start comes before that end, the clear this process decided.
    const decided = clearing
    const moving = carried ?? (decided !== null ? { from: decided.from, chat: decided.chat, clearing: decided } : null)
    carried = null
    if (moving === null) return handed
    const to = await $.session.id()
    if (to === moving.from) return handed
    const done = moving.clearing ?? markOf(moving.chat, moving.from, await $.clock.now())
    // T8.5: the session is a new one: the /clear of the envelope on its way has run.
    if (done !== null && handing !== null && done.ticket !== 0 && handing.ticket === done.ticket) {
      handed = handing
      handing = null
      // The lazy clear (D9): the stage `cleared` from here, where the new session's id is known.
      void postStage($, handed.envelope.id, { stage: 'cleared', session: to, ...(done.kept === undefined ? {} : { ticket: done.kept }) }).catch(() => null)
    }
    const moved = await moveCard($, { ...moving, clearing: done }, to)
    clearing = null
    // A turn that started meanwhile keeps its own marks: its end is told as any turn's.
    if (!isInTurn) {
      turnStartedAt = null
      isTurnEndTold = true
    }
    // The start's words only after the mod's own clear of a worker, or a clear of a chat the board names a worker: a
    // partner or the main chat the person cleared themselves is told nothing of a worker's. Nor is the supervisor's
    // chat, which the mod clears without a log after each sweep: the next sweep word says what to do.
    if (moved === null || (done === null && lastRole !== 'worker') || lastRole === 'supervisor' || (done !== null && done.log === null)) return handed
    const list = parseList(await $.fs.read(inFolder(chatsDir ?? '', LIST_FILE)).catch(() => ''))
    // B298: the board names the open instructions, kept under the chat's name; the ones it named before the clear stand
    // in when it does not answer in time.
    const known = openInstructions
    const project = chatsDir === null ? null : chatsDir.slice(0, chatsDir.length - CHATS_DIR.length - 1)
    const sep = project?.includes('\\') === true ? '\\' : '/'
    const log = done?.file ?? (done?.log !== null && done?.log !== undefined && project !== null ? inFolder(project, done.log.split('/').join(sep)) : null)
    const at = { name: moved.name, title: list === null ? moved.name : `${list.prefix}${moved.name}`, role: 'worker' as const, main: list === null ? 'the main chat' : `${list.prefix}${list.main}` }
    const words = (open: OpenInstruction[]): string => clearedStart({ ...at, step: done?.step ?? null, log, open }, TOOL)
    // 2026-10-28 (the person's second test on the work login: the card moved at the clear, the prompt came 2 s later, and
    // the words still waited for the board's answer): the words stand ready at once, with the instructions known before
    // the clear; the board's answer only brings them up to date while no prompt has taken them yet.
    pendingStart = [words(known)]
    const read = await workQuietly($, { action: 'next' })
    const open = openFrom(read)
    if (open !== null && pendingStart.length > 0) pendingStart = [words(open)]
  } catch {
    // the card moves at the next prompt or turn
  }
  return handed
}

/** Every few seconds: read the list for the pane and, while a turn of this session runs, write its file again. */
async function tick($: EngineInterface): Promise<void> {
  // Chat 1's verifier (13): the clock is read at every tick (the tool calls' paths read `clockSeen` in place of a clock op of their own).
  let now: number | null = null
  try {
    now = await $.clock.now()
    clockSeen = now
    stayAwake(now)
  } catch {
    // tried again at the next tick
  }
  askHostAgain($)
  // Chat 1's review (4): one beat at a time: a slow card chain queues no beat on beat (the rest of the tick runs as before).
  // Only a turn this process saw start keeps its file alive: a file left "working" by a closed app is not renewed.
  if (!isBeating && now !== null && isInTurn && now - lastBeat >= BEAT_MS) {
    isBeating = true
    try {
      await changeMine($, chat => (chat.state === 'waiting' ? null : chat))
    } catch {
      // tried again at the next tick
    } finally {
      isBeating = false
    }
  }
  await takenQuiet($)
  await settleClear($)
  if (myself === null) await whoamiAgain($)
  await describeWork($)
  await warmStaleCards($)
  await refreshChats($)
  await keepBoards($)
  await backgroundAgain($)
  // 0.38.1: what no hook kept (a detached change), and a record that is gone, at the latest here.
  void keepCopy($, true)
  // B1653: a compaction past its limit (2 min unbegun, 10 min begun) holds nothing more, before anything is typed in.
  await settleCompacting($).catch(() => null)
  await heldLineAtPing($).catch(() => null)
  lineAfterClear($)
  await takeFromBoard($)
}

/**
 * B1653: a compaction of this chat began (its `session.compact` event, the `token` of that event): the board is told at once.
 * One that ended before the clock answered is not begun after all. It never throws (the compaction never waits on it).
 */
async function compactBegins($: EngineInterface, token: number): Promise<void> {
  const now = await $.clock.now()
  if (compactToken !== token || compactEnded >= token) return
  compacting = { at: now, started: true }
  void reportToBoard($)
}

/**
 * B1653: the compaction holds no more: it ended, failed, was refused or cut off (`token`, its event's), or the next turn began, a
 * /clear ran, the mod's own /compact never began, or its limit passed (`token` null). The board is told at once, and what waited
 * for it is taken in, in its order. A token of an older compaction ends nothing while a newer one runs.
 */
function compactEnds($: EngineInterface, token: number | null): void {
  if (token !== null) {
    compactEnded = Math.max(compactEnded, token)
    if (token !== compactToken) return
  }
  if (compacting === null) return
  compacting = null
  void reportToBoard($)
  void takeFromBoard($).catch(() => null)
}

/** B1653: at a tick, a compaction past its limit (board.ts `compactingNow`) ends. */
async function settleCompacting($: EngineInterface): Promise<void> {
  if (compacting === null) return
  if (compactingNow(compacting, await $.clock.now()) === null) compactEnds($, null)
}

/**
 * T8.5 (the spec's mod change 6): while the chat is idle its background work is read anew at every 5-second ping, so a
 * report gone idle with nothing left in the background reaches the board (its event B) without waiting for a turn. Only a
 * change is told (`setReport`), also whether a helper is among it (B1648). It never throws. B1647: the result of a call that ran at the load is read here too, also in a turn
 * (`readGap`, waited for KEPT_READ_MS at most); the report itself is only set while idle, asked again after the read.
 */
async function backgroundAgain($: EngineInterface): Promise<void> {
  const isIdle = (): boolean => !isInTurn && openForms === 0 && turnReport.state === 'idle'
  try {
    await readGapInTime($, isIdle())
    // Asked again after each wait: a turn may have begun while the rows or the list of agents were read.
    if (!isIdle()) return
    // B1696: the app's own records of the workflows on the list, waited for KEPT_READ_MS at most; asked again after it. With no
    // workflow that has a run, the ping waits for nothing more than before.
    if (recordTasks().length > 0) {
      await lookAtRecordsInTime($)
      if (!isIdle()) return
    } else recordsRead.clear()
    const running = await backgroundNow($, { isPing: true })
    if (isIdle()) await setReport($, 'idle', running)
  } catch {
    // read again at the next ping
  }
}

/**
 * The one read of the conversation's own rows for what no copy of the mod heard at a load; `isOver`: no turn runs.
 * - 0.38.1, `isGapDue`: a note that came between two copies, once, when no turn runs. Not one that came into a running turn: that
 *   is why `ownSign` bounds the task.
 * - B1647, `gapCalls`: the result of a call that ran at the load (its copy notes the task, after this one went on without it). Read
 *   at every ping, also in the turn (a compaction may take the row), and before the turn's end is told (`afterOwnTurn`), until
 *   each has its result, failed, was refused, or a prompt came after it (kept.ts `callsOpen`), at a /clear, or TAKEN_MOST_MS after
 *   the load. The task of such a call counts as a guess (`countGuess`). While one cannot be read when no turn runs, `backgroundNow`
 *   says that it may run, UNSURE_MS at most. A call further back than GAP_ROWS is looked for in the whole conversation, once no turn
 *   adds to it; one that is not there any more (a compaction) has no result to read: not sure, for what is left of UNSURE_MS.
 * What failing would look like: a chat reads "Stopped", or idle with nothing in the background, while a command still runs that was
 * called before a load of the mod; or it says background for up to 45 minutes after such a command ended.
 */
async function readGap($: EngineInterface, isOver: boolean): Promise<void> {
  // B1645 (fix 1): the ends are looked for at the first ping after the answer, also in a turn: a turn that begins first and adds over
  // GAP_ROWS rows before the first idle ping hid them, and the task counted for up to TAKEN_MOST_MS. Due until a read answers: a read
  // that fails is tried again at the next ping. One read at a time. What failing would look like: a chat says background for hours
  // after a load, for a task whose end note came between the two copies.
  const isForEnds = isGapDue && !isGapReading
  // Nothing else to read for: no second read beside one that has not answered yet.
  if (!isForEnds && gapCalls.size === 0) return
  if (isForEnds) isGapReading = true
  try {
    await readGapNow($, isOver, isForEnds)
  } finally {
    if (isForEnds) isGapReading = false
  }
}
async function readGapNow($: EngineInterface, isOver: boolean, isForEnds: boolean): Promise<void> {
  // The times stand before the read: one that never answers holds nothing open.
  const now = await $.clock.now()
  stayAwake(now)
  for (const [id, ends] of [...gapCalls]) if (ends <= now) letGapCallGo(id)
  if (isOver && gapCalls.size > 0) callsUntil ??= now + UNSURE_MS
  let rows = await seenRows($, GAP_ROWS)
  let isWhole = false
  if (isOver && rows !== null) {
    const near = callsNamed(rows)
    const all = [...gapCalls.keys()].every(id => near.has(id)) ? null : await seenRows($, ALL_ROWS)
    if (all !== null) {
      rows = all
      isWhole = true
    }
  }
  // Nothing is waited for from here on: a /clear during the read has left no call to find.
  const { open, ended } = backgroundIn(rows ?? [])
  if (isForEnds && rows !== null) {
    isGapDue = false
    for (const id of ended) endBackground(id)
  }
  for (const task of open) {
    if (!gapCalls.has(String(task.call)) || !countGuess(task, now)) continue
    foundIds.add(task.id)
  }
  if (rows !== null) {
    const named = callsNamed(rows)
    const running = new Set(callsOpen(rows))
    const until = callsUntil ?? now + UNSURE_MS
    for (const id of [...gapCalls.keys()]) {
      if (running.has(id) || (!named.has(id) && !isWhole)) continue
      letGapCallGo(id)
      if (!named.has(id)) unsureUntil = Math.max(unsureUntil ?? 0, until)
    }
  }
}
/** A call that ran at a load is looked for no more; with the last one go the time they had and the ends heard meanwhile. */
function letGapCallGo(id: string): void {
  gapCalls.delete(id)
  if (gapCalls.size > 0) return
  callsUntil = null
  if (isDecided) endsHeard.clear()
}
/** The same where something is to be read, waited for KEPT_READ_MS at most: a read that answers later still counts. */
async function readGapInTime($: EngineInterface, isOver: boolean): Promise<void> {
  if (gapCalls.size > 0 || isGapDue) await withinTime($, readGap($, isOver), KEPT_READ_MS)
}

/** Keeps the pane in step with the chat list, once the project has one. */
function ensureChatWatch($: EngineInterface): void {
  if (chatWatch !== null || chatsDir === null) return
  chatWatch = $.clock.every(CHATS_MS, () => {
    void tick($)
  })
}

/** Writes a chat's file as one that left the list. */
async function writeLeft($: EngineInterface, path: string): Promise<void> {
  await $.fs.write(path, LEFT_TEXT)
}

/**
 * Writes this session into the list under a name, keeping its task; the first chat of a project starts the list.
 * An older file under the same name (a closed chat of the same title) is left alone: the list shows the one written
 * last, so two open chats of one title never put each other out.
 */
async function applyJoin($: EngineInterface, name: string, role: ChatRole, state: ChatFile['state']): Promise<void> {
  const dir = (await findChatsDir($, true)) ?? inFolder(await $.session.root(), CHATS_DIR)
  const id = await $.session.id()
  const before = await readChat($, dir, id)
  const at = await $.clock.now()
  const chat: ChatFile = before === null ? { name, role, state: 'waiting', task: null, at } : { ...before, name, role }
  await $.fs.write(inFolder(dir, fileName(id)), chatText({ ...(state === 'working' ? withState(chat, 'working', at) : chat), mod: MOD_VERSION }))
  chatsDir = dir
  lastBeat = at
  myself = { name, role }
  ensureChatWatch($)
}

/** Puts this session in the list under a name, or renames it. */
async function join($: EngineInterface, name: string, role: ChatRole, state: ChatFile['state']): Promise<boolean> {
  const run = queued(() => applyJoin($, name, role, state))
  // Chat 1's review (4): the card chain waited for SET_TASK_MS at most; past it the join finishes on its own (false: not confirmed yet).
  const done = await awaitWrite($, run.then(() => true), SET_TASK_MS)
  if (done === null) {
    run.then(() => refreshChats($)).catch(() => undefined)
    return false
  }
  await refreshChats($)
  return true
}

/**
 * A chat the board names joins the list under the title `<prefix><name>` (`joinBySession`, `followShown`), and follows a new
 * name: the project's `.claude/chats/list.json` names the titles' shared beginning. A chat that was taken out stays out.
 */
async function joinByTitle($: EngineInterface, title: unknown, state: ChatFile['state'] = isInTurn ? 'working' : 'waiting'): Promise<void> {
  try {
    if (typeof title !== 'string' || title.trim() === '') return
    const dir = await findChatsDir($, true)
    if (dir === null) return
    const list = parseList(await $.fs.read(inFolder(dir, LIST_FILE)))
    const named = list === null ? null : nameFromTitle(title.trim(), list)
    if (named === null) return
    let own = ''
    try {
      own = await $.fs.read(inFolder(dir, fileName(await $.session.id())))
    } catch {
      // it keeps no file yet
    }
    // A chat that was taken out stays out until it is asked to join again.
    if (hasLeft(own)) return
    const before = parseChat(own)
    if (before?.name !== named.name || before.role !== named.role) await join($, named.name, named.role, state)
  } catch {
    // no list.json, or the folder cannot be read: the chat joins when asked to
  }
}

/**
 * 2026-10-28 (the person: "'which chat you' are by session id even seems more robust"): how often this process asks the
 * board which chat its session is: a rename is followed within a minute of the next prompt, and a prompt is never held long.
 */
const WHOAMI_MS = 60_000
/** A whoami that got no name is asked again this soon. */
const WHOAMI_AGAIN_MS = 5_000
/**
 * 2026-10-28 (the person's choice A, after the trace showed it): the app lists a new conversation under its chat only after
 * that conversation's first answer, so a chat started anew or cleared cannot be named at its first prompt. It asks again on
 * its own at every tick while it does not know who it is: every WHOAMI_AGAIN_MS for this long after its start or clear,
 * then once a minute (a chat of no list asks no more than that).
 */
const WHOAMI_EAGER_MS = 2 * 60_000

/**
 * 2026-10-28 (the person: "Yes, background work"): the background shells and monitors this chat started, by their task id,
 * kept from the chat's own tool calls: a Bash or Monitor call run in the background adds its id, a TaskStop and the app's
 * note that the task ended take it out. Subagents are asked of the engine itself (`$.agent.list`). The mod uses no classic
 * hook (the app's guard skips them on a work login), so it never relies on a Stop hook's list. 0.38.1: this is the one list: the
 * record for the mod's next copy (`copyNow`) holds it as it stands, and that copy goes on with it. B1647: it also names the calls
 * that may add to it and still run (`runningCalls`), as only this copy hears them end: the next one reads their result (`readGap`).
 * B1648: a workflow is on it too, as a helper (`helperIds`): the engine's list of agents leaves out the ones it runs.
 */
const backgroundIds = new Set<string>()
/** B1648: those of `backgroundIds` that are helpers (board.ts `startsHelper`). */
const helperIds = new Set<string>()
/**
 * B1648: the helpers that a limit of ours took off the list with no end heard (`dropBackground`): they may still run, so the report
 * says nothing of helpers (`agents`) until the end's note, a TaskStop (`stoppedTask`), its run's record or a resume of its run
 * (B1696, `lookAtRecords`, `keepRun`), a /clear or a new process. Never a command or
 * a Monitor.
 */
const droppedHelpers = new Set<string>()
/** The review of 0.30.0: when each Monitor of `backgroundIds` ends by its deadline (board.ts `monitorEndsAt`); a persistent one is not here. */
const backgroundEnds = new Map<string, number>()

/** Notes a tool call of this chat (never a subagent's) that starts or stops background work. */
function noteBackground(e: { tool?: unknown; run_in_background?: unknown; task_id?: unknown; shell_id?: unknown }, out: unknown, now: number | null): void {
  const tool = String(e.tool ?? '')
  if (tool === 'TaskStop') {
    const id = stoppedTask(e, out)
    if (id !== null) endBackground(id)
    return
  }
  // F (0.30.0): by the result's own id (board.ts `backgroundStartOf`): a background command or a Monitor, also one the app
  // moved to the background itself.
  const found = backgroundStartOf(tool, e, out)
  if (found === null) return
  backgroundIds.add(found)
  if (startsHelper(tool)) helperIds.add(found)
  // B1696: a workflow keeps its run, and a resume of the run of one on the list ends that one.
  const run = startsHelper(tool) ? runOf(out) : null
  if (run !== null) keepRun(found, run)
  // The review of 0.30.0: a Monitor's id leaves the list at its deadline too (its end's note may carry no status).
  const ends = tool === 'Monitor' && now !== null ? monitorEndsAt(out, now) : null
  if (ends !== null) backgroundEnds.set(found, ends)
}

/** The app's note that a background task ended (a prompt of origin task-notification): its id leaves the list. */
function noteTaskEnded(text: string): void {
  for (const id of endedTasks(text)) endBackground(id)
}

/** A background task off the list, with its times. */
function leaveBackground(id: string): void {
  backgroundIds.delete(id)
  helperIds.delete(id)
  backgroundEnds.delete(id)
  limitedIds.delete(id)
  foundIds.delete(id)
}

/** A background task that ended, as was heard: off the list, also when a limit took it off before. */
function endBackground(id: string): void {
  leaveBackground(id)
  droppedHelpers.delete(id)
  // B1696: its run and a reading of its record go with it; a drop (`dropBackground`) keeps both.
  helperRuns.delete(id)
  recordEnds.delete(id)
  // Before the host's answer the record it brings may still name this task; so may the result of a call that ran at the load (B1647).
  if (!isDecided || gapCalls.size > 0) endsHeard.add(id)
}

/**
 * B1648: the conversation after a /clear has started no background work, but the app lets a workflow run on over it, and it still
 * changes files: the helpers that run stay, with an end time of ours (`isLimit`), as their end may not be heard any more. All else goes.
 */
function clearBackground(): void {
  for (const id of [...backgroundIds]) {
    if (!helperIds.has(id)) leaveBackground(id)
    else if (!backgroundEnds.has(id)) {
      backgroundEnds.set(id, Math.max(takenOverAt, clockSeen ?? 0) + TAKEN_MOST_MS)
      limitedIds.add(id)
    }
  }
  for (const id of droppedHelpers) {
    helperRuns.delete(id)
    recordEnds.delete(id)
  }
  droppedHelpers.clear()
}

/** B1648: a background task whose time is over with no end heard: a command's or a Monitor's counts as its end, a helper's never. */
function dropBackground(id: string): void {
  if (!helperIds.has(id)) return endBackground(id)
  leaveBackground(id)
  droppedHelpers.add(id)
}

/**
 * B1696 (B1648's core review, finding 2): the person stops or pauses a workflow in the app. The app's note of it is passive: it starts
 * no turn and never reaches the mod, so the chat said that a helper runs until a /clear's limit or a new process, a pause never became
 * safe and the board refused the chat's clear. The second source of its end is the app's own record of the run (board.ts `runOf`),
 * read at the idle ping for each workflow on the list or dropped from it that has a run (`lookAtRecords`):
 * - an end only for the record's own task (a resume writes over the record) and status completed, failed or killed, by the whole JSON
 *   (`recordEnd`); a pause aborts the run's agents and writes "killed". Anything else, a missing, unreadable, cut-off or too large
 *   file, changes nothing: the task stays as it was.
 * - it counts only after a wait from this copy's first reading of it, in which the PC's sleep does not count (`stayAwake`): a killed
 *   one after KILLED_WAIT_MS (its agents may still be stopping), a completed or failed one after UNSURE_MS, as its normal note may
 *   come later than its record (a compaction) and the chat must not read as free before its result is in. The reading stays valid if
 *   the file changes, a /clear comes or a limit drops the task; a new copy starts it again. An end heard any other way counts at once.
 * - it looks in two folders: the start's session, and the chat's session now (the app writes it in the session of the time of
 *   writing: after a /clear, the new one).
 * - one look at a time, never in a turn; a late answer counts only for a task still on a list with the same run.
 * - a workflow that starts with the run of one on the list ends that one at once (`keepRun`): the app resumes only a run that exited.
 * Read in Claude Code 2.1.330 and 2.1.335. If a later app changes the record, nothing ends by it: the chat says a helper runs, as before.
 * What failing would look like: more than 2 minutes after the person stopped or paused a workflow, its idle chat still says that a
 * helper runs; or a chat reads as free, or a pause as safe, while its workflow still works or its result is still to come.
 */
const helperRuns = new Map<string, WorkflowRun>()
/** The ends this copy read in a record, with when it first read each (moved by the PC's sleep). */
const recordEnds = new Map<string, { status: RecordEnd; at: number }>()
/** The last reading of each record that could be parsed, by its size and time: an unchanged file is not read again. */
const recordsRead = new Map<string, { size: number; mtimeMs: number; record: RunRecord }>()
let isRecordLooking = false
/** How long after its first reading a killed run's record counts as its end. */
const KILLED_WAIT_MS = 60_000
/** A record larger than this is not read (the host's read refuses it too). */
const RECORD_MOST_BYTES = 4 * 1024 * 1024

/** A workflow's run is kept; one on the list or dropped with that same run was resumed by it and ended. */
function keepRun(id: string, run: WorkflowRun): void {
  for (const other of [...helperIds, ...droppedHelpers]) if (other !== id && helperRuns.get(other)?.id === run.id) endBackground(other)
  helperRuns.set(id, run)
}

/** The workflows whose record is looked at: on the list or dropped, with a run. */
function recordTasks(): [string, WorkflowRun][] {
  return [...helperRuns].filter(([id]) => helperIds.has(id) || droppedHelpers.has(id))
}

/** The ends whose wait is over count now; a task no longer on a list loses its reading. */
function settleRecordEnds(now: number): void {
  for (const [id, one] of [...recordEnds]) {
    if (!helperIds.has(id) && !droppedHelpers.has(id)) recordEnds.delete(id)
    else if (now - one.at >= (one.status === 'killed' ? KILLED_WAIT_MS : UNSURE_MS)) endBackground(id)
  }
}

/** The look at the ping, waited for KEPT_READ_MS at most: a late one still counts, and no second one starts beside it. */
async function lookAtRecordsInTime($: EngineInterface): Promise<void> {
  const now = await $.clock.now()
  stayAwake(now)
  settleRecordEnds(now)
  if (isRecordLooking || recordTasks().length === 0) return
  isRecordLooking = true
  const look = lookAtRecords($).catch(() => undefined).finally(() => {
    isRecordLooking = false
  })
  await withinTime($, look, KEPT_READ_MS)
}

async function lookAtRecords($: EngineInterface): Promise<void> {
  const today = await Promise.resolve($.session.id()).catch(() => null)
  for (const [id, run] of recordTasks()) {
    if (recordEnds.has(id)) continue
    for (const session of [...new Set([run.session, ...(today === null ? [] : [today])])]) {
      const record = await readRecord($, inFolder(inFolder(inFolder(run.project, session), 'workflows'), `${run.id}.json`))
      // Late: only for a task still on a list, with the same run.
      if (record === null || helperRuns.get(id) !== run || !(helperIds.has(id) || droppedHelpers.has(id)) || recordEnds.has(id)) continue
      const end = recordEnd(record, id)
      if (end !== null) recordEnds.set(id, { status: end, at: await $.clock.now() })
    }
  }
}

/** A record: its stat first, read only when its size or time changed since its last reading that could be parsed; null: nothing. */
async function readRecord($: EngineInterface, path: string): Promise<RunRecord | null> {
  const stat = await $.fs.stat(path).catch(() => null)
  if (stat === null || stat.kind !== 'file' || !(stat.size <= RECORD_MOST_BYTES)) return null
  const seen = recordsRead.get(path)
  if (seen !== undefined && seen.size === stat.size && seen.mtimeMs === stat.mtimeMs) return seen.record
  const text = await $.fs.read(path).catch(() => null)
  const record = text === null ? null : parseRunRecord(text)
  if (record !== null) recordsRead.set(path, { size: stat.size, mtimeMs: stat.mtimeMs, record })
  return record
}

/**
 * A task the rows say was started and not ended counts as a guess: GUESS_MOST_MS at most, which a PC's sleep moves, a Monitor to its
 * own deadline. Not one this copy knows already, heard end, or dropped (B1648: its time is over): then false.
 */
function countGuess({ id, mostMs, isHelper, run }: OpenTask, now: number): boolean {
  if (endsHeard.has(id) || backgroundIds.has(id) || droppedHelpers.has(id)) return false
  backgroundIds.add(id)
  if (isHelper) helperIds.add(id)
  // B1696: one found in the rows gets its run from its result, and ends an older task of that run.
  if (isHelper && run !== undefined) keepRun(id, run)
  backgroundEnds.set(id, now + (mostMs ?? GUESS_MOST_MS))
  if (mostMs === null) limitedIds.add(id)
  return true
}

/**
 * What of this chat still runs. `background`: the ids kept, the subagents, and not known after a load: it may (0.38.1
 * `unsureUntil`; B1647 a call that ran at the load and whose result is not read yet, until `callsUntil`).
 * B1648: `agents`, whether a helper is among it: a subagent of the engine's list, or a workflow (`helperIds`). The list is read every
 * time, also beside a command, but waited for KEPT_READ_MS at most, so no idle report waits for a slow one. Not there in time, a
 * subagent may run, and the next ping asks again. At a ping (`isPing`) it is as the last report says: no subagent starts while the
 * chat is idle, so a late list moves no `since` and turns no "nothing runs" into "it may". That report is read after the wait: a
 * stalled app can hold the wait for longer than a turn that starts a subagent. `agents` is left out, as "false" could let a pause say "safe to
 * restart" too early:
 * - the list failed or was late;
 * - not sure what runs: `unsureUntil`, a turn that may still run (`isTurnDoubted`), a call that ran at the load and may have started a
 *   workflow (`gapCalls`), or no answer of the host yet (its record may name one; `isDeciding`: `decide` has that answer);
 * - a helper was dropped with no end heard (`droppedHelpers`).
 * What failing would look like: "safe to restart" while a subagent or a workflow still works, or a chat with only a command that
 * holds a pause as "background work" (once the 10 minutes after a load are over).
 */
async function backgroundNow($: EngineInterface, { isDeciding = false, isPing = false } = {}): Promise<Running> {
  // Read first: all the rest is taken as it stands after the wait.
  const list = await withinTime($, agentsRunning($).then(count => ({ count })), KEPT_READ_MS)
  let isCallUnread = false
  if (backgroundEnds.size > 0 || unsureUntil !== null || gapCalls.size > 0) {
    const now = await $.clock.now()
    stayAwake(now)
    if (unsureUntil !== null && now >= unsureUntil) unsureUntil = null
    for (const [id, ends] of backgroundEnds) if (ends <= now) dropBackground(id)
    isCallUnread = gapCalls.size > 0 && (callsUntil === null || now < callsUntil)
  }
  const running = list === null ? null : list.count
  // What may run apart from the load's guess: a task this copy keeps, a subagent the engine lists, or one it may list (no list in time).
  const known = backgroundIds.size > 0 || (list === null ? !isPing || turnReport.background : (running ?? 0) > 0)
  const background = known || unsureUntil !== null || isCallUnread
  const isSure = unsureUntil === null && !isTurnDoubted && gapCalls.size === 0 && droppedHelpers.size === 0 && (isDecided || isDeciding)
  // B1640 (remark 2): background that is only the load's guess (`unsureUntil`, a call that ran at the load whose result is not read)
  // says so (board.ts `Running`). A failed list stays known work: a subagent may run.
  const guess = background && !known ? { unsure: true as const } : {}
  return running === null || !isSure ? { background, ...guess } : { background, agents: running > 0 || helperIds.size > 0, ...guess }
}

/**
 * 0.38.1 (2026-11-30, the go-live of 0.38.0: Workers 2, 4 and 6 read "Stopped · task open" while their test runs went on). The app
 * loads the mod anew inside a running process. The engine throws the old copy's module away, so the new one knew of no background
 * work, no turn and no question, and told the board "idle, nothing runs". Now each copy keeps what the next one needs in `$.state`
 * (`copyNow`, kept.ts `KeptCopy`), and a copy looks there before its first hook does its work (`takeOver`, kept.ts `beginOf`):
 * - a record, and the process still carries its mark (an environment variable of the process, gone with it): an earlier copy of
 *   this very process wrote it, and everything in it goes on. An ended process's shells ended with it: nothing it left is taken
 *   over, and the disk (`$.store`, the cards) is never read for it.
 * - nothing of this mod's in `$.state` at all: a new process: idle, nothing runs.
 * - anything else is not sure: a record without its process's mark, a damaged one, or a copy from before 0.38.1, which kept none.
 *   Then the chat says that background work may run (idle WITH background) for UNSURE_MS, longer than one call of a tool may take,
 *   and no more; a load in between goes on with the same end time. The board then refuses the chat's clear, its restart, its go-on
 *   line and its give-back. It does not hold a hand-out: a free worker still gets its next step, only without the clear it owes.
 * - a host that refuses, or does not answer within KEPT_READ_MS, decides nothing: no record is written over the one it may hold,
 *   the chat says idle with background (GUESS_MOST_MS at most), and the host is asked again at every ping (`askHostAgain`). Its
 *   first answer decides, however late; what this copy saw meanwhile (`early`) is newer than the record and stands.
 * Where no turn was taken over, one may still run that no copy heard start: it is doubted (`doubtTurn`) until a turn of the chat's
 * own starts or ends, a /clear, or UNSURE_MS with no call of the model's and nothing open by then (`endDoubt`). A call says busy;
 * with nothing more heard, and no call open, that is given up after BACK_QUIET_MS and two quiet looks (about 8 minutes), so a
 * stray call never reads as busy for long. While it is doubted no clear and no compaction goes out (`turnWhy`, `restCompact`).
 * Nothing taken over stays for ever: a task leaves at its end's note, its deadline or after TAKEN_MOST_MS; a turn or a question
 * whose end no copy heard is given up by `takenQuiet`, or at a /clear. B1737: not while the chat's own rows show the call still
 * open (a popup or a question form may stay open overnight); TAKEN_MOST_MS then counts from the last look that found it open, for
 * rows that can't be read or a subagent that runs. These times do not count while the PC sleeps (`stayAwake`). B1648: whether
 * a helper runs is never taken from the record: the first report asks the engine's list anew. Only a workflow is, which no list
 * names: its mark, and the ones a limit dropped (`droppedHelpers`).
 * B1647: a call that runs at the load ends in the old copy, so a task it then starts is in no record this one reads: the record names
 * the calls (an unsure start asks its one read of the rows which have no result), and their results are read from the rows
 * (`readGap`). Only such a task counts: one an earlier call started may have ended with its note in no row.
 */
const keptRef = { plugin: 'workers', key: 'kept' } as const
const viewRef = { plugin: 'workers', key: 'view' } as const
const chatsRef = { plugin: 'workers', key: 'chats' } as const
/** How long a copy waits for the host's word of the copy before it, and a line for the record to let go of it. */
const KEPT_READ_MS = 1_000
/**
 * Not sure what runs: how long the chat says that background work may (one call of a tool takes 10 minutes at most). The board
 * types its line about that work only when the report has stood for longer: src/say.mjs REPORTED_BACKGROUND_MS, a minute more. A
 * change here changes that one too (test/reportedBackground.test.mjs holds the two beside each other).
 */
const UNSURE_MS = 10 * 60_000
/**
 * A task taken over is let go of after this long at the latest, whatever was not heard. A turn or a question taken over too, but
 * B1737: only for what the chat's own rows can't show, counted from the last look that found an open call in them (`isPastLimit`);
 * while a look finds one, no time limit ends the turn, the question or the doubt.
 */
const TAKEN_MOST_MS = 6 * 60 * 60_000
/**
 * A command the rows name with no end counts this long at most: its end note may be in no row (kept.ts `backgroundIn`). Longer than
 * many runs wait for their turn in the test queue. The same for a task taken over once its turn is seen to go on over the load (a
 * note that came into that turn between the copies is in no row either), and for a host that never answers. A Monitor counts to its
 * own deadline. The same, from the read, for the task of a call that ran at the load (B1647).
 */
const GUESS_MOST_MS = 45 * 60_000
/** A turn or a question taken over with no sign of the chat's own loop for this long is looked at (`takenQuiet`). */
const TAKEN_QUIET_MS = 15 * 60_000
/** The same for a turn this copy knows of by a call of the model's alone. */
const BACK_QUIET_MS = 5 * 60_000
/** How far apart two such looks are; two in a row must be quiet (a call that has just ended has none open either). */
const LOOK_AGAIN_MS = 3 * 60_000
/** A ping this late: the PC slept (or the app stood still) since the one before. */
const ASLEEP_MS = 2 * 60_000
/**
 * How many of the conversation's newest rows are read: for a guess, for what came between two copies (`readGap`), for a call that
 * runs; and all the app gives of one, for a call that is further back than GAP_ROWS.
 */
const GUESS_ROWS = 400
const GAP_ROWS = 60
const CALL_ROWS = 60
const ALL_ROWS = 4096
/** How many of the ids of the board's messages typed here a record names. */
const TYPED_KEEP = 100

/** The one look at what the copy before left, and whether it is done: the hooks wait for it no more. */
let takingOver: Promise<void> | null = null
let isTakenOver = false
/** The host has answered, and what the copy before left is decided (`decide`, once): no record is written before that. */
let isDecided = false
let isDeciding = false
/**
 * What this copy saw before that answer: its own turn starting or ending, a call of the model's, a /clear. B1645 (fix 6): `start`, a
 * turn of its own began; `end`, the first of it was the end of a turn this copy did not see begin (the record's).
 */
const early = { turn: false, call: false, clear: false, start: false, end: false }
/** B1645 (fix 6): what the record's turn left for its context while that context is not there yet (`lastTurnOf`). */
let turnEndTaken: (Pick<TurnContext, 'asked' | 'step' | 'since'>) | null = null
const isSameTurn = (a: TurnContext['since'], b: TurnContext['since']): boolean => a.prompts === b.prompts && a.turn === b.turn
/**
 * B1645 (fix 6): the asked and the step of the turn whose end this copy heard alone go into that turn's context: into `lastTurn`
 * when it is set already, and for every later read of it (`lastTurnOf`), also by the end of that very turn while it still runs
 * (chat 1's review, 1: its clear is the one that matters).
 */
function takeTurnEnd(taken: Pick<TurnContext, 'asked' | 'step'>): void {
  const since = { prompts: promptCount, turn: turnNumber }
  turnEndTaken = { ...taken, since }
  if (lastTurn !== null) lastTurn = lastTurnOf(lastTurn)
}
/** The context of a turn that ended, with what the record's turn left for it (`takeTurnEnd`), when it is that very turn. */
function lastTurnOf(context: TurnContext): TurnContext {
  const taken = turnEndTaken
  if (taken === null || !isSameTurn(taken.since, context.since)) return context
  return { ...context, asked: context.asked || taken.asked, step: context.step ?? taken.step }
}
/** The tasks whose end it heard before that answer, or (B1647) while the result of a call that ran at the load is not read yet. */
const endsHeard = new Set<string>()
/** When the look began. */
let takenOverAt = 0
/**
 * B1737: when a look last found an open call in the chat's own rows (`mayRun`). TAKEN_MOST_MS counts from then, or from the load
 * when none did: it is only for what the rows can't show (rows that can't be read, a subagent in the engine's list).
 */
let seenOpenAt = 0
const isPastLimit = (now: number): boolean => now - Math.max(takenOverAt, seenOpenAt) >= TAKEN_MOST_MS
/** The last moment this copy looked at its times (`stayAwake`); B1645: how long the PC slept before the host's answer. */
let awakeAt: number | null = null
let sleptUndecided = 0
/** Not sure what runs until then (null: sure). */
let unsureUntil: number | null = null
/** The tasks whose end time is a limit of ours, not a Monitor's own deadline. */
const limitedIds = new Set<string>()
/** The last sign of the chat's own loop since a turn or a question was taken over; null when neither is. */
let takenAt: number | null = null
/** That turn is known by a call of the model's alone; the last look at it with no sign of it, and how many in a row were quiet. */
let isTurnByCall = false
let lookedAt = -Infinity
let quietLooks = 0
/** How many of `openForms` were opened before the load: this copy never hears them close, the next sign of the loop says they did. */
let takenForms = 0
/** The process's environment holds this copy's `processRun` as its mark. */
let isMarked = false
/**
 * A turn may run that this copy knows nothing of (none was taken over, or it was given up): the next call of the model's says so.
 * When it is looked at next whether that may still be, and how many looks in a row found nothing open (`endDoubt`).
 */
let isTurnDoubted = false
let doubtLookAt = Infinity
let doubtQuietLooks = 0
/** The rows are to be read once for the end of a task taken over, also of a helper dropped before (`readGap`); such a read runs. */
let isGapDue = false
let isGapReading = false
/**
 * B1647: the chat's own calls that may start background work (board.ts `mayStartBackground`), each by its `tool_use_id`: those this
 * copy hears end, while they run; and those that ran at a load, whose result only the rows hold (`readGap`), each with when it stops
 * looking for it.
 */
const runningCalls = new Set<string>()
const gapCalls = new Map<string, number>()
/** Until when `gapCalls` count as background work that may run: from the first read with no turn running on; null: none yet. */
let callsUntil: number | null = null
/** The tasks `readGap` found: their call ended after the load, so their 45 minutes do not count from it (`ownSign`). */
const foundIds = new Set<string>()
/** A prompt or a turn came in, in the copy before, since it decided the clear on its way: that clear is let go (`pendingMark`). */
let isClearLate = false
/** This copy's number in its process once its record is written; the record as last written; the number it names for `seq`. */
let copyNumber = 0
/**
 * B1645 (fix 3; chat 1's review 2, 4, 5): this copy's place among the copies of its process (kept.ts `KeptCopy.born`): the count in
 * the process's environment, raised at each takeover (`countCopy`). Never a clock: one may fail, or be set back between two loads,
 * and the newer copy would then never write its record. 0: the process would not count it: the guard is off for this copy, and an
 * older copy that decides late may then take a number above it and stop its writes, as before 0.45.0. A record of another process
 * (another mark) moves the count above its own (`decide`). After a downgrade to 0.44.0 its copies write records with no born, which
 * the next 0.45.0 copy out-numbers (`writeCopy`).
 */
let born = 0
/** The process's count of copies goes on from `place` when that is higher (chat 1's decision 2, B). */
async function raiseCount($: EngineInterface, place: number): Promise<void> {
  try {
    const before = Number((await $.env.get('WORKERS_MOD_COPIES')) ?? 0)
    if (!(Number.isSafeInteger(before) && before >= place)) await $.env.set('WORKERS_MOD_COPIES', String(place))
  } catch {
    // the next copy counts from what the environment holds
  }
}
/** Raises the process's count of copies and gives this copy's place in it; 0 when the environment refuses. */
async function countCopy($: EngineInterface): Promise<number> {
  try {
    const before = Number((await $.env.get('WORKERS_MOD_COPIES')) ?? 0)
    const next = (Number.isSafeInteger(before) && before > 0 ? before : 0) + 1
    return (await $.env.set('WORKERS_MOD_COPIES', String(next))).deny === undefined ? next : 0
  } catch {
    return 0
  }
}
let keptText = ''
/** B1640: the time this copy last wrote into its record (null: none yet). */
let keptAt: number | null = null
let seqKept = 0
/** The writes of the record, one after the other; one is due; the due one looks whether the record is still there. */
let keeping: Promise<void> = Promise.resolve()
let isKeepDue = false
let isKeepLook = false

/** What the next copy of the mod in this process needs of this one, as it stands now. */
function copyNow(): Omit<KeptCopy, 'copy' | 'at'> {
  seqKept = seqAhead(reportSeq, seqKept)
  const line = (one: { envelope: Envelope; outcome: Outcome } | null, more: Partial<KeptLine>): KeptLine | null => (
    one === null ? null : { envelope: one.envelope, outcome: one.outcome, session: null, isPauseSeen: false, isCleared: false, ...more })
  return {
    born, run: reportRun, seq: seqKept, tickets: clearTickets, typedRun: processRun, isMarked,
    report: { state: turnReport.state, since: turnReport.since, background: turnReport.background }, word: turnWords.word, wordTurn: turnWords.turn,
    background: [...backgroundIds].map(id => ({ id, ends: backgroundEnds.get(id) ?? null, isLimit: limitedIds.has(id), ...(helperIds.has(id) ? { isHelper: true } : {}) })),
    dropped: [...droppedHelpers],
    runs: [...helperRuns].map(([task, run]) => ({ task, run })),
    unsureUntil, isTurnDoubted,
    turn: isInTurn ? { since: turnStartedAt, isTold: isTurnEndTold, asked: hasAsked, reported: hasReported, step: reportedStep, more: moreFollows, entered: enteredThisTurn } : null,
    forms: openForms,
    asks: [...openFiled].flat().flatMap(one => (typeof one.id === 'string' ? [{ id: one.id, text: one.text }] : [])),
    popups: [...popupAsks.values()],
    last: lastTurn !== null && lastTurn.since.prompts === promptCount && lastTurn.since.turn === turnNumber
      ? { answer: lastTurn.answer, asked: lastTurn.asked, ended: lastTurn.ended, step: lastTurn.step } : null,
    start: pendingStart, blockAsks, blockLeft, typed: [...typedIds].slice(-TYPED_KEEP),
    held: line(heldLine, { session: heldLine?.session ?? null, isPauseSeen: heldLine?.isPauseSeen === true }),
    waiting: line(lineWaiting, { isCleared: lineWaiting?.isCleared === true }),
    takes: { count: takeCount, steps: [...stepTakes], envelopes: [...envelopeTakes] },
    calls: {
      open: [...[...runningCalls].map(id => ({ id, ends: null })), ...[...gapCalls].map(([id, ends]) => ({ id, ends }))],
      until: gapCalls.size > 0 ? callsUntil : null, ended: gapCalls.size > 0 ? [...endsHeard] : [],
    },
    isClearLate: isClearLate || (clearing !== null && (clearing.prompts !== promptCount || clearing.turn !== turnNumber)),
    me: myself, dir: chatsDir, role: lastRole,
  }
}

/**
 * Keeps the record for the next copy when it changed: one write after the other, each of what stands then, never waited for by a
 * hook; none before the host's first answer (it may hold a record this copy has not read). `isLook` (the ping): also when the host
 * no longer has it, or has another copy's. Each write is on the version that was read: a hook of the old copy's reads the host as it
 * stood when the hook began, so its write misses, and its next read shows the newer copy. It never throws.
 */
function keepCopy($: EngineInterface, isLook = false): Promise<void> {
  if (isLook) isKeepLook = true
  if (isKeepDue) return keeping
  isKeepDue = true
  keeping = keeping.then(() => {
    isKeepDue = false
    return writeCopy($)
  })
  return keeping
}
async function writeCopy($: EngineInterface): Promise<void> {
  const isLook = isKeepLook
  isKeepLook = false
  if (!isDecided) return
  try {
    const record = copyNow()
    const text = JSON.stringify(record)
    // B1640 (remark 1): the record's time (kept.ts `KeptCopy.at`), the clock as the tick or a hook last read it (no clock op of its own).
    // Its refresh is no change: at the ping (`isLook`) it is written again only once it is KEPT_FRESH_MS old.
    const now = clockSeen ?? takenOverAt
    const isDue = isLook && (keptAt === null || now - keptAt >= KEPT_FRESH_MS || now < keptAt)
    if (text === keptText && !isLook) return
    for (let tries = 0; tries < WRITE_TRIES; tries += 1) {
      const { value: there, version } = await $.state.get(keptRef)
      const newest = Number.isSafeInteger(there?.copy) ? Number(there?.copy) : 0
      // A newer copy runs: what a hook of this one still does is this one's, its record is not. B1645 (fix 3): also one this copy
      // never saw a number of: it began after this one (an older copy that decides late would else take a number above it, and the
      // newer copy would write no record any more).
      const bornThere = typeof there?.born === 'number' ? Number(there.born) : 0
      if (born > 0 && bornThere > born) return
      // Chat 1's review (3): a record above this copy's number that names no born at all is a copy's from before 0.45.0, so an older
      // one (the load of this very release, with a late host): this copy takes the number above it and writes, and that copy's own
      // rule then stops it. A 0.45.0 copy that could not count writes born 0, never none.
      const isOlderAbove = born > 0 && there !== undefined && there !== null && there.born === undefined && newest > copyNumber
      if (copyNumber > 0 && newest > copyNumber && !isOlderAbove) return
      if (text === keptText && there !== undefined && newest === copyNumber && !isDue) return
      // B1645 (fix 3): the number is this copy's once its write went through: after a miss the next try takes one above the newest,
      // never the one another copy wrote meanwhile. What failing would look like: two copies share a number and the older one's late
      // hook writes over the newer one's record (a load then loses the background work, the turn or the question that runs).
      const mine = copyNumber > 0 && !isOlderAbove ? copyNumber : newest + 1
      if (!(await $.state.set(keptRef, { ...record, at: now, copy: mine }, { ifVersion: version })).isSet) continue
      copyNumber = mine
      keptText = text
      keptAt = now
      return
    }
  } catch {
    // written at the next change or ping
  }
}
/** How often a write of the record that missed (another one came in between) is tried, each after a new read. */
const WRITE_TRIES = 3
/** A line is about to be typed: the record lets go of it first, so a copy that loads now never types it again. */
async function keptFirst($: EngineInterface): Promise<void> {
  await withinTime($, keepCopy($), KEPT_READ_MS)
}

/** What the host holds of this mod's and the process's mark (kept.ts `AtLoad`); null when either does not say. */
async function lookAtHost($: EngineInterface): Promise<AtLoad | null> {
  try {
    // A copy before 0.38.1 kept no record, but wrote what its panes draw.
    const [kept, view, chats] = await Promise.all([$.state.get(keptRef), $.state.get(viewRef), $.state.get(chatsRef)])
    const isWritten = kept.version > 0 || view.version > 0 || chats.version > 0
    // B1645 (fix 4): read after the reads answered, so a write of this copy's panes that began before them counts.
    const isOwn = kept.version === 0 && hasOwnPanes
    if (!isWritten) return { raw: kept.value, isWritten, mark: null, isOwn }
    try {
      const mark = (await $.env.get('WORKERS_MOD_PROCESS')) ?? null
      envRefusedAt = null
      return { raw: kept.value, isWritten, mark, isOwn }
    } catch {
      // B1645 (fix 5): the host has answered, only the process will not say its mark: after a minute of pings this copy goes on with
      // none (kept.ts `beginOf`), so it decides and keeps a record. What failing would look like: each load of the mod in such a process
      // says background for up to 45 minutes, and never stops doubting a turn.
      const now = clockSeen ?? takenOverAt
      envRefusedAt ??= now
      return now - envRefusedAt >= ENV_REFUSED_MS ? { raw: kept.value, isWritten, mark: null, isOwn } : null
    }
  } catch {
    return null
  }
}
/** B1645 (fix 5): since when the process refuses its mark to the look; how long the look waits for it. */
let envRefusedAt: number | null = null
const ENV_REFUSED_MS = 60_000
/** B1645 (fix 4): this copy wrote what its panes draw (set before each write: one that lands late counts too). */
let hasOwnPanes = false

/** Marks the process as this copy's (every later copy of it finds the mark; a new process has none); false when it may not. */
async function markProcess($: EngineInterface): Promise<boolean> {
  try {
    return (await $.env.set('WORKERS_MOD_PROCESS', processRun)).deny === undefined
  } catch {
    return false
  }
}

/** The newest rows of this chat's conversation; null when they cannot be read. */
async function seenRows($: EngineInterface, newest: number): Promise<SeenRow[] | null> {
  try {
    const rows: unknown = await $.session.messages({ last: newest })
    return Array.isArray(rows) ? rows as SeenRow[] : null
  } catch {
    return null
  }
}

/** The typed words this session's store holds (0.32.0): an earlier process's, or an earlier copy's of this one. */
async function typedWordsLeft($: EngineInterface): Promise<TypedWord[]> {
  try {
    return typedWordsKept(await $.store.get(typedWordsKey(await $.session.id())))
  } catch {
    return []
  }
}

/**
 * A hook begins: it waits for the look at the copy before, once per copy. Its wait is on this mod's own promise, so it counts on
 * the hook's budget: raced like any other work of a hook (`withinHook`); past the deadline the hook goes on, and what this copy
 * sees until the host has answered stands (`early`).
 */
async function begun($: EngineInterface, next: HookNext | null): Promise<void> {
  if (!isTakenOver) await withinHook($, takeOver($), () => undefined, next)
}

/** The PC slept (or the app stood still) since the last look at the times, when that is over ASLEEP_MS ago: our own limits move by that long. */
function stayAwake(now: number): void {
  const slept = awakeAt === null ? 0 : now - awakeAt
  awakeAt = now
  if (slept <= ASLEEP_MS) return
  // B1645 (fix 2): the times the host's answer brings are set after this; they move by what was slept before it (`goOnFrom`).
  if (!isDecided) sleptUndecided += slept
  takenOverAt += slept
  seenOpenAt += slept
  lookedAt += slept
  doubtLookAt += slept
  if (unsureUntil !== null) unsureUntil += slept
  if (callsUntil !== null) callsUntil += slept
  for (const [id, ends] of gapCalls) gapCalls.set(id, ends + slept)
  // B1645 (fix 2): never past now: a call may have set it from a clock read after the sleep already (`pauseNow`), and a turn taken over
  // would be looked at that much too late. What failing would look like: a chat reads busy for hours after a PC's sleep.
  if (takenAt !== null) takenAt = Math.min(takenAt + slept, now)
  for (const id of limitedIds) {
    const ends = backgroundEnds.get(id)
    if (ends !== undefined) backgroundEnds.set(id, ends + slept)
  }
  // B1696: the wait after a record's end does not count while the PC sleeps either.
  // Never past now (as `takenAt`): a look in flight over the sleep may have set it from a clock read after the sleep already.
  for (const one of recordEnds.values()) one.at = Math.min(one.at + slept, now)
}

/** A turn may run that this copy knows nothing of: until `until`, and for as long as something is still open then (`endDoubt`). */
function doubtTurn(until: number): void {
  isTurnDoubted = true
  doubtLookAt = until - LOOK_AGAIN_MS
  doubtQuietLooks = 0
}

/** Goes on from the copy before, once. Each thing it waits for is bounded by KEPT_READ_MS. */
function takeOver($: EngineInterface): Promise<void> {
  takingOver ??= takeOverNow($).catch(() => undefined).finally(() => {
    isTakenOver = true
    void keepCopy($)
  })
  return takingOver
}
async function takeOverNow($: EngineInterface): Promise<void> {
  // B1645: counted first, in the order the copies load; a late answer still counts when it comes.
  const counting = countCopy($).then(place => {
    // A late count keeps a higher place `decide` gave it (B below).
    born = Math.max(born, place)
  })
  const now = await Promise.resolve($.clock.now()).catch(() => Date.now())
  takenOverAt = now
  awakeAt = now
  const look = lookAtHost($)
  const [at, typed] = await Promise.all([withinTime($, look, KEPT_READ_MS), withinTime($, typedWordsLeft($), KEPT_READ_MS), withinTime($, counting, KEPT_READ_MS)])
  // 0.32.0, point 1: the words typed before whose turn may still come, so a merged prompt that holds one is reported for it too.
  turnWords = { ...turnWords, typed: [...(typed ?? []), ...turnWords.typed] }
  // Redesign Part 1: the session starts idle; its reports count from 1 in this process.
  reportRun = now
  if (at !== null) return decide($, at)
  // No word yet (`decide` comes with it): background work may run, and a turn.
  if (!early.clear) unsureUntil = now + GUESS_MOST_MS
  if (!isInTurn && !early.turn) {
    turnReport = { state: 'idle', since: now, background: unsureUntil !== null }
    doubtTurn(Infinity)
  }
  void look.then(late => decideLate($, late)).catch(() => undefined)
}

/** At a ping: the host has not answered yet; it is asked again. */
function askHostAgain($: EngineInterface): void {
  if (isTakenOver && !isDecided && !isDeciding) void lookAtHost($).then(at => decideLate($, at)).catch(() => undefined)
}

/** The host's answer after this copy went on without it: the first one decides; a refusal (null) is asked again at the next ping. */
async function decideLate($: EngineInterface, at: AtLoad | null): Promise<void> {
  if (at === null || isDecided || isDeciding) return
  await decide($, at)
  void keepCopy($)
}

/** The host has answered: how this copy begins, once. What it saw before the answer (`early`) stands. */
async function decide($: EngineInterface, at: AtLoad): Promise<void> {
  if (isDecided || isDeciding) return
  isDeciding = true
  try {
    const now = await Promise.resolve($.clock.now()).catch(() => Date.now())
    // B1645 (fix 2): a sleep since the last look moves the times that stand first, so none set below moves by it once more.
    stayAwake(now)
    // Chat 1's decision 2 (B): a record of another process's copy (its mark is not this process's) says how far that process
    // counted; this process counts from 1, so this copy takes the place above that record's and the count goes on from it. Else an
    // old process of three copies would stop every copy of the new one from writing its record.
    const other = parseKept(at.raw)
    if (other !== null && other.isMarked && at.mark !== other.typedRun && other.born >= born) {
      born = other.born + 1
      void raiseCount($, born)
    }
    // B1640: the record's age is judged as of this copy's load (`takenOverAt`, which a PC's sleep before the answer moved by
    // `sleptUndecided`): only a copy between its write and this load can have run unseen, and a late host answer adds none.
    const begin = beginOf(at, takenOverAt - sleptUndecided)
    if (begin.how === 'goOn') await goOnFrom($, begin.kept, now)
    else await beginAnew($, begin.how === 'unsure' && begin.isHere, begin.how === 'unsure', now)
  } finally {
    isDeciding = false
    isDecided = true
  }
}

/** Nothing of a copy before goes on: a new process, or (`isUnsure`) not sure, with an earlier copy in this very process (`isHere`). */
async function beginAnew($: EngineInterface, isHere: boolean, isUnsure: boolean, now: number): Promise<void> {
  isMarked = await withinTime($, markProcess($), KEPT_READ_MS) === true
  // The conversation after a /clear has started no background work, whatever the one before it did.
  unsureUntil = isUnsure && !early.clear ? now + UNSURE_MS : null
  isTurnDoubted = false
  if (isUnsure && !isInTurn && !early.turn && !early.clear) doubtTurn(now + UNSURE_MS)
  // This very process had a copy that left no record we can read: the app's queue still holds the words it typed, and a task
  // the conversation started and never saw end may run. A guess, so with a bound.
  if (isHere) isRestoredJudged = true
  const rows = isHere ? await withinTime($, seenRows($, GUESS_ROWS), KEPT_READ_MS) : null
  if (!early.clear) {
    for (const task of backgroundIn(rows ?? []).open) countGuess(task, now)
    // B1647: a call with no result yet that this copy did not hear begin ran at the load. One in the rows that only begins now is
    // this copy's own from its start on (the `tool.call` hook).
    for (const id of callsOpen(rows ?? [])) if (!runningCalls.has(id)) gapCalls.set(id, takenOverAt + TAKEN_MOST_MS)
  }
  await tellNow($, null, now)
}

/** Everything the copy before kept goes on in this one, but for what this copy saw itself before the host's answer (`early`). */
async function goOnFrom($: EngineInterface, kept: KeptCopy, now: number): Promise<void> {
  // B1696: the runs of the workflows this copy heard start before the answer (the record's are not taken yet).
  const heardRuns = [...helperRuns]
  // The same process, so the same run; the numbers go on above the old copy's, so a late report of its never counts as newer.
  reportRun = kept.run
  reportSeq += kept.seq
  clearTickets = Math.max(clearTickets, kept.tickets)
  // A word this copy typed before the answer is the process's too.
  const own = processRun
  processRun = kept.typedRun
  isMarked = kept.isMarked
  if (turnWords.typed.some(one => one.run === own)) {
    turnWords = { ...turnWords, typed: turnWords.typed.map(one => (one.run === own ? { ...one, run: processRun } : one)) }
    void keepTypedWords($)
  }
  // Its own turn, or a /clear, came after everything the record says of a turn, a question and what was not sure.
  const isNewer = early.turn || early.clear
  if (!isNewer) turnWords = { ...turnWords, word: kept.word, turn: kept.wordTurn }
  // B1645 (fix 2): the record's own limits did not count while the PC slept after the load either.
  const moved = (time: number | null): number | null => (time === null ? null : time + sleptUndecided)
  for (const one of kept.background) {
    // B1648: a /clear before the answer leaves the helpers that run, as any /clear (`clearBackground`).
    if (endsHeard.has(one.id) || (early.clear && !one.isHelper)) continue
    backgroundIds.add(one.id)
    backgroundEnds.set(one.id, (one.isLimit ? moved(one.ends) : one.ends) ?? now + TAKEN_MOST_MS)
    if (one.ends === null || one.isLimit) limitedIds.add(one.id)
    if (one.isHelper) helperIds.add(one.id)
    isGapDue = true
  }
  // B1648: so do the helpers dropped with no end heard, unless this copy heard it before the answer.
  for (const id of early.clear ? [] : kept.dropped) {
    if (endsHeard.has(id)) continue
    droppedHelpers.add(id)
    isGapDue = true
  }
  // B1696: their runs, for the ones that go on; the time of a reading of a record starts again in this copy. A workflow this copy
  // heard start before the answer with the run of one of them was its resume: that one ends (`keepRun`).
  for (const { task, run } of kept.runs) if ((backgroundIds.has(task) && helperIds.has(task)) || droppedHelpers.has(task)) helperRuns.set(task, run)
  for (const [task, run] of heardRuns) keepRun(task, run)
  if (!early.clear) {
    // B1647: the calls that ran at this load, and at one before whose result is not read yet (with the end time they had).
    // One that began in this copy before the host's answer is its own. The time they had is for those of a load before alone.
    const ran = kept.calls.open.filter(one => !runningCalls.has(one.id))
    for (const one of ran) gapCalls.set(one.id, moved(one.ends) ?? takenOverAt + TAKEN_MOST_MS)
    callsUntil = ran.some(one => one.ends !== null) ? moved(kept.calls.until) : null
    for (const id of kept.calls.ended) endsHeard.add(id)
  }
  unsureUntil = early.clear ? null : moved(kept.unsureUntil)
  // Busy with no turn: the old copy was stopped while one started.
  if (!isNewer && kept.report.state === 'busy' && kept.turn === null) unsureUntil = Math.max(unsureUntil ?? 0, now + UNSURE_MS)
  if (kept.turn !== null && !isNewer) {
    // A call heard before the answer was of this very turn: what it did in this copy counts beside what it did before.
    isInTurn = true
    isTurnByCall = false
    turnStartedAt = kept.turn.since
    isTurnEndTold = kept.turn.isTold
    hasAsked = hasAsked || kept.turn.asked
    hasReported = hasReported || kept.turn.reported
    reportedStep = reportedStep ?? kept.turn.step
    moreFollows = moreFollows || kept.turn.more
    enteredThisTurn = [...kept.turn.entered, ...enteredThisTurn]
  }
  takenForms = isNewer || early.call ? 0 : kept.forms
  openForms += takenForms
  if (kept.asks.length > 0) {
    const filed: FiledForm[] = kept.asks
    openFiled.add(filed)
    orphanForms.push({ filing: Promise.resolve(filed), filed })
  }
  for (const ask of kept.popups) {
    openPopups.set(ask, Promise.resolve(ask))
    popupAsks.set(ask, ask)
  }
  if (!isNewer && (kept.turn !== null || takenForms > 0)) takenAt = now
  // Where none was taken over a turn may run that no copy heard start (the app may load the mod while one starts).
  isTurnDoubted = false
  if (!isNewer && (!isInTurn || kept.isTurnDoubted)) doubtTurn(now + UNSURE_MS)
  if (kept.last !== null && !isNewer && promptCount === 0) lastTurn = { ...kept.last, since: { prompts: promptCount, turn: turnNumber } }
  // B1645 (fix 6): the end of the record's turn was all this copy heard before the answer (`early.end`): that turn asked another chat,
  // or reported its step, in the copy before. Both go into its context, so a clear never runs into an answer that is still to come.
  if (early.end && !early.start && !early.clear && kept.turn !== null) takeTurnEnd({ asked: kept.turn.asked, step: kept.turn.step })
  if (!early.clear) {
    pendingStart = [...kept.start, ...pendingStart]
    blockAsks = [...kept.blockAsks, ...blockAsks]
    blockLeft = [...kept.blockLeft, ...blockLeft]
  }
  for (const id of kept.typed) typedIds.add(id)
  // The takes of this copy come after all of the one before.
  const taken = { steps: [...stepTakes], envelopes: [...envelopeTakes] }
  takeCount += kept.takes.count
  stepTakes.clear()
  envelopeTakes.clear()
  for (const [id, at] of kept.takes.steps) stepTakes.set(id, at)
  for (const [id, at] of taken.steps) {
    stepTakes.delete(id)
    stepTakes.set(id, at + kept.takes.count)
  }
  for (const [id, at] of kept.takes.envelopes) envelopeTakes.set(id, at)
  for (const [id, at] of taken.envelopes) envelopeTakes.set(id, at + kept.takes.count)
  // An envelope that came to this copy means the board let go of the one before: its line gives way, untyped.
  for (const line of [kept.held, kept.waiting]) {
    if (line === null) continue
    if (taken.envelopes.length > 0) void letHeldGo($, line).catch(() => null)
    else if (line === kept.held) heldLine = { envelope: line.envelope, outcome: line.outcome, session: line.session, isPauseSeen: line.isPauseSeen }
    else lineWaiting = { envelope: line.envelope, outcome: line.outcome, ticket: 0, isCleared: line.isCleared }
  }
  if (clearing === null && !early.clear) isClearLate = isClearLate || kept.isClearLate
  myself ??= kept.me
  chatsDir ??= kept.dir
  lastRole ??= kept.role
  await tellNow($, isNewer ? null : kept.report, now)
}

/** The report as everything stands now, told at once; its time is the kept report's while that says the same, or this copy's own. */
async function tellNow($: EngineInterface, kept: KeptCopy['report'] | null, now: number): Promise<void> {
  // Not told in time whether a subagent runs: it may, until the next ping. Read again after the wait: a turn may have begun.
  const running = isInTurn || openForms > 0 ? null : await withinTime($, backgroundNow($, { isDeciding: true }), KEPT_READ_MS)
  const told = reportOf(openForms > 0 ? 'asking' : isInTurn ? 'busy' : 'idle', now, running ?? { background: true })
  const isSame = (one: KeptCopy['report'] | null): boolean => one !== null && one.state === told.state && one.background === told.background
  const before = (isTakenOver || early.turn) && isSame(turnReport) ? turnReport : isSame(kept) ? kept : null
  turnReport = { ...told, since: before?.since ?? now }
  void reportToBoard($)
}

/**
 * A sign of the chat's own loop after a load (a tool call of the model's): a question taken over has closed; and a turn runs when
 * this copy doubted it (`isTurnDoubted`). A turn that goes on over the load: a note that came into it between the copies is in no row
 * (kept.ts `backgroundIn`), so a task taken over counts as long as a guess from the load, no longer (one `readGap` found began after
 * the load, and has that time from its read already). No clock is read on a tool call's path.
 */
function ownSign($: EngineInterface): void {
  early.call = true
  quietLooks = 0
  for (const id of limitedIds) if (!foundIds.has(id)) backgroundEnds.set(id, Math.min(backgroundEnds.get(id) ?? Infinity, takenOverAt + GUESS_MOST_MS))
  const isBack = isTurnDoubted && !isInTurn
  if (isBack) {
    isInTurn = true
    isTurnByCall = true
    takenAt = Math.max(takenOverAt, clockSeen ?? 0)
    if (turnStartedAt === null) {
      turnStartedAt = takenOverAt
      isTurnEndTold = false
    }
  } else callSeen()
  const hadForms = takenForms > 0
  openForms -= takenForms
  takenForms = 0
  if (!isBack && !hadForms) return
  void (async () => {
    if (openForms === 0) await setReport($, 'busy')
    if (isInTurn) await say($, 'working')
  })().catch(() => undefined)
}

/** A call of the model's begins or ends: the quiet time of a turn taken over counts from it. No clock is read here either. */
function callSeen(): void {
  if (takenAt === null) return
  takenAt = Math.max(takenAt, clockSeen ?? 0)
  quietLooks = 0
}

/** The turn and the questions taken over are behind this copy: its own turn starts, or the turn's end was heard, or a /clear. */
function leaveTaken(): void {
  takenAt = null
  isTurnByCall = false
  quietLooks = 0
  isTurnDoubted = false
  // B1737: a late answer of a read from before is no word on what comes now.
  rowsRead = null
  openForms -= takenForms
  takenForms = 0
}

/**
 * One look: whether a turn may still run. A call made since the last prompt has no result (a long call, a question, a popup), the
 * rows cannot be read, or a subagent runs. B1737: the rows come first, and an open call in them has no time limit (a popup may stay
 * open overnight); TAKEN_MOST_MS counts only for what the rows can't show, from the last look that found an open call, or from the
 * load (`isPastLimit`). A read that has not answered within KEPT_READ_MS counts as one that failed (never read, it would hold for good),
 * but its answer still counts at the next look when it comes later (`lookRows`).
 */
async function mayRun($: EngineInterface, now: number): Promise<boolean> {
  const rows = await lookRows($)
  if (rows !== null && isCallOpen(rows)) {
    seenOpenAt = now
    return true
  }
  if (isPastLimit(now)) return false
  return rows === null || (await busyWhy($)) !== null
}

/**
 * B1737 (chat 1's review, 1): the read of the rows for a look, one at a time. It is waited for KEPT_READ_MS at most; one that answers
 * later still counts, as in `readGapInTime`: the next look uses its answer when a new read is not there in time, and starts none while
 * one has not answered yet. So a read that is only slow (a long conversation, a starved PC) still lets a turn whose end no copy heard
 * be given up, a look later; only one that never answers falls back to TAKEN_MOST_MS.
 */
let rowsRead: { read: Promise<SeenRow[] | null>; answer?: SeenRow[] | null } | null = null
async function lookRows($: EngineInterface): Promise<SeenRow[] | null> {
  const late = rowsRead?.answer
  if (rowsRead === null || late !== undefined) {
    const one: NonNullable<typeof rowsRead> = { read: seenRows($, CALL_ROWS).catch(() => null) }
    void one.read.then(rows => { one.answer = rows })
    rowsRead = one
  }
  const one = rowsRead
  const rows = await withinTime($, one.read, KEPT_READ_MS)
  if (rows !== null || one.answer !== undefined) {
    if (rowsRead === one) rowsRead = null
    return rows ?? one.answer ?? null
  }
  return late ?? null
}

/**
 * At a ping: the doubt ends when it has had its time and two looks in a row, LOOK_AGAIN_MS apart, find nothing open (one is not
 * enough: see `takenQuiet`); the first look is that long before its time is over. Never by the clock alone: a question may stay
 * open for hours, and the turn's next call must still say busy, or its end is not told. B1737: an open call in the rows keeps it
 * past TAKEN_MOST_MS too (`mayRun`).
 */
async function endDoubt($: EngineInterface, now: number): Promise<void> {
  const next = now + LOOK_AGAIN_MS
  doubtLookAt = next
  const isOpen = await mayRun($, now)
  // A sign came while this looked.
  if (!isTurnDoubted || isInTurn || doubtLookAt !== next) return
  doubtQuietLooks = isOpen ? 0 : doubtQuietLooks + 1
  if (doubtQuietLooks >= 2) isTurnDoubted = false
}

/**
 * At a ping: a doubt may end (`endDoubt`). A turn or a question taken over, with no sign of the chat's own loop for
 * TAKEN_QUIET_MS (BACK_QUIET_MS for a turn known by a call alone), is looked at every LOOK_AGAIN_MS: while it may run (`mayRun`),
 * it still counts. Two looks in a row that find nothing (a call that has just ended has none open either, and the model writes):
 * its end was heard by no copy, and the chat reports what stands now. Its end is not told (its answer is not known), but a
 * `turn.complete` that comes after all still tells it, and a call says busy again.
 */
async function takenQuiet($: EngineInterface): Promise<void> {
  const now = clockSeen
  if (now === null) return
  if (isTurnDoubted && !isInTurn && now >= doubtLookAt) await endDoubt($, now)
  const seen = takenAt
  if (seen === null || now - seen < (isTurnByCall ? BACK_QUIET_MS : TAKEN_QUIET_MS) || now - lookedAt < LOOK_AGAIN_MS) return
  lookedAt = now
  const isRunning = await mayRun($, now)
  // A sign came while this looked.
  if (takenAt !== seen) return
  quietLooks = isRunning ? 0 : quietLooks + 1
  // B1737: past the limit one quiet look is enough, but only while nothing open was seen for that long (`isPastLimit`): after an
  // open call has ended it takes two, as before the limit, so the model writing after its popup was answered never reads as idle.
  if (isRunning || (quietLooks < 2 && !isPastLimit(now))) return
  // A turn the copy before kept may come back with any call; one that only a call spoke of, for as long as after a load.
  const until = isTurnByCall ? now + UNSURE_MS : Infinity
  leaveTaken()
  doubtTurn(until)
  isInTurn = false
  await reportNow($).catch(() => undefined)
  await say($, 'waiting')
}
let eagerSince: number | null = null
let lastWhoamiTick = -Infinity

/**
 * 2026-10-28 (the person: "Yes, move it"): the chat's standing note (who it is, its card, where its work stands, the board's
 * mark on the person's words) stands in the work tool's description (the mod adds nothing to the system prompt: the app's
 * guard skips the system prompt's compose hook on a work login): registered anew once the chat knows who it is, and again
 * when its name or role changes; a chat that left the list gets the plain description back.
 */
let describedAs: string | null = null
async function describeWork($: EngineInterface): Promise<void> {
  if (myself === null) {
    // A clear on its way brings the chat back under the same name: no churn for it.
    if (describedAs === null || carried !== null || movingAfterClear !== null) return
    try {
      await $.tool.register({ ...WORK_TOOL, isDeferred: chatsDir === null })
      describedAs = null
    } catch {
      // the next tick tries again
    }
    return
  }
  const key = `${myself.name}|${myself.role}`
  if (describedAs === key) return
  try {
    const me: ChatFile = { ...myself, state: 'waiting', task: null, at: 0 }
    await $.tool.register({ ...WORK_TOOL, isDeferred: false, description: `${WORK_TOOL.description}\n\n${chatNote(me, TOOL)}${BOARD_NOTE}` })
    describedAs = key
  } catch {
    // the next tick tries again
  }
}

/** The tick's whoami while the chat does not know who it is (`myself` null). Never throws. */
async function whoamiAgain($: EngineInterface): Promise<void> {
  try {
    const now = await $.clock.now()
    const every = eagerSince !== null && now - eagerSince < WHOAMI_EAGER_MS ? WHOAMI_AGAIN_MS : WHOAMI_MS
    if (now - lastWhoamiTick < every) return
    lastWhoamiTick = now
    await joinBySession($)
  } catch {
    // asked again at a later tick
  }
}
/** When this process last asked (when the question went out, answered or not). */
let lastWhoami = -Infinity

/**
 * B753 (the person, 2026-10-28: "i want to slowly phase out the main ... replace more with code"): the board's hands. Every
 * HANDS_MS this chat, once it knows which board chat it is, claims the board's start, wake and resume jobs and sends each
 * with the app's own send-message tool, by code and with no model turn; then it says what it sent. The board hands each
 * job to one chat only. Quiet when there is no board or no job; it never throws.
 */
function startHands($: EngineInterface): void {
  if (handsWatch !== null) return
  handsWatch = $.clock.every(HANDS_MS, () => { void handRound($) })
}

async function handRound($: EngineInterface): Promise<void> {
  if (isHanding || myself === null || chatsDir === null) return
  isHanding = true
  try {
    const project = chatsDir.slice(0, chatsDir.length - CHATS_DIR.length - 1)
    const board = parseBoard(await $.fs.read(inFolder(project, BOARD_FILE)).catch(() => ''))
    // Only a board that says it hands out jobs is asked: an older one has no such route.
    if (board === null || !board.hands) return
    // B880: a late answer of a call that hung: the board keeps a word it went for as delivered.
    if (handsLate.length > 0) {
      const late = handsLate
      handsLate = []
      if ((await askBoard($, board, HANDS_DONE_PATH, { results: late }).catch(() => null)) === null) handsLate.push(...late)
    }
    // B880: a process whose call hangs, or that cannot call tools, takes no word: another hand or its addressee does.
    if (!mayClaim({ hung: handsHung, offUntil: handsOffUntil, now: await $.clock.now() })) return
    const can = await canNow($)
    const jobs = parseJobs(await askBoard($, board, HANDS_PATH, can.length > 0 ? { can } : {}).catch(() => null))
    if (jobs.length === 0) return
    const results: HandResult[] = []
    for (const job of jobs) {
      // B880: after a call that hung or found no session, the rest of the round go back unsent.
      if (!mayClaim({ hung: handsHung, offUntil: handsOffUntil, now: await $.clock.now() })) {
        results.push({ id: job.id, ok: false, back: true, why: handsHung > 0 ? NOT_TRIED_WHY : NO_SESSION_WHY })
        continue
      }
      const call = runJob($, job)
      const { result, hung, noSession } = await raceJob(job.id, call, $.clock.sleep(HAND_CALL_MS))
      results.push(result)
      if (noSession) handsOffUntil = (await $.clock.now()) + NO_SESSION_MS
      if (hung) {
        handsHung += 1
        void call.then(late => {
          if (late.ok) handsLate.push(late)
        }, () => undefined).finally(() => { handsHung -= 1 })
      }
    }
    await askBoard($, board, HANDS_DONE_PATH, { results }).catch(() => null)
  } catch {
    // the next round tries again
  } finally {
    isHanding = false
  }
}

/** B880: one job of the board's, by its kind, as a hand's result; rejects as the app's tool does (raceJob reads why). */
async function runJob($: EngineInterface, job: HandJob): Promise<HandResult> {
  if ('text' in job) return sendResult(job.id, await $.tool.call({ tool: SEND_TOOL, session_id: job.to, message: job.text } as never))
  if ('set' in job) return setChat($, job.id, job.to, job.set)
  if ('restart' in job) return restartChat($, job.id, job.to, job.restart.keep)
  if ('usage' in job) return usageResult(job.id, await $.tool.call({ tool: USAGE_TOOL } as never))
  if ('remove' in job) return removeChat($, job.id, job.to ?? null, job.chat)
  if ('archive' in job) return plainResult(job.id, await $.tool.call({ tool: ARCHIVE_TOOL, session_id: job.to, reason: 'A newer run of this worker\'s routine replaced this chat: the worker board archives it' } as never))
  return startWorker($, job.id, job.spawn.title, job.spawn.tasks)
}

/**
 * B755, B766: what the app lets this chat's code do with no question: its verdict for each tool of `CAN_TOOLS` (allow
 * rules in the settings), asked again after CAN_SET_MS. Without a rule a call is denied in auto mode, so such a chat
 * claims none of those jobs. T14: the send-message tool too ('send'): a query has no tool_use_id, so the popup watch's
 * tool.check hook notes nothing of it.
 */
async function canNow($: EngineInterface): Promise<string[]> {
  const now = await $.clock.now()
  if (now - canHere.at < CAN_SET_MS) return canHere.can
  const probe = { session_id: 'local_none', model: 'claude-opus-5-5', effort: 'medium', taskId: 'none', message: 'none' }
  const tools = [...new Set(Object.values(CAN_TOOLS).flat())]
  const verdicts = await Promise.all(tools.map(tool => $.tool.check({ tool, input: probe } as never).catch(() => null)))
  canHere = { at: now, can: canFrom(Object.fromEntries(tools.map((tool, at) => [tool, verdicts[at]]))) }
  return canHere.can
}

/**
 * B766: restarts the idle worker `to` for a new Workers mod: closes it (its process ends), checks in the app's list that
 * it is closed, reopens every chat of the board's (`keep`) the close took along, then the worker itself; its next word
 * starts it on the installed mod. The app refuses a working chat, or one open on the person's screen: the result says
 * why, and the board asks again later.
 */
async function restartChat($: EngineInterface, id: string, to: string, keep: string[]): Promise<HandResult> {
  const reason = 'The worker board restarts this idle worker so it starts on the newly installed Workers mod'
  const closed = plainResult(id, await $.tool.call({ tool: ARCHIVE_TOOL, session_id: to, reason } as never))
  if (!closed.ok) return closed
  const archived = archivedOf(await $.tool.call({ tool: LIST_TOOL, include_archived: true, limit: 100 } as never))
  if (!archived.has(to)) return { id, ok: false, why: 'the app did not close the chat (it may be working, or open on the screen)' }
  for (const other of keep) {
    if (other !== to && archived.has(other)) await $.tool.call({ tool: UNARCHIVE_TOOL, session_id: other } as never)
  }
  return plainResult(id, await $.tool.call({ tool: UNARCHIVE_TOOL, session_id: to } as never))
}

/**
 * B769: removes the worker `name` the person removed, once it is idle or closed: out of the list (as the chat tool's
 * leave), then, with its app id `to`, its chat archived. The app refuses a working chat or one open on the screen:
 * the result says why, and the board asks again.
 */
async function removeChat($: EngineInterface, id: string, to: string | null, name: string): Promise<HandResult> {
  if (to !== null) {
    const closed = plainResult(id, await $.tool.call({ tool: ARCHIVE_TOOL, session_id: to, reason: 'The person removed this worker on the worker board' } as never))
    if (!closed.ok) return closed
  }
  await leave($, name)
  return { id, ok: true }
}

/**
 * B766: starts one new worker: gives the stored start-worker task the worker's title and runs it once (start-worker-task.md);
 * the new chat joins the board by itself and the board hands it a task. The first of `tasks` this login has is used
 * (B1586: the board sends only the ids it found stored, the worker's own first; up to four).
 */
async function startWorker($: EngineInterface, id: string, title: string, tasks: string[]): Promise<HandResult> {
  // B1586 (X2): the why names every id tried, not only the last one's answer.
  const tried: { task: string; why: string }[] = []
  for (const task of tasks) {
    const renamed = plainResult(id, await $.tool.call({ tool: TASK_UPDATE_TOOL, taskId: task, title } as never))
    if (!renamed.ok) {
      tried.push({ task, why: renamed.why ?? 'not renamed' })
      continue
    }
    return plainResult(id, await $.tool.call({ tool: TASK_RUN_TOOL, taskId: task } as never))
  }
  return { id, ok: false, why: spawnWhy(tried) }
}

/** B755: sets the chat `to`'s model (when the job names one) and then its effort; the result says why not, if not. */
async function setChat($: EngineInterface, id: string, to: string, set: HandSet): Promise<HandResult> {
  if (set.model !== null) {
    const model = setResult(id, await $.tool.call({ tool: MODEL_TOOL, session_id: to, model: set.model } as never))
    if (!model.ok) return model
  }
  return setResult(id, await $.tool.call({ tool: EFFORT_TOOL, session_id: to, effort: set.effort } as never))
}

/**
 * 2026-10-31 (the person, on B799: a worker that finds the board off tells the Supervisor, not the person): the line of the list
 * that names the Supervisor chat's session id, the one mcp__ccd_session_mgmt__send_message takes. The board names it in its
 * whoami answer (its state's supervisorChat.appSession), which this process asks at its start and at most once a minute after
 * (joinBySession); '' while it has not been told one.
 */
function supervisorLine(): string {
  return supervisorChat === null ? '' : `
The Supervisor: ${supervisorChat.name}, session id ${supervisorChat.session} (the id for mcp__ccd_session_mgmt__send_message)`
}

/** One question to the board, as no chat yet (`myself` may be null): its answer, or null. It never throws. */
async function askWhoami($: EngineInterface, board: Board): Promise<Whoami | null> {
  try {
    const answer = await $.http.fetch(`${board.url}${WHOAMI_PATH}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Board-Key': board.key, [MOD_HEADER]: MOD_VERSION },
      body: JSON.stringify({ session: await $.session.id() }),
    })
    return answer.ok ? parseWhoami(answer.text) : null
  } catch {
    return null
  }
}

/**
 * 2026-10-28: a chat learns which chat it is from the board, by its session id (what `$.session.id()` returns), the only
 * way on every login: the app's title reaches the classic hooks only, which the app's guard skips on a work
 * login, so the mod has none. At the session's start, at every tick while it does not know who it is, and before a prompt's
 * context, at most once a minute per process, held 1.5 s at most; quiet when there is no board, no answer or no chat of that
 * session. With a name the chat joins under the title `<prefix><name>` (`joinByTitle`: one join code), so a rename is
 * followed and a chat that left stays out. A card the board names under another session (a worker cleared in a new
 * process) is moved here first.
 */
async function joinBySession($: EngineInterface): Promise<void> {
  try {
    // At most once a minute: the cheapest look first, so a prompt is held by nothing else.
    // A chat that does not know who it is asks at every prompt (the person's test, 2026-10-28 11:08: the answer at its start
    // came before the app had listed the new session, and the first prompt, 0.3 s later, did not ask again).
    if (myself !== null && (await $.clock.now()) - lastWhoami < WHOAMI_MS) return
    const dir = await findChatsDir($, true)
    if (dir === null) return
    const id = await $.session.id()
    // A /clear this process knows of moves the card by its own code, at the start after it or the next prompt.
    if (carried !== null || movingAfterClear !== null || (clearing !== null && clearing.from !== id)) return
    const project = dir.slice(0, dir.length - CHATS_DIR.length - 1)
    const board = parseBoard(await $.fs.read(inFolder(project, BOARD_FILE)).catch(() => ''))
    const list = parseList(await $.fs.read(inFolder(dir, LIST_FILE)).catch(() => ''))
    if (board === null || list === null) return
    lastWhoami = await $.clock.now()
    const who = await withinTime($, askWhoami($, board))
    // No answer, or no name yet (the app may write a new session into its list a moment after the start): asked again
    // after WHOAMI_AGAIN_MS, not a whole minute, so a cleared chat is named at its first prompt.
    if (who === null) {
      lastWhoami = (await $.clock.now()) - WHOAMI_MS + WHOAMI_AGAIN_MS
      return
    }
    // The role the board gives holds from now on (a turn's end says it again): a clear before any turn ended here still
    // knows a worker is a worker, and tells it its start's words.
    if (who.role !== null) lastRole = who.role
    if (who.supervisor !== undefined) supervisorChat = who.supervisor
    if (who.card !== null && who.card !== id) await moveCardFromBoard($, dir, list, who)
    await joinByTitle($, `${list.prefix}${who.name}`)
    await describeWork($)
  } catch {
    // no board, or it did not answer: the chat joins at a later ask, or when asked to
  }
}

/**
 * 2026-10-28: the board says this chat's card is filed under another session: the chat was cleared and its new
 * conversation started in a process of its own, which knows nothing of the clear (`carried`, `clearing` and `lastRole`
 * are lost). The card moves by the clear's own code (`afterClear`: `moveCard`, then the start's words for a worker),
 * from what the card and the board's answer say now: the card's mark of a clear on its way (`markOf`), and the role the
 * board gives (else the card's, and the list's for the supervisor). Never over a file this session already has.
 */
async function moveCardFromBoard($: EngineInterface, dir: string, list: ChatList, who: Whoami): Promise<void> {
  if (who.card === null) return
  const own = await $.fs.read(inFolder(dir, fileName(await $.session.id()))).catch(() => null)
  if (own !== null) return
  const old = await readChat($, dir, who.card)
  if (old === null || old.name.toLowerCase() !== who.name.toLowerCase()) return
  lastRole = who.role ?? (isSupervisorOf(list, old) ? 'supervisor' : isOwnerChat(list, old) ? 'owner' : old.role === 'main' ? 'main' : 'worker')
  carried = { from: who.card, chat: old, clearing: markOf(old, who.card, await $.clock.now()) }
  // The words stand ready once the card has moved; the board's answer after it does not hold a prompt (as in prompt.submit).
  await withinTime($, moveAfterClear($), MOVE_WAIT_MS)
}

/** Writes every file under a name as one that left; true when this session's own was among them. */
async function applyLeave($: EngineInterface, dir: string, name: string): Promise<boolean> {
  const id = await $.session.id()
  let isMine = false
  for (const row of await readFiles($, { all: true })) {
    if (row.name.toLowerCase() !== name.toLowerCase()) continue
    await writeLeft($, inFolder(dir, fileName(row.id)))
    isMine = isMine || row.id === id
  }
  if (isMine) myself = null
  return isMine
}

/**
 * Takes a chat out of the list: this session's, or the one a name means (a chat that was closed for good). Its
 * file stays, and describes no chat.
 */
async function leave($: EngineInterface, name: string | undefined): Promise<string> {
  const dir = await findChatsDir($)
  if (dir === null) return 'This chat is not in the list.'
  const own = await readChat($, dir, await $.session.id())
  if (name === undefined && own === null) return 'This chat is not in the list.'
  const wanted = name ?? own?.name ?? ''
  // Chat 1's review (12): every card, the week-old ones too (a chat closed for good is what leave names).
  const found = (await readChats($, { all: true })).find(row => row.name.toLowerCase() === wanted.toLowerCase())
  if (found === undefined) return `No chat in the list is named "${wanted}".`
  const run = queued(() => applyLeave($, dir, wanted))
  // Chat 1's review (4): the card chain waited for SET_TASK_MS at most; past it the leave finishes on its own.
  const done = await awaitWrite($, run.then(() => true), SET_TASK_MS)
  if (done === null) {
    run.then(() => refreshChats($)).catch(() => undefined)
    return name === undefined ? 'This chat leaves the list (its card is written in the background).' : `"${found.name}" leaves the list (its card is written in the background).`
  }
  await refreshChats($)

  return name === undefined ? 'This chat is out of the list.' : `"${found.name}" is out of the list.`
}

/** Chat 1's verifier (10): this chat's card as the last queued change leaves it, for the pre-check while the chain is busy; null when unknown. */
let projected: ChatFile | null = null
/** This chat's card as it stands on disk now, or null when it is not in the list. */
async function cardOnDisk($: EngineInterface): Promise<ChatFile | null> {
  const dir = await findChatsDir($)
  return dir === null ? null : await readChat($, dir, await $.session.id())
}

/** Changes this session's task line and answers the line as the list now shows it. */
async function setTask($: EngineInterface, change: (chat: ChatFile) => TaskChange): Promise<string> {
  // Chat 1's review (11): the pure change is judged against the card as it stands NOW (one read, free of the budget), so an error
  // ("No plan is recorded", a bad number) or a chat not in the list is said at once. Chat 1's verifier (10): only while nothing is
  // queued ahead of it: a write still on the chain (a plan said Pending, a join, a clear's move) is what the card on disk lacks, so
  // then the change is queued behind it and judged in order.
  // The card as the queued writes leave it (`projected`) stands in for the disk while the chain is busy; unknown (a join on its way), the
  // change is queued unjudged and judged in order.
  const base = chainPending === 0 ? await cardOnDisk($) : projected
  if (base === null && chainPending === 0) return 'This chat is not in the list: nothing was recorded.'
  if (base !== null) {
    const judged = change(base)
    if (judged.error !== undefined) return judged.error
    projected = judged.chat ?? base
  }
  let error: string | undefined
  const write = changeMine($, chat => {
    const changed = change(chat)
    error = changed.error
    return changed.chat ?? null
  })
  // 0.31.1 (F4): the card chain is this mod's own time under the hook's budget: waited for SET_TASK_MS at most, then left to finish.
  const written = await awaitWrite($, write.then(chat => ({ chat })), SET_TASK_MS)
  if (written === null) {
    write.then(() => refreshChats($)).catch(() => undefined)
    return `${PENDING_CARD}: the card is written in the background and not yet confirmed.`
  }
  if (written.chat === null) return 'This chat is not in the list: nothing was recorded.'
  if (error !== undefined) return error
  // The pane follows (its reading is cheap now: cards are cached by size and time, stale ones skipped).
  await refreshChats($)
  // The line from the view the pane holds, with the card as just written (no fresh read of every card).
  const view = await read($, chatsAtom)
  const me = view.rows.find(row => row.id === view.me)
  const now = await $.clock.now()
  const row = me === undefined ? null : { ...me, ...written.chat }
  const rows = me === undefined ? view.rows : view.rows.map(one => (one.id === view.me ? row as ChatRow : one))

  return row === null ? 'Recorded.' : `Recorded. The list shows: ${lineOf(row, rows, now, view.off, view).text}`
}
/** 0.31.1: how long the chat or work tool waits for its own card write before answering without the line. */
const SET_TASK_MS = 2000
/** 0.31.1 (chat 1's review, 11): how a card write still on its way is said: never "Recorded". */
const PENDING_CARD = 'Pending'

/**
 * B297, B301: what the work tool does with the board's answer: the open instructions it names, a report's flags and its card (the
 * step is done for this chat; cleared or compacted at the turn's end unless more follows), a take's or step's card line. Answers
 * the text for the model. Chat 1's review (9): also run by a background repeat that got the answer, bound to the turn the call was
 * made in (`turn`): the per-turn flags are not set for a later turn.
 */
async function afterWorkAnswer($: EngineInterface, action: string, input: Record<string, unknown>, answer: WorkAnswer, turn: number): Promise<string> {
  let read: Record<string, unknown> = {}
  try {
    const parsed: unknown = JSON.parse(answer.text)
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) read = parsed as Record<string, unknown>
  } catch {
    return answer.text
  }
  const text = typeof read.text === 'string' ? read.text : answer.text
  // B298: a close (or next) tells which of the person's instructions stay open.
  const open = openFrom(read)
  if (open !== null) openInstructions = open
  // 0.39.0 (P3): a step put in the go-live line ends the worker's step as a report does (the line lands it, the worker is free).
  if (action === 'report' || (action === 'line' && answer.ok)) {
    if (turn === turnNumber) {
      hasReported = true
      reportedStep = typeof input.id === 'string' && /^[A-Z]\d{1,6}$/.test(input.id) ? input.id : null
      moreFollows = typeof read.more === 'string' && read.more !== ''
    }
    // 0.31.1 (F4): the card write waited for SAY_MS at most (the chain is this mod's own time under the hook's budget), then left to finish.
    await awaitWrite($, changeMine($, chat => (chat.task === null || chat.task.isReported ? null : withSend(chat))).catch(() => null), SAY_MS)
    return text
  }
  if (action !== 'take' && action !== 'step') return text
  // B1228: a take the board answered: a line still waiting for this step is stale from now on.
  if (action === 'take' && answer.ok && typeof input.id === 'string') {
    takeCount += 1
    stepTakes.delete(input.id)
    stepTakes.set(input.id, takeCount)
    while (stepTakes.size > TAKES_KEEP) stepTakes.delete(stepTakes.keys().next().value as string)
  }
  const card = {
    id: input.id, title: read.title, names: Array.isArray(input.names) ? input.names : undefined, steps: numberOf(input.steps),
    step: numberOf(input.step), minutes: numberOf(input.minutes), stepMinutes: numberOf(input.stepMinutes),
  }
  const recorded = await setTask($, chat => {
    const changed = workCard(chat, action, card)
    if ('error' in changed && typeof changed.error === 'string') return { error: changed.error }

    return { chat: 'chat' in changed && changed.chat !== undefined ? changed.chat : chat }
  })
  // Chat 1's review (11): a card write still pending is said as such; only a confirmed write is plain "Recorded".
  return recorded.startsWith('Recorded') || recorded.startsWith(PENDING_CARD) ? `${text}${recorded.startsWith(PENDING_CARD) ? `\n(The card: ${recorded})` : ''}` : `${text}\n(The card: ${recorded})`
}

/** A number the model gave, which may arrive as text; undefined when it gave none. */
function numberOf(value: unknown): number | undefined {
  if (typeof value === 'number') return value
  return typeof value === 'string' && value.trim() !== '' ? Number(value) : undefined
}

/** Notes this session's agents, by id and by name, so a message to one is told from a message to another chat. */
async function noteAgents($: EngineInterface): Promise<void> {
  try {
    for (const agent of await $.agent.list()) {
      ownAgents.add(agent.id)
      if (agent.name !== undefined) ownAgents.add(agent.name)
      if (agent.teammateId !== undefined) ownAgents.add(agent.teammateId)
    }
  } catch {
    // the ones seen so far stand
  }
}

/** True when a message's recipient is one of this session's own agents: a subagent or a teammate, no other chat. */
async function isOwnAgent($: EngineInterface, to: string): Promise<boolean> {
  const name = to.replace(/\s\[[^\]]*\]$/, '').trim()
  await noteAgents($)

  return ownAgents.has(name) || isAgentId(name)
}

/** Whether the chat has a window to draw a pane in (a chat started in the background has none). True when it cannot tell. */
async function hasWindow($: EngineInterface): Promise<boolean> {
  const surfaces = await Promise.resolve($.session.surfaces()).catch(() => null)
  return !(Array.isArray(surfaces) && surfaces.length === 0)
}

async function openPane($: EngineInterface): Promise<string> {
  try {
    const opened = await $.ui.open({ id: PANE, title: 'Git' })
    ensureWatch($)
    void openRows($).catch(() => undefined)
    return opened.isPlaced ? 'The Git pane is open.' : `The Git pane is open but not drawn here (${opened.reason}).`
  } catch (err) {
    return `The Git pane could not be opened (${reason(err)}).`
  }
}

async function openWorkers($: EngineInterface): Promise<string> {
  try {
    const opened = await $.ui.open({ id: WORKERS, title: 'Workers' })
    return opened.isPlaced ? 'The Workers pane is open.' : `The Workers pane is open but not drawn here (${opened.reason}).`
  } catch (err) {
    return `The Workers pane could not be opened (${reason(err)}).`
  }
}

/** The tool a chat keeps its line with. */
const CHAT_TOOL = {
  name: 'chat',
  description: "The person's list of chats for this project (one main chat that hands out work, workers that "
    + 'do it), which the Workers pane and the worker board show them. A chat keeps its own card. "plan" records what '
    + 'this chat works on: "text" (the topic, two to five words), "names" (its steps by name, three to six, each a '
    + 'few words; or "steps", only how many there are), "minutes" (the working time still expected for the whole '
    + 'task, roughly) and "stepMinutes" (for the step it is on). "step" moves to the next step, or to the one in '
    + '"step"; with "minutes" and "stepMinutes" it also sets the times still expected. '
    + '"done" clears the card (a worker\'s clears by itself when it reports its step with the work tool and its turn ends). '
    + 'Call it together with another tool call, never alone. "list" reads the line of every chat. '
    + '"join" puts this chat in the list as "name" with "role" main or worker, and "leave" takes it out (with '
    + '"name", the chat of that name instead: one that was closed for good): only when the person or the main chat '
    + 'asks.',
  inputSchema: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: ['list', 'plan', 'step', 'done', 'join', 'leave'] },
      text: { type: 'string', description: 'plan: the task in two to five words.' },
      names: { type: 'array', items: { type: 'string' }, description: 'plan: the steps by name, in order, each two to five words.' },
      steps: { type: 'integer', description: 'plan: how many steps the plan has, when they are not named.' },
      minutes: { type: 'number', description: 'plan, step: the working time still expected for the whole task, roughly.' },
      stepMinutes: { type: 'number', description: 'plan, step: the working time the step you are on (or move to) still takes, roughly.' },
      step: { type: 'integer', description: 'step: the step this chat is on now, when it is not simply the next.' },
      name: { type: 'string', description: 'join: the name this chat is listed under. leave: another chat to take out.' },
      role: { type: 'string', enum: ['main', 'worker'], description: 'join: worker when left out.' },
    },
    required: ['action'],
  },
}

/** B297: the tool a chat works its items with: the worker board's work store. */
const WORK_TOOL = {
  name: 'work',
  description: "The project's work items, kept by the person's worker board: one record per step, per ask for the "
    + 'person, per instruction and per note. The flow file says who moves an item and when; the board refuses a move '
    + 'the flow does not allow, with one line saying why. Work from the record it answers. "next": your open '
    + 'instructions and your steps, the first in full. "take" ("id", "branch"): start a step queued for you; it also '
    + 'names your card after the step. "step" ("id", "step", "names", "minutes", "stepMinutes"): the step of your plan '
    + "you are on, as the chat tool's \"plan\" and \"step\", which it writes to your card too; with \"commit\" (the hash, or none) "
    + 'and "next" (the next action, one line) it writes the step\'s checkpoint: write a checkpoint with every commit and when '
    + 'the person pauses, so the chat goes on from it after a restart. "ask" ("of" the step, "kind" '
    + 'decide, look, provide or do, "blocking", "text", "options", "advice", "pictures", "play"): something only the person can '
    + 'do; put the "For you" block it answers into your answer (a decide or look with options or advice may go to your partner first: then it says so, and you write none). "withdraw" ("id", "why"): take your own ask back when '
    + 'it is no longer needed (the main chat: also an ask with no asking chat, with a why); a step that waited on it goes '
    + 'on. "answered-in-chat" ("id", "text"): the person answered one of your asks here in the chat (the main chat and the '
    + 'Advisor: also an ask with no asking chat, one carried over from the old backlog): their words, with the date, so '
    + 'the board no longer shows it open. "note" ("to" you or main, "text", "of"): information, '
    + 'never a question; the partner\'s daily note on the focus goal is a note to you with "of" G<n>, "decided" and "needs". "report" ("id", "result", "merged"): your step is done (the only way to end it: no message does); the board checks it and tells the main '
    + 'chat. "block" ("id", "on", "why") and "unblock" ("id", "on"): the step waits for a step or a chat (see "on"). "new" ("title", "activity", "goal", "text", "priority", "standard", "model", "effort"): a new step ("priority" '
    + 'fix: a fix for the worker board, first on the board\'s list); the board hands it out to a free worker once it is refined '
    + '(nobody queues; the person may pin it to a worker on the board). "close" ("id", "as"): an instruction is done, and what came of it. "drop" '
    + '("id", "why"). "refine" ("id", "summary", "picture", "goal", "size", "standard", "model", "effort", "questions") and "refined" ("id", "what", "standard", "model", "effort"): '
    + 'the Advisor. "checked" ("id", "evidence", "points", "score"): the partner files the result check of a step in review, by a helper that did not build it. "definition-draft" ("goal", "lines", "picture"; its old name "vibe-draft" still works) and "how-draft" ("goal", "parts", "partnerDecides", "youDecide"): '
    + 'the partner (the Advisor) keeps its draft of the focus goal\'s goal definition and how on the board; each call takes the place '
    + 'of the draft the goal had. "list": every item. "rename" ("from", "to"): the main chat: every open item naming the old '
    + 'name of a chat moves to its new name, for a rename the board could not follow itself (a chat replaced by a new one). '
    + '"touches" ("id", "text", "why"): the main chat replaces the Touches of a step not done or dropped, when the line was written too wide; the next hand-out reads it. '
    + '"line" ("id", "branch", "head", "go", "result", "merged", and the self-check "points", "score", "evidence" as for report): ONLY once chat 1 has said the go-live line '
    + 'is on (until then the board answers "keeps no go-live line": land with land.ps1 and report as before, your worktree kept until live); then, after chat 1\'s go on a board branch, '
    + 'pushed and its worktree removed, the step goes in the go-live line instead of land.ps1 and report: you are free at once; the line lands it (then it is in review, '
    + 'checked as after a report) or gives it back to you. "line-hold" ("id", "on" on or off), "line-move" ("id", "before"), "line-out" ("id"): the main chat holds, '
    + 'reorders or takes a step out of the line (back to its builder first); "line-go": the main chat lets the line go on after it stopped on three faults. '
    + '"partner-answer" ("id", "text", "why"): the partner answers an ask the board routed to it for the person ("text" its '
    + 'answer, normally the advice; "why" one line); the asking chat is woken as with the person\'s answer, and the answer '
    + 'stands in the partner\'s daily note with an Undo. "escalate" ("id", "why"): the partner hands a routed ask to the person. '
    + '"health": the supervisor chat reads the board\'s health summary. "incident" ("title", "subject", "evidence", "rule", "key"): '
    + 'the supervisor chat files what looks wrong; the same "key" again only counts it. "incident-fix" ("id" X<n>, "fix" B<n>): '
    + 'the partner names the step that fixes an incident; the board marks it fixed once that step is done. "obsolete" ("points"): the partner judges the open items of '
    + 'Needs your attention once the board asks it: without "points" it reads them with their evidence, with "points" it answers, '
    + 'one line per item, "obsolete|unsure|open: <id> · <why> · <evidence>"; nothing is closed by it. '
    + '"words" ("id" B<n>, "text", "where"): the main chat puts the person\'s words, said in its chat, on a step as a point of '
    + 'its "Your words" ("text" their words as said, "where" what they answered and when), so every later try is checked against them. '
    + '"asset" ("kind" visual, music or sound effect, "text" what it should show or sound like, "pictures", "of" your step, '
    + '"follows" the earlier A<n> for its next iteration, "seconds" how long a sound effect should be): the board makes the asset with the provider the person chose and '
    + 'answers at once with its id and place in line; you get "asset A<n> ready: <folder>" (or failed, with why). Never run '
    + 'Codex, Suno, ElevenLabs or another image, music or sound tool yourself. A library request answers its folder: pick a '
    + 'sound there and name it with "asset", "id" A<n> and "picked" (its path in that folder).',
  inputSchema: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: WORK_ACTIONS },
      id: { type: 'string', description: 'The item: B12 (a step), Q3 (an ask), I4 (an instruction), X5 (an incident).' },
      branch: { type: 'string', description: 'take: the branch you work the step on. line: the board branch that goes live.' },
      head: { type: 'string', description: 'line: the commit you pushed the branch at (its hash).' },
      go: { type: 'string', description: 'line: chat 1\'s go, its words and its time ("go for B12 · 15:24").' },
      before: { type: 'string', description: 'line-move: the step to put it in front of; none: last.' },
      step: { type: 'integer', description: 'step: the step of your plan you are on now.' },
      steps: { type: 'integer', description: 'step: how many steps your plan has, when they are not named.' },
      names: { type: 'array', items: { type: 'string' }, description: 'step: your steps by name, in order.' },
      minutes: { type: 'number', description: 'step: the working time still expected for the whole step, roughly.' },
      stepMinutes: { type: 'number', description: 'step: the working time the step of your plan you are on still takes.' },
      of: { type: 'string', description: 'ask, note: the step it belongs to; the partner: also the focus goal (G6).' },
      kind: { type: 'string', enum: ['decide', 'look', 'provide', 'do', 'visual', 'music', 'sound effect'], description: 'ask: what you ask of the person (decide, look, provide or do). asset: the kind of asset (visual, music or sound effect).' },
      blocking: { type: 'boolean', description: 'ask: true when your work waits for the answer.' },
      text: { type: 'string', description: 'ask, note, new: the words; partner-answer: your answer, normally the advice.' },
      options: { type: 'array', items: { type: 'string' }, description: 'ask: the options, each with its letter ("A thin").' },
      advice: { type: 'string', description: 'ask: the option you advise, in a few words ("B").' },
      pictures: { type: 'array', items: { type: 'string' }, description: 'ask: pictures to look at, as paths in the project. asset: reference pictures, whole paths or paths in the project.' },
      play: { type: 'string', description: "ask: where to play it, as the board's play link names it." },
      to: { type: 'string', description: "note: you (the person) or main (the main chat). rename: the chat's new name." },
      result: { type: 'string', description: 'report: what the person gets now, in a line.' },
      merged: { type: 'string', description: 'report: the commit it was merged with.' },
      on: { type: 'string', description: 'block: the step (B<n>) or the chat (its board name, or "chat 1"; with "why") your step waits for: the board shows you waiting on purpose, no go-on line, for the board\'s wait time (90 minutes unless set), then a Late; unblock when the answer came, or without "on" to clear what the step waits for. A held ask (rule 15) is lifted by note "still stands: <why>" with "of" the ask, or withdraw.' },
      title: { type: 'string', description: "new: the step's title. incident: what looks wrong, in one plain line." },
      activity: { type: 'string', description: 'new: the activity it belongs under.' },
      goal: { type: 'string', description: 'new, refine: the goal it serves (G17); definition-draft, how-draft: the focus goal.' },
      as: { type: 'string', description: 'close: what came of the instruction ("made step B300").' },
      why: { type: 'string', description: 'drop: why; partner-answer, escalate: why, in one line.' },
      summary: { type: 'string', description: 'refine, and new from an agreed how: the step in a few lines.' },
      picture: { type: 'string', description: 'refine: the picture of what it makes; definition-draft: the goal definition\'s picture.' },
      size: { type: 'string', description: 'refine, and new from an agreed how: how long it takes, roughly.' },
      standard: { type: 'string', description: 'refine, refined and new: what the step\'s result is checked against, "<kind> · <reference picture> · target <score>" (a kind of the project\'s settings), or "none (<why>)".' },
      model: { type: 'string', description: 'refine, refined and new: the model the worker runs the step on, "<sonnet or opus>: <why, in one line of at most 200 characters>"; opus only for architecture or design decisions, the board\'s core, unclear or repeated bugs, art direction or judging; a step without one runs on sonnet.' },
      effort: { type: 'string', description: 'refine, refined and new: the effort level the worker runs the step at, "<low, medium, high, xhigh or max>: <why, in one line of at most 200 characters>"; a step without one runs at medium.' },
      evidence: { type: 'string', description: 'checked: the evidence picture\'s path in the project (the result beside its reference, the points ticked), or "none (<why>)". incident: what you saw, in one line, with times and ids.' },
      subject: { type: 'string', description: 'incident: the chat or the step it is about ("Worker 2", "B482"), or "board".' },
      rule: { type: 'string', description: 'incident: the code rule that could catch it next time, in one line ("a worker working with no step for 30 min").' },
      key: { type: 'string', description: 'incident: what makes it the same finding next time, "<what> <subject>" ("working-without-step Worker 2"); the key of an incident the summary lists counts that one.' },
      fix: { type: 'string', description: 'incident-fix: the step that fixes the incident ("B490").' },
      points: { type: 'array', items: { type: 'string' }, description: 'checked: every agreed point of the step, each "pass: <point>", "fail: <point>" or "ask: <point>" (a point only the person can judge). obsolete: one line per open item, "obsolete|unsure|open: <id> · <why> · <evidence>".' },
      score: { type: 'string', description: 'checked: the score beside its target, "82 of 75", where the kind\'s definition of done has a rubric.' },
      questions: { type: 'array', items: { type: 'string' }, description: 'refine: the questions for the person.' },
      what: { type: 'array', items: { type: 'string' }, description: 'refined, and new from an agreed how (the partner: with goal and summary, the step is made refined): what we build, one part per line.' },
      lines: { type: 'array', items: { type: 'string' }, description: 'definition-draft: three to five short lines of the goal definition, one "Not in it: ..." among them.' },
      parts: { type: 'array', items: { type: 'string' }, description: 'how-draft: the work blocks, each `<title> · about <N> h · done when: <line>`, with ` · steps B1, B2` once made.' },
      partnerDecides: { type: 'array', items: { type: 'string' }, description: 'how-draft: the details you settle yourself, one per line.' },
      youDecide: { type: 'array', items: { type: 'string' }, description: 'how-draft: what you bring to the person, one per line.' },
      decided: { type: 'array', items: { type: 'string' }, description: 'note of a goal (the daily note): what you decided for the person, one short line each.' },
      needs: { type: 'array', items: { type: 'string' }, description: 'note of a goal (the daily note): the ids of your open asks that need the person (Q12).' },
      from: { type: 'string', description: "rename: the chat's old name." },
      commit: { type: 'string', description: 'step: the checkpoint\'s commit, its hash, or none.' },
      next: { type: 'string', description: 'step: the checkpoint\'s next action, in one line.' },
      priority: { type: 'string', enum: ['fix'], description: 'new: "fix" marks the step a fix for the worker board (the main chat, the partner): it goes first on the board\'s list.' },
      follows: { type: 'string', description: 'asset: the earlier request (A12) this is the next iteration of, of the same kind.' },
      seconds: { type: 'number', description: 'asset: how long a sound effect should be, in seconds (optional; sound effect only; the provider says its range).' },
      picked: { type: 'string', description: 'asset, with "id" A<n>: the sound you picked in the library folder the request answered, as a path in it.' },
      where: { type: 'string', description: 'words: what the person answered and when, or where they said it ("answer to your question on the crater, 2026-10-31 10:12"), so their words keep their meaning.' },
    },
    required: ['action'],
  },
}

/**
 * Starts the chat list in this session: the tool, the first reading, the timer. True when chats are listed. It never
 * fails: the folders show whatever becomes of the list.
 */
async function startChats($: EngineInterface): Promise<boolean> {
  try {
    hasLooked = false
    lastBeat = 0
    const dir = await findChatsDir($)
    // In a project that keeps a list the chats use the tool at every task; elsewhere it waits behind tool search.
    await $.tool.register({ ...CHAT_TOOL, isDeferred: dir === null })
    await $.tool.register({ ...WORK_TOOL, isDeferred: dir === null })
    if (dir === null) return false
    // No turn of this process runs at its start: a file left "working" (the app was closed in the middle of a turn)
    // is set right, and the chat learns who it is in the list. Chat 1's review (7): unless a turn started meanwhile (the start ran late).
    await changeMine($, (chat, now) => (chat.state === 'waiting' || isInTurn ? null : withState(chat, 'waiting', now)))
    // 0.38.1: the pings first: a host that refuses its state is asked again by them, and it fails the reading of the list too.
    ensureChatWatch($)
    const chats = await loadChats($)

    return chats.rows.length > 0
  } catch {
    return false
  }
}

/** The chats as lines of text, for the command's answer. */
async function chatLines($: EngineInterface): Promise<string> {
  try {
    if ((await findChatsDir($, true)) === null) return chatsSummary([], 0)
    const chats = await loadChats($)
    ensureChatWatch($)

    return chatsSummary(chats.rows, chats.now, chats.off, chats)
  } catch (err) {
    return `The list of chats could not be read (${reason(err)}).`
  }
}

/** The turn of this session's main conversation starts: the chat a /clear ended goes on under its new id. */
async function turnStarts($: EngineInterface): Promise<void> {
  isInTurn = true
  try {
    // Clear after each step: the start of the conversation after a /clear moves the card; a turn moves it when no start did.
    const id = await $.session.id()
    if (carried !== null || movingAfterClear !== null || (clearing !== null && clearing.from !== id)) await moveAfterClear($)
  } catch {
    // it joins again at its next ask of the board, or when asked
  }
  await say($, 'working')
}

/** A /clear ends this conversation and the process goes on under a new session id: the chat moves with it. */
/** The session ends: after a /clear the card is carried to the conversation that follows; otherwise the board sees the chat not running and its card waits. */
async function sessionEnds($: EngineInterface, clearedId: string | null): Promise<void> {
  if (clearedId !== null) return sessionCleared($, clearedId)
  // The review of chat-reports: the chat ends here; the board shows it not running at once (held 1.5 s at most).
  turnReport = { state: 'ended', since: await $.clock.now(), background: false }
  await withinTime($, reportToBoard($))
  await say($, 'waiting')
}

async function sessionCleared($: EngineInterface, id: string): Promise<void> {
  try {
    const dir = await findChatsDir($)
    const chat = dir === null ? null : await readChat($, dir, id)
    if (dir === null || chat === null) return
    // Clear after each step: the card moves when the conversation after the clear starts (`moveCard`), with the mod's
    // own clear when it was one.
    carried = { from: id, chat, clearing: clearing?.from === id ? clearing : markOf(chat, id, await $.clock.now()) }
    myself = null
  } catch {
    // the old file stays; a chat that joins under its name takes its place
  }
}

/** How long the clear's own answer waits for what follows it to be made ready (the card's move, a worker's start words). */
const PREPARE_MS = 8_000
/** How long a prompt waits for a card's move on its way after a clear: the move itself, not the board's answer after it. */
const MOVE_WAIT_MS = 1_000

/**
 * 2026-10-28 (the person's test of a clear on the work login: Worker 5 was named and its card moved, but its start words
 * were made about 4 s after the first prompt had gone to the model): once a /clear has run, and before it answers, the card
 * moves and a worker's start words are made, so the first prompt only adds them (`pendingStart`). With the clear this process
 * knows of (`carried`, `clearing`) by the clear's own code; without (a process that knows nothing of it) the board names
 * the chat and its card by the session id (`joinBySession`). At most PREPARE_MS; anything left is done at the first prompt,
 * as before.
 */
/** B944 (0.30.0): the mod's /clear ran (or the app refused it): the store no longer keeps that clear (its key) on its way. */
async function ranClear<T>($: EngineInterface, cleared: Clearing | null, ran: Promise<T>, ticket: number | null = null): Promise<T> {
  // The Task 2 review: while the /clear runs, the tick's nets leave its clear alone (`clearRunning`).
  if (ticket !== null) clearRunning = ticket
  try {
    return await ran
  } finally {
    if (ticket !== null && clearRunning === ticket) clearRunning = null
    if (cleared?.kept !== undefined) void forgetClear($, cleared.kept, cleared.from)
  }
}

async function clearThenPrepare<T>($: EngineInterface, ran: Promise<T>, next: HookNext | null = null): Promise<T> {
  const answer = await ran
  try {
    // Chat 1's final check (1): nothing is awaited between the clear's answer and the race: the clock read is part of `prepare`.
    const prepare = prepareAfterClear($)
    // Chat 1's review (5): HOOK_MS, not PREPARE_MS: the first prompt completes the move (MOVE_WAIT_MS) and pendingStart carries the words.
    await withinHook($, prepare, () => null, next)
  } catch {
    // the first prompt moves the card, as before
  }
  return answer
}

/** What follows a /clear: the eager asking starts again (the clock read so that a session ending meanwhile throws nothing out of the clear), the card's move or the join. */
async function prepareAfterClear($: EngineInterface): Promise<void> {
  // A clear starts the eager asking again: the cleared conversation is listed by the app only after its first answer.
  eagerSince = await Promise.resolve($.clock.now()).catch(() => 0)
  if (carried !== null || clearing !== null) return moveAfterClear($)
  lastWhoami = -Infinity
  await joinBySession($)
}

/** The prompt as `prompt.submit` hands it: what `promptContext` reads of it. */
type PromptEvent = { readonly text: string; readonly origin: { readonly kind: string; readonly name?: string } }
/** The turn's end as `turn.complete` hands it: what `afterOwnTurn` reads of it. */
type TurnEndEvent = { readonly reason: string; readonly answer: string }
// 0.31.1 (F4): the hooks' own work, as top-level functions (the engine's loader wants every function that takes `$` declared at the
// top of the file), raced by the hooks against their deadline (`withinHook`).
/** The session's start after its bookkeeping: the panes, the list, who this chat is, the board's hands. */
async function sessionStarts($: EngineInterface): Promise<void> {
  // 0.38.1: a load inside a running process goes on from the copy before; a new process starts idle, its reports counted from 1.
  await takeOver($)
  // The Task 2 review (D5): whether its session was on the sequence before this process (a restart keeps the session).
  isOnSequence = await onSequenceKept($)
  // Chat 1's review (7): the tools and the list first (the git scan of every checkout under the root took the deadline's time before, and
  // the first prompt found no tools); the folders' scan and the panes after.
  const hasChats = await startChats($)
  // 2026-10-28: the chat learns who it is from the board, by its session id (the mod has no title, and uses no classic
  // hook); until it does, its tick asks again (`whoamiAgain`).
  eagerSince = await $.clock.now()
  await joinBySession($)
  // 0.38.1: not sure what runs: said as soon as the board knows the chat, before the first ping.
  if (unsureUntil !== null) void reportToBoard($)
  // B753: the board's hands: this chat sends the start, wake and resume lines the board holds, by code.
  startHands($)
  // Review of B298: a chat started anew learns once which of the person's instructions are still open.
  if (myself !== null) void workQuietly($, { action: 'next' })
  // Each pane opens unasked only where it has something to show: a branch, a chat. 2026-10-28 (the person: "Yes, fix all
  // three"; a chat started in the background printed "ui.open: no-surface"): and only where the chat has a window;
  // with none, /git and /workers open them later. F99: and only there are the folders read at the start.
  if (await hasWindow($)) {
    if ((await load($)).rows.some(row => row.branch !== null)) void openPane($)
    if (hasChats) void openWorkers($)
  }
  // 0.38.1: a pane that stayed open over a load of the mod is kept in step again (a first look ends the timer when there is none).
  ensureWatch($)
}

/** B298: what goes beside the person's prompt, built into `context`: the clear's move, who this chat is, the filing, the open instructions, the pause. */
async function promptContext($: EngineInterface, e: PromptEvent, context: string[], late: { value: boolean }, taken: TakenWords): Promise<void> {
  {
    // The one-shot words first, before any wait (they are the mod's own state: no await needed). Chat 1's verifier (4): what is taken is
    // noted in `taken`, so a prompt whose `next` throws once the hook is late (the budget ran out, the prompt went on without these
    // words) puts them back for the next prompt.
    if (pendingStart.length > 0) {
      taken.start.push(...pendingStart.splice(0))
      context.push(...taken.start)
    }
    // B769: the person's stop or remove for this worker, once at a prompt too.
    if (stopAsked !== null && !stopGiven.has(`prompt:${stopAsked.id}`)) {
      taken.stop = `prompt:${stopAsked.id}`
      stopGiven.add(taken.stop)
      context.push(stopLine(stopAsked))
    }
    taken.asks.push(...blockAsks)
    const asked = blockAsksLine(blockAsks)
    blockAsks = []
    if (asked !== null) context.push(asked)
    taken.left.push(...blockLeft)
    const left = leftOutLine(blockLeft)
    blockLeft = []
    if (left !== null) context.push(left)
    // 2026-10-28: a move on its way (begun at the clear) is waited for briefly: its words stand ready as soon as the card
    // has moved, while the board's answer that only brings them up to date may take seconds, and the app sends the
    // prompt on without this hook's words when it holds the prompt too long (the person's tests on the work login).
    if (carried !== null || movingAfterClear !== null || (clearing !== null && (await $.session.id()) !== clearing.from)) await withinTime($, moveAfterClear($), MOVE_WAIT_MS)
    // 2026-10-28: and by its session id, before the context is built: a rename is followed, and a card moved after a
    // clear brings its start's words to this very prompt. Not for a word this mod types itself (the board's, from a take):
    // the chat is in the list then, and a rename is followed by its take.
    if (e.origin.kind !== 'plugin' || e.origin.name !== PLUGIN) await joinBySession($)
    if (late.value) return
    // A cleared worker's start that came with the join: with this prompt, unless the hook is late (then with the next).
    if (pendingStart.length > 0) {
      const words = pendingStart.splice(0)
      taken.start.push(...words)
      context.push(...words)
    }
    // Pause 2: read beside the filing, so both hold the prompt 1.5 s at most together.
    const paused = pauseLines($, 'prompt', e.text)
    if (isFiled(e.text, e.origin)) {
      const filed = await workQuietly($, { action: 'instruction', text: personsWords(e.text) })
      const said = typeof filed?.id === 'string' ? recordedLine([filed.id], []) : null
      if (said !== null && !late.value) context.push(said)
    } else if (!isOpenKnown && myself !== null) await workQuietly($, { action: 'next' })
    // The open instructions after the filing (the prompt just filed is among them); late, they come with the next prompt.
    const open = instructionsLine(openInstructions)
    if (open !== null && !late.value) context.push(open)
    const given = await paused
    if (!late.value) context.push(...given.commit())
  }
}

/** Chat 1's verifier (4): the one-shot words a prompt's hook took, to put back when the prompt went on without them. */
type TakenWords = { start: string[]; asks: string[]; left: string[]; stop: string | null }
function putBackWords(taken: TakenWords): void {
  pendingStart.unshift(...taken.start)
  blockAsks.unshift(...taken.asks)
  blockLeft.unshift(...taken.left)
  if (taken.stop !== null) stopGiven.delete(taken.stop)
}

/** The chat's own turn begins: the word it runs on, its report, the clear's fate, its card. */
async function ownTurnStarts($: EngineInterface, e: { readonly text: string; readonly agentId?: string }): Promise<void> {
  // 8c (0.30.0): a turn of the chat's own begins (not a subagent's inside it, not the mod's /clear or /compact): the word it
  // runs on, by its text, and its start, before the busy goes out. An ask that closes within the turn is no start (asking ->
  // busy keeps both). A start whose state report does not change (a question still open) is told at once all the same.
  const isOwnStart = e.agentId === undefined && !isInTurn
  if (isOwnStart) {
    // Chat 1's verifier 2 (finding 8): the first own turn of this process judges the words restored from the store: those another
    // process typed, not entered and not in this prompt never ran (the app's queue went with the process) and go.
    // 0.38.1: not before the host's answer: they may be an earlier copy's of this very process.
    if (!isRestoredJudged && isDecided) {
      isRestoredJudged = true
      turnWords = restoredDropped(turnWords, e.text, processRun)
    }
    // 0.31.0, Task 6: the words of ours this prompt holds have entered, merged or not: each taken word not yet reported is
    // reported typed now (its own submit may never resolve), once; the turn is named by the first of them.
    // 0.32.0, point 1: also a word the chat's previous process typed (the queue is kept in the mod's store across a restart or a
    // clear in between), so no word "waits for its turn" on the board after its turn ran; told again at the turn's end when it failed.
    const entered = takeWordsOf(turnWords, wordsIn(turnWords, e.text)).filter(id => !reportedWords.has(id))
    enteredThisTurn = entered
    const now = await $.clock.now()
    turnWords = turnBegan(turnWords, e.text, now)
    // 0.38.1: the turn stands, also in the record for a copy that loads now, before anything is told or waited for.
    isInTurn = true
    turnStartedAt = now
    isTurnEndTold = false
    hasAsked = false
    hasReported = false
    reportedStep = null
    void keepCopy($)
    void keepTypedWords($)
    if (entered.length > 0) void reportEntered($, entered).catch(() => null)
  }
  const wasBusy = turnReport.state === 'busy'
  // Redesign Part 1: a turn of the chat's own reports busy (a question still open to the person keeps it asking).
  if (e.agentId === undefined && openForms === 0) await setReport($, 'busy')
  if (isOwnStart && (openForms > 0 || wasBusy)) void reportToBoard($)
  // A turn that starts while one runs is a subagent's inside the chat's own: it starts nothing again.
  if (isOwnStart) {
    // Clear after each step: a real turn on the session a clear was decided for: the clear is dropped, its /clear refused.
    if (clearing !== null && (await $.session.id()) === clearing.from) await dropClear($, 'a new turn started before the clear ran')
    // Read again here, as before 0.38.1: the dropped clear's refusal reads the pause meanwhile, before the reading is marked old below.
    turnStartedAt = await $.clock.now()
    // The review of Pause 2: each turn reads the pause anew at its first batch, unless its prompt just read it. B786:
    // the reading is marked old, not dropped: a board silent at that batch leaves it standing.
    turnNumber += 1
    if (!isReadForTurn && pauseRead !== null) pauseRead = { ...pauseRead, at: -Infinity }
    isReadForTurn = false
    // A report from a turn that was cut short does not count for this one. 0.31.1: queued, never awaited (the chain is own time).
    void changeMine($, chat => atTurnStart(chat)).catch(() => null)
  }
  await turnStarts($)
}

/** The chat's own turn ended: idle, the board told, the hand-over or the clear, the pane. */
async function afterOwnTurn($: EngineInterface, e: TurnEndEvent): Promise<void> {
  {
    if (isCommandTurn) {
      // Clear after each step: the turn of a /clear or /compact of the mod's: nothing to tell, nothing to decide.
      isCommandTurn = false
    } else {
      isInTurn = false
      isEndingTurn = true
      // Chat 1's review (1, the blocker): this work may outlive its hook (the deadline) and run beside the NEXT turn's start, so the
      // per-turn state is taken and reset here, before the first await, and only the snapshot is read below: the next turn's start
      // finds it reset, and its own end is told with its own since and asks.
      const isReported = hasReported && e.reason === 'answer'
      const at = { moreFollows, step: reportedStep }
      const since = turnStartedAt
      const wasTold = isTurnEndTold
      const asked = hasAsked
      // Chat 1's verifier (1, 11): the prompt and turn counts of this turn's end, the clear's baseline: read live after the awaits they
      // would be the next turn's, and its conversation would be cleared.
      const turnAt = { prompts: promptCount, turn: turnNumber }
      // Chat 1's verifier of F7 (6): 0.32.0's per-turn state too: the word this turn ran on, and the words of this prompt whose report at
      // the start may have failed; the next turn's start owns `enteredThisTurn` alone.
      const word = turnWords.word
      const untoldIds = enteredThisTurn
      enteredThisTurn = []
      hasReported = false
      moreFollows = false
      reportedStep = null
      turnStartedAt = null
      isTurnEndTold = true
      void keepCopy($)
      // Redesign Part 1: idle the moment the turn ends, before any clear; with background work still running, so; a
      // question still open to the person (Review Focus 4) keeps it asking until the answer.
      // Chat 1's verifier (1): once the next turn has started, its busy and its working stand: this tail's idle and waiting are skipped.
      // Chat 1's final check (4): the asks of a form the engine ran itself are closed now, with the turn's answer (detached).
      if (orphanForms.length > 0) void closeOrphanForms($).catch(() => undefined)
      // B1647: the result of a call that ran at a load first, so no report says that nothing runs, or that something may, before it
      // is known; not read in time, the chat says that it may (`backgroundNow`), and the next ping reads it.
      await readGapInTime($, true)
      // B1648: the list of agents is read here too; the next turn may begin while it is (its busy stands before its number does).
      const running = await backgroundNow($)
      if (turnNumber === turnAt.turn && !isInTurn && openForms === 0) await setReport($, 'idle', running)
      // B1645 (fix 6, chat 1's review 1): the turn's context as it stands at each use: a late host answer during this end may add the
      // record's message to another chat and its step (`takeTurnEnd`), and the clear below must see them.
      const contextNow = (ended: Record<string, unknown> | null): TurnContext => lastTurnOf({ answer: e.answer, asked, ended, step: at.step, since: turnAt })
      if (turnNumber === turnAt.turn) await say($, 'waiting', e.reason, contextNow(null).asked)
      const told: { ended: Record<string, unknown> | null; pulled: boolean; retry: EndedRetry | null; handover: Handover | null } = { ended: null, pulled: false, retry: null, handover: null }
      // B298: a turn that answered has ended: the board marks the instructions filed before it and still open as missed.
      // Clear after each step: a clear on its way is no turn, nor is the start after it.
      if (e.reason === 'answer' && !wasTold && since !== null) {
        // The review: the supervisor's chat asks the person nothing: no "For you" block of its goes to the board.
        const forYou = await isSupervisorNow($) ? '' : forYouTail(e.answer)
        // B300: a worker that holds nothing pulls with the same call, once per turn: when a step queued for it may be
        // taken now, the board puts its line ("work: B286 is yours; run work next") into the outbox once, and it is
        // typed here at once. All of it holds the turn's end 1.5 s at most; a board without a work store refuses, and
        // nothing changes for the chat (the board says so on its page). B317: an answer that ends with a "For you" block
        // hands its tail over in the same call (B417: the board reads the block); the board files the items the chat filed no ask for (Via: chat).
        // The review of Pause 2: while the person pauses (until running) a free worker takes nothing new.
        // B763: read through pauseNow: the turn's last batch may be long past.
        // T8.5 (the spec's mod change 5): a worker on the sequence tells every answered turn's end, also while it holds a
        // step, and pulls nothing: the board decides what it gets (its answer's `handover`).
        const pulls = !isOnSequence && await withinTime($, holdsNothing($)) === true && !isPaused(await pauseNow($))
        // 0.32.0, point 5: the word this turn ran on (8c), so the board ends THAT judge word, not the newest in flight.
        const fields = { action: 'turn-ended', since, ...(pulls ? { pull: true } : {}), ...(forYou !== '' ? { forYouText: forYou } : {}), ...(word !== null ? { word } : {}) }
        const call = await workLate($, fields, forYou !== '' ? ASKED_WAIT_MS : BOARD_WAIT_MS)
        if (call.read === null && call.late !== null && forYou !== '') void takeLateEnded($, call.late, await $.session.id())
        told.ended = call.read
        if (call.read !== null) {
          told.pulled = await tookEnded($, call.read)
          told.handover = parseHandover(call.read)
        }
        // Clear after each step: a board slow to answer (it checks a report then) is asked again later, with the same
        // request id, for the clear's decision; a board that refused is not.
        else if (!call.isRefused && call.request !== null) told.retry = { fields, request: call.request, late: call.late }
      }
      // 0.32.0, point 4: what this turn's end leaves for an envelope that comes with a later take (`contextForTake`: only while no
      // new prompt or turn came, and for the same step). The snapshot's asked and counts (chat 1's verifier of 0.31.1, 1 and 11).
      if (e.reason === 'answer') lastTurn = contextNow(told.ended)
      // 0.32.0, point 1: a word the prompt held whose report at the turn's start failed (the board's file unreadable then) is told now.
      const untold = untoldIds.filter(id => !reportedWords.has(id))
      if (untold.length > 0) void reportEntered($, untold).catch(() => null)
      // B1228 (X201): a line that waited for this turn's end: let go when the chat took its step in it, else its clear is tried
      // again first; before any envelope the board's answer brings (that answer may carry the clear after the step taken).
      // Lens 2 (1): a newer envelope in this answer means the board let go of the waiting one: it gives way, untyped.
      const newer = told.handover?.envelope ?? null
      if (heldLine !== null && newer !== null && newer.id !== heldLine.envelope.id) {
        const gone = heldLine
        heldLine = null
        await letHeldGo($, gone).catch(() => null)
      }
      // Chat 1's review (2): only at an answered turn's end, as every clear (never after the person's Esc or an error); the ping
      // types it alone later when no answered turn comes.
      if (heldLine !== null && e.reason === 'answer') await retryHeldLine($, contextNow(told.ended)).catch(err => tell($, `The waiting hand-over was not carried out: ${reason(err)}`))
      isEndingTurn = false
      // Clear after each step: a worker that reported is cleared or compacted now, the main chat and the partners
      // compacted at rest; the line the board put out for a free worker is typed in after that, unless a clear is
      // on its way (then the conversation after it takes it).
      // T8.5 (the spec's mod change 1): the board's answer carries `handover`: the mod decides no clear of its own; it
      // carries out the envelope, if any (change 2). Without it (an older board, "timers"): as 0.26.10.
      if (e.reason === 'answer' && told.handover !== null) {
        if (told.handover.envelope !== null) {
          const envelope = told.handover.envelope
          await carryEnvelope($, envelope, contextNow(told.ended)).catch(err => tell($, `The board's hand-over was not carried out: ${reason(err)}`))
        }
      } else if (e.reason === 'answer' && clearing === null) {
        const context = contextNow(told.ended)
        await whenTurnEnds($, { ...at, step: context.step, isReported, answer: e.answer, ended: told.ended, asked: context.asked, retry: told.retry, since: turnAt }).catch(err => tell($, `Not compacted after this task: ${reason(err)}`))
      }
      if (told.pulled) await takeFromBoard($)
    }
    // The turn may have switched a branch or made a folder: the pane follows, when it is open.
    await look($)
  }
}

/** The chat tool's call, as the model made it. */
async function chatToolCall($: EngineInterface, e: { agentId?: string }, input: Record<string, unknown>): Promise<{ result: string }> {
  const action = input.action
  if (action !== 'list' && e.agentId !== undefined) {
    return { result: "Only the chat's main conversation keeps its line in the list: nothing was changed." }
  }
  if (action === 'plan') {
    const text = typeof input.text === 'string' ? input.text : undefined
    const names = Array.isArray(input.names) ? input.names : undefined
    return { result: await setTask($, chat => withPlan(chat, { text, steps: numberOf(input.steps), names, minutes: numberOf(input.minutes), stepMinutes: numberOf(input.stepMinutes) })) }
  }
  if (action === 'step') {
    return { result: await setTask($, chat => withStep(chat, { step: numberOf(input.step), minutes: numberOf(input.minutes), stepMinutes: numberOf(input.stepMinutes) })) }
  }
  if (action === 'done') return { result: await setTask($, chat => ({ chat: withDone(chat) })) }
  if (action === 'join') {
    const name = typeof input.name === 'string' ? input.name.trim() : ''
    if (name === '') return { result: 'Give the chat a name in "name".' }
    // B1645 (fix 10): no name with a colon; nothing is written.
    if (!isNameOk(name)) return { result: NAME_COLON_WHY }
    const role: ChatRole = input.role === 'main' ? 'main' : 'worker'
    // The tool runs inside a turn: this session is working.
    const isWritten = await join($, name, role, 'working')

    return { result: `This chat ${isWritten ? 'is in' : 'joins'} the list as "${name}" (${role === 'main' ? 'the main chat' : 'a worker'})${isWritten ? '.' : ': its card is written in the background.'}` }
  }
  if (action === 'leave') {
    return { result: await leave($, typeof input.name === 'string' && input.name.trim() !== '' ? input.name.trim() : undefined) }
  }
  // Chat 1's review (12): the list the model asks for reads every card, the week-old ones too.
  const chats = await loadChats($, { all: true })

  return { result: chatsSummary(chats.rows, chats.now, chats.off, chats) + supervisorLine() }
}

/** The work tool's call, as the model made it: the board's answer and the call's follow-up (once: here or in a repeat that got the answer first). */
async function workToolCall($: EngineInterface, e: { agentId?: string }, input: Record<string, unknown>, got: WorkInFlight): Promise<{ result: string }> {
  const action = typeof input.action === 'string' ? input.action : ''
  if (action !== 'next' && action !== 'list' && e.agentId !== undefined) {
    return { result: "Only the chat's main conversation changes the work: nothing was changed." }
  }
  // Clear after each step: the log before a clear is the mod's own call, never the model's.
  const refused = workCallRefusal(action)
  if (refused !== null) return { result: refused }
  // B421: every field the chat gave goes on but the mod's own; the board leaves out one it does not know and says so once.
  const fields = workFieldsOf(input)
  // Chat 1's review (9): the call's follow-up (the card, the flags, the open instructions) runs on the board's answer, here or from a
  // background repeat that got it (bound to this turn for the per-turn flags).
  const turn = turnNumber
  const followUp = async (answer: WorkAnswer): Promise<string> => afterWorkAnswer($, action, input, answer, turn)
  const { answer, owns } = await workTool($, fields, async answer => { await followUp(answer) }, got)
  // Chat 1's final check (7): the hook's deadline fell with no answer in and registered this request for a call with the same fields: the
  // follow-up runs once, by whichever call got the answer first; the entry goes once the follow-up ran.
  let own = owns
  if (got.entry !== null) {
    own = own && !got.entry.settled
    got.entry.settled = true
  }
  try {
    if (!answer.ok) return { result: answer.text }
    return { result: own ? await followUp(answer) : plainText(answer) }
  } finally {
    if (got.entry !== null && got.key !== null && repeating.get(got.key) === got.entry) repeating.delete(got.key)
  }
}

/** Chat 1's final check (7): what the work tool answers when its deadline falls: the board's answer when it is in (the card follows), else NOT_KNOWN with the request kept for the same call again. */
function workLateText(got: WorkInFlight): string {
  if (got.answer !== null) {
    if (!got.answer.ok) return got.answer.text
    return `${plainText(got.answer)}\n(The card: ${PENDING_CARD}: the card is written in the background and not yet confirmed.)`
  }
  if (got.key !== null && got.request !== null && !repeating.has(got.key)) {
    got.entry = { request: got.request, settled: false }
    repeating.set(got.key, got.entry)
  }
  return `${NOT_KNOWN} The call goes on in the background and its result comes by itself (the card and the chat's own bookkeeping follow). Do not call again: run work next (or work list) to see whether it is there.`
}

/** The board's answer's text alone (its `text` field, else the body), when the call's follow-up ran elsewhere. */
function plainText(answer: WorkAnswer): string {
  try {
    const parsed: unknown = JSON.parse(answer.text)
    const text = typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as { text?: unknown }).text : undefined
    return typeof text === 'string' ? text : answer.text
  } catch {
    return answer.text
  }
}
/** Chat 1's verifier (2): the work tool's wall-clock bound: a board call may take WORK_CALL_MS; the budget's signal is the guard under a stall. */
const WORK_HOOK_MS = WORK_CALL_MS + SET_TASK_MS + SAY_MS

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'git',
      description: "Open the Git pane: this folder's folders and the git branch each is on",
    })
    await $.command.register({
      name: 'workers',
      description: "Open the Workers pane: the project's chats, who is working on what, and whose turn it is",
    })
    // 0.31.1 (F4): the rest under the hook's deadline (chat 1's verifier, 2: the clock read too): what is not done in time finishes detached.
    await withinHook($, sessionStarts($), () => undefined, next)

    return next(e)
  })

  on('prompt.submit', async ($, e, next) => {
    // B298: the person's words are filed on the worker board before the turn sees them, also while a turn runs (the app
    // holds them until then): nothing they say is lost. Beside the prompt, for the model only, its id and the person's
    // instructions still open (review: never in the system prompt, which stays the same words and stays cached).
    const context: string[] = []
    await begun($, next)
    // 2026-10-28: the app's note that a background task ended takes it off this chat's list of background work.
    if ((e.origin.kind as string) === 'task-notification') {
      noteTaskEnded(e.text)
      void keepCopy($)
    }
    if (e.command === undefined) {
      // Clear after each step: a prompt that comes in stops a clear that has not run yet; the first prompt after a clear
      // that no session start announced carries the start's words.
      promptCount += 1
      // 0.31.1 (F4): the words beside the prompt are built under the hook's deadline; past it the prompt goes on with what was ready
      // (the board's next answer brings the chat up to date) and the filing finishes detached. Chat 1's review (8): the one-shot words
      // (a cleared worker's start, the stop line, the asks of the last For you block, the open instructions) go in before the first
      // await, and nothing one-shot is used up once the hook is late (`late`): it stays for the next prompt.
      const late = { value: false }
      const taken: TakenWords = { start: [], asks: [], left: [], stop: null }
      await withinHook($, promptContext($, e, context, late, taken), () => { late.value = true }, next)
      // Chat 1's verifier (4): a `next` that throws once the hook is late (the engine ran the prompt on without it) took none of the
      // one-shot words with it: they go back for the next prompt.
      try {
        return await next(context.length === 0 ? e : { ...e, context: [...(e.context ?? []), ...context] })
      } catch (err) {
        if (late.value) putBackWords(taken)
        throw err
      } finally {
        void keepCopy($)
      }
    }

    return next(e)
  })

  // B1653 (F103 part 2): every way to compact (a typed /compact, the mod's own, the app's at its threshold) runs through this event:
  // while it runs the chat reads Compacting on the board and nothing is typed in. It hands back exactly what `next(e)` gives, changes
  // nothing on the way, and its own bookkeeping never stops or delays the compaction. A precompute and a helper's own do not count.
  on('session.compact', async ($, e, next) => {
    if (!isOwnCompaction(e)) return next(e)
    const token = (compactToken += 1)
    void compactBegins($, token).catch(() => undefined)
    try {
      return await next(e)
    } finally {
      try {
        compactEnds($, token)
      } catch {
        // only the board's status waits for the next tick
      }
    }
  })

  on('turn.start', async ($, e, next) => {
    // 0.31.1 (F4): a subagent's turn (inside the chat's own, or an async one after it) is none of the list's: it starts nothing here
    // (three judges at once piled their say('working') on the card chain, and set isInTurn after the chat's turn had ended).
    if (e.agentId !== undefined) return next(e)
    await begun($, next)
    // 0.38.1: a turn taken over ended unheard (one turn runs at a time): this one is the chat's next, its start like any.
    if (takenAt !== null) {
      isInTurn = false
      for (const id of [...openPopups.keys()]) closePopup($, id, 'its turn ended')
      if (orphanForms.length > 0) void closeOrphanForms($).catch(() => undefined)
    }
    leaveTaken()
    // Clear after each step: should the engine run the mod's /clear or /compact as a turn, it is no turn of the chat's.
    if (!isInTurn && COMMAND_TURN.test(e.text)) {
      isCommandTurn = true
      return next(e)
    }
    // B1653: the chat's next turn ends a compaction that still holds (one the app runs in this turn begins anew with its event).
    if (compacting !== null) compactEnds($, null)
    early.turn = true
    early.start = true
    await withinHook($, ownTurnStarts($, e), () => undefined, next)
    void keepCopy($)

    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    // 0.31.1 (F4): a subagent's turn ends inside the chat's own (or after it): the chat works on; no refresh, no git, no card.
    if (e.agentId !== undefined) {
      ownAgents.add(e.agentId)
      void noteAgents($)
      return next(e)
    }
    await begun($, next)
    // 0.38.1: the load waits for the turn's end and comes just before this event, so this copy hears the end of a turn it did not
    // see start: what the copy before kept of it is used as any turn's. Not sure (that copy kept none): told from the event alone.
    if (isTurnDoubted && !isInTurn && turnStartedAt === null && turnNumber === 0 && e.answer !== '') {
      turnStartedAt = Math.max(takenOverAt, clockSeen ?? 0) - e.durationMs
      isTurnEndTold = false
    }
    // B1645 (fix 6): the end of the record's turn, heard before anything newer and before the host's answer.
    // Chat 1's review (7): also while `decide` waits for its clock: until `goOnFrom` has read `early`, nothing is decided.
    if (!isDecided && !early.turn && !early.clear) early.end = true
    early.turn = true
    leaveTaken()
    // A popup ask still standing when the turn ends is withdrawn (popup.ts): no call of the turn waits any more.
    for (const id of [...openPopups.keys()]) closePopup($, id, 'its turn ended')
    const out = await next(e)
    // 0.31.1 (F4): what follows the turn's end (the report, the board's turn-ended, the envelope or the clear, the pane) under the
    // hook's deadline: past it, it finishes detached. The board's calls are free of the budget; this mod's own waits are not.
    await withinHook($, afterOwnTurn($, e).finally(() => keepCopy($)), () => undefined, next)
    return out
  })

  // 2026-10-28 (the person: "Yes, build it"): while the person pauses, a working chat is told at its next tool call, the
  // one place the pause reaches it mid-turn (the app's guard skips the classic after-tool-batch hook on a work login, so
  // the mod uses no classic hook). That call does not run: its refusal carries the pause's words, once per turn. The
  // chat's own tools (chat, work) always run, so it can write its checkpoint; a subagent's calls are left alone.
  // The same hook keeps the background shells and monitors this chat starts and stops, which the report of its turn's
  // end (idle, with background work or not) reads: a Stop hook's list is no source on a work login.
  on('tool.call', async ($, e, next) => {
    if (e.agentId !== undefined) return next(e)
    // B1653 (chat 1's condition 1): a tool call of the chat's own (the model's, `engine`) runs after any compaction ended: one whose end
    // was missed ends here. Never the mod's own calls (its hand jobs run beside a compaction, chat 1's review, 2).
    if (compacting !== null && endsCompaction(next.origin.plugin, e.agentId)) compactEnds($, null)
    // B1647: a call of the model's that may start background work stands in the record while its hook runs, from before any wait of
    // it (the board's pause answer may take a second): a copy that loads meanwhile never hears it end, and reads its result from the
    // rows. It stands there until its task is noted, so no record holds neither of the two; a call refused below leaves it too.
    const own = next.origin.plugin === 'engine' && mayStartBackground(e.tool) ? e.tool_use_id : ''
    if (own !== '') {
      letGapCallGo(own)
      runningCalls.add(own)
      void keepCopy($)
    }
    let popup: ReturnType<typeof watchPopup> | null = null
    let isNoting = false
    try {
      await begun($, next)
      if ((takenAt !== null || isTurnDoubted) && next.origin.plugin === 'engine') ownSign($)
      if (e.tool !== TOOL && e.tool !== WORK && isInTurn && myself !== null) {
        // B769: the person's stop or remove for this worker comes first, once per ask.
        if (stopAsked !== null && !stopGiven.has(`batch:${stopAsked.id}`)) {
          stopGiven.add(`batch:${stopAsked.id}`)
          return { deny: [stopLine(stopAsked), `(This ${e.tool} call did not run, so that you read this first: run it again only to commit your work.)`].join('\n') }
        }
        // 0.31.1 (F4): the pause read under the hook's deadline (its own wait); past it the call runs.
        const given = await withinHook($, pauseLines($, 'batch'), () => NO_PAUSE_LINES, next)
        const lines = given.commit()
        if (lines.length > 0) {
          return { deny: [...lines, `(This ${e.tool} call did not run, so that you read this first: run it again only to commit your work.)`].join('\n') }
        }
      }
      // A popup that waits for the person shows on the board (popup.ts): the chat's own calls only.
      // The call's arguments stand beside its tool and id (`e.command` for Bash): the call is its own input.
      // 0.31.1 (F4): the call beneath (`next`) is free of the hook's budget while in flight; what this hook does around it is a timer
      // and a note, no wait of its own.
      popup = isInTurn ? watchPopup($, { tool: e.tool, tool_use_id: e.tool_use_id, input: e }) : null
      const out = await next(e)
    // Chat 1's check of 0.31.2 (1): the question form the engine ran itself (its own hook went late on the budget): its asks are closed
    // with this real result, and the chat is busy again.
    if (e.tool === 'AskUserQuestion' && e.agentId === undefined && orphanForms.length > 0) closeOrphans($, out)
      // Chat 1's review (3): no clock op after `next` (a main stall counts it on every parallel call's budget); a Monitor's time is read
      // detached, the rest noted without one.
      if (e.tool === 'Monitor') {
        isNoting = true
        void $.clock.now().then(now => noteBackground(e as never, out, now), () => noteBackground(e as never, out, null)).finally(() => {
          runningCalls.delete(own)
          return keepCopy($)
        })
      } else noteBackground(e as never, out, null)
      return out
    } finally {
      if (!isNoting) runningCalls.delete(own)
      if (popup !== null) void popup.stop().catch(() => undefined)
      callSeen()
      // 0.38.1: what the call changed (the background list, the turn's report of its step) is kept for a load right after it.
      void keepCopy($)
    }
  })

  // A question to the person holds the turn: the list says whose move it is.
  // B299: each question is filed on the worker board as an ask of kind decide (the app's form: answered in the chat
  // only), under the step the card names when the board takes it there, so the board shows it too; once the form is
  // answered, or closed without an answer, the board is told.
  on('tool.call', { tool: 'AskUserQuestion' }, async ($, e, next) => {
    if (e.agentId !== undefined) return next(e)
    await begun($, next)
    // Redesign Part 1: asking until the person answers (or closes the form); then busy again, or idle when the turn ended.
    openForms += 1
    // 0.31.1 (F4): the filing under the hook's deadline (a board call is free, its own wait is not); past it the form opens while the filing
    // goes on (chat 1's review, 6: into an array the hook owns, so every ask filed, late ones too, is closed after the answer). Chat 1's
    // verifier (2): the asking report and say under the same deadline (their clock op and chain wait counted before it).
    const filed: FiledForm[] = []
    openFiled.add(filed)
    const filing = fileForm($, e, filed)
    void filing.then(() => keepCopy($)).catch(() => undefined)
    // Chat 1's check of 0.31.2 (1): only the engine's expiry means the engine ran the form itself; the mod's own 5 s bound and the
    // person's interrupt go through afterForm as before (withdraw when closed, busy).
    let wentLate = false
    await withinHook($, Promise.all([askingSaid($), filing]), () => { wentLate = (next.budget?.remainingMs ?? 1) <= 0 }, next)
    let result: unknown
    let isAnswered = false
    let isThrown = false
    try {
      const out = await next(e)
      result = out
      isAnswered = true
      return out
    } catch (err) {
      isThrown = true
      throw err
    } finally {
      openForms -= 1
      // Chat 1's final check (4): a `next` that throws once the hook went late means the engine opened the form itself and the person
      // is reading it: the asks stay open (closed at the turn's end with the answer in the chat), the report stays asking.
      if (isThrown && wentLate) orphanForms.push({ filing, filed })
      // Chat 1's verifier (2, 15): the bookkeeping after the answer (the report, the say, the asks closed) runs detached: the tool's
      // result needs none of it, and under a main stall its clock op would count toward the budget.
      else void afterForm($, { filed, filing, result, isAnswered }).catch(() => undefined)
    }
  })

  // A message this chat's model sends another chat while it has a task: the card then says it waits for that chat.
  // B301: no message ends a task, whatever its words; a step ends with `work report` (below).
  on('session.send', async ($, e, next) => {
    const sent = await next(e)
    try {
      if (sent.isDelivered && e.origin.kind === 'model' && e.agentId === undefined && !(await isOwnAgent($, e.to))) hasAsked = true
      void keepCopy($)
    } catch {
      // the message went out
    }

    return sent
  })

  on('session.end', async ($, e, next) => {
    await begun($, next)
    const wasTaken = takenAt !== null
    isInTurn = false
    leaveTaken()
    if (e.reason === 'clear') {
      // B1737: a turn or a question taken over whose end no copy heard (it ended between two copies) is over at a /clear: the chat
      // says idle now. Its ask stays until the next turn's end, as before: closed here, the mod would forget it while its call to
      // the board never went out (the chat has no name there until its card has moved).
      if (wasTaken) void reportNow($).catch(() => undefined)
      // 8c: the conversation after a /clear runs none of the words still queued, and its first turn is no word's.
      turnWords = wordsCleared(turnWords)
      void keepTypedWords($)
      // F (0.30.0): the conversation after a /clear has started no background work: the count starts at 0 again (a shell of the old
      // one may run on, and its note come into the new one: 2 of 723 notes did; it is no work of this conversation's). 0.38.1: for
      // the next copy too, so a load after the clear brings nothing of the old conversation back. B1648: but for a helper that runs.
      clearBackground()
      // B1647: nor does the result of a call made before it count.
      runningCalls.clear()
      gapCalls.clear()
      // B1648: before the host's answer its record may still name a helper whose end was heard.
      if (isDecided) endsHeard.clear()
      callsUntil = null
      unsureUntil = null
      early.clear = true
    } else {
      watch?.cancel()
      watch = null
      chatWatch?.cancel()
      chatWatch = null
    }
    // Chat 1's final check (1): the end's own work (its clock reads, its card write) under the race too.
    void keepCopy($)
    await withinHook($, sessionEnds($, e.reason === 'clear' ? e.sessionId : null), () => undefined, next)

    return next(e)
  })

  // Clear after each step: the mod's /clear runs once the chat is idle; a prompt or turn that came in since it was
  // decided stops it, and the chat is left as it is (its new work has started).
  on('command.run', { command: 'clear' }, async ($, e, next) => {
    await begun($, next)
    // B1653: a /clear ends a compaction that still holds.
    if (compacting !== null) compactEnds($, null)
    // The person's own /clear, or another plugin's, runs as it is.
    if (e.origin.kind !== 'plugin' || e.origin.name !== PLUGIN) return clearThenPrepare($, next(e), next)
    // This mod's: B944, it runs the clear still on its way, whatever the order of its queue (`clearRun`), while that
    // clear's session is this one and nothing came in since it was decided.
    // The lazy clear (D2): the clear on its way is read after the session's id: a clear dropped meanwhile (its line typed at
    // CLEAR_NET_MS) is no clear on its way any more, so this late /clear finds nothing to run.
    const session = await $.session.id()
    const wasEmpty = queuedClears.length === 0
    const decided = clearing
    const run = clearRun(queuedClears, decided, { session, isInTurn, prompts: promptCount, turn: turnNumber })
    queuedClears.splice(0, queuedClears.length, ...run.left)
    if (run.verdict === 'run') return ranClear($, decided, clearThenPrepare($, next(e), next), decided?.ticket ?? null)
    if (run.verdict === 'late') {
      await dropClear($, 'a new prompt came in before the clear ran')
      return { text: 'Not cleared: a new prompt came in before the clear ran.' }
    }
    // Its session was cleared already: the move after that clear is the tick's (`settleClear`).
    if (run.verdict === 'moved') return { text: 'Not cleared: this chat was cleared already; this /clear of the Workers mod was let go.' }
    // Queued before the mod was loaded anew: its card's fresh mark, and nothing came in since.
    // Chat 1's check of 0.31.2 (4): its clock read under the race too; late, the clear is let go as without a mark.
    const marked = wasEmpty && decided === null ? await withinHook($, pendingMark($), () => null, next) : null
    if (marked !== null) {
      clearing = marked
      // B944 (0.30.0): the clear an earlier process of this chat queued (a reload, a new process) and kept in the mod's store:
      // its envelope comes back with it, so its line follows in the fresh conversation and the envelope is settled.
      // The round-2 review: only the very clear the card's mark stands for (its session, its time, its step), never an older
      // record of the same session, whose envelope's line would go into the fresh conversation.
      const kept = await pendingClearKept($)
      // The lazy clear (D9): its line went without the clear already: this /clear would clear the task's conversation.
      if (kept !== null && kept.lineTyped) {
        clearing = null
        void forgetClear($, kept.ticket, kept.from)
        return { text: 'Not cleared: its line went without the clear; this /clear of the Workers mod was let go.' }
      }
      if (kept !== null && kept.from === marked.from && kept.at === marked.at && kept.step === marked.step) {
        clearing = { ...marked, ticket: KEPT_TICKET, kept: kept.ticket }
        if (kept.envelope !== null) handing = { envelope: kept.envelope, outcome: { ...NO_OUTCOME, ...(kept.outcome ?? {}) }, ticket: KEPT_TICKET }
      }
      return ranClear($, clearing, clearThenPrepare($, next(e), next), clearing?.ticket ?? null)
    }
    return { text: 'Not cleared: this /clear of the Workers mod was let go before it ran.' }
  })

  on('command.run', { command: 'git' }, async $ => {
    const view = await load($, true)
    const listed = view.error === null ? summary(view.rows) : `This folder could not be read (${view.error}).`

    return { text: `${listed}\n${await openPane($)}` }
  })

  on('command.run', { command: 'workers' }, async $ => ({ text: `${await chatLines($)}\n${await openWorkers($)}` }))

  on('tool.call', { tool: TOOL }, async ($, e, next) => {
    const input = e as unknown as Record<string, unknown>
    // Chat 1's verifier (2): under the deadline and the dispatch's signal (the card chain and the clock ops are own time): past it a card
    // change is said pending and finishes on its own; a list is read in the background.
    const isList = input.action !== 'plan' && input.action !== 'step' && input.action !== 'done' && input.action !== 'join' && input.action !== 'leave'
    return withinHook($, chatToolCall($, e, input), () => ({ result: isList ? 'The list could not be read in time: ask again.' : `${PENDING_CARD}: the card is written in the background and not yet confirmed.` }), next)
  })

  // B297: the work tool: each call goes to the worker board as this chat; take and step keep the card as the chat tool does.
  on('tool.call', { tool: WORK }, async ($, e, next) => {
    const input = e as unknown as Record<string, unknown>
    // Chat 1's verifier (2): under the dispatch's signal and a wall-clock bound past the board call's own: past either the call goes on
    // detached (its follow-up with it) and the model is told to look.
    const got: WorkInFlight = { key: null, request: null, answer: null, entry: null }
    return withinHook($, workToolCall($, e, input, got), () => ({ result: workLateText(got) }), next, WORK_HOOK_MS)
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const view = await read($, viewAtom)
    const expanded = await read($, expandedAtom)
    const { Box, Button, Text } = $.ui.resolve(e)

    /** A folder in git: one line with its branch; pressed, its local branches under it. */
    const inGit = (row: FolderRow, branch: string) => {
      const isShown = expanded.includes(row.id)

      return (
        <Box key={`row:${row.id}`} flexDirection="column">
          <Button
            key={`folder:${row.id}`}
            plain
            onPress={() => pressRow($, row.id)}
          >
            {`${isShown ? '▾' : '▸'} `}
            <Text bold>{row.name}</Text>
            {` · ${branch}`}
          </Button>
          {isShown && (
            <Box flexDirection="column" marginLeft={4}>
              {(row.branches ?? []).map(name => (
                <Text dimColor={name !== branch}>{`${name === branch ? '●' : '○'} ${name}`}</Text>
              ))}
              {row.branches === null && <Text dimColor>Reading its branches…</Text>}
              {row.branches?.length === 0 && <Text dimColor>No local branches.</Text>}
            </Box>
          )}
        </Box>
      )
    }

    const folders = view.error !== null ? (
      <Box flexDirection="column">
        <Text>This folder could not be read.</Text>
        <Text dimColor>{view.error}</Text>
      </Box>
    ) : view.rows.length === 0 ? <Text dimColor>This folder holds no folders.</Text> : (
      <Box flexDirection="column">
        {view.rows.map(row => (row.branch === null ? (
          <Box key={`row:${row.id}`} marginLeft={2}>
            <Text>
              {row.name}
              <Text dimColor> · no git</Text>
            </Text>
          </Box>
        ) : inGit(row, row.branch)))}
      </Box>
    )

    return folders
  })

  on('ui.render', { component: 'Pane', requestId: WORKERS }, async ($, e) => {
    const chats = await read($, chatsAtom)
    const { Box, Text } = $.ui.resolve(e)
    if (chats.rows.length === 0) return <Text dimColor>No chat is in the list yet.</Text>

    // One line per chat, the one that waits for the person standing out.
    return (
      <Box flexDirection="column">
        {chats.rows.map(chat => {
          const { mark, text, isBold, notReached } = lineOf(chat, chats.rows, chats.now, chats.off, chats)
          // B570: the chat's Workers mod, and when the board has it restarted onto a newer one.
          const mod = modNote(chat, chats.rows, chats.now)

          return (
            <Text key={`chat:${chat.id}`}>
              {`${mark} `}
              <Text bold={chat.id === chats.me}>{chat.name}</Text>
              {'  '}
              <Text bold={isBold}>{text}</Text>
              {notReached ? <Text dimColor>{'  (board not reached)'}</Text> : null}
              {mod === null ? null : <Text dimColor>{`  ${mod}`}</Text>}
            </Text>
          )
        })}
      </Box>
    )
  })
}
