// P3, the go-live line (the delivery review's proposal 3; chat 1's go, 2026-11-28; brief .claude/overview/briefs/p3-golive-line.md).
// A board branch that passed chat 1's review waits in one line that lands branches one at a time, in order, with tools/land.ps1 (its
// rules unchanged). Its worker is free at once: the step is "in line", in no hold set. The line lands it (the step → review, the check
// as after a report) or returns it (→ refined with a `Returned` field, first in the hand-out, to its builder when free).
//
// This module is the plain logic and the line's file: `<data dir>/golive-line.json`, `{ items: [{ step, branch, head, by, at, go,
// result, held, state: 'waiting' | 'landing', pid?, startedAt?, goneAt?, outAsked?, retryAt?, pushing?, pushed? }], faults, lastFault, stopped }`, in the
// line's order. The file is the line's truth: an item leaves it only by a work action or a result the runner read.
// Chat 1's core review (2026-11-28): only the change's own refusal returns a step (a test file that failed again alone, the mod gate, a
// merge conflict); a fault of the PC or the checkout keeps the item first and tries again after 2, 5 and 10 minutes, and three faults in
// a row stop the line (no starts) until the main chat or the person lets it go on (`line-go`); Main gets a note naming the fault. The work API (`line`, `line-hold`,
// `line-move`, `line-out`) and the board's runner (src/goliveRunner.mjs) change it, one change at a time in the board's process.

import { randomBytes } from 'node:crypto'

import { landingCapMs } from '../landing.mjs'
import { again, moveInPlace } from '../write.mjs'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { moveOf, writerOf } from './reportLines.mjs'

/** The line's file in the board's data folder. */
export const LINE_FILE = 'golive-line.json'
export const lineFileOf = dataDir => join(dataDir, LINE_FILE)
/** A landing whose land.ps1 is gone this long with no landings line counts as a fault (its landing ended without a word). */
export const GONE_MS = 20 * 60_000
/**
 * A landings line is read by its `kind` alone (src/landing.mjs landingKind, written by land.ps1), never by its words: landed lands;
 * own-gate returns the step; rolled-back returns it AND counts a fault (never merged with main again: main holds its revert);
 * rollback-failed returns it and stops the line at once; slot-busy tries again at once; own-merge, pc-fault, an unknown kind or a line
 * without one (written before the field) is a fault (the backoff, three in a row stop the line).
 */
export const RETURNS = ['own-gate', 'rolled-back', 'rollback-failed']
// Chat 1's third check (5): own-merge (main moved after the runner's merge, or local main is ahead of origin) is a fault, tried again
// with the backoff and counted toward the stop; only a busy slot is tried again at once.
export const AGAIN = ['slot-busy']
/**
 * Chat 1 (2026-11-30, with one-check): a run that reached its 20-minute limit or stalled: the change is not to blame. The item goes back
 * once, first in the line, with no fault counted; the second time it is held and Main is told once, with the files the check left open
 * (one-check 472ae65a, chat 2: `stop.open` on the landings line; `stop` is null when land.ps1 could not read what the stop meant, and an
 * own-gate line may carry `stop` too, so the kind alone decides).
 */
export const UNCHECKED = ['could-not-check']
/** The kinds of a rollback: the step is returned AND the line counts a fault (rollback-failed stops it at once). */
export const ROLLBACKS = ['rolled-back', 'rollback-failed']
/** The waits after a fault in a row, then the line stops. */
export const FAULT_BACKOFF_MS = [2 * 60_000, 5 * 60_000, 10 * 60_000]
export const FAULTS_TO_STOP = 3
/** The words of a landing that ended with no landings line. */
export const ENDED_WITHOUT_LINE = "the go-live line's landing ended without a line"
/** The History words, so the measures read them back (the brief's "Measure"). */
export const IN_LINE_WORDS = 'In the go-live line since'
export const WENT_LIVE_WORDS = 'Went live'
/**
 * Part B's last check (2026-12-05, 2): whether the step's History says it left the line after its last entry: its newest move out of
 * 'in line' comes after its newest move into it. Such a step's item is a leftover (the line's write after the step's move failed) even
 * when the hand-out has moved the returned step on already (queued, taken, in progress): the state alone cannot tell it from a step
 * that never left. The History lines as the store writes them ("- <stamp> <who>: <from> → <to> ..."). B1715 (chat 1's early core review,
 * 1): each move as the line's own words (reportLines.mjs `moveOf`), never "in line → review" in a go's words, a why or a checkpoint.
 * Failing would look like: a go text or a why that quotes a move out of the line drops a step from the line (goliveRunner.mjs); or a
 * real return not seen, so a leftover item stays in the line.
 */
export function leftLineByHistory(history) {
  const moves = Array.isArray(history) ? history.map(one => moveOf(String(one))) : []
  const newest = test => moves.reduce((found, one, at) => (one !== null && test(one) ? at : found), -1)
  const into = newest(one => one.to === 'in line' && one.from !== 'in line')
  const out = newest(one => one.from === 'in line' && one.to !== 'in line')
  return out > into
}
const STATES = ['waiting', 'landing']

const text = value => (typeof value === 'string' ? value.trim() : '')
const lower = value => text(value).toLowerCase()

/** One item of the line as kept, or null for one that cannot be read. */
function itemOf(raw) {
  if (raw === null || typeof raw !== 'object' || !/^B\d+$/.test(text(raw.step)) || text(raw.branch) === '' || !/^[0-9a-f]{7,40}$/i.test(text(raw.head))) return null
  const one = { step: text(raw.step), branch: text(raw.branch), head: text(raw.head).toLowerCase(), by: text(raw.by), at: Number.isFinite(raw.at) ? raw.at : null, go: text(raw.go), result: text(raw.result), held: raw.held === true, state: STATES.includes(raw.state) ? raw.state : 'waiting' }
  // Chat 1's go kept on the board (goliveGo.mjs): `waitsGo` while no recorded go covers the head it lands (the one rule: shown, no hold); `goHead` the head of the go that covers it.
  if (raw.waitsGo === true) one.waitsGo = true
  if (Number.isFinite(raw.waitsGoSince)) one.waitsGoSince = raw.waitsGoSince
  if (/^[0-9a-f]{7,40}$/i.test(text(raw.goHead))) one.goHead = text(raw.goHead).toLowerCase()
  if (raw.goBackTold === true) one.goBackTold = true
  if (typeof raw.goWhy === 'string' && raw.goWhy !== '') one.goWhy = raw.goWhy.slice(0, 300)
  // could-not-check (one-check): how often this item's check could not run, and whether Main was told.
  if (Number.isInteger(raw.unchecked) && raw.unchecked > 0) one.unchecked = raw.unchecked
  if (raw.uncheckedTold === true) one.uncheckedTold = true
  if (one.state === 'landing') {
    one.pid = Number.isInteger(raw.pid) ? raw.pid : null
    one.startedAt = Number.isFinite(raw.startedAt) ? raw.startedAt : null
    if (Number.isFinite(raw.goneAt)) one.goneAt = raw.goneAt
    // Part B's last check (2026-12-05, 1): Main asked the gone landing out (api.mjs lineOut); the runner settles it (goliveRunner.mjs settle).
    if (raw.outAsked !== null && typeof raw.outAsked === 'object' && text(raw.outAsked.by) !== '') one.outAsked = { by: text(raw.outAsked.by).slice(0, 60), at: Number.isFinite(raw.outAsked.at) ? raw.outAsked.at : null }
  }
  if (typeof raw.given === 'string' && raw.given !== '') one.given = raw.given
  if (typeof raw.merged === 'string' && raw.merged !== '') one.merged = raw.merged
  if (Number.isFinite(raw.whole)) one.whole = raw.whole
  if (Number.isFinite(raw.retryAt)) one.retryAt = raw.retryAt
  // The one fact: its branch was missing from origin's answer at the last look; gone in two looks in a row goes back (goliveRunner.mjs).
  if (raw.goneOrigin === true) one.goneOrigin = true
  if (Number.isFinite(raw.counted)) one.counted = raw.counted
  if (typeof raw.pushing === 'string' && /^[0-9a-f]{40}$/i.test(raw.pushing)) one.pushing = raw.pushing.toLowerCase()
  // Review 8: every head the runner pushed itself, kept until the item leaves the line.
  if (Array.isArray(raw.pushed)) { const pushed = [...new Set(raw.pushed.filter(one => typeof one === 'string' && /^[0-9a-f]{40}$/i.test(one)).map(one => one.toLowerCase()))]; if (pushed.length > 0) one.pushed = pushed }
  if (typeof raw.lastError === 'string' && raw.lastError !== '') one.lastError = raw.lastError
  return one
}

/** The line from its file's text: `{ items, faults, lastFault, stopped }`, an empty line for none or a text that is no line. */
export function parseLine(words) {
  let raw = null
  try {
    raw = JSON.parse(String(words ?? '').replace(/^﻿/, ''))
  } catch {
    raw = null
  }
  const items = Array.isArray(raw?.items) ? raw.items.map(itemOf).filter(one => one !== null) : []
  // One item per step: the first stands.
  const stopped = raw?.stopped !== null && typeof raw?.stopped === 'object' && typeof raw.stopped.why === 'string' ? { why: raw.stopped.why, at: Number.isFinite(raw.stopped.at) ? raw.stopped.at : null, reason: raw.stopped.reason === 'rollback-failed' ? 'rollback-failed' : 'faults' } : null
  return { items: items.filter((one, index) => items.findIndex(other => other.step === one.step) === index), faults: Number.isInteger(raw?.faults) && raw.faults > 0 ? raw.faults : 0, lastFault: typeof raw?.lastFault === 'string' ? raw.lastFault : null, stopped }
}
/** An empty line. */
export const EMPTY_LINE = Object.freeze({ items: [], faults: 0, lastFault: null, stopped: null })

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
  if (known !== null) {
    // Chat 1's small check: a step put in again over an item left behind (a failed removal) starts clean when its head differs: nothing of the
    // old entry (its pushed heads, go, wait, fault or could-not-check marks) decides for the new head.
    const fresh = known.head === item.head ? known : Object.fromEntries(Object.entries(known).filter(([key]) => !NEW_HEAD_CLEARS.includes(key)))
    return { ...line, items: line.items.map(one => (one.step === item.step ? { ...fresh, ...item, held: one.held, state: one.state === 'landing' ? 'landing' : 'waiting' } : one)) }
  }
  return { ...line, items: [...line.items, { held: false, state: 'waiting', ...item }] }
}
/**
 * The ONE list of what a builder's new head clears (part B's last check, fault 4): used when the step goes in again with another head
 * (`withItem`) and when the look takes a builder's new head over from origin (goliveRunner.mjs `takeOriginHeads`), so the two cannot
 * differ. Nothing of the old head decides for the new one: its pushed heads, go, wait, fault, could-not-check marks and landing. `held`
 * is never in it (Main's hold stands). The line's own merge (a push whose answer was lost) keeps the fault and could-not-check marks:
 * it is the same change.
 */
export const NEW_HEAD_CLEARS = ['pushed', 'pushing', 'goHead', 'goWhy', 'waitsGo', 'waitsGoSince', 'goBackTold', 'retryAt', 'lastError', 'unchecked', 'uncheckedTold', 'pid', 'startedAt', 'goneAt', 'goneOrigin', 'counted', 'outAsked']
/** The change that clears them (`withChange`'s shape): every field undefined, plus `more`. */
export const clearsForNewHead = (more = {}) => ({ ...Object.fromEntries(NEW_HEAD_CLEARS.map(key => [key, undefined])), ...more })
/**
 * The one fact (chat 1's small check, 2026-12-01): the head an item lands is the head ORIGIN has for its branch. The look reads it once
 * for every waiting item (goliveRunner.mjs `originHeads`) and writes it on the item (`head`, with one History line when it changed), so
 * `head` is that head and the one every reader goes by: pick, the go's settling, the status, the wait's words, mergeMain's base. The
 * runner's own merge, a push whose answer was lost and a builder's new commit are all the same case. `pushed` and `pushing` decide
 * nothing: they only let landedOnMain recognise what landed.
 */
export const landHeadOf = item => item?.head ?? ''
/** The line without the step's item. */
export const withoutItem = (line, step) => ({ ...line, items: line.items.filter(one => one.step !== step) })
/** The line with the step's item held (`on` true) or let go. */
export const withHeld = (line, step, on) => ({ ...line, items: line.items.map(one => (one.step === step ? { ...one, held: on === true } : one)) })
/** The line with the step's item changed by `change` (an object of fields; a field set to undefined is removed). */
export function withChange(line, step, change) {
  return {
    ...line,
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
  return { ...line, items: at < 0 ? [...rest, item] : [...rest.slice(0, at), item, ...rest.slice(at)] }
}

/**
 * A fault of the PC or the checkout on the step's item: it goes back to waiting, first, tried again after the next wait of
 * FAULT_BACKOFF_MS; the line counts the faults in a row and stops at FAULTS_TO_STOP (`stopped`, with the fault's words).
 */
export function withFault(line, step, why, now) {
  const faults = (line.faults ?? 0) + 1
  const wait = FAULT_BACKOFF_MS[Math.min(faults, FAULT_BACKOFF_MS.length) - 1]
  const changed = withChange(line, step, { state: 'waiting', pid: undefined, startedAt: undefined, goneAt: undefined, retryAt: now + wait, lastError: why })
  return { ...changed, faults, lastFault: why, stopped: faults >= FAULTS_TO_STOP ? { why, at: now, reason: 'faults' } : line.stopped ?? null }
}
/** A fault of the line whose item has left it (a rollback): the faults in a row count it; `stopNow` (a failed rollback) stops the line at once. */
export function withLineFault(line, why, now, stopNow = false, reason = 'faults') {
  const faults = (line.faults ?? 0) + 1
  return { ...line, faults, lastFault: why, stopped: stopNow || faults >= FAULTS_TO_STOP ? { why, at: now, reason: stopNow ? reason : 'faults' } : line.stopped ?? null }
}
/** A landed result or the change's own refusal: the faults in a row start again from none. */
export const withSettled = line => ({ ...line, faults: 0, lastFault: null })
/** The main chat's or the person's go after a stop: the line goes on, its faults counted from none. */
export const withGoOn = line => ({ ...line, faults: 0, lastFault: null, stopped: null, items: line.items.map(one => { const next = { ...one }; delete next.retryAt; return next }) })

/**
 * Whether a landings line is the item's: its branch (any case) and the head it lands. A refusal logged before land.ps1 read the head
 * (head null) is the item's by its branch alone: the window (at or after the start) keeps an older one out.
 */
const isItems = (item, landing) => lower(landing?.branch) === lower(item.branch) && (landing?.head === null || landing?.head === undefined || lower(landing.head) === lower(item.head))
  // Chat 1's core review of the combo (2026-11-30): and the line's own land.ps1 (its -By, `lineBy`): a chat's retry loop that logs
  // slot-busy for the same branch and head while the line's landing runs is not the item's, so it never detaches that landing.
  && (landing?.by === null || landing?.by === undefined || lower(landing.by) === lower(lineBy(item)))

/** The -By the line's land.ps1 runs under, which its landings line carries: "go-live line - B7 - <builder>". */
export const lineBy = item => `go-live line - ${item.step} - ${item.by || 'its builder'}`
/** A landing counts as running this long after its start before its process must also hold data/landing.lock (land.ps1 takes it first). */
export const START_GRACE_MS = 5 * 60_000
/**
 * No landing runs longer than this (the queue, the gate, the reruns alone and the clock are all below it): after it, the pid is another's.
 * B1791: made from land.ps1's limits as Low makes them (src/landing.mjs landingCapMs): 9 hours.
 */
export const LANDING_CAP_MS = landingCapMs()

/**
 * Chat 1 (part B, 2026-11-30): the ONE function for the times of an item that waits for chat 1's go: how long it has waited, counted
 * from its last move in the line (`waitsGoSince`: its entry, a go taken back, a merge the go did not cover, a line-move; else its entry
 * `at`), in AWAKE time: `awakeMs(since, now)` is the clock (one-check's awake clock once live; wall time, `wallAwakeMs`, until then).
 * Null for an item that does not wait for a go. The wait counts as moving for GO_WAIT_MOVES_MS (two awake hours: a review takes that
 * long), then the item stands still (watch.mjs review-held) and the status shows the wait.
 */
export const GO_WAIT_MOVES_MS = 2 * 60 * 60_000
/** A reason as it is kept on the item and compared: cut to REASON_CHARS (the read cuts it too), one form everywhere (chat 1's small check, 5). */
export const REASON_CHARS = 300
export const shortWhy = why => String(why ?? '').slice(0, REASON_CHARS)
export const wallAwakeMs = (since, now) => now - since
/**
 * Review 6 (2026-12-01): the record of sleeps for the awake clock, from the board's own off stretches (src/history.mjs `gapsOf`, read
 * through afterSleep.mjs `gapsNow`: a gap line is written by the tick whenever the board's clock jumped past GAP_MS, so a PC sleep with
 * the board alive, a killed board and a power cut are all in it, closed by the next line, restart-safe; a pass that only took long writes
 * none). One record, one place: the runner keeps none of its own. `{ beatMs: 0, sleeps: [{ from, to, lost }] }` for `awakeMsOf`.
 */
export const awakeRecordOf = gaps => ({ beatMs: 0, sleeps: (Array.isArray(gaps) ? gaps : []).filter(one => Number.isFinite(one?.from) && Number.isFinite(one?.to) && one.to > one.from).map(one => ({ from: one.from, to: one.to, lost: one.to - one.from })) })
/**
 * Part B: the awake clock from the line's record of sleeps (goliveRunner.mjs `lineAwake`: `{ beatMs, sleeps: [{ from, to, lost }] }`,
 * data, so it crosses the state thread): `awakeMs(since, now)` is the awake time between two wall moments. Of a sleep only the beat
 * counts (one-check's rule); a moment inside one is at its start plus what counted. Without a record (null), wall time.
 */
export function awakeMsOf(record) {
  if (record === null || record === undefined || !Array.isArray(record.sleeps)) return wallAwakeMs
  const beat = Number.isFinite(record.beatMs) ? record.beatMs : 0
  const sleeps = record.sleeps.filter(one => Number.isFinite(one?.from) && Number.isFinite(one?.to) && Number.isFinite(one?.lost)).sort((a, b) => a.from - b.from)
  const awakeAt = wall => {
    let lost = 0
    for (const sleep of sleeps) {
      if (sleep.to <= wall) lost += sleep.lost
      else if (sleep.from < wall) { lost += Math.max(0, Math.min(sleep.lost, wall - sleep.from - beat)); break } else break
    }
    return wall - lost
  }
  return (since, now) => Math.max(0, awakeAt(now) - awakeAt(since))
}
export function goWaitedMs(item, now, awakeMs = wallAwakeMs) {
  if (item === null || item === undefined || item.waitsGo !== true || !Number.isFinite(now)) return null
  const since = Number.isFinite(item.waitsGoSince) ? item.waitsGoSince : Number.isFinite(item.at) ? item.at : now
  return Math.max(0, (typeof awakeMs === 'function' ? awakeMs : wallAwakeMs)(since, now))
}

/**
 * What became of a landing item, from the landings lines (`landings`: `{ at (ms), branch, head, result, kind, why, after, gateLog }`), by
 * the line's `kind` alone (RETURNS, AGAIN): `{ kind: 'landed', line }`, `{ kind: 'again', line }` (the slot was busy, or main moved after
 * the runner's merge: it stays first), `{ kind: 'returned', why, gateLog, line }` (own-gate, or rolled-back: "rolled back: <why>"),
 * `{ kind: 'fault', why, gateLog, line }` (pc-fault, no kind, or a landing that ended with no line GONE_MS after its land.ps1 went: `line` null), `{ kind: 'gone' }` (its
 * land.ps1 runs no more: `goneAt` to record), `{ kind: 'running' }` (its land.ps1 runs: the one answer that clears a gone mark; part B's last
 * check, fault 1), or null (gone and marked, the 20 minutes not over: nothing changes). Only a line for the item's branch AND head at or after its start counts, so an
 * older landing of the same branch never decides it; the newest such line decides. `runs(pid)` whether its land.ps1 still runs.
 */
export function landingResult(item, landings, { now, runs = () => true, goneMs = GONE_MS, lockPid = undefined, startGraceMs = START_GRACE_MS, capMs = LANDING_CAP_MS, awakeMs = wallAwakeMs } = {}) {
  if (item === null || item?.state !== 'landing') return null
  const started = Number.isFinite(item.startedAt) ? item.startedAt : -Infinity
  const mine = (Array.isArray(landings) ? landings : []).filter(one => Number.isFinite(one?.at) && one.at >= started && isItems(item, one)).sort((a, b) => b.at - a.at)
  const line = mine[0]
  if (line !== undefined) {
    const kind = typeof line.kind === 'string' ? line.kind : 'pc-fault'
    if (kind === 'landed') return { kind: 'landed', line }
    if (AGAIN.includes(kind)) return { kind: 'again', line }
    if (UNCHECKED.includes(kind)) return { kind: 'unchecked', why: `could not be checked: ${text(line.why) || 'the run reached its limit or stalled'}`, gateLog: typeof line.gateLog === 'string' && line.gateLog !== '' ? line.gateLog : null, open: Array.isArray(line.open) ? line.open : [], line }
    const words = text(line.why) || 'no reason named'
    const why = kind === 'rolled-back' ? `rolled back: ${words}` : kind === 'rollback-failed' ? `the rollback failed: ${words}` : `${line.result === 'refused' ? 'refused' : line.result}: ${words}`
    const gateLog = typeof line.gateLog === 'string' && line.gateLog !== '' ? line.gateLog : null
    return { kind: RETURNS.includes(kind) ? 'returned' : 'fault', why, gateLog, line, ...(ROLLBACKS.includes(kind) ? { rollback: true, stop: kind === 'rollback-failed' } : {}) }
  }
  // Chat 1's core review of the combo (2026-11-30): a pid alone is no proof after a PC restart (another program may have the number): the
  // landing runs while its process runs AND holds data/landing.lock (`lockPid`), after a short start-up grace, and never past the cap.
  // Part B: the age in awake time (`awakeMs`, the runner's clock; wall time by default), so a sleep of the PC never ends a landing early.
  const age = awakeMs(started, now)
  const isRunning = Number.isInteger(item.pid) && runs(item.pid) && age < capMs && (lockPid === undefined || lockPid === item.pid || age < startGraceMs)
  if (isRunning) return { kind: 'running' }
  if (!Number.isFinite(item.goneAt)) return { kind: 'gone' }
  return now - item.goneAt >= goneMs ? { kind: 'fault', why: ENDED_WITHOUT_LINE, gateLog: null, line: null } : null
}

/** Why the runner starts no landing now, or null when it may: the line stopped after its faults, Pause all, a CPU mode not full, a landing lock held. */
export function startHold({ stopped = null, paused = false, level = 'full', lockBusy = null } = {}) {
  if (stopped !== null && stopped !== undefined) return `the line is stopped ${stopped.reason === 'rollback-failed' ? 'after a failed rollback' : `after ${FAULTS_TO_STOP} faults in a row`} (${stopped.why}): work line-go lets it go on`
  if (paused) return 'Pause all is on'
  if (level !== 'full') return `the CPU mode is ${level || 'unknown'}, not full`
  if (lockBusy !== null && lockBusy !== undefined && lockBusy !== false) return `a landing runs (${lockBusy})`
  return null
}

/** The step's `Returned` field: "<why> · <gate log> · failing: <files>". */
export const returnedField = ({ why, gateLog = null, failing = [] }) => `${text(why).replace(/ · /g, ', ') || 'returned'} · ${gateLog ?? 'no gate log'} · failing: ${failing.length === 0 ? 'none named' : failing.join(', ')}`

/** The landings lines of `<data dir>/landings.jsonl` as the line reads them: `{ at (ms), by, branch, head, result, why, after, gateLog, failing }`
 * (`failing` as src/landing.mjs landingLine has it; null in a line of before). */
export function landingsOf(words) {
  const lines = []
  for (const one of String(words ?? '').split('\n')) {
    if (one.trim() === '') continue
    try {
      const read = JSON.parse(one)
      const at = Date.parse(read?.at)
      if (!Number.isFinite(at) || typeof read.branch !== 'string') continue
      lines.push({ at, by: read.by ?? null, branch: read.branch, head: typeof read.head === 'string' ? read.head : null, result: read.result ?? 'unknown', kind: typeof read.kind === 'string' ? read.kind : null, why: read.why ?? null, after: typeof read.after === 'string' ? read.after : null, gateLog: typeof read.gateLog === 'string' ? read.gateLog : null, open: Array.isArray(read.stop?.open) ? read.stop.open.map(String) : [], failing: Array.isArray(read.failing) ? read.failing : null })
    } catch {
      // a torn line: left out
    }
  }
  return lines
}

/**
 * The builder of a step that went through the line: who moved it in, last; null for none. B1854: the move as reportLines.mjs `moveOf` reads
 * it (from "in progress", to "in line"), its writer as `writerOf`: no pattern of its own, so "in progress → in line" in a checkpoint, a
 * plan step or a why is none.
 */
const intoLineBy = one => {
  const move = moveOf(one)
  return move?.from === 'in progress' && move.to === 'in line' ? writerOf(one) : null
}
export const lineBuilderOf = item => (item?.sections?.get('History') ?? []).map(intoLineBy).filter(Boolean).at(-1) ?? null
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
/** Main's note when the line stops after its faults. */
export const stoppedWords = (why, reason = 'faults') => `The go-live line stopped${reason === 'rollback-failed' ? '' : ` after ${FAULTS_TO_STOP} faults in a row`}: ${why}. Nothing lands until you fix it and say work line-go.`
/** The stop's words when a rollback failed (its own reason, never "after 3 faults"). */
export const ROLLBACK_FAILED_WORDS = 'the rollback failed: main or a board may be broken'
/** The builder's word when the line returns its step. */
export const returnedWord = (id, why) => `${id} came back from the go-live line (${why}): it is first in the hand-out, to you when you are free; its branch is kept.`

// The file: one change at a time in the board's process (the work API and the runner both change it), written whole (a temp, then a rename).

const chains = new Map()
/** Reads the line's file: `{ items }`. */
export async function readLine(file, fs = LINE_FILES) {
  try {
    // Part B's last check, fault 5: a file Windows holds for a moment (a scanner, the indexer) is read again, as the page's own read does.
    return parseLine(await again(() => fs.readFile(file, 'utf8')))
  } catch (error) {
    if (error?.code === 'ENOENT') return { ...EMPTY_LINE, items: [] }
    throw error
  }
}
/** The files the line is read and written with (a seam for the tests: a read or write that fails). */
export const LINE_FILES = { mkdir, writeFile, rename, rm, readFile }
/**
 * Chat 1's small check, 2: written whole beside itself and moved in place with retries while Windows holds the file (write.mjs
 * `moveInPlace`); a write that fails leaves no temp file behind.
 */
async function writeLine(file, line, fs = LINE_FILES) {
  await fs.mkdir(dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
  try {
    await fs.writeFile(temp, `${JSON.stringify({ items: line.items, faults: line.faults ?? 0, lastFault: line.lastFault ?? null, stopped: line.stopped ?? null }, null, 1)}\n`)
    await moveInPlace(temp, file, fs)
  } catch (error) {
    await fs.rm(temp, { force: true }).catch(() => {})
    throw error
  }
}
/**
 * Changes the line's file: `change(line)` answers the new line (or the same, then nothing is written) or `{ line, value }`; the
 * answer is `value` (or the new line). One change at a time per file. `fs`: the writer's files (the tests' seam).
 */
export function updateLine(file, change, fs = LINE_FILES) {
  const before = chains.get(file) ?? Promise.resolve()
  const run = before.catch(() => {}).then(async () => {
    const now = await readLine(file)
    const answer = await change(now)
    const next = answer !== null && typeof answer === 'object' && 'line' in answer ? answer.line : answer
    if (next !== null && next !== undefined && next !== now) await writeLine(file, next, fs)
    return answer !== null && typeof answer === 'object' && 'value' in answer ? answer.value : next
  })
  chains.set(file, run)
  return run
}
