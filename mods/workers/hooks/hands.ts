// B753: the board's hands in code. The board keeps each start, wake and resume as a job; the Workers mod of any running
// board chat claims them (`HANDS_PATH`), sends each with the app's own send-message tool, by code, with no model turn, and
// says what it sent (`HANDS_DONE_PATH`). Proven on the work login, 2026-10-28: the app's guard skips the mod's prompt and
// turn hooks, but its timers and tool calls run. The pure part; register.tsx runs it on a timer.
//
// B755 (the person, 2026-10-28: "Add the permission so code may set model and effort, and build B755"): a chat whose app
// lets its code set another chat's model and effort (the allow rule for the two tools below, which `$.tool.check` reads)
// says so at its claim and gets those jobs too. The values are checked here once more: an effort the app names, a model id
// of the app's ("claude-..."), never Fable.
//
// B766 (the person, 2026-10-28: "Yes, build it"): likewise a worker's restart for a new mod (close it and reopen it,
// with the board's other chats the close took along) and a new worker (the stored start-worker task renamed and run),
// each claimed only where the app allows its code those tools with no question.
//
// B768 (the person, 2026-10-28: "A: limits timer"): and a lookup of the plan's limits when the board's newest reading is
// old: the app's usage tool, called by code, its answer sent back with the result.
//
// B769 (the person, 2026-10-28: "Yes, B next"): and a worker the person removes, once it is idle or closed: taken out of
// the list and its chat archived.
//
// T14 (the person, 2026-10-30: "B", fix A for X1 / X103): a chat in Auto mode cannot send by code: the app puts the mod's
// send-message call to its Auto classifier, which denied it ("gave no verdict"). So the chat says `can: ['send']` only
// where `$.tool.check` answers allow for the send-message tool (an allow rule, or a mode that allows it with no
// decider); an ask (the Auto classifier, a dialog, a host) or a deny is no 'send', and the board gives such a chat no
// start, wake or resume line.

export const HANDS_PATH = '/api/bridge/hands'
export const HANDS_DONE_PATH = '/api/bridge/hands-done'
/** How often a chat asks the board for jobs. */
export const HANDS_MS = 20_000
/** The app's tool that sends a line to another of the person's sessions, and starts it when it does not run. */
export const SEND_TOOL = 'mcp__ccd_session_mgmt__send_message'
/** B755: the app's tools that set another session's model and effort, from its next turn on. */
export const MODEL_TOOL = 'mcp__ccd_session_mgmt__set_session_model'
export const EFFORT_TOOL = 'mcp__ccd_session_mgmt__set_session_effort'
/** B766: the app's tools that close and reopen a session, and list the sessions (archived ones too). */
export const ARCHIVE_TOOL = 'mcp__ccd_session_mgmt__archive_session'
export const UNARCHIVE_TOOL = 'mcp__ccd_session_mgmt__unarchive_session'
export const LIST_TOOL = 'mcp__ccd_session_mgmt__list_sessions'
/** B766: the app's tools that rename a stored task and run it once now (it starts a new chat). */
export const TASK_UPDATE_TOOL = 'mcp__scheduled-tasks__update_scheduled_task'
export const TASK_RUN_TOOL = 'mcp__scheduled-tasks__run_scheduled_task'
/** B768: the app's tool that answers the plan's limits (and this chat's context, which the board does not keep). */
export const USAGE_TOOL = 'mcp__ccd_session_mgmt__get_usage'
/** What a chat may do by code, each with the tools the app must allow for it with no question. */
export const CAN_TOOLS: Record<string, string[]> = {
  set: [MODEL_TOOL, EFFORT_TOOL],
  restart: [ARCHIVE_TOOL, UNARCHIVE_TOOL, LIST_TOOL],
  spawn: [TASK_UPDATE_TOOL, TASK_RUN_TOOL],
  usage: [USAGE_TOOL],
  // T14: the start, wake and resume lines.
  send: [SEND_TOOL],
}
/** B755: how long a chat's answer to "may my code set model and effort?" holds before it asks the app again. */
export const CAN_SET_MS = 10 * 60_000
/** The levels the app names. */
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max']

export type HandSet = { model: string | null; effort: string }
export type HandJob = { id: string; to: string; chat: string; text: string } | { id: string; to: string; chat: string; set: HandSet }
  | { id: string; to: string; chat: string; restart: { keep: string[] } } | { id: string; chat: string; spawn: { title: string; tasks: string[] } }
  | { id: string; chat: string; usage: true } | { id: string; to?: string; chat: string; remove: true }
  | { id: string; to: string; chat: string; archive: true }
export type HandResult = { id: string; ok: boolean; why?: string; text?: string; back?: boolean; doubt?: boolean }

/**
 * B880 (X2 a third time: Worker 2's hand held the Product owner's start word for half an hour; its call ran the routine but
 * never answered, until the process lost its session and the call failed, "$.tool.call is not available in this mode"): a
 * hand waits this long for the app's answer to one job, then gives the word back to the board (`back`), which hands it to
 * another hand or its addressee. The slowest answer of the week took 45 s.
 */
export const HAND_CALL_MS = 120_000
/** B880: after the app said this process cannot call tools (no session bound), it claims no job for this long. */
export const NO_SESSION_MS = 10 * 60_000
export const NO_ANSWER_WHY = 'the app gave no answer within 2 minutes: given back in doubt (it may have gone)'
/** B891: a job of a round not tried, as an earlier call of the round hangs: given back with no doubt (nothing was called). */
export const NOT_TRIED_WHY = 'not tried, as another call of this chat still hangs: given back for another hand'
export const NO_SESSION_WHY = 'the process of this chat cannot call tools now (no session bound): given back for another hand'

/** B880: whether a call failed because this process has no session to call tools in (it would fail every call). */
export const isNoSession = (error: unknown): boolean =>
  /not available in this mode|no session is bound/i.test(error instanceof Error ? error.message : String(error ?? ''))

/**
 * B880: one job's call against the hand's patience: its result; or, when `wait` ends first, the word given back (`hung`: the
 * call may still answer, and a late send then counts); or, when the process has no session, the word given back unsent
 * (`noSession`). Any other failure is the job's own, with its why. B891: a word given back after a call with no answer says
 * `doubt`: the call may have acted, so the board lets no other hand send it while this one's late answer may come.
 */
export async function raceJob(id: string, call: Promise<HandResult>, wait: Promise<unknown>): Promise<{ result: HandResult; hung: boolean; noSession: boolean }> {
  const late = Symbol('late')
  const outcome = call.then(
    result => ({ result, noSession: false }),
    (error: unknown) => (isNoSession(error)
      ? { result: { id, ok: false, back: true, why: NO_SESSION_WHY }, noSession: true }
      : { result: { id, ok: false, why: error instanceof Error ? error.message.slice(0, 300) : 'the tool failed' }, noSession: false }),
  )
  const first = await Promise.race([outcome, wait.then(() => late, () => late)])
  if (typeof first === 'symbol') return { result: { id, ok: false, back: true, doubt: true, why: NO_ANSWER_WHY }, hung: true, noSession: false }
  return { ...first, hung: false }
}

/** B880: whether this process claims jobs now: none while one of its calls hangs, nor for NO_SESSION_MS after it had no session. */
export const mayClaim = ({ hung, offUntil, now }: { hung: number; offUntil: number; now: number }): boolean => hung === 0 && now >= offUntil

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const isText = (value: unknown): value is string => typeof value === 'string' && value !== ''
const MODEL_ID = /^claude-[\w.:-]{1,73}(?:\[[\w.-]{1,20}\])?$/
const APP_ID = /^local_[\w-]{1,80}$/

/** B755: a job's values, read safely: an effort the app names and a model id of the app's or none; never Fable. */
function setOf(raw: unknown): HandSet | null {
  if (!isRecord(raw) || typeof raw.effort !== 'string' || !EFFORTS.includes(raw.effort)) return null
  const model = raw.model ?? null
  if (model !== null && (typeof model !== 'string' || !MODEL_ID.test(model) || /fable/i.test(model))) return null
  return { model, effort: raw.effort }
}

/** B1586 (X2): the most task ids a new worker's job keeps: all the board sends (the worker's own two, the shared two). */
export const SPAWN_TASKS_MAX = 4

/**
 * B766: a new worker's job read safely: a title of plain words and the stored task's ids. B1586: up to SPAWN_TASKS_MAX, never
 * three as before: the cut dropped the shared task a login may have alone.
 */
function spawnOf(raw: unknown): { title: string; tasks: string[] } | null {
  if (!isRecord(raw) || typeof raw.title !== 'string' || !/^[\w .·:-]{1,60}$/.test(raw.title) || !Array.isArray(raw.tasks)) return null
  const tasks = raw.tasks.filter((one): one is string => typeof one === 'string' && /^[a-z0-9-]{1,80}$/.test(one)).slice(0, SPAWN_TASKS_MAX)
  return tasks.length === 0 ? null : { title: raw.title, tasks }
}

/**
 * B1586: why a new worker did not start, naming each stored task id tried, short enough that the board's cut (rule 8 shows
 * 120 characters) keeps all four: the ids the app did not find as one group with their shared start written once,
 * "not found: lava-tactics-project-{worker-6, worker-6-2, start-worker-2, start-worker}", any other answer after it by id.
 * The board reads the group back (src/hands.mjs `notFoundIds`) and sends those ids no more.
 */
export function spawnWhy(tried: { task: string; why: string }[]): string {
  if (tried.length === 0) return 'no stored start-worker task on this login'
  // Chat 1's re-review 1: only the app's own words for that id count as missing on this login, never any "not found".
  const isMissing = (one: { task: string; why: string }) => one.why.includes(`Scheduled task "${one.task}" not found`)
  const missing = tried.filter(isMissing).map(one => one.task)
  const other = tried.filter(one => !isMissing(one)).map(one => `${one.task}: ${one.why.slice(0, 60)}`)
  let head = ''
  if (missing.length > 0) {
    let common = missing.length > 1 ? missing.reduce((a, b) => { let n = 0; while (n < a.length && a[n] === b[n]) n += 1; return a.slice(0, n) }) : ''
    common = common.slice(0, common.lastIndexOf('-') + 1)
    head = `not found: ${common}{${missing.map(id => id.slice(common.length)).join(', ')}}`
  }
  return [head, ...other].filter(Boolean).join('; ').slice(0, 300)
}

/**
 * The board's answer to a claim, read safely: the jobs with an app id (local_...) and a line, values or a restart (its
 * chats to reopen, app ids only), and the new workers (no app id yet); none else.
 */
export function parseJobs(text: string | null): HandJob[] {
  if (text === null) return []
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return []
  }
  const jobs = isRecord(raw) && Array.isArray(raw.jobs) ? raw.jobs : []
  const parsed: HandJob[] = []
  for (const one of jobs) {
    if (!isRecord(one) || !isText(one.id)) continue
    // B769: a worker the person removes: out of the list, and its chat closed when it has an app id.
    if (one.remove === true && isText(one.chat) && one.chat.length <= 80) {
      parsed.push({ id: one.id, ...(isText(one.to) && APP_ID.test(one.to) ? { to: one.to } : {}), chat: one.chat, remove: true })
      continue
    }
    if (one.usage === true && /^usage:\d{1,16}$/.test(one.id)) {
      parsed.push({ id: one.id, chat: isText(one.chat) ? one.chat : '', usage: true })
      continue
    }
    if (one.spawn !== undefined) {
      const spawn = spawnOf(one.spawn)
      if (spawn !== null) parsed.push({ id: one.id, chat: spawn.title, spawn })
      continue
    }
    if (!isText(one.to) || !APP_ID.test(one.to)) continue
    const head = { id: one.id, to: one.to, chat: isText(one.chat) ? one.chat : '' }
    // B847: an older chat of a worker that a newer run of its routine replaced: archived, never reopened, no list change.
    if (one.archive === true) {
      parsed.push({ ...head, archive: true })
      continue
    }
    if (isText(one.text)) parsed.push({ ...head, text: one.text.slice(0, 2000) })
    else if (one.set !== undefined) {
      const set = setOf(one.set)
      if (set !== null) parsed.push({ ...head, set })
    } else if (isRecord(one.restart) && Array.isArray(one.restart.keep)) {
      parsed.push({ ...head, restart: { keep: one.restart.keep.filter((id): id is string => typeof id === 'string' && APP_ID.test(id)).slice(0, 50) } })
    }
  }
  return parsed
}

const answerText = (answer: unknown): string => isRecord(answer) && typeof answer.text === 'string' ? answer.text : typeof answer === 'string' ? answer : JSON.stringify(answer ?? null)

/**
 * What the app's tool answered, as a hand's result: sent when it says delivered or queued (the line waits behind the
 * chat's own turn); otherwise not, with its words as the why.
 */
export function sendResult(id: string, answer: unknown): HandResult {
  const text = answerText(answer)
  const isError = isRecord(answer) && answer.isError === true
  if (!isError && /\(delivery: (?:delivered|queued)\b/.test(text)) return { id, ok: true }
  return { id, ok: false, why: text.slice(0, 300) || 'no answer' }
}

/**
 * B755: what one of the app's set tools answered: set when it answered without an error, a refusal (`deny`) or words
 * of one (the model picker does not offer the id, the chat is not found); otherwise not, with its words as the why.
 */
export function setResult(id: string, answer: unknown): HandResult {
  if (isRecord(answer) && typeof answer.deny === 'string') return { id, ok: false, why: answer.deny.slice(0, 300) || 'refused' }
  const text = answerText(answer)
  const isError = isRecord(answer) && answer.isError === true
  if (!isError && isRecord(answer) && answer.result !== undefined && !/\b(?:not|refused|must|unknown|invalid|cannot|can't)\b/i.test(text)) return { id, ok: true }
  return { id, ok: false, why: text.slice(0, 300) || 'no answer' }
}

/**
 * B766: what this chat may do by code (`CAN_TOOLS`'s keys), from the app's verdict for each tool, by its name: only
 * `allow` counts (T14: an `ask` goes to the mode's decider, in Auto mode the classifier, which denies a send by code).
 */
export const canFrom = (verdicts: Record<string, unknown>): string[] =>
  Object.keys(CAN_TOOLS).filter(what => CAN_TOOLS[what].every(tool => isRecord(verdicts[tool]) && verdicts[tool].decision === 'allow'))

/** B766: what a tool answered, as a hand's result: done unless it refused (`deny`) or said it failed (`isError`). */
export function plainResult(id: string, answer: unknown): HandResult {
  if (isRecord(answer) && typeof answer.deny === 'string') return { id, ok: false, why: answer.deny.slice(0, 300) || 'refused' }
  if (isRecord(answer) && answer.isError !== true && answer.result !== undefined) return { id, ok: true }
  return { id, ok: false, why: answerText(answer).slice(0, 300) || 'no answer' }
}

/**
 * B768: a lookup of the limits as a hand's result: done with the plan's part of the answer (its limits; this chat's
 * context is left out), or not, with why.
 */
export function usageResult(id: string, answer: unknown): HandResult {
  const done = plainResult(id, answer)
  if (!done.ok) return done
  let read: unknown
  try {
    read = JSON.parse(answerText(answer))
  } catch {
    return { id, ok: false, why: 'the usage tool answered no JSON' }
  }
  if (!isRecord(read) || !isRecord(read.plan)) return { id, ok: false, why: 'the usage tool named no plan' }
  return { id, ok: true, text: JSON.stringify({ plan: read.plan }) }
}

/** B766: the app ids of the archived sessions out of what the app's list tool answered (its JSON text). */
export function archivedOf(answer: unknown): Set<string> {
  let rows: unknown
  try {
    rows = JSON.parse(answerText(answer))
  } catch {
    return new Set()
  }
  if (!Array.isArray(rows)) return new Set()
  return new Set(rows.filter(isRecord).filter(row => row.isArchived === true && typeof row.sessionId === 'string').map(row => row.sessionId as string))
}
