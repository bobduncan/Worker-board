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

/** The lines of a .jsonl text that parse to an object; `broken` when the text has lines and none of them does. */
const jsonLines = text => {
  const raw = String(text).split('\n').filter(line => line.trim() !== '')
  const lines = raw.flatMap(line => {
    try {
      const one = JSON.parse(line)
      return one !== null && typeof one === 'object' ? [one] : []
    } catch {
      // A broken line is left out; a text of broken lines only is "not known" (below).
      return []
    }
  })
  return { lines, broken: raw.length > 0 && lines.length === 0 }
}

/**
 * The go-lives from `from` to `to`, from data/landings.jsonl (`text`; null: not there or unreadable): how many landed and how many were
 * refused, with the refused branches (each once). Any other result is counted in `other`. A file there and empty is a true zero.
 */
export function goLivesOf(text, from, to) {
  if (typeof text !== 'string') return notKnown('data/landings.jsonl could not be read')
  const { lines, broken } = jsonLines(text)
  if (broken) return notKnown('data/landings.jsonl is broken')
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
export const WORKERS_BASIS = 'only the minutes the board ran (data/history.jsonl; the time after its gap lines is left out)'

/**
 * The workers from `from` to `to`, all together (data/history.jsonl, `text`: a line per change of a chat's state, and gap lines where the
 * board was off): minutes free and minutes waiting for the person ("waiting"), only in the minutes the board ran (`recordedMinutes`; a gap
 * forgets every chat's state until its next line, history.mjs `lastByChat`). Not known: no file, no line, or a record that begins after
 * Away went on (its state at the start is not known).
 */
export function workersOf(text, from, to) {
  if (typeof text !== 'string') return notKnown('data/history.jsonl could not be read')
  const lines = parseHistory(text).filter(line => !isCameDown(line))
  if (lines.length === 0) return notKnown('data/history.jsonl has no line')
  if (lines[0].at > from) return notKnown('data/history.jsonl begins after Away went on')
  const clip = (a, b) => Math.max(0, Math.min(b, to) - Math.max(a, from))
  const gaps = gapsOf(lines, to)
  const offMs = gaps.reduce((sum, gap) => sum + clip(gap.from, gap.to), 0)
  const spent = { free: 0, waiting: 0 }
  const open = new Map()
  const close = (chat, at) => {
    const span = open.get(chat)
    if (span === undefined) return
    open.delete(chat)
    if (Object.hasOwn(spent, span.state)) spent[span.state] += clip(span.at, at)
  }
  for (const line of lines) {
    if (line.at > to) break
    if (line.gap === true) {
      for (const chat of [...open.keys()]) close(chat, line.at)
      continue
    }
    if (!isWorker(line.chat)) continue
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
 * builtAt, seen: null, needsYou, done, goLives, workers, pc: null }`. `records`: `{ items, forYou, landings, history, prefix }` as read
 * (null for each that could not be). `pc` stays null until the sleep rule has answered.
 */
export function awaySummary(ended, records, builtAt) {
  const { items = null, forYou = null, landings = null, history = null, prefix = '' } = records ?? {}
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
    workers: each(() => workersOf(history, from, to)),
    pc: null,
  }
}

/** A kept summary (data/away-back.json's text) as it was written, or null for one that is not there, broken, or of no Away. */
export function keptSummaryOf(text) {
  try {
    const kept = JSON.parse(String(text))
    return kept !== null && typeof kept === 'object' && Number.isFinite(kept.to) ? kept : null
  } catch {
    // Broken: as if none was kept (a new end of Away writes it anew).
    return null
  }
}
