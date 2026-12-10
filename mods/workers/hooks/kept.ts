// 0.38.1: what one copy of the mod leaves in the host's `$.state` for the next copy of the same process, and what a conversation's
// own rows say of background work. No engine here.
import type { BoardRole, ChatRole } from '../types'

import { MONITOR_MOST_MS, NO_OUTCOME, TASK_ID, backgroundStartOf, isRun, mayStartBackground, monitorEndsAt, parseEnvelope, runOf, startsHelper, stoppedTask } from './board'
import type { Envelope, Outcome, TurnContext, TurnReport, WorkflowRun } from './board'
import { roleFrom } from './chats'

/** A line of an envelope that waits in the mod: for the turn's end (`heldLine`, register.tsx) or for the next ping (`lineWaiting`). */
export type KeptLine = { envelope: Envelope; outcome: Outcome; session: string | null; isPauseSeen: boolean; isCleared: boolean }
/** The chat's own turn as it ran when the record was written: what its end needs. */
export type KeptTurn = { since: number | null; isTold: boolean; asked: boolean; reported: boolean; step: string | null; more: boolean; entered: string[] }

/**
 * B1647: the chat's own calls that may start background work (`mayStartBackground`) and whose end this copy has not heard (`open`),
 * each by its `tool_use_id`: its own that run now (`ends` null), and those that ran at a load (`ends`: when it stops looking for
 * their result). `until`: how long those count as background work while their result cannot be read (null: not begun).
 * `ended`: the tasks it heard end meanwhile.
 */
export type KeptCalls = { open: { id: string; ends: number | null }[]; until: number | null; ended: string[] }

/**
 * The record. It lives in `$.state`, which the host holds in its memory until the session's end (a /clear included): it outlives a
 * load of the mod, never the process. `isMarked`: the process's own environment holds `typedRun` too (`beginOf`). `copy` counts the copies of the process,
 * `seq` is above every number the copy sent or may still send.
 */
export type KeptCopy = {
  copy: number
  /**
   * B1645 (fix 3): the place of the copy that wrote it among the copies of its process (register.tsx `countCopy`: a count in the
   * process's environment, raised at each takeover; 0: not known; none at all: a copy before 0.45.0). A copy loads only after the
   * one before it, so a record of a later-born copy is a newer copy's: an older copy never writes over it, nor takes a number above it.
   */
  born: number
  /**
   * B1640 (remark 1): when the record was last written (the copy's clock), null in one from before it (0.47.0). A copy refreshes it at
   * least once a minute while it runs (register.tsx `writeCopy`, at its ping), so a record older than KEPT_FRESH_MOST_MS is one no
   * copy keeps any more: a rolled-back older copy that writes none may run in between (`beginOf`).
   */
  at: number | null
  run: number
  seq: number
  tickets: number
  typedRun: string
  isMarked: boolean
  /** Without `agents` (B1648) or `unsure` (B1640): the next copy asks anew, as a helper may start or end in between. */
  report: Omit<TurnReport, 'agents' | 'unsure'>
  word: string | null
  wordTurn: number | null
  /**
   * The one list of background work (`backgroundIds`, `backgroundEnds`), each id with its end time; `isLimit`: that time is a
   * limit of ours on a task taken over or guessed (a PC that sleeps moves it), not a Monitor's own deadline. `isHelper` (B1648):
   * a workflow; a task without it is a command or a Monitor, also in a record from before it.
   */
  background: { id: string; ends: number | null; isLimit: boolean; isHelper?: true }[]
  /** B1648: the helpers such a limit took off that list, with no end heard (register.tsx `droppedHelpers`). */
  dropped: string[]
  /**
   * B1696: the run of each workflow on those two lists (register.tsx `helperRuns`), so the next copy can still read its record. None
   * in a record from before it (0.46.0): its tasks stay as they are. A damaged one is left out, never the record.
   */
  runs: { task: string; run: WorkflowRun }[]
  /** Not sure what runs until then (null: sure), and whether a turn may run that this copy knows nothing of. */
  unsureUntil: number | null
  isTurnDoubted: boolean
  turn: KeptTurn | null
  /** The questions and popups open, the asks filed for them, and the popups' own asks. */
  forms: number
  asks: { id: string; text: string }[]
  popups: string[]
  /** The last turn's context while it still holds (no prompt or turn since). */
  last: Omit<TurnContext, 'since'> | null
  start: string[]
  blockAsks: string[]
  blockLeft: string[]
  typed: string[]
  held: KeptLine | null
  waiting: KeptLine | null
  takes: { count: number; steps: [string, number][]; envelopes: [string, number][] }
  /** A prompt or a turn came in since the clear on its way was decided. */
  isClearLate: boolean
  calls: KeptCalls
  me: { name: string; role: ChatRole } | null
  dir: string | null
  role: BoardRole | null
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const isTime = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0
const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0
const textOf = (value: unknown): string | null => (typeof value === 'string' ? value : null)
const textsOf = (value: unknown): string[] => (Array.isArray(value) ? value.filter((one): one is string => typeof one === 'string') : [])
const pairsOf = (value: unknown): [string, number][] => (Array.isArray(value) ? value.filter((one): one is [string, number] => Array.isArray(one) && typeof one[0] === 'string' && isCount(one[1])) : [])

function lineOf(raw: unknown): KeptLine | null {
  const envelope = isRecord(raw) ? parseEnvelope(raw.envelope) : null
  if (!isRecord(raw) || envelope === null) return null
  return { envelope, outcome: { ...NO_OUTCOME, ...(isRecord(raw.outcome) ? raw.outcome : {}) } as Outcome, session: textOf(raw.session), isPauseSeen: raw.isPauseSeen === true, isCleared: raw.isCleared === true }
}

/** B1647: the calls of a record; none in one from before them (0.39.0), which is whole without; null: damaged. */
function callsOf(raw: unknown): KeptCalls | null {
  if (raw === undefined) return { open: [], until: null, ended: [] }
  if (!isRecord(raw) || !Array.isArray(raw.open) || !(raw.until === null || isTime(raw.until))) return null
  if (!raw.open.every(one => isRecord(one) && typeof one.id === 'string' && one.id !== '' && (one.ends === null || isTime(one.ends)))) return null
  return { open: raw.open as KeptCalls['open'], until: raw.until, ended: textsOf(raw.ended) }
}

/**
 * The record as the host gives it back, or null for anything that is none. What says whether the chat works (its order, its
 * report, its background work, the helpers dropped from it, the calls that may start some, its turn, its open questions) must be whole: one damaged part there and the record is not
 * believed at all, so nothing of it can read as "idle, nothing runs". The rest falls back part by part.
 */
export function parseKept(raw: unknown): KeptCopy | null {
  if (!isRecord(raw) || !isCount(raw.copy) || !isTime(raw.run) || !isCount(raw.seq) || !isCount(raw.tickets) || typeof raw.typedRun !== 'string' || raw.typedRun === '') return null
  const report = raw.report
  if (!isRecord(report) || !['busy', 'idle', 'asking', 'ended'].includes(String(report.state)) || !isTime(report.since) || typeof report.background !== 'boolean') return null
  if (!Array.isArray(raw.background) || !raw.background.every(one => isRecord(one) && typeof one.id === 'string' && TASK_ID.test(one.id) && (one.ends === null || isTime(one.ends)) && typeof one.isLimit === 'boolean' && (one.isHelper === undefined || one.isHelper === true))) return null
  // B1648: a record from before it (0.40.0) has none and is whole without: those versions noted no workflow.
  const dropped: unknown = raw.dropped ?? []
  if (!Array.isArray(dropped) || !dropped.every((id): id is string => typeof id === 'string' && TASK_ID.test(id))) return null
  if (!(raw.unsureUntil === null || isTime(raw.unsureUntil)) || typeof raw.isTurnDoubted !== 'boolean') return null
  const turn = raw.turn
  if (turn !== null && !(isRecord(turn) && (turn.since === null || isTime(turn.since)) && typeof turn.isTold === 'boolean')) return null
  if (!isCount(raw.forms)) return null
  const calls = callsOf(raw.calls)
  if (calls === null) return null
  const last = raw.last
  const takes = isRecord(raw.takes) ? raw.takes : {}
  const me = raw.me
  return {
    copy: raw.copy, born: isTime(raw.born) ? raw.born : 0, at: isTime(raw.at) ? raw.at : null, run: raw.run, seq: raw.seq, tickets: raw.tickets, typedRun: raw.typedRun, isMarked: raw.isMarked === true,
    report: { state: report.state as TurnReport['state'], since: report.since, background: report.background },
    word: textOf(raw.word), wordTurn: isTime(raw.wordTurn) ? raw.wordTurn : null,
    background: raw.background as KeptCopy['background'], dropped,
    runs: Array.isArray(raw.runs) ? raw.runs.filter((one): one is KeptCopy['runs'][number] => isRecord(one) && typeof one.task === 'string' && TASK_ID.test(one.task) && isRun(one.run)) : [],
    unsureUntil: raw.unsureUntil, isTurnDoubted: raw.isTurnDoubted,
    turn: turn === null ? null : { since: turn.since as number | null, isTold: turn.isTold as boolean, asked: turn.asked === true, reported: turn.reported === true, step: textOf(turn.step), more: turn.more === true, entered: textsOf(turn.entered) },
    forms: raw.forms,
    asks: Array.isArray(raw.asks) ? raw.asks.filter((one): one is { id: string; text: string } => isRecord(one) && typeof one.id === 'string' && typeof one.text === 'string') : [],
    popups: textsOf(raw.popups),
    last: isRecord(last) && typeof last.answer === 'string' ? { answer: last.answer, asked: last.asked === true, ended: isRecord(last.ended) ? last.ended : null, step: textOf(last.step) } : null,
    start: textsOf(raw.start), blockAsks: textsOf(raw.blockAsks), blockLeft: textsOf(raw.blockLeft), typed: textsOf(raw.typed),
    held: lineOf(raw.held), waiting: lineOf(raw.waiting),
    takes: { count: isCount(takes.count) ? takes.count : 0, steps: pairsOf(takes.steps), envelopes: pairsOf(takes.envelopes) },
    isClearLate: raw.isClearLate === true,
    calls,
    me: isRecord(me) && typeof me.name === 'string' && (me.role === 'main' || me.role === 'worker') ? { name: me.name, role: me.role } : null,
    dir: textOf(raw.dir),
    role: roleFrom(raw),
  }
}

/**
 * What the host and the process said of the copy before: the record as given back, whether any copy ever wrote anything, the mark.
 * B1645 (fix 4): `isOwn`, no record was ever written and this very copy wrote what its panes draw before the host answered: then
 * `isWritten` may be this copy's own writes alone, and says nothing of an earlier copy in this process.
 */
export type AtLoad = { raw: unknown; isWritten: boolean; mark: string | null; isOwn?: boolean }
/**
 * How a copy of the mod begins, by the two things that outlive a copy: `$.state` (its host's memory) and the mark in the process's
 * environment; neither can outlive the process. Null: the host has not answered yet, and nothing is decided.
 * - `goOn`: a whole record, and the process has its mark (or could never be given one: then the host's word alone);
 * - `new`: nothing of this mod's in `$.state`: a new process;
 * - `unsure`: anything else, a record of another process's mark too (the two disagree): nothing is taken over. `isHere`: an
 *   earlier copy ran in this very process all the same (it left nothing to read), so the conversation may be asked. B1645 (fix 4):
 *   not when what was written may be this copy's own panes alone (`isOwn`): a new process whose host answered late would else count
 *   the old tasks of its rows as running for up to 45 minutes. What failing would look like: a chat started anew reads "idle with
 *   background" for 45 minutes after a slow start.
 * B1645 (fix 5): a mark the process would not give (`mark` null after a minute of refusals) takes nothing over from a record that
 * needs one: `unsure`, as for another process's mark.
 * B1640 (remark 1): a record of this process that no copy kept fresh (`at` after `now`, or over KEPT_FRESH_MOST_MS before it; one with no
 * `at` is a copy's from before 0.47.0 and goes on, chat 1's review)
 * is `unsure` too, with an earlier copy here (`isHere`): after a rollback (0.38.1, then 0.38.0, then a newer copy in one process) the
 * newest copy found 0.38.1's record, trusted it at any age and missed the background work begun under 0.38.0, which keeps none. Nothing
 * of such a record comes back: no held or waiting line, no turn. The price: a copy that loads within a minute after a PC's sleep reads
 * unsure too (UNSURE_MS at most), the safe side. What failing would look like: a chat says nothing runs while its command still does.
 */
export type Begin = { how: 'goOn'; kept: KeptCopy } | { how: 'new' } | { how: 'unsure'; isHere: boolean }
export function beginOf(at: AtLoad, now: number): Begin {
  const kept = parseKept(at.raw)
  if (kept === null) return at.isWritten ? { how: 'unsure', isHere: at.isOwn !== true } : { how: 'new' }
  if (kept.isMarked && at.mark !== kept.typedRun) return { how: 'unsure', isHere: false }
  // Chat 1's review of B1640 (BIG): a record with no time is a copy's from before 0.47.0 and goes on as before. Else, at the update to
  // 0.47.0, every chat would lose its background list, its held line and its turn, and a worker on a long run would read Stopped (the
  // 0.38.0 incident again). Only copies up to 0.38.0 keep no record, and every record from 0.47.0 on has its time: a rollback is still seen.
  if (kept.at !== null && (kept.at > now || now - kept.at > KEPT_FRESH_MOST_MS)) return { how: 'unsure', isHere: true }
  return { how: 'goOn', kept }
}
/** B1640 (remark 1): how often a running copy writes its record's time anew at the latest, and the oldest a next copy trusts. */
export const KEPT_FRESH_MS = 60_000
export const KEPT_FRESH_MOST_MS = 3 * 60_000

/** How many numbers a record keeps ahead of the reports sent, so a ping every 5 s writes no record of its own. */
export const SEQ_BLOCK = 1000
/** The number the record names, above every report sent so far: the kept one, moved on once half of its block is used. */
export function seqAhead(sent: number, kept: number): number {
  return sent + SEQ_BLOCK / 2 > kept ? sent + SEQ_BLOCK : kept
}

/** The ids of the background tasks a note of the app's says have ended, one block of it per task; a running one is none. */
export function endedTasks(text: string): string[] {
  const ended: string[] = []
  for (const block of text.split('<task-notification>')) {
    const id = /<task-id>([\w-]{3,80})<\/task-id>/.exec(block)?.[1]
    const status = /<status>(\w+)<\/status>/.exec(block)?.[1] ?? ''
    if (id !== undefined && status !== '' && status !== 'running') ended.push(id)
  }
  return ended
}

/** A row of the conversation as `$.session.messages` answers it: what this module reads of it. */
export type SeenRow = { role?: unknown; text?: unknown; toolResults?: readonly unknown[]; toolUses?: readonly SeenUse[] }
/** A call in a row: its id is the one its `tool.call` carried. */
type SeenUse = { tool?: unknown; tool_use_id?: unknown; input?: unknown; result?: unknown; text?: unknown; isError?: unknown }
/** A task the rows say was started and not ended: the longest it can run by its own start (a Monitor's deadline; null: no such time), the call that started it, and whether it is a helper (B1648). */
export type OpenTask = { id: string; mostMs: number | null; call: unknown; isHelper?: true; run?: WorkflowRun }

/**
 * What the conversation's own rows say of background work: the tasks started and not ended (`open`), and those that ended, by
 * the rules the mod notes a call and a note by (`backgroundStartOf`, `endedTasks`, `stoppedTask`). An open task of theirs is a guess,
 * never more: the rows may reach back before this process, and they are the conversation's user and assistant rows alone. A note
 * that came into a running turn is kept by the app as an attachment, in no row here (about one note in four), and a Monitor's may
 * carry no status: both tasks read as open (B1648: so do the two real workflows of 2026-11-23, which ended in the turn that started them). Which open ones count: all of them at an unsure start (register.tsx `beginAnew`), else
 * only those of a call that ran at the load (B1647, `readGap`): the end of one an earlier call started may be in no row.
 * B1696: a workflow keeps its run; one that starts with the run of an open one ends that one (a resume: the app refuses to resume a run
 * that has not exited, and a refused resume starts nothing).
 */
export function backgroundIn(rows: readonly SeenRow[]): { open: OpenTask[]; ended: string[] } {
  const open = new Map<string, OpenTask>()
  const ended = new Set<string>()
  const end = (id: string): void => {
    open.delete(id)
    ended.add(id)
  }
  for (const row of rows) {
    for (const use of row.toolUses ?? []) {
      const input = isRecord(use.input) ? use.input : {}
      if (use.tool === 'TaskStop') {
        const id = stoppedTask(input, use)
        if (id !== null) end(id)
      } else {
        const id = backgroundStartOf(String(use.tool ?? ''), input, { result: use.result, text: use.text })
        // The longest a Monitor runs: its own time, or the app's most when it gives none (a persistent one).
        if (id === null || ended.has(id)) continue
        const run = startsHelper(String(use.tool)) ? runOf({ result: use.result }) : null
        if (run !== null) for (const other of [...open.values()]) if (other.id !== id && other.run?.id === run.id) end(other.id)
        open.set(id, { id, call: use.tool_use_id, mostMs: use.tool === 'Monitor' ? monitorEndsAt({ result: use.result }, 0) ?? MONITOR_MOST_MS : null, ...(startsHelper(String(use.tool)) ? { isHelper: true } : {}), ...(run !== null ? { run } : {}) })
      }
    }
    if (row.role === 'user' && typeof row.text === 'string') for (const id of endedTasks(row.text)) end(id)
  }
  return { open: [...open.values()], ended: [...ended] }
}

/**
 * The calls made since the last prompt that still run (a tool, a question, a popup): they have no result yet. Every call is a row of
 * its own, also of those made side by side, so a newer one may be done before it. A prompt is a user row with a text and no
 * result: what stood open before it runs no more.
 */
function usesOpen(rows: readonly SeenRow[]): SeenUse[] {
  const open: SeenUse[] = []
  for (const row of [...rows].reverse()) {
    if (row.role === 'user' && typeof row.text === 'string' && row.text.trim() !== '' && (row.toolResults?.length ?? 0) === 0) break
    open.push(...(row.toolUses ?? []).filter(use => use.result === undefined && use.text === undefined && use.isError !== true))
  }
  return open
}
/** Whether any of them still runs. */
export function isCallOpen(rows: readonly SeenRow[]): boolean {
  return usesOpen(rows).length > 0
}
/** B1647: the ids of those that may start background work. */
export function callsOpen(rows: readonly SeenRow[]): string[] {
  return usesOpen(rows).flatMap(use => (mayStartBackground(String(use.tool ?? '')) && typeof use.tool_use_id === 'string' && use.tool_use_id !== '' ? [use.tool_use_id] : []))
}
/** B1647: the ids of every call the rows name. */
export function callsNamed(rows: readonly SeenRow[]): Set<unknown> {
  return new Set(rows.flatMap(row => (row.toolUses ?? []).map(use => use.tool_use_id)))
}
