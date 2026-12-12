// Reads the real files into texts, in the shape `buildState` takes. Everything outside this folder is read-only
// for the board, and a file that is missing or cannot be read comes back as null: the page shows it as unknown.

import { lstat, readFile, readdir, stat } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'

import { appChatsKeptName, boardChats, parseList, readAppChatList } from './appChats.mjs'
import { readAsks } from './asks.mjs'
import { allWords, forYou, queue } from './backlog.mjs'
import { projectFile } from './config.mjs'
import { chatFile, chatHomeOf, localFile, pictureHomeOf } from './projectPaths.mjs'
import { readHead } from './files.mjs'
import { listPictures, mentionedPaths } from './pictures.mjs'
import { movedTo, ownCard, ownCardKey } from './planLines.mjs'
import { conversationStart, readDeep, readTail } from './transcript.mjs'
import { storeBacklog } from './work/read.mjs'
import { readRecaps, recapVerdictsOf } from './recaps.mjs'
import { readGoalRecap } from './recapCard.mjs'

/** A transcript's name comes from a file another program wrote; only a plain id may become part of a path. */
const SAFE_ID = /^[A-Za-z0-9_-]+$/
const TEXT_BYTES = 512 * 1024
/** The longer look back is a large read, so its answer is kept for a while per transcript. */
const EARLIER_MS = 5 * 60_000
const PICTURES_MS = 60_000
const MOST_FOLDERS = 40
/** B113: the app adds a sample to the end of its usage file; the end of a file that grew large is enough. */
const USAGE_BYTES = 64 * 1024

const readText = async file => (await readHead(file, TEXT_BYTES))?.text ?? null

/**
 * A chat's card (a small JSON file its mod writes). A crash can leave the file longer than what was written, its end filled
 * with NUL bytes (2026-10-26: Worker 3's card, 627 bytes for 466 of JSON, torn at the PC's crash at 09:16): the board reads
 * it as the JSON it holds, or the chat's mod, its task and its off state were lost with it.
 */
const readCard = async file => (await readText(file))?.replace(/\u0000+$/, '') ?? null

/** B547: the first bytes of a transcript, enough for the lines its conversation starts with. */
const START_BYTES = 64 * 1024
const MOST_STARTS = 2000
/** B547: when each transcript's conversation began, once found: a transcript's start never changes. */
const startsKept = new Map()
async function conversationAt(file) {
  if (startsKept.has(file)) return startsKept.get(file)
  const head = await readHead(file, START_BYTES)
  const at = head === null ? null : conversationStart(head.text, head.isWhole)
  if (at !== null) {
    if (startsKept.size >= MOST_STARTS) startsKept.clear()
    startsKept.set(file, at)
  }
  return at
}

/**
 * B1502 (chat 1's review): the session the card of `id` says its chat moved to (`movedTo`), for the bridge's check of a chat's
 * first call after its clear. null only for no card (ENOENT) or a card that names no move; it THROWS for a card it cannot read
 * (Windows holds it, a torn or empty file, no card object, a `movedTo` that is no session id) or an id that is none, so the
 * caller never reads an unreadable card as the end of the chain. (The state's own `followMoves` stays lenient.)
 */
export async function readMove(claude, id) {
  if (!SAFE_ID.test(String(id ?? ''))) throw new Error('Not a session id.')
  let text
  try {
    text = await readFile(join(claude, 'chats', `${id}.json`), 'utf8')
  } catch (error) {
    if (error?.code === 'ENOENT') return null
    throw error
  }
  const raw = JSON.parse(text.replace(/\u0000+$/, ''))
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Not a card.')
  if (!('movedTo' in raw)) return null
  if (typeof raw.movedTo !== 'string' || !SAFE_ID.test(raw.movedTo) || raw.movedTo.length > 120) throw new Error('Not a session id.')
  return raw.movedTo
}

/**
 * Clear after each step: the session a chat goes on under, following the cards that say it moved, to the end of the chain.
 * G2 (2026-11-05): no cap on the hops (a copy 12 clears behind ended at a wrong session at eight); a seen set ends a loop.
 */
export async function followMoves(claude, id) {
  let current = id
  const seen = new Set([id])
  for (;;) {
    const next = movedTo(await readCard(join(claude, 'chats', `${current}.json`)))
    if (next === null || seen.has(next) || !SAFE_ID.test(next)) break
    seen.add(next)
    current = next
  }
  return current
}

/** B259: a thread of a brainstorm is read up to this; the board keeps the newest this many. */
const THREAD_BYTES = 64 * 1024
const MOST_THREADS = 50

/**
 * B259: the brainstorms' threads in the folder `folder` (the setting, inside the project), newest first, at most 50:
 * `{ path, text, at }`, the path as the setting names it. A folder that is not there holds none. T5.2 P3 (chat 1's review: an absolute
 * folder made every thread path absolute, and no Brainstorm action matched): `dir`, when given, is where the files are read
 * (the table's answer, `projectFile`); `folder` stays the stored prefix every thread path keeps.
 */
export async function readThreads(project, folder, dir = null) {
  // Focus 1: a whole path of its own (a copy's), else in the project.
  dir ??= isAbsolute(folder) ? folder : join(project, ...folder.split('/'))
  const names = (await readdir(dir).catch(() => [])).filter(name => /^[a-z0-9][a-z0-9-]*\.md$/.test(name))
  const found = await Promise.all(names.map(async name => ({ name, at: await stat(join(dir, name)).then(file => file.mtimeMs, () => null) })))
  const newest = found.filter(one => one.at !== null).sort((a, b) => b.at - a.at || b.name.localeCompare(a.name)).slice(0, MOST_THREADS)
  const read = await Promise.all(newest.map(async one => ({ path: `${folder}/${one.name}`, text: (await readHead(join(dir, one.name), THREAD_BYTES))?.text ?? null, at: one.at })))
  return read.filter(one => one.text !== null)
}

/**
 * Keeps each file's answer for `ttlMs` and lets one read run at a time, so the chats' look-backs (24 MB each)
 * never sit in memory together. `(file, now)` answers a promise of what `read(file)` gave.
 */
export function oneAtATime(read, ttlMs) {
  const kept = new Map()
  let turn = Promise.resolve()
  return (file, now) => {
    const before = kept.get(file)
    if (before !== undefined && now - before.at < ttlMs) return before.answer
    const answer = turn.then(() => read(file))
    turn = answer.catch(() => {})
    // Kept as a promise at once, so two reads of the board at the same moment share the one look back.
    kept.set(file, { at: now, answer })
    return answer
  }
}

const earlier = oneAtATime(readDeep, EARLIER_MS)
const picturesIn = new Map()
/**
 * B917 (X93): the paths each read of the store mentions, per read: the board's store keeper hands out the same read until
 * a change through the board or its 30 s, and the backlog view each rebuild made again for this took 6% of a core.
 */
const pathsOfRead = new WeakMap()

/** The paths the store's steps for the person and its queued steps mention, at most MOST_FOLDERS. */
function mentionedOf(config, work) {
  const key = `${config.pictureRoots}`
  const was = work !== null && typeof work === 'object' ? pathsOfRead.get(work) : undefined
  if (was?.key === key && was.size === work.items?.size) return was.paths
  const { backlog } = storeBacklog(work)
  const steps = [...forYou(backlog), ...queue(backlog)]
  const paths = [...new Set(steps.flatMap(step => mentionedPaths(allWords(step), config.pictureRoots)))].slice(0, MOST_FOLDERS)
  if (work !== null && typeof work === 'object') pathsOfRead.set(work, { key, size: work.items?.size, paths })
  return paths
}

/** The pictures in the folders the store's steps for the person and its queued steps point to, per mentioned path. */
async function pictureLists(config, work, now) {
  const paths = mentionedOf(config, work)
  const lists = {}
  await Promise.all(paths.map(async path => {
    const key = `${config.project}|${path}`
    const before = picturesIn.get(key)
    if (before === undefined || now - before.at >= PICTURES_MS) {
      picturesIn.set(key, { at: now, files: listPictures(pictureHomeOf(config), config.pictureRoots, path) })
    }
    lists[path] = await picturesIn.get(key).files
  }))
  return lists
}

/**
 * B315: when the Claude app last started: the app holds a lock in its own folder (the one above its chat list) from
 * its start, written then (`lockfile` on Windows, `SingletonLock` elsewhere). Null when that cannot be told.
 */
export async function appStartedAt(appSessions) {
  if (typeof appSessions !== 'string' || appSessions === '') return null
  const folder = dirname(appSessions)
  for (const name of ['lockfile', 'SingletonLock']) {
    const at = await lstat(join(folder, name)).then(file => file.mtimeMs, () => null)
    if (Number.isFinite(at)) return at
  }
  return null
}

/** The product plan's file (the setting `productPlan`, in the game's folder or the project's own while there is none), or null. */
export function productPlanFile(config) {
  const home = config.gameRepo === '' ? config.project : config.gameRepo
  return home === '' ? null : join(home, ...config.productPlan.split('/'))
}

/**
 * The recaps as the board reads them, one rule for the state build and a work call's fresh read (B1749): `{ goalRecap, recaps }`.
 * 2026-11-01: the focus goal's recap file (its Demo line, else the newest demo.json of the goal): ONE file counts, never two. B878: the
 * goals' recaps whose parts name the steps they show (src/recaps.mjs), with the person's rounds of feedback; of the focus goal only its
 * one file. A file it cannot read is left out (the build's way): no recap file, no recap.
 */
export async function readShownRecaps(config, goalsText) {
  const goalRecap = await readGoalRecap(config, goalsText).catch(() => null)
  const recaps = (await readRecaps(config, goalsText).catch(() => [])).filter(one => goalRecap === null || one.goal !== goalRecap.goal || one.path === goalRecap.path)
  return { goalRecap, recaps }
}

/**
 * B1749 (X93): the recap rows' standing verdicts read now (src/recaps.mjs `recapVerdictsOf` of `readShownRecaps`, the state build's own
 * rule: state.mjs `recapRows`), from the goal map as it is on disk, for a `work next` answered from the kept state: a verdict the person
 * just gave reaches its row words at once, without a whole rebuild inside the call. It never rejects: a file it cannot read is left out,
 * as the build does (`keptRows` below keeps the kept state's rows of such a recap).
 */
export async function recapRowsNow(config) {
  const goalsText = await readText(projectFile(config, 'goals'))
  return recapVerdictsOf((await readShownRecaps(config, goalsText)).recaps)
}

/**
 * B1749 (chat 1's review): the rows read now (`fresh`, `recapRowsNow`), and the kept state's rows (`kept`) of every recap the fresh read
 * has none of, by its path: a recap file Windows holds for a moment (a Send or a goal-map write renaming over it) or a goal map it could not
 * read then drops no verdict the kept state has; a recap just removed shows until the kept state is read again (60 s at most). PURE.
 */
export function keptRows(fresh, kept) {
  const now = Array.isArray(fresh) ? fresh : []
  const seen = new Set(now.map(row => row.path))
  return [...now, ...(Array.isArray(kept) ? kept : []).filter(row => !seen.has(row.path))]
}

/**
 * `readFolders()` answers the working folders (see folders.mjs). B296, B301: `readWork()` answers the work store (see
 * work/read.mjs, `storeKeeper`); undefined where the board has none. The backlog file is not read: it is the store's view.
 */
/**
 * B1790: the board's kept parse of the app's chat files (appChats.mjs `APP_CHATS_KEPT`), from the board's project folder (localFile); null
 * for a board with no project. Every reader of the account folders passes it, so the loop and the state thread keep the same file.
 * B1885: its name carries the parse version (appChats.mjs `appChatsKeptName`): a board on another parser keeps a file of its own.
 */
export const appChatsKeptOf = config => (typeof config?.project === 'string' && config.project !== '' ? localFile(config, appChatsKeptName()) : null)

export async function readSources(config, readFolders, now = Date.now(), readBranches = async () => null, readWork = async () => undefined, readAccount = async () => null) {
  // B1273: the Claude app's account and the board's (src/appAccount.mjs): the board's chats are read in the board's account.
  const account = await Promise.resolve(readAccount()).catch(() => null)
  // T5.2 A5 (chat 1's review, finding 8): the chats' things (their list, their cards and moves, the legacy asks the chats write) are in the
  // CHAT home's dot-claude folder, where the chats run and the Workers mod writes; today the project's.
  const claude = chatFile(config)
  // B173: the Advice & Chat tab shows the game plan, which the Advisor keeps in the game's repository. The trial's gap 2
  // (2026-10-24): a fresh project has no game folder yet, so its plans stand in the project's own folder, where the
  // partner writes them then (roles/partner.md, "The plan interview").
  const home = config.gameRepo === '' ? config.project : config.gameRepo
  const plan = home === '' ? null : join(home, ...config.gamePlan.split('/'))
  // Plan (2026-10-19): the product plan beside it, for the Vision tab.
  const productPlan = productPlanFile(config)
  const appFiles = new Set()
  // H1: and the chat files in the account folders it does not read, by app id (the person's other Claude account).
  const appElsewhere = new Map()
  const [listText, appChats, adviceText, folders, askTexts, goalsText, work, threadTexts, productPlanText] = await Promise.all([
    readText(join(claude, 'chats', 'list.json')),
    // B986: and the app id of every chat file read, for a lane's own chat (ownChat.mjs).
    // B1535: parsed, and kept by each file's stamp (appChats.mjs `readAppChatList`): the build takes these, not the files' texts.
    // B1790: and kept across restarts in the board's own file (a project-less board keeps none).
    readAppChatList(config.appSessions, appFiles, appElsewhere, { account: account?.board ?? null, keep: appChatsKeptOf(config) }),
    plan === null ? null : readText(plan),
    readFolders().catch(() => null),
    readAsks(join(claude, 'asks')),
    // B255: the goal map, beside the backlog; since B260 also the way to the next milestone.
    readText(projectFile(config, 'goals')),
    readWork(),
    // B259: the brainstorms' threads.
    readThreads(config.project, config.brainstorms, projectFile(config, 'brainstorms')),
    productPlan === null ? null : readText(productPlan),
  ])

  const found = boardChats(
    appChats,
    { project: chatHomeOf(config), ...parseList(listText ?? '') },
  ).filter(chat => !chat.isLeftover && SAFE_ID.test(chat.cliSessionId))
  // Clear after each step: a chat the Workers mod cleared goes on under a new session id, which its old card names
  // (`movedTo`). The app may still name the old one: the board follows the card, so the lane, its card and its
  // transcript are the chat's as it is now (`moved`, pairs of the old id and the new, for the state).
  const moved = []
  for (const chat of found) {
    const to = await followMoves(claude, chat.cliSessionId)
    if (to !== chat.cliSessionId) moved.push([chat.cliSessionId, to])
  }
  const movedTo = new Map(moved)
  const chats = found.map(chat => (movedTo.has(chat.cliSessionId) ? { ...chat, cliSessionId: movedTo.get(chat.cliSessionId) } : chat))

  const tails = {}
  const planLineTexts = {}
  // B152: when each card was last written: a card that says its chat left the list of chats says so since then.
  const planLineAt = {}
  // B547 (X48, X49, X61-X64): when each chat's conversation began: a clear the card lost still counts by it.
  const conversationAts = {}
  await Promise.all(chats.map(async ({ cliSessionId, name }) => {
    const file = join(config.transcripts, `${cliSessionId}.jsonl`)
    const tail = await readTail(file)
    conversationAts[cliSessionId] = tail === null ? null : await conversationAt(file)
    // A task may have started further back than the tail reaches, and so may a chat's look at the limits (B113).
    if (tail !== null) {
      const deep = await earlier(file, now).catch(() => null)
      tail.earlier = deep?.tasks ?? null
      tail.usage = deep?.usage ?? null
      // F9: the lines where its Workers mod was unloaded or restored (src/modGone.mjs).
      tail.mods = deep?.mods ?? null
    }
    tails[cliSessionId] = tail
    const card = join(claude, 'chats', `${cliSessionId}.json`)
    planLineTexts[cliSessionId] = await readCard(card)
    planLineAt[cliSessionId] = await stat(card).then(file => file.mtimeMs, () => null)
    // B210: a chat without the Workers mod writes its card itself, under its name; the mod's card goes first.
    if (planLineTexts[cliSessionId] === null && ownCardKey(name) !== '') {
      const own = join(claude, 'chats', 'own', `${ownCardKey(name)}.json`)
      const at = await stat(own).then(file => file.mtimeMs, () => null)
      const text = at === null ? null : await readCard(own)
      planLineTexts[cliSessionId] = text === null ? null : ownCard(text, at)
      planLineAt[cliSessionId] = planLineTexts[cliSessionId] === null ? null : at
    }
  }))

  const { goalRecap, recaps } = await readShownRecaps(config, goalsText)

  return {
    account, listText, appChats, appFiles: [...appFiles], appElsewhere: Object.fromEntries(appElsewhere), moved, planLineTexts, planLineAt, tails, conversationAt: conversationAts, adviceText, folders, askTexts, goalsText, threadTexts, productPlanText,
    pictureLists: await pictureLists(config, work, now),
    recaps,
    // 2026-11-01: the focus goal's recap file and the picture of each of its rows, for the recap card on the Focus page (src/recapCard.mjs).
    goalRecap,
    // B296, B301: the work store as it was read: the one source of the work.
    work,
    // B113: the file the app keeps for its own usage card. The board only reads it.
    usageText: (await readTail(config.usageHistory, USAGE_BYTES))?.text ?? null,
    // B315: when the app last started: a chat quiet since before then has not run since.
    appStartedAt: await appStartedAt(config.appSessions),
    // B110: the branches that are still there, to tell merged work from work whose branch is open.
    branches: await readBranches().catch(() => null),
    // When the game plan was last written.
    adviceAt: plan === null ? null : await stat(plan).then(file => file.mtimeMs, () => null),
    // Vision (2026-10-19): when the product plan was last written: a word to the partner about it is done once it changed.
    productPlanAt: productPlan === null ? null : await stat(productPlan).then(file => file.mtimeMs, () => null),
  }
}
