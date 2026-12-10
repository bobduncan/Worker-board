// B468: every step gets an effort level at its refine, and the worker that takes it runs at that level. The person,
// 2026-10-21 (I52): "in order to save tokens, i need a task, before it's picked up to evaluate what effort level it
// needs. the worker will adjust to this new effort level". The partner gives the level with a one-line reason at the
// refine (roles/partner.md); a step without one counts as medium. A chat cannot set its own effort (the app refuses
// that), so the board asks the main chat, which sets the worker's chat with the app's set_session_effort
// (roles/main.md), as for the partner's high effort mode (src/partnerEffort.mjs). The app keeps each chat's effort in
// its own file of the chat, so the board sees when it is set. The app applies a new effort from the chat's next turn
// on, so the step's line to the worker waits until it is set, a few minutes at most.
//
// Model per step (the token-saving plan, step 2; the person, 2026-10-23: "workers Sonnet by default, Opus only for
// steps the Advisor marks hard (architecture, the board's core, unclear bugs)"). A step names its model family at the
// refine too, `Model: sonnet|opus` with a one-line reason; a step without one counts as sonnet. The app's model ids come
// from the settings (`models`), never from the code: for a family without an id the board sets the effort only, as
// B468 did. The main chat sets both in one word ("set model and effort") with set_session_model and
// set_session_effort (B755: a running chat's Workers mod sets them by code first, src/hands.mjs; the main chat only
// when none did within a minute), and the step's line waits until both are read back: from the app's file of the chat, or the
// model from the chat's answer after the word (its transcript names the model of each answer, as for the partner,
// B352). Between steps a worker runs at its usual setting from the settings (`usualModel`, `usualEffort`: Sonnet,
// medium), never at what it ran at before.

import { blockersOpen } from './guards.mjs'
import { fixFirst, valueOf } from './item.mjs'
import { AGAIN_AFTER_MS, TRIES, passesBySelf } from './passing.mjs'
import { moveOf, roundOf } from './reportLines.mjs'

/** The levels, lowest first, as the app names them. */
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max']
/** A step refined without an effort counts as this one. */
export const DEFAULT_EFFORT = 'medium'
/** A worker's usual level between steps when the settings name none (`usualEffort`). */
export const USUAL_EFFORT = 'medium'
/** The model families a step may name, cheapest first; the app's id of each comes from the settings (`models`). */
export const MODELS = ['sonnet', 'opus']
/** A step refined without a model counts as this one. */
export const DEFAULT_MODEL = 'sonnet'
/** A worker's usual model family between steps when the settings name none (`usualModel`). */
export const USUAL_MODEL = 'sonnet'
/** A word to the main chat for the same setting of the same chat goes once in this time, also when it went untaken. */
export const AGAIN_MS = 30 * 60_000
/** The words the page says a level with. */
export const EFFORT_WORDS = { low: 'low', medium: 'medium', high: 'high', xhigh: 'extra high', max: 'max' }
/** The words the page says a model family with. */
export const MODEL_WORDS = { sonnet: 'Sonnet', opus: 'Opus' }

const REASON_MAX = 200
const LEVEL = /^\s*(low|medium|high|xhigh|x-high|extra[\s-]high|max)(?![\w-])/i
const FAMILY = /^\s*(sonnet|opus)(?![\w-])/i
const HOLDS = ['taken', 'in progress', 'waiting on you']
const LOST = ['expired', 'failed', 'dropped']

const byId = (a, b) => a.localeCompare(b, 'en', { numeric: true })
const levelOf = word => (/^(?:x-?high|extra[\s-]high)$/i.test(word) ? 'xhigh' : word.toLowerCase())
const plain = (name, prefix = '') => {
  const words = String(name ?? '').trim()
  return (prefix !== '' && words.toLowerCase().startsWith(prefix.toLowerCase()) ? words.slice(prefix.length) : words).trim().toLowerCase()
}
/** The reason after a level or family: "medium: why", "medium · why", "medium (why)". */
const reasonOf = (words, from) => words.slice(from).replace(/^[\s:·,;—–-]+/, '').replace(/^\((.*)\)\.?$/, '$1').trim()

/** A model as the app names it ("claude-sonnet-5-5"), in its family's word. */
export const familyOf = model => (typeof model !== 'string' || model === '' ? null : /opus/i.test(model) ? 'opus' : /sonnet/i.test(model) ? 'sonnet' : /haiku/i.test(model) ? 'haiku' : model)

/** Whether two of the app's model ids are the same model ("claude-x" and "claude-x[1m]" are). */
export const sameModel = (a, b) => typeof a === 'string' && typeof b === 'string' && a !== ''
  && a.replace(/\[[^\]]*\]$/, '').toLowerCase() === b.replace(/\[[^\]]*\]$/, '').toLowerCase()

/**
 * The effort given at a refine, "medium: a board fix in one hook, with tests" (also "medium · ...", "medium (...)"):
 * `{ ok: true, level, why, line }`, `line` as the store keeps it ("medium · a board fix ..."); a refusal `{ ok: false,
 * why }` without a level of the app's or without a reason; null when none was given.
 */
export function parseEffort(given) {
  if (given === undefined || given === null) return null
  const words = String(given).replace(/\s+/g, ' ').trim()
  if (words === '') return null
  const found = words.match(LEVEL)
  if (found === null) return { ok: false, why: `An effort starts with its level, ${EFFORTS.join(', ')}, then its reason in one line ("medium: a board fix in one hook, with tests").` }
  const level = levelOf(found[1])
  const why = reasonOf(words, found[0].length)
  if (why === '') return { ok: false, why: `Give the effort's reason after its level, in one line ("${level}: a board fix in one hook, with tests").` }
  if (why.length > REASON_MAX) return { ok: false, why: `Keep the effort's reason to one short line: at most ${REASON_MAX} characters, this one has ${why.length}.` }
  return { ok: true, level, why, line: `${level} · ${why}` }
}

/**
 * Model per step: the model given at a refine, "opus: a guard of the work store" (also "opus · ...", "opus (...)"):
 * `{ ok: true, family, why, line }`, `line` as the store keeps it ("opus · a guard ..."); a refusal `{ ok: false, why }`
 * without a family (sonnet or opus) or without a reason; null when none was given.
 */
export function parseModel(given) {
  if (given === undefined || given === null) return null
  const words = String(given).replace(/\s+/g, ' ').trim()
  if (words === '') return null
  const found = words.match(FAMILY)
  if (found === null) return { ok: false, why: `A model starts with its family, ${MODELS.join(' or ')}, then its reason in one line ("sonnet: a board fix in one hook, with tests").` }
  const family = found[1].toLowerCase()
  const why = reasonOf(words, found[0].length)
  if (why === '') return { ok: false, why: `Give the model's reason after its family, in one line ("${family}: a board fix in one hook, with tests").` }
  if (why.length > REASON_MAX) return { ok: false, why: `Keep the model's reason to one short line: at most ${REASON_MAX} characters, this one has ${why.length}.` }
  return { ok: true, family, why, line: `${family} · ${why}` }
}

/** A step's line of `name`: its own section's, else its refine block's "<name>: ..." line, or null. */
function lineOf(item, name) {
  const own = (item?.sections?.get(name) ?? []).map(one => one.trim()).find(Boolean)
  if (own !== undefined) return own
  const head = new RegExp(`^${name}:\\s*`)
  const inBlock = (item?.sections?.get('Refined') ?? []).map(one => one.trim()).find(one => head.test(one) && one.replace(head, '') !== '')
  return inBlock === undefined ? null : inBlock.replace(head, '')
}

/**
 * B544, the fix of X9: what a chat's card says of the effort its chat runs at, as the app's file of the chat says it:
 * `appEffort` where the card has that field (the partner's, whose `effort` is its high effort mode, B352), else
 * `effort`; an object is read for its `level`, as effortOf gives one (an object without one is said as it is). Null
 * when the card says nothing.
 */
export function effortSaid(chat) {
  if (chat === null || typeof chat !== 'object') return null
  const said = Object.hasOwn(chat, 'appEffort') ? chat.appEffort : chat.effort
  return said !== null && typeof said === 'object' && typeof said.level === 'string' ? said.level : said ?? null
}

/** B544: the level a chat runs at (one of EFFORTS), or null when its card says none or one the board does not know. */
export function chatEffort(chat) {
  const said = effortSaid(chat)
  return typeof said === 'string' && EFFORTS.includes(said) ? said : null
}

/**
 * A step's effort: `{ level, why, isSet }`, from its Effort section, else its refine block's Effort line; a step without
 * one (or with one the board cannot read) counts as medium, `isSet` false.
 */
export function effortOf(item) {
  const read = parseEffort(lineOf(item, 'Effort'))
  return read?.ok === true ? { level: read.level, why: read.why, isSet: true } : { level: DEFAULT_EFFORT, why: null, isSet: false }
}

/**
 * Model per step: a step's model family, `{ family, why, isSet }`, from its Model section, else its refine block's Model
 * line; a step without one (or with one the board cannot read) counts as sonnet, `isSet` false.
 */
export function modelOf(item) {
  const read = parseModel(lineOf(item, 'Model'))
  return read?.ok === true ? { family: read.family, why: read.why, isSet: true } : { family: DEFAULT_MODEL, why: null, isSet: false }
}

/**
 * The call with `key` taken out of a line of `what` or of `questions` (a list, or lines in one text) that `pattern`
 * matches, for a chat whose work tool has no such field yet; the call as it is when it has the field or no such line.
 */
function withLine(body, key, pattern) {
  if (body[key] !== undefined) return body
  for (const list of ['what', 'questions']) {
    const all = Array.isArray(body[list]) ? body[list] : typeof body[list] === 'string' ? body[list].split('\n') : null
    if (all === null) continue
    const at = all.findIndex(one => pattern.test(String(one ?? '').trim()))
    if (at < 0) continue
    return { ...body, [key]: String(all[at]).trim().replace(/^(?:[-*]\s+)?[A-Za-z]+:\s*/, ''), [list]: all.filter((one, index) => index !== at) }
  }
  return body
}

/**
 * The effort out of a call: its `effort`, else (a chat whose work tool has no field effort yet) a line of `what` or of
 * `questions` (a list, or lines in one text) that starts with "Effort:", taken out of that list. The call as it is when
 * it gives none.
 */
export const withEffort = body => withLine(body, 'effort', /^(?:[-*]\s+)?Effort:\s*\S/i)

/**
 * Model per step: the model out of a call, as `withEffort`: its `model`, else a line of `what` or of `questions` that
 * starts with "Model:" and a family ("Model: opus: a guard"), taken out of that list. A line "Model: ..." that names no
 * family is what we build, and stays.
 */
export const withModel = body => withLine(body, 'model', /^(?:[-*]\s+)?Model:\s*(?:sonnet|opus)(?![\w-])/i)

/** The newest word that set `chat`'s model and effort, or undefined; B820: with `session`, only a word for that app session. */
export const lastWord = (sent, chat, prefix = '', session = null) => sent.findLast(message => message.command === 'worker-effort' && plain(message.about, prefix) === plain(chat, prefix)
  && (session === null || sessionOf(message) === null || sessionOf(message) === session))

/** Whether a word asked for `level` and the model id `model` (null: no model, the effort alone). */
export const sameTarget = (word, level, model) => word.effort === level && (word.model ?? null) === (model ?? null)

/**
 * B1207 (X26 back): a step's setting as the app names it, `{ model, effort }`: the settings' id of its model family (null when
 * the settings name none) and its effort. The hand-over keeps it on its envelope (`wants`), whether or not it had to set it.
 */
export function settingOf(item, models = {}) {
  if (item === undefined || item === null) return null
  return { model: models[modelOf(item).family] ?? null, effort: effortOf(item).level }
}

/**
 * B1207: whether a setting a hand-over asked (`{ model, effort }`; a model null: the effort alone, as a set for a chat that ran
 * the model already) is `level` and the model id `model`.
 */
export const sameSetting = (handed, level, model) => handed?.effort === level && ((handed.model ?? null) === null || (model ?? null) === null || sameModel(handed.model, model))

/**
 * B1207 (X26 back: B1196 was handed at medium at 15:50 and its Effort became high at 16:12; no word went): the setting a step's
 * hand-over asked for: its envelope's `wants` (the step's whole setting then), else its `set` or `asked`, else the set word written
 * for it (`envelope`, also one Main's model made: then the envelope's own set and asked are cleared, `setByMain`). Null when none
 * says it (an envelope of before `wants` for a chat that ran the step's setting already).
 */
export function handedSettingOf(envelope, sent = []) {
  if (envelope === undefined || envelope === null) return null
  const own = envelope.wants ?? envelope.set ?? envelope.asked ?? null
  if (own !== null && typeof own.effort === 'string') return { model: own.model ?? null, effort: own.effort }
  const word = sent.find(one => one?.command === 'worker-effort' && one.envelope === envelope.id && typeof one.effort === 'string')
  return word === undefined ? null : { model: word.model ?? null, effort: word.effort }
}

/**
 * T8.5 step 6: the plan's words that go: none for a worker on the hand-over sequence (its envelope's `set` sets it at its hand-over),
 * except (B1207, X26 back) a word for a held step whose setting changed after its hand-over (`changed`): no envelope comes for that;
 * nor (B1282, X207) for a held step's setting lost after its read-back (`lost`).
 */
export const planWordsFor = (words, lanes = []) => words.filter(word => word.changed === true || word.lost === true || lanes.find(lane => lane.name === word.chat)?.onSequence !== true)

/** B1282: whether the app's file of `lane`'s chat shows the setting `word` asked (an effort it says; the model where the word names one). */
const showsSetting = (lane, word) => chatEffort(lane) !== null && chatEffort(lane) === word.effort && ((word.model ?? null) === null || sameModel(lane.model, word.model))

/**
 * B1282 (X207: Worker 3 was set to opus · high for B1279 at 23:50 by Main and read back; the account move at 00:00 brought back the other
 * account's record of it, sonnet · medium, and nothing asked again): the newest time the board saw `step`'s setting (`level`, the model id
 * `model`) on its worker, `{ at, how }`, or null. Read back: its hand-over envelope set by Main's model (`setByMain`, the hand-over pass saw
 * the worker run at it: at its take) or one that needed no set (its `wants`, no set and nothing asked: the app's file showed it), a set word for the step met by the sweep (`met`, at its close), or one the hand-over pass saw met
 * after it went (`readBackAt`, readBackMarkOf). A hand's set alone is no read-back (the app's file may not show it yet).
 */
export function readBackOf({ envelope, handed, words = [], step, level, model, since = null }) {
  const found = []
  // Chat 1's review 3: also a hand-over that needed no set (the app's file showed its whole setting, `wants`, when it went: no set, nothing asked).
  const isNoSet = envelope?.state === 'delivered' && (envelope.wants ?? null) !== null && (envelope.set ?? null) === null && (envelope.asked ?? null) === null
  if ((envelope?.setByMain === true || isNoSet) && sameSetting(handed, level, model)) found.push({ at: [envelope.takenAt, envelope.deliveredAt, envelope.at].find(Number.isFinite), how: 'its hand-over' })
  for (const word of words) {
    if (word?.forStep !== step || !sameTarget(word, level, model) || (Number.isFinite(envelope?.at) && word.at < envelope.at) || (Number.isFinite(since) && word.at < since)) continue
    if (word.state === 'dropped' && word.met === true && Number.isFinite(word.closedAt)) found.push({ at: word.closedAt, how: 'a set word' })
    if (Number.isFinite(word.readBackAt)) found.push({ at: word.readBackAt, how: 'a set word' })
  }
  return found.filter(one => Number.isFinite(one.at)).sort((a, b) => a.at - b.at).at(-1) ?? null
}

/**
 * B1282: the hand-over pass's read-back of a word Main took: the id of `lane`'s newest set word when it is for a step (`forStep`), taken
 * or delivered, not read back yet, for this app session, and the app's file of the chat shows its setting now; else null. The pass marks it
 * `readBackAt`, so a later loss of that setting is known as one (readBackOf).
 */
export function readBackMarkOf(lane, sent = []) {
  if (lane === undefined || lane === null) return null
  const newest = sent.filter(one => one?.command === 'worker-effort' && one.about === lane.name && Number.isFinite(one.at)).sort((a, b) => a.at - b.at).at(-1)
  if (newest === undefined || typeof newest.forStep !== 'string' || Number.isFinite(newest.readBackAt) || !['taken', 'delivered'].includes(newest.state)) return null
  if (lane.appSession != null && sessionOf(newest) !== null && sessionOf(newest) !== lane.appSession) return null
  return showsSetting(lane, newest) ? newest.id : null
}

/**
 * Check 2026-11-14 (chat 1, both lenses; re-check): a changed word the sweep dropped as moot (its step no longer wants it, or is no
 * longer that worker's; `moot` kept on the closed word). It never set anything and its purpose may come back: no ask, no dedupe and
 * no change's first word, so a change, a change back and a change again gets its word at once. An expired or failed word is not
 * one: it stays under the half hour's hold and goesAgain (a re-ask each pass, a restarting clock, a second word beside a retry copy).
 */
export const isMootChanged = word => word?.changed === true && word.state === 'dropped' && word.moot === true

/**
 * B1207: the time of a step's newest History line that refined it in a minute after `after`'s, or
 * null: the change's time while no word for it was written yet (the first word's time counts from then on, so a later refine that
 * changes nothing does not move the clock), or with no main chat. The newest, so an earlier refine that changed nothing never starts
 * it early (verifier 3).
 */
// B1715 (entry 21): a refine is its round words (reportLines.mjs `roundOf`: "refined, round <n>" or "refined is ready", with or without a
// why) or a move to refined (`moveOf`), never "→ refined" in a checkpoint, a plan or a why. Failing would look like: the clock of a changed
// model or effort starts from a checkpoint's minute (its word goes later than it should); or a real refine not seen (the word goes early).
const STAMP_PARTS = /^-\s+(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})(?::(\d{2}))?\s/
const isRefineLine = line => roundOf(line) !== null || moveOf(line)?.to === 'refined'
export function refinedAtOf(item, after) {
  const times = (item?.sections?.get('History') ?? []).filter(isRefineLine).map(line => STAMP_PARTS.exec(line)).filter(Boolean)
    .map(([, y, mo, d, h, mi, s]) => new Date(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s ?? 0)).getTime())
    // A line's whole minute: one in the same minute as `after` is the refine that led to it (B1207 review 1), so only later minutes count.
    .filter(at => at > Math.floor(after / 60_000) * 60_000)
  return times.length === 0 ? null : Math.max(...times)
}

/**
 * B813 (X2: the word of 23:13 that set Worker 4 back to its usual setting failed, "The app has not reported its model
 * list yet; try again in a moment", while the board went off for 28 minutes; back on, the word was too old for the
 * outbox to try again, and this half hour's dedupe held a new one, so nothing went): whether a word that failed for good
 * for a reason that passes by itself (passing.mjs) lets a new word for its setting go within the half hour, a minute
 * after it failed, while the words for that setting failed fewer than TRIES times in a row. `words`: the chat's
 * worker-effort words, oldest first.
 */
export function goesAgain(word, words, now) {
  if (word?.state !== 'failed' || word.retriedAs !== undefined || word.final === true || !passesBySelf(word.why)) return false
  if (!(Number.isFinite(word.failedAt) && now - word.failedAt >= AGAIN_AFTER_MS)) return false
  let failed = 0
  for (let at = words.length - 1; at >= 0 && words[at].state === 'failed' && sameTarget(words[at], word.effort, word.model ?? null); at -= 1) failed += 1
  return failed < TRIES
}

/** Model per step: a model id the settings may name, plainly: "claude-..." ("claude-opus-5-5", "claude-opus-5-5[1m]"). */
export const MODEL_ID = /^claude-[\w.:-]{1,73}(?:\[[\w.-]{1,20}\])?$/

/**
 * Model per step: the settings' `models` as the board uses them: both families with an id of the app's ("claude-..."),
 * `{ sonnet, opus }`, or `{}` (the board sets the effort alone, as B468 did) with `problem`, one line that says why,
 * when the settings name them otherwise. None given is no problem.
 */
export function modelIds(given) {
  if (given === undefined || given === null) return { models: {}, problem: null }
  const isObject = typeof given === 'object' && !Array.isArray(given)
  const ids = isObject ? MODELS.map(family => (typeof given[family] === 'string' ? given[family].trim() : '')) : []
  // 2026-10-24: no chat runs Fable without the person's yes ("maximum run opus"): the settings never name it.
  if (ids.some(id => /fable/i.test(id))) return { models: {}, problem: 'the settings\' "models" never name a Fable model (the person, 2026-10-24: "maximum run opus"): the board sets the workers\' effort only until they name Sonnet and Opus' }
  if (isObject && ids.every(id => MODEL_ID.test(id)) && Object.keys(given).every(key => MODELS.includes(key))) return { models: Object.fromEntries(MODELS.map((family, at) => [family, ids[at]])), problem: null }
  return { models: {}, problem: `the settings' "models" must name both ${MODELS.map(one => `"${one}"`).join(' and ')}, each with the app's model id ("claude-..."): the board sets the workers' effort only until it does` }
}

/**
 * Model per step: the settings' part for the workers' model and effort (config.json `models`, `usualModel`,
 * `usualEffort`): `{ models, usual: { model, effort } }`, `models` both families' ids or none (`modelIds`), the usual
 * setting Sonnet and medium unless the settings say another.
 */
export function runSettings(config = {}) {
  const { models } = modelIds(config.models)
  const model = MODELS.includes(config.usualModel) ? config.usualModel : USUAL_MODEL
  const effort = EFFORTS.includes(config.usualEffort) ? config.usualEffort : USUAL_EFFORT
  return { models, usual: { model, effort } }
}

/**
 * The word that asks the main chat (`to`) to set `chat` (its app session `session` when the board knows it) to the
 * model id `model` and the effort `level`, for `step` (null: back to its usual setting, `usual` and `usualModel`), and
 * `why`. Without a model id (the settings name none for the family) it is B468's word, the effort alone. One message
 * of the outbox.
 */
export function effortWords({ to, chat, session, level, model = null, usual, usualModel = null, step, why, probe = false, changed = false, lost = false, forModel = false }) {
  const id = typeof session === 'string' && /^[\w-]{1,80}$/.test(session) ? [`Session: ${session}`] : []
  const forStep = step === null ? [] : [`Step: ${step}`]
  const text = model === null
    ? ['set effort', `Chat: ${chat}`, `Effort: ${level}`, ...id, ...forStep, `Why: ${why}`]
    : ['set model and effort', `Chat: ${chat}`, ...id, ...forStep, `Model: ${model}`, `Effort: ${level}`, `Why: ${why}`]
  return {
    to, ask: null, step: null, title: null, version: null, verdict: null, command: 'worker-effort', about: chat, effort: level, model, usual, usualModel, forStep: step,
    session: id.length === 0 ? null : session,
    ...(probe === true ? { probe: true } : {}),
    // B1207: a step's setting that changed after its hand-over (`changed`); while the app refuses the hands, for Main's model (`forModel`).
    ...(changed === true ? { changed: true } : {}),
    // B1282: a held step's setting lost after its read-back (`lost`).
    ...(lost === true ? { lost: true } : {}),
    ...(forModel === true ? { forModel: true } : {}),
    text: text.join('\n'),
  }
}

/** B820: the app session a word named: its `session`, else (a word of before) the "Session:" line of its text, or null. */
const sessionOf = word => (typeof word.session === 'string' && word.session !== '' ? word.session : /^Session: (\S+)$/m.exec(String(word.text ?? ''))?.[1] ?? null)

const clockOf = ms => { const at = new Date(ms); return `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}` }

/**
 * B1160 (chat 1's decisions 2 and 3, 2026-11-11): since the app's update of 22:43 (5.1231.2) Claude Desktop refuses in auto mode
 * every set_session_model / set_session_effort call the Workers mod's own code makes: "Not run: in auto mode Claude Desktop
 * doesn't run this tool when a plugin's own code calls it. Have Claude make the call." A hand-over whose set word failed so failed
 * before its clear and its line, its step went back, came again a minute later (B1160, B1163 bounced) and the model was banned for
 * the worker. Such a refusal is no failure of the hand-over: nothing happened in the chat, so the board sends the envelope again
 * without its set (the worker runs on its current model; `asked` keeps what was asked, for the step's line), bans nothing, holds
 * nothing, and (handoverBoard.mjs) writes no more set words while the refusal stands. Never a way around the refusal itself.
 */
export const SET_REFUSED = /doesn't run this tool when a plugin's own code calls it|Have Claude make the call/i
/** Whether an envelope (or a set word) failed on that refusal: its outcome's set failed, or its own why, names it. */
export const isSetRefused = one => one?.refused === true || ((one?.outcome?.set === false || one?.state === 'failed') && SET_REFUSED.test(`${one?.outcome?.why ?? ''} ${one?.why ?? ''}`))

/**
 * B1160 (chat 1's decision 2; review 15, 16; verifier 2, 3, 15): whether the app refuses the board's set words now: of the set words a
 * hand answered (delivered by a hand, or refused, also one the sweep closed as refused), the newest answer by its time was a refusal
 * (`isSetRefused`). It stands until a hand is seen to set again (the probe, `probeWordOf`, or any hand's delivered set word), never on
 * a timer. Words that never reached the app (expired,
 * dropped otherwise, waiting) say nothing. While it stands the board writes no set word: an envelope goes without its set and keeps it
 * as `asked`, the effort plan and the Supervisor's and owner's words ask none.
 */
export function setsRefusedOf(sent, now = Date.now()) {
  const answerAt = one => [one.deliveredAt, one.failedAt, one.settledAt, one.at].find(Number.isFinite) ?? -Infinity
  // Verifier 2, 15: only a hand's answer counts (a word a hand took, src/hands.mjs `isHandTaken`): delivered by it, or the refusal. A word
  // Main's own take typed into its chat says nothing of the app's plugin calls; another failure ends nothing.
  const byHand = one => typeof one?.takenBy === 'string' && Number.isFinite(one.takenAt) && one.handTakenAt === one.takenAt
  const answered = (sent ?? []).filter(one => one?.command === 'worker-effort' && ((one.state === 'delivered' && byHand(one)) || isSetRefused(one)))
  const newest = answered.filter(one => answerAt(one) <= now + 60_000).sort((x, y) => answerAt(x) - answerAt(y)).at(-1) ?? null
  return newest !== null && isSetRefused(newest)
}

/**
 * B1160, chat 1's decision on how the refusal ends (verifier 3): a probe. While the refusal stands, at most once in PROBE_MS (counted from
 * the newest refusal, or the last probe) the board sends ONE set word that changes nothing: an idle worker's own model and effort. Its
 * hand's answer settles it (`setsRefusedOf`): delivered by the hand ends the refusal, refused keeps it. The board does not know the
 * app's version, so a new version does not bring it sooner. `{ dueAt, word }`: when the next probe is due (null without a refusal), and
 * the word to send now (null when none is due, one is still on its way, there is no main chat or no idle worker with a known setting).
 */
export const PROBE_MS = 24 * 60 * 60_000
export function probeOf({ sent = [], lanes = [], now, main = null, models = {}, usual = {} }) {
  if (!setsRefusedOf(sent, now)) return { dueAt: null, word: null }
  const words = sent.filter(one => one?.command === 'worker-effort')
  const answerAt = one => [one.deliveredAt, one.failedAt, one.settledAt, one.at].find(Number.isFinite) ?? -Infinity
  const lastRefusal = words.filter(isSetRefused).map(answerAt).reduce((a, b) => Math.max(a, b), -Infinity)
  const lastProbe = words.filter(one => one.probe === true).sort((a, b) => a.at - b.at).at(-1) ?? null
  const dueAt = Math.max(lastRefusal, lastProbe?.at ?? -Infinity) + PROBE_MS
  if (!Number.isFinite(dueAt) || now < dueAt || main === null) return { dueAt: Number.isFinite(dueAt) ? dueAt : null, word: null }
  if (lastProbe !== null && ['waiting', 'taken'].includes(lastProbe.state)) return { dueAt, word: null }
  // Round 3, item 6: only a setting a hand may set (a model id, never Fable, an effort it knows), so the probe is a hand word.
  // F5 review 15: never a worker whose hand-over waits, or that got a set word lately (Main may be setting it now).
  const isBusySetting = one => sent.some(word => (word?.command === 'handover' && word.to === one.name && word.state === 'waiting') || (word?.command === 'worker-effort' && word.about === one.name && now - word.at < 10 * 60_000))
  const lane = lanes.find(one => !one?.isMain && !one?.isLeftover && one?.state === 'free' && one.isRunning === true && !isBusySetting(one) && typeof one.model === 'string' && MODEL_ID.test(one.model) && !/fable/i.test(one.model) && chatEffort(one) !== null)
  if (lane === undefined) return { dueAt, word: null }
  const settings = runSettings({ models, usualModel: usual.model, usualEffort: usual.effort })
  return {
    dueAt,
    word: { to: main, chat: lane.name, session: lane.appSession ?? null, level: chatEffort(lane), model: lane.model, usual: settings.usual.effort, usualModel: settings.models[settings.usual.model] ?? null, step: null, why: `a check whether the app lets the board set again: ${lane.name}'s own setting, nothing changes`, probe: true },
  }
}

/**
 * What each worker should run at, and the words to the main chat that set it. `items` the store's items, `lanes` the
 * board's chats (`name`, `isMain`, `isLeftover`, `appSession`, `effort` and `model`: what the app's file of the chat
 * says, or null, and `lastAnswer`: the model of its last answer and when, `{ model, at }`, or null), `sent` the outbox, `main` the main chat's name (null: none on the board, so no
 * word), `skip` the names that are no workers (the partner and its helper), `models` the app's id of each model family
 * and `usual` the usual setting between steps (`runSettings`).
 *
 * A worker runs at the model and effort of the step it holds, else of the step it gets next (so a report followed by
 * the next step asks once), else at its usual setting once a word of the board changed it. The usual setting is the
 * settings' (Sonnet, medium), never what the chat ran at before. A word goes when the chat does not run at its setting
 * and the newest word for the chat is not one for that setting of the last half hour.
 *
 * What the chat runs on is read from the app's file of the chat, which the app writes on every change of the model
 * (its `commitSessionModel` saves the session); the chat's last answer counts only where the file names no model, and
 * only when it came after the newest word that set another model. A word for another setting still on its way (the
 * newest word that is not lost, of the last half hour, whose setting the file does not show yet) will change the chat
 * after any reading now: while it is, the step is not set.
 *
 * T8.5 step 6: no line waits here any more: a worker on the hand-over sequence gets its next step's model and effort
 * in its envelope (`set`, handoverBoard.mjs), which waits for the set word's done instead. An opus step's word goes only
 * once a word for another model on its way has been applied, and again each half hour; `waitsFor` says, for the lane,
 * that its next opus step waits for Opus. A chat whose effort the app's file does not say gets no word for a step that
 * is not an opus one: the board could not see it set. A family without a model id is not set: the word sets the effort
 * alone.
 *
 * `{ words: [{ to, chat, session, level, model, usual, usualModel, step, why }], runs: Map<chat, run> }`, `run` for the page: `{ level, model, usual, usualModel, step, why, modelWhy,
 * isSet, asked: { at, state } | null, waitsFor: { model, since, text } | null }` (`model` and `usualModel` families,
 * null when the settings name no model ids).
 */
export function effortPlan({ items, lanes = [], sent = [], now, main = null, prefix = '', skip = [], models = {}, usual = {}, refused = null, known = null }) {
  const words = []
  const runs = new Map()
  const settings = runSettings({ models, usualModel: usual.model, usualEffort: usual.effort })
  const hasModels = Object.keys(settings.models).length > 0
  const idOf = family => settings.models[family] ?? null
  const usualEffort = settings.usual.effort
  const usualFamily = settings.usual.model
  const usualId = idOf(usualFamily)
  // B1160: while the app refuses the board's set words, none is asked (each would only be refused again); the run says so.
  const isRefused = refused ?? setsRefusedOf(sent, now)
  const steps = [...(items?.values() ?? [])].filter(item => (valueOf(item, 'Kind') ?? 'step') === 'step')
  const owned = (item, name) => plain(valueOf(item, 'Owner'), prefix) === plain(name, prefix)
  const others = new Set(skip.filter(Boolean).map(name => plain(name, prefix)))
  for (const lane of lanes) {
    if (lane.isMain || lane.isLeftover || others.has(plain(lane.name, prefix))) continue
    const holding = steps.find(item => owned(item, lane.name) && HOLDS.includes(valueOf(item, 'State')))
    // The step it gets next, in the order its own pull takes them (fix first, then by id).
    // B567: a worker resting while its step waits on the person gets its next step: that one's setting counts.
    const working = holding !== undefined && valueOf(holding, 'State') !== 'waiting on you' ? holding : undefined
    const next = working ?? holding
      ?? steps.filter(item => owned(item, lane.name) && valueOf(item, 'State') === 'queued' && blockersOpen(item, { store: { items } }).length === 0)
        .sort((a, b) => fixFirst(a, b) || byId(valueOf(a, 'Id'), valueOf(b, 'Id')))[0]
    // B820, the fix of X110: a word counts only for the app session it named. A fresh chat under the same name (another
    // session, running the app's default) is not set by the word of the old one: it is asked again at the next reading.
    const mine = sent.filter(message => message.command === 'worker-effort' && plain(message.about, prefix) === plain(lane.name, prefix)
      && (lane.appSession == null || sessionOf(message) === null || sessionOf(message) === lane.appSession))
    const last = mine.at(-1)
    const live = mine.filter(message => !LOST.includes(message.state))
    // B1207 review 3 (lens 1): the words of its steps also from the step words the board keeps longer (`known`), so a change's time does
    // not move when its first word leaves the outbox's window.
    // Check 2026-11-14 (chat 1, nit): built only when a hand-over setting applies.
    const stepMineOf = () => known === null ? mine : [...new Map([...known, ...sent].filter(message => message?.command === 'worker-effort' && plain(message.about, prefix) === plain(lane.name, prefix)
      && (lane.appSession == null || sessionOf(message) === null || sessionOf(message) === lane.appSession)).map(message => [message.id ?? message, message])).values()].sort((a, b) => a.at - b.at)
    let stepMineKept = null
    const stepMine = () => (stepMineKept ??= stepMineOf())
    const current = typeof lane.effort === 'string' && EFFORTS.includes(lane.effort) ? lane.effort : null
    // The newest word on its way that the app's file does not show yet: it changes the chat after any reading now.
    const lastLive = live.at(-1)
    const shows = word => word.effort === current && ((word.model ?? null) === null || sameModel(lane.model, word.model))
    const onItsWay = lastLive !== undefined && now - lastLive.at < AGAIN_MS && !shows(lastLive) ? lastLive : null
    // The model it runs on: the app's file of the chat says it; only where the file names none, its last answer, when
    // that came after the newest word (not lost) that set another model.
    const runsOn = want => {
      if (want === null) return true
      if (typeof lane.model === 'string' && lane.model !== '') return sameModel(lane.model, want)
      const since = live.findLast(word => (word.model ?? null) !== null && !sameModel(word.model, want))?.at ?? -Infinity
      return sameModel(lane.lastAnswer?.model, want) && Number.isFinite(lane.lastAnswer?.at) && lane.lastAnswer.at > since
    }
    const step = next === undefined ? null : valueOf(next, 'Id')
    // B1160 review 4, verifier 10, 14: a step that went to this worker is judged by its own newest envelope: without its set (`asked`) its
    // gap is known and quiet whatever the refusal says now; with its set it is no gap of the refusal's. A step not handed yet follows
    // the refusal as it stands.
    const ownEnvelope = step === null ? undefined : (known ?? sent).filter(one => one?.command === 'handover' && plain(one.to, prefix) === plain(lane.name, prefix) && one.step === step && Number.isFinite(one.at)).sort((a, b) => a.at - b.at).at(-1)
    const effort = next === undefined ? null : effortOf(next)
    const model = next === undefined ? null : modelOf(next)
    const level = effort?.level ?? usualEffort
    const family = model?.family ?? usualFamily
    const id = idOf(family)
    // B1207 (X26 back): the setting the step's hand-over asked, and whether the step wants another one since (a refine round, the
    // goal guard): a held step handed at one setting that now wants another gets its own word, also on the sequence and while the
    // app refuses the hands (then for Main's model). The quiet gap covers only the setting its envelope asked, never a newer one.
    const handedAs = ownEnvelope === undefined || holding === undefined || ownEnvelope.state !== 'delivered' ? null : handedSettingOf(ownEnvelope, known ?? sent)
    // Review 1 (lens 1, 2; verifier 1): once a changed word went for it, the step stays changed (a change back to the hand-over's setting,
    // also after Main set the new one, gets its word and its own clock). The setting before this change: the newest changed word for
    // another setting, else the hand-over's.
    const changedWords = handedAs === null ? [] : stepMine().filter(word => word.changed === true && word.forStep === step && word.at >= ownEnvelope.at)
    const other = changedWords.filter(word => !sameTarget(word, level, id)).at(-1)
    const isChanged = handedAs !== null && (!sameSetting(handedAs, level, id) || other !== undefined)
    const before = other === undefined ? handedAs : { model: other.model ?? null, effort: other.effort }
    const beforeAt = other === undefined ? ownEnvelope?.at : other.at
    const isQuietGap = ownEnvelope === undefined ? isRefused : (ownEnvelope.set ?? null) === null && (ownEnvelope.asked ?? null) !== null && !isChanged
    // A word on its way for this very setting is no word against it.
    const against = onItsWay !== null && !sameTarget(onItsWay, level, id) ? onItsWay : null
    // Back to the usual setting only after a word of the board changed it, and only when it does not run at it: a
    // setting the person chose by hand after a word back arrived is left alone (a word back that was lost goes again).
    // A word of before the settings' usual one (another level, or no model) was no word back.
    if (effort === null) {
      const isUsual = against === null && current === usualEffort && runsOn(usualId)
      const wasBack = last !== undefined && sameTarget(last, usualEffort, usualId)
      if (last === undefined || current === null || isUsual || (wasBack && !LOST.includes(last.state))) continue
    }
    // B813: a word for it that failed for a passing reason asks for it no longer.
    // B1207 review 5: a changed setting's word the app refused (a hand's, before the refusal was known) asks for it no longer either.
    const asked = last !== undefined && sameTarget(last, level, id) && now - last.at < AGAIN_MS && !goesAgain(last, mine, now) && !(isChanged && isSetRefused(last)) && !isMootChanged(last) ? last : null
    const isModelSet = against === null && runsOn(id)
    const isSet = isModelSet && current === level
    // Model per step: an opus step is asked for even when the app's file names no effort; the lane says it waits for Opus.
    const isStrict = step !== null && hasModels && family === 'opus'
    const who = holding === undefined ? `${lane.name}'s next step` : `${lane.name}'s step`
    const why = step === null ? `${lane.name} holds no step now: back to its usual ${id === null ? 'level' : 'setting'}`
      : id === null ? `${step} is ${who}; ${effort.isSet ? `its refine says ${level} (${effort.why})` : `its refine gives no effort, so ${level}`}`
        : `${step} is ${who}; model ${family} (${model.isSet ? model.why : 'its refine gives none'}), effort ${level} (${effort.isSet ? effort.why : 'its refine gives none'})`
    // An opus step's word waits while a word for another model is on its way, so the reading after both is right (the
    // main chat sets them in their order).
    const isAgainstModel = against !== null && (against.model ?? null) !== null && !sameModel(against.model, id)
    const canAsk = (isChanged || (!isRefused && !isQuietGap)) && main !== null && !isSet && asked === null && (isStrict ? !isAgainstModel : current !== null)
    // B1207: since when the step wants its new setting: the first word written for it since the setting before it (the reading that saw
    // the change; kept in `known`, so it stays put), else (no word yet, or no main chat) the step's newest refine line since then, else
    // the setting before it's time (review 3: never now, which would restart the clock at every reading; verifier 3: never an earlier
    // refine that changed nothing).
    const firstWord = !isChanged ? undefined : stepMine().find(word => !isMootChanged(word) && word.forStep === step && sameTarget(word, level, id) && word.at >= beforeAt && word.envelope === undefined && word.at <= now)
    const changedAt = !isChanged ? null : firstWord?.at ?? refinedAtOf(next, beforeAt) ?? beforeAt
    // Check 2026-11-14 (chat 1): "its hand-over asked" is the hand-over's setting; an earlier change is named apart ("then ... at HH:MM").
    const wordsOf = setting => setting === null ? null : [(setting.model ?? null) === null ? null : familyOf(setting.model), setting.effort].filter(Boolean).join(' · ')
    const handedWords = wordsOf(handedAs)
    const thenWords = other === undefined ? null : wordsOf(before)
    const changedWhy = `${step} changed after its hand-over (asked ${handedWords} at ${clockOf(ownEnvelope?.at)}${thenWords === null ? '' : `, then ${thenWords} at ${clockOf(beforeAt)}`}, now ${id === null ? level : `${family} · ${level}`})`
    // Only a step it does not hold yet waits for Opus: one it holds already is set as soon as can be.
    let waitsFor = null
    if (isStrict && !isModelSet && holding === undefined && !isQuietGap) {
      const since = mine.find(word => word.forStep === step && sameTarget(word, level, id))?.at ?? null
      const reason = main === null ? 'there is no main chat (or no Workers mod) to set it'
        : isAgainstModel ? `the word to set it to ${MODEL_WORDS[MODELS.find(one => sameModel(idOf(one), against.model))] ?? against.model} first is not applied yet`
          : since === null ? 'the main chat is asked to set it'
            : 'the main chat was asked, and the app does not say Opus yet'
      waitsFor = { model: 'opus', since, text: `${step} waits for Opus${since === null ? '' : ` since ${clockOf(since)}`}: ${reason}; it goes once ${lane.name} runs on Opus.` }
    }
    // B1282 (X207): a held step whose setting the board read back on its worker, which the app's file now shows otherwise (an account
    // move brought another record of the chat, a setting changed by hand): lost. One set word for it at once, past the half hour's hold of
    // the word that set it, the sequence and the refusal (then for Main's model), as B1207's changed word. Chat 1's review 1: none while a lost
    // word since the newest read-back is on its way (not expired, failed or dropped); one that never reached Main asks again under the half
    // hour's hold, as B1207's (X207: Main took nothing from 00:00 to 00:19, the word kept 10 min expired), and one the app refused at once,
    // for Main's model. Only on a definite reading (an effort or a model the file names that differs), never while a word for another
    // setting is on its way. A changed step (B1207) counts too, read back at its new setting (minor: its words only, its hand-over asked another).
    // A changed step: only its words since the setting before this change (a change back to the hand-over's setting is no loss of it).
    const readBack = holding === undefined || step === null ? null : readBackOf({ envelope: isChanged ? null : ownEnvelope, handed: handedAs, words: stepMine(), step, level, model: id, since: isChanged ? beforeAt : null })
    const isOtherReading = (current !== null && current !== level) || (id !== null && typeof lane.model === 'string' && lane.model !== '' && !sameModel(lane.model, id))
    const isLost = readBack !== null && !isSet && against === null && isOtherReading
    const lostWords = !isLost ? [] : stepMine().filter(word => word.lost === true && word.forStep === step && word.at >= readBack.at && word.at <= now && !(word.state === 'dropped' && word.moot === true)).sort((a, b) => a.at - b.at)
    const lostWord = lostWords.at(-1)
    const isLostOnItsWay = lostWords.some(word => !LOST.includes(word.state))
    const canAskLost = isLost && !isLostOnItsWay && main !== null && (lostWord === undefined || isSetRefused(lostWord) || now - lostWord.at >= AGAIN_MS)
    const runsWords = `${familyOf(lane.model) ?? 'a model not known'} · ${current ?? 'effort not known'}`
    runs.set(lane.name, {
      level, model: hasModels ? family : null, usual: usualEffort, usualModel: hasModels ? usualFamily : null, step, why: effort?.why ?? null, modelWhy: model?.why ?? null, isSet,
      asked: asked === null ? null : { at: asked.at, state: asked.state }, waitsFor, ...(isQuietGap && !isSet && !isLost ? { refused: true } : {}),
      ...(isChanged ? { changed: { from: handedAs, fromWords: handedWords, then: thenWords, thenAt: thenWords === null ? null : beforeAt, handedAt: ownEnvelope.at, at: changedAt } } : {}),
      // The loss's time: its word's (written at the reading that saw it), now while it is being written, else the read-back's (no main chat).
      ...(isLost ? { lost: { setAt: readBack.at, at: lostWords[0]?.at ?? (canAskLost ? now : readBack.at), runs: runsWords, asking: canAskLost, word: lostWord === undefined ? null : { at: lostWord.at, state: lostWord.state } } } : {}),
    })
    if (canAsk && isChanged) {
      words.push({ to: main, chat: lane.name, session: lane.appSession ?? null, level, model: id, usual: usualEffort, usualModel: usualId, step, changed: true,
        ...(isRefused ? { forModel: true } : {}), why: `${changedWhy}${isRefused ? "; the app no longer lets the board's code set it, so set it yourself" : ''}` })
    } else if (canAskLost) {
      words.push({ to: main, chat: lane.name, session: lane.appSession ?? null, level, model: id, usual: usualEffort, usualModel: usualId, step, lost: true,
        ...(isRefused ? { forModel: true } : {}),
        why: `${step} was set to ${id === null ? level : `${family} · ${level}`} at ${clockOf(readBack.at)} (read back) and ${lane.name} runs ${runsWords} again${isRefused ? "; the app no longer lets the board's code set it, so set it yourself" : ''}` })
    } else if (canAsk) words.push({ to: main, chat: lane.name, session: lane.appSession ?? null, level, model: id, usual: usualEffort, usualModel: usualId, step, why })
  }
  return { words, runs }
}
