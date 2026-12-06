// Away part 6, the sleep rule (chat 1's choice, 2026-12-01; design: .claude/plans/away-part46-design.md, "Part 6"): did the PC sleep
// while the person was away? Windows' own System log says it. One hidden, read-only PowerShell call, once an Away's summary is saved,
// with a time limit; it reads event ids, sources and times only, never a message's words (they depend on Windows' language).
//
// The events, and why (checked 2026-12-05):
// - Microsoft-Windows-Kernel-Power 42: the PC goes to sleep (its time is when it went). This PC's log since 7 November: one before each of
//   its 45 sleeps, to the minute of the board's gap lines (.claude/overview/chat4/gap-table-all.txt).
// - Microsoft-Windows-Power-Troubleshooter 1: the PC woke from sleep; its event data holds SleepTime and WakeTime (times, not words). The
//   wake is its WakeTime (its own time when that is missing).
// - Microsoft-Windows-Kernel-General 12 / 13: the operating system started / is shutting down (a start, a clean stop).
// - Microsoft-Windows-Kernel-Power 41 and EventLog 6008: the PC stopped without a clean shutdown (a crash, the power, a hard stop), both
//   written at the next start (Microsoft Learn, "Event ID 41 The system has rebooted without cleanly shutting down first": "Windows logs
//   Event ID 41 the next time that the computer starts"; 6008 "is logged when the most recent shutdown was unexpected").
// - Microsoft-Windows-Kernel-Power 506 / 507: modern standby begins / ends. A PC that uses it does not sleep by 42 and 1, so the rule
//   cannot say: "not known".
// What is shown is only what clearly follows: "slept from-to" (both times known); a start of the PC is its own line ("restarted", with
// whether it ended unexpectedly), never a sleep; "no sleep seen" only when the log reaches back to the start of the window and nothing in
// it is unclear; everything else "not known". The reader is handed in, so tests never call PowerShell.

import { powershell } from './cpu.mjs'
import { parsePsJson } from './psText.mjs'

/** How long the one call may take at most (ms). */
export const SLEEP_READ_MS = 20_000
/** The log is read from this long before the window, so a sleep that began just before it has its start (ms). */
export const READ_BEFORE_MS = 60 * 60_000
/** A start counts as unexpected when a 41 or 6008 is written this soon after it (both are written at the start, ms). */
export const UNEXPECTED_NEAR_MS = 10 * 60_000
/** Review 11's case: a 41 or 6008 may be stamped this much before the start (12) of its own boot (ms); a new boot takes longer. */
export const STAMPED_EARLY_MS = 30_000

export const KERNEL_POWER = 'Microsoft-Windows-Kernel-Power'
export const TROUBLESHOOTER = 'Microsoft-Windows-Power-Troubleshooter'
export const KERNEL_GENERAL = 'Microsoft-Windows-Kernel-General'
export const EVENT_LOG = 'EventLog'

/** The words of a sleep whose wake the log does not hold (yet): the keeper reads once more a little later (review 10). */
export const SLEEP_WITHOUT_WAKE = 'a sleep without its wake'
/** Review 5: the PC started after the end of Away with no clean stop between: it was off or stuck when Away ended. */
export const OFF_AT_END = 'the PC was off or stuck when Away ended'

/** The events read, by source: ids only. */
export const WANTED = Object.freeze({ [KERNEL_POWER]: [41, 42, 506, 507], [TROUBLESHOOTER]: [1], [KERNEL_GENERAL]: [12, 13], [EVENT_LOG]: [6008] })

const is = (one, provider, id) => one.provider === provider && one.id === id

/**
 * The PowerShell script for the events from `fromMs` on (ms), and the time of the log's oldest event: one JSON object `{ oldest, events:
 * [{ id, provider, at, sleepAt, wakeAt }] }` (times in ms). It lowers its own priority first, as every call of the board does. Nothing
 * found for a source is no error; any other failure ends the script with an error.
 */
export function sleepScript(fromMs) {
  const wanted = Object.entries(WANTED).map(([provider, ids]) => `@{ P = '${provider}'; I = @(${ids.join(', ')}) }`).join(', ')
  return [
    "$ErrorActionPreference = 'Stop'",
    "try { (Get-Process -Id $PID).PriorityClass = 'BelowNormal' } catch {}",
    `$from = [DateTimeOffset]::FromUnixTimeMilliseconds(${Math.floor(fromMs)}).LocalDateTime`,
    'function Get-Ms($text) { if ($text) { try { return ([DateTimeOffset]::Parse([string]$text, [Globalization.CultureInfo]::InvariantCulture)).ToUnixTimeMilliseconds() } catch {} }; return $null }',
    '$events = @()',
    `foreach ($w in @(${wanted})) { try { $events += @(Get-WinEvent -FilterHashtable @{ LogName = 'System'; ProviderName = $w.P; Id = $w.I; StartTime = $from } -ErrorAction Stop) } catch { if ($_.FullyQualifiedErrorId -notlike 'NoMatchingEventsFound*') { throw } } }`,
    "$oldest = $null; try { $first = Get-WinEvent -LogName System -MaxEvents 1 -Oldest -ErrorAction Stop; $oldest = ([DateTimeOffset]$first.TimeCreated).ToUnixTimeMilliseconds() } catch {}",
    "$out = @(foreach ($e in $events) { $d = @{}; if ($e.Id -eq 1) { try { foreach ($n in ([xml]$e.ToXml()).Event.EventData.Data) { $d[[string]$n.Name] = [string]$n.'#text' } } catch {} }; [pscustomobject]@{ id = [int]$e.Id; provider = [string]$e.ProviderName; at = ([DateTimeOffset]$e.TimeCreated).ToUnixTimeMilliseconds(); sleepAt = (Get-Ms $d['SleepTime']); wakeAt = (Get-Ms $d['WakeTime']) } })",
    '[pscustomobject]@{ oldest = $oldest; events = $out } | ConvertTo-Json -Compress -Depth 3',
  ].join('; ')
}

/** The script's answer as `{ oldest, events }`, events by time; throws when it is not that (the reader makes it "not known"). */
export function parseSleepLog(text) {
  const answer = parsePsJson(text, { empty: null, what: 'the sleep log' })
  if (answer === null || typeof answer !== 'object') throw new Error('the sleep log answered nothing')
  const number = one => (Number.isFinite(one) ? one : null)
  const list = answer.events === null || answer.events === undefined ? [] : Array.isArray(answer.events) ? answer.events : [answer.events]
  const events = list.filter(one => Number.isInteger(one?.id) && typeof one.provider === 'string' && Number.isFinite(one.at))
    .map(one => ({ id: one.id, provider: one.provider, at: one.at, sleepAt: number(one.sleepAt), wakeAt: number(one.wakeAt) }))
    .sort((a, b) => a.at - b.at)
  return { oldest: number(answer.oldest), events }
}

/**
 * Reads the log for a window that began at `from` (ms): `{ ok: true, oldest, events }`, or `{ ok: false, why }` when the call failed, took
 * longer than `timeoutMs` or answered what is not a log. Never throws. `run(script, timeoutMs)` answers the script's output; by default the
 * board's hidden PowerShell (src/cpu.mjs `powershell`, windowsHide).
 */
export async function readSleepLog({ from, run = (script, timeoutMs) => powershell(script, '', timeoutMs), timeoutMs = SLEEP_READ_MS } = {}) {
  try {
    return { ok: true, ...parseSleepLog(await run(sleepScript(from - READ_BEFORE_MS), timeoutMs)) }
  } catch (error) {
    return { ok: false, why: `Windows' log did not answer (${error instanceof Error ? error.message : 'unknown error'})` }
  }
}

/**
 * What the log says of the window `from`-`to` (ms), from a read (`readSleepLog`): `{ lines, noSleepSeen, notKnown, readAt }`.
 * `lines`, by time: `{ kind: 'sleep', from, to }` for every sleep with both times that overlaps the window, and `{ kind: 'restart', at,
 * unexpected, stoppedAt }` for every start of the PC in it (`unexpected` with a 41 or 6008 at that start; `stoppedAt` its clean stop
 * before it, or null). `noSleepSeen` only when the log reaches back to `from`, no sleep was seen and nothing was unclear. `notKnown`
 * says what was unclear, or null. `builtAt`: when the summary was saved (R4: the board saw the PC running then), or null.
 */
export function pcOf(read, { from, to, readAt = null, builtAt = null }) {
  if (read?.ok !== true) return { lines: [], noSleepSeen: false, notKnown: read?.why ?? "Windows' log did not answer", readAt }
  const events = read.events
  const unclear = []
  if (!Number.isFinite(read.oldest) || read.oldest > from) unclear.push("Windows' log does not reach back to when Away went on")
  if (events.some(one => one.provider === KERNEL_POWER && (one.id === 506 || one.id === 507) && one.at >= from && one.at <= to)) unclear.push('this PC used modern standby, which the rule cannot read')
  const lines = []
  // Sleeps: each wake (1) closes the sleep since the 42 before it; a 42 that no wake follows before the next 42 or a start is a sleep
  // without its wake.
  let asleep = null
  for (const one of events) {
    if (is(one, KERNEL_POWER, 42)) {
      if (asleep !== null && asleep.at >= from && asleep.at <= to) unclear.push(SLEEP_WITHOUT_WAKE)
      asleep = one
    } else if (is(one, TROUBLESHOOTER, 1)) {
      const start = asleep?.at ?? one.sleepAt
      const end = one.wakeAt ?? one.at
      asleep = null
      if (!(end > from && (start ?? end) < to)) continue
      if (!Number.isFinite(start) || !(end > start)) unclear.push('a wake without its sleep time')
      else lines.push({ kind: 'sleep', from: start, to: end })
    } else if (is(one, KERNEL_GENERAL, 12)) {
      if (asleep !== null && asleep.at >= from && asleep.at <= to) unclear.push('a sleep without its wake (the PC started anew)')
      asleep = null
    }
  }
  if (asleep !== null && asleep.at >= from && asleep.at <= to) unclear.push(SLEEP_WITHOUT_WAKE)
  // Starts of the PC: a start (12) in the window, unexpected when a 41 or 6008 is written at it; a 41 or 6008 with no start of its own
  // stands for one too. Review 11: a 41 or 6008 belongs only to the last start at or before it (no other start between), within
  // UNEXPECTED_NEAR_MS: a clean restart a few minutes after a crash's start is not called unexpected, in either order. One stamped
  // just before its own start (STAMPED_EARLY_MS) belongs to that start: one line, not two.
  const ends = events.filter(one => is(one, KERNEL_POWER, 41) || is(one, EVENT_LOG, 6008))
  const starts = events.filter(one => is(one, KERNEL_GENERAL, 12))
  const ownerOf = end => {
    const start = starts.filter(one => one.at <= end.at + STAMPED_EARLY_MS).at(-1)
    return start !== undefined && end.at - start.at <= UNEXPECTED_NEAR_MS ? start : null
  }
  const unexpectedAt = start => ends.some(end => ownerOf(end) === start)
  for (const start of starts.filter(one => one.at >= from && one.at <= to)) {
    const stop = events.filter(one => is(one, KERNEL_GENERAL, 13) && one.at < start.at && !starts.some(other => other.at > one.at && other.at < start.at)).at(-1)
    lines.push({ kind: 'restart', at: start.at, unexpected: unexpectedAt(start), stoppedAt: stop?.at ?? null })
  }
  for (const end of ends.filter(one => one.at >= from && one.at <= to && ownerOf(one) === null)) {
    if (!lines.some(line => line.kind === 'restart' && line.unexpected && Math.abs(line.at - end.at) <= UNEXPECTED_NEAR_MS)) lines.push({ kind: 'restart', at: end.at, unexpected: true, stoppedAt: null })
  }
  // Review 5: the first start after the end, with no clean stop (13) between the end and it: the PC was down when Away ended (a hang, the
  // power, a shutdown inside the window). Its restart is a line, and the window is not known: never "no sleep seen". R4: only a start
  // before the summary was saved (`builtAt`): the board saw the PC running then, so a later unclean stop is no "down at the end".
  const later = starts.find(one => one.at > to)
  if (later !== undefined && !(Number.isFinite(builtAt) && later.at >= builtAt) && !events.some(one => is(one, KERNEL_GENERAL, 13) && one.at > to && one.at < later.at)) {
    const before = starts.filter(one => one.at <= to).at(-1)
    const stop = events.filter(one => is(one, KERNEL_GENERAL, 13) && one.at >= from && one.at <= to && (before === undefined || one.at > before.at)).at(-1)
    lines.push({ kind: 'restart', at: later.at, unexpected: unexpectedAt(later), stoppedAt: stop?.at ?? null, afterEnd: true })
    unclear.push(OFF_AT_END)
  }
  lines.sort((a, b) => (a.from ?? a.at) - (b.from ?? b.at))
  const why = [...new Set(unclear)]
  return { lines, noSleepSeen: why.length === 0 && !lines.some(line => line.kind === 'sleep'), notKnown: why.length === 0 ? null : why.join('; '), readAt }
}
