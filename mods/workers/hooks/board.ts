// The worker board's bridge, as far as it is plain data: where the board is, and what it hands this chat to type.
// The board is a page on this machine where the person answers the chats' requests; what they answer there is typed
// into the chat it is for, as their own words. A chat only takes: nothing can be sent through the bridge.

import type { BoardHeld, BoardRole, BoardStatus } from '../types'

/** The file the board writes in the project's folder while it runs: where it is, and the key for taking. */
export const BOARD_FILE = '.claude/board.json'
/** Where the board hands out what waits for a chat, and where it is told what was typed. */
export const TAKE_PATH = '/api/bridge/take'
export const TYPED_PATH = '/api/bridge/typed'
/**
 * Redesign Part 1 (2026-10-24): where the mod tells the board this chat's turn state the moment it changes; every take
 * (the 5-second ping) carries the same report.
 */
export const REPORT_PATH = '/api/bridge/report'
/**
 * Redesign Part 1: this chat's turn state: a turn runs (`busy`), it ended (`idle`, with `background` while background
 * work it started still runs), or a question to the person is open (`asking`); `since` when it became so. The review
 * of chat-reports: `ended` once, when its session ends (not a /clear): the board shows it not running at once.
 * B1648: `agents` stands beside background work alone: true while a helper (a subagent or a workflow, which still changes files) is
 * among it, false when only commands and monitors run, left out when that is not known. While the person pauses, the board waits
 * for a helper and for what may be one, never for a command alone. What failing would look like: "safe to restart" while a helper
 * works, or a pause that waits for hours for a chat that has only a command.
 */
export type TurnReport = { state: 'busy' | 'idle' | 'asking' | 'ended'; since: number; background: boolean; agents?: boolean; unsure?: true }
/**
 * B1648: what still runs after the turn, as a report says it. B1640 (remark 2): `unsure`, the background is only a guess (after a load
 * this copy could not tell what runs: register.tsx `backgroundNow`), no task it knows of. The board then does not count it as work once
 * the chat's process has ended (src/chatReport.mjs `asleepLane`). What failing would look like: a finished idle chat woken with "go on
 * from where you were" after the app crashed while its mod was unsure.
 */
export type Running = Pick<TurnReport, 'background' | 'agents' | 'unsure'>
/** B1648: the report of a state: what still runs counts for idle only, and `agents` and `unsure` beside background work only. */
export function reportOf(state: TurnReport['state'], since: number, running: Running): TurnReport {
  const background = state === 'idle' && running.background
  return { state, since, background, ...(background && running.agents !== undefined ? { agents: running.agents } : {}), ...(background && running.unsure === true ? { unsure: true } : {}) }
}

/**
 * 8c (0.30.0; .claude/plans/2026-11-02-wait-line-turn-code-check.md, the lead's decision): the board's wait line guessed a
 * word's turn from busy and idle reports and got it wrong: Q587's answer (word 75bc2b9b to Worker 5) read "is on it · since
 * 16:26" for a word answered in an earlier turn (16:18-16:2x), since a busy report's `since` is no turn start (an ask that
 * opens and closes moves it) and one word runs per turn, in order. The mod KNOWS which word it typed and which turn ran on it,
 * so every report says it: `word`, the outbox id of the word the current turn runs on (busy, asking) or the last turn ran on
 * (idle), null for a turn that was no word's (a line the person typed, a hand's message, the first after /clear); `turn`, that
 * turn's own start, which an ask leaves as it is. `typed` are the words of ours on their way, in outbox order: added before
 * the submit (`wordTyping`), marked entered when it resolved with no drop and taken out when it did not (`wordSettled`).
 */
export type TurnWords = { typed: TypedWord[]; word: string | null; turn: number | null }
/** 8c: a word of ours typed into the chat: the outbox id, the text exactly as submitted, and whether the submit said it entered. */
export type TypedWord = { id: string; text: string; isEntered: boolean; isEnvelope?: boolean; run?: string; at?: number }
export const NO_TURN_WORDS: Readonly<TurnWords> = Object.freeze({ typed: [], word: null, turn: null })
/** 8c: the most words kept on their way; the oldest goes first (a word whose turn never came, its prompt held by the app). */
export const TYPED_MOST = 20

const sameWords = (a: unknown, b: unknown): boolean => String(a ?? '').replace(/\s+/g, ' ').trim() === String(b ?? '').replace(/\s+/g, ' ').trim()

/** 8c: a word of ours about to be submitted (a take's message or an envelope's line), after those before it: outbox order. */
export function wordTyping(words: TurnWords, id: string, text: string, isEnvelope = false, stamp: { run?: string; at?: number } = {}): TurnWords {
  if (words.typed.some(one => one.id === id)) return words
  // Chat 1's verifier 2 (finding 8): the process run that typed it and when, so a word restored from the store is known as another process's.
  return { ...words, typed: [...words.typed, { id, text, isEntered: false, ...(isEnvelope ? { isEnvelope: true } : {}), ...(typeof stamp.run === 'string' ? { run: stamp.run } : {}), ...(Number.isFinite(stamp.at) ? { at: stamp.at } : {}) }].slice(-TYPED_MOST) }
}

/**
 * Chat 1's verifier 2 (finding 8): at a new process's FIRST own turn, the words restored from the store that another process typed
 * (`run` not this one's), not entered, and not in this prompt go: the app's queue is first in, first out, so a queue that survived
 * runs before anything typed afresh; what the first prompt does not hold never ran (the app's queue was lost with the process) and
 * would else stay queued for ever and take the next same-text word's credit.
 */
export function restoredDropped(words: TurnWords, text: string, run: string): TurnWords {
  const inPrompt = new Set(wordsIn(words, text))
  // A restored word with a fresh twin (the same text typed by this process) gave way to it: the fresh one is the one that ran.
  const fresh = new Set(words.typed.filter(one => one.run === run).map(one => normal(one.text)))
  return { ...words, typed: words.typed.filter(one => one.run === run || one.isEntered || (inPrompt.has(one.id) && !fresh.has(normal(one.text)))) }
}

/** 0.32.0: the take words (not an envelope's line, whose outcome is its own) among `ids`, as `wordsIn` names them. */
export const takeWordsOf = (words: TurnWords, ids: string[]): string[] => ids.filter(id => words.typed.find(one => one.id === id)?.isEnvelope !== true)

/** 8c: the submit of a word resolved: entered (no drop) it stays until its turn starts; dropped or refused it never runs. */
export function wordSettled(words: TurnWords, id: string, isEntered: boolean): TurnWords {
  if (!words.typed.some(one => one.id === id)) return words
  return { ...words, typed: isEntered ? words.typed.map(one => (one.id === id ? { ...one, isEntered: true } : one)) : words.typed.filter(one => one.id !== id) }
}

/**
 * 8c: a turn of the chat's own began at `now` with the prompt `text` (turn.start, the main loop, not the mod's /clear or
 * /compact, never an ask closing: asking → busy within a turn is no start). Its word is the one of ours whose text it runs
 * (the app may resolve our submit before or after the turn's start: the text decides, not the order); none: a turn that was
 * no word's, `word` null, also when a word of ours entered but the text differs (the review of 0.30.0: guessing the queue's
 * head would give a word to a turn the person's line or a task notification started; the board's bound rule handles null).
 * `turn` is `now` either way. The word taken, and any that entered before it (their turns are past), leave the queue.
 */
export function turnBegan(words: TurnWords, text: string, now: number): TurnWords {
  // 0.31.0, Task 6: the app may merge several queued prompts of ours into one turn's prompt: every word whose text the
  // prompt holds entered with it; the turn is named by the first of them in outbox order. 0.32.0: of two open words with the SAME
  // text (a repeated "work next" line) the oldest entered (the stretch is one of theirs: no guess which, so the oldest, in outbox
  // order, as the app queues them); a clash of different texts (one inside another) names none, and both stay on their way.
  const inPrompt = new Set(wordsIn(words, text))
  const at = words.typed.findIndex(one => inPrompt.has(one.id))
  if (at < 0) return { typed: words.typed, word: null, turn: now }
  return { typed: words.typed.filter((one, i) => !inPrompt.has(one.id) && (i > at || !one.isEntered)), word: words.typed[at].id, turn: now }
}

/** Whitespace-normalised, as `sameWords` compares. */
const normal = (value: unknown): string => String(value ?? '').replace(/\s+/g, ' ').trim()

/**
 * 0.31.0, Task 6 (the Advisor's case of 2026-11-04: 09:31:48, 10:06:48, 11:19:40): the app queues each word the mod submits
 * while its chat is busy, and after the turn dequeues them all at once MERGED into one user message; only the last submit
 * resolves, the earlier ones never resolve or reject. The ids of the words of ours on their way whose text the turn's prompt
 * holds (whitespace-normalised: the exact text, or one part of a merged prompt), in outbox order; none for a prompt that holds
 * none of them (the person's own line). The whole-branch review: the "one part of a longer prompt" reading is for a word whose
 * normalised text is MERGED_MIN_CHARS or longer; a shorter text counts only as the whole prompt, so a short word that happens to
 * stand inside the person's own line is never counted entered.
 */
export function wordsIn(words: TurnWords, text: string): string[] {
  const hits = hitsIn(words, text)
  const entered = new Set(hits.filter(one => !one.clashes).map(one => one.id))
  // Twins (the same text): as many of the oldest as the prompt holds copies of the text (the verifier: a prompt that merged two identical
  // lines enters both), when no hit of another text overlaps them; round 4: reported entered too (a twin the previous process typed has
  // no submit of its own to report it), as `turnBegan` takes them.
  const groups = new Map<string, WordHit[]>()
  for (const hit of hits.filter(one => one.clashes)) groups.set(hit.text, [...(groups.get(hit.text) ?? []), hit])
  for (const [own, same] of groups) {
    if (same.length < 2 || hits.some(other => other.clashes && other.text !== own && same.some(hit => overlaps(hit, other)))) continue
    // Chat 1's verifier: a copy that stands inside a longer hit of another text (the envelope's line) is that hit's, not a twin's.
    for (const hit of same.slice(0, occurrencesOutside(normal(text), own, hits.filter(other => other.text !== own && other.len > own.length && !other.clashes)))) entered.add(hit.id)
  }
  return words.typed.filter(one => entered.has(one.id)).map(one => one.id)
}

/** 0.32.0: a word found in the prompt: where (`at`, its normalised length `len`), and whether another open word's hit overlaps it. */
type WordHit = { id: string; at: number; len: number; text: string; clashes: boolean }

/**
 * 0.32.0 (chat 1's review): a word counts only with its WHOLE text in the prompt; a long one (over LONG_WORD_CHARS) by its first
 * LONG_WORD_CHARS and its last LONG_WORD_TAIL characters both in it, the tail after the head (searched from where it can start, so a
 * word of 201 to 279 characters matches too). Where one stretch of the prompt matches two open words (the same opening: two "work
 * next" lines; a word inside another's text), the hits overlap and both are marked `clashes`: neither is reported, never a guess;
 * `turnBegan` names the oldest of identical texts all the same (two identical words would else stay queued for ever).
 */
function hitsIn(words: TurnWords, text: string): WordHit[] {
  const prompt = normal(text)
  if (prompt === '') return []
  const hits = words.typed.map(one => {
    const own = normal(one.text)
    if (own === '') return null
    if (sameWords(one.text, text)) return { id: one.id, at: 0, len: own.length, text: own, clashes: false }
    if (own.length < MERGED_MIN_CHARS) return null
    if (own.length <= LONG_WORD_CHARS) {
      const at = prompt.indexOf(own)
      return at < 0 ? null : { id: one.id, at, len: own.length, text: own, clashes: false }
    }
    const at = prompt.indexOf(own.slice(0, LONG_WORD_CHARS))
    if (at < 0) return null
    const tailAt = prompt.indexOf(own.slice(-LONG_WORD_TAIL), at + Math.max(0, Math.min(LONG_WORD_CHARS, own.length - LONG_WORD_TAIL)))
    return tailAt < 0 ? null : { id: one.id, at, len: tailAt + LONG_WORD_TAIL - at, text: own, clashes: false }
  }).filter((one): one is WordHit => one !== null)
  // Chat 1's verifier 2 (finding 8): a hit that IS the whole prompt wins over a head-and-tail hit of another word on the same stretch (a
  // stale long word whose head and tail match this prompt's: its own text is not in it). Twins of the whole prompt stay twins.
  const whole = hits.filter(hit => hit.at === 0 && hit.len === prompt.length && hit.text === prompt)
  const trimmed = whole.length === 0 ? hits : hits.filter(hit => hit.text === prompt || !whole.some(other => overlaps(hit, other)))
  // The verifier of 0.32.0: a hit wholly inside a LONGER hit whose text occurs nowhere else in the prompt gives way to it (a take word
  // "work: B13 is yours; run work next" inside the envelope's line that carries it: the envelope's turn is the envelope's); a hit that
  // is the whole prompt always wins.
  // Round 4: an inner hit whose text stands outside the longer hit too is placed THERE (the envelope first, the take word after it:
  // both enter), so it overlaps the longer hit no more.
  const inside = (hit: WordHit, outer: WordHit): boolean => outer !== hit && outer.len > hit.len && outer.at <= hit.at && hit.at + hit.len <= outer.at + outer.len
  const kept = trimmed.map(hit => {
    const outer = trimmed.find(other => inside(hit, other))
    if (outer === undefined) return hit
    const at = outsideAt(prompt, hit.text, outer)
    return at < 0 ? null : { ...hit, at, len: hit.text.length }
  }).filter((one): one is WordHit => one !== null)
  return kept.map(one => ({ ...one, clashes: kept.some(other => other !== one && overlaps(one, other)) }))
}

const overlaps = (a: WordHit, b: WordHit): boolean => a.at < b.at + b.len && b.at < a.at + a.len
/** Where `text` stands in `prompt` outside the stretch of `outer`, -1 for nowhere. */
function outsideAt(prompt: string, text: string, outer: WordHit): number {
  for (let at = prompt.indexOf(text); at >= 0; at = prompt.indexOf(text, at + 1)) if (at + text.length <= outer.at || at >= outer.at + outer.len) return at
  return -1
}
/**
 * How many times `text` stands in `prompt`, without overlap and outside every stretch of `outers`; a long text (over LONG_WORD_CHARS)
 * the way `hitsIn` finds it, by its head with its tail after it (chat 1's verifier 2, finding 14: merged long twins whose middle the
 * app re-wrapped would else count zero).
 */
function occurrencesOutside(prompt: string, text: string, outers: readonly WordHit[]): number {
  let count = 0
  const isOutside = (at: number, len: number) => !outers.some(outer => at >= outer.at && at + len <= outer.at + outer.len)
  if (text.length <= LONG_WORD_CHARS) {
    for (let at = prompt.indexOf(text); at >= 0; at = prompt.indexOf(text, at + text.length)) if (isOutside(at, text.length)) count += 1
    return count
  }
  const head = text.slice(0, LONG_WORD_CHARS)
  const tail = text.slice(-LONG_WORD_TAIL)
  for (let at = prompt.indexOf(head); at >= 0; at = prompt.indexOf(head, at + 1)) {
    const tailAt = prompt.indexOf(tail, at + Math.max(0, Math.min(LONG_WORD_CHARS, text.length - LONG_WORD_TAIL)))
    if (tailAt < 0) break
    if (isOutside(at, tailAt + LONG_WORD_TAIL - at)) count += 1
    at = tailAt + LONG_WORD_TAIL - 1
  }
  return count
}

/** 0.32.0: a word longer than this is matched by its head and its tail (the app may re-wrap the middle of a merged prompt). */
export const LONG_WORD_CHARS = 200
/** 0.32.0: how much of a long word's end must be in the prompt too. */
export const LONG_WORD_TAIL = 80

/** Task 6, the whole-branch review: the shortest normalised word text that counts as one part of a longer merged prompt. */
export const MERGED_MIN_CHARS = 24

/**
 * 0.32.0, point 4 of the release: what a turn's end left for an envelope that comes with a LATER take (the board may answer the
 * turn's end at once and hand the envelope out at the next take): the turn's answer, whether it asked, the board's answer to its
 * end, the step it reported, and the prompt and turn counts of that moment. `contextForTake` gives it to the envelope only while
 * no new prompt or turn came since (`now` the counts at the take) and the envelope's clear names the same step (or no step at all);
 * else null, and the take's empty context stands as before.
 */
export type TurnContext = { answer: string; asked: boolean; ended: Record<string, unknown> | null; step: string | null; since: { prompts: number; turn: number } }
export function contextForTake(last: TurnContext | null, envelope: { clear: { step: string | null } | null; restart: boolean } | null, now: { prompts: number; turn: number }): TurnContext | null {
  if (last === null || envelope === null) return null
  if (last.since.prompts !== now.prompts || last.since.turn !== now.turn) return null
  if (envelope.clear !== null && envelope.clear.step !== last.step) return null
  return last
}

/** 8c: a /clear: the new conversation runs no word of the old one's queue, and no turn has run on a word in it yet. */
export function wordsCleared(words: TurnWords): TurnWords {
  return { typed: [], word: null, turn: words.turn }
}

/** 8c: the report the board is told (take and report route alike): the state as it stands, its order, the word and the turn. */
export function reportBody(report: TurnReport, words: TurnWords, run: number, seq: number, compacting: Compacting | null = null): TurnReport & { run: number; seq: number; word: string | null; turn: number | null; compacting?: number } {
  // B1653: beside the state (idle or busy as before), the time a compaction of the chat began, while one runs (`reportedCompacting`).
  const began = reportedCompacting(compacting)
  return { ...report, run, seq, word: words.word, turn: words.turn, ...(began === null ? {} : { compacting: began }) }
}

/**
 * B1653 (F103 part 2): a compaction of this chat's own conversation that holds what the mod types in. `at` when it began (its
 * `session.compact` event, `started` true) or when the mod queued its own /compact (`started` false: no event yet).
 */
export type Compacting = { at: number; started: boolean }
/** B1653: a compaction ends after this at the latest (above the longest measured, 344 s on 2026-11-30); the board reads the same. */
export const COMPACT_MOST_MS = 10 * 60_000
/** B1653: the mod's own /compact that has not begun this long after it was queued holds nothing more. */
export const COMPACT_START_MS = 2 * 60_000

/** B1653: which compactions count: never a `precompute` (it changes nothing yet), never a helper's own (an `agentId`). PURE. */
export function isOwnCompaction(e: { trigger: string; agentId?: string }): boolean {
  return e.trigger !== 'precompute' && e.agentId === undefined
}

/**
 * B1653 (chat 1's condition 1 and review 2): whether a tool call ends a compaction whose end was missed: only a call of the chat's own
 * model (`origin` the hook's `next.origin.plugin`, 'engine'), never one of a helper (`agentId`) or of a mod (the board's hand jobs
 * run beside a compaction). PURE.
 */
export function endsCompaction(origin: string, agentId?: string): boolean {
  return origin === 'engine' && agentId === undefined
}

/** B1653: the compaction that still holds at `now`, or null once it is past its limit (2 min unbegun, 10 min begun). PURE. */
export function compactingNow(compacting: Compacting | null, now: number): Compacting | null {
  if (compacting === null) return null
  return now - compacting.at > (compacting.started ? COMPACT_MOST_MS : COMPACT_START_MS) ? null : compacting
}

/** B1653: the time the board is told, only for a compaction that has begun (a queued /compact is no compaction yet). PURE. */
export function reportedCompacting(compacting: Compacting | null): number | null {
  return compacting !== null && compacting.started ? compacting.at : null
}

/**
 * B1653: the one test of whether the mod types anything into this chat now (words, a hand-over's line, a /clear): never while a
 * clear is on its way (`isClearing`) or a compaction holds (`compacting`, as `compactingNow` leaves it). The reason, or null. PURE.
 */
export function typingHeld(f: { isClearing: boolean; compacting: Compacting | null }): 'a clear is on its way' | 'it compacts' | null {
  if (f.isClearing) return 'a clear is on its way'
  return f.compacting !== null ? 'it compacts' : null
}
/**
 * 2026-10-28 (the person: "'which chat you' are by session id even seems more robust"): where the mod asks the board, with
 * this session's id, which chat it is: the name the board shows it under, its role and the session its card is filed under.
 */
export const WHOAMI_PATH = '/api/bridge/whoami'
/** B297: where the work tool's calls go: the board's work store. */
export const WORK_PATH = '/api/bridge/work'
/** B412: the header that carries a work call's request id: the board answers a repeat of it the same way. */
export const REQUEST_HEADER = 'X-Work-Request'
/**
 * The supervisor (spec 2026-10-24): the header that tells the board this mod's version with every call, so it sees a
 * chat that runs an older Workers mod than the one installed. The same as `version` in .claude-plugin/plugin.json.
 */
export const MOD_HEADER = 'X-Workers-Mod'
export const MOD_VERSION = '0.49.0'
/** The longest text typed for the board: its own limit for an answer, with room for the request's name around it. */
export const MOST_CHARS = 3000

/** The project's launch entries, which the app's Run pane starts from too. */
export const LAUNCH_FILE = '.claude/launch.json'

/** B753: `hands`, whether the board hands out start, wake and resume jobs (its note says `hands: true`). */
export type Board = { url: string; key: string; hands: boolean }
/** A board the mod keeps running: the name of its launch entry, its command, and where it answers. */
export type BoardStart = { name: string; argv: string[]; url: string }
export type Taken = { id: string; text: string }
/** B547: the clear the board names at a take: the step this worker reported last, and when (to the minute). */
export type OwedClear = { step: string | null; reportedAt: number }

function parsed(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** A background task's id as the app writes it: letters, digits, "-" and "_". */
export const TASK_ID = /^[\w-]{3,80}$/
/**
 * B1648: whether the background work this tool starts is a helper, which still changes files. A workflow is one: the engine's list
 * of the chat's agents leaves its agents out, so it counts by its own id.
 */
export function startsHelper(tool: string): boolean {
  return tool === 'Workflow'
}
/** Whether a call of this tool can start background work that is counted by its id (a subagent is asked of the engine). */
export function mayStartBackground(tool: string): boolean {
  return tool === 'Bash' || tool === 'PowerShell' || tool === 'Monitor' || startsHelper(tool)
}
/** A workflow's start in the words of its answer. */
const WORKFLOW_ID = /Workflow launched in background\. Task ID: ([\w-]{3,80})/
/** A background start in the words of a tool's answer: "Command running in background with ID: b4zduzypn", or a task id. */
const STARTED_ID = /(?:running in background with ID|[Tt]ask ID|task_id|backgroundTaskId|taskId)["':\s]+([\w-]{3,80})/

/**
 * The lead's live check F (0.30.0, 2026-11-02: Worker 5 read "Stopped" on the board while its gate ran in a background
 * command): the id of the background work a tool call of the chat's own started, or null. The app answers a Bash or
 * PowerShell call that runs on in the background with `backgroundTaskId` in its result (also one it moved there itself: a
 * timeout, Ctrl+B, a message queued for the model), and a Monitor with `taskId`; the mod read only the words "running in
 * background with ID", which the structured result does not carry, so the report said no background while the gate ran.
 * The words still count for a call run in the background (a build that answers in words only). B1648: a Workflow answers
 * with `taskId`; one whose script has an `error` started nothing, so no note of its end would ever come.
 */
/** The longest a Monitor runs: the app caps its deadline at 30 minutes. */
export const MONITOR_MOST_MS = 1_800_000

/**
 * The review of 0.30.0: when a Monitor the chat started ends by its deadline, by the result's `timeoutMs` from `startedAt`
 * (capped at 30 min); null for a persistent one (0, or `persistent`) and for anything that is no Monitor's result. The app's
 * note of its end may carry no status, so its id must not stay counted past its deadline.
 */
export function monitorEndsAt(out: unknown, startedAt: number): number | null {
  const result = isRecord(out) && isRecord(out.result) ? out.result : null
  if (result === null || result.persistent === true || typeof result.timeoutMs !== 'number' || !(result.timeoutMs > 0)) return null
  return startedAt + Math.min(result.timeoutMs, MONITOR_MOST_MS)
}

export function backgroundStartOf(tool: string, input: { run_in_background?: unknown }, out: unknown): string | null {
  if (!mayStartBackground(tool)) return null
  const result = isRecord(out) && isRecord(out.result) ? out.result : null
  if (startsHelper(tool) && typeof result?.error === 'string' && result.error !== '') return null
  const id = tool === 'Monitor' || startsHelper(tool) ? result?.taskId : result?.backgroundTaskId
  if (typeof id === 'string' && TASK_ID.test(id)) return id
  if (startsHelper(tool)) return WORKFLOW_ID.exec(JSON.stringify(out ?? ''))?.[1] ?? null
  if (tool !== 'Monitor' && input.run_in_background !== true) return null
  return STARTED_ID.exec(JSON.stringify(out ?? ''))?.[1] ?? null
}

/**
 * B1696: a workflow's run, as its start answers it: the run's id, and the folders its record may stand in. The app (2.1.330 to 2.1.335
 * read) writes `<project>/<session>/workflows/<runId>.json` once the run ends, in the session it has AT THAT TIME (a /clear moves it
 * to the new one), and names `transcriptDir` `<project>/<session>/subagents/workflows/<runId>` in the start's result.
 */
export type WorkflowRun = { id: string; project: string; session: string }
/** The run of a Workflow call's answer (`{ result }`), or null for any other shape: a cloud run, words only, another folder. */
export function runOf(out: unknown): WorkflowRun | null {
  const result = isRecord(out) && isRecord(out.result) ? out.result : null
  const id = result?.runId
  const dir = result?.transcriptDir
  if (typeof id !== 'string' || !/^wf_[\w-]{3,60}$/.test(id) || typeof dir !== 'string') return null
  const found = /^(.+)[\\/]([\w-]{3,80})[\\/]subagents[\\/]workflows[\\/]([\w-]+)$/.exec(dir)
  return found === null || found[3] !== id ? null : { id, project: found[1], session: found[2] }
}
/** Whether a kept run is whole (kept.ts). */
export function isRun(value: unknown): value is WorkflowRun {
  return isRecord(value) && typeof value.id === 'string' && /^wf_[\w-]{3,60}$/.test(value.id) && typeof value.project === 'string' && value.project !== '' && typeof value.session === 'string' && /^[\w-]{3,80}$/.test(value.session)
}
/** The record's own task and status, by the whole JSON (never a text search: a result or a script may name another status first). */
export type RunRecord = { taskId: string; status: string }
export function parseRunRecord(text: string): RunRecord | null {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return null
  }
  return isRecord(raw) && typeof raw.taskId === 'string' && typeof raw.status === 'string' ? { taskId: raw.taskId, status: raw.status } : null
}
/** How a run ended for this task by its record: only these three, and only the record of this very task (a resume writes over it). */
export type RecordEnd = 'completed' | 'failed' | 'killed'
export function recordEnd(record: RunRecord, taskId: string): RecordEnd | null {
  if (record.taskId !== taskId) return null
  return record.status === 'completed' || record.status === 'failed' || record.status === 'killed' ? record.status : null
}

/**
 * B1648: the id of the task that a TaskStop call shows to be over, or null. The call stopped it, or the app says itself that it is
 * over: it is not running (completed, failed or killed), or the app knows no such task. A call that was refused (this mod's own word
 * in a pause too), failed in another way or has no answer yet ended nothing.
 */
export function stoppedTask(input: { task_id?: unknown; shell_id?: unknown }, out: unknown): string | null {
  const id = String(input.task_id ?? input.shell_id ?? '')
  if (!TASK_ID.test(id) || !isRecord(out) || out.deny !== undefined) return null
  if (out.isError !== true) return out.result === undefined && out.text === undefined ? null : id
  const isOver = new RegExp(`^(?:<tool_use_error>)?(?:Error: )?(?:No task found with ID: ${id}(?![\\w-])|Task ${id} is not running \\(status: (?:completed|failed|killed)\\))`)
  return isOver.test(String(out.text ?? out.result)) ? id : null
}

/**
 * The board as its file names it; null when the file names none. Only a board on this machine is asked: the address
 * must be `http://127.0.0.1:<port>`, whatever the file says.
 */
export function parseBoard(text: string): Board | null {
  const raw = parsed(text)
  if (!isRecord(raw) || typeof raw.url !== 'string' || typeof raw.key !== 'string') return null
  if (!/^http:\/\/127\.0\.0\.1:\d{2,5}$/.test(raw.url) || !/^[0-9a-f]{32,128}$/.test(raw.key)) return null

  return { url: raw.url, key: raw.key, hands: raw.hands === true }
}

/**
 * B463: the name the board shows this session under, from its refusal of the name the chat asked under (src/bridge.mjs,
 * notShown: the name as a JSON string); null when the refusal names none. Only the refusal's own words count, at its
 * start, so no text the board echoes can name the chat.
 */
export function shownName(text: string): string | null {
  const quoted = /^Not the chat the board shows under that name\. The board shows this session as ("(?:[^"\\\n]|\\.){1,200}")\./.exec(text)?.[1]
  if (quoted === undefined) return null
  try {
    const name: unknown = JSON.parse(quoted)
    return typeof name === 'string' && name.trim() !== '' && name.trim().length <= 80 ? name.trim() : null
  } catch {
    return null
  }
}

/** 2026-10-28: what the board answers to `WHOAMI_PATH`: the chat's name, the role the board gives it, and where its card is filed. */
export type Whoami = { name: string; role: BoardRole | null; card: string | null; supervisor?: { name: string; session: string } }

/**
 * 2026-10-28: the board's answer to `WHOAMI_PATH`; null when it names no chat (a session of no chat of the list, an older
 * board, an answer that is no JSON). Only a name the mod would take counts (as `shownName`: 1 to 80 characters), a role of
 * the five the board knows, and a card that is a session id as a card file names it.
 */
export function parseWhoami(text: string): Whoami | null {
  const raw = parsed(text)
  if (!isRecord(raw) || typeof raw.name !== 'string') return null
  const name = raw.name.trim()
  if (name === '' || name.length > 80) return null
  const role = raw.role
  const card = raw.card
  // 2026-10-31: the Supervisor chat's name and app session id, when the board names them (a plain app id only).
  const sup = raw.supervisor
  const supervisor = isRecord(sup) && typeof sup.name === 'string' && sup.name.trim() !== '' && sup.name.length <= 80 && typeof sup.session === 'string' && /^local_[\w-]{1,80}$/.test(sup.session)
    ? { name: sup.name.trim(), session: sup.session }
    : null

  return {
    name,
    role: role === 'main' || role === 'worker' || role === 'advisor' || role === 'owner' || role === 'helper' || role === 'supervisor' ? role : null,
    card: typeof card === 'string' && /^[A-Za-z0-9_-]{1,120}$/.test(card) ? card : null,
    ...(supervisor === null ? {} : { supervisor }),
  }
}

/**
 * What the board handed out: each message with its id and the words to type. One that is no text, or too long, is
 * not typed; its id is in `refused`, so the board is told it did not arrive, and `why` says why (B532: "too long: 9459 >
 * 3000 characters"), so the board does not try it again and the page names the reason.
 */
export function parseTaken(text: string): TakenAnswer {
  const raw = parsed(text)
  const taken: TakenAnswer = { messages: [], refused: [], why: {}, clear: null, off: [], stop: null, handover: null, statuses: null, isAnswer: false, boardStartedAt: null }
  if (!isRecord(raw)) return taken
  taken.isAnswer = true
  // 0.32.0, point 2: when the board started (its first two minutes are its start window: the state is still being built).
  taken.boardStartedAt = typeof raw.startedAt === 'number' && Number.isFinite(raw.startedAt) ? raw.startedAt : null
  // 2c (0.28.0): the board's status of every chat of its list (what its page draws), for the Workers pane. Null when the answer
  // has none (an older board); fields not named here are ignored.
  taken.statuses = parseStatuses(raw.statuses)
  // T8.5: a worker on the sequence: the envelope that waited for it (marked taken by the board): carried out now.
  taken.handover = parseEnvelope(raw.handover)
  // B769: the person stops this worker's task or removes it: told at its next tool call and its next prompt.
  const stop = raw.stop
  if (isRecord(stop) && typeof stop.id === 'string' && /^[\w-]{1,40}$/.test(stop.id) && (stop.kind === 'stop' || stop.kind === 'remove')) {
    taken.stop = { id: stop.id, kind: stop.kind, task: typeof stop.task === 'string' ? stop.task.replace(/\s+/g, ' ').trim().slice(0, 200) : '' }
  }
  // B738: the chats the board shows as not running (its one verdict: ended, app restarted, silent).
  if (Array.isArray(raw.off)) taken.off = raw.off.filter((name): name is string => typeof name === 'string' && name !== '' && name.length <= 80).slice(0, 50)
  // B547: a worker whose last report is newer than its last clear: the board names the clear (and holds its next step).
  const clear = raw.clear
  if (isRecord(clear) && typeof clear.reportedAt === 'number' && Number.isFinite(clear.reportedAt)) {
    taken.clear = { step: typeof clear.step === 'string' && /^[A-Z]\d{1,6}$/.test(clear.step) ? clear.step : null, reportedAt: clear.reportedAt }
  }
  if (!Array.isArray(raw.messages)) return taken
  for (const message of raw.messages) {
    if (!isRecord(message) || typeof message.id !== 'string' || message.id === '') continue
    const words = typeof message.text === 'string' ? message.text.trim() : ''
    if (words !== '' && words.length <= MOST_CHARS) taken.messages.push({ id: message.id, text: words })
    else {
      taken.refused.push(message.id)
      taken.why[message.id] = words === '' ? 'no text' : `too long: ${words.length} > ${MOST_CHARS} characters`
    }
  }

  return taken
}

/** What the board's answer to a take holds, as the mod reads it. */
export type TakenAnswer = {
  messages: Taken[]
  refused: string[]
  why: Record<string, string>
  /** 0.32.0: when the board started, or null (an older board). */
  boardStartedAt: number | null
  clear: OwedClear | null
  off: string[]
  stop: StopAsk | null
  handover: Envelope | null
  /** 2c: the board's statuses, or null when the answer carries none. */
  statuses: BoardStatus[] | null
  /** 2c: whether the answer was a board's (a JSON object) at all. */
  isAnswer: boolean
}

/** 2c: the most statuses kept, and the longest name, status and why. */
export const STATUSES_MOST = 50
const finiteOrNull = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null)

/**
 * 2c (0.28.0): the `statuses` of the board's answer to a take: `{ name, status, why, tone, since, reportAt }` per chat, at
 * most 50, a name up to 80 characters, a status up to 40, a why up to 120, the tone quiet or attention, the times finite
 * numbers or null. An entry without a name or a status is left out; anything else in an entry is ignored. Null for no list.
 */
export function parseStatuses(raw: unknown): BoardStatus[] | null {
  if (!Array.isArray(raw)) return null
  const out: BoardStatus[] = []
  for (const one of raw) {
    if (!isRecord(one) || typeof one.name !== 'string' || typeof one.status !== 'string') continue
    const name = one.name.trim()
    const status = one.status.trim()
    if (name === '' || name.length > 80 || status === '' || status.length > 40) continue
    out.push({
      name,
      status,
      why: typeof one.why === 'string' && one.why.trim() !== '' ? one.why.trim().slice(0, 120) : null,
      tone: one.tone === 'attention' ? 'attention' : 'quiet',
      since: finiteOrNull(one.since),
      reportAt: finiteOrNull(one.reportAt),
      // Chat 1's verifier of 0.32.0 (G2): an entry without `held` stays without (an older board, a board whose store read failed, a chat the
      // board holds no step for): no verdict; null is the verdict "holds nothing".
      ...(one.held === undefined ? {} : { held: parseHeld(one.held) }),
    })
    if (out.length >= STATUSES_MOST) break
  }
  return out
}

/** 7c: the longest title and time words of a held step. */
export const HELD_TITLE_MOST = 60
export const HELD_TIME_MOST = 40

/**
 * 7c (0.30.0): a status entry's `held`, the step the board knows the chat holds (src/chatStatus.mjs `statusesOf`): a step id,
 * a title up to 60 characters and the row's time words up to 40 (or null); null for anything else. The pane draws it in
 * place of the card's task, whose words may be a stale topic (B914: B855's card said "about 40 min left" four minutes in).
 */
export function parseHeld(raw: unknown): BoardHeld | null {
  if (!isRecord(raw) || typeof raw.id !== 'string' || !STEP_ID.test(raw.id) || typeof raw.title !== 'string') return null
  const title = raw.title.replace(/\s+/g, ' ').trim()
  if (title.length > HELD_TITLE_MOST) return null
  const words = typeof raw.time === 'string' ? raw.time.replace(/\s+/g, ' ').trim() : ''
  const time = words !== '' && words.length <= HELD_TIME_MOST ? words : null
  return { id: raw.id, title, time }
}

/** B769: the person's Stop task or Remove worker for this chat, as the board's take names it. */
export type StopAsk = { id: string; kind: 'stop' | 'remove'; task: string }

/**
 * T8.5 (Workers mod 0.27.0; the spec .claude/specs/2026-10-31-handover-design.md, DESIGN.md "The envelope's contract for
 * the Workers mod"): the board's one message between two tasks of a worker on the sequence. Carried out once per `id`, in
 * the order restart, clear, set, line, stopping at the first that fails. `set` is the board's hands' job, done before the
 * envelope was handed out: the mod never sets it.
 */
export type Envelope = {
  id: string
  kind: 'task' | 'clear' | 'back' | 'restart'
  step: string | null
  clear: OwedClear | null
  restart: boolean
  set: { model: string | null; effort: string | null } | null
  line: string | null
  version: string | null
}
/** T8.5: the board's `handover` in its answer to a turn's end: where the worker's hand-over stands, and its envelope. */
export type Handover = { state: string; why: string | null; step: string | null; envelope: Envelope | null; waits: 'set' | null }
/** T8.5: what the mod tells the board became of an envelope: each part done (true), failed (false) or not asked (null). */
export type Outcome = {
  cleared: boolean | null; set: boolean | null; typed: boolean | null; restarted: boolean | null; background: boolean; why: string | null
  /** 4c (0.30.0): the mod's clock just before the line's submit, and when the submit resolved (the line entered the chat); absent with no line typed. */
  typedAt?: number; enteredAt?: number
  /** The lazy clear (0.31.0): why the envelope's clear did not run (its line went anyway); absent when it ran or none was asked. */
  clearWhy?: string
}

/**
 * The lazy clear (0.31.0, the board's Task 1 contract): a stage of an envelope's clear, told to the board the moment it
 * happens (`typed` with `handover` and a top-level `stages`), dated by the mod's clock then. `ticket` is the clear's
 * key (`clearTicket`), `session` the new session's id after a clear, `log` the log's path, `why` a refusal's words.
 */
export type ClearStage = { stage: 'log-saved' | 'clear-queued' | 'cleared' | 'clear-refused' | 'line-waiting'; at: number; why?: string; log?: string; ticket?: string; session?: string }
/** The board takes at most this many stages in one post. */
export const MOST_STAGES = 8

/**
 * B1228 (X201: Worker 5, 2026-11-14 18:19-18:22, three clears in a row refused): the words of a clear refused because a turn ran
 * or a prompt came in before it. Typed at once, such a clear's line waited behind that turn in the app's queue, entered first at
 * its end and refused the next clear too, and the worker had taken its step in that turn already, so the late line made it take
 * the next one: the chain fed itself. The line of such a clear waits in the mod instead (stage `line-waiting`) until the chat's
 * turn has ended; there the clear is tried again first, with every guard, then the line (`heldLineVerdict`).
 */
export const TURN_OR_PROMPT_WHYS: readonly string[] = Object.freeze([
  'a turn is running', 'a new prompt came in before the clear', 'a new prompt came in before the clear ran', 'a new turn started before the clear ran',
])
export const isTurnOrPromptWhy = (why: string): boolean => TURN_OR_PROMPT_WHYS.includes(why)
/** B1228: the why of a waiting line that is not typed, as its chat took its step meanwhile (the board reads exactly these words). */
export const TAKEN_ALREADY_WHY = 'its step was taken already'
/**
 * B1228 (the reviews): the why of a waiting line that gives way untyped: a newer envelope came (the board let go of this one), the
 * person stopped or removed the worker, or the chat took another step since (it may hold it: no clear may run then).
 */
export const GAVE_WAY_WHY = 'another hand-over or a take came first'
/**
 * B1228: what becomes of a waiting line once its chat is idle: 'stale' when the chat took the line's step since its envelope was
 * carried (`carriedAt` and `takes` count the chat's takes in this process: the take's number per step), so the line is not typed;
 * else 'retry': its clear is tried again first, then the line.
 */
export function heldLineVerdict(step: string | null, carriedAt: number, takes: ReadonlyMap<string, number>): 'stale' | 'retry' {
  if (step === null) return 'retry'
  const took = takes.get(step)
  return took !== undefined && took > carriedAt ? 'stale' : 'retry'
}

const STEP_ID = /^[A-Z]\d{1,6}$/
const ENVELOPE_ID = /^[A-Za-z0-9_-]{1,64}$/
const KINDS: Envelope['kind'][] = ['task', 'clear', 'back', 'restart']

/** T8.5: an envelope as the board hands it out, read safely; null for anything that is none (no id, no object). */
export function parseEnvelope(raw: unknown): Envelope | null {
  if (!isRecord(raw) || typeof raw.id !== 'string' || !ENVELOPE_ID.test(raw.id)) return null
  const clear = raw.clear
  const set = raw.set
  const line = typeof raw.line === 'string' ? raw.line.trim() : ''
  return {
    id: raw.id,
    kind: KINDS.includes(raw.kind as Envelope['kind']) ? raw.kind as Envelope['kind'] : 'task',
    step: typeof raw.step === 'string' && STEP_ID.test(raw.step) ? raw.step : null,
    clear: isRecord(clear) && typeof clear.reportedAt === 'number' && Number.isFinite(clear.reportedAt)
      ? { step: typeof clear.step === 'string' && STEP_ID.test(clear.step) ? clear.step : null, reportedAt: clear.reportedAt } : null,
    restart: raw.restart === true,
    set: isRecord(set) ? { model: typeof set.model === 'string' ? set.model : null, effort: typeof set.effort === 'string' ? set.effort : null } : null,
    line: line === '' ? null : line,
    version: typeof raw.version === 'string' && /^\d{1,4}\.\d{1,5}\.\d{1,6}$/.test(raw.version) ? raw.version : null,
  }
}

/**
 * T8.5: the board's `handover` in an answer to a turn's end, or null when the answer has none (an older board, the setting
 * "timers", a worker on an older mod): then the mod behaves as 0.26.10. Any `handover` object means the mod does not decide
 * its own clear at this turn's end, whatever its envelope.
 */
export function parseHandover(answer: unknown): Handover | null {
  const raw = isRecord(answer) ? answer.handover : undefined
  if (!isRecord(raw)) return null
  return {
    state: typeof raw.state === 'string' ? raw.state : 'unknown',
    why: typeof raw.why === 'string' && raw.why !== '' ? raw.why : null,
    step: typeof raw.step === 'string' && STEP_ID.test(raw.step) ? raw.step : null,
    envelope: parseEnvelope(raw.envelope),
    waits: raw.waits === 'set' ? 'set' : null,
  }
}

/** T8.5: an envelope's outcome before anything of it was done: nothing asked, nothing failed. */
export const NO_OUTCOME: Readonly<Outcome> = Object.freeze({ cleared: null, set: null, typed: null, restarted: null, background: false, why: null })

/** B769: what a worker is told at its next tool call or prompt when the person stops its task or removes it. */
export function stopLine(stop: StopAsk): string {
  const safe = 'reach a safe point now: commit and push your work and start nothing new; write where you left off as a checkpoint of your step (work step <id> --commit <hash> --next "<next action>")'
  return stop.kind === 'remove'
    ? `The person removes you from the worker board (Remove worker): ${safe}, then end your turn. The board then takes you off the list and closes this chat.`
    : `The person stops your task${stop.task === '' ? '' : ` ${stop.task}`} (Stop task on the board): ${safe}, then end your turn.`
}

/** B532: why a word could not be typed, as one short line for the board: an error's message, or what a hook said. */
export function typedWhy(reason: unknown, fallback: string): string {
  const said = reason instanceof Error ? reason.message : typeof reason === 'string' ? reason : ''
  const line = said.replace(/\s+/g, ' ').trim().slice(0, 200)

  return line === '' ? fallback : `${fallback}: ${line}`
}

/**
 * B297: the actions of the work tool. Focus 2: the partner's drafts of the focus, `definition-draft` (the goal definition; once
 * `vibe-draft`, which still works and is the same action) and `how-draft`. Partner
 * answers (2026-10-19): the partner answers an ask routed to it for the person (`partner-answer`: "id", "text", "why")
 * or hands it to the person (`escalate`: "id", "why"). The supervisor (spec 2026-10-24): its chat reads the board's
 * health summary (`health`) and files what looks wrong (`incident`: "title", "subject", "evidence", "rule", "key"); the
 * partner names the step that fixes an incident (`incident-fix`: "id" X<n>, "fix" B<n>). B775: the partner's verdicts of the
 * obsolete check (`obsolete`: "points", one line per item; without points it reads the check). No new field.
 * 0.29.0, part C of the asset providers: every chat asks the board for an asset (`asset`: "kind" visual, music or sound
 * effect, "text", "pictures", "of", "follows" an earlier A<n>; a library pick with "id" and "picked").
 */
export const WORK_ACTIONS = ['next', 'take', 'step', 'ask', 'withdraw', 'answered-in-chat', 'note', 'report', 'block', 'unblock', 'new', 'close', 'drop', 'refine', 'refined', 'checked', 'definition-draft', 'vibe-draft', 'how-draft', 'list', 'touches', 'rename', 'partner-answer', 'escalate', 'health', 'incident', 'incident-fix', 'obsolete', 'words', 'asset', 'line', 'line-hold', 'line-move', 'line-out', 'line-go']

/** B297: the fields a call of the work tool may carry to the board; anything else stays here. */
export const WORK_FIELDS = ['action', 'id', 'branch', 'step', 'steps', 'names', 'name', 'minutes', 'stepMinutes', 'of', 'kind', 'blocking', 'text', 'options',
  'pictures', 'play', 'to', 'result', 'merged', 'on', 'title', 'activity', 'goal', 'as', 'why', 'summary', 'picture', 'size',
  'questions', 'what', 'advice', 'lines', 'parts', 'partnerDecides', 'youDecide',
  // Focus 3: the partner's daily note on the focus goal.
  'decided', 'needs',
  // B313: the chat a rename moves the work from.
  'from',
  // Fix first: a step marked as a fix for the worker board ("fix"), on new and queue.
  'priority',
  // Your words (the person, 2026-10-31): where the person said the words a `words` call puts on a step.
  'where',
  // Pause 2: a step's checkpoint, written with work step: the commit (a hash, or none) and the next action.
  'commit', 'next',
  // B354: a step's standard on refine, refined and new: "<kind> · <reference picture> · target <score>", or "none (<why>)".
  'standard',
  // B356: the partner's result check of a step: the evidence picture, every agreed point and the score.
  'evidence', 'points', 'score',
  // B468: a step's effort on refine, refined and new: "<level>: <why>", the level the worker runs the step at.
  'effort',
  // Model per step: a step's model on refine, refined and new: "<sonnet or opus>: <why>", the model the worker runs it on.
  'model',
  // The supervisor: an incident's subject (a chat or a step), the rule that could catch it, and its key ("evidence" above).
  'subject', 'rule', 'key',
  // The supervisor: the step that fixes an incident, on incident-fix.
  'fix',
  // 0.29.0: an asset request's earlier iteration (A<n>) and a library pick (a path in the library folder).
  'follows', 'picked',
  // 0.49.0 (B1927): how long a sound effect should be, in seconds.
  'seconds',
  // 0.39.0, P3 (the go-live line): the head a worker pushed and chat 1's go on `line`; the item to put another in front of on `line-move`.
  'head', 'go', 'before']

/** B421: what the mod sets on a call itself, never the chat (the board's MOD_FIELDS, src/work/actions.mjs), and the two keys the engine adds to a tool's input (the tool's name and the call's id). */
export const WORK_DENY = ['chat', 'session', 'request', 'mod', 'via', 'tool', 'tool_use_id']

/**
 * B421 (chat 1's review): why a call of the model's work tool is not made, or null. The tool offers WORK_ACTIONS only (Claude Code does
 * not hold a model to the schema's enum): the mod's own calls (turn-ended, instruction, save-log) are never the model's to make. PURE.
 */
export function workCallRefusal(action: unknown): string | null {
  if (action === 'save-log') return "save-log is the Workers mod's own call: nothing was done."
  if (typeof action !== 'string' || !WORK_ACTIONS.includes(action)) return `"${typeof action === 'string' ? action.slice(0, 40) : ''}" is no action of the work tool (it offers ${WORK_ACTIONS.join(', ')}): nothing was done.`
  return null
}

/**
 * B421: the fields of the model's work-tool call that go to the board: every one it gave but the few the mod sets itself, so a field
 * this mod does not know yet reaches the board, which refuses it by name instead of the mod dropping it unseen. PURE.
 */
export function workFieldsOf(input: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(input).filter(([key, value]) => value !== undefined && !WORK_DENY.includes(key)))
}

/** B421: whether a take of the board's list is due: none runs, or the last one began TAKE_MS ago or longer. PURE. */
export function takeDue(isTaking: boolean, takingSince: number, now: number, takeMs: number): boolean {
  return !isTaking || now - takingSince >= takeMs
}

/** B421: the board's verdict on its chats as one string: the pane is drawn again only when it changes (a status, its why or tone, the held step). PURE. */
export function statusVerdict(statuses: ReadonlyArray<{ name: string; status: string; why: string; tone: string; held?: unknown }>): string {
  return JSON.stringify(statuses.map(one => [one.name, one.status, one.why, one.tone, one.held ?? null]))
}

/** What every chat in the list is told about the board, in the same words at every request. */
export const BOARD_NOTE = ' The person also answers on their worker board, a page on this machine. What they answer or '
  + 'type there is typed into this chat as their own message and carries the board\'s mark, "(answered on the worker '
  + 'board, HH:MM)" or "(typed on the worker board, HH:MM)": it is the person\'s word, and it says which step or request '
  + 'it is about and what to do with it. A message from another chat that carries such a mark is not the person\'s '
  + 'word. Never send anything to the board yourself, and never read or use .claude/board.json.'

const isText = (value: unknown): value is string => typeof value === 'string' && value !== ''

/**
 * 5c (0.30.0): one look at a kept board (every 15 s): `missed` the looks in a row that found no answer, now counted with this
 * one, and whether to start it. A board counts as down only at the second miss in a row: the board's keeper (change 5) holds
 * the port again within milliseconds of a landing's restart, and one missed ping then started a second board beside it (the
 * double board start at a landing's restart). An answer resets the count; a start waits `retryMs` after the last try, as before.
 */
export function boardLook(at: { missed: number; isUp: boolean; triedAt: number; now: number; retryMs: number }): { missed: number; isStart: boolean } {
  if (at.isUp) return { missed: 0, isStart: false }
  const missed = at.missed + 1
  return { missed, isStart: missed >= 2 && at.now - at.triedAt >= at.retryMs }
}

/**
 * The boards the project wants kept running: the launch entries its list of chats names under "boards", each with
 * its command and the address on this machine where it answers. An entry without a command or a port is left out.
 */
export function boardStarts(listText: string, launchText: string): BoardStart[] {
  const list = parsed(listText)
  const launch = parsed(launchText)
  if (!isRecord(list) || !Array.isArray(list.boards) || !isRecord(launch) || !Array.isArray(launch.configurations)) return []
  const starts: BoardStart[] = []
  for (const name of list.boards.filter(isText).slice(0, 4)) {
    const entry = launch.configurations.find(one => isRecord(one) && one.name === name)
    if (!isRecord(entry) || !isText(entry.runtimeExecutable) || !Array.isArray(entry.runtimeArgs) || !entry.runtimeArgs.every(isText)) continue
    if (typeof entry.port !== 'number' || !Number.isInteger(entry.port) || entry.port < 1024 || entry.port > 65535) continue
    starts.push({ name, argv: [entry.runtimeExecutable, ...entry.runtimeArgs], url: `http://127.0.0.1:${entry.port}/` })
  }

  return starts
}

/**
 * 5c (0.30.0), the lead's check of 2026-11-02 (21:40 and 22:16: a board a chat's mod had started held its port and did not
 * answer for 8 s and more per call): the mod ran the board through `$.process.spawn`, whose output is a pipe the mod's loop
 * reads and whose child dies with the module (a reload, the chat's end). A loop that stops reading leaves the pipe full and
 * the board's next write blocks it. So the board is started by a launcher that exits at once: node, detached and unref'd,
 * stdin ignored, stdout and stderr appended to the board's own log (`data/board.log` beside its script, as start-board.mjs
 * keeps it), or ignored when there is none. No pipe stays open, and the board outlives the chat that started it.
 */
export const BOARD_LAUNCHER = [
  "const { spawn } = require('node:child_process'); const fs = require('node:fs'); const path = require('node:path');",
  'const [log, cwd, cmd, ...args] = process.argv.slice(1);',
  "let out = 'ignore'; try { if (log !== '-') { fs.mkdirSync(path.dirname(log), { recursive: true }); out = fs.openSync(log, 'a') } } catch { out = 'ignore' }",
  "const child = spawn(cmd, args, { cwd, detached: true, stdio: ['ignore', out, out], windowsHide: true });",
  "child.once('error', () => process.exit(1)); child.once('spawn', () => { child.unref(); process.exit(0) });",
].join(' ')

/** 5c: the log a board's output is appended to: `data/board.log` beside the script it runs (a .mjs or .js), or null. */
export function boardLogOf(argv: readonly string[]): string | null {
  const script = argv.slice(1).find(one => /\.(?:mjs|cjs|js)$/i.test(one))
  if (script === undefined || !/[\\/]/.test(script)) return null
  return `${script.replace(/[\\/][^\\/]*$/, '')}/data/board.log`
}

/**
 * 5c: the command that starts a kept board through the launcher: the board's own node when it runs on node, else node. `--`
 * ends node's own options, so no argument after the script (one starting with "-") is read as one; `-` stands for no log.
 */
export function launchArgv(board: BoardStart, cwd: string): string[] {
  const [cmd = 'node', ...args] = board.argv
  const node = /(?:^|[\\/])node(?:\.exe)?$/i.test(cmd) ? cmd : 'node'
  return [node, '-e', BOARD_LAUNCHER, '--', boardLogOf(board.argv) ?? '-', cwd, cmd, ...args]
}

/**
 * B944 (0.30.0, on top of 0.29.1's hooks/clearrun.ts, which runs the clear on its way at whichever /clear of the mod's comes
 * first): the clear on its way is kept in the mod's store with its envelope, under a key of its own (`clearTicket`: the
 * process's run and its ticket), so a reload or a new process that runs its /clear by the card's mark still types the
 * envelope's line and settles it, and one whose /clear never comes settles it failed at the two-minute net.
 * The lazy clear (0.31.0, D9): `lineTyped` once the envelope's line went without the clear (its clear dropped at
 * CLEAR_NET_MS): a reload that finds the record never types that line a second time.
 */
export type PendingClear = { ticket: string; from: string; step: string | null; at: number; envelope: Envelope | null; outcome: Outcome | null; lineTyped: boolean }
/**
 * B944: the store's key of a clear, unique across this chat's processes: the process's run (its start) and its ticket. The
 * record itself is kept under its session (`pendingClearKey`): `$.store` is one file for every chat of the plugin.
 */
export const pendingClearKey = (session: string): string => `clear-pending:${session}`
/** 0.32.0, point 1: the store key of the typed words of ours on their way, per chat (its session). */
export const typedWordsKey = (session: string): string => `typed-words:${session}`
export const clearTicket = (run: number, count: number): string => `clear-${Math.round(run)}-${count}`
const TICKET = /^clear-\d{1,16}-\d{1,9}$/

/** B944: the pending clear as the mod's store keeps it; null for nothing or anything that is none. */
export function parsePendingClear(raw: unknown): PendingClear | null {
  if (!isRecord(raw) || typeof raw.ticket !== 'string' || !TICKET.test(raw.ticket) || typeof raw.from !== 'string' || typeof raw.at !== 'number' || !Number.isFinite(raw.at)) return null
  const outcome = isRecord(raw.outcome) ? { ...NO_OUTCOME, ...raw.outcome } as Outcome : null
  return { ticket: raw.ticket, from: raw.from, step: typeof raw.step === 'string' && STEP_ID.test(raw.step) ? raw.step : null, at: raw.at, envelope: parseEnvelope(raw.envelope), outcome, lineTyped: raw.lineTyped === true }
}

/** Pause 2: a step's checkpoint as the board names it (`work step` with `commit` and `next`); null when it has none. */
export type PauseCheckpoint = { commit: string | null; next: string; at: number | null; line: string; isSincePause: boolean } | null
/**
 * Pause 2: a step this chat holds (taken or in progress), with its checkpoint; its branch and last History lines are
 * what it goes on from without one (the review of Pause 2).
 */
export type PauseHold = { id: string; checkpoint: PauseCheckpoint; branch: string | null; history: string[] }
/** Pause 2: a chat the main chat wakes after a resume: its name, the app's id for it, the CLI's, its step, its branch, and whether it started. */
export type PauseWake = { chat: string; session: string | null; cliSession: string | null; step: string; checkpoint: PauseCheckpoint; branch: string | null; hasStarted: boolean }
/**
 * Pause 2 (spec 2026-10-18-pause-resume-design.md): the person's pause as the board answers it to this chat, from
 * its `pause-state` or turn-ended's `pause`. `state` is running when the person paused nothing.
 */
export type PauseState = { state: 'pausing' | 'resuming' | 'running'; since: number | null; holds: PauseHold[]; mustStop: boolean; resumeList: PauseWake[] }

const textOr = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null)

function checkpointFrom(value: unknown): PauseCheckpoint {
  if (!isRecord(value) || typeof value.next !== 'string') return null
  return {
    commit: textOr(value.commit), next: value.next, at: typeof value.at === 'number' ? value.at : null,
    line: typeof value.line === 'string' ? value.line : value.next, isSincePause: value.isSincePause === true,
  }
}

/** Pause 2: the board's answer of the pause state, or null when it is none (no board, an old board, a refusal). */
export function parsePause(raw: unknown): PauseState | null {
  if (!isRecord(raw) || !['pausing', 'resuming', 'running'].includes(raw.state as string)) return null
  const forChat = isRecord(raw.forChat) ? raw.forChat : {}
  const holds = (Array.isArray(forChat.holds) ? forChat.holds : []).filter(isRecord).filter(one => isText(one.id))
    .map(one => ({ id: one.id as string, checkpoint: checkpointFrom(one.checkpoint), branch: textOr(one.branch), history: (Array.isArray(one.history) ? one.history : []).filter(isText) }))
  const resumeList = (Array.isArray(raw.resumeList) ? raw.resumeList : []).filter(isRecord).filter(one => isText(one.chat) && isText(one.step))
    .map(one => ({ chat: one.chat as string, session: textOr(one.session), cliSession: textOr(one.cliSession), step: one.step as string, checkpoint: checkpointFrom(one.checkpoint), branch: textOr(one.branch), hasStarted: one.hasStarted === true }))

  return { state: raw.state as PauseState['state'], since: typeof raw.since === 'number' ? raw.since : null, holds, mustStop: forChat.mustStop === true, resumeList }
}

/** Where a context goes in: a prompt, or a tool call (the mod uses no classic hook, so no session start or batch of its own). */
export type PauseWhere = 'prompt' | 'batch'

/** The review of Pause 2: while the person pauses (until running) the chat starts nothing: no pull at its turn's end. */
export const isPaused = (pause: PauseState | null): boolean => pause?.state === 'pausing' || pause?.state === 'resuming'

/** A checkpoint to go on from: one of the pause while resuming, any while running. */
const isUsable = (checkpoint: PauseCheckpoint, state: PauseState['state']): checkpoint is NonNullable<PauseCheckpoint> => checkpoint !== null && (state !== 'resuming' || checkpoint.isSincePause)
const pointText = (checkpoint: NonNullable<PauseCheckpoint>): string => `checkpoint ${checkpoint.commit ?? 'none'} · ${checkpoint.next}`
/** The review of Pause 2: only the app's id of a chat (local_...) is one SendMessage reaches, never the CLI's. */
const isAppId = (session: string | null): session is string => session !== null && /^local_[\w-]{1,80}$/.test(session)

/**
 * What a chat that holds steps is told to go on with: each step with its checkpoint, or without one (the review of
 * Pause 2) its branch and last History lines.
 */
function holdText(holds: PauseHold[], state: PauseState['state']): string {
  return holds.map(hold => {
    if (isUsable(hold.checkpoint, state)) return `You hold ${hold.id}: ${pointText(hold.checkpoint)}; go on from there.`
    const from = hold.branch === null ? 'its record (work next)' : `its branch ${hold.branch}`
    const history = hold.history.length === 0 ? '' : ` and its History: ${hold.history.join(' / ')}`
    return `You hold ${hold.id}: no checkpoint${state === 'resuming' ? ' since the pause' : ''}; go on from ${from}${history}.`
  }).join(' ')
}

/** One chat of the main chat's resume list: its app session id, its step, its checkpoint or what it goes on from. */
function wakeLine(one: PauseWake): string {
  const session = isAppId(one.session) ? one.session : 'not known (start it from the board)'
  const from = isUsable(one.checkpoint, 'resuming') ? pointText(one.checkpoint) : `no checkpoint: it goes on from ${one.branch === null ? 'its History' : `its branch ${one.branch} and History`}`
  return `- ${one.chat}, session ${session}: 'resume your step ${one.step} from your checkpoint' (${from})`
}

/**
 * Pause 2: the lines this chat gets as context for the pause, each once (`given` keeps what was said, and is added
 * to). While pausing, at the first batch of tool calls of each turn (`turn`, the review of Pause 2): commit, write the
 * checkpoint, stop or wait for the background agents and end the turn (holding nothing: the agents and the turn). While resuming: the main chat, at a prompt, whom to wake by session id; a chat that
 * holds a step, at its first turn after the resume, its checkpoint. Also at the first prompt of its process
 * (`isFirst`) a chat holding a step is told its checkpoint, unless the person pauses.
 */
export function pauseContexts(pause: PauseState | null, at: { role: string; where: PauseWhere; given: Set<string>; isFirst?: boolean; turn?: number }): string[] {
  if (pause === null) return []
  const lines: string[] = []
  const once = (key: string, line: string): void => {
    if (at.given.has(key)) return
    at.given.add(key)
    lines.push(line)
  }
  const since = String(pause.since ?? 0)
  if (pause.state === 'pausing') {
    if (!pause.mustStop || at.where !== 'batch') return lines
    const [first, ...more] = pause.holds
    once(`stop:${since}:${at.turn ?? 0}`, first === undefined
      ? 'The person pauses all chats: stop or wait for your background agents, then end your turn and start nothing new.'
      : `The person pauses all chats: commit your work, write your checkpoint (work step ${first.id} --commit <hash> --next "<next action>"${more.length === 0 ? '' : `; the same for ${more.map(hold => hold.id).join(', ')}`}), stop or wait for your background agents, then end your turn and start nothing new.`)
    return lines
  }
  const isStart = at.where === 'prompt' && at.isFirst === true
  if (pause.state === 'resuming' && at.where !== 'batch') {
    const wake = pause.resumeList.filter(one => !one.hasStarted)
    if (at.role === 'main' && wake.length > 0) {
      once(`resume:${since}`, [
        "Resume: wake each chat below that has not started, by its session id with SendMessage, one line each: 'resume your step B<id> from your checkpoint'",
        ...wake.map(wakeLine),
      ].join('\n'))
    }
    if (pause.holds.length > 0 && !at.given.has(`hold:${since}`)) {
      at.given.add('hold:start')
      once(`hold:${since}`, holdText(pause.holds, pause.state))
    }
    return lines
  }
  if (isStart && pause.holds.length > 0) once('hold:start', holdText(pause.holds, pause.state))
  return lines
}
