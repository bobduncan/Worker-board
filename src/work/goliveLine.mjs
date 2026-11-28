// P3, the go-live line (the delivery review's proposal 3; chat 1's go, 2026-11-28; brief .claude/overview/briefs/p3-golive-line.md).
// A board branch that passed chat 1's review waits in one line that lands branches one at a time, in order, with tools/land.ps1 (its
// rules unchanged). Its worker is free at once: the step is "in line", in no hold set. The line lands it (the step → review, the check
// as after a report) or returns it (→ refined with a `Returned` field, first in the hand-out, to its builder when free).
//
// This module is the plain logic and the line's file: `<data dir>/golive-line.json`, `{ items: [{ step, branch, head, by, at, go,
// result, held, state: 'waiting' | 'landing', pid?, startedAt?, goneAt? }] }`, in the line's order. The work API (`line`, `line-hold`,
// `line-move`, `line-out`) and the board's runner (src/goliveRunner.mjs) change it, one change at a time in the board's process.

import { randomBytes } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

/** The line's file in the board's data folder. */
export const LINE_FILE = 'golive-line.json'
export const lineFileOf = dataDir => join(dataDir, LINE_FILE)
/** A landing whose land.ps1 is gone this long with no landings line is returned (its landing ended without a word). */
export const GONE_MS = 20 * 60_000
/** A refusal of land.ps1 that only says the slot is busy: the item stays first and is tried at the next pass. */
export const SLOT_BUSY = /land after it|slot taken/i
/** The words of a landing that ended with no landings line. */
export const ENDED_WITHOUT_LINE = "the go-live line's landing ended without a line"
/** The History words, so the measures read them back (the brief's "Measure"). */
export const IN_LINE_WORDS = 'In the go-live line since'
export const WENT_LIVE_WORDS = 'Went live'
const STATES = ['waiting', 'landing']

const text = value => (typeof value === 'string' ? value.trim() : '')
const lower = value => text(value).toLowerCase()

/** One item of the line as kept, or null for one that cannot be read. */
function itemOf(raw) {
  if (raw === null || typeof raw !== 'object' || !/^B\d+$/.test(text(raw.step)) || text(raw.branch) === '' || !/^[0-9a-f]{7,40}$/i.test(text(raw.head))) return null
  const one = { step: text(raw.step), branch: text(raw.branch), head: text(raw.head).toLowerCase(), by: text(raw.by), at: Number.isFinite(raw.at) ? raw.at : null, go: text(raw.go), result: text(raw.result), held: raw.held === true, state: STATES.includes(raw.state) ? raw.state : 'waiting' }
  if (one.state === 'landing') {
    one.pid = Number.isInteger(raw.pid) ? raw.pid : null
    one.startedAt = Number.isFinite(raw.startedAt) ? raw.startedAt : null
    if (Number.isFinite(raw.goneAt)) one.goneAt = raw.goneAt
  }
  if (typeof raw.given === 'string' && raw.given !== '') one.given = raw.given
  if (typeof raw.merged === 'string' && raw.merged !== '') one.merged = raw.merged
  if (Number.isFinite(raw.whole)) one.whole = raw.whole
  if (typeof raw.lastError === 'string' && raw.lastError !== '') one.lastError = raw.lastError
  return one
}

/** The line from its file's text: `{ items }`, an empty line for none or a text that is no line. */
export function parseLine(words) {
  let raw = null
  try {
    raw = JSON.parse(String(words ?? '').replace(/^﻿/, ''))
  } catch {
    raw = null
  }
  const items = Array.isArray(raw?.items) ? raw.items.map(itemOf).filter(one => one !== null) : []
  // One item per step: the first stands.
  return { items: items.filter((one, index) => items.findIndex(other => other.step === one.step) === index) }
}

/** The item of a step, or null. */
export const itemFor = (line, step) => line.items.find(one => one.step === step) ?? null
/** The place of a step in the line, 1 for the first; 0 for a step not in it. */
export const placeOf = (line, step) => line.items.findIndex(one => one.step === step) + 1
/** The item that lands now (one at a time), or null. */
export const landingOf = line => line.items.find(one => one.state === 'landing') ?? null
/** The next item to land: the first waiting one not held, none while another lands. */
export const nextItem = line => (landingOf(line) !== null ? null : line.items.find(one => one.state === 'waiting' && !one.held) ?? null)

/** The line with the step's item put last (a new entry; a step already in it keeps its place, with the new facts). */
export function withItem(line, item) {
  const known = itemFor(line, item.step)
  if (known !== null) return { items: line.items.map(one => (one.step === item.step ? { ...one, ...item, held: one.held, state: one.state === 'landing' ? 'landing' : 'waiting' } : one)) }
  return { items: [...line.items, { held: false, state: 'waiting', ...item }] }
}
/** The line without the step's item. */
export const withoutItem = (line, step) => ({ items: line.items.filter(one => one.step !== step) })
/** The line with the step's item held (`on` true) or let go. */
export const withHeld = (line, step, on) => ({ items: line.items.map(one => (one.step === step ? { ...one, held: on === true } : one)) })
/** The line with the step's item changed by `change` (an object of fields; a field set to undefined is removed). */
export function withChange(line, step, change) {
  return {
    items: line.items.map(one => {
      if (one.step !== step) return one
      const next = { ...one, ...change }
      for (const key of Object.keys(next)) if (next[key] === undefined) delete next[key]
      return next
    }),
  }
}
/** The line with the step's item moved in front of `before`'s (null or a step not in the line: last). */
export function withMoved(line, step, before = null) {
  const item = itemFor(line, step)
  if (item === null || item.step === before) return line
  const rest = line.items.filter(one => one.step !== step)
  const at = before === null ? -1 : rest.findIndex(one => one.step === before)
  return { items: at < 0 ? [...rest, item] : [...rest.slice(0, at), item, ...rest.slice(at)] }
}

/** Whether a landings line is the item's: its branch (any case) and the head it lands. */
const isItems = (item, landing) => lower(landing?.branch) === lower(item.branch) && lower(landing?.head) === lower(item.head)

/**
 * What became of a landing item, from the landings lines (`landings`: `{ at (ms), branch, head, result, why, after, gateLog }`):
 * `{ kind: 'landed', line }`, `{ kind: 'again', line }` (refused only because the slot was busy: it stays first),
 * `{ kind: 'returned', why, gateLog, line }` (refused for its own reason, rolled back), `{ kind: 'gone' }` (its land.ps1 ran no more:
 * `goneAt` to record), or null (it still lands). Only a line for the item's branch AND head at or after its start counts, so an
 * older landing of the same branch never decides it; the newest such line decides. `runs(pid)` whether its land.ps1 still runs.
 */
export function landingResult(item, landings, { now, runs = () => true, goneMs = GONE_MS } = {}) {
  if (item === null || item?.state !== 'landing') return null
  const started = Number.isFinite(item.startedAt) ? item.startedAt : -Infinity
  const mine = (Array.isArray(landings) ? landings : []).filter(one => Number.isFinite(one?.at) && one.at >= started && isItems(item, one)).sort((a, b) => b.at - a.at)
  const line = mine[0]
  if (line !== undefined) {
    if (line.result === 'landed') return { kind: 'landed', line }
    if (line.result === 'refused' && SLOT_BUSY.test(String(line.why ?? ''))) return { kind: 'again', line }
    return { kind: 'returned', why: `${line.result === 'refused' ? 'refused' : line.result}: ${text(line.why) || 'no reason named'}`, gateLog: typeof line.gateLog === 'string' && line.gateLog !== '' ? line.gateLog : null, line }
  }
  const isRunning = Number.isInteger(item.pid) && runs(item.pid)
  if (isRunning) return null
  if (!Number.isFinite(item.goneAt)) return { kind: 'gone' }
  return now - item.goneAt >= goneMs ? { kind: 'returned', why: ENDED_WITHOUT_LINE, gateLog: null, line: null } : null
}

/** Why the runner starts no landing now, or null when it may: Pause all, a CPU mode not full, a landing lock held. */
export function startHold({ paused = false, level = 'full', lockBusy = null } = {}) {
  if (paused) return 'Pause all is on'
  if (level !== 'full') return `the CPU mode is ${level || 'unknown'}, not full`
  if (lockBusy !== null && lockBusy !== undefined && lockBusy !== false) return `a landing runs (${lockBusy})`
  return null
}

/** The step's `Returned` field: "<why> · <gate log> · failing: <files>". */
export const returnedField = ({ why, gateLog = null, failing = [] }) => `${text(why).replace(/ · /g, ', ') || 'returned'} · ${gateLog ?? 'no gate log'} · failing: ${failing.length === 0 ? 'none named' : failing.join(', ')}`

/** The landings lines of `<data dir>/landings.jsonl` as the line reads them: `{ at (ms), by, branch, head, result, why, after, gateLog }`. */
export function landingsOf(words) {
  const lines = []
  for (const one of String(words ?? '').split('\n')) {
    if (one.trim() === '') continue
    try {
      const read = JSON.parse(one)
      const at = Date.parse(read?.at)
      if (!Number.isFinite(at) || typeof read.branch !== 'string') continue
      lines.push({ at, by: read.by ?? null, branch: read.branch, head: typeof read.head === 'string' ? read.head : null, result: read.result ?? 'unknown', why: read.why ?? null, after: typeof read.after === 'string' ? read.after : null, gateLog: typeof read.gateLog === 'string' ? read.gateLog : null })
    } catch {
      // a torn line: left out
    }
  }
  return lines
}

/** The History line of a step's move into the line, by its builder. */
const INTO_LINE = /^-\s+\S+ \S+ ([^:]{1,80}): in progress → in line\b/
/** The builder of a step that went through the line: who moved it in, last; null for none. */
export const lineBuilderOf = item => (item?.sections?.get('History') ?? []).map(one => INTO_LINE.exec(String(one))?.[1]).filter(Boolean).at(-1) ?? null
/** Whether a step came back from the line (its `Returned` field). */
export const isReturned = item => {
  const value = item?.head?.get('Returned')
  return typeof value === 'string' && value !== '' && value !== '-'
}

const minutes = ms => Math.max(0, Math.round(ms / 60_000))
/** "In the go-live line since 2026-11-28 15:24 (go: <words>; place 2)". */
export const inLineWords = (at, go, place) => `${IN_LINE_WORDS} ${at} (go: ${go}; place ${place})`
/** "Went live 2026-11-28 16:02 as 4ba4f404 (waited 38 min in the line)". */
export const wentLiveWords = (at, after, waitedMs) => `${WENT_LIVE_WORDS} ${at} as ${String(after ?? '').slice(0, 8) || 'its head'} (waited ${minutes(waitedMs)} min in the line)`
/** The review's wait, written at the entry: "review running: waited 42 min on chat 1 (its review and go to land, since 14:40) before the go-live line". */
export const reviewWaitWords = (wait, nowMs) => `review running: waited ${minutes(nowMs - wait.since)} min on ${wait.who} (${wait.what}, since ${wait.at.slice(11)}) before the go-live line`
/** The builder's word when the line returns its step. */
export const returnedWord = (id, why) => `${id} came back from the go-live line (${why}): it is first in the hand-out, to you when you are free; its branch is kept.`

// The file: one change at a time in the board's process (the work API and the runner both change it), written whole (a temp, then a rename).

const chains = new Map()
/** Reads the line's file: `{ items }`. */
export async function readLine(file) {
  try {
    return parseLine(await readFile(file, 'utf8'))
  } catch (error) {
    if (error?.code === 'ENOENT') return { items: [] }
    throw error
  }
}
async function writeLine(file, line) {
  await mkdir(dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
  await writeFile(temp, `${JSON.stringify({ items: line.items }, null, 1)}\n`)
  await rename(temp, file)
}
/**
 * Changes the line's file: `change(line)` answers the new line (or the same, then nothing is written) or `{ line, value }`; the
 * answer is `value` (or the new line). One change at a time per file.
 */
export function updateLine(file, change) {
  const before = chains.get(file) ?? Promise.resolve()
  const run = before.catch(() => {}).then(async () => {
    const now = await readLine(file)
    const answer = await change(now)
    const next = answer !== null && typeof answer === 'object' && 'line' in answer ? answer.line : answer
    if (next !== null && next !== undefined && next !== now) await writeLine(file, next)
    return answer !== null && typeof answer === 'object' && 'value' in answer ? answer.value : next
  })
  chains.set(file, run)
  return run
}
