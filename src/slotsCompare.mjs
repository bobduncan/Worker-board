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
    const key = finite(one.runs) ? (one.runs >= 3 ? '3+' : String(one.runs)) : 'unknown'
    runsAtOnce[key] = (runsAtOnce[key] ?? 0) + 1
  }
  const worst = [...counted].filter(one => finite(one.p99)).sort((a, b) => b.p99 - a.p99).slice(0, 3)
  return {
    lines: sorted.length,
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
  const others = all.filter(one => one !== run && !(gate && one.cwd === run.cwd)).map(spanOf).filter(one => one.end > one.start && one.end > mine.start && one.start < mine.end)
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
  // The log keeps whole seconds (waitedS, ranS) beside a millisecond `at`: an overlap under a second is rounding, no overlap.
  if (ms < 1000) return { most: 0, ms: 0 }
  return { most, ms }
}

/**
 * The queue's part of a period: every run that ENDED in it (its `at`, when it came, in the period), each with its overlap; waits and
 * run times (median, 75%, max) for ordinary runs and for gates apart; the share of all run time with 1, 2 or 3+ runs at once; the
 * labels and folders with their run times (for the ones that occur in several periods); gave-way records; the gate overlaps (faults).
 * `tooLittle` under TOO_LITTLE_OVERLAPS runs that overlapped another. The last runs can be missing: a run is logged when it ends.
 */
export function runsPart(runs) {
  const rows = runs.map(run => ({ ...run, gate: GATE_FOLDER.test(String(run.cwd ?? '')), ...overlapOf(run, runs) }))
  const ordinary = rows.filter(one => !one.gate)
  const gates = rows.filter(one => one.gate)
  const overlapping = rows.filter(one => one.most > 0)
  let total = 0
  const atOnce = { 1: 0, 2: 0, '3+': 0 }
  for (const one of rows) {
    const span = spanOf(one)
    const own = Math.max(0, span.end - span.start)
    total += own
    const others = one.ms
    atOnce['1'] += own - others
    if (one.most >= 2) atOnce['3+'] += others
    else if (one.most === 1) atOnce['2'] += others
  }
  const share = key => (total === 0 ? null : Math.round((100 * atOnce[key]) / total))
  const byKey = keyOf => {
    const groups = new Map()
    for (const one of rows) {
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
    waitOrdinary: quantiles(ordinary.map(one => one.waitedS)),
    runOrdinary: quantiles(ordinary.map(one => one.ranS)),
    waitGate: quantiles(gates.map(one => one.waitedS)),
    runGate: quantiles(gates.map(one => one.ranS)),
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
 * The go-lives of a period (data/landings.jsonl lines by `at`): how many, landed and refused (by kind), and per check the file that failed
 * first in its gate log (`readLog(path)` gives the text, or null: "log missing").
 */
export function landingsPart(lines, readLog = () => null) {
  const checks = lines.map(one => {
    // A line without a gate log (refused before the gate: slot-busy, a merge) names no file; a named log that cannot be read is "log missing".
    const text = typeof one.gateLog === 'string' && one.gateLog !== '' ? readLog(one.gateLog) : undefined
    const failed = typeof text === 'string' ? failingFiles(text) : []
    // A line of before P3 has no `kind`: it is said so, never guessed from its words.
    return { at: one.at, branch: one.branch, result: one.result, kind: one.kind ?? (one.result === 'refused' ? 'no kind (old line)' : null), why: one.why ?? null, failedFirst: failed[0] ?? (text === null ? 'log missing' : null) }
  })
  const kinds = {}
  for (const one of checks.filter(one => one.result === 'refused')) kinds[one.kind ?? 'unknown'] = (kinds[one.kind ?? 'unknown'] ?? 0) + 1
  return { checks: checks.length, landed: checks.filter(one => one.result === 'landed').length, refused: checks.filter(one => one.result === 'refused').length, refusedKinds: kinds, failedFirst: checks.filter(one => one.failedFirst !== null && one.failedFirst !== 'log missing').map(one => ({ at: one.at, branch: one.branch, file: one.failedFirst })), logsMissing: checks.filter(one => one.failedFirst === 'log missing').length }
}

/** What a queue tool's source allows: its DEFAULT_SLOTS, and whether it reads the slots from the board's mode file (test-slots). */
export function slotsAllowedBy(source) {
  const text = String(source ?? '')
  const fixed = /export const DEFAULT_SLOTS = (\d+)/.exec(text)
  const modeFile = /mode\.json/.test(text) && /\bslots\b/.test(text) && /testSlots/.test(text)
  return { default: fixed === null ? null : Number(fixed[1]), modeFile }
}

/** The worktrees whose queue tool allows more than one slot: `{ dir, default, modeFile }` for each (`readTool(dir)`: the tool's text, or null). */
export function worktreesAllowingMore(dirs, readTool) {
  return dirs.map(dir => ({ dir, ...slotsAllowedBy(readTool(dir)) })).filter(one => (one.default !== null && one.default > 1) || one.modeFile)
}

/** One period's whole measurement from the three texts. */
export function periodReport(period, { lagText = '', runsText = '', landingsText = '', readLog = () => null } = {}) {
  return {
    period,
    lag: lagPart(rowsOf(lagText, period)),
    runs: runsPart(rowsOf(runsText, period)),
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
    row('gate wait s', reports.map(one => q(one.runs.waitGate))),
    row('gate run s', reports.map(one => q(one.runs.runGate))),
    row('gave way / stopped / old lines', reports.map(one => `${one.runs.gaveWay} / ${one.runs.stopped} / ${one.runs.withoutSlots}`)),
    row('gate overlaps (faults)', reports.map(one => one.runs.gateFaults.length === 0 ? 'none' : one.runs.gateFaults.map(f => `${f.at.slice(11, 16)} ${f.most} run(s) ${Math.round(f.ms / 1000)} s`).join('; '))),
    row('go-live checks (landed / refused)', reports.map(one => `${one.landings.checks} (${one.landings.landed} / ${one.landings.refused}) ${Object.entries(one.landings.refusedKinds).map(([k, v]) => `${k} ${v}`).join(', ')}`)),
    row('failed first', reports.map(one => one.landings.failedFirst.map(f => `${f.branch}: ${f.file}`).join('; ') || (one.landings.logsMissing > 0 ? `- (${one.landings.logsMissing} log(s) missing)` : '-'))),
  ]
  const shared = sharedKeys(reports)
  if (shared.length > 0) {
    lines.push('', 'run time (s) of labels in every period, median / 75% / max (n):')
    for (const key of shared) lines.push(row(`  ${key}`.slice(0, 34), reports.map(one => q(one.runs.byLabel.find(l => l.key === key) ?? { n: 0 }))))
  }
  lines.push('', 'Notes: a run is logged when it ends, so the last runs of a period can be missing. Only Full minutes with work going on count for the lag.',
    'A go-live check must run alone: an overlap is a fault. No verdict here.')
  for (const one of reports) if (one.runs.overlapping === 0) lines.push(`${one.period.words ?? when(one.period.from)}: no run overlapped another, so this period says nothing about ${one.period.slots ?? 'more'} slots.`)
  lines.push('', worktrees.length === 0 ? 'No worktree\'s queue tool allows more than one slot.' : `Worktrees whose queue tool allows more than one slot: ${worktrees.map(one => `${one.dir} (${one.default === null ? 'mode file' : `default ${one.default}`}${one.modeFile ? ', reads the mode file' : ''})`).join('; ')}`)
  return lines.join('\n')
}

/** The run labels that occur in every period. */
export function sharedKeys(reports) {
  if (reports.length === 0) return []
  return reports[0].runs.byLabel.map(one => one.key).filter(key => reports.every(one => one.runs.byLabel.some(l => l.key === key)))
}
