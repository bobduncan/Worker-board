// Source 1: the desktop app's list of chats, one JSON file per chat. The files are the app's own and can change
// shape, so every field is checked and a file that does not fit is left out.

import { createHash } from 'node:crypto'
import { mkdir, readFile, readdir, rm, stat } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'

import { readHead } from './files.mjs'
import { sweepBeside, writeUnflushed } from './write.mjs'

/** The app's chat files are about 200 KB. One far larger is not read. */
const CHAT_FILE_BYTES = 4 * 1024 * 1024

const text = value => (typeof value === 'string' ? value : null)
const number = value => (Number.isFinite(value) ? value : null)

/** The fields the board uses from one chat's file, or null when the text is not a chat. */
export function parseAppChat(fileText) {
  let raw
  try {
    raw = JSON.parse(fileText)
  } catch {
    return null
  }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null
  const title = text(raw.title)
  const cliSessionId = text(raw.cliSessionId)
  if (title === null || cliSessionId === null) return null

  const post = raw.postTurnSummary
  const summary = post !== null && typeof post === 'object'
    ? {
        category: text(post.status_category),
        detail: text(post.status_detail),
        needsAction: text(post.needs_action),
        // The app writes the summary a moment after a turn. One that names an older answer says nothing about now.
        isCurrent: text(post.summarizes_uuid) === null || text(raw.lastAssistantUuid) === null
          || post.summarizes_uuid === raw.lastAssistantUuid,
      }
    : null

  return {
    title,
    sessionId: text(raw.sessionId),
    cliSessionId,
    cwd: text(raw.cwd),
    isArchived: raw.isArchived === true,
    createdAt: number(raw.createdAt),
    lastActivityAt: number(raw.lastActivityAt),
    completedTurns: number(raw.completedTurns),
    // H2 (2026-11-05): a launch stub. The board's launch (`claude --desktop --resume`) made local_8f2378dd for Worker 2: an
    // adopted transcript (`fromCliTranscript` or `adoptedFromOtherSurface`) with no completed turn and no answer yet is a
    // copy of the CLI session, never the chat the title belongs to (the real one had 147 turns).
    isStub: (raw.fromCliTranscript === true || raw.adoptedFromOtherSurface === true) && !(number(raw.completedTurns) > 0) && text(raw.lastAssistantUuid) === null,
    // B468: the effort the chat runs at, as the app sets it (from its next turn on).
    effort: text(raw.effort),
    model: text(raw.model),
    summary,
  }
}

/**
 * `<project>\.claude\chats\list.json`: which chats are the project's (their titles start with `prefix`), and which
 * one is the main chat. B131: nothing is guessed. Without the file, or with one that is no JSON or names no prefix or
 * main chat, `problem` says so ('missing', 'broken', 'incomplete') and the board shows no chats until it is right.
 */
export function parseList(fileText) {
  if (typeof fileText !== 'string' || fileText.trim() === '') return { prefix: null, main: null, problem: 'missing' }
  let raw
  try {
    raw = JSON.parse(fileText.replace(/^\uFEFF/, ''))
  } catch {
    return { prefix: null, main: null, problem: 'broken' }
  }
  const named = value => (typeof value === 'string' && value.trim() !== '' ? value : null)
  const [prefix, main] = [named(raw?.prefix), named(raw?.main)]
  // B424: the partner's helper ("helper": its name), shown under the Advisor and never given a queue.
  const helper = named(raw?.helper)?.trim() ?? null
  // The supervisor (spec 2026-10-24): the chat whose sweeps look the board over ("supervisor": its name), no lane either.
  const supervisor = named(raw?.supervisor)?.trim() ?? null
  // The Product owner (2026-10-31, roles/product-owner.md): the chat that takes the person's talks ("owner": its name), no
  // lane either; while the list names none, the talks stay with the partner (src/talkPartner.mjs).
  const owner = named(raw?.owner)?.trim() ?? null
  // B547: "afterStep": "clear": the Workers mod clears a worker after each reported step, and the board keeps the account.
  const afterStep = raw?.afterStep === 'clear' ? 'clear' : null
  return { prefix, main, problem: prefix === null || main === null ? 'incomplete' : null, ...(helper === null ? {} : { helper }), ...(supervisor === null ? {} : { supervisor }), ...(owner === null ? {} : { owner }), ...(afterStep === null ? {} : { afterStep }) }
}

/**
 * A folder's path to compare: on Windows with "\" and in small letters, as the system treats them; on a Mac and Linux
 * with "/" and its own letters (B214).
 */
export const folderKey = (path, platform = process.platform) => (platform === 'win32'
  ? path.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase()
  : path.replace(/\/+$/, ''))

export function isInside(cwd, project, platform = process.platform) {
  if (cwd === null || project === '') return false
  const [inner, outer] = [folderKey(cwd, platform), folderKey(project, platform)]
  return inner === outer || inner.startsWith(`${outer}${platform === 'win32' ? '\\' : '/'}`)
}

const newestFirst = (a, b) => (b.lastActivityAt ?? 0) - (a.lastActivityAt ?? 0)
const oldestMade = (a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0)

/**
 * The chats that belong on the board: open, in the project, titled with the prefix. The main chat comes first, the
 * workers in the order they were made, and leftovers (a fork, an older chat of the same name) greyed at the end.
 */
export function boardChats(appChats, { project, prefix, main }) {
  // B131: without a prefix from the list of chats no chat is the project's.
  if (prefix === null || prefix === undefined) return []
  const mine = appChats
    .filter(chat => !chat.isArchived && isInside(chat.cwd, project) && chat.title.startsWith(prefix))
    .sort(newestFirst)

  // An app file can outlive its chat's new title; the newest file for a transcript is the true one. B1273: but never a launch
  // stub over the real chat of the same transcript (11-05: the board's failed wake made local_8f2378dd for Worker 2's transcript,
  // newer than the real local_f86ba0e4; the stub, a leftover, then hid the real chat and the worker read "Not running").
  const byTranscript = new Map()
  for (const chat of mine) {
    const kept = byTranscript.get(chat.cliSessionId)
    if (kept === undefined || (kept.isStub === true && chat.isStub !== true)) byTranscript.set(chat.cliSessionId, chat)
  }

  const named = [...byTranscript.values()].map(chat => ({
    name: chat.title.slice(prefix.length).trim(),
    title: chat.title,
    cliSessionId: chat.cliSessionId,
    appSessionId: chat.sessionId,
    cwd: chat.cwd,
    createdAt: chat.createdAt,
    lastActivityAt: chat.lastActivityAt,
    completedTurns: chat.completedTurns,
    isStub: chat.isStub === true,
    // The id the app's file holds (state.mjs gives the card's moved id as `cliSessionId`; the app can resume this one).
    ...(typeof chat.rawCliSessionId === 'string' ? { rawCliSessionId: chat.rawCliSessionId } : {}),
    effort: chat.effort ?? null,
    model: chat.model ?? null,
    summary: chat.summary,
  }))

  const names = new Set(named.map(chat => chat.name))
  const taken = new Set()
  const chats = named.map(chat => {
    const base = chat.name.match(/^(.*\S) \([^()]+\)$/)?.[1]
    const isCopy = base !== undefined && (base === main || names.has(base))
    // H2: a stub is a leftover and takes no name: the real chat of the title stays the title's chat, in any order.
    if (chat.isStub) return { ...chat, isMain: false, isLeftover: true }
    const isLeftover = isCopy || taken.has(chat.name)
    taken.add(chat.name)
    return { ...chat, isMain: !isLeftover && chat.name === main, isLeftover }
  })

  const rank = chat => (chat.isMain ? 0 : chat.isLeftover ? 2 : 1)
  return chats.sort((a, b) => rank(a) - rank(b) || oldestMade(a, b) || a.name.localeCompare(b.name))
}

async function list(dir) {
  try {
    return await readdir(dir, { withFileTypes: true })
  } catch {
    return []
  }
}

/** When a chat file's chat was last active, or 0. */
function activeAt(text) {
  try {
    const at = JSON.parse(text)?.lastActivityAt
    return Number.isFinite(at) ? at : 0
  } catch {
    return 0
  }
}

/**
 * Reads `<dir>\<account>\<organisation>\local_*.json`. A file that cannot be read or does not fit is left out.
 * B314: the app keeps one such folder per account it was signed in with, and shows only the chats of the account in
 * use; an older account's folder keeps its chats as they were (on 2026-10-18 an open chat of four days before,
 * named as one of today's: a second lane of that name). Only the folder with the most recently active chat is read.
 * B986: `files`, when given, gets the app id of every chat file in the folders read (`local_<id>`), also one that could not
 * be read whole: a chat whose file is there is not gone from the app's list (ownChat.mjs `ownChatOf`).
 * H1 (2026-11-05, the person's account switch): `elsewhere`, when given (a Map), gets the app id of every chat file in the
 * folders NOT read, with the account folder's name: a chat that is only there lives in the person's other Claude account.
 */
export async function readAppChats(dir, files = null, elsewhere = null, options = {}) {
  const folders = await readAccountFolders(dir, { keep: options.keep ?? null })
  const read = readFoldersOf(folders, options)
  noteFiles(folders, read, files, elsewhere)
  // B1535 (the verifier): the texts are no longer kept with the parses (37 MB held for good); this reader (the tests') reads them anew.
  const texts = []
  for (const path of read.flatMap(folder => folder.paths)) {
    const head = await readHead(path, CHAT_FILE_BYTES)
    if (head !== null && head.isWhole) texts.push(head.text)
  }
  return texts
}

/**
 * The folders whose chats are the board's. B1273: the board's account (src/appAccount.mjs) when it is known and has a folder: its
 * chats stay the board's while the app is on another account. Else the newest, as before. Two folders as recent as each other
 * cannot be told apart: both are read.
 */
function readFoldersOf(folders, { account = null } = {}) {
  const own = typeof account === 'string' ? folders.filter(folder => folder.account.toLowerCase() === account.toLowerCase()) : []
  const newest = Math.max(0, ...folders.map(folder => folder.at))
  return own.length > 0 ? own : folders.filter(folder => folder.at === newest)
}

/** B986 and H1: the app ids of the files read (`files`) and of those only in the folders not read (`elsewhere`, by account). */
function noteFiles(folders, read, files, elsewhere) {
  if (files instanceof Set) for (const folder of read) for (const id of folder.ids) files.add(id)
  if (elsewhere instanceof Map) {
    const seen = new Set(read.flatMap(folder => folder.ids))
    for (const folder of folders) if (!read.includes(folder)) for (const id of folder.ids) if (!seen.has(id)) elsewhere.set(id, folder.account)
  }
}

/**
 * Start-up check, task 1 (2026-11-05): every `<dir>/<account>/<organisation>` folder of the app's chats, not only the newest:
 * `[{ account, org, at, ids, paths, chats }]`, `ids` the app id of every chat file, `paths` the whole ones (B1535: their texts are
 * not kept), `chats` a Map from app id to the parsed chat (`parseAppChat`) of each whole file. `at` is the newest activity in it (0 for none).
 */
export async function readAccountFolders(dir, { keep = null } = {}) {
  // B1790: the parse kept across restarts, when the board names its file (a whole path; anything else keeps nothing).
  const kept = typeof keep === 'string' && isAbsolute(keep) ? keep : null
  if (kept !== null) await loadKept(kept)
  const folders = []
  const seen = new Set()
  for (const outer of await list(dir)) {
    if (!outer.isDirectory()) continue
    for (const inner of await list(join(dir, outer.name))) {
      if (!inner.isDirectory()) continue
      const folder = join(dir, outer.name, inner.name)
      const paths = []
      const ids = []
      const chats = new Map()
      const ats = []
      const files = (await list(folder)).filter(file => file.isFile() && /^local_.*\.json$/.test(file.name))
      // B1790: a few files at a time (one by one, 1,258 stats took 0.1 s even with every stamp unchanged); kept in the folder's order.
      const read = await pooled(files, FILES_AT_ONCE, file => chatFileOf(join(folder, file.name)))
      for (const [index, file] of files.entries()) {
        const id = file.name.slice(0, -'.json'.length)
        ids.push(id)
        const path = join(folder, file.name)
        seen.add(path)
        // A file that cannot be read is being rewritten by the app; the next read has it. One cut short is no JSON.
        const one = read[index]
        if (one !== null) {
          paths.push(path)
          ats.push(one.at)
          // A copy each time: what a read hands out never changes the kept parse.
          if (one.chat !== null) chats.set(id, { ...one.chat, summary: one.chat.summary === null ? null : { ...one.chat.summary } })
        }
      }
      if (paths.length > 0 || ids.length > 0) folders.push({ account: outer.name, org: inner.name, paths, ids, chats, at: ats.length === 0 ? 0 : Math.max(...ats) })
    }
  }
  // A file gone from the folders is forgotten, and so is every file of a folder the board no longer reads (the app moved it: lens 2).
  for (const path of chatFiles.keys()) if (!seen.has(path)) { chatFiles.delete(path); chatDrops += 1 }
  // Review 4: the read never waits for the save (single-flight, its errors a miss).
  if (kept !== null) saveKept(kept, seen)
  return folders
}

/** `work(item)` for every item, at most `most` at once; the answers in the items' order. */
async function pooled(items, most, work) {
  const out = new Array(items.length)
  let next = 0
  const one = async () => { while (next < items.length) { const at = next++; out[at] = await work(items[at]) } }
  await Promise.all(Array.from({ length: Math.min(most, items.length) }, one))
  return out
}

/** B1790: how many chat files are looked at at once. */
const FILES_AT_ONCE = 16

/**
 * B1790 (B1786's cause: the board read all 1,241 of the app's chat files cold at every start, 1.3-3 s and more under load, in the
 * state thread and again on the loop, so its first answer after a landing could pass the page's 5 s): B1535's stamp cache, kept
 * across restarts in the board's own file (`APP_CHATS_KEPT`, localFile: never in a repository). It holds the parse only (parseAppChat's
 * fields and the activity time) with each file's stamp, by its whole path (the same app id in two accounts is two files), never a
 * chat's text. A kept parse counts only for a file whose stamp is still the kept one; a file changed, added or gone since is read
 * again, as within a run. A racy read (lens 2) is never kept. Loaded once per process; saved when files were read again or gone,
 * at the first look and then at most every KEEP_EVERY_MS, with only the files of that look (a file gone is pruned). A kept file that is
 * not there, does not parse or was kept by another parse (PARSE_VERSION) keeps nothing; a load or save that fails is only a miss, never
 * an error of the read. Each writer (the loop and the state thread have a module copy each; a trial board may share the project) writes
 * beside under a name of its own and moves it in place (write.mjs); one move that fails is left for the next save, KEEP_EVERY_MS later.
 * The read never waits for a save. Only the kept file's own folder is made: a project folder that is not there is never made again.
 */
export const APP_CHATS_KEPT = 'app-chats-kept.json'
export const KEEP_EVERY_MS = 30_000
const KEPT_VERSION = 1
/**
 * Chat 1's point 1 (review 1, 3): what the parse depends on, by its own code: a changed parser, helper, size limit or file reader never
 * takes a parse kept by the one before. Every function or value the parse of one file reaches is in this one list (a new helper goes here).
 */
const PARSE_PARTS = [text, number, parseAppChat, activeAt, CHAT_FILE_BYTES, readHead, chatFileOf]
export const PARSE_VERSION = createHash('sha256').update(PARSE_PARTS.map(String).join('\n')).digest('hex').slice(0, 16)
/**
 * B1885 (B1797's remark 1, chat 1's): the kept file's name carries the parse version (`app-chats-kept.<PARSE_VERSION>.json`), so a board on
 * another parser version (a branch board, a show-only copy) keeps its own file and never makes the other's next restart cold. Another
 * version's file, and the one name of before (`app-chats-kept.json`), goes at a save only once it was not written for KEPT_SWEEP_MS: two
 * boards that run beside each other keep each other's file. The sweep runs once per process and kept file, after its first save that worked.
 */
export const appChatsKeptName = (version = PARSE_VERSION) => APP_CHATS_KEPT.replace(/\.json$/, `.${version}.json`)
export const KEPT_SWEEP_MS = 7 * 24 * 60 * 60_000
/** The one name of before beside `file` (its versioned name), or null for a name without a version. */
const unversionedOf = file => {
  const own = /^(.*)\.([0-9a-f]{16})\.json$/.exec(file.split(/[\\/]/).at(-1))
  return own === null ? null : join(dirname(file), `${own[1]}.json`)
}
/** The kept files of other parse versions beside `file` (its versioned name), and the old unversioned one; `[]` for a name without a version. */
const otherVersionsOf = (file, names) => {
  const own = /^(.*)\.([0-9a-f]{16})\.json$/.exec(file.split(/[\\/]/).at(-1))
  if (own === null) return []
  const isVersioned = name => name.startsWith(`${own[1]}.`) && /^[0-9a-f]{16}\.json$/.test(name.slice(own[1].length + 1))
  return names.filter(name => name === `${own[1]}.json` || (isVersioned(name) && name !== `${own[1]}.${own[2]}.json`))
}
/** Removes the other versions' kept files beside `file` that were not written for KEPT_SWEEP_MS (best effort: a miss is no error). */
async function sweepOtherVersions(file) {
  const folder = dirname(file)
  const names = await keepIo.list(folder)
  for (const name of otherVersionsOf(file, names)) {
    const path = join(folder, name)
    try {
      if (keepIo.now() - (await keepIo.stat(path)).mtimeMs < KEPT_SWEEP_MS) continue
      await keepIo.remove(path)
      // Chat 1's review, 3: and what a save of it cut off left beside it (`<name>.<pid>.<id>.tmp`, write.mjs).
      for (const left of names.filter(one => one.startsWith(`${name}.`) && one.endsWith('.tmp'))) await keepIo.remove(join(folder, left))
    } catch {
      // gone meanwhile, or held: the next process tries again
    }
  }
}
/** The tests' seam (each module copy its own): the clock and the writer of the kept file. */
const keepIo = { now: () => Date.now(), write: (file, data) => writeUnflushed(file, data), list: folder => readdir(folder), stat: path => stat(path), remove: path => rm(path, { force: true }) }
export const setKeepIo = more => Object.assign(keepIo, more)
let chatDrops = 0
/** Per kept file: `{ loaded, reads, drops, savedAt, saving, saves, failures }` (the counts at its last save). */
const keptFiles = new Map()

const isMark = value => typeof value === 'string' && /^\d+(\.\d+)?:\d+$/.test(value)
const isChat = value => value === null || (value !== null && typeof value === 'object' && typeof value.title === 'string' && typeof value.cliSessionId === 'string')

async function loadKept(file) {
  let state = keptFiles.get(file)
  if (state !== undefined) return state.loaded
  state = { reads: chatReads, drops: chatDrops, savedAt: -Infinity, saving: null, loaded: null, saves: 0, failures: 0, swept: false }
  keptFiles.set(file, state)
  // Review 9: what a board killed mid-save left beside it (best effort, not awaited).
  void sweepBeside(file).catch(() => {})
  state.loaded = (async () => {
    let raw
    // B1885 (chat 1's review, 2): no file under the versioned name yet (the first start after the name changed): the one name of before,
    // when it was kept by this very parse, so that start is not cold; its first look saves it under the new name (the reads differ).
    let carried = false
    try {
      raw = JSON.parse(await readFile(file, 'utf8'))
    } catch (error) {
      const before = unversionedOf(file)
      if (error?.code !== 'ENOENT' || before === null) return
      try { raw = JSON.parse(await readFile(before, 'utf8')) } catch { return }
      carried = true
    }
    if (raw?.version !== KEPT_VERSION || raw.parse !== PARSE_VERSION || raw.files === null || typeof raw.files !== 'object') return
    for (const [path, one] of Object.entries(raw.files)) {
      if (chatFiles.has(path) || !isMark(one?.mark) || !isChat(one.chat) || !Number.isFinite(one.at)) continue
      chatFiles.set(path, { mark: one.mark, racy: false, chat: one.chat, at: one.at })
    }
    // What was loaded is no change to save; what was carried from the old name is (saved under the new one at the first look).
    state.reads = carried ? chatReads - 1 : chatReads
    state.drops = chatDrops
  })()
  return state.loaded
}

/** The tests': the kept file's save under way (it never fails), and how many saves were written and failed. */
export const appChatsKeptSaving = file => keptFiles.get(file)?.saving ?? Promise.resolve()
export const appChatsKeptCounts = file => ({ saves: keptFiles.get(file)?.saves ?? 0, failures: keptFiles.get(file)?.failures ?? 0 })

/** Starts the save when one is due (never awaited by a read): single-flight, its errors a miss, at most every KEEP_EVERY_MS. */
function saveKept(file, seen) {
  const state = keptFiles.get(file)
  if (state === undefined || state.saving !== null) return
  if (state.reads === chatReads && state.drops === chatDrops) return
  if (keepIo.now() - state.savedAt < KEEP_EVERY_MS) return
  const [reads, drops] = [chatReads, chatDrops]
  const files = {}
  for (const [path, one] of chatFiles) if (!one.racy && seen.has(path)) files[path] = { mark: one.mark, chat: one.chat, at: one.at }
  state.saving = (async () => {
    try {
      // Review 8: the kept file's own folder only, never a project folder that is not there.
      await mkdir(dirname(file)).catch(error => { if (error?.code !== 'EEXIST') throw error })
      await keepIo.write(file, JSON.stringify({ version: KEPT_VERSION, parse: PARSE_VERSION, files }))
      Object.assign(state, { reads, drops, saves: state.saves + 1 })
      // B1885: once per process, the other parse versions' kept files that no board wrote for KEPT_SWEEP_MS.
      if (!state.swept) {
        state.swept = true
        await sweepOtherVersions(file).catch(() => {})
      }
    } catch {
      // Review 2: not kept this time (a full disk, a file held, no folder): only a miss, tried again KEEP_EVERY_MS later.
      state.failures += 1
    } finally {
      // Review 2, 4: whatever happened, the next save may run, and not before KEEP_EVERY_MS.
      state.savedAt = keepIo.now()
      state.saving = null
    }
  })()
}

/**
 * B1535 (X93): every state rebuild read and parsed all of the app's chat files (566 files, 37 MB on 2026-11-25, about 0.45 s), and
 * parsed them twice more after. A file is read and parsed again only when its stamp (time written and size) changed: by path,
 * `{ mark, racy, chat, at }` (`chat` parseAppChat's, `at` activeAt's; the text itself is not kept). A file the stamp changed under while it was read is read
 * again at the next look, as its stamp then differs.
 */
const chatFiles = new Map()
let chatReads = 0
/** Lens 2: a read this close after a file's time written is read again next time (see `chatFileOf`). */
const RACY_MS = 2000
/** B1535: how many chat files were read whole since the board began (the tests'). */
export const appChatReads = () => chatReads

async function chatFileOf(path) {
  let mark
  try {
    const stats = await stat(path)
    mark = `${stats.mtimeMs}:${stats.size}`
  } catch {
    if (chatFiles.delete(path)) chatDrops += 1
    return null
  }
  const kept = chatFiles.get(path)
  // Lens 2 (git's racy rule): a file read within RACY_MS of its time written may be written again in the same tick at the same size,
  // so such a read is never trusted: the file is read again until it has stood still.
  if (kept !== undefined && kept.mark === mark && !kept.racy) return kept
  const readAt = Date.now()
  const head = await readHead(path, CHAT_FILE_BYTES)
  chatReads += 1
  if (head === null || !head.isWhole) {
    if (chatFiles.delete(path)) chatDrops += 1
    return null
  }
  const one = { mark, racy: readAt - Number(mark.split(':')[0]) < RACY_MS, chat: parseAppChat(head.text), at: activeAt(head.text) }
  chatFiles.set(path, one)
  return one
}

/**
 * B1535: the parsed chats of the folders `readAppChats` reads (parseAppChat's, the ones that are chats), from the files kept by
 * stamp: what the state build takes in place of the files' texts, so the 37 MB are neither parsed again nor copied to its thread.
 */
export async function readAppChatList(dir, files = null, elsewhere = null, options = {}) {
  const folders = await readAccountFolders(dir, { keep: options.keep ?? null })
  const read = readFoldersOf(folders, options)
  noteFiles(folders, read, files, elsewhere)
  return read.flatMap(folder => [...folder.chats.values()])
}

/**
 * Where a chat's file is, among all the account folders (`readAccountFolders`): 'here' (a real, open file in the folder of the
 * account in use: the one with the newest activity, as the board has always read; the app does not mark it), 'elsewhere' (such
 * a file only in another account's folder), 'unknown' (listed but not readable whole just now) or 'nowhere'. A launch stub (H2, `isStub`) and an archived file are no chat's file.
 * `appSession` the app id (`local_<id>`).
 */
export function listedWhere(appSession, folders, { account = null } = {}) {
  if (typeof appSession !== 'string') return 'nowhere'
  const newest = Math.max(0, ...(folders ?? []).map(folder => folder.at))
  // B1273: 'here' is the board's account when it is known and has a folder, else the newest folder, as before.
  const own = typeof account === 'string' ? (folders ?? []).filter(folder => folder.account.toLowerCase() === account.toLowerCase()) : []
  const isHere = folder => (own.length > 0 ? own.includes(folder) : folder.at === newest)
  const has = folder => {
    const chat = folder.chats.get(appSession)
    return chat !== undefined && chat.isArchived !== true && chat.isStub !== true
  }
  if ((folders ?? []).some(folder => isHere(folder) && has(folder))) return 'here'
  if ((folders ?? []).some(has)) return 'elsewhere'
  // Review 1 (4): a file the app is rewriting (listed, not read whole) is not known, never "no chat".
  return (folders ?? []).some(folder => folder.ids.includes(appSession) && !folder.chats.has(appSession)) ? 'unknown' : 'nowhere'
}
