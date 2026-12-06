// Away part 6 ("I'm back", the person's choice A of 2026-12-01; design: .claude/plans/away-part46-design.md, "Part 6"): one summary of
// the last Away, from when it went on (`ended.since`) to when it ended (`ended.at`), made from the board's own records once it ended. It
// costs no tokens and no chat writes it. PURE: every record comes in as it was read (a text, a list), or null when it could not be read.
// A line whose record is missing or broken says "not known" (`{ known: false, why }`), never a zero it cannot stand behind, and nothing
// here throws on a record. The PC's line (`pc`) is the sleep rule's (src/sleepLog.mjs), filled in after the summary is saved.

import { gapsOf, isCameDown, parseHistory } from './history.mjs'
import { doneSteps } from './work/doneDays.mjs'
import { valueOf } from './work/item.mjs'
import { isQaTask } from './work/qaTask.mjs'

const MIN = 60_000
const notKnown = why => ({ known: false, why })
const minutes = ms => Math.round(ms / MIN)
const isWorker = chat => /^Worker \d+$/.test(String(chat ?? ''))

/** The items of the work store as a Map by id, from a Map or any list of items; null when there is none. */
const byId = items => {
  if (items === null || items === undefined || typeof items[Symbol.iterator] !== 'function') return null
  const list = items instanceof Map ? [...items.values()] : [...items]
  return new Map(list.filter(item => item?.head instanceof Map).map(item => [valueOf(item, 'Id'), item]))
}

/**
 * Needs you, first: the open asks of the store that the board shows the person in Needs your attention (`forYou`, the state's own list,
 * made by work/lists.mjs `storeNeeds` with the Autopilot routes), still open in the store now: `[{ id, title, of }]` by id.
 */
export function needsYouOf(forYou, items) {
  const store = byId(items)
  if (!Array.isArray(forYou) || store === null) return notKnown('the work store or the list of what needs you could not be read')
  const asks = forYou.filter(need => typeof need?.workId === 'string' && /^Q\d+$/.test(need.workId) && valueOf(store.get(need.workId), 'State') === 'open')
    .map(need => ({ id: need.workId, title: String(need.title ?? valueOf(store.get(need.workId), 'Title') ?? ''), of: need.of ?? null }))
  const unique = [...new Map(asks.map(ask => [ask.id, ask])).values()]
  return { known: true, asks: unique.sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true })) }
}

/**
 * The steps that went to done from `from` to `to` (the store's History keeps minutes, so the minute Away went on counts), by
 * work/doneDays.mjs `doneSteps`. A result check (a Quality Assurance task: its head `Checks`, work/qaTask.mjs `isQaTask`) is counted
 * apart: `{ known, tasks, steps: [{ id, title, goal, at }], checks }`.
 */
export function doneOf(items, from, to, { prefix = '' } = {}) {
  const store = byId(items)
  if (store === null) return notKnown('the work store could not be read')
  const start = from - (from % MIN)
  const done = doneSteps([...store.values()], { prefix }).filter(step => step.at >= start && step.at <= to)
  const checks = done.filter(step => isQaTask(store.get(step.id)))
  const steps = done.filter(step => !isQaTask(store.get(step.id))).map(({ id, title, goal, at }) => ({ id, title, goal, at }))
  return { known: true, tasks: steps.length, steps, checks: checks.length }
}

/**
 * The lines of a .jsonl text that parse to an object, and review 9: `brokenInside`, whether a line that does not parse could lie in the
 * window `from`-`to` (its neighbours' times, `atOf`, around it: a torn line between two good ones before the window cannot).
 */
const jsonLines = (text, from, to, atOf) => {
  const raw = String(text).split('\n').filter(line => line.trim() !== '')
  const read = raw.map(line => {
    try {
      const one = JSON.parse(line)
      return one !== null && typeof one === 'object' ? one : undefined
    } catch {
      // A broken line is left out of the counts; when it could lie in the window the count is "not known" (below).
      return undefined
    }
  })
  const times = read.map(one => (one === undefined ? Number.NaN : atOf(one)))
  const brokenInside = read.some((one, at) => {
    if (one !== undefined) return false
    const before = times.slice(0, at).findLast(Number.isFinite) ?? -Infinity
    const after = times.slice(at + 1).find(Number.isFinite) ?? Infinity
    return before <= to && after >= from
  })
  return { lines: read.filter(one => one !== undefined), brokenInside }
}

/**
 * The go-lives from `from` to `to`, from data/landings.jsonl (`text`; null: not there or unreadable): how many landed and how many were
 * refused, with the refused branches (each once). Any other result is counted in `other`. A file there and empty is a true zero; a line
 * that cannot be read and may lie in the window makes the count "not known" (review 9).
 */
export function goLivesOf(text, from, to) {
  if (typeof text !== 'string') return notKnown('the go-live record could not be read')
  const { lines, brokenInside } = jsonLines(text, from, to, line => Date.parse(line.at))
  if (brokenInside) return notKnown('the go-live record has a line from that time that cannot be read')
  const inside = lines.filter(line => { const at = Date.parse(line.at); return Number.isFinite(at) && at >= from && at <= to })
  const refused = inside.filter(line => line.result === 'refused')
  return {
    known: true,
    landed: inside.filter(line => line.result === 'landed').length,
    refused: refused.length,
    refusedBranches: [...new Set(refused.map(line => String(line.branch ?? '')).filter(Boolean))],
    other: inside.filter(line => line.result !== 'landed' && line.result !== 'refused').length,
  }
}

/** Where the workers' minutes come from: said beside them, as the design asks. */
export const WORKERS_BASIS = 'only the minutes the board ran (data/history.jsonl; the time after its gap lines, and after its last look, is left out)'

/**
 * The workers from `from` to `to`, all together (data/history.jsonl, `text`: a line per change of a chat's state, and gap lines where the
 * board was off): minutes free and minutes waiting for the person ("waiting"), only in the minutes the board ran (`recordedMinutes`; a gap
 * forgets every chat's state until its next line, history.mjs `lastByChat`). Review 3: `aliveAt`, the board's last look, closes a gap the
 * tick has not written yet (a sleep the board woke from just now), as the board's own `gapsOf` reads it. Review 4: only the workers the
 * board lists (`names`, as today() in history.mjs; undefined: every worker of the file). Not known: no file, no line, a list of workers
 * that could not be read, a line that cannot be read in that time (review 9), or a record that begins after Away went on.
 */
export function workersOf(text, from, to, { aliveAt = null, names } = {}) {
  if (typeof text !== 'string') return notKnown("the board's record of the workers could not be read")
  if (names === null) return notKnown('the list of workers could not be read')
  const listed = Array.isArray(names) ? new Set(names) : null
  if (jsonLines(text, from, to, line => line.at).brokenInside) return notKnown("the board's record of the workers has a line from that time that cannot be read")
  const lines = parseHistory(text).filter(line => !isCameDown(line))
  if (lines.length === 0) return notKnown("the board's record of the workers is empty")
  if (lines[0].at > from) return notKnown("the board's record of the workers begins after Away went on")
  const clip = (a, b) => Math.max(0, Math.min(b, to) - Math.max(a, from))
  const upTo = lines.filter(line => line.at <= to)
  const gaps = gapsOf(upTo, to, Number.isFinite(aliveAt) ? aliveAt : null)
  const offMs = gaps.reduce((sum, gap) => sum + clip(gap.from, gap.to), 0)
  // A span's minutes in the window, without the time the board was off.
  const ran = (a, b) => clip(a, b) - gaps.reduce((sum, gap) => sum + clip(Math.max(a, gap.from), Math.min(b, gap.to)), 0)
  const spent = { free: 0, waiting: 0 }
  const open = new Map()
  const close = (chat, at) => {
    const span = open.get(chat)
    if (span === undefined) return
    open.delete(chat)
    if (Object.hasOwn(spent, span.state)) spent[span.state] += ran(span.at, at)
  }
  for (const line of upTo) {
    if (line.gap === true) {
      for (const chat of [...open.keys()]) close(chat, line.at)
      continue
    }
    if (!isWorker(line.chat) || (listed !== null && !listed.has(line.chat))) continue
    close(line.chat, line.at)
    open.set(line.chat, { state: line.state, at: line.at })
  }
  for (const chat of [...open.keys()]) close(chat, to)
  return {
    known: true, freeMinutes: minutes(spent.free), waitingMinutes: minutes(spent.waiting),
    recordedMinutes: minutes(Math.max(0, to - from - offMs)), windowMinutes: minutes(to - from), basis: WORKERS_BASIS,
  }
}

/**
 * The summary of an Away that ended (`ended`, src/cpu.mjs `endedOf`), as data/away-back.json keeps it: `{ from, to, how, by, who, until,
 * builtAt, seen: null, needsYou, done, goLives, workers, pc: null }`. `records`: `{ items, forYou, landings, history, prefix, aliveAt,
 * workers }` as read (null for each that could not be; `workers` the worker names the board lists, `aliveAt` its last look). `pc` stays null until the sleep rule has answered.
 */
export function awaySummary(ended, records, builtAt) {
  const { items = null, forYou = null, landings = null, history = null, prefix = '', aliveAt = null, workers = null } = records ?? {}
  const from = ended.since
  const to = ended.at
  const known = Number.isFinite(from) && Number.isFinite(to) && from <= to
  const each = make => (known ? make() : notKnown('when Away went on is not known'))
  return {
    from: Number.isFinite(from) ? from : null, to, how: ended.how, by: ended.by ?? null, who: ended.who ?? null, until: ended.until ?? null,
    builtAt, seen: null,
    needsYou: needsYouOf(forYou, items),
    done: each(() => doneOf(items, from, to, { prefix })),
    goLives: each(() => goLivesOf(landings, from, to)),
    workers: each(() => workersOf(history, from, to, { aliveAt, names: Array.isArray(workers) ? workers : null })),
    pc: null,
  }
}

/**
 * C7: the not-known reasons go-live 1 wrote, which named files, and their plain words now. A summary kept by go-live 1 (an Away that
 * ended before this landed) is read with the new words.
 */
export const OLD_REASONS = Object.freeze({
  'data/landings.jsonl could not be read': 'the go-live record could not be read',
  'a line of data/landings.jsonl in that time cannot be read': 'the go-live record has a line from that time that cannot be read',
  'data/history.jsonl could not be read': "the board's record of the workers could not be read",
  'a line of data/history.jsonl in that time cannot be read': "the board's record of the workers has a line from that time that cannot be read",
  'data/history.jsonl has no line': "the board's record of the workers is empty",
  'data/history.jsonl begins after Away went on': "the board's record of the workers begins after Away went on",
})
const PARTS = ['needsYou', 'done', 'goLives', 'workers']

/** A kept summary (data/away-back.json's text) as it was written (C7: old reasons in today's words), or null for one that is not there, broken, or of no Away. */
export function keptSummaryOf(text) {
  try {
    const kept = JSON.parse(String(text))
    if (kept === null || typeof kept !== 'object' || !Number.isFinite(kept.to)) return null
    for (const part of PARTS) {
      const line = kept[part]
      if (line !== null && typeof line === 'object' && line.known === false && Object.hasOwn(OLD_REASONS, line.why)) kept[part] = { ...line, why: OLD_REASONS[line.why] }
    }
    return kept
  } catch {
    // Broken: as if none was kept (a new end of Away writes it anew).
    return null
  }
}
