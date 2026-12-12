// B753 (the person, 2026-10-28: "i want to slowly phase out the main, because it did too much and i want to replace more
// with code. so how can we e.g. best tacle the waking, resuming, pausing of chats?"): the board's hands in code. Only a
// running chat can start another (the app's session tools; the board cannot), so the board keeps each start, wake and
// resume as a job and the Workers mod of any running board chat claims it and sends it with the app's own send-message
// tool, by code, with no model turn (proven on the work login, 2026-10-28, where the main chat's words no longer arrive:
// the app's guard skips the mod's prompt and turn hooks, not its timers and tool calls). A job no chat claims stays a
// word for the main chat, as before (signals change 4: but for a start or wake word, which waits for a hand). Pure: it
// reads what it is given.
//
// B755 (the person, 2026-10-28: "Add the permission so code may set model and effort, and build B755"): a worker's model
// and effort (src/work/effort.mjs) and the partner's mode (src/partnerEffort.mjs) are set the same way, with the app's
// set_session_model and set_session_effort, by a chat whose app lets it (the allow rule in the project's local
// settings; the mod checks it and only then says `can: ['set']`). Values come from the board's own words, checked here
// once more: an effort the app names, a model id of the app's, never Fable (that needs the person's yes: the main chat's).
//
// B766 (the person, 2026-10-28: "Yes, build it"): a worker's restart for a new Workers mod (src/work/modRollout.mjs) and a
// new worker (`spawn workers`) too, by a chat whose app lets its code close and reopen a chat (archive_session,
// unarchive_session) and rename and run the stored start-worker task (update_scheduled_task, run_scheduled_task). Only
// workers are restarted: on the work login a restarted chat starts an empty conversation, which a worker (cleared after
// every step) does not miss, but the main chat, the partner and the supervisor would; theirs stay the main chat's.
//
// T12 (the person, 2026-10-28: every worker its own routine, named "<project> - Worker N", so the app's Routines page shows
// one card per worker and not one shared routine renamed for every start): a new worker starts from the stored routine of
// its own number first (`workerTaskIds`), the shared start-worker task only as the fallback (`nextSpawn`).
//
// T14 (the person, 2026-10-30: "B", fix A for X1 / X103 with the allow rule the person adds): a chat in Auto mode cannot
// send by code: the app puts its mod's send-message call to the Auto classifier, which denied it ("gave no verdict"), so a
// worker routine (Auto mode) that claimed a start, wake or resume failed it. Since Workers mod SEND_MOD a chat says
// `can: ['send']` where the app allows its code the send-message tool with no question (an allow rule, or a mode that
// allows it); only such a chat gets the jobs sent with it (`canSend`, `maySend`). A chat on an older mod never says it
// and keeps today's share until its restart brings the new mod.
//
// Signals change 4, B908 (2026-11-02): the asleep and resume jobs went into the one wake procedure (src/wake.mjs): the
// server adds a wake job (`wake:<spell>:<chat>`) for each chat that needs one, claimed in the wake record in the same tick,
// so `handJobs` makes only the jobs of the hand words a chat took. A start or wake word is a hand's for ever: the
// addressee's model turn (Main's in most cases) never carries it any more (decision 1); set, restart, spawn and stop keep
// their windows.

import { PARTNER_MODES, SWITCH_MODES } from './partnerEffort.mjs'
import { isOlder, versionOf } from './oldMods.mjs'
import { wakeIdsOf } from './ownChat.mjs'
import { EFFORTS, MODEL_ID } from './work/effort.mjs'
import { RESTART_COMMAND } from './work/modRollout.mjs'
import { ownerFirst } from './talkPartner.mjs'
import { DOUBT_MS, isInDoubt } from './store.mjs'
import { SIDE_WORD } from './work/sideWord.mjs'
import { compactingAt } from './chatReport.mjs'
import { SETTLE_MS, msOfEnv } from './limits.mjs'

export { DOUBT_MS, isInDoubt }

/** The words of the board's that are a chat's hands: start a chat that does not run, wake one whose turn was stopped. */
export const HAND_COMMANDS = ['start', 'wake']
/** The line a started or woken chat gets: the words the board holds for it come in with its next take. */
export const HAND_LINE = 'The worker board holds words for you; they come in now.'
/**
 * B755: a hand's word waits this long for a hand before the chat it is addressed to (the main chat) may take it: its take
 * runs every 5 s, a hand's claim every 20 s, so without it the main chat took them first, also where its typed words do
 * not arrive (the work login). Three claims of a hand.
 */
export const HANDS_FIRST_MS = 60_000
/**
 * B880 (X2 a third time: Worker 2's hand held the Product owner's start word for half an hour, its call never answering): a word a
 * hand took (`takenBy`) and has said nothing of this long goes back to waiting, for another hand or its addressee. A hand gives a
 * word back itself after two minutes without the app's answer (the Workers mod's HAND_CALL_MS); this catches a hand whose process
 * ended, or a mod older than that. The slowest hand of the week took 45 s.
 */
export const HAND_HOLD_MS = 3 * 60_000

/**
 * B880: whether a hand took the word last (`takenBy`, and its take's own time `handTakenAt` the word's `takenAt`): a chat's own
 * take sets a newer `takenAt`, and a retry's copy made before B880 kept an old hand's `takenBy`, so the name alone does not say.
 */
export const isHandTaken = message => typeof message?.takenBy === 'string' && Number.isFinite(message.takenAt) && message.handTakenAt === message.takenAt

/** B880: the ids of the words a hand holds (`isHandTaken`) and has held for HAND_HOLD_MS or longer. */
export const heldTooLong = (outbox, now) => outbox
  .filter(message => message.state === 'taken' && isHandTaken(message) && now - message.takenAt >= HAND_HOLD_MS)
  .map(message => message.id)

/**
 * B880: a start word that names its chat (`about`: the Product owner's routine; a worker's spawn names none) whose chat is on
 * the board now (`onBoard`, the names): moot, as nothing more is to start. No hand takes it, and the outbox sweep closes it.
 * B891: a worker's spawn in doubt (`doubtAt`) names the chat its hand's job made (`handChat`): it went once that chat is on the
 * board, so it is never started twice.
 */
const spawnChatOf = message => (typeof message?.about === 'string' && message.about !== '' ? message.about
  : Number.isFinite(message?.doubtAt) && typeof message?.handChat === 'string' && message.handChat !== '' ? message.handChat : null)

/** B880: why a moot start word is closed (the outbox sweep and a hand's claim say the same). */
export const mootWhy = message => `${spawnChatOf(message)} is on the board now`

export const isMootSpawn = (message, onBoard) => message?.command === 'spawn' && spawnChatOf(message) !== null
  && onBoard instanceof Set && onBoard.has(spawnChatOf(message))

/**
 * B768 (the person, 2026-10-28: "A: limits timer"): the plan's limits are looked up by code when the board's newest
 * reading is this old: the week and 5-hour stops (B742, B758) and the old-reading rule need fresh ones.
 */
export const USAGE_EVERY_MS = 10 * 60_000
/**
 * B768: a lookup job goes again after this long when the last one brought no reading. F167 (chat 1, 2026-12-12): a board copy under test
 * may shorten it by its env (WORKER_BOARD_USAGE_AGAIN_MS, as limits.mjs `msOfEnv`), read once at load; a real board keeps 2 minutes.
 */
export const USAGE_AGAIN_MS = msOfEnv('WORKER_BOARD_USAGE_AGAIN_MS', 2 * 60_000)

/**
 * B768: whether a lookup of the limits is due: the newest of the board's `readings` (`{ at }`) is older than
 * USAGE_EVERY_MS (or there is none) and no lookup was given in the last USAGE_AGAIN_MS (`givenAt`). B1725 point 9: also from
 * USAGE_SETTLE_MS after the app came on its account (`seen`, appAccount.mjs `seenNext`: a switch, a board start, a gap) until the
 * board kept a reading of that account taken since (`account`, limits.mjs `keptReadings`), at most every USAGE_AGAIN_MS: another
 * account's stop then ends within minutes, not at the next lookup.
 */
export function usageDue({ readings = [], givenAt = -Infinity, now, seen = null }) {
  if (now - givenAt < USAGE_AGAIN_MS) return false
  // Chat 1's review, finding 4: only lookups and chats' answers count, never the app's samples (a week-only sample says nothing of the
  // 5-hour limit) nor a kept stop of the app's.
  const looked = readings.filter(one => one?.bySample !== true && one?.isAppStop !== true)
  const newest = looked.reduce((best, one) => (Number.isFinite(one?.at) && one.at > best ? one.at : best), -Infinity)
  if (now - newest >= USAGE_EVERY_MS) return true
  const app = typeof seen?.app === 'string' && seen.app !== '' ? seen.app : null
  if (app === null || !Number.isFinite(seen.from) || now - seen.from < USAGE_SETTLE_MS) return false
  // After a switch: a reading of the account in use that says something of the 5-hour limit (its figure, or that there is none).
  return !looked.some(one => one?.account === app && Number.isFinite(one.at) && one.at > seen.from && (one.fiveHour != null || one.isNone === true))
}
/**
 * B1725 point 9: the lookup after a switch waits this long: a reading in the first minute is nobody's. F167: exactly limits.mjs SETTLE_MS
 * (one rule, one place: its env seam WORKER_BOARD_LIMIT_SETTLE_MS moves both).
 */
export const USAGE_SETTLE_MS = SETTLE_MS

/**
 * B769 (the person, 2026-10-28: "Yes, B next"): the person's Stop task and Remove worker, by code. A worker whose
 * Workers mod is STOP_MOD or newer is told at its next tool call (the pause's route) from its take; the board settles a
 * stop once the worker's turn ended, and a running chat removes an idle or closed worker (out of the list, its chat
 * archived). Such a word (`byCode`) waits STOP_HANDS_MS for that before the main chat takes it after all.
 */
export const STOP_MOD = '0.26.1'
export const STOP_HANDS_MS = 15 * 60_000

/**
 * B769: a stop or remove word the board carries out by code (the person's Stop task and Remove worker). B1071 (X2): one name
 * per meaning: the limits' stop words are say.mjs `isLimitStopWord`.
 */
export const isTaskStopWord = message => (message?.command === 'stop' || message?.command === 'remove') && message.byCode === true && typeof message.about === 'string'

/** B769: the task a stop word names ("Task: B12 \"...\""), or ''. */
export const stopTaskOf = message => /^Task: (.{1,200})$/m.exec(String(message?.text ?? ''))?.[1] ?? ''

/**
 * B769: what becomes of an open stop or remove word about `lane` now: 'settle' (a stop whose worker's turn ended after
 * it, or whose chat does not run: nothing more to do), 'remove' (a remove whose worker is idle after it, or off: a hand
 * takes it out), or 'wait'.
 */
export function stopStep(message, lane, now = Date.now(), unknownAfterMs = REST_FRESH_MS) {
  if (lane === undefined) return 'settle'
  // B1071 (review): a stop is over only once its worker was told (`toldAt`: the board handed it at the worker's tool call) and then
  // its turn ended, or its chat went off after being told; a turn that ended before it heard the stop proves nothing.
  if (message.command === 'remove') {
    // B1619 (chat 1's review, findings 94 and 96): a remove needs no telling, but the worker must REST now (`atRest`: idle, no background
    // work, not compacting, a fresh report; 'asking' is no rest), and have rested since the word or still be in the rest the board stamped
    // on it when it filed it at rest (`restSince`, the leave of a marked worker): before, a worker already at rest was never removed by a
    // hand, and one with background work was.
    if (lane.isRunning === false) return Number.isFinite(message.at) ? 'remove' : 'wait'
    const rest = atRest(lane, now, unknownAfterMs)
    if (rest === null || !Number.isFinite(message.at)) return 'wait'
    return rest.since > message.at || (Number.isFinite(message.restSince) && rest.since === message.restSince) ? 'remove' : 'wait'
  }
  const told = message.toldAt
  if (!Number.isFinite(told)) return 'wait'
  const isOver = lane.isRunning === false
    || (['idle', 'asking'].includes(lane.report?.state) && Number.isFinite(lane.report?.since) && lane.report.since > told)
  return isOver ? 'settle' : 'wait'
}

/** B1619: how old a report may be for `atRest` (the statuses' own unknown limit, chatStatus.mjs `statusOf`, 30 s). */
export const REST_FRESH_MS = 30_000

/**
 * B1619 (chat 1's review, finding 96): the ONE "at rest" test, for a remove (stopStep) and the leave of a marked worker (leaving.mjs
 * `fileDue`): `{ since }` (the rest's start, the idle report's own since) when the chat runs and rests now: its report idle, no
 * background work, not compacting (chatReport.mjs `compactingAt`), and fresh (`report.at` within `unknownAfterMs`); else null. A chat
 * that asks the person (an open question) is no rest: removing it would lose the question.
 */
export function atRest(lane, now = Date.now(), unknownAfterMs = REST_FRESH_MS) {
  const report = lane?.report
  if (lane?.isRunning === false || report === null || report === undefined) return null
  if (report.state !== 'idle' || report.background === true || !Number.isFinite(report.since)) return null
  if (!Number.isFinite(report.at) || now - report.at > unknownAfterMs) return null
  if (compactingAt(report, now, unknownAfterMs) !== null) return null
  return { since: report.since }
}

/**
 * B1071 (X2, 2026-11-08 22:28: the person's stop of Worker 1 worked in a minute, and its word stayed waiting until it expired): why a
 * task stop word is settled as done by what `lane` shows (stopStep's 'settle'), or null. `clock` writes a time as HH:MM.
 */
export function stopSettleWhy(message, lane, clock = at => new Date(at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })) {
  if (stopStep(message, lane) !== 'settle') return null
  if (lane === undefined) return `carried out by code: ${message.about} is not on the board`
  if (lane.isRunning === false) return `carried out by code: ${message.about} was told at ${clock(message.toldAt)} and its chat does not run`
  return `carried out by code: ${message.about} was told at ${clock(message.toldAt)} and its turn ended at ${clock(lane.report.since)}`
}

/** T14: the first Workers mod that says whether its chat may send by code (`can: ['send']`). */
export const SEND_MOD = '0.26.5'

/**
 * T14: whether a chat's claim of the hands (`{ can, mod }`, the server's `codeClaims`) may send by code: its mod says
 * 'send', or it is older than SEND_MOD (none said: older than any that says its version), which never says it and keeps
 * sending as before.
 */
export function maySend(claim) {
  if (Array.isArray(claim?.can) && claim.can.includes('send')) return true
  const mine = versionOf(claim?.mod ?? null)
  return mine === null || isOlder(mine, versionOf(SEND_MOD))
}

/**
 * T13 part 3 (the person, 2026-10-28: "interrupted is interrupted"): the line an asleep chat whose turn was cut gets when it
 * holds no step (the main chat, the partner, the supervisor, a worker on the person's words); one holding a step gets Resume
 * all's line, "resume your step B<id> from your checkpoint".
 */
export const ASLEEP_LINE = 'Your chat stopped in the middle of your turn: go on from where you were.'

/** The app's id of a chat (local_...): the only one its send-message tool reaches. */
export const isAppId = session => typeof session === 'string' && /^local_[\w-]{1,80}$/.test(session)

/**
 * B755: what a set word asks, `{ model, effort }` (`model` null: the effort alone), or null when it is no set word or asks
 * what code may not set: an effort the app does not name, a model that is no id of the app's, Fable in any form.
 */
export function setOf(message) {
  if (message?.command === 'partner-effort') {
    if (!SWITCH_MODES.includes(message.mode)) return null
    const { model, effort } = PARTNER_MODES[message.mode]
    return { model, effort }
  }
  if (message?.command !== 'worker-effort' || !EFFORTS.includes(message.effort)) return null
  const model = message.model ?? null
  if (model !== null && (typeof model !== 'string' || !MODEL_ID.test(model) || /fable/i.test(model))) return null
  return { model, effort: message.effort }
}

/** B766: the board's workers by name, out of its state: the lanes that are no main chat, partner, helper, supervisor or Product owner. */
export function workerNames(state) {
  const others = new Set([state?.advisor?.name, state?.advisorHelper?.name, state?.supervisorChat?.name, state?.productOwner?.name].filter(Boolean))
  return new Set((state?.chats ?? []).filter(lane => !lane.isMain && !lane.isLeftover && !others.has(lane.name)).map(lane => lane.name))
}

/**
 * A word of the outbox that is a hand's to send: a start or a wake, (T14) for a chat that `canSend` (`maySend`; true
 * unless told); (B755) for a chat that `canSet`, a set word code may set (`setOf`); (B766) for one that `canRestart`, a
 * restart for a new mod of one of the `workers`; for one that `canSpawn`, a word for a new worker. B1394: `isFull` (a limit is
 * full): a side word stays where it is, as it would start a model turn past the person's stop line. F63 (chat 1's review of
 * 40da0260, 2): `sideCloses` (the state's `sideWordsClose`, `[{ id, why }]`): a side word the state closes (its hand window over, or its
 * wait ended) is no hand's either, so none goes after its card said "no hand sent it" in the time until the look closes it.
 */
export function isHandWord(message, { canSend = true, canSet = false, canRestart = false, canSpawn = false, workers = null, isFull = false, sideCloses = [] } = {}) {
  // B1160 part 2 (chat 1's decision 4): a set word meant for Main's model (the app refuses a plugin's own set call) is never a hand's.
  if (message?.forModel === true) return false
  // B1307 (F40): the board's one word to a side chat about a late wait on it, by its app id.
  if (message?.command === SIDE_WORD) return canSend && !isFull && isSideJob(message) && !(Array.isArray(sideCloses) && sideCloses.some(one => one?.id === message.id))
  if (canSpawn && message?.command === 'spawn') return true
  if (typeof message?.about !== 'string') return false
  if (canSend && HAND_COMMANDS.includes(message.command)) return true
  if (canSet && setOf(message) !== null) return true
  return canRestart && message.command === RESTART_COMMAND && workers instanceof Set && workers.has(message.about)
}

/**
 * B755: whether a chat's own take leaves `message` to the hands still (`HANDS_FIRST_MS`); B766: a restart only of one of
 * the `workers`. Signals change 4 (decision 1, 2026-11-02): a start or wake word for ever: a wake is never a model turn
 * (a word nobody can carry waits, and the outbox sweep closes it when its purpose went).
 */
export const isForHandsYet = (message, now, workers = null) =>
  (HAND_COMMANDS.includes(message?.command) && typeof message?.about === 'string')
  // B1307: a side word is never a model turn's: a hand sends it, or it is given up after SIDE_HAND_MS (the card then comes at once).
  || message?.command === SIDE_WORD
  || (isHandWord(message, { canSend: true, canSet: true, canRestart: true, canSpawn: true, workers }) && now - message.at < HANDS_FIRST_MS)
  || (isTaskStopWord(message) && now - message.at < STOP_HANDS_MS)

/**
 * T12 (the person, 2026-10-28: every worker its own routine, so the app's Routines page shows one card per worker): the
 * next new worker, `{ title, n }`: the prefix and the lowest "Worker N" no chat of the board has (`names`), and N.
 * B766: the title alone is `nextWorkerTitle`.
 */
export function nextWorker(names, prefix = '') {
  const used = new Set()
  for (const name of names) {
    const plain = String(name ?? '').startsWith(prefix) ? String(name).slice(prefix.length) : String(name ?? '')
    const found = /^Worker (\d{1,3})$/.exec(plain.trim())
    if (found !== null) used.add(Number(found[1]))
  }
  let n = 1
  while (used.has(n)) n += 1
  return { title: `${prefix}Worker ${n}`, n }
}

/** B766: the title of the next new worker: the prefix and the lowest "Worker N" no chat of the board has (`names`). */
export const nextWorkerTitle = (names, prefix = '') => nextWorker(names, prefix).title

/**
 * The project's folder name as the stored tasks' ids use it: lower case, runs of other characters one "-". Given a path,
 * its last folder (the server passes the name; a whole path means the same project).
 */
const taskBase = folder => String(folder ?? '').replace(/[\\/]+$/, '').split(/[\\/]/).pop().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')

/**
 * B766: the ids of the shared stored task that starts a worker, by the project's folder name (start-worker-task.md): the
 * app keeps the tasks per login, so a second login has its own under "-2". The hand tries them in this order. T12: now
 * only the fallback, for a PC without a routine per worker.
 */
export const startTaskIds = folder => {
  const base = taskBase(folder)
  return base === '' ? [] : [`${base}-start-worker-2`, `${base}-start-worker`]
}

/**
 * T12: the ids of worker N's own stored routine, titled "<prefix>Worker N" (start-worker-task.md), by the project's folder
 * name: the plain id, and "-2" for a second login, as for the shared task.
 */
export const workerTaskIds = (folder, n) => {
  const base = taskBase(folder)
  return base === '' ? [] : [`${base}-worker-${n}`, `${base}-worker-${n}-2`]
}

/**
 * T12: the next new worker as a hand job needs it, `{ title, tasks, why }`: its title and the task ids the hand tries in order,
 * the worker's own routine first (its title is already its name, so the rename is no change), the shared task only as the
 * fallback, so a PC without the per-worker routines goes on working.
 * B1586 (X2, 2026-11-28 11:50: three spawns of Worker 6 failed "not found", routines stored for Workers 1-5 only): only the
 * ids `stored` holds (the stored tasks' ids the setup check read, codeJobs.mjs `readCodeJobs`), never a blind guess; none
 * stored: `tasks` empty and `why` says so, and the server closes the spawn word at once with it. Without `stored` (an array)
 * every id, as before.
 */
export function nextSpawn(names, prefix, folder, stored = null) {
  const { title, n } = nextWorker(names, prefix)
  const all = [...workerTaskIds(folder, n), ...startTaskIds(folder)]
  const tasks = Array.isArray(stored) ? all.filter(id => stored.includes(id)) : all
  const why = tasks.length > 0 ? null : `Worker ${n} has no routine of its own yet: the setup check's line makes it`
  return { title, tasks, why }
}

/**
 * B1586 (chat 1's review 1): the task ids of a failed spawn job (`tasks`, the ids it was sent) that the hand's why says the
 * app did not find on its login: the mod's group "not found: <start>{a, b}" (0.37.1, `spawnWhy`) or the app's own words
 * 'Scheduled task "<id>" not found' (an older mod names its last answer only). The task folders on disk hold every login's
 * routines, so a folder there is no proof this login has it: the board remembers these ids (`usableTasks`).
 */
export function notFoundIds(why, tasks = []) {
  const text = String(why ?? '')
  const found = new Set()
  for (const group of text.matchAll(/not found: ([a-z0-9-]*)\{([^}]*)\}/g)) {
    for (const part of group[2].split(',')) found.add(`${group[1]}${part.trim()}`)
  }
  // Chat 1's re-review 1: an older mod's why counts only as the app's exact words for that id, never any "not found".
  return tasks.filter(id => found.has(id) || text.includes(`Scheduled task "${id}" not found`))
}

/**
 * B1586: the stored ids (`stored`, the setup check's read) a spawn may send: all but those a hand found missing on its login
 * (`notFound`, id to the time of its SKILL.md then), until that file changes (`times`, id to its time now): a routine made
 * again on this login is tried again.
 */
export const usableTasks = (stored = [], times = {}, notFound = {}) => stored.filter(id => !(id in notFound) || notFound[id] !== times[id])

/**
 * B1586 (chat 1's re-review 1): the memory with `missing` (ids a hand found missing) kept under the account `login` they were
 * sent on, each with its file's time now (`times`; an id with no time is not kept): a new object, the other accounts untouched.
 */
export function rememberNotFound(all = {}, login, missing = [], times = {}) {
  const own = { ...(all[login] ?? {}) }
  for (const id of missing) if (Number.isFinite(times[id])) own[id] = times[id]
  return { ...all, [login]: own }
}

/** B1586: the not-found memory read from its file's text, `{ <account>: { <id>: <time> } }`; anything else left out. */
export function notFoundOf(text) {
  let read
  try {
    read = JSON.parse(text ?? '')
  } catch {
    return {}
  }
  const all = {}
  for (const [key, ids] of Object.entries(read !== null && typeof read === 'object' && !Array.isArray(read) ? read : {})) {
    if (ids === null || typeof ids !== 'object' || Array.isArray(ids)) continue
    all[key] = Object.fromEntries(Object.entries(ids).filter(([, at]) => Number.isFinite(at)))
  }
  return all
}

/** B1586 (chat 1's re-review 2): why a new worker above the board's limit has no routine: the setup check makes none for it. */
export const aboveLimitWhy = (n, max) => `Worker ${n} is above the board's limit of ${Number.isInteger(max) ? max : 5} workers (maxWorkers) and has no routine; raise the limit, then the setup check's line makes it`

/** B1586: a worker's spawn word (no routine of its own: the Product owner's names one) waiting for a hand. */
export const isWaitingSpawn = message => message?.command === 'spawn' && message.state === 'waiting' && (message.routine ?? null) === null

/**
 * The jobs for the chat `caller` (its name) out of the hand words it took (`taken`, the outbox's): `{ jobs, back }`.
 * A job is `{ id, to (the app id), chat, text }`, or for a set word (B755) `{ id, to, chat, set: { model, effort } }`;
 * for a restart (B766) `{ id, to, chat, restart: { keep } }` (`keep`: the app ids of the board's chats, which the hand
 * reopens when closing the worker closed them too), for a new worker `{ id, chat, spawn: { title, tasks } }` (`spawn`
 * the title and the task ids; one per claim, as the app runs the task once at a time). `back` the ids of taken words
 * that go back to waiting for the main chat: a chat with no app id the board knows, or the caller itself (the app
 * refuses a chat's own model and effort too), a second new worker, or one with no `spawn` to give. With `usage` (B768)
 * one more job, `{ id: 'usage:<now>', chat, usage: true }`: look the limits up. Signals change 4: the resume and asleep
 * lines are the wake procedure's now (src/wake.mjs `wakeNeeds`, the server's hands route).
 * T14: a taken start or wake word's line is sent with the app's send-message tool, so only for a caller that `canSend`
 * (`maySend`; true unless told): for one that may not, it goes `back`.
 */
export function handJobs({ caller, taken = [], lanes = [], now, spawn = null, usage = false, canSend = true, first = null }) {
  const jobs = []
  const back = []
  const laneOf = name => lanes.find(lane => lane.name === name)
  let spawning = false
  for (const message of taken) {
    if (message.command === 'spawn') {
      // The Product owner (2026-10-31): a spawn word that names a routine of its own (talkPartner.mjs `ownerStartWords`) runs
      // that routine, the owner's, not the next worker's.
      const own = routineOf(message)
      // B1586: a spawn with no stored task id to try is none (the server closed its word already, with its why).
      const made = own ?? (spawn !== null && spawn.tasks.length > 0 ? spawn : null)
      if (made === null || spawning) back.push(message.id)
      else jobs.push({ id: message.id, chat: made.title, spawn: { title: made.title, tasks: [...made.tasks] } })
      spawning = true
      continue
    }
    // B1307 (F40): a side word goes to the side chat's own app id, which it carries (work/sideWord.mjs); never to the caller.
    if (message.command === SIDE_WORD) {
      if (canSend && isSideJob(message) && message.session !== callerSession(lanes, caller)) jobs.push({ id: message.id, to: message.session, chat: message.about, text: message.text })
      else back.push(message.id)
      continue
    }
    const lane = laneOf(message.about)
    // B986 (X140): the chat its reports name (ownChat.mjs), never the one its title matches; none when not in the app's list.
    const ids = wakeIdsOf(lane)
    if (lane === undefined || lane.name === caller || ids.why !== null || !isAppId(ids.appSession)) {
      back.push(message.id)
      continue
    }
    const set = setOf(message)
    const head = { id: message.id, to: ids.appSession, chat: lane.name }
    if (message.command === RESTART_COMMAND) jobs.push({ ...head, restart: { keep: lanes.map(one => one.appSession).filter(isAppId) } })
    else if (set !== null) jobs.push({ ...head, set })
    else if (canSend) jobs.push({ ...head, text: HAND_LINE })
    else back.push(message.id)
  }
  // B768: a lookup of the limits, when the board said one is due.
  if (usage) jobs.push({ id: `usage:${now}`, chat: caller, usage: true })
  // The Product owner (2026-10-31: the person never waits for a talk): its start, wake and resume go before every other job.
  return { jobs: ownerFirst(jobs, first), back }
}

/**
 * B1307: whether a side word is a job a hand may send: its app id and text. Chat 1's review 2: never one given back in doubt (`doubtAt`:
 * its call gave no answer, so it may have landed): a late answer settles it, or the board gives it up and the card comes.
 */
const isSideJob = message => isAppId(message?.session) && typeof message?.text === 'string' && message.text !== '' && typeof message?.about === 'string' && !Number.isFinite(message.doubtAt)

/** The caller's own app id among the lanes, or null. */
const callerSession = (lanes, caller) => lanes.find(lane => lane.name === caller)?.appSession ?? null

/** A spawn word's own routine (`routine`: `{ title, tasks }`, the Product owner's), read safely; null for a worker's spawn. */
function routineOf(message) {
  const routine = message?.routine
  if (routine === null || typeof routine !== 'object' || typeof routine.title !== 'string' || routine.title === '' || !Array.isArray(routine.tasks)) return null
  const tasks = routine.tasks.filter(one => typeof one === 'string' && /^[a-z0-9-]{1,80}$/.test(one)).slice(0, 3)
  return tasks.length === 0 ? null : { title: routine.title, tasks }
}

/**
 * What a hand reports back, `[{ id, ok, why, text, back }]`, read safely: the words it sent and those it could not, by id, and
 * (B768) the answer of a lookup of the limits (`texts`, by its `usage:` id, 20000 characters at most). B880: `back` the
 * words it gives back unsent (the app gave no answer in time, or its process cannot call tools): they wait again, no try spent.
 * B891: `doubt` those of them whose call gave no answer (`doubt: true`; a B880 mod says it only in its why): it may have acted.
 */
export function handResults(body) {
  const list = Array.isArray(body?.results) ? body.results : []
  const sent = []
  const failed = []
  const back = []
  const doubt = []
  const why = {}
  const texts = {}
  for (const one of list) {
    if (one === null || typeof one !== 'object' || typeof one.id !== 'string' || one.id.length > 200) continue
    if (one.ok === true) {
      sent.push(one.id)
      if (one.id.startsWith('usage:') && typeof one.text === 'string') texts[one.id] = one.text.slice(0, 20_000)
    } else if (one.back === true) {
      back.push(one.id)
      if (one.doubt === true || /gave no answer/.test(String(one.why ?? ''))) doubt.push(one.id)
    } else {
      failed.push(one.id)
      why[one.id] = String(one.why ?? 'not sent').slice(0, 300)
    }
  }
  return { sent, failed, back, doubt, why, texts }
}
