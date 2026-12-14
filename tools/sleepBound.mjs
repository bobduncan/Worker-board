// The sleep pool's measurement (src/sleepPool.mjs; brief .claude/overview/briefs/sleep-pool.md, chat 2, 2026-12-06).
//   node tools/sleepBound.mjs candidates          the strict set from the landed gates' logs, with each file's band (reads only)
//   node tools/sleepBound.mjs measure [--list <file>] [file...]   measures today's strict set (or those of its files named) and writes the list:
//                                                 the main checkout's data/sleep-bound.json (F169 (c)), or the file --list names
// `measure` runs only alone in the queue, as a `measure-` job (tools/one-at-a-time.mjs runs a measure label with nothing beside it):
//   node tools/one-at-a-time.mjs yield:measure-sleep-bound -- node tools/sleepBound.mjs measure
// "The strict set" is the brief's rule re-run on the newest 60 landed gates (strictSet); a named file outside it is dropped, and said so (F169 (c),
// chat 1's review 5: the daily job names the files due at its start, up to 20 h before its turn).
// For each file: the whole PC's busy CPU (os.cpus() times: the test file, its boards, git, PowerShell and Defender's scans alike) over the
// file's run alone (`node tools/test.mjs <file>`, as a go-live runs it), between two 20 s idle looks (each look after a file is the next one's
// look before). Its threads are the run's busy threads less the looks' mean; looks that differ by more than MOST_THREADS give only a bound,
// the run less the quieter look (F152: fileThreads), said as "≤ X threads (bound from the quieter look ...)"; a bound over MOST_THREADS or a
// negative reading leaves the file not measured (its old entry stays while it holds). A file is sleep-bound when it passed, took LEAST_WALL_S or
// more, and used MOST_THREADS or fewer. Its band is the 10th to 90th percentile of its times in the landed gates. The runs' output: one folder, LOGS.
// F169 (c), chat 1's review 4: a measured file that is not sleep-bound (busy, failed, short, no band) or read noisy without an entry that holds
// is kept in the list's `notPooled` with its day and hash (src/sleepPool.mjs NOT_POOLED_WHY), so the daily job takes it again only on new
// content or a stale band. The list is written whole (writeWhole: a new file moved into place); the data list is outside git.
// Each entry keeps the day and the time it was measured (`measuredAt`: the drift check holds it against a landing's time). An old entry
// lives only while its file is in today's strict set: one that left it is dropped, and said so ("left the strict set: dropped <file>").
// F169 (c) part 2 (chat 1, 2026-12-14): a reading whose idle looks show the PC's own load over MOST_LOAD_SHARE of its threads is not counted
// (loadOf): no entry, no record, its line says the load (loadedLine); the daily job reads that line (loadedOf) and rolls the file.
import '../src/gitEnv.mjs' // first (F125)
import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { contentHash, driftOf, entryFault, gatesSince, LEAST_WALL_S, listTextOf, MOST_LISTED, MOST_LOAD_SHARE, MOST_THREADS, notPooledFault, SLEEP_DATA, SLEEP_LIST, sleepListOf, staleOf } from '../src/sleepPool.mjs'
import { logTimes, mainCheckout } from '../src/testOrder.mjs'
import { ranDirectly } from '../src/startedDirectly.mjs' // B1689: the one started-directly rule

/** The strict set's rule (the brief, (a)): at least this share of a file's time does not grow with the gate's load ... */
export const FIXED_SHARE = 0.75
/** ... and its 90th percentile time is at most this times its 10th. */
export const MOST_SPREAD = 1.25
/** A file counts only when it is in this share of the gates and takes 2 s or more at its median. */
const SEEN_SHARE = 0.6
/** The newest landed gates the analysis reads: today's conditions (B1789, S6), not those of weeks ago. */
export const RECENT_GATES = 60
/** The idle look before each file. */
export const IDLE_MS = 20_000

const keyOf = (file) => String(file).replace(/\\/g, '/').toLowerCase()
const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b)
  const half = Math.floor(sorted.length / 2)
  return sorted.length === 0 ? NaN : sorted.length % 2 === 1 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2
}
const percentile = (sorted, share) => sorted[Math.min(sorted.length - 1, Math.floor(share * (sorted.length - 1)))]

/**
 * Per file, from `gates` (each a Map of file to seconds, a landed gate's main run): `{ file, n, med, p10, p90, fixed }`. A gate's load is its
 * slowdown, the median over the common files (seen in 80% of the gates, 1 s or more) of time / that file's median; a file's time is fitted
 * as a + b × load, and `fixed` is a / (a + b) at a median gate, held between 0 and 1. PURE.
 */
export function gateRows(gates) {
  const files = new Map()
  gates.forEach((times, index) => {
    for (const [file, seconds] of times) files.set(file, [...(files.get(file) ?? []), [index, seconds]])
  })
  const medOf = new Map([...files].map(([file, seen]) => [file, median(seen.map(([, seconds]) => seconds))]))
  const common = [...files].filter(([file, seen]) => seen.length >= gates.length * 0.8 && medOf.get(file) >= 1).map(([file]) => file)
  const load = gates.map((times) => median(common.filter((file) => times.has(file)).map((file) => times.get(file) / medOf.get(file))))
  const rows = []
  for (const [file, seen] of files) {
    if (seen.length < gates.length * SEEN_SHARE || medOf.get(file) < 2) continue
    const points = seen.map(([index, seconds]) => [load[index], seconds])
    const mx = points.reduce((total, [x]) => total + x, 0) / points.length
    const my = points.reduce((total, [, y]) => total + y, 0) / points.length
    const sxx = points.reduce((total, [x]) => total + (x - mx) ** 2, 0)
    const b = sxx > 0 ? points.reduce((total, [x, y]) => total + (x - mx) * (y - my), 0) / sxx : 0
    const a = my - b * mx
    const sorted = seen.map(([, seconds]) => seconds).sort((x, y) => x - y)
    rows.push({ file, n: seen.length, med: medOf.get(file), p10: percentile(sorted, 0.1), p90: percentile(sorted, 0.9), fixed: a + b > 0 ? Math.max(0, Math.min(1, a / (a + b))) : 0 })
  }
  return rows.sort((x, y) => y.med - x.med)
}

/** The strict set: rows with FIXED_SHARE or more of their time fixed and a spread of MOST_SPREAD or less. PURE. */
export const strictSet = (rows) => rows.filter((row) => row.fixed >= FIXED_SHARE && row.p10 > 0 && row.p90 / row.p10 <= MOST_SPREAD)

/**
 * The main-run times (Maps) of the newest `count` landed gates, oldest first, of those whose logs list `least` files or more. Only those
 * gates' logs are read (F169 (c), chat 1's review: the daily start reads them inside the landing lock). PURE but for what readLog does.
 */
export function landedGates(landings, readLog, { least = 600, count = RECENT_GATES } = {}) {
  const landed = []
  for (const line of String(landings ?? '').split('\n')) {
    let one
    try {
      one = JSON.parse(line)
    } catch {
      continue
    }
    if (one?.result === 'landed' && typeof one.gateLog === 'string') landed.push(one.gateLog)
  }
  const gates = []
  for (const log of landed.slice(-count)) {
    const text = readLog(log)
    const found = text === null ? {} : logTimes(text)
    if (found.times && found.times.size >= least) gates.push(found.times)
  }
  return gates
}

/** The whole PC's busy CPU time so far, in ms summed over its threads (os.cpus(): all but idle). */
export const busyMs = (cpus = os.cpus()) => cpus.reduce((total, { times }) => total + times.user + times.nice + times.sys + times.irq, 0)

/**
 * A file's threads: its run's busy threads (busy ms / wall ms) less the PC's idle load, the mean of the idle looks before and after it
 * (`idle`: two `{ busy, ms }`). `{ threads }`, or `{ why }` when it is not measured: the reading is negative. Never clamped: a busy idle
 * look must not make a file look quiet.
 * F152 (chat 1, 2026-12-10): looks that differ by more than MOST_THREADS (the PC's own load moved; oldLimitBoard's three runs: 0.68,
 * 4.11 and 1.66 apart) give an upper bound instead, the run's busy threads less the QUIETER look: `{ threads, bound: true }` when it is
 * MOST_THREADS or fewer, else `{ why }`. It is a bound only if the PC's own load during the run was not below both looks (a load that
 * fell under both while the file ran makes it too low), so the line says "≤ ... (bound from the quieter look)", never a measure. PURE.
 */
export function fileThreads({ busy, wallMs, idle }) {
  const [before, after] = idle.map((look) => look.busy / look.ms)
  const run = busy / wallMs
  if (Math.abs(before - after) > MOST_THREADS) {
    const bound = run - Math.min(before, after)
    if (!(bound >= 0)) return { why: `a reading of ${bound.toFixed(2)} threads` }
    if (bound <= MOST_THREADS) return { threads: bound, bound: true }
    return { why: `the idle looks differ by ${Math.abs(before - after).toFixed(2)} threads, and the bound from the quieter look is ${bound.toFixed(2)}, over ${MOST_THREADS}` }
  }
  const threads = run - (before + after) / 2
  if (!(threads >= 0)) return { why: `a reading of ${threads.toFixed(2)} threads` }
  return { threads }
}

/** F152: a file's threads on the measurement's line, a measure or a bound (≤), with the run's busy threads and both looks beside it. PURE. */
export function threadsWords({ reading, busy, wallMs, idle }) {
  const [before, after] = idle.map((look) => (look.busy / look.ms).toFixed(2))
  const numbers = `run ${(busy / wallMs).toFixed(2)}, idle looks ${before} and ${after}`
  if (reading.why) return `not measured (${reading.why}; ${numbers})`
  return reading.bound ? `≤ ${reading.threads.toFixed(2)} threads (bound from the quieter look; ${numbers})` : `${reading.threads.toFixed(2)} threads (${numbers})`
}

/**
 * F169 (c) part 2: the PC's own load in a file's idle looks (`idle`: two `{ busy, ms }`), the higher one as a share of its `threads`, and
 * whether it is over MOST_LOAD_SHARE (then the reading is not counted). The looks bracket the run: during it the file's own use cannot be
 * told apart from the PC's, and a load that moved between them is F152's. PURE.
 */
export function loadOf({ idle, threads }) {
  const share = Math.max(...idle.map((look) => look.busy / look.ms)) / threads
  return { share, loaded: share > MOST_LOAD_SHARE }
}

const LOADED = /^\s*[\d.]+ s {2}loaded: the PC's own load was (\d+)% in its idle looks, over \d+%: not counted today {2}(.+)$/

/** F169 (c) part 2: a reading's line when the PC's own load was over the line (loadOf). PURE. */
export const loadedLine = ({ wallMs, share, file }) => `  ${(wallMs / 1000).toFixed(1).padStart(6)} s  loaded: the PC's own load was ${Math.round(share * 100)}% in its idle looks, over ${Math.round(MOST_LOAD_SHARE * 100)}%: not counted today  ${file}`

/** F169 (c) part 2: `{ file, percent }` of a loadedLine, or null for any other line. PURE. */
export function loadedOf(line) {
  const found = LOADED.exec(String(line))
  return found === null ? null : { file: found[2], percent: Number(found[1]) }
}

/**
 * One file of a measurement: its run alone (`run(file)`: `{ passed, wallMs, busy }`), the idle look after it (`look()`; `before` the one
 * before), its line to `say`. `{ one, after }`: `one` the reading listAfter takes, null when the PC's own load was over the line (part 2:
 * not counted); `after` the next file's look before. `threads` the PC's (os.cpus()), `band` the file's, `hashOf(file)` its content's.
 */
export async function measureFile({ file, before, look, run, threads, band, hashOf, say }) {
  const ran = await run(file)
  const after = await look()
  const load = loadOf({ idle: [before, after], threads })
  if (load.loaded) {
    say(loadedLine({ wallMs: ran.wallMs, share: load.share, file }))
    return { one: null, after }
  }
  const reading = fileThreads({ busy: ran.busy, wallMs: ran.wallMs, idle: [before, after] })
  const words = threadsWords({ reading, busy: ran.busy, wallMs: ran.wallMs, idle: [before, after] })
  const hash = hashOf(file)
  if (reading.why) {
    say(`  ${(ran.wallMs / 1000).toFixed(1).padStart(6)} s  ${words}: not listed, its old entry kept while it holds  ${file}`)
    return { one: { file, hash, noisy: true, band }, after }
  }
  const one = { file, hash, wallS: ran.wallMs / 1000, cpuS: (reading.threads * ran.wallMs) / 1000, threads: reading.threads, passed: ran.passed, band }
  const verdict = !one.passed ? 'failed: not listed' : one.wallS < LEAST_WALL_S ? `under ${LEAST_WALL_S} s: not listed` : one.band === null ? 'no band in the gate logs: not listed' : one.threads <= MOST_THREADS ? 'sleep-bound' : 'busy: not listed'
  say(`  ${one.wallS.toFixed(1).padStart(6)} s  ${words}  ${verdict}  ${file}`)
  return { one, after }
}

/**
 * The files a measurement takes, `{ files, dropped }`: the strict set when none is asked; else the asked ones in today's strict set, and those
 * that are not (F169 (c), chat 1's review 5: dropped and said, the rest measured). PURE.
 */
export function measureFiles({ asked, strict }) {
  if (asked.length === 0) return { files: strict, dropped: [] }
  const set = new Set(strict.map(keyOf))
  return { files: asked.filter((file) => set.has(keyOf(file))), dropped: asked.filter((file) => !set.has(keyOf(file))) }
}

/**
 * F169 (c): where a measurement writes its list, and the files it was asked for: `--list <file>` first names it; else the main checkout's
 * data list (`main` its folder), or the repo's SLEEP_LIST in this folder when no main checkout is known. PURE.
 */
export function listPathOf(words, main) {
  if (words[0] === '--list' && typeof words[1] === 'string' && words[1] !== '') return { list: words[1], asked: words.slice(2) }
  return { list: main === null ? SLEEP_LIST : path.join(main, 'data', SLEEP_DATA), asked: words }
}

/** The one folder the measurements keep their output in, emptied at each start. */
export const LOGS = path.join(os.tmpdir(), 'sleep-bound-logs')

/**
 * The list after a measurement, `{ entries, notPooled, lines }`: the old entries and records whose files were not measured now, still exist
 * (`exists(file)`) and are in today's strict set (`strict`, its files: one that left it could never be measured again, chat 1, 2026-12-08), and
 * the measured files, each a new entry when it is sleep-bound, else a record of why not (F169 (c), chat 1's review 4), dated `today`, timed
 * `at`; each sorted by file. A noisy reading (`noisy: true`) keeps the old entry of its file while that entry `holds` (staleOf finds nothing),
 * and is a 'noisy' record otherwise. `lines` names each old entry dropped for leaving the strict set. `measured` is
 * `[{ file, hash, wallS, cpuS, threads, passed, band }]` or `[{ file, hash, noisy: true, band }]` each. PURE but for exists and holds.
 */
export function listAfter({ old, oldNotPooled = [], measured, today, at, strict, exists, holds = () => true }) {
  const heldOld = new Map(old.filter((one) => holds(one)).map((one) => [keyOf(one.file), one]))
  const taken = measured.filter((one) => one.hash !== null && !(one.noisy && heldOld.has(keyOf(one.file))))
  const now = new Set(taken.map((one) => keyOf(one.file)))
  const inStrict = new Set(strict.map(keyOf))
  const left = old.filter((one) => !now.has(keyOf(one.file)) && !inStrict.has(keyOf(one.file)))
  const stays = (one) => !now.has(keyOf(one.file)) && inStrict.has(keyOf(one.file)) && exists(one.file)
  const isBound = (one) => !one.noisy && one.passed && one.wallS >= LEAST_WALL_S && one.threads <= MOST_THREADS && one.band !== null
  const why = (one) => (one.noisy ? 'noisy' : !one.passed ? 'failed' : one.wallS < LEAST_WALL_S ? 'short' : one.band === null ? 'no band' : 'busy')
  const bound = taken.filter(isBound)
    .map(({ file, hash, wallS, cpuS, threads, band }) => ({ file, hash, wallS: round(wallS), cpuS: round(cpuS), threads: round(threads, 3), measured: today, measuredAt: at, band: band.map((value) => round(value)) }))
  const records = taken.filter((one) => !isBound(one))
    .map((one) => ({ file: one.file, hash: one.hash, measured: today, measuredAt: at, why: why(one), band: one.band === null ? null : one.band.map((value) => round(value)) }))
  const byFile = (a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0)
  return {
    entries: [...old.filter(stays), ...bound].sort(byFile),
    notPooled: [...oldNotPooled.filter(stays), ...records].sort(byFile),
    lines: left.map((one) => `left the strict set: dropped ${one.file}`),
  }
}

/** Writes `text` to `file` whole: a new file beside it, moved into place (chat 1's review: the data list is outside git, never half written). */
export function writeWhole(file, text, { fs = { mkdirSync, writeFileSync, renameSync, rmSync }, pid = process.pid } = {}) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const fresh = `${file}.${pid}.tmp`
  fs.writeFileSync(fresh, text)
  try {
    fs.renameSync(fresh, file)
  } catch (error) {
    fs.rmSync(fresh, { force: true })
    throw error
  }
}
const round = (value, places = 1) => Math.round(value * 10 ** places) / 10 ** places

const today = () => {
  const at = new Date()
  return `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`
}
const readOrNull = (file) => {
  try {
    return readFileSync(file, 'utf8')
  } catch {
    return null
  }
}
const git = (args) => {
  const run = spawnSync('git', args, { cwd: process.cwd(), encoding: 'utf8', windowsHide: true })
  return run.status === 0 ? run.stdout : null
}
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** One file's run alone, as a go-live runs it: `{ passed, wallMs, busy }`, its output kept in `log`. */
function runAlone(file, log) {
  return new Promise((resolve) => {
    const busyBefore = busyMs()
    const began = performance.now()
    const child = spawn(process.execPath, ['tools/test.mjs', file], { cwd: process.cwd(), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let text = ''
    child.stdout.on('data', (chunk) => {
      text += chunk
    })
    child.stderr.on('data', (chunk) => {
      text += chunk
    })
    child.on('close', (code) => {
      writeFileSync(log, text)
      resolve({ passed: code === 0, wallMs: performance.now() - began, busy: busyMs() - busyBefore })
    })
  })
}

async function main(words) {
  const [what, ...asked] = words
  if (what !== 'candidates' && what !== 'measure') {
    console.error('use: node tools/sleepBound.mjs candidates | measure [--list <file>] [file...]')
    return 2
  }
  // Alone: the queue gives a measure label no run beside it (HEAVY_RUN_AT_ONCE 1), inside its fence.
  if (what === 'measure' && (process.env.HEAVY_RUN_HELD !== '1' || process.env.HEAVY_RUN_AT_ONCE !== '1')) {
    console.error('tools/sleepBound.mjs measure runs only alone in the queue: node tools/one-at-a-time.mjs yield:measure-sleep-bound -- node tools/sleepBound.mjs measure')
    return 2
  }
  const main = mainCheckout(git)
  const gates = main === null ? [] : landedGates(readOrNull(path.join(main, 'data', 'landings.jsonl')), readOrNull)
  const rows = gateRows(gates)
  const strict = strictSet(rows)
  if (what === 'candidates') {
    console.log(`${gates.length} landed gates; the strict set (${strict.length} files: fixed share ${FIXED_SHARE} or more, spread ${MOST_SPREAD} or less):`)
    for (const row of strict) console.log(`  ${row.med.toFixed(0).padStart(5)} s  band ${row.p10.toFixed(0)}-${row.p90.toFixed(0)}  fixed ${row.fixed.toFixed(2)}  ${row.file}`)
    return 0
  }
  const where = listPathOf(asked, main)
  const { files, dropped } = measureFiles({ asked: where.asked.map((file) => file.replace(/\\/g, '/')), strict: strict.map((row) => row.file) })
  if (dropped.length > 0) console.log(`not in today's strict set, so not measured: ${dropped.join(', ')}`)
  if (files.length === 0) {
    console.log('nothing to measure')
    return 0
  }
  const bands = new Map(strict.map((row) => [keyOf(row.file), [row.p10, row.p90]]))
  rmSync(LOGS, { recursive: true, force: true })
  mkdirSync(LOGS, { recursive: true })
  console.log(`measuring ${files.length} files alone (an idle look of ${IDLE_MS / 1000} s before and after each); their output in ${LOGS}`)
  const look = async () => {
    const busyBefore = busyMs()
    const began = performance.now()
    await wait(IDLE_MS)
    return { busy: busyMs() - busyBefore, ms: performance.now() - began }
  }
  const measured = []
  let before = await look()
  const hashOf = (file) => {
    try {
      return contentHash(readFileSync(file))
    } catch {
      return null
    }
  }
  const threads = os.cpus().length
  for (const file of files) {
    const run = (one) => runAlone(one, path.join(LOGS, `${path.basename(one)}.log`))
    const got = await measureFile({ file, before, look, run, threads, band: bands.get(keyOf(file)) ?? null, hashOf, say: (line) => console.log(line) })
    before = got.after
    if (got.one !== null) measured.push(got.one)
  }
  const found = listTextOf({ data: path.dirname(where.list), repo: process.cwd(), read: readOrNull })
  if (found.fault) console.log(`${found.fault}: the repo's list is the old one`)
  const old = found.text === null ? { entries: [], notPooled: [] } : sleepListOf(found.text)
  if (old.why) {
    console.error(`${old.why}: nothing written`)
    return 1
  }
  // A noisy reading keeps an old entry only while it holds: its content, and its time in the gates since it was measured.
  const oldest = old.entries.map((one) => one.measured).sort()[0]
  const drift = main === null || old.entries.length === 0 ? new Map() : driftOf({ entries: old.entries, gates: gatesSince(readOrNull(path.join(main, 'data', 'landings.jsonl')), readOrNull, oldest) })
  const hashNow = (file) => {
    try {
      return contentHash(readFileSync(file))
    } catch {
      return null
    }
  }
  const holds = (one) => staleOf(one.file, one, hashNow, drift) === null
  const { entries, notPooled, lines } = listAfter({ old: old.entries, oldNotPooled: old.notPooled, measured, today: today(), at: new Date().toISOString(), strict: strict.map((row) => row.file), exists: (file) => readOrNull(file) !== null, holds })
  for (const line of lines) console.log(line)
  const fault = [...entries.map(entryFault), ...notPooled.map(notPooledFault)].find((one) => one !== null)
  if (fault !== undefined || entries.length > MOST_LISTED || notPooled.length > MOST_LISTED) {
    console.error(`the new list would not pass its guard (${fault ?? `${entries.length} files and ${notPooled.length} not pooled, over ${MOST_LISTED}`}): nothing written`)
    return 1
  }
  writeWhole(where.list, `${JSON.stringify({ entries, notPooled }, null, 2)}\n`)
  console.log(`${where.list}: ${entries.length} files, ${notPooled.length} measured but not pooled`)
  return 0
}

if (ranDirectly(import.meta)) process.exitCode = await main(process.argv.slice(2))
