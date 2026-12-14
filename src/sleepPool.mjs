// The sleep pool (themes.md "Tests that mostly wait get places of their own", S6's second part; brief .claude/overview/briefs/sleep-pool.md,
// chat 2, 2026-12-06). A go-live's main run gives its test files min(12, the fence's threads) slots (tools/test.mjs filesAtOnce). Some files
// hold a slot a minute or two while they mostly wait on a real board's clock. Those that a measurement found sleep-bound (test/sleep-bound.json,
// written by tools/sleepBound.mjs measure) run in K extra slots of their own beside the CPU slots: every file still runs, none is shortened,
// and each pool keeps the longest-first order. Only a go-live's ordered main run has one (tools/orderedRun.mjs runs the two pools).
// A listed file goes back to the CPU slots when its content changed since it was measured (the safe side is the slow side), when its time in
// any gate that landed after its measurement (the landing's time against the measurement's, 2026-12-08) went over its band × 1.25 (the
// drift check: something it uses got heavier; it lasts until a new measurement, chat 1's review of 2026-12-07), and when the sleep pool could not end it before the CPU pool's expected end (a longer list
// never makes a gate slower). Getting back in always takes a new measurement. A run outside the fence (its call failed) has no sleep pool.
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'

import { logTimes, mainCheckout } from './testOrder.mjs'

/** The list a measurement wrote in the board's folder until F169 (c); read for one release while the data folder has no list of its own. */
export const SLEEP_LIST = 'test/sleep-bound.json'
/**
 * F169 (c): the list, in the main checkout's data folder (a measurement of this PC, kept beside landings.jsonl, never in git), written by
 * tools/sleepBound.mjs measure and the daily measurement (tools/sleepDaily.mjs).
 */
export const SLEEP_DATA = 'sleep-bound.json'
/** F169 (c): the most files one daily measurement takes; the rest roll to the next day. */
export const DAILY_MOST = 6
/** The most extra slots (the replay: 3 give the strict set its whole gain; 4 leave room). */
export const MOST_EXTRA = 4
/** The most files the list may hold (the guard). */
export const MOST_LISTED = 40
/** A file is sleep-bound at this many of the PC's threads or fewer, over its whole run alone. */
export const MOST_THREADS = 0.5
/**
 * F169 (c) part 2 (chat 1, 2026-12-14): a reading counts only on a PC whose own load, in the idle looks right before and after the file's
 * run (the higher one; os.cpus(), the board's own sampler), is at most this share of its threads: a measurement under load is wrong. One
 * over it is not counted, and the file stays due (it rolls to the next day). The pool's looks so far: 3.9 to 6.0 threads of 24 (16 to 25%).
 */
export const MOST_LOAD_SHARE = 0.25
/** ... and only over a run this long: a shorter file gains a sleep pool nothing, and its average says little. */
export const LEAST_WALL_S = 20
/** A listed file whose time in a landed gate since its measurement is over its band's top × this goes back to the CPU slots. */
export const BAND_SLACK = 1.25
/** How many of the newest landed gates the CPU files' slowdown line takes its medians from. */
export const MEDIAN_GATES = 10

/** A path as the logs and goliveFiles write it, for comparing: "/" between folders, any case. PURE. */
const keyOf = (file) => String(file).replace(/\\/g, '/').toLowerCase()

/** The extra slots beside `slots` CPU slots: min(4, floor(slots / 3)). Full's 12 give 4, a lane of 8 gives 2, Low's 2 give 0. PURE. */
export const sleepSlots = (slots) => (Number.isInteger(slots) && slots >= 1 ? Math.min(MOST_EXTRA, Math.floor(slots / 3)) : 0)

/** A file's content hash as the list keeps it. PURE. */
export const contentHash = (bytes) => createHash('sha256').update(bytes).digest('hex')

const DAY = /^\d{4}-\d{2}-\d{2}$/
const AT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/
const HASH = /^[0-9a-f]{64}$/
const isSeconds = (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0

/** What is wrong with one entry of the list, or null when it is whole and sleep-bound. PURE. */
export function entryFault(one) {
  if (one === null || typeof one !== 'object' || Array.isArray(one)) return 'an entry that is no object'
  const name = typeof one.file === 'string' ? one.file : '(no file)'
  if (!/^test\/[^\\]+\.test\.mjs$/.test(one.file ?? '')) return `${name}: the file is no test/….test.mjs path`
  if (!HASH.test(one.hash ?? '')) return `${name}: no content hash`
  if (!isSeconds(one.wallS) || one.wallS < LEAST_WALL_S) return `${name}: its measured time is missing or under ${LEAST_WALL_S} s`
  if (!isSeconds(one.cpuS)) return `${name}: no CPU seconds`
  if (!isSeconds(one.threads) || one.threads > MOST_THREADS) return `${name}: its threads are missing or over ${MOST_THREADS}`
  if (!DAY.test(one.measured ?? '')) return `${name}: no date measured`
  // The measurement's time (ISO, UTC), held against a landing's `at` by the drift check (chat 1, 2026-12-08).
  if (!AT.test(one.measuredAt ?? '') || Number.isNaN(Date.parse(one.measuredAt))) return `${name}: no time measured`
  const band = one.band
  if (!Array.isArray(band) || band.length !== 2 || !band.every(isSeconds) || band[0] > band[1] || band[1] <= 0) return `${name}: no time band from the gate logs`
  return null
}

/**
 * F169 (c), chat 1's review 4: why a measured file was not pooled. busy (over MOST_THREADS), failed, short (under LEAST_WALL_S), no band (none
 * in the gate logs), noisy (the idle looks too far apart, or a negative reading). Such a file is kept in the list's `notPooled`, so the daily
 * measurement takes it again only on new content or a stale band, not every day.
 */
export const NOT_POOLED_WHY = ['busy', 'failed', 'short', 'no band', 'noisy']

/** What is wrong with one record of the files measured but not pooled, or null when it is whole. PURE. */
export function notPooledFault(one) {
  if (one === null || typeof one !== 'object' || Array.isArray(one)) return 'a record that is no object'
  const name = typeof one.file === 'string' ? one.file : '(no file)'
  if (!/^test\/[^\\]+\.test\.mjs$/.test(one.file ?? '')) return `${name}: the file is no test/….test.mjs path`
  if (!HASH.test(one.hash ?? '')) return `${name}: no content hash`
  if (!DAY.test(one.measured ?? '')) return `${name}: no date measured`
  if (!AT.test(one.measuredAt ?? '') || Number.isNaN(Date.parse(one.measuredAt))) return `${name}: no time measured`
  if (!NOT_POOLED_WHY.includes(one.why)) return `${name}: no known reason it was not pooled`
  const band = one.band
  if (band !== null && (!Array.isArray(band) || band.length !== 2 || !band.every(isSeconds) || band[0] > band[1] || band[1] <= 0)) return `${name}: a time band that is none`
  return null
}

/**
 * The list's text checked: `{ entries, notPooled, measured }` (measured: the newest entry's date; `notPooled` the files measured but not
 * pooled, F169 (c), an empty list in an older one), or `{ why }` naming the list (`name`). PURE.
 */
export function sleepListOf(text, name = SLEEP_LIST) {
  let list
  try {
    list = JSON.parse(String(text).replace(/^﻿/, ''))
  } catch {
    return { why: `${name} is not JSON` }
  }
  const entries = list?.entries
  if (!Array.isArray(entries)) return { why: `${name} has no list of entries` }
  if (entries.length > MOST_LISTED) return { why: `${name} holds ${entries.length} files, over ${MOST_LISTED}` }
  for (const one of entries) {
    const fault = entryFault(one)
    if (fault !== null) return { why: `${name}: ${fault}` }
  }
  const notPooled = list.notPooled ?? []
  if (!Array.isArray(notPooled)) return { why: `${name} has no list of files measured but not pooled` }
  if (notPooled.length > MOST_LISTED) return { why: `${name} holds ${notPooled.length} files measured but not pooled, over ${MOST_LISTED}` }
  for (const one of notPooled) {
    const fault = notPooledFault(one)
    if (fault !== null) return { why: `${name}: ${fault}` }
  }
  const names = [...entries, ...notPooled].map((one) => keyOf(one.file))
  if (new Set(names).size !== names.length) return { why: `${name} names a file twice` }
  return { entries, notPooled, measured: entries.map((one) => one.measured).sort().at(-1) ?? null }
}

/** When each of `lanes` slots ends, the files placed longest first (in `times`' order) on the slot that ends first. PURE. */
export function laneEnds(times, lanes) {
  const ends = Array.from({ length: Math.max(1, lanes) }, () => 0)
  for (const seconds of times) {
    const first = ends.indexOf(Math.min(...ends))
    ends[first] += seconds
  }
  return ends
}

/** The day (YYYY-MM-DD, this PC's time) of an ISO time, or null. PURE but for the PC's time zone. */
export function localDay(at) {
  const when = new Date(at)
  if (Number.isNaN(when.getTime())) return null
  return `${when.getFullYear()}-${String(when.getMonth() + 1).padStart(2, '0')}-${String(when.getDate()).padStart(2, '0')}`
}

/**
 * The landed gates of `since` (a day) or later, oldest first, read as the medians are: `[{ day, at, times }]` (`at` the landing's time, times
 * a Map of the key to seconds).
 * `landings` is data/landings.jsonl's text; `readLog(path)` a log's text, or null; lines that are no JSON, refused go-lives and logs without
 * file times are passed over. PURE but for what readLog does.
 */
export function gatesSince(landings, readLog, since) {
  const gates = []
  for (const line of String(landings ?? '').split('\n')) {
    let one
    try {
      one = JSON.parse(line)
    } catch {
      continue
    }
    const day = localDay(one?.at)
    if (one?.result !== 'landed' || typeof one.gateLog !== 'string' || day === null || day < since) continue
    const text = readLog(one.gateLog)
    const found = text === null ? {} : logTimes(text)
    if (found.times) gates.push({ day, at: one.at, times: new Map([...found.times].map(([file, value]) => [keyOf(file), value])) })
  }
  return gates
}

/**
 * The drift check: per listed file (by its key), `{ since, seconds, limit }` when a gate that landed after its measurement (the landing's `at`
 * later than its `measuredAt`, so a re-measure on the day of an over-band gate clears it) had it over its band's top × BAND_SLACK: `since`
 * that gate's day, `seconds` its highest time over those gates. Sticky: only a new measurement clears it. `gates` gatesSince's answer, oldest
 * first. PURE.
 */
export function driftOf({ entries, gates }) {
  const drift = new Map()
  for (const one of entries) {
    // A file measured but not pooled may have no band (F169 (c)): no drift to see.
    if (!Array.isArray(one.band)) continue
    const key = keyOf(one.file)
    const limit = one.band[1] * BAND_SLACK
    const seen = gates.filter((gate) => Date.parse(gate.at) > Date.parse(one.measuredAt) && gate.times.has(key))
    const first = seen.find((gate) => gate.times.get(key) > limit)
    if (first !== undefined) drift.set(key, { since: first.day, seconds: Math.max(...seen.map((gate) => gate.times.get(key))), limit })
  }
  return drift
}

/**
 * Which of a go-live's ordered main-run files run in the sleep pool: `{ cpu, sleep, k, lines }`, `cpu` and `sleep` each in `files`' order
 * (longest first). `files` the run's ordered files; `list` sleepListOf's answer; `hashOf(file)` the file's content hash now (null when it
 * cannot be read); `times` the newest landed gate's file times (a Map, as testOrder reads them; null without); `slots` the CPU slots;
 * `fenced` whether the run is inside the queue's fence (outside it, its slots say nothing of the PC's level: no pool); `drift` driftOf's answer.
 * The CPU pool's expected end is its files placed on `slots` slots by those times (a file without one counts 0 s: the end comes early, so
 * fewer sleep files fit). A candidate, longest first, goes on the sleep slot that ends first only when it ends there by that end. PURE.
 */
export function sleepPlan({ files, list, hashOf, times, slots, fenced, drift = new Map(), from = null, fault = null }) {
  const k = sleepSlots(slots)
  const none = (why) => ({ cpu: files, sleep: [], k: 0, lines: [`sleep pool: none (${why})`] })
  if (fenced !== true) return none('the run is unfenced')
  if (k === 0) return none(`K = 0 at ${slots} slot${slots === 1 ? '' : 's'}`)
  if (list === null || list === undefined) return none(fault === null ? `the list could not be read (data/${SLEEP_DATA}, ${SLEEP_LIST})` : `${fault}, and ${SLEEP_LIST} could not be read`)
  if (list.why) return none(list.why)
  if (list.entries.length === 0) return none(`${SLEEP_LIST} lists no file`)
  const seconds = new Map([...(times ?? new Map())].map(([file, value]) => [keyOf(file), value]))
  const listed = new Map(list.entries.map((one) => [keyOf(one.file), one]))
  const changed = []
  const over = []
  const candidates = []
  for (const file of files) {
    const one = listed.get(keyOf(file))
    if (one === undefined) continue
    const stale = staleOf(file, one, hashOf, drift)
    if (stale === 'changed') {
      changed.push(file)
      continue
    }
    if (stale !== null) {
      const drifted = drift.get(keyOf(file))
      over.push(`${file} (${Math.round(drifted.seconds)} s over ${Math.round(drifted.limit)}) over band since ${drifted.since}: needs a measurement`)
      continue
    }
    candidates.push({ file, seconds: seconds.get(keyOf(file)) ?? one.wallS })
  }
  const taken = new Set(candidates.map((one) => one.file))
  const cpuEnd = Math.max(...laneEnds(files.filter((file) => !taken.has(file)).map((file) => seconds.get(keyOf(file)) ?? 0), slots))
  const ends = Array.from({ length: k }, () => 0)
  const sleep = new Set()
  const noRoom = []
  for (const { file, seconds: value } of [...candidates].sort((a, b) => b.seconds - a.seconds)) {
    const first = ends.indexOf(Math.min(...ends))
    if (ends[first] + value <= cpuEnd) {
      ends[first] += value
      sleep.add(file)
    } else noRoom.push(file)
  }
  const back = [
    ...(changed.length > 0 ? [`changed: ${changed.join(', ')}`] : []),
    ...over,
    ...(noRoom.length > 0 ? [`no room before the CPU pool's end (${Math.round(cpuEnd)} s): ${noRoom.join(', ')}`] : []),
  ]
  const lines = [`sleep pool: ${k} at once, ${sleep.size} file${sleep.size === 1 ? '' : 's'} (list of ${list.measured}${from === 'data' ? ' in data' : ''}${fault === null ? '' : `; ${fault}: the repo's list`})${back.length > 0 ? `; back in the ${slots}: ${back.join('; ')}` : ''}`]
  return { cpu: files.filter((file) => !sleep.has(file)), sleep: files.filter((file) => sleep.has(file)), k, lines }
}

/**
 * Each file's median time over the newest `count` landed gates whose logs list file times (a Map of the key to seconds). `landings` is
 * data/landings.jsonl's text; `readLog(path)` a log's text, or null. Lines that are no JSON, refused go-lives and unreadable logs are passed
 * over. PURE but for what readLog does.
 */
export function medianTimes(landings, readLog, count = MEDIAN_GATES) {
  const logs = String(landings ?? '').split('\n').flatMap((line) => {
    try {
      const one = JSON.parse(line)
      return one?.result === 'landed' && typeof one.gateLog === 'string' ? [one.gateLog] : []
    } catch {
      return []
    }
  }).reverse()
  const seen = new Map()
  let gates = 0
  for (const log of logs) {
    if (gates >= count) break
    const text = readLog(log)
    if (text === null) continue
    const found = logTimes(text)
    if (!found.times) continue
    gates += 1
    for (const [file, value] of found.times) seen.set(keyOf(file), [...(seen.get(keyOf(file)) ?? []), value])
  }
  const median = (values) => {
    const sorted = [...values].sort((a, b) => a - b)
    const half = Math.floor(sorted.length / 2)
    return sorted.length % 2 === 1 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2
  }
  return new Map([...seen].map(([file, values]) => [file, median(values)]))
}

/**
 * The line after every ordered main run: the CPU files' slowdown, the median over them (those with a median of 1 s or more) of their time
 * now / their median, so the gates without a pool give the number to compare with. `times` this run's file times as tools/test.mjs fileTimes
 * gives them (`[{ file, seconds }]`), `sleep` the sleep pool's files ([] without one), `medians` medianTimes' answer. Over 1.15 with a pool, it
 * says so. PURE.
 */
export function slowdownLine({ times, sleep, medians }) {
  const asleep = new Set(sleep.map(keyOf))
  const ratios = times.filter(({ file }) => !asleep.has(keyOf(file)) && (medians.get(keyOf(file)) ?? 0) >= 1)
    .map(({ file, seconds }) => seconds / medians.get(keyOf(file))).sort((a, b) => a - b)
  if (ratios.length === 0) return 'sleep pool: the CPU files\' slowdown cannot be told (no medians)'
  const half = Math.floor(ratios.length / 2)
  const mid = ratios.length % 2 === 1 ? ratios[half] : (ratios[half - 1] + ratios[half]) / 2
  return `sleep pool: CPU files at ${mid.toFixed(2)}x their median${mid > 1.15 && sleep.length > 0 ? ' (over 1.15 while the sleep pool ran)' : ''}`
}

/** A file's bytes, or null when it cannot be read. */
const bytesOrNull = (file) => {
  try {
    return readFileSync(file)
  } catch {
    return null
  }
}

/**
 * sleepPlan for a go-live here: the list listTextOf finds (the main checkout's data list, else `cwd`'s SLEEP_LIST), each listed file's hash from `cwd`, the drift from the landed gates the
 * main checkout keeps (`git` finds it, as testOrder's; none found: no drift known) since the list's oldest measurement. `read(path)` gives a
 * file's bytes or null (the tests' seam).
 */
export function sleepPlanHere({ files, times, slots, fenced, git, cwd = process.cwd(), read = bytesOrNull }) {
  const main = typeof git === 'function' ? mainCheckout(git) : null
  const { text, from, fault = null } = listTextOf({ data: main === null ? null : path.join(main, 'data'), repo: cwd, read })
  const list = text === null ? null : sleepListOf(text, from === 'data' ? `data/${SLEEP_DATA}` : SLEEP_LIST)
  const hashOf = (file) => {
    const bytes = read(path.resolve(cwd, file))
    return bytes === null ? null : contentHash(bytes)
  }
  const entries = list?.entries ?? []
  const textOf = (file) => read(file)?.toString('utf8') ?? null
  const oldest = entries.map((one) => one.measured).sort()[0]
  const drift = main === null || entries.length === 0 ? new Map() : driftOf({ entries, gates: gatesSince(textOf(path.join(main, 'data', 'landings.jsonl')), textOf, oldest) })
  return sleepPlan({ files, list, hashOf, times, slots, fenced, drift, from, fault })
}

/**
 * F169 (c): the list's text and where it came from, `{ text, from }`: the data folder's list (`from` 'data'), else, for one release (chat 1,
 * 2026-12-12), the repo's SLEEP_LIST in `repo` ('repo'); `{ text: null, from: null }` when neither can be read. `data` null: no data
 * folder known. `read(path)` a file's bytes or null. One reader for the gate, the measurement and the daily start. Chat 1's review: the
 * data list is outside git, so one that fails its check (sleepListOf) is passed over for the repo's, and `fault` says why. PURE but for read.
 */
export function listTextOf({ data, repo, read }) {
  const own = data === null ? null : read(path.join(data, SLEEP_DATA))
  const checked = own === null ? null : sleepListOf(own.toString('utf8'), `data/${SLEEP_DATA}`)
  if (checked !== null && checked.why === undefined) return { text: own.toString('utf8'), from: 'data' }
  const fault = checked === null ? {} : { fault: checked.why }
  const old = read(path.join(repo, SLEEP_LIST))
  return old === null ? { text: null, from: null, ...fault } : { text: old.toString('utf8'), from: 'repo', ...fault }
}

/**
 * Why a listed entry no longer holds, or null: 'changed' (its file's content now, `hashOf(file)`, is not what was measured) or
 * `over its band since <day>` (driftOf's answer has it). One rule for the gate (sleepPlan) and the daily measurement (dueFiles). PURE but for
 * hashOf.
 */
export function staleOf(file, one, hashOf, drift) {
  if (hashOf(file) !== one.hash) return 'changed'
  const drifted = drift.get(keyOf(file))
  return drifted === undefined ? null : `over its band since ${drifted.since}`
}

/**
 * F169 (c): the files a daily measurement takes, `[{ file, why }]`: of today's strict set (`strict`, sleepBound's rows `{ file, med }`) the
 * files of LEAST_WALL_S or more at their median that have no entry ('no entry') or one that no longer holds (staleOf); the longest first,
 * at most `most`. `entries` the list's, `hashOf` and `drift` as staleOf's. Chat 1's review 4: a file measured but not pooled
 * (`notPooled`) counts as one with an entry: due again only on new content or a stale band. PURE but for hashOf.
 */
export function dueFiles({ strict, entries, notPooled = [], hashOf, drift, most = DAILY_MOST }) {
  const listed = new Map([...entries, ...notPooled].map((one) => [keyOf(one.file), one]))
  const due = []
  for (const row of [...strict].filter((one) => one.med >= LEAST_WALL_S).sort((a, b) => b.med - a.med)) {
    const one = listed.get(keyOf(row.file))
    const why = one === undefined ? 'no entry' : staleOf(row.file, one, hashOf, drift)
    if (why !== null) due.push({ file: row.file, why })
  }
  return due.slice(0, most)
}

/** The listed files that are not there (`exists(file)` false): the guard's check, one rule. PURE but for what exists does. */
export const goneOf = (entries, exists) => entries.filter((one) => !exists(one.file)).map((one) => one.file)

/** medianTimes from what the main checkout keeps (its data/landings.jsonl and the logs it names); an empty Map when it cannot be read. */
export function mediansHere({ git, read = bytesOrNull, count = MEDIAN_GATES }) {
  const main = mainCheckout(git)
  if (main === null) return new Map()
  const text = (file) => read(file)?.toString('utf8') ?? null
  return medianTimes(text(path.join(main, 'data', 'landings.jsonl')), text, count)
}
