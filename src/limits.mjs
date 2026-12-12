// Source 7: the plan's limits (B113). The board asks no chat and no service for them: it reads what is on this
// machine already. The percentages are in a file the app keeps for its own usage card. The time a limit resets is
// in a transcript: where a chat looked its limits up, and where the app stopped a chat at the limit. Everything
// here is a pure function of those texts.
// B1725: a figure counts only for its own window and its own Claude account (limitOf): before its window ends, only a clear,
// newer, low reading of the account in use (or of the stop's own account) ends a stop; if in doubt, the stop stays.

import { endsTurn, hasToolResult, resultText, textOf } from './transcript.mjs'

const MIN = 60_000
/** F167: a test copy's time from its env, a finite number of ms over 0; unset, 0, negative, text or Infinity keep `ms`. */
export const msOfEnv = (name, ms) => {
  const value = Number(process.env[name])
  return Number.isFinite(value) && value > 0 ? value : ms
}

/** One sample of the app's file: `{"t":<ms>,"org":"...","u":{"fh":<5-hour %>,"sd":<week %>}}`. */
const SAMPLE = /\{"t":(\d+),"org":"[^"]*","u":(\{[^{}]*\})\}/g

/**
 * Every sample of the app's usage file, oldest first: when it was taken and how full the 5-hour limit and the week were, in
 * percent, each null when the sample does not name it (B1725 point 10: a sample gives what it names, also only the week; an
 * account without a 5-hour limit writes only the week). The samples are looked for one by one, so the end of a file that grew
 * large is enough. A sample never says that a limit is not there: a figure it lacks is only not known.
 */
export function usageSamples(text) {
  if (typeof text !== 'string') return []
  const all = []
  for (const found of text.matchAll(SAMPLE)) {
    let used
    try {
      used = JSON.parse(found[2])
    } catch {
      continue
    }
    const at = Number(found[1])
    const figure = value => (Number.isFinite(value) ? value : null)
    if (Number.isFinite(at) && (figure(used.fh) !== null || figure(used.sd) !== null)) all.push({ at, fiveHour: figure(used.fh), week: figure(used.sd) })
  }
  return all.sort((a, b) => a.at - b.at)
}

/** The newest sample of the app's usage file (`usageSamples`), or null when the text holds none. */
export function parseUsageHistory(text) {
  return usageSamples(text).at(-1) ?? null
}

const windowOf = one => {
  if (one === undefined || !Number.isFinite(one.percentUsed)) return null
  const resetsAt = typeof one.resetsAt === 'string' ? Date.parse(one.resetsAt) : NaN
  // The app names a reset to the millisecond, a little before or after the minute it means.
  return { used: one.percentUsed, resetsAt: Number.isNaN(resetsAt) ? null : Math.round(resetsAt / MIN) * MIN }
}

/**
 * What the chats themselves looked up: every answer of the app's tool for the limits in these entries, in their
 * order, as `{ at, fiveHour, week }` with each window's `{ used, resetsAt }`. Only a tool's answer that is that
 * object counts: the same words in a search result, or typed, or said by a chat, are no reading.
 */
export function usageReadings(entries) {
  const readings = []
  for (const entry of entries) {
    if (entry.type !== 'user' || entry.isSidechain) continue
    for (const block of entry.blocks) {
      if (block.type !== 'tool_result') continue
      const reading = readingOfAnswer(resultText(block), entry.at)
      if (reading !== null) readings.push(reading)
    }
  }
  return readings
}

/**
 * B768: one answer of the app's tool for the limits (its text) as a reading taken `at`, `{ at, fiveHour, week }`, or
 * null when the text is no such answer: a chat's lookup in its transcript, or the Workers mod's lookup by code.
 */
export function readingOfAnswer(text, at) {
  const words = String(text ?? '').trim()
  if (!words.startsWith('{') || !words.includes('"windows"')) return null
  let answer
  try {
    answer = JSON.parse(words)
  } catch {
    return null
  }
  const windows = Array.isArray(answer?.plan?.windows) ? answer.plan.windows.filter(one => one !== null && typeof one === 'object' && typeof one.label === 'string') : []
  const weekly = windows.filter(one => /^weekly/i.test(one.label))
  const fiveHour = windowOf(windows.find(one => /^5-hour/i.test(one.label)))
  // The week of all models is the one the plan stops at; a model's own week is beside it.
  const week = windowOf(weekly.find(one => /all models/i.test(one.label)) ?? weekly[0])
  // B1725 point 4: the answer names no 5-hour limit (an account without one) only when it gives the week's figure and every window
  // it names is a weekly one: a window without a figure, or with a name the board does not know, says nothing of the 5-hour limit.
  const named = Array.isArray(answer?.plan?.windows) ? answer.plan.windows : []
  const isNone = week !== null && named.length > 0 && named.every(one => typeof one?.label === 'string' && /^weekly/i.test(one.label))
  return fiveHour !== null || week !== null ? { at, fiveHour, week, ...(isNone ? { isNone: true } : {}) } : null
}

/**
 * B640 (the fix of B632's check): the newest reading of each window among `readings`, as at most two readings, one
 * per window, in the form `usageReadings` gives. The supervisor chat looks the limits up and is then cleared, and the board
 * reads only the chat's new transcript: what it looked up is kept by the board, and these are the readings it keeps.
 */
export function newestPerWindow(readings) {
  const newest = key => (readings ?? []).filter(one => one?.[key] != null && Number.isFinite(one.at)).reduce((a, b) => (a === null || b.at >= a.at ? b : a), null)
  return ['fiveHour', 'week'].flatMap(key => {
    const found = newest(key)
    return found === null ? [] : [{ at: found.at, fiveHour: key === 'fiveHour' ? found.fiveHour : null, week: key === 'week' ? found.week : null }]
  })
}

/**
 * B640: kept readings as their file holds them (`keptReadings`' form; B1725: also each one's `account`, the answers that named no 5-hour
 * limit with their `since`), the figures that are none dropped; [] for anything else. A file a board before B1725 wrote (newest per
 * window, no account) reads as nobody's readings: they can start or keep a stop, never end one.
 */
export function keptReadingsOf(value) {
  const window = one => (one !== null && typeof one === 'object' && Number.isFinite(one.used) ? { used: one.used, resetsAt: Number.isFinite(one.resetsAt) ? one.resetsAt : null } : null)
  const out = []
  for (const one of Array.isArray(value) ? value : []) {
    if (one === null || typeof one !== 'object' || !Number.isFinite(one.at)) continue
    const account = typeof one.account === 'string' && /^[0-9a-f]{6,16}$/.test(one.account) ? { account: one.account }
      : isSeenAs(one.seenAs) ? { seenAs: one.seenAs } : {}
    // B1725 (chat 1's review): when it arrived, an app's stop of a chat, a sample.
    const marks = { ...(Number.isFinite(one.gotAt) && one.gotAt > one.at ? { gotAt: one.gotAt } : {}), ...(one.isAppStop === true ? { isAppStop: true } : {}), ...(one.bySample === true ? { bySample: true } : {}) }
    const [fiveHour, week] = [window(one.fiveHour), window(one.week)]
    if (one.isNone === true) out.push({ at: one.at, fiveHour: null, week, isNone: true, since: Number.isFinite(one.since) && one.since <= one.at ? one.since : one.at, ...marks, ...account })
    else if (fiveHour !== null || week !== null) out.push({ at: one.at, fiveHour, week, ...marks, ...account })
  }
  return out
}

/** The next time this machine's clock shows `hour:minute` after `at`. */
function nextClock(at, hour, minute) {
  const from = new Date(at)
  const same = new Date(from.getFullYear(), from.getMonth(), from.getDate(), hour, minute).getTime()
  return same > at ? same : new Date(from.getFullYear(), from.getMonth(), from.getDate() + 1, hour, minute).getTime()
}

/** A clock time at the start of `words` ("1:40am", "11pm", "23:40") as the next such moment after `at`, or null. */
function clockAfter(at, words) {
  const found = words.match(/^(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm)?(?![\w:])/i)
  if (found === null || !Number.isFinite(at)) return null
  const [hour, minute] = [Number(found[1]), Number(found[2] ?? 0)]
  if (minute > 59) return null
  if (found[3] !== undefined) return hour < 1 || hour > 12 ? null : nextClock(at, (hour % 12) + (found[3].toLowerCase() === 'pm' ? 12 : 0), minute)
  // Without am or pm only a full clock time is one: "until 5" could be anything.
  return found[2] === undefined || hour > 23 ? null : nextClock(at, hour, minute)
}

/** An entry that says nothing about whether a chat went on: a helper's, one that arrived mid-turn, a note of the app. */
const isAside = entry => entry.isSidechain || entry.type === 'queued' || entry.isCompactSummary
  || (entry.type === 'user' && entry.isMeta && entry.origin === null && !hasToolResult(entry))

/**
 * The app's stop at a limit, when that is the last thing in a chat: `{ at, limit, resetsAt }`, with `limit`
 * `fiveHour` or `week` and `resetsAt` the clock time the app's line names ("resets 1:40am"), null when it names
 * none the board can read. The app writes that line itself, in place of the chat's answer, and the turn ends
 * there; the chat does nothing until someone starts it again. Null when the chat went on, or was never stopped.
 */
export function limitStop(entries) {
  const last = entries.findLast(entry => !isAside(entry))
  if (last === undefined || last.type !== 'assistant' || last.error !== 'rate_limit') return null
  const words = textOf(last)
  const reset = words.match(/\bresets\s+(.*)$/im)
  return { at: last.at, limit: /\bweek/i.test(words) ? 'week' : 'fiveHour', resetsAt: reset === null ? null : clockAfter(last.at, reset[1]) }
}

export const PAUSED = /\bpaused\s+for\s+the\s+(?:[\w-]+\s+)?limit\b/i

/**
 * B312: what a pause line says of its limit: which window (`week` when its first line pauses for the week's limit,
 * else `fiveHour`) and how full it was, in percent: the figure after that window's name in the note's words, else the
 * only figure the words hold; null when they name none the board can tie to it.
 */
function pauseLimit(words) {
  const first = words.trim().split('\n')[0]
  const limit = /\bpaused\s+for\s+the\s+week/i.test(first) ? 'week' : 'fiveHour'
  const name = limit === 'week' ? /\bweek\w*\b[^%\n;]*?(\d{1,3})\s*%/i : /\b(?:5|five)[\s-]*hours?\b[^%\n;]*?(\d{1,3})\s*%/i
  const named = words.match(name)
  const all = [...words.matchAll(/(\d{1,3})\s*%/g)]
  const percent = named !== null ? Number(named[1]) : all.length === 1 ? Number(all[0][1]) : null
  return { limit, percent: percent !== null && percent <= 100 ? percent : null, ...(weekFigure(words) === null ? {} : { weekPercent: weekFigure(words) }) }
}

/** B995: the figure after the week's name in a pause note's words, null when it names none (a 5-hour pause read as the week's). */
function weekFigure(words) {
  const named = words.match(/\bweek\w*\b[^%\n;]*?(\d{1,3})\s*%/i)
  return named !== null && Number(named[1]) <= 100 ? Number(named[1]) : null
}

const FIVE_HOURS = 5 * 60 * MIN
const WEEK = 7 * 24 * 60 * MIN
/** Below this percent a limit counts as back, when the pause named none. */
export const PAUSE_BACK_PERCENT = 50

/**
 * B995 (X140, 2026-11-04: Worker 4 paused after the board's week-stop word with "paused for the limit until 20:00"; read as a
 * 5-hour pause, a 40% 5-hour reading lifted it while the week stood at 100%, and "until 20:00" was today, not the week's
 * reset): a pause note (pauseNote, storePause) written AFTER the board sent that chat its week-stop word for this week
 * is a pause for the week. words are the week-stop words sent to the chat, { at, weekResets } (the caller keeps those
 * that were sent, not dropped). A word counts when it is before the note and the reset it carried is after it; one with no
 * reset counts while the note is within 7 days of it. The result: limit: 'week', until the word's reset (null without
 * one; never the clock match of the note), percent the week's figure the note named, else null. The newest word that
 * counts decides. A note that is not a pause, names the week itself, or has no such word before it comes back as it was.
 */
export function asWeekPause(note, words) {
  if (note === null || note === undefined || note.isPaused === false || note.limit === 'week') return note
  const counts = (Array.isArray(words) ? words : [])
    .filter(one => Number.isFinite(one?.at) && one.at < note.at && (Number.isFinite(one.weekResets) ? one.weekResets > note.at : note.at - one.at <= WEEK))
    .reduce((a, b) => (a === null || b.at > a.at ? b : a), null)
  if (counts === null) return note
  return { ...note, limit: 'week', until: Number.isFinite(counts.weekResets) ? counts.weekResets : null, percent: note.weekPercent ?? null }
}
/**
 * B312: whether a worker's own pause for the limit (`{ limit, since, percent }`, from its note; the app's stop of a chat too) is over
 * before the time it named, by the limits as the board read them (`limitsOf`): a clear reading (B1725: the account in use's, the
 * limit's `clear`; never a nobody's) of that window taken after the pause began shows the window reset since (the window it reads
 * began after the pause's start), its use below the percent the note named (below PAUSE_BACK_PERCENT when it named none), or (B1725
 * point 8, the 5-hour limit) no such limit at all. Without such a reading it stands; so it does when the board only works out that a
 * known reset has passed (`resetAt`): nothing was read since. A limit without `clear` (one made by hand) is read as its own reading.
 */
export function pauseLifted(pause, limits) {
  const limit = limits?.[pause?.limit] ?? null
  if (limit === null) return false
  const read = limit.clear !== undefined ? limit.clear : limit.resetAt != null ? null : limit
  if (read === null || !Number.isFinite(read.at) || !(read.at > pause.since)) return false
  if (read.isNone === true) return pause.limit === 'fiveHour'
  const span = pause.limit === 'week' ? WEEK : FIVE_HOURS
  if (Number.isFinite(read.resetsAt) && read.resetsAt - span > pause.since) return true
  return Number.isFinite(read.used) && read.used < (Number.isFinite(pause.percent) ? pause.percent : PAUSE_BACK_PERCENT)
}

/**
 * A worker's own pause for the limit: `{ at, until, limit, percent }` (B312: its window and how full, `pauseLimit`)
 * when its last word to the main chat says in its first line
 * "paused for the limit", with the clock time after "until" when it names one. The note stands until the worker
 * works again after the turn that sent it, or tells the main chat something else. Only that fixed phrase is
 * looked for; the note's words stay in the chat.
 */
export function pauseNote(entries, mainTitle) {
  // B291: the main chat by its title, or by the app's id for it, as a chat may address it.
  const mains = [mainTitle].flat().filter(Boolean)
  let note = null
  let hasEnded = false
  for (const entry of entries) {
    if (entry.type !== 'assistant' || entry.isSidechain) continue
    // An answer after the turn of the note ended: it works again.
    if (hasEnded) {
      note = null
      hasEnded = false
    }
    for (const block of entry.blocks) {
      if (block.type !== 'tool_use' || block.name !== 'SendMessage' || !mains.includes(block.input?.to)) continue
      const words = typeof block.input.message === 'string' ? block.input.message : ''
      const first = words.trim().split('\n')[0]
      const until = first.match(/\buntil\s+(.*)$/i)
      note = PAUSED.test(first) ? { at: entry.at, until: until === null ? null : clockAfter(entry.at, until[1]), ...pauseLimit(words) } : null
    }
    if (note !== null && endsTurn(entry)) hasEnded = true
  }
  return note
}

/**
 * B1598 (one rule, one place): the pause a worker told the main chat, as the state's build reads it and the hand-over decided from the
 * kept state asks it: the newer of its message form (`pauseNote` on `entries`) and its work note form (`storePause` on `notes`, its notes
 * to the main chat in the store, with `scan` the entries it reads for work after the note, `entries` when not given), or null. Whether
 * its turn has ended, the app's own stop, the week's word and a newer limit reading are the caller's. PURE.
 */
export function toldPause({ entries, scan = null, notes = null, mains = [] }) {
  const sent = pauseNote(entries ?? [], mains)
  const filed = storePause(notes, scan ?? entries ?? [], mains)
  return [sent, filed].filter(Boolean).reduce((a, b) => (a === null || b.at > a.at ? b : a), null)
}

/**
 * B310: what a paused worker may still do without working again: a word to a chat, and its card on the board.
 * Anything else (a command, a file read or written, a helper) is work.
 */
const isCoordination = name => name === 'SendMessage' || /^mcp__(workers|folder-branches)__/.test(name)
  // B310: also the app's end of a turn (its recap and plan) and a look at the limits.
  || /^mcp__ccd_turn__/.test(name) || name === 'mcp__ccd_session_mgmt__get_usage'

/**
 * B310: a worker's pause for the limit filed as a work note to the main chat (`work note --to main`), as `pauseNote`
 * reads the message form. `notes` are the chat's notes to the main chat in the store, `{ at, text }` (`at` its Since,
 * to the minute). The newest decides: `{ at, isPaused: true, until, limit, percent }` when its first line is the pause
 * line, with the clock time after "until" (the next such time after the note) and (B312) the window and how full it
 * was (`pauseLimit`), else `{ at, isPaused: false }`: it told the main chat
 * something else. Null without notes, or when the pause no longer stands: after the note's minute the chat did work
 * of its own (`entries`: a tool that does not only coordinate) or sent the main chat
 * (`mains`: its title and the app's id for it) a message. Whether its turn has ended is the caller's.
 */
export function storePause(notes, entries, mains) {
  const newest = (notes ?? []).filter(one => Number.isFinite(one?.at)).reduce((a, b) => (a === null || b.at >= a.at ? b : a), null)
  if (newest === null) return null
  const first = String(newest.text ?? '').trim().split('\n')[0]
  if (!PAUSED.test(first)) return { at: newest.at, isPaused: false }
  const names = [mains].flat().filter(Boolean)
  // The note's time is written to the minute: what the chat did within that minute belongs to the turn that paused.
  const after = newest.at + MIN
  for (const entry of entries ?? []) {
    if (entry.type !== 'assistant' || entry.isSidechain || !(entry.at >= after)) continue
    for (const block of entry.blocks) {
      if (block.type !== 'tool_use') continue
      if (!isCoordination(block.name) || (block.name === 'SendMessage' && names.includes(block.input?.to))) return null
    }
  }
  const until = first.match(/\buntil\s+(.*)$/i)
  return { at: newest.at, isPaused: true, until: until === null ? null : clockAfter(newest.at, until[1]), ...pauseLimit(String(newest.text ?? '')) }
}

/** B742 (X96): the person's stop line for all work (2026-10-19: 98% of the week); the config's `weekStopAt` sets it. */
export const WEEK_STOP_AT = 98
/**
 * B758 (X99: at 99% of the 5-hour limit, 25 min before its reset, B744, B743 and B746 were given and Workers 1 to 3 were
 * started, and the work ran into paid extra usage): the 5-hour limit counts full from this percent too (config `fiveHourStopAt`),
 * while its reset is more than `FIVE_HOUR_STOP_MINUTES` away (config `fiveHourStopMinutes`); at 100 always.
 */
export const FIVE_HOUR_STOP_AT = 95
export const FIVE_HOUR_STOP_MINUTES = 10
/** The percent from which a limit counts as full: the 5-hour limit at its stop line (B758), the week at the person's (B742). */
const stopLevel = (kind, { weekStopAt, fiveHourStopAt }) => {
  const at = kind === 'week' ? weekStopAt : fiveHourStopAt
  return Number.isFinite(at) ? Math.min(100, at) : 100
}

/**
 * B1725 point 2: the app must have been on one account from this long before a reading until this long after it, or nobody knows
 * whose reading it is (the app writes a switch to its file some seconds late, B1273). F167 (chat 1, 2026-12-12): a board copy under test may
 * shorten it by its env (WORKER_BOARD_LIMIT_SETTLE_MS: a finite number of ms over 0; anything else keeps the minute), read once at load as
 * WORKER_BOARD_TICK_MS; no config and no land.ps1 sets it, so a real board keeps the minute (checked by test/limitSeams.test.mjs).
 */
export const SETTLE_MS = msOfEnv('WORKER_BOARD_LIMIT_SETTLE_MS', MIN)
/**
 * B1869 (F158): the app writes a usage sample a moment after a window's reset still with the old window's figure (0.4 s after the 13:20
 * reset of 2026-12-10, at 100%). A figure that names no reset of its own, taken less than this long after a reset named for the same
 * account, belongs to the window that ended there (`limitOf`'s endOf). Not SETTLE_MS: that is the account's settle, one minute.
 */
export const RESET_SETTLE_MS = 5_000
/** B1725 point 1: how long a window lasts at most: a figure whose reset nobody read counts this long after it was read, no longer. */
export const WINDOW_MS = Object.freeze({ fiveHour: FIVE_HOURS, week: WEEK })
/** B1725 point 6: a kept reading older than this goes. */
export const KEEP_MS = 8 * 24 * 60 * MIN

/**
 * B1725 point 2: whose reading one taken `at` is: `account` when it was kept with one; else the account the app is on (`seen`, appAccount.mjs
 * `seenNext`: `{ app, from, at }`, the app's account as a short key, since when the board saw it there without a gap, and when it last
 * did) when the board saw the app on it from SETTLE_MS before the reading until SETTLE_MS after it; else null: nobody's. A nobody's
 * reading can start or keep a stop, never end one. Chat 1's review, finding 1: a board lookup is stamped `at` with its hand-out time and
 * may arrive much later (`gotAt`): the app must be seen on the account from SETTLE_MS before `at` until SETTLE_MS after `gotAt`.
 */
export function readingAccount(at, account, seen, gotAt = at) {
  if (typeof account === 'string' && account !== '') return account
  const app = seen?.app
  if (typeof app !== 'string' || app === '' || !Number.isFinite(at) || !Number.isFinite(seen.from) || !Number.isFinite(seen.at)) return null
  const until = Number.isFinite(gotAt) && gotAt > at ? gotAt : at
  return at - SETTLE_MS >= seen.from && seen.at >= until + SETTLE_MS ? app : null
}

/** B1869: an account key as the kept file holds it (a short hex key, never the account's id). */
const isSeenAs = key => typeof key === 'string' && /^[0-9a-f]{6,16}$/.test(key)

/**
 * B1869 (chat 1's review, finding 1): the account the board sees the app on (the newest `seen`) when it has seen it there without a gap
 * since `at` or before (`seen.from <= at`), before readingAccount's minute of settle confirms it; else null. Its last read may be
 * older than `at` (delta check, finding 1: the account read is cached a few seconds and taken before the usage file): no other account
 * was seen after `at`, or `from` would be later. Used only to place a figure with no reset of its own in the window that just ended
 * (`limitOf`'s endOf): it never makes a reading the account's for anything else, and never ends or starts a stop by itself.
 */
const seenAsOf = (at, seen) => {
  const app = seen?.app
  return typeof app === 'string' && app !== '' && Number.isFinite(seen.from) && seen.from <= at ? app : null
}

/** The app's samples (`usageSamples`' form, figures as numbers) as readings (`readingOfAnswer`'s form): a sample names no reset. */
const samplesAsReadings = samples => (samples ?? []).filter(one => Number.isFinite(one?.at)).map(one => ({
  at: one.at,
  // Chat 1's review, finding 4: a sample is no lookup (hands.mjs `usageDue` leaves it out).
  bySample: true,
  fiveHour: Number.isFinite(one.fiveHour) ? { used: one.fiveHour, resetsAt: null } : null,
  week: Number.isFinite(one.week) ? { used: one.week, resetsAt: null } : null,
}))

/**
 * B1725: one window's figures as entries `{ at, used, resetsAt, account, isNone?, since?, isAppStop? }`: from `readings` (the chats' and
 * the board's lookups, the kept ones, the app's samples; `{ at, fiveHour, week, isNone?, since?, account? }`) and `stops` (the app's
 * stops of a chat, `{ at, limit, resetsAt, account? }`: the limit was full then). An answer that names no 5-hour limit (`isNone`)
 * is an entry of the 5-hour limit with no figure, `since` the first such answer it stands for. A reading kept and read again from its
 * chat is one entry: the account and the earliest `since` either knew.
 */
function entriesOf(kind, { readings, stops, seen }) {
  const found = new Map()
  const add = entry => {
    const key = `${entry.at}|${entry.used}|${entry.resetsAt}|${entry.isNone === true}|${entry.isAppStop === true}|${entry.bySample === true}`
    const before = found.get(key)
    if (before === undefined) return found.set(key, entry)
    found.set(key, { ...before, account: before.account ?? entry.account, seenAs: before.seenAs ?? entry.seenAs, gotAt: Math.max(before.gotAt, entry.gotAt), ...(entry.isNone ? { since: Math.min(before.since, entry.since) } : {}) })
  }
  for (const one of readings ?? []) {
    if (one === null || typeof one !== 'object' || !Number.isFinite(one.at)) continue
    const gotAt = Number.isFinite(one.gotAt) && one.gotAt > one.at ? one.gotAt : one.at
    const account = readingAccount(one.at, one.account, seen, gotAt)
    // B1869: with no account yet, the one the board saw the app on at that moment (kept with the reading, or seen now).
    const seenAs = account !== null ? null : isSeenAs(one.seenAs) ? one.seenAs : seenAsOf(one.at, seen)
    const marks = { ...(one.isAppStop === true ? { isAppStop: true } : {}), ...(one.bySample === true ? { bySample: true } : {}), ...(seenAs !== null ? { seenAs } : {}) }
    const figure = one[kind]
    if (figure !== null && typeof figure === 'object' && Number.isFinite(figure.used)) add({ at: one.at, gotAt, used: figure.used, resetsAt: Number.isFinite(figure.resetsAt) ? figure.resetsAt : null, account, ...marks })
    else if (kind === 'fiveHour' && one.isNone === true) add({ at: one.at, gotAt, used: null, resetsAt: null, account, isNone: true, since: Number.isFinite(one.since) && one.since <= one.at ? one.since : one.at })
  }
  for (const stop of stops ?? []) {
    if (stop?.limit === kind && Number.isFinite(stop.at)) add({ at: stop.at, gotAt: stop.at, used: 100, resetsAt: Number.isFinite(stop.resetsAt) ? stop.resetsAt : null, account: readingAccount(stop.at, stop.account, seen), isAppStop: true })
  }
  return [...found.values()]
}

const newestOf = list => list.reduce((a, b) => (a === null || b.at > a.at ? b : a), null)

/**
 * One limit as the board shows it, or null when nothing is known of it (B1725, chat 1's three guarantees: if in doubt, the stop stays).
 *
 * - A figure counts until the reset of its own window: the one it names, else one a figure of the same account named for that window,
 *   else one window's length after it was read (point 1). After that it is no reading.
 * - A figure at or over the stop line (the app's stop of a chat counts as 100) stops the work until its window ends, or until a newer,
 *   clear, low reading ends it: one below the line, or (the 5-hour limit only) an answer that names no such limit; from the account in
 *   use now, or from the stop's own account (points 3, 4, 7). A nobody's reading never ends a stop. Each account keeps its own stop:
 *   back on it, its stop counts again at once. Where no account was ever known, every reading is the one account's, as before.
 * - B758 stays: below 100 the 5-hour stop holds only while its known reset is over `minutes` away.
 *
 * `used` is null when there is no reading of the account in use (or nobody's) whose window still runs: then `resetAt` says when the
 * limit ended (the window's end, or, for an answer without the limit, the FIRST such answer after the newest figure of any account:
 * point 5, a time that does not move with each new answer), and `at` with it. `clear` is the newest reading of the account in use, for a
 * pause's end (`pauseLifted`); `noneAt` when the account in use names no such limit; `byOther` when the stop stands by a reading that is
 * not the account in use's (it ends with a clear reading of this one: points 3 and 9).
 */
function limitOf(kind, { readings, stops, seen, now, warnAt, stopAt, minutes }) {
  const entries = entriesOf(kind, { readings, stops, seen })
  if (entries.length === 0) return null
  const app = typeof seen?.app === 'string' && seen.app !== '' ? seen.app : null
  // Chat 1's review, finding 3: "all count as one" only while no account was ever seen (one failed read keeps the last one: seenNext).
  const isOne = app === null && seen?.ever !== true && entries.every(one => one.account === null)
  const isSame = (a, b) => isOne || (a !== null && a === b)
  const span = WINDOW_MS[kind]
  const figures = entries.filter(one => one.isNone !== true)
  const inWindow = (reset, at) => Number.isFinite(reset) && reset > at && reset - span <= at
  /** When a figure's window ends, and whether that time was read (`known`) or is a window's length after it. */
  const endOf = one => {
    if (inWindow(one.resetsAt, one.at)) return { at: one.resetsAt, known: true }
    // B1869 (F158): a figure with no reset of its own, taken within RESET_SETTLE_MS after a reset the same account named, is the old window's.
    // Chat 1's review, finding 1: in its first minute a sample has no account yet; the account the board saw the app on then stands in.
    const whose = one.account ?? one.seenAs ?? null
    const ended = one.resetsAt !== null ? [] : figures
      .filter(other => isSame(other.account, whose) && inWindow(other.resetsAt, other.at) && other.resetsAt <= one.at && one.at - other.resetsAt < RESET_SETTLE_MS)
      .map(other => other.resetsAt)
    if (ended.length > 0) return { at: Math.max(...ended), known: true }
    const named =figures.filter(other => isSame(other.account, one.account) && inWindow(other.resetsAt, one.at)).map(other => other.resetsAt)
    return named.length > 0 ? { at: Math.max(...named), known: true } : { at: one.at + span, known: false }
  }
  const isLow = one => (one.isNone === true ? kind === 'fiveHour' : one.isAppStop !== true && one.used < stopAt)
  /** When a clear, low reading after it ended a figure at the line (the first such), or null while none did. */
  const endedAt = stop => {
    const ends = entries.filter(one => one.at > stop.at && isLow(one) && (isSame(one.account, app) || isSame(one.account, stop.account)))
    return ends.length === 0 ? null : Math.min(...ends.map(one => (one.isNone === true && one.since > stop.at ? one.since : one.at)))
  }
  const clearOne = newestOf(entries.filter(one => one.isAppStop !== true && (isOne || (app !== null && one.account === app))))
  const clear = clearOne === null ? null : { at: clearOne.at, used: clearOne.used, resetsAt: endOf(clearOne).known ? endOf(clearOne).at : null, isNone: clearOne.isNone === true }
  const nearMs = (Number.isFinite(minutes) ? minutes : FIVE_HOUR_STOP_MINUTES) * MIN
  const atLine = figures.filter(one => one.used >= stopAt)
  const standing = atLine.filter(one => endOf(one).at > now && endedAt(one) === null)
    .filter(one => one.used >= 100 || kind === 'week' || !endOf(one).known || endOf(one).at - now > nearMs)
  if (standing.length > 0) {
    const top = newestOf(standing)
    const byOther = !isOne && standing.every(one => app === null || one.account !== app)
    return { used: top.used, at: top.at, resetsAt: endOf(top).known ? endOf(top).at : null, resetAt: null, level: 'full', stopAt, clear, ...(byOther ? { byOther: true } : {}) }
  }
  const mine = newestOf(entries.filter(one => one.isAppStop !== true && (isOne || one.account === null || one.account === app)))
  if (mine === null || mine.isNone === true || endOf(mine).at <= now) {
    const newestFigure = Math.max(-Infinity, ...figures.map(one => one.at))
    const nones = mine?.isNone === true ? entries.filter(one => one.isNone === true && one.at > newestFigure).map(one => (one.since > newestFigure ? one.since : one.at)) : []
    const noneAt = nones.length > 0 ? Math.min(...nones) : mine?.isNone === true ? mine.at : null
    // When the last full figure ended (by its window, or the first clear reading after it), for a reading of another account.
    const fullEnds = atLine.map(one => Math.min(endOf(one).at, endedAt(one) ?? Infinity)).filter(at => at <= now)
    const endAt = mine === null ? (fullEnds.length > 0 ? Math.max(...fullEnds) : null) : mine.isNone === true ? noneAt : endOf(mine).at
    return { used: null, at: endAt, resetsAt: null, resetAt: endAt, level: 'ok', stopAt, clear, ...(mine?.isNone === true ? { noneAt } : {}) }
  }
  const mineEnd = endOf(mine)
  return { used: mine.used, at: mine.at, resetsAt: mineEnd.known ? mineEnd.at : null, resetAt: null, level: mine.used >= warnAt ? 'warn' : 'ok', stopAt, clear }
}

/**
 * B1725 point 6: what the board keeps of the readings between two looks (the project's limit-readings.json): for each account and for
 * nobody's, each window's newest figure, its newest one at or over the stop line and its newest one that names a reset (so a sample
 * after it keeps its window's end); and the newest answer that named no 5-hour limit, with `since` the first such answer after the
 * newest 5-hour figure of any account (point 5). The app's samples go in too. A reading older than KEEP_MS goes. In the form
 * `readingOfAnswer` gives, one window each, `account` (a short key, never the account's id) where known: a board before B1725 reads
 * the figures and leaves the rest. `stopAt`: each window's stop line, as `limitsOf` has it.
 */
export function keptReadings({ readings = [], samples = [], stops = [], seen = null, now, weekStopAt = WEEK_STOP_AT, fiveHourStopAt = FIVE_HOUR_STOP_AT }) {
  const all = [...samplesAsReadings(samples), ...(readings ?? [])]
  const out = []
  // The marks a kept reading carries: when it arrived (finding 1), the app's stop of a chat (finding 2), a sample (finding 4).
  const marksOf = one => ({ ...(one.gotAt > one.at ? { gotAt: one.gotAt } : {}), ...(one.isAppStop === true ? { isAppStop: true } : {}), ...(one.bySample === true ? { bySample: true } : {}), ...(one.account === null && isSeenAs(one.seenAs) ? { seenAs: one.seenAs } : {}) })
  for (const kind of ['fiveHour', 'week']) {
    const stopAt = stopLevel(kind, { weekStopAt, fiveHourStopAt })
    // Chat 1's review, finding 2: the app's stops of a chat are kept too (at 100%, with their reset and account): the chat works again
    // later, on another account, and its stop line is gone from its transcript, but its account's stop stands.
    const entries = entriesOf(kind, { readings: all, stops, seen }).filter(one => !Number.isFinite(now) || one.at >= now - KEEP_MS)
    const newestFigure = Math.max(-Infinity, ...entries.filter(one => one.isNone !== true && one.isAppStop !== true).map(one => one.at))
    for (const account of new Set(entries.map(one => one.account))) {
      const mine = entries.filter(one => one.account === account)
      const figures = mine.filter(one => one.isNone !== true && one.isAppStop !== true)
      const keep = new Set([newestOf(figures), newestOf(figures.filter(one => one.used >= stopAt)), newestOf(figures.filter(one => Number.isFinite(one.resetsAt))), newestOf(mine.filter(one => one.isAppStop === true))].filter(Boolean))
      for (const one of keep) out.push({ at: one.at, fiveHour: kind === 'fiveHour' ? { used: one.used, resetsAt: one.resetsAt } : null, week: kind === 'week' ? { used: one.used, resetsAt: one.resetsAt } : null, ...marksOf(one), ...(account === null ? {} : { account }) })
      const nones = mine.filter(one => one.isNone === true)
      const last = newestOf(nones)
      if (last === null) continue
      const after = nones.map(one => (one.since > newestFigure ? one.since : one.at)).filter(at => at > newestFigure)
      out.push({ at: last.at, fiveHour: null, week: null, isNone: true, since: after.length > 0 ? Math.min(...after) : last.since, ...marksOf(last), ...(account === null ? {} : { account }) })
    }
  }
  return out.sort((a, b) => a.at - b.at)
}

/**
 * B601 (the fix of X47: both limits "read at 14:35" at 15:32): how old a limit's newest figure is, in whole minutes, or
 * null for a limit nothing is known of. The app writes its sample only while it is in use, so a quiet hour leaves the
 * newest figure an hour old; a limit that was read as reset counts from its reset (nothing was read since).
 */
export function readingAgeMinutes(limit, now) {
  return Number.isFinite(limit?.at) && Number.isFinite(now) ? Math.max(0, Math.floor((now - limit.at) / MIN)) : null
}

/**
 * The two limits of the plan as they stand at `now`: `fiveHour` and `week`, each `{ used, at, resetsAt, resetAt, level, stopAt,
 * clear }` or null (`limitOf`, B1725). The figures come from the app's file (`samples`, or its newest `sample`), the chats' and the
 * board's lookups and the kept ones (`readings`), and the app's stops of a chat (`stops`, full); `seen` is which account the app is on
 * (appAccount.mjs `seenNow`), null where it cannot be read. `used` is the figure of the account in use (null: no reading), `at` when
 * it was read; `resetsAt` when it resets, null when nobody read it in this window; `resetAt` when the limit ended (no reading since).
 * `level` is `ok`, `warn` from `warnAt` percent, and `full` while a figure at or over its stop line stands (the week: B742, from
 * `weekStopAt`, the person's stop line, 98; the 5-hour limit: B758, from `fiveHourStopAt`, 95, while its reset is over
 * `fiveHourStopMinutes`, 10, away, at 100 always); `stopAt` says from which percent it is full.
 */
export function limitsOf({ sample = null, samples = [], readings = [], stops = [], seen = null, now, warnAt = 80, weekStopAt = WEEK_STOP_AT, fiveHourStopAt = FIVE_HOUR_STOP_AT, fiveHourStopMinutes = FIVE_HOUR_STOP_MINUTES }) {
  const all = [...samplesAsReadings([...(samples ?? []), ...(sample === null ? [] : [sample])]), ...(readings ?? [])]
  const one = kind => limitOf(kind, { readings: all, stops, seen, now, warnAt, stopAt: stopLevel(kind, { weekStopAt, fiveHourStopAt }), minutes: fiveHourStopMinutes })
  return { fiveHour: one('fiveHour'), week: one('week') }
}
