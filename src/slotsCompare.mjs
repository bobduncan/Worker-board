// test-slots, the measurement (the plan .claude/plans/test-slots-plan.md, sections 6 and 10; chat 1's brief, 2026-11-30): is 2 (later 3)
// test runs at once worse than 1, for the person or for the tests? Pure functions over three files, read only, for tools/slots-compare.mjs:
// the lag recorder's data/perf/lag.jsonl (one line a minute: p99, lateMax, stallMax, person { avg, max }, runs, work, level, top), the
// queue's run log (`<lock>.runs.jsonl`: at, label, cwd, slots, waitedS, ranS, exit, stopped, gaveWay) and data/landings.jsonl with the
// go-live logs. Two or more periods (from, to, the slots set in each) are shown side by side: counts beside the numbers, medians with the
// 75% and the highest, and NO verdict. "Too little data" under TOO_LITTLE_FULL_MINUTES of Full minutes with work going on, or under
// TOO_LITTLE_OVERLAPS overlapping runs. The last runs of a period can be missing (a run is logged when it ends). A go-live check that
// overlapped another run is a fault. Needs no running board.
import { failingFiles } from './landing.mjs'
import { LISTING_GAP_MS, isSpike, linesOf } from './lag.mjs'

const MIN = 60_000
/** Under this many Full minutes with test work a period says too little about the lag. */
export const TOO_LITTLE_FULL_MINUTES = 120
/** Under this many runs that overlapped another, a period says too little about 2 slots. */
export const TOO_LITTLE_OVERLAPS = 10
/** A gap between two minute lines longer than this is the PC asleep (or the recorder off): no awake time (lag.mjs LISTING_GAP_MS). */
export const SLEEP_GAP_MS = LISTING_GAP_MS
/** An overlap shorter than this is the log's rounding (two whole-second times per run), never a real one. */
export const OVERLAP_ROUNDING_MS = 2000
/** A go-live check's run has the gate's folder (land.ps1's temporary worktree), whatever its label (test, rerun). */
export const GATE_FOLDER = /land-gate-[0-9a-f]+/i

const finite = value => Number.isFinite(value)
const round1 = value => Math.round(value * 10) / 10

/** The lines of a JSON-lines text (a torn or empty line is left out), with `at` in ms, from `from` to before `to`. */
export const rowsOf = (text, period) => linesOf(text, { from: period.from, to: period.to }).map(one => ({ ...one, atMs: Date.parse(one.at) }))

/** A period from its words: "from..to=slots" (ISO times or "YYYY-MM-DD HH:MM"), or `{ from, to, slots }` already. */
export function parsePeriod(words) {
  if (words !== null && typeof words === 'object') return { ...words, slots: finite(words.slots) ? words.slots : null }
  const [span, slots] = String(words).split('=')
  const [from, to] = span.split('..').map(one => Date.parse(one.trim().replace(' ', 'T')))
  if (!finite(from) || !finite(to) || to <= from) throw new Error(`a period is "from..to=slots", got "${words}"`)
  return { from, to, slots: /^\d+$/.test(String(slots ?? '').trim()) ? Number(slots) : null, words: span.trim() }
}

/** Median, 75% and the highest of numbers, with how many: `{ n, median, p75, max }` (nulls for none). */
export function quantiles(values) {
  const sorted = values.filter(finite).sort((a, b) => a - b)
  if (sorted.length === 0) return { n: 0, median: null, p75: null, max: null }
  // The value at the rank (the lower middle of an even count): a number that was measured, never a mean of two.
  const at = q => sorted[Math.floor(q * (sorted.length - 1))]
  return { n: sorted.length, median: at(0.5), p75: at(0.75), max: sorted[sorted.length - 1] }
}

/**
 * The lag recorder's part of a period: awake minutes (a gap over SLEEP_GAP_MS between lines is left out), the minutes in Full with work
 * going on (only those count for the numbers), p99 / lateMax / stallMax, the person's threads (avg, max) with and without work, spikes per
 * work hour with their busiest processes, how many runs went at once, the worst minutes' top processes. `tooLittle` under the threshold.
 */
export function lagPart(lines) {
  const sorted = [...lines].sort((a, b) => a.atMs - b.atMs)
  let awakeMs = 0
  for (let i = 1; i < sorted.length; i += 1) {
    const gap = sorted[i].atMs - sorted[i - 1].atMs
    if (gap <= SLEEP_GAP_MS) awakeMs += gap
  }
  const counted = sorted.filter(one => one.level === 'full' && one.work === true)
  const rest = sorted.filter(one => !(one.level === 'full' && one.work === true))
  const spikes = counted.filter(isSpike)
  const runsAtOnce = {}
  for (const one of counted) {
    const key = runsKey(one.runs)
    runsAtOnce[key] = (runsAtOnce[key] ?? 0) + 1
  }
  const worst = [...counted].filter(one => finite(one.p99)).sort((a, b) => b.p99 - a.p99).slice(0, 3)
  // Chat 1's main question: the same numbers for the minutes with 0, 1, 2 or 3+ runs going (the recorder's `runs` at the line's moment).
  const byRuns = {}
  for (const key of ['0', '1', '2', '3+']) {
    const mine = counted.filter(one => runsKey(one.runs) === key)
    if (mine.length === 0) continue
    byRuns[key] = { minutes: mine.length, p99: quantiles(mine.map(one => one.p99)), lateMax: quantiles(mine.map(one => one.lateMax)), personAvg: quantiles(mine.map(one => one.person?.avg)), personMax: quantiles(mine.map(one => one.person?.max)), spikes: mine.filter(isSpike).length }
  }
  return {
    lines: sorted.length,
    byRuns,
    awakeMinutes: Math.round(awakeMs / MIN),
    fullWorkMinutes: counted.length,
    tooLittle: counted.length < TOO_LITTLE_FULL_MINUTES,
    p99: quantiles(counted.map(one => one.p99)),
    lateMax: quantiles(counted.map(one => one.lateMax)),
    stallMax: quantiles(counted.map(one => one.stallMax)),
    personAvgWork: quantiles(counted.map(one => one.person?.avg)),
    personMaxWork: quantiles(counted.map(one => one.person?.max)),
    personAvgRest: quantiles(rest.map(one => one.person?.avg)),
    personMaxRest: quantiles(rest.map(one => one.person?.max)),
    spikes: spikes.length,
    spikesPerHour: counted.length === 0 ? null : round1((spikes.length * 60) / counted.length),
    spikeTops: [...new Set(spikes.map(one => one.top?.name).filter(Boolean))],
    runsAtOnce,
    worstMinutes: worst.map(one => ({ at: one.at, p99: one.p99, top: one.top?.name ?? null, runs: finite(one.runs) ? one.runs : null })),
  }
}

/** How many runs went at once as a key: '0', '1', '2', '3+', or 'unknown' for a line without the number. */
const runsKey = runs => (finite(runs) ? (runs >= 3 ? '3+' : String(Math.max(0, runs))) : 'unknown')

/** A run's span: it started at `at` plus its wait and ended its run time later. */
const spanOf = run => {
  const start = run.atMs + (finite(run.waitedS) ? run.waitedS : 0) * 1000
  return { start, end: start + (finite(run.ranS) ? run.ranS : 0) * 1000 }
}

/**
 * For one run among `all`: the most other runs that overlapped its own run time, and for how long (ms) at least one did.
 * A run that gave way (`gaveWay`, exit null) is a record of its own, as the log writes it.
 */
export function overlapOf(run, all) {
  const mine = spanOf(run)
  if (mine.end <= mine.start) return { most: 0, ms: 0 }
  // A record that never ran (it gave way, or was stopped before its turn: ranS 0) overlapped nothing. A gate's own reruns alone in its
  // folder follow its full run one after another: the same folder is the gate's own sequence, never an overlap (the seconds are rounded).
  const gate = GATE_FOLDER.test(String(run.cwd ?? ''))
  // The run itself is known by its record (the whole log is read beside the period's rows, so the same record is two objects).
  const same = one => one.at === run.at && one.label === run.label && one.cwd === run.cwd && one.waitedS === run.waitedS && one.ranS === run.ranS
  const others = all.filter(one => !same(one) && !(gate && one.cwd === run.cwd)).map(spanOf).filter(one => one.end > one.start && one.end > mine.start && one.start < mine.end)
  if (others.length === 0) return { most: 0, ms: 0 }
  const points = [...new Set([mine.start, mine.end, ...others.flatMap(one => [one.start, one.end])])].filter(t => t >= mine.start && t <= mine.end).sort((a, b) => a - b)
  let most = 0
  let ms = 0
  for (let i = 1; i < points.length; i += 1) {
    const mid = (points[i - 1] + points[i]) / 2
    const count = others.filter(one => one.start <= mid && mid < one.end).length
    if (count > most) most = count
    if (count > 0) ms += points[i] - points[i - 1]
  }
  // The log keeps whole seconds (waitedS, ranS) beside a millisecond `at`: a run's end can read up to a second late and the next's start
  // half a second early, so an overlap under OVERLAP_ROUNDING_MS is rounding, no overlap (the review's case: 1.4 s between a run and a gate).
  if (ms < OVERLAP_ROUNDING_MS) return { most: 0, ms: 0 }
  return { most, ms }
}

/**
 * The queue's part of a period: every run that STARTED in it (its join time `at` plus its wait: a run that queued before the period and
 * started in it is the period's, with its slots), each with its overlap; waits and run times (median, 75%, max) for ordinary runs and
 * for gates apart; the share of the run time with 1, 2 or 3+ runs at once (from all runs together, time asleep left out); the labels
 * with their run times (for the ones that occur in several periods); gave-way and stopped records; the gate overlaps (faults). The
 * run-time and failure rows count FINISHED runs only (they ran, have an exit code, were not stopped); gave way and stopped keep their
 * own row. The recorded `slots` of the runs are counted and compared with the number set for the period. `tooLittle` under
 * TOO_LITTLE_OVERLAPS runs that overlapped another. The last runs can be missing: a run is logged when it ends.
 */
export function runsPart(runs, all = runs, period = null, sleeps = []) {
  // Chat 1 (point 4): a run's overlap is read against every run of the log, so one that started before the period and still went counts.
  const rows = runs.map(run => ({ ...run, gate: GATE_FOLDER.test(String(run.cwd ?? '')), ...overlapOf(run, all) }))
  const ordinary = rows.filter(one => !one.gate)
  const gates = rows.filter(one => one.gate)
  const overlapping = rows.filter(one => one.most > 0)
  const failed = one => finite(one.exit) && one.exit !== 0
  // The review (2): a run that never ran (stopped before its turn, a give-way's record) is no run time and no failure: finished runs only.
  const finished = one => finite(one.ranS) && one.ranS > 0 && finite(one.exit) && (one.stopped === null || one.stopped === undefined || one.stopped === '')
  const done = ordinary.filter(finished)
  // Chat 1 (point 1, the main question): the runs that went beside another against those that went alone: run times and failures.
  const beside = done.filter(one => one.most > 0)
  const alone = done.filter(one => one.most === 0)
  const atOnce = atOnceOf(all, period ?? { from: -Infinity, to: Infinity }, sleeps)
  // The review (1): the slots the runs recorded, against the number set for the period.
  const slotsSeen = {}
  for (const one of rows) { const key = finite(one.slots) ? String(one.slots) : 'none'; slotsSeen[key] = (slotsSeen[key] ?? 0) + 1 }
  const slotsDiffer = finite(period?.slots) ? rows.filter(one => finite(one.slots) && one.slots !== period.slots).length : null
  const share = key => (atOnce.total === 0 ? null : Math.round((100 * atOnce[key]) / atOnce.total))
  const byKey = keyOf => {
    const groups = new Map()
    for (const one of done) {
      const key = keyOf(one)
      if (!groups.has(key)) groups.set(key, [])
      groups.get(key).push(one.ranS)
    }
    return [...groups].map(([key, times]) => ({ key, ...quantiles(times) }))
  }
  const folderOf = cwd => String(cwd ?? '').replace(/\\/g, '/').split('/').filter(Boolean).at(-1) ?? ''
  return {
    runs: rows.length,
    ordinary: rows.length - gates.length,
    gates: gates.length,
    overlapping: overlapping.length,
    tooLittle: overlapping.length < TOO_LITTLE_OVERLAPS,
    besideRun: quantiles(beside.map(one => one.ranS)),
    aloneRun: quantiles(alone.map(one => one.ranS)),
    besideFailed: { failed: beside.filter(failed).length, of: beside.length },
    aloneFailed: { failed: alone.filter(failed).length, of: alone.length },
    waitOrdinary: quantiles(ordinary.map(one => one.waitedS)),
    runOrdinary: quantiles(done.map(one => one.ranS)),
    slotsSeen,
    slotsDiffer,
    waitGate: quantiles(gates.map(one => one.waitedS)),
    runGate: quantiles(gates.filter(finished).map(one => one.ranS)),
    atOnce: { 1: share('1'), 2: share('2'), '3+': share('3+') },
    byLabel: byKey(one => String(one.label ?? '?')),
    byFolder: byKey(one => folderOf(one.cwd)),
    gaveWay: rows.filter(one => finite(one.gaveWay) && one.gaveWay > 0).length,
    stopped: rows.filter(one => one.stopped !== null && one.stopped !== undefined && one.stopped !== '').length,
    withoutSlots: rows.filter(one => !finite(one.slots)).length,
    gateFaults: gates.filter(one => one.most > 0).map(one => ({ at: one.at, cwd: one.cwd, most: one.most, ms: one.ms })),
    lastRunsMayBeMissing: true,
  }
}

/**
 * Chat 1 (point 4): the time with exactly 1, 2 or 3+ runs going, from ALL runs together (their spans clipped to the period, the timeline cut
 * at every start and end): `{ 1, 2, '3+', total }` in ms, `total` the time with at least one run. A run that never ran has no span.
 */
export function atOnceOf(all, period, sleeps = []) {
  const clipped = all.map(spanOf).map(one => ({ start: Math.max(one.start, period.from), end: Math.min(one.end, period.to) })).filter(one => one.end > one.start)
  // The review (4): time asleep (a gap between the recorder's lines, `sleeps`) is no run time: each span is cut around the gaps.
  const spans = clipped.flatMap(one => withoutSleeps(one, sleeps))
  const points = [...new Set(spans.flatMap(one => [one.start, one.end]))].sort((a, b) => a - b)
  const atOnce = { 1: 0, 2: 0, '3+': 0, total: 0 }
  for (let i = 1; i < points.length; i += 1) {
    const mid = (points[i - 1] + points[i]) / 2
    const count = spans.filter(one => one.start <= mid && mid < one.end).length
    if (count === 0) continue
    const ms = points[i] - points[i - 1]
    atOnce[count >= 3 ? '3+' : String(count)] += ms
    atOnce.total += ms
  }
  return atOnce
}

/** The pieces of a span outside the sleeps (`{ start, end }` each). */
export function withoutSleeps(span, sleeps) {
  let pieces = [span]
  for (const sleep of sleeps) pieces = pieces.flatMap(one => (sleep.end <= one.start || sleep.start >= one.end ? [one] : [{ start: one.start, end: sleep.start }, { start: sleep.end, end: one.end }].filter(piece => piece.end > piece.start)))
  return pieces
}

/** The sleeps the recorder's lines show: every gap over SLEEP_GAP_MS between two lines, `{ start, end }`; the longest first in `longest`. */
export function sleepsOf(lines) {
  const sorted = [...lines].sort((a, b) => a.atMs - b.atMs)
  const sleeps = []
  for (let i = 1; i < sorted.length; i += 1) if (sorted[i].atMs - sorted[i - 1].atMs > SLEEP_GAP_MS) sleeps.push({ start: sorted[i - 1].atMs, end: sorted[i].atMs })
  return sleeps
}

/**
 * The go-lives of a period (data/landings.jsonl lines by `at`): how many, landed and refused (by kind), and per check the file that failed
 * first in its gate log (`readLog(path)` gives the text, or null: "log missing") and how many files failed first (the gate's reruns alone,
 * one per failing file; else the files its output names).
 */
export function landingsPart(lines, readLog = () => null) {
  const checks = lines.map(one => {
    // A line without a gate log (refused before the gate: slot-busy, a merge) names no file; a named log that cannot be read is "log missing".
    const text = typeof one.gateLog === 'string' && one.gateLog !== '' ? readLog(one.gateLog) : undefined
    const failed = typeof text === 'string' ? failingFiles(text) : []
    const reruns = typeof text === 'string' ? (text.match(/^===== rerun alone: /gm) ?? []).length : 0
    // A line of before P3 has no `kind`: it is said so, never guessed from its words.
    return { at: one.at, branch: one.branch, result: one.result, kind: one.kind ?? (one.result === 'refused' ? 'no kind (old line)' : null), why: one.why ?? null, failedFirst: failed[0] ?? (text === null ? 'log missing' : null), failedCount: Math.max(reruns, new Set(failed).size) }
  })
  const kinds = {}
  for (const one of checks.filter(one => one.result === 'refused')) kinds[one.kind ?? 'unknown'] = (kinds[one.kind ?? 'unknown'] ?? 0) + 1
  return { checks: checks.length, landed: checks.filter(one => one.result === 'landed').length, refused: checks.filter(one => one.result === 'refused').length, refusedKinds: kinds, failedFirst: checks.filter(one => one.failedFirst !== null && one.failedFirst !== 'log missing').map(one => ({ at: one.at, branch: one.branch, file: one.failedFirst, count: one.failedCount })), logsMissing: checks.filter(one => one.failedFirst === 'log missing').length }
}

/** What a queue tool's source allows: its DEFAULT_SLOTS, and whether it reads the slots from the board's mode file (test-slots). */
export function slotsAllowedBy(source) {
  const text = String(source ?? '')
  const fixed = /export const DEFAULT_SLOTS = (\d+)/.exec(text)
  const modeFile = /mode\.json/.test(text) && /\bslots\b/.test(text) && /testSlots/.test(text)
  return { default: fixed === null ? null : Number(fixed[1]), modeFile }
}

/**
 * The worktrees (of both repositories) whose queue tool allows more than one slot BY ITSELF (a DEFAULT_SLOTS above 1): `{ dir, default,
 * modeFile }` for each (`readTool(dir)`: the tool's text, or null). A copy with the new tool that only follows the board's mode file is
 * no fault (without a good mode file it allows 1); `followers` counts them.
 */
export function worktreesAllowingMore(dirs, readTool) {
  const read = dirs.map(dir => ({ dir, ...slotsAllowedBy(readTool(dir)) }))
  const more = read.filter(one => one.default !== null && one.default > 1)
  more.followers = read.filter(one => one.modeFile && !(one.default !== null && one.default > 1)).length
  return more
}

/** One period's whole measurement from the three texts. */
export function periodReport(period, { lagText = '', runsText = '', landingsText = '', readLog = () => null } = {}) {
  const lagLines = rowsOf(lagText, period)
  const allRuns = rowsOf(runsText, { from: -Infinity, to: Infinity })
  // The review (1): a run belongs to the period it STARTED in (`at` plus its wait), not the one it joined the queue in.
  const started = allRuns.filter(one => { const start = spanOf(one).start; return start >= period.from && start < period.to })
  const sleeps = sleepsOf(lagLines)
  const runs = runsPart(started, allRuns, period, sleeps)
  runs.sleepsKnown = lagLines.length > 0
  runs.longestRunS = quantiles(started.map(one => one.ranS)).max
  return {
    period,
    lag: lagPart(lagLines),
    runs,
    landings: landingsPart(rowsOf(landingsText, period), readLog),
  }
}

const q = one => (one.n === 0 ? '-' : `${one.median} / ${one.p75} / ${one.max} (n ${one.n})`)
const when = ms => new Date(ms).toISOString().slice(0, 16).replace('T', ' ')

/** The report as text: the periods side by side, counts beside the numbers, no verdict. */
export function reportText(reports, worktrees = []) {
  // The period as the person wrote it (its words), else in UTC.
  const head = reports.map(one => `${one.period.words ?? `${when(one.period.from)}..${when(one.period.to)}`} = ${one.period.slots ?? '?'} slot(s)`)
  const row = (name, values) => `${name.padEnd(34)} | ${values.map(value => String(value).padEnd(38)).join(' | ')}`
  const lines = [
    row('period', head),
    row('awake minutes (gaps > 3 min out)', reports.map(one => one.lag.awakeMinutes)),
    row('Full minutes with work (lag lines)', reports.map(one => `${one.lag.fullWorkMinutes}${one.lag.tooLittle ? ' (too little data)' : ''}`)),
    row('runs at once in those minutes', reports.map(one => Object.entries(one.lag.runsAtOnce).map(([k, v]) => `${k}: ${v}`).join(', ') || '-')),
    row('p99 ms median / 75% / max', reports.map(one => q(one.lag.p99))),
    row('late max ms', reports.map(one => q(one.lag.lateMax))),
    row('stall max ms', reports.map(one => q(one.lag.stallMax))),
    row("person's threads avg, with work", reports.map(one => q(one.lag.personAvgWork))),
    row("person's threads max, with work", reports.map(one => q(one.lag.personMaxWork))),
    row("person's threads avg, without", reports.map(one => q(one.lag.personAvgRest))),
    row('spikes (per work hour)', reports.map(one => `${one.lag.spikes} (${one.lag.spikesPerHour ?? '-'}/h) ${one.lag.spikeTops.join(', ')}`)),
    row('worst minutes: p99, top, runs', reports.map(one => one.lag.worstMinutes.map(w => `${w.at.slice(11, 16)} ${w.p99} ${w.top ?? '?'} r${w.runs ?? '?'}`).join('; ') || '-')),
    row('runs logged (ordinary / gates)', reports.map(one => `${one.runs.runs} (${one.runs.ordinary} / ${one.runs.gates})`)),
    row('runs that overlapped another', reports.map(one => `${one.runs.overlapping}${one.runs.tooLittle ? ' (too little data)' : ''}`)),
    row('run time share: 1 / 2 / 3+ at once', reports.map(one => `${one.runs.atOnce['1'] ?? '-'}% / ${one.runs.atOnce['2'] ?? '-'}% / ${one.runs.atOnce['3+'] ?? '-'}%`)),
    row('ordinary wait s median / 75% / max', reports.map(one => q(one.runs.waitOrdinary))),
    row('ordinary run s', reports.map(one => q(one.runs.runOrdinary))),
    row('  run s, beside another', reports.map(one => q(one.runs.besideRun))),
    row('  run s, alone', reports.map(one => q(one.runs.aloneRun))),
    row('  failed, beside / alone', reports.map(one => `${one.runs.besideFailed.failed} of ${one.runs.besideFailed.of} / ${one.runs.aloneFailed.failed} of ${one.runs.aloneFailed.of}`)),
    row('gate wait s', reports.map(one => q(one.runs.waitGate))),
    row('gate run s', reports.map(one => q(one.runs.runGate))),
    row('gave way / stopped / old lines', reports.map(one => `${one.runs.gaveWay} / ${one.runs.stopped} / ${one.runs.withoutSlots}`)),
    row('slots the runs recorded', reports.map(one => `${Object.entries(one.runs.slotsSeen).map(([k, v]) => `${k}: ${v}`).join(', ') || '-'}${one.runs.slotsDiffer ? ` (${one.runs.slotsDiffer} run(s) differ from the ${one.period.slots} set)` : ''}`)),
    row('gate overlaps (faults)', reports.map(one => one.runs.gateFaults.length === 0 ? 'none' : one.runs.gateFaults.map(f => `${f.at.slice(11, 16)} ${f.most} run(s) ${Math.round(f.ms / 1000)} s`).join('; '))),
    row('go-live checks (landed / refused)', reports.map(one => `${one.landings.checks} (${one.landings.landed} / ${one.landings.refused}) ${Object.entries(one.landings.refusedKinds).map(([k, v]) => `${k} ${v}`).join(', ')}`)),
    row('failed first (files)', reports.map(one => one.landings.failedFirst.map(f => `${f.branch}: ${f.file} (${f.count})`).join('; ') || (one.landings.logsMissing > 0 ? `- (${one.landings.logsMissing} log(s) missing)` : '-'))),
  ]
  const runsKeys = ['0', '1', '2', '3+'].filter(key => reports.some(one => one.lag.byRuns[key] !== undefined))
  if (runsKeys.length > 0) {
    lines.push('', 'lag minutes by runs going at once (minutes; p99 median / 75% / max; person avg; person max; spikes):')
    for (const key of runsKeys) lines.push(row(`  ${key} run(s)`, reports.map(one => { const b = one.lag.byRuns[key]; return b === undefined ? '-' : `${b.minutes} min; ${q(b.p99)}; ${q(b.personAvg)}; ${q(b.personMax)}; ${b.spikes}` })))
  }
  const shared = sharedKeys(reports)
  if (shared.length > 0) {
    lines.push('', 'run time (s) of labels in every period, median / 75% / max (n):')
    for (const key of shared) lines.push(row(`  ${key}`.slice(0, 34), reports.map(one => q(one.runs.byLabel.find(l => l.key === key) ?? { n: 0 }))))
  }
  lines.push('', 'Notes: a run is logged when it ends, so the last runs of a period can be missing. Only Full minutes with work going on count for the lag.',
    'A go-live check must run alone: an overlap is a fault. No verdict here.')
  for (const one of reports) if (one.runs.overlapping === 0) lines.push(`${one.period.words ?? when(one.period.from)}: no run overlapped another, so this period says nothing about ${one.period.slots ?? 'more'} slots.`)
  for (const one of reports) if (one.runs.sleepsKnown === false && one.runs.runs > 0) lines.push(`${one.period.words ?? when(one.period.from)}: no lag lines, so time asleep is included in the run times and the share (the longest run: ${one.runs.longestRunS ?? '-'} s).`)
  lines.push('A run belongs to the period it started in (its join time plus its wait); the run-time and failure rows count finished runs only.')
  const followers = finite(worktrees.followers) && worktrees.followers > 0 ? ` ${worktrees.followers} cop${worktrees.followers === 1 ? 'y' : 'ies'} follow the board's mode file (no fault: without a good one they allow 1).` : ''
  lines.push('', (worktrees.length === 0 ? 'No worktree\'s queue tool allows more than one slot by itself.' : `Worktrees whose queue tool allows more than one slot by itself: ${worktrees.map(one => `${one.dir} (default ${one.default})`).join('; ')}.`) + followers)
  return lines.join('\n')
}

/** The run labels that occur in every period. */
export function sharedKeys(reports) {
  if (reports.length === 0) return []
  return reports[0].runs.byLabel.map(one => one.key).filter(key => reports.every(one => one.runs.byLabel.some(l => l.key === key)))
}
