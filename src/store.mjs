// Own data, all inside `data/`: history.jsonl (what changed per chat), outbox.jsonl (what was typed in the chat
// box) and alive.json (when the board last ran, so the time it was off shows as unknown). The first two can hold
// words from a chat; they stay in this folder and are never printed.
// B1717: every line of the outbox and the history says who wrote it (`w`, src/outboxFold.mjs), and a reload never puts back an
// older state of a word or line than this process knows: it adds its own lines that the text has not, an older read never
// replaces a newer one, and a failed read changes nothing (DESIGN.md, "A reload never puts back an older state").
// B1721: a start that can't read them never counts them as empty: it owes the read, hands out and writes nothing of them until a
// reload makes it (`unread`), and writes the gap line then (DESIGN.md, "A start that can't read its messages").

import { randomBytes } from 'node:crypto'
import { waitPart } from './callTrace.mjs'
import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'

import { takeStop } from './boardSelf.mjs'
import { changes, GAP_MS, isCameDown, lastByChat, parseHistory, startGap } from './history.mjs'
import { hhmm } from './clicks.mjs'
import { STOP_HANDS_MS, isTaskStopWord } from './hands.mjs'
import { isLimitStopWord, waitsLong } from './say.mjs'
import { isStoppedWhy } from './stopped.mjs'
import { AGAIN_AFTER_MS, TRIES, passesBySelf } from './work/passing.mjs'
import { heldMs } from './work/pause.mjs'
import { foldOutbox, isWord, linesById, numberOf, orderedLines, writerOf } from './outboxFold.mjs'
import { again, appendLines, writeUnflushed } from './write.mjs'
import { isSetRefused } from './work/effort.mjs'
import { unaskedWaitOf } from './work/unaskedWord.mjs'

/**
 * B1160 (verifier 4, 5, 7): a worker's set word the app refused (it does not run a plugin's own set call in auto mode) is never tried
 * again: retried it is refused again. Only a worker's: a partner-effort word keeps its retry, whose copy Main's own take may carry.
 * Round 3, item 6: nor the probe (a hand's alone; the sweep closes it, the next comes a day later).
 */
const isRefusedSet = message => (message?.command === 'worker-effort' && isSetRefused(message)) || message?.probe === true

/** outbox.jsonl is a log: a line with an id seen before changes that message (delivered, later on). B1717: the one fold, src/outboxFold.mjs. */
export { foldOutbox }

const isAnswer = message => (message.ask ?? null) !== null
const COMMAND_KNOWN_MS = 2 * 60 * 60_000
/** B570: a restart word for a new Workers mod stays known a day, so its three tries are counted (work/modRollout.mjs). */
const MOD_WORD_KEPT_MS = 24 * 60 * 60_000
/** A typed line the mod took and never said it typed is shown as on its way for this long. */
const TAKEN_SHOWN_MS = 10 * 60_000

/**
 * True when a message waited too long to be delivered. A person's answer never: it waits for its chat however old. A
 * plain word (a line typed to a chat, a resume) and a word the chat's work stands on wait `answerMs`; a word that
 * steers a chat now (stop, clear, a model, a sweep) is kept for minutes (`messageMs`), so no old order turns up in a
 * chat. A word older than `messageMs` goes with its age (`take`), so the chat reads it as late.
 */
// A step asked of the main chat from the Design tab waits as long as an answer does: the main chat may be closed.
// B285: so does the word that a step the main chat queued is refined: it waits until the main chat takes it.
// B300: and the work store's line that a step is a chat's: it is sent once, never again (src/work/deliver.mjs).
// The review of Pause 2: the time the person's pause held it (`keep.pause`, pause.json's record) does not count.
// B532: so does every word the chat's work stands on (a refine, a check, a round, a plan word, a start of a closed chat): the
// board used to drop them after ten minutes, in silence, when the chat was busy or closed; now they wait until their
// purpose is gone (src/work/outboxSweep.mjs closes them with a reason) or answerMs passed.
// The supervisor (2026-10-24): and an incident's word to the partner, which waits for a partner that does not run.
// B548 (the result check of B532): a person's answer reached its chat only within answerMs (Q300's, 3 days old, never
// did), and a plain word (a line typed to a chat, a resume) expired after messageMs; now an answer waits however old,
// and a plain word as long as an answer used to.
const isPlain = message => (message.command ?? null) === null || message.command === 'resume'
// B812 (X109): a stop word waits for its worker however long its turn runs; the outbox sweep closes it once the worker
// holds no step not yet reported, or the limit reset (src/work/outboxSweep.mjs).
// B1071 (X2): the person's stop or remove by code waits STOP_HANDS_MS for the board to carry it out (the outbox sweep settles it
// once its worker stopped), then the main chat may take it: it is kept that long and a plain word's keep after it.
// B1669: an "unasked" word waits as long as its step does (work/workLines.mjs closes it then): late, it could no longer be taken,
// and would keep every other of its wait from going (work/unaskedWord.mjs).
export const keepMs = (message, keep) => (isAnswer(message) || isLimitStopWord(message.command) || unaskedWaitOf(message.syncKey) !== null ? Infinity
  : isTaskStopWord(message) ? STOP_HANDS_MS + keep.messageMs
  // F17 check 2: a wake's carry word waits for the scheduled courier's next run (25 min and more, F59 review 6); src/wakeCarry.mjs `carryCloses` closes it.
  // F63: a side word to a side chat (work/sideWord.mjs `SIDE_WORD`) too: its hand window is running time, restarted when a limit comes
  // back, and `sideClosesOf` alone closes it. The string, not the constant: sideWord.mjs imports wakeCarry.mjs, which imports this file.
  : isPlain(message) || ['step', 'refined', 'work', 'incident', 'handover', 'wake-carry', 'side-word'].includes(message.command) || waitsLong(message.command) ? keep.answerMs : keep.messageMs)
/**
 * B891 (the result check of B880: a word went twice): a hand's call that gave no answer in time may still have acted (the
 * real case's ran the Product owner's routine and never answered). A word given back after such a call is in doubt from its
 * `doubtAt`: no hand and no chat takes it for this long, so its first hand's late answer still settles it (`deliveredLate`) and
 * the outbox sweep closes it once what it asked is on the board; only with no sign of it by then is it tried again. A
 * routine's chat checks in within a minute or two (its mod joins at its start); a spawn or set word is kept 10 minutes.
 */
export const DOUBT_MS = 5 * 60_000
/** B891: whether a word waits in doubt now (`doubtAt`, DOUBT_MS). */
export const isInDoubt = (message, now) => Number.isFinite(message?.doubtAt) && now - message.doubtAt < DOUBT_MS
// F23 review 1, 3: a word held for a chat whose board link is gone (`linkHeldAt`, src/modGone.mjs) is never late: its clock starts at its release.
export const isLate = (message, now, keep) => !Number.isFinite(message.linkHeldAt) && now - message.at - heldMs(message, now, keep.pause ?? null) > keepMs(message, keep)

/**
 * What was sent from the page, as the board sees it now. A message that waited too long is `expired` and never
 * delivered; it stays listed for `shownMs` so the person sees what did not arrive. A delivered answer stays
 * known, because it closes its request; a delivered line shows in its chat and is listed no longer.
 */
/**
 * P7 (the review): every word of the outbox, also long ago, with one that waited too long for its chat marked `expired`, as
 * `outboxNow` times it (and the refine gate reads the outbox, server.mjs `sentNow`): the one shape the one status per step reads
 * (src/stepStatus.mjs), for the state and the Supervisor's rule alike.
 */
export const outboxKnown = (messages, now, keep) => messages.map(message => (message.state === 'waiting' && isLate(message, now, keep) ? { ...message, state: 'expired' } : message))

export function outboxNow(messages, now, keep, shownMs = 12 * 60 * 60_000) {
  const known = outboxKnown(messages, now, keep)
  // B352, review: the newest word that set the partner's mode stays known: the partner runs on it until the next one,
  // however long it is idle (src/partnerEffort.mjs).
  const effortWord = known.findLast(message => message.command === 'partner-effort' && message.state !== 'expired' && message.state !== 'failed')
  // B468: so does the newest word that set a worker's effort, per worker: it carries the worker's usual level.
  const workerWords = new Set(new Map(known.filter(message => message.command === 'worker-effort').map(message => [message.about, message])).values())
  return known
    .filter(message => message === effortWord || workerWords.has(message)
      || message.state === 'waiting'
      // B285: a queue ask held on the board until its step is refined stays known as long as it is held.
      || message.state === 'held'
      // What did not arrive is shown for a while.
      || ((message.state === 'expired' || message.state === 'failed') && now - message.at < shownMs)
      // B532: a word the board closed (superseded, no longer needed) is shown with its reason for a while.
      || ((message.state === 'dropped' || message.state === 'expired') && typeof message.why === 'string' && now - (message.closedAt ?? message.at) < shownMs)
      // An answer that was taken or typed keeps its request closed.
      || ((message.state === 'taken' || message.state === 'delivered') && isAnswer(message))
      // B195: so does an answer to the Advisor's recommendation: it closes the recommendation.
      || ((message.state === 'taken' || message.state === 'delivered') && message.command === 'recommend')
      // A word to a chat stays known for a while: the board says how it fared.
      || (typeof message.command === 'string' && now - message.at < COMMAND_KNOWN_MS)
      || (message.command === 'mod-restart' && now - message.at < MOD_WORD_KEPT_MS)
      // B212: words copied for the person to paste, without a Workers mod: shown for a while, and an answer stays closed.
      || (message.state === 'copied' && (isAnswer(message) || now - message.at < shownMs))
      // A line that was taken shows as on its way until the chat has it.
      || (message.state === 'taken' && now - (message.takenAt ?? message.at) < TAKEN_SHOWN_MS))
}

export { startGap }

/** B1668: nobody waits longer than this for a write of the kept words. The write goes on, and counts when it ends well before it hangs. */
export const KEPT_WRITE_MS = 5000
/** B1668: a write of the kept words that takes this long hangs: only then may a new one start beside it. */
export const KEPT_HUNG_MS = 60_000
/** B1668: at most this many hung ones at a time: each holds one of node's four file threads. */
export const KEPT_WRITES_OPEN = 2
/** B1668: the store's clock. `after(ms, run)` runs `run` once and answers what cancels it; a test makes its own. */
const CLOCK = {
  now: Date.now,
  after: (ms, run) => {
    const timer = setTimeout(run, ms)
    return () => clearTimeout(timer)
  },
}

/**
 * B1717: at most this many lines whose write failed and that were not undone (a close, a give-back, a note) are kept for a reload:
 * the memory has them, the file does not. Each is one change of one word (a failing look changes no word twice: the word has
 * changed in memory already), so a day of failing writes keeps about a day of changes; past this the oldest go, as a fresh start
 * would lose them.
 */
export const FAILED_LINES_KEPT = 1000

/**
 * B1721: the words of a board that could not read its messages: `[{ file, code, since }]` → "this board can't read its messages:
 * outbox.jsonl, EBUSY; it keeps trying". The one wording, for the store's refusals, the page and the 409 of a write.
 */
export const unreadWhy = unread => (unread.length === 0 ? null : `this board can't read its messages: ${unread.map(one => `${one.file}, ${one.code}`).join('; ')}; it keeps trying`)

/** B1721: the error the store gives while a file is not read: its `code` is UNREAD, so a caller can tell it from a failed write. */
export const UNREAD = 'EUNREAD'
const unreadError = unread => Object.assign(new Error(unreadWhy(unread)), { code: UNREAD })

/** B1717: a line as it is written: the change, and `w`, who wrote it and when (src/outboxFold.mjs). */
const stampedAs = (line, w) => ({ ...line, w })
/** The fields of a word in one order, to tell whether a reload changed it. */
const textOfWord = word => JSON.stringify(Object.entries(word).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))

/**
 * B1717: the history's lines of a text, each `w` taken off (a line counts once: the same `w` and text twice is one line), and the
 * `w` of every line read.
 */
export function historyOf(text) {
  const seen = new Set()
  const twice = new Set()
  const found = []
  for (const line of parseHistory(text)) {
    if (typeof line.w !== 'string') {
      found.push(line)
      continue
    }
    const { w, ...rest } = line
    const key = `${w}\n${JSON.stringify(rest)}`
    if (twice.has(key)) continue
    twice.add(key)
    seen.add(w)
    found.push(rest)
  }
  return { lines: found, seen }
}

/**
 * B1717: one process's own lines of one file that a read of it may not have: being written, written while a reload reads, or
 * failed and not undone (`failed`, FAILED_LINES_KEPT). `put(lines, write, { isUndone, extra })` stamps each line with this process's
 * `w` and writes them; `isUndone`: a line whose write failed is not kept for a reload (its caller undid the change, or, for the
 * history, a reload reads the file as a restart does). A written line goes
 * once no reload reads the file (`reads`), as a read that began before it landed may not have it.
 */
function ownLines(me, next) {
  const lines = new Map()
  let reads = 0
  let failed = 0
  const dropFailed = () => {
    for (const [w, one] of lines) {
      if (failed <= FAILED_LINES_KEPT) return
      if (!one.failed) continue
      lines.delete(w)
      failed -= 1
    }
  }
  return {
    lines,
    /** Stamps `changed`, keeps each with `extra(line)` (the line as given), writes them with `write`. */
    async put(changed, write, { isUndone = false, extra = () => ({}) } = {}) {
      const stamped = changed.map(line => stampedAs(line, `${me}-${next()}`))
      stamped.forEach((line, at) => lines.set(line.w, { line, isDone: false, failed: false, ...extra(changed[at]) }))
      try {
        await write(stamped)
      } catch (error) {
        for (const { w } of stamped) {
          const one = lines.get(w)
          if (one === undefined) continue
          if (isUndone) lines.delete(w)
          else {
            one.failed = true
            failed += 1
          }
        }
        dropFailed()
        throw error
      }
      for (const { w } of stamped) {
        if (reads === 0) lines.delete(w)
        else if (lines.has(w)) lines.get(w).isDone = true
      }
    },
    /** Around a reload's read of the file: what was written meanwhile stays known until no read runs. */
    async reading(run) {
      reads += 1
      try {
        return await run()
      } finally {
        reads -= 1
        if (reads === 0) for (const [w, one] of lines) if (one.isDone) lines.delete(w)
      }
    },
  }
}

function storeOver(lines, messages, alive, write, clock = CLOCK, first = { outbox: new Map() }) {
  let aliveAt = alive
  /**
   * B1721: the files this store could not read at its start (`{ code, since }` by name: outbox.jsonl, history.jsonl), until a reload
   * reads them. Meanwhile it knows none of their lines, so it hands out nothing and writes nothing of that file (a take gives nothing, a
   * write fails with UNREAD), and a kept word waits in memory (`sayKept`) until the read works.
   */
  const unread = first.unread ?? new Map()
  const unreadList = () => [...unread].map(([file, one]) => ({ file, ...one }))
  const mustBeRead = file => {
    if (unread.has(file)) throw unreadError(unreadList())
  }
  /**
   * B1668: the words in the outbox that are not on file yet, by id: being written, or kept to be written again. Nobody
   * can take them.
   */
  const unwritten = new Map()
  /** B1668: by a new word's id, the word it stands for (`settle`, `retryFailed`, `revive`), while the new word is not on file. */
  const standsFor = new Map()
  /** B1668: the ids of the kept ones: written by `writeKept` until they are on file. */
  const kept = new Set()
  const isWritten = message => !unwritten.has(message.id)
  /** B1717: this process, in the `w` of each line it writes (src/outboxFold.mjs), and the number of its last line. */
  // 8 bytes, as a word's id: two processes with one name would have their lines sorted as one writer's (the review of B1717, 6).
  const me = randomBytes(8).toString('hex')
  let number = 0
  /** B1717: by a word's id, how many lines of other processes (and lines that name no writer) this process has read of it. */
  const othersKnown = new Map([...first.outbox].map(([id, found]) => [id, found.filter(line => writerOf(line) !== me).length]))
  /** B1717: the outbox lines of this process a read may not have; each keeps `after`, how many lines of others it knew of its word. */
  const ownOutbox = ownLines(me, () => ++number)
  /** B1717: the history lines of this process a read may not have; each keeps the line of the memory it is (`kept`). */
  const ownHistory = ownLines(me, () => ++number)
  /** B1717: each file's reads counted at their start, and the newest whose text is in the memory: an older one never replaces it. */
  const turns = { outbox: 0, history: 0 }
  const applied = { outbox: 0, history: 0 }
  /** B1717: every write of the outbox goes through here, so each line says who wrote it. */
  // B1721: and none while the outbox is not read: a change of a word this store does not know may stand on an older state of it.
  const puts = async (changed, isUndone = false) => {
    mustBeRead('outbox.jsonl')
    return ownOutbox.put(changed, write.outbox, { isUndone, extra: line => ({ after: othersKnown.get(line.id) ?? 0 }) })
  }
  /** B1717: a word as the outbox holds it now (a reload may have put a new object in its place), or the one given. */
  const nowOf = one => messages.find(message => message.id === one.id) ?? one
  /**
   * B1717: a reload's text of the outbox, with this process's own lines that are not in it (being written, written meanwhile,
   * failed and not undone), placed as DESIGN.md's "A reload never puts back an older state", point 2, says. A word that neither has
   * (a kept word with no line yet) stays as it is. A word that did not change keeps its object.
   */
  const mergeOutbox = text => {
    const { byId, seen } = linesById(text)
    const mine = new Map()
    for (const one of ownOutbox.lines.values()) {
      if (seen.has(one.line.w)) continue
      if (mine.has(one.line.id)) mine.get(one.line.id).push(one)
      else mine.set(one.line.id, [one])
    }
    const here = new Map(messages.map(message => [message.id, message]))
    const next = []
    for (const id of new Set([...byId.keys(), ...mine.keys()])) {
      // Where an own line the text has not goes: DESIGN.md, "A reload never puts back an older state", point 2.
      const all = orderedLines(byId.get(id) ?? [])
      const others = all.filter(line => writerOf(line) !== me).length
      for (const { line, after } of (mine.get(id) ?? []).sort((a, b) => numberOf(a.line) - numberOf(b.line))) {
        let seen = 0
        let at = all.findIndex(one => writerOf(one) !== me && (seen += 1) > after)
        if (at < 0) at = all.length
        const later = all.findIndex(one => writerOf(one) === me && numberOf(one) > numberOf(line))
        if (later >= 0 && later < at) at = later
        // In a clash the own order wins: never before an own line made earlier.
        const earlier = all.findLastIndex(one => writerOf(one) === me && numberOf(one) < numberOf(line))
        all.splice(Math.max(at, earlier + 1), 0, line)
      }
      othersKnown.set(id, others)
      const { w, ...word } = Object.assign({}, ...all)
      if (!isWord(word)) continue
      const old = here.get(id)
      here.delete(id)
      const one = old !== undefined && textOfWord(old) === textOfWord(word) ? old : word
      if (unwritten.has(id)) unwritten.set(id, one)
      for (const [copy, of] of standsFor) if (of.id === id) standsFor.set(copy, one)
      next.push(one)
    }
    messages.splice(0, messages.length, ...next, ...here.values())
  }
  /** B1717: a reload's text of the history, with this process's own lines that are not in it, last: they are being written, so they are the newest. */
  const mergeHistory = text => {
    const { lines: found, seen } = historyOf(text)
    const own = [...ownHistory.lines.values()].filter(one => !seen.has(one.line.w)).map(one => one.kept)
    lines.splice(0, lines.length, ...found, ...own)
  }
  /**
   * B1717: one read of `file` (`read` gives its text, or null when it could not be read): applied unless a newer one is. B1721: `read`
   * may give `{ code }` for a read that failed (its error's code); the first that works makes a file not read at the start read.
   */
  const rereadOf = (file, own, merge) => async read => {
    const turn = ++turns[file]
    return own.reading(async () => {
      const text = await read()
      if (text === null || typeof text === 'object') {
        if (unread.has(`${file}.jsonl`) && typeof text?.code === 'string') unread.get(`${file}.jsonl`).code = text.code
        return false
      }
      if (turn > applied[file]) {
        applied[file] = turn
        merge(text)
      }
      unread.delete(`${file}.jsonl`)
      return true
    })
  }
  const rereads = { history: rereadOf('history', ownHistory, mergeHistory), outbox: rereadOf('outbox', ownOutbox, mergeOutbox) }
  const hold = words => {
    messages.push(...words)
    for (const word of words) unwritten.set(word.id, word)
  }
  const letGo = id => {
    kept.delete(id)
    unwritten.delete(id)
    standsFor.delete(id)
  }
  /** The lines that put the unwritten word `id` on file, as they are now: the word it stands for goes first. */
  const linesOf = id => (standsFor.has(id) ? [standsFor.get(id), unwritten.get(id)] : [unwritten.get(id)])
  const textOf = id => JSON.stringify(linesOf(id))
  /**
   * B1668: puts `words` in the outbox, then writes them after `first`. When the write fails, all of them leave the outbox
   * again and the caller gets the error.
   */
  const add = async (words, first = []) => {
    hold(words)
    try {
      await puts([...first, ...words], true)
    } catch (error) {
      for (const word of words) {
        const at = messages.findIndex(one => one.id === word.id)
        if (at >= 0) messages.splice(at, 1)
      }
      throw error
    } finally {
      for (const word of words) letGo(word.id)
    }
  }
  /**
   * B1668: the copies of words that go again (`[[word, copy]]`): each word names its copy in `retriedAs`. When the write
   * fails, the copies are gone and no word names one, so each word can be tried again.
   */
  const addCopies = async pairs => {
    if (pairs.length === 0) return
    for (const [word, copy] of pairs) {
      word.retriedAs = copy.id
      standsFor.set(copy.id, word)
    }
    try {
      await add(pairs.map(([, copy]) => copy), pairs.map(([word, copy]) => ({ id: word.id, retriedAs: copy.id })))
    } catch (error) {
      // B1717: the word as it is now (a reload may have put a new object in its place), and only while it still names that copy.
      for (const [word, copy] of pairs) if (nowOf(word).retriedAs === copy.id) delete nowOf(word).retriedAs
      throw error
    }
  }
  /** B1668: the write of the kept words that runs now, or null; `open` the hung ones (KEPT_HUNG_MS) that have not ended. */
  let running = null
  const open = new Set()
  /** The one write that starts when the running one is over, shared by every call that waits for it. */
  let next = null
  const stillWriting = since => new Error(`still writing since ${hhmm(since)}`)
  /**
   * B1668: a hung write ended, well or not: its lines may stand after newer ones in the file. So each of its
   * words is written once more, as it is now. Until then it counts as not on file.
   */
  const endedLate = turn => {
    open.delete(turn)
    for (const [id, { word, of }] of turn.held) {
      if (!unwritten.has(id)) {
        unwritten.set(id, nowOf(word))
        if (of !== undefined) standsFor.set(id, nowOf(of))
      }
      kept.add(id)
      running?.again.add(id)
    }
    soon().catch(() => {})
  }
  /**
   * B1668: starts one write of every kept word, each as it is now. `result` is the number that is on file with it: it
   * fails when the write fails, or at KEPT_WRITE_MS, when nobody waits any longer. The write stays the running one, so no
   * other starts beside it, and when it ends well its words are on file. `over` is when the next may start: at its end, or
   * once it hangs (KEPT_HUNG_MS). A word that changed during the write stays kept.
   */
  const begin = () => {
    if (open.size >= KEPT_WRITES_OPEN) return { result: Promise.reject(stillWriting(Math.min(...[...open].map(turn => turn.since)))) }
    const ids = [...kept]
    const before = new Map(ids.map(id => [id, textOf(id)]))
    const turn = { since: clock.now(), again: new Set(), held: new Map(ids.map(id => [id, { word: unwritten.get(id), of: standsFor.get(id) }])) }
    running = turn
    let over
    turn.over = new Promise(done => { over = done })
    turn.result = new Promise((done, fail) => {
      const isLate = () => open.has(turn)
      const end = () => {
        for (const cancel of cancels) cancel()
        running = null
        over()
      }
      const cancels = [
        clock.after(KEPT_WRITE_MS, () => fail(stillWriting(turn.since))),
        clock.after(KEPT_HUNG_MS, () => {
          open.add(turn)
          running = null
          over()
        }),
      ]
      puts(ids.flatMap(linesOf), true).then(() => {
        if (isLate()) return endedLate(turn)
        const written = ids.filter(id => kept.has(id) && !turn.again.has(id) && textOf(id) === before.get(id))
        for (const id of written) letGo(id)
        end()
        return done(written.length)
      }, error => {
        if (isLate()) return endedLate(turn)
        end()
        return fail(error)
      })
    })
    return turn
  }
  /** B1668: a write that starts after this call: at once, or when the running one is over. All calls that wait share one. */
  const soon = () => {
    if (running === null && next === null) return kept.size === 0 ? Promise.resolve(0) : begin().result
    next ??= (running?.over ?? Promise.resolve()).then(() => {
      next = null
      return kept.size === 0 ? 0 : begin().result
    })
    return next
  }
  return {
    lines: () => lines,
    outbox: () => messages,
    aliveAt: () => aliveAt,
    async record(added) {
      if (added.length === 0) return
      // B1721: none while the history is not read: the lines of a look stand on the last line of each chat, which this store does not know.
      mustBeRead('history.jsonl')
      lines.push(...added)
      // B1717: each line says who wrote it, so a reload neither loses one being written nor counts it twice. One whose write failed
      // leaves the own lines (`isUndone`; the memory keeps it until a reload): put last at a reload, it would stand after newer
      // lines, and lastByChat, today and gapsOf would read an older state (the review of B1717, 1). A reload then reads the
      // history as a restart does, with only the lines still being written added.
      await ownHistory.put(added, write.history, { isUndone: true, extra: line => ({ kept: line }) })
    },
    /**
     * B1717: a reload's reads, each `() => text` (null when the file could not be read, '' when it is not there): the files' texts
     * with what this process knows that they do not have yet. A failed read changes nothing; an older read never replaces a newer
     * one. The names of the files that could not be read.
     */
    async reread({ history, outbox }) {
      const failed = []
      if (!await rereads.history(history)) failed.push('history.jsonl')
      if (!await rereads.outbox(outbox)) failed.push('outbox.jsonl')
      return failed
    },
    /** B1717: how many of its own lines this process keeps for a reload, per file (the bound, FAILED_LINES_KEPT). */
    pendingLines: () => ({ outbox: ownOutbox.lines.size, history: ownHistory.lines.size }),
    /** B1721: the files not read since the start, `[{ file, code, since }]`: none once a reload read them. */
    unread: unreadList,
    async alive(at) {
      // B1721: not while a file is not read: the gap line the start owes reads when the board last ran, which this time would replace.
      if (unread.size > 0) throw unreadError(unreadList())
      aliveAt = at
      await write.alive(at)
    },
    /** B529: when the board last ran, as another board process on the folder wrote it (read again, not written). */
    aliveRead(at) {
      if (Number.isFinite(at)) aliveAt = at
    },
    /**
     * Puts a word in the outbox, then writes it. It is in the outbox before anything is awaited, so a look beside this one
     * makes no second word (B812), but nobody can take it until it is on file (B1668). When the write fails, the word
     * leaves the outbox and the caller gets the error: the word that is sent again is then the only one. A caller that
     * never sends again uses `sayKept`.
     */
    async say(message) {
      await add([message])
    },
    /** B812: several words at once (say.mjs `sayStopWords`), as `say`, in one write. B1668: when it fails, all of them leave. */
    async sayAll(added) {
      await add(added)
    },
    /**
     * B1668: for a caller that never sends again, as its own work is done (an answer, a word to the partner). A word whose
     * write fails stays in the outbox, so no rule makes another, but nobody can take it until it is on file: `writeKept`
     * writes it again at each look. It never throws. A restart waits for it, 30 s at most
     * (B1726); a board that is killed or crashes before it is on file has lost the word.
     */
    async sayKept(added) {
      hold(added)
      for (const word of added) kept.add(word.id)
      // Not written, or not in time: the next look goes on with it, and its loop shows the failure.
      let cancel = () => {}
      const limit = new Promise(done => { cancel = clock.after(KEPT_WRITE_MS, done) })
      // B1718 (chat 1's review, finding 8): the wait for the outbox's write, its own or one under way, is the call's wait `write`.
      await waitPart('write', () => Promise.race([soon().catch(() => {}), limit]))
      cancel()
    },
    /**
     * B1668: a look's write of the kept words, each as it is by now: one that was closed is written closed, so it is never
     * handed out, also after a restart. One that changes during the write is written once more. It starts one only when
     * none runs, and waits for the one that runs. It throws when that one fails, or is still writing KEPT_WRITE_MS after
     * it began ("still writing since 12:40"): a look never waits longer. A new write starts beside it only once it hangs
     * (KEPT_HUNG_MS). The number that is on file now.
     */
    async writeKept() {
      if (running === null && next === null && kept.size === 0) return 0
      return (running ?? (next === null ? begin() : { result: next })).result
    },
    /** B1726: how many kept words are not on file yet: a restart waits for their write. */
    keptCount: () => kept.size,
    /** B1726: whom the kept words that are not on file are for, one name each: what a restart's line says of those it cuts. */
    keptTo: () => [...kept].map(id => unwritten.get(id)?.to).filter(Boolean),
    /**
     * B1668: whether a word is on file. For the ways a word leaves the board without a take: the task stop word (`tell`)
     * and a carry word the courier asks for (server.mjs `wakesDue`).
     */
    isWritten,
    /**
     * Hands out what waits for one chat, for the mod to type there. Every message is marked taken at once, before
     * anything is awaited, so two takes never hand out the same one; and it is written down before it is handed
     * out, so it is never typed twice. A take that cannot be written down hands out nothing. B1668: nor does it hand out
     * a word that is not on file yet: that write may still fail, and then its sender sends it again. The review of Pause 2:
     * `only`, when given, says which may go now (while the person pauses, the board's own "resume"); the rest wait.
     */
    async take(to, now, keep, only = () => true) {
      // B1721: a take gives nothing while the outbox is not read: a word waiting on file is not known, and one known may be taken already.
      if (unread.has('outbox.jsonl')) return []
      const taken =messages.filter(message => message.to === to && message.state === 'waiting' && isWritten(message) && !isLate(message, now, keep) && !isInDoubt(message, now) && only(message))
      // B880: a word a hand gave back names no hand once its chat takes it (the log keeps the last `takenBy`, so it is cleared).
      const hadHand = new Set(taken.filter(message => typeof message.takenBy === 'string').map(message => message.id))
      // F23's re-check, B: a word held for a gone link that its chat takes is no longer held (`linkHeldAt` cleared).
      const wasHeld = new Set(taken.filter(message => Number.isFinite(message.linkHeldAt)).map(message => message.id))
      for (const message of taken) Object.assign(message, { state: 'taken', takenAt: now }, hadHand.has(message.id) ? { takenBy: null } : {}, wasHeld.has(message.id) ? { linkHeldAt: null } : {})
      try {
        if (taken.length > 0) await puts(taken.map(message => ({ id: message.id, state: 'taken', takenAt: now, ...(hadHand.has(message.id) ? { takenBy: null } : {}), ...(wasHeld.has(message.id) ? { linkHeldAt: null } : {}) })), true)
      } catch (error) {
        // B1717: undone on the word as it is now (a reload may have put a new object in its place), and only while it is still this take.
        for (const message of taken.map(nowOf)) {
          if (message.state !== 'taken' || message.takenAt !== now) continue
          message.state = 'waiting'
          delete message.takenAt
        }
        throw error
      }
      // B532: a word that waited longer than a typed line is kept goes with its age, so the chat reads it as late.
      // B577: so does a word that waited for a stopped chat, or that failed for the session a new one replaced.
      // F23's re-check, nit: a word held for a gone link and released counts its wait from when it was first sent (`heldFrom`).
      const sentAt = message => (Number.isFinite(message.heldFrom) ? message.heldFrom : message.at)
      const isAged = message => now - sentAt(message) > keep.messageMs || ((Number.isFinite(message.stoppedAt) || message.revivedFor !== undefined) && now > message.at)
      return taken.map(message => ({ ...message, ...(isAged(message) ? { lateMs: now - sentAt(message) } : {}) }))
    },
    /**
     * B753: hands out the words that are a hand's to send (`isHand`, src/hands.mjs `isHandWord`), whoever they are
     * addressed to, for the chat `by` whose Workers mod sends them by code: marked taken at once and written down, as a
     * take, so two hands never send one; never one that is not on file yet (B1668). `back(ids)` puts a word the hand cannot send back to waiting.
     * B880: `back(ids, from)` writes down which hand gave it back (`backFrom`), so its late answer (`deliveredLate`) still counts.
     * B891: `back(ids, from, now, doubt)`: the words of `doubt` (their call gave no answer: it may have acted) wait in doubt from
     * `now` (`isInDoubt`); the rest are free at once.
     */
    async takeHands(by, now, keep, isHand) {
      if (unread.has('outbox.jsonl')) return []
      const taken =messages.filter(message => message.state === 'waiting' && isWritten(message) && !isLate(message, now, keep) && !isInDoubt(message, now) && isHand(message))
      // B880: `handTakenAt` marks the take as a hand's (src/hands.mjs `isHandTaken`).
      for (const message of taken) Object.assign(message, { state: 'taken', takenAt: now, takenBy: by, handTakenAt: now })
      try {
        if (taken.length > 0) await puts(taken.map(message => ({ id: message.id, state: 'taken', takenAt: now, takenBy: by, handTakenAt: now })), true)
      } catch (error) {
        // B1717: as `take`: the word as it is now, and only while it is still this hand's take.
        for (const message of taken.map(nowOf)) {
          if (message.state !== 'taken' || message.takenAt !== now || message.takenBy !== by) continue
          message.state = 'waiting'
          delete message.takenAt
          delete message.takenBy
        }
        throw error
      }
      return taken.map(message => ({ ...message }))
    },
    async back(ids, from = null, now = null, doubt = []) {
      const again = messages.filter(message => ids.includes(message.id) && message.state === 'taken')
      for (const message of again) {
        message.state = 'waiting'
        delete message.takenAt
        // B880: null, not left out: the log keeps a field a later line leaves out.
        message.takenBy = null
        if (from !== null) message.backFrom = from
        message.doubtAt = Number.isFinite(now) && doubt.includes(message.id) ? now : null
      }
      if (again.length > 0) await puts(again.map(message => ({ id: message.id, state: 'waiting', takenBy: null, doubtAt: message.doubtAt, ...(from === null ? {} : { backFrom: from }) })))
      return again.length
    },
    /**
     * B891: the chat a hand's job for a word makes (a new worker's title), by id (`[[id, chat]]`), so the sweep knows a spawn
     * in doubt went once that chat is on the board.
     */
    async handChats(pairs) {
      const named = []
      for (const [id, chat] of pairs) {
        const message = messages.find(one => one.id === id)
        if (message === undefined || typeof chat !== 'string' || chat === '') continue
        message.handChat = chat
        named.push({ id, handChat: chat })
      }
      if (named.length > 0) await puts(named)
      return named.length
    },
    /**
     * B880: a hand gave a word back when the app did not answer in time, and the app answered later that it went: kept as
     * delivered while it still waits (no other hand or chat took it meanwhile), so it is never sent twice. Only the hand that
     * gave it back (`by`) counts.
     */
    async deliveredLate(ids, by, now) {
      const late = messages.filter(message => ids.includes(message.id) && message.state === 'waiting' && message.backFrom === by)
      // B1717: the memory holds what the file does (its `why` too), so a reload changes nothing of it.
      const why = `${by}'s hand sent it after it had given it back`
      for (const message of late) Object.assign(message, { state: 'delivered', deliveredAt: now, why })
      if (late.length > 0) await puts(late.map(message => ({ id: message.id, state: 'delivered', deliveredAt: now, why })))
      return late.length
    },
    /**
     * B532: closes a waiting word with its reason (`state` dropped: no longer needed; expired: waited too long), written
     * down with the time, so the outbox holds only words that still matter and the page says what became of the rest.
     * B571: also a failed word that is not tried again (its purpose gone, outboxSweep.mjs).
     */
    async close(id, state, why, now, extra = {}) {
      const message = messages.find(one => one.id === id)
      if (message === undefined || !(message.state === 'waiting' || (message.state === 'failed' && message.retriedAs === undefined))) return false
      Object.assign(message, { state, why, closedAt: now, ...extra })
      await puts([{ id, state, why, closedAt: now, ...extra }])
      return true
    },
    /**
     * 0.31.0, Task 6: words their own chat took and ran a turn after, and never said it typed (the app merges the words it queued
     * while busy into one prompt; only the last submit resolves): `[{ id, deliveredAt, why }]`, each closed `delivered` at that
     * turn's start with its reason. The judging is src/work/outboxSweep.mjs `unconfirmedWords` (never a hand's take: B880's own net
     * holds those); only a word still `taken` is closed here: what the mod said meanwhile stands. The number closed.
     */
    async tell(id, now) {
      // B1071 (review): the time the board handed a task stop word to its worker (its mod tells it at its next tool call), once;
      // only a turn that ends after it settles the word (hands.mjs `stopStep`).
      const message = messages.find(one => one.id === id)
      if (message === undefined || message.state !== 'waiting' || !isWritten(message) || Number.isFinite(message.toldAt)) return false
      message.toldAt = now
      await puts([{ id, toldAt: now }])
      return true
    },
    async deliverUnconfirmed(list) {
      const closed = []
      for (const { id, deliveredAt, why } of list) {
        const message = messages.find(one => one.id === id)
        if (message === undefined || message.state !== 'taken' || !Number.isFinite(deliveredAt)) continue
        Object.assign(message, { state: 'delivered', deliveredAt, why })
        closed.push({ id, state: 'delivered', deliveredAt, why })
      }
      if (closed.length > 0) await puts(closed)
      return closed.length
    },
    /**
     * Fix 0.31.0: words the board settles though their chat never did: `[{ id, state, why }]`, each still `taken` (a word the mod said
     * meanwhile stands) closed as `state` (`expired`: its chat is no longer on the board, outboxSweep.mjs `vanishedChatWords`; `dropped`: the lone
     * clear of before 0.31.0, handoverBoard.mjs `closeClearOnly`) with its reason and the time. The number closed.
     */
    async closeTaken(list, now) {
      const closed = []
      for (const { id, state, why } of list) {
        const message = messages.find(one => one.id === id)
        if (message === undefined || message.state !== 'taken' || !['expired', 'dropped'].includes(state)) continue
        Object.assign(message, { state, why, closedAt: now })
        closed.push({ id, state, why, closedAt: now })
      }
      if (closed.length > 0) await puts(closed)
      return closed.length
    },
    /**
     * B532: a word the chat could not type (failed) goes again after `afterMs`, up to `tries` times in all, while it is
     * not late; then it stays failed. It goes as a new word with its own id (`retryOf` the failed one, which names it in
     * `retriedAs`): the Workers mod types an id once per process. Not again: a word the mod refused for good (`final`, too
     * long or empty), a work line (src/work/deliver.mjs sends its own), and a word that failed before `failedAt` was kept.
     * B813: nor one whose why never passes by itself (a scheduled task not found): it is named at once (work/passing.mjs).
     * B1668: when the write fails, the new words are gone and the failed ones can be tried again (`addCopies`).
     */
    async retryFailed(now, keep, { afterMs = AGAIN_AFTER_MS, tries = TRIES, newId = () => randomBytes(8).toString('hex') } = {}) {
      const again = messages.filter(message => message.state === 'failed' && Number.isFinite(message.failedAt) && message.final !== true
        && passesBySelf(message.why) && message.command !== 'work' && message.command !== 'handover' && !isRefusedSet(message) && message.retriedAs === undefined && (message.tries ?? 1) < tries
        && now - message.failedAt >= afterMs && !isLate(message, now, keep))
      const pairs = again.map(message => {
        const { takenAt, takenBy, handTakenAt, backFrom, doubtAt, handChat, failedAt, why, retriedAs, failedSession, stoppedAt, stoppedSession, ...rest } = message
        return [message, { ...rest, id: newId(), state: 'waiting', retryOf: message.id }]
      })
      await addCopies(pairs)
      return pairs.map(([, copy]) => copy.id)
    },
    /**
     * The end of a hand-over's envelope, in ONE line: closed as dropped with `why` (only while it waits), marked `netAt`, or both. It's
     * closed in memory first, so nobody takes it meanwhile. When the write fails, nothing of it stands, so the next pass decides again.
     */
    async endHandover(id, { why = null, netAt = null }, now) {
      const message = messages.find(one => one.id === id)
      if (message === undefined) return false
      const fields = { ...(why !== null && message.state === 'waiting' ? { state: 'dropped', why, closedAt: now } : {}), ...(netAt === null ? {} : { netAt }) }
      const before = Object.keys(fields).map(key => [key, message[key]])
      if (before.length === 0) return false
      Object.assign(message, fields)
      try {
        await puts([{ id, ...fields }], true)
      } catch (error) {
        // Only what this call set, and only while it still says so: an answer of the chat's that came meanwhile stays. B1717: on the
        // word as it is now (a reload may have put a new object in its place), and only while it is still this call's (its time,
        // as a take's takenAt): an equal value is no proof, as another board drops an envelope with the same why (the review, R3).
        // B1885 (B1797's remark 2, chat 1's T1): two groups, each by its own time: the close ({ state, why, closedAt }) while the word's
        // closedAt is this call's, and netAt on its own while the word's netAt is this call's. Another board's close merged in by a
        // reload (its own closedAt, no netAt) keeps its close, and this call's netAt still goes: else the worker reads Unknown
        // (handover.mjs) until this process's next reload.
        const current = nowOf({ id })
        const isThisCall = key => (key === 'netAt' ? current.netAt === now : current.closedAt === now)
        for (const [key, value] of before) {
          if (!isThisCall(key) || current[key] !== fields[key]) continue
          if (value === undefined) delete current[key]
          else current[key] = value
        }
        throw error
      }
      return true
    },
    /** B285: changes a message the board holds (a held queue ask let go or dropped), written down like the others. */
    async update(id, fields) {
      const message = messages.find(one => one.id === id)
      if (message === undefined) return false
      // P3: `pickedUpAt` (the first busy or asking report that named the word) is written once, never overwritten.
      const { pickedUpAt, ...rest } = fields
      const kept = Number.isFinite(message.pickedUpAt) || pickedUpAt === undefined ? rest : fields
      Object.assign(message, kept)
      await puts([{ id, ...kept }])
      return true
    },
    /**
     * What the mod says became of the messages a chat took: typed into the chat, or not. B532: `why` (id to words) says
     * why one was not typed, `refused` the ids it refused for good (too long, no text): those are never tried again.
     * B577: `session` is the chat's session that took them (`failedSession` on a word that failed). A word the app
     * dropped because that session was stopped spends no try: it goes again at once as a new word (the mod types an id
     * once per process), which waits while that session stays stopped (src/stopped.mjs). B1668: the mod reports only
     * once, so when the write fails, the new word is kept from then (as `sayKept` keeps one) and written again together
     * with the word it stands for. The caller still gets the error. During its write the new word is not kept yet, so no
     * look writes it beside this.
     */
    async settle(to, { typed = [], failed = [], why = {}, refused = [], session = null }, now, { newId = () => randomBytes(8).toString('hex') } = {}) {
      const changed = []
      const again = []
      for (const message of messages) {
        if (message.to !== to || message.state !== 'taken') continue
        if (typed.includes(message.id)) changed.push(Object.assign(message, { state: 'delivered', deliveredAt: now }))
        else if (failed.includes(message.id) && !refused.includes(message.id) && isStoppedWhy(why[message.id])) {
          const { takenAt, takenBy, handTakenAt, backFrom, doubtAt, handChat, failedAt, why: _why, retriedAs, failedSession, stoppedAt, stoppedSession, ...rest } = message
          const copy = { ...rest, id: newId(), state: 'waiting', retryOf: message.id, stoppedAt: now, ...(session === null ? {} : { stoppedSession: session }) }
          // Not "failed": nothing failed for good, and the word that stands for it waits.
          changed.push(Object.assign(message, { state: 'stopped', failedAt: now, tries: message.tries ?? 0, why: why[message.id], retriedAs: copy.id }))
          again.push([message, copy])
        } else if (failed.includes(message.id) || refused.includes(message.id)) {
          changed.push(Object.assign(message, { state: 'failed', failedAt: now, tries: (message.tries ?? 0) + 1,
            ...(typeof why[message.id] === 'string' ? { why: why[message.id] } : {}), ...(refused.includes(message.id) ? { final: true } : {}),
            ...(session === null ? {} : { failedSession: session }) }))
        }
      }
      const copies = again.map(([, copy]) => copy)
      hold(copies)
      for (const [message, copy] of again) standsFor.set(copy.id, message)
      if (changed.length > 0) {
        const before = new Map(copies.map(copy => [copy.id, textOf(copy.id)]))
        try {
          await puts([...changed.map(({ id, state, deliveredAt, failedAt, tries, why: reason, final, failedSession, retriedAs }) => ({ id, state,
            ...(deliveredAt === undefined ? {} : { deliveredAt }), ...(failedAt === undefined ? {} : { failedAt, tries }),
            ...(reason === undefined ? {} : { why: reason }), ...(final === undefined ? {} : { final }),
            ...(failedSession === undefined ? {} : { failedSession }), ...(state === 'stopped' ? { retriedAs } : {}) })), ...copies])
          // One that changed meanwhile is written once more, as it is now.
          for (const { id } of copies) {
            if (textOf(id) === before.get(id)) letGo(id)
            else kept.add(id)
          }
        } catch (error) {
          for (const { id } of copies) kept.add(id)
          throw error
        }
      }
      return changed.length
    },
    /**
     * B577: a chat replaced under the same name (the old session gone, a new one on the board under that name; a chat
     * cleared is one too): the words that failed for its old session in the last `dayMs` and were not tried again go to
     * the new one as new words, each with its age (`take`). `sessions` maps a chat's name to the session the board shows
     * for it. What no longer matters among them the outbox sweep closes, as any waiting word. B1668: a failed write
     * leaves no new word, as in `retryFailed`. The ids sent.
     */
    async revive(sessions, now, keep, { dayMs = 24 * 60 * 60_000, newId = () => randomBytes(8).toString('hex') } = {}) {
      // T8.5: an envelope never goes again by itself: a failed one is its worker's held state (src/work/handover.mjs).
      const again = messages.filter(message => message.state === 'failed' && message.final !== true && message.retriedAs === undefined && message.command !== 'handover' && !isRefusedSet(message)
        && typeof message.failedSession === 'string' && typeof sessions.get(message.to) === 'string' && sessions.get(message.to) !== message.failedSession
        && Number.isFinite(message.failedAt) && now - message.failedAt < dayMs && !isLate(message, now, keep))
      const pairs = again.map(message => {
        const { takenAt, takenBy, handTakenAt, backFrom, doubtAt, handChat, failedAt, why, retriedAs, failedSession, stoppedAt, stoppedSession, ...rest } = message
        return [message, { ...rest, id: newId(), state: 'waiting', retryOf: message.id, revivedFor: sessions.get(message.to) }]
      })
      await addCopies(pairs)
      return pairs.map(([, copy]) => copy.id)
    },
  }
}

const nothing = async () => {}

/** A store that keeps everything in memory: the demo and the tests. `failWrites` lets a test make a write fail. */
export function memoryStore(lines = []) {
  let isFailing = false
  const store = storeOver([...lines], [], null, {
    history: nothing,
    alive: nothing,
    outbox: async () => {
      if (isFailing) throw new Error('The outbox could not be written.')
    },
  })
  return { ...store, failWrites: fails => { isFailing = fails } }
}

const jsonLines = values => `${values.map(value => JSON.stringify(value)).join('\n')}\n`

async function read(file) {
  try {
    return await readFile(file, 'utf8')
  } catch {
    return ''
  }
}

/**
 * B1717: a file's text for a reload: '' when it is not there, null when it can't be read (held by another program, a shortage of
 * open files: tried again first, write.mjs `again`). Only ENOENT is empty, so a failed read never empties the memory.
 */
export async function readNow(file, readText = path => readFile(path, 'utf8')) {
  const read = await readOrCode(file, readText)
  return typeof read === 'string' ? read : null
}

/** B1721: as `readNow`, but a file that can't be read gives `{ code }`, its error's code (EBUSY, EMFILE, ...), for the page's words. */
export async function readOrCode(file, readText = path => readFile(path, 'utf8')) {
  try {
    return await again(() => readText(file))
  } catch (error) {
    return error?.code === 'ENOENT' ? '' : { code: typeof error?.code === 'string' ? error.code : 'not readable' }
  }
}

/**
 * B1721: how long the start tries again a file it can't read, before it goes on without it and owes the read. A short hold is the
 * normal case (a virus scanner or the search indexer: B1707 saw Windows hold a file up to about 2 s), and the page is down while
 * the start waits, so a few seconds: long enough for such a hold, short enough that the keeper and the person see the page soon.
 */
export const START_READ_MS = 3000
/** B1721: the pause between two of those tries (each is `again`'s five, about 0.4 s). */
export const START_READ_PAUSE_MS = 250

/** B1721: a file's text at the start, tried for `ms`: its text ('' when it is not there), or `{ code }` when it still can't be read. */
export async function readAtStart(file, { readText = undefined, ms = START_READ_MS, pauseMs = START_READ_PAUSE_MS, now = Date.now, pause = wait => new Promise(done => setTimeout(done, wait)) } = {}) {
  const end = now() + ms
  for (;;) {
    const read = await readOrCode(file, readText)
    if (typeof read === 'string' || now() >= end) return read
    await pause(pauseMs)
  }
}

/**
 * The store over the files in `dir`. It marks the time the board was off as a gap. `start` (signals change 5): how this
 * board was started, `hand` or `keeper`, for the gap line. B1668: a test gives its own `append` (of the outbox),
 * `reading` (around a reload's read of the outbox) and `time`. B1717: and `appendHistory`, `readingHistory` (around a reload's read
 * of the history) and `readText` (a reload's read of a file).
 */
export async function fileStore(dir, now, { start = null, append = appendLines, reading = run => run(), time = CLOCK, appendHistory = appendLines, readingHistory = run => run(), readText = undefined, startRead = {} } = {}) {
  await mkdir(dir, { recursive: true })
  const files = { history: join(dir, 'history.jsonl'), outbox: join(dir, 'outbox.jsonl'), alive: join(dir, 'alive.json'), stop: join(dir, 'stop.json') }
  // B1721: only a file that is not there is empty (a new board). One that can't be read (held by another program, too many open files)
  // is tried for a few seconds, then counts as not read, never as empty: the store starts without its lines and owes the read
  // (`unread`), which a reload makes. `startRead` (a test's) sets `readAtStart`'s clock and tries.
  const unread = new Map()
  const atStart = async (file, name) => {
    // The tries go by the PC's own clock (a test's store clock may stand still); `since` by the store's.
    const read = await readAtStart(file, { readText, ...startRead })
    if (typeof read === 'string') return read
    unread.set(name, { code: read.code, since: time.now() })
    return ''
  }
  const { lines } = historyOf(await atStart(files.history, 'history.jsonl'))
  const firstOutbox = await atStart(files.outbox, 'outbox.jsonl')
  const aliveOf = async () => {
    try {
      const at = JSON.parse(await read(files.alive)).at
      return Number.isFinite(at) ? at : null
    } catch {
      // Never ran before, or the file is broken: the last line of the history stands in.
      return null
    }
  }
  const aliveAt = await aliveOf()
  const store = storeOver(lines, foldOutbox(firstOutbox), aliveAt, {
    // B406: a record starts on a line of its own, also after a line torn by a power cut; alive.json is never torn.
    history: added => appendHistory(files.history, jsonLines(added)),
    // B934: the board's heartbeat: no flush.
    alive: at => writeUnflushed(files.alive, JSON.stringify({ at })),
    outbox: changed => append(files.outbox, jsonLines(changed)),
  }, time, { outbox: linesById(firstOutbox).byId, unread })
  // Signals change 1: why the board ended last (data/stop.json), taken once: the file is removed at this start.
  const stop = takeStop(files.stop)
  let gap = null
  /**
   * B1721: the gap line this start owes: written at the start, or, when a file was not read, once a reload read them all (`owesGap`),
   * with the start's own time `now` and when the board last ran as alive.json says then (nothing has written it meanwhile: `alive`
   * waits for the reads too). A `ran` line at the start's time follows it: the board ran from then, though it sent and wrote nothing.
   */
  let owesGap = unread.size > 0
  if (!owesGap) {
    gap = startGap(lines, aliveAt, now, stop, start)
    if (gap !== null) await store.record([gap])
  }
  const payGap = async () => {
    owesGap = false
    const lastAlive = await aliveOf()
    store.aliveRead(lastAlive)
    gap = startGap(store.lines(), lastAlive, now, stop, start)
    if (gap !== null) await store.record([gap, { at: now, ran: true }])
    // It ran until now (its page answered): a look's own gap rule (`tick`) would else read the wait as a second time off.
    await store.alive(time.now())
  }
  return {
    ...store,
    /** The gap line this start wrote, or null for a start without a gap (the state's `board.lastStop` is made of it). B1721: null until it is written. */
    get startedGap() {
      return gap
    },
    /**
     * B488: reads the files again into the memory the store holds, in place. Of two board processes on one folder only
     * one writes (the one that runs the loops): the other reads what it wrote, and the one that takes over starts
     * from it, so it neither hands out a word twice nor writes an old state over a newer one.
     * B1717: one rule, for every kind of change: a reload never puts back an older state of a word or line than this process
     * knows (the store's `reread`: its own lines that a read has not are added; an older read never replaces a newer one; a
     * failed read changes nothing). It throws when a file could not be read, after taking over the other, so its loop shows it.
     */
    async reload() {
      const failed = await store.reread({
        history: () => readingHistory(() => readOrCode(files.history, readText)),
        outbox: () => reading(() => readOrCode(files.outbox, readText)),
      })
      // B1721: the start's owed read is this one: an error that says so, as the store's refusals do, while a file is still not read.
      if (store.unread().length > 0) throw unreadError(store.unread())
      // B1721: once every file is read, the gap line the start owes (once: a write that fails leaves it in the memory, as a look's line).
      if (owesGap) await payGap()
      // B529: and when it last ran, so the first look of the one that takes over sees no gap the other did not have
      try {
        store.aliveRead(JSON.parse(await read(files.alive)).at)
      } catch {
        // none written yet, or broken: the time read before stands
      }
      if (failed.length > 0) throw new Error(`could not be read, so what was known stays: ${failed.join(', ')}`)
    },
  }
}

/** One look at the board: records what changed since the last one. `state` is the `/api/state` object. */
export async function tick(store, state, now) {
  const aliveAt = store.aliveAt()
  // P5: a came-down line (src/stillTrue.mjs) is no look of a chat: the last line that is, tells whether the board was off.
  const last = store.lines().findLast(line => !isCameDown(line))
  // After a start the gap is written already (`startGap`); a sleep in the middle of a run is written here.
  if (aliveAt !== null && now - aliveAt > GAP_MS && last !== undefined && (last.gap !== true || aliveAt > last.at)) {
    await store.record([{ at: Math.max(aliveAt, last.at), gap: true }])
  }
  const chats = state.chats.filter(chat => !chat.isLeftover)
  await store.record(changes(lastByChat(store.lines()), chats, now, { isPersonPause: state.pause?.state === 'pausing' }))
  // Pause truth item 5: a gap that no chat line followed (the trial board has no chats) ends at this look: the board answers, so it is not off.
  if (store.lines().findLast(line => !isCameDown(line))?.gap === true) await store.record([{ at: now, ran: true }])
  await store.alive(now)
}

/**
 * The person's "Dismiss" on the restart banner's copied word: kept on the word in the outbox (`dismissedAt`), so the
 * banner leaves that word alone from then on. Refused for a word that is not waiting to be pasted.
 */
export async function dismissCopied(store, id, now) {
  const message = store.outbox().find(one => one.id === id)
  if (message === undefined || message.state !== 'copied') return { ok: false, status: 409, why: 'That word is not waiting to be pasted any more.' }
  await store.update(id, { dismissedAt: now })
  return { ok: true, message: { id, dismissedAt: now } }
}
