// test-slots, the measurement: tools/slots-compare.mjs over made-up files (an empty or torn last line, a period with no data, a PC sleep in
// a period, an old run-log line without the new fields). No time limits: every function is pure over texts.
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { GATE_FOLDER, OVERLAP_ROUNDING_MS, TOO_LITTLE_FULL_MINUTES, TOO_LITTLE_OVERLAPS, atOnceOf, sleepsOf, withoutSleeps, lagPart, landingsPart, overlapOf, parsePeriod, periodReport, quantiles, reportText, rowsOf, runsPart, sharedKeys, slotsAllowedBy, worktreesAllowingMore } from '../src/slotsCompare.mjs'
import { main, repoDirs } from '../tools/slots-compare.mjs'

const T0 = Date.parse('2026-11-30T08:00:00.000Z')
const MIN = 60_000
const at = ms => new Date(T0 + ms).toISOString()
const PERIOD = { from: T0, to: T0 + 12 * 60 * MIN, slots: 1 }
const jsonl = rows => rows.map(one => (typeof one === 'string' ? one : JSON.stringify(one))).join('\n')

/** A minute's lag line in Full with work, a quiet probe unless said otherwise. */
const lagLine = (minute, more = {}) => ({ at: at(minute * MIN), level: 'full', p99: 12, lateMax: 20, stallMax: 2, cpu: 40, person: { avg: 10, max: 30 }, runs: 1, work: true, top: { name: 'node.exe' }, ...more })

test('periods: "from..to=slots" words, or an object; the rows of a text in the period only; a torn or empty line is left out', () => {
  const period = parsePeriod('2026-11-30T08:00Z..2026-11-30T20:00Z=2')
  assert.deepEqual([period.from, period.to, period.slots, period.words], [T0, T0 + 12 * 60 * MIN, 2, '2026-11-30T08:00Z..2026-11-30T20:00Z'])
  assert.equal(parsePeriod('2026-11-30 08:00..2026-11-30 20:00').slots, null)
  assert.throws(() => parsePeriod('2026-11-30T20:00..2026-11-30T08:00=1'), /from\.\.to=slots/)
  const text = `${jsonl([lagLine(1), lagLine(13 * 60), lagLine(2)])}\n{"at":"2026-11-30T08:03:00.000Z","p99":1\n\n`
  assert.deepEqual(rowsOf(text, PERIOD).map(one => one.at), [at(MIN), at(2 * MIN)], 'the one after the period and the torn last line are out')
  assert.deepEqual(rowsOf('', PERIOD), [])
  assert.deepEqual(quantiles([5, 1, 3, 9]), { n: 4, median: 3, p75: 5, max: 9 })
  assert.deepEqual(quantiles([]), { n: 0, median: null, p75: null, max: null })
})

test('the lag part: only Full minutes with work count; a gap over 3 minutes (the PC asleep) adds no awake time; too little under 2 hours', () => {
  const lines = [
    ...Array.from({ length: 130 }, (_, i) => lagLine(i)),                      // 130 minutes awake, in Full with work
    lagLine(131, { level: 'low', work: true, p99: 90 }),                         // Low: not counted
    lagLine(132, { work: false, person: { avg: 2, max: 5 } }),                   // Full, no work: the person's rest numbers only
    lagLine(300, { lateMax: 55, stallMax: 1, top: { name: 'MsMpEng.exe' } }),    // after a sleep of 168 minutes: a spike, no awake time for the gap
    lagLine(301, { runs: 2 }), lagLine(302, { runs: 3 }),
  ]
  const part = lagPart(rowsOf(jsonl(lines), { from: T0, to: T0 + 400 * MIN }))
  assert.equal(part.awakeMinutes, 132 + 2, 'the gap of 168 minutes is left out')
  assert.equal(part.fullWorkMinutes, 133)
  assert.equal(part.tooLittle, false)
  assert.deepEqual([part.p99.n, part.p99.median, part.p99.max], [133, 12, 12], 'the Low minute\'s 90 is not in it')
  assert.deepEqual([part.spikes, part.spikesPerHour, part.spikeTops], [1, 0.5, ['MsMpEng.exe']])
  assert.deepEqual(part.runsAtOnce, { 1: 131, 2: 1, '3+': 1 })
  // Point 1: the same numbers per runs going at once; a minute with no run going (other work) is '0'.
  assert.deepEqual(Object.keys(part.byRuns), ['1', '2', '3+'])
  assert.deepEqual([part.byRuns['1'].minutes, part.byRuns['1'].p99.n, part.byRuns['1'].spikes, part.byRuns['2'].minutes, part.byRuns['3+'].personMax.max], [131, 131, 1, 1, 30])
  const idle = lagPart(rowsOf(jsonl([lagLine(1, { runs: 0, p99: 3 }), lagLine(2, { runs: 1, p99: 9 })]), PERIOD))
  assert.deepEqual([idle.byRuns['0'].p99.max, idle.byRuns['1'].p99.max], [3, 9])
  assert.deepEqual([part.personAvgRest.n, part.personAvgRest.max], [2, 10], 'the Low and the no-work minute')
  assert.equal(part.worstMinutes[0].p99, 12)
  // Under two hours of Full minutes with work: too little data.
  const little = lagPart(rowsOf(jsonl(Array.from({ length: TOO_LITTLE_FULL_MINUTES - 1 }, (_, i) => lagLine(i))), PERIOD))
  assert.deepEqual([little.fullWorkMinutes, little.tooLittle], [TOO_LITTLE_FULL_MINUTES - 1, true])
  assert.deepEqual([lagPart([]).tooLittle, lagPart([]).awakeMinutes, lagPart([]).spikesPerHour], [true, 0, null], 'a period with no data')
})

/** A run-log record: came at `minute`, waited `waitedS`, ran `ranS`. */
const run = (minute, more = {}) => ({ at: at(minute * MIN), label: 'test', cwd: 'C:/x/worker-board-b1', first: false, slots: 1, waitedS: 0, ranS: 600, exit: 0, fence: 'full', stopped: null, ...more })

test('the runs part: overlaps (the most runs at once and for how long), ordinary runs and gates apart, a gate overlapped is a fault, old lines count, too little under 10 overlaps', () => {
  const runs = [
    run(0),                                                   // 08:00-08:10 alone
    run(20, { ranS: 600 }), run(22, { ranS: 300, label: 'mutant' }), // 08:20-08:30 and 08:22-08:27: overlap 5 min
    run(40, { waitedS: 120, ranS: 600 }), run(41, { ranS: 60 }), run(43, { ranS: 60 }), // 08:42-08:52 with two short ones inside
    run(60, { cwd: 'C:/Users/x/Temp/land-gate-ab12cd34', label: 'test', ranS: 900 }), run(65, { ranS: 120, label: 'b7-k1' }), // a gate overlapped: a fault
    '{"at":"2026-11-30T09:30:00.000Z","label":"old","cwd":"C:/x/wt","waitedS":5,"ranS":100,"exit":0}', // an old line without slots or fence
    run(100, { exit: null, stopped: 'gave way to a gate', gaveWay: 1, ranS: 30 }),
    run(61, { cwd: 'C:/Users/x/Temp/land-gate-ab12cd34', label: 'rerun', waitedS: 830, ranS: 60 }), // the gate's own rerun in its folder (10 s over the full run's end: rounded seconds): its sequence, no overlap
    run(62, { exit: null, stopped: 'before its turn', ranS: 0, waitedS: 0 }), // never ran: overlaps nothing, inside the gate's time
    `{"at":"${at(110 * MIN)}","label":"torn"`,
  ]
  const rows = rowsOf(jsonl(runs), PERIOD)
  assert.equal(rows.length, 12, 'the torn line is out, the old line in')
  const part = runsPart(rows)
  assert.deepEqual([part.runs, part.ordinary, part.gates, part.overlapping], [12, 10, 2, 6], 'the run of 08:41-08:42 ends as the 08:42 one starts: no overlap; the gate rerun and the run that never ran overlap nothing')
  assert.equal(part.tooLittle, true, 'six overlapping runs are under ten')
  assert.deepEqual(overlapOf(rows[1], rows), { most: 1, ms: 5 * MIN })
  assert.deepEqual(overlapOf(rows[3], rows), { most: 1, ms: 1 * MIN }, 'the run from 08:42: one short run inside it (08:43-08:44); the one of 08:41-08:42 ended as it started')
  assert.deepEqual(overlapOf(rows[0], rows), { most: 0, ms: 0 })
  // Whole seconds beside a millisecond `at`: an overlap under a second is rounding, no overlap.
  const brush = [run(0, { ranS: 600 }), { ...run(0, { ranS: 60 }), at: new Date(T0 + 10 * MIN - 400).toISOString() }]
  const brushed = brush.map(one => ({ ...one, atMs: Date.parse(one.at) }))
  assert.deepEqual(overlapOf(brushed[0], brushed), { most: 0, ms: 0 })
  assert.deepEqual(overlapOf(brushed[1], brushed), { most: 0, ms: 0 })
  // The review's case: a run of 601 s ends, a go-live check begins 1.4 s before its recorded end (the end up to 1 s late, the start up to 0.5 s early).
  assert.equal(OVERLAP_ROUNDING_MS, 2000)
  const tight = [run(0, { ranS: 601 }), { ...run(0, { cwd: 'C:/Users/x/Temp/land-gate-0a0a0a0a', ranS: 900 }), at: new Date(T0 + 601_000 - 1400).toISOString() }].map(one => ({ ...one, atMs: Date.parse(one.at) }))
  assert.deepEqual(overlapOf(tight[1], tight), { most: 0, ms: 0 }, 'no false fault')
  assert.deepEqual(runsPart(tight).gateFaults, [])
  const real = [run(0, { ranS: 601 }), { ...run(0, { cwd: 'C:/Users/x/Temp/land-gate-0a0a0a0a', ranS: 900 }), at: new Date(T0 + 601_000 - 2500).toISOString() }].map(one => ({ ...one, atMs: Date.parse(one.at) }))
  assert.deepEqual(overlapOf(real[1], real), { most: 1, ms: 2500 }, '2.5 s is a real overlap')
  assert.deepEqual(part.gateFaults.map(one => [one.most, one.ms]), [[1, 2 * MIN]], 'the b7-k1 run inside the gate is the one fault; the rerun in the gate folder is none')
  assert.equal(GATE_FOLDER.test('C:\\Users\\x\\AppData\\Local\\Temp\\land-gate-384158d8'), true)
  assert.deepEqual([part.runGate.n, part.runGate.median, part.waitOrdinary.max], [2, 60, 120])
  assert.deepEqual([part.gaveWay, part.stopped, part.withoutSlots], [1, 2, 1])
  assert.ok(Math.abs(part.atOnce['1'] + part.atOnce['2'] + part.atOnce['3+'] - 100) <= 1)
  // Point 1 (the main question): run times and failures of the runs that went beside another against those that went alone.
  assert.deepEqual([part.besideRun.n, part.aloneRun.n], [5, 3], 'finished runs only: the give-way and the run stopped before its turn are out (the review, 2)')
  assert.deepEqual([part.besideFailed, part.aloneFailed], [{ failed: 0, of: 5 }, { failed: 0, of: 3 }])
  const cut = runsPart(rowsOf(jsonl([run(0, { ranS: 600 }), run(30, { ranS: 600 }), run(60, { ranS: 0, exit: 130, stopped: 'before its turn (SIGINT)' }), run(70, { ranS: 20, exit: null, stopped: 'gave way to a gate', gaveWay: 1 })]), PERIOD))
  assert.deepEqual([cut.aloneRun.n, cut.aloneRun.median, cut.aloneFailed, cut.stopped, cut.gaveWay, cut.runOrdinary.n], [2, 600, { failed: 0, of: 2 }, 2, 1, 2])
  const failing = runsPart(rowsOf(jsonl([run(0, { ranS: 600, exit: 1 }), run(1, { ranS: 600, exit: 0 }), run(30, { ranS: 60, exit: 1 })]), PERIOD))
  assert.deepEqual([failing.besideFailed, failing.aloneFailed, failing.besideRun.median, failing.aloneRun.median], [{ failed: 1, of: 2 }, { failed: 1, of: 1 }, 600, 60])
  // Point 4: a run that started before the period and still went counts in the period's overlaps; the time share comes from all runs together.
  const before = [run(-5, { ranS: 900 }), run(2, { ranS: 60 })]
  const all = rowsOf(jsonl(before), { from: T0 - 60 * MIN, to: T0 + 60 * MIN })
  const inPeriod = rowsOf(jsonl(before), PERIOD)
  assert.equal(inPeriod.length, 1, 'the earlier run came before the period')
  assert.deepEqual(runsPart(inPeriod, all, PERIOD).overlapping, 1, 'the run of 08:02 is overlapped by the one of 07:55-08:10')
  assert.deepEqual(runsPart(inPeriod, inPeriod, PERIOD).overlapping, 0, 'without the whole log it would be missed')
  // The review (1): a run belongs to the period it STARTED in. Four runs queued at 09:30-09:45 and started 10:02-10:22 at 2 slots are the
  // 2-slot period's (from 10:00), with their slots counted against the number set.
  const queuedEarly = [run(90, { waitedS: 32 * 60, ranS: 1200, slots: 2 }), run(95, { waitedS: 29 * 60, ranS: 1200, slots: 2 }), run(100, { waitedS: 26 * 60, ranS: 1200, slots: 2 }), run(105, { waitedS: 37 * 60, ranS: 1200, slots: 1 })]
  const text = jsonl(queuedEarly)
  const first = periodReport({ from: T0, to: T0 + 120 * MIN, slots: 1 }, { runsText: text })
  const second = periodReport({ from: T0 + 120 * MIN, to: T0 + 240 * MIN, slots: 2 }, { runsText: text })
  assert.deepEqual([first.runs.runs, second.runs.runs, second.runs.overlapping], [0, 4, 4])
  assert.deepEqual(second.runs.slotsSeen, { 2: 3, 1: 1 })
  assert.equal(second.runs.slotsDiffer, 1, 'one run recorded 1 while 2 was set')
  assert.equal(periodReport({ from: T0 + 120 * MIN, to: T0 + 240 * MIN }, { runsText: text }).runs.slotsDiffer, null, 'no number set: nothing to differ from')
  assert.match(reportText([second]), /slots the runs recorded\s+\| 1: 1, 2: 3 \(1 run\(s\) differ from the 2 set\)/)
  assert.doesNotMatch(reportText([second]), /no run overlapped another/)
  const share = atOnceOf(all, PERIOD)
  assert.deepEqual([share['1'], share['2'], share.total], [9 * MIN, 1 * MIN, 10 * MIN], 'the earlier run clipped to the period: 10 min, 1 of them beside the other')
  // The review (4): time asleep is no run time. One run over an 8-hour sleep (its wall time 8 h 10 min) beside two 30-minute runs at once:
  // without the sleep the share is about 25% / 75%, not 94% / 6%.
  const asleep = [run(0, { ranS: 8 * 3600 + 600 }), run(5, { ranS: 1800 }), run(5, { ranS: 1800, label: 'two' })]
  const lagRows = rowsOf(jsonl([lagLine(0), lagLine(1), lagLine(2), lagLine(3), lagLine(4), lagLine(5), lagLine(6), lagLine(7), lagLine(8), lagLine(9), lagLine(10), lagLine(490), lagLine(491)]), { from: T0, to: T0 + 600 * MIN })
  const sleeps = sleepsOf(lagRows)
  assert.deepEqual(sleeps, [{ start: T0 + 10 * MIN, end: T0 + 490 * MIN }])
  assert.deepEqual(withoutSleeps({ start: T0, end: T0 + 500 * MIN }, sleeps), [{ start: T0, end: T0 + 10 * MIN }, { start: T0 + 490 * MIN, end: T0 + 500 * MIN }])
  const wide = { from: T0, to: T0 + 600 * MIN }
  const withSleep = atOnceOf(rowsOf(jsonl(asleep), wide), wide)
  const awake = atOnceOf(rowsOf(jsonl(asleep), wide), wide, sleeps)
  assert.ok(Math.round((100 * withSleep['1']) / withSleep.total) >= 90, JSON.stringify(withSleep))
  assert.deepEqual([awake['1'], awake['2'], awake['3+'], awake.total], [5 * MIN, 0, 5 * MIN, 10 * MIN], 'awake: 10 min of run time (the long run cut at the sleep), 5 of them with three runs')
  // Through the report: the recorder's gap is read as the sleep, so the share is the awake one (50% one run, 50% three).
  const slept = periodReport(wide, { runsText: jsonl(asleep), lagText: jsonl([lagLine(0), lagLine(1), lagLine(2), lagLine(3), lagLine(4), lagLine(5), lagLine(6), lagLine(7), lagLine(8), lagLine(9), lagLine(10), lagLine(490), lagLine(491)]) })
  assert.deepEqual(slept.runs.atOnce, { 1: 50, 2: 0, '3+': 50 })
  const quietReport = periodReport({ from: T0, to: T0 + 600 * MIN, slots: 1 }, { runsText: jsonl(asleep) })
  assert.deepEqual([quietReport.runs.sleepsKnown, quietReport.runs.longestRunS], [false, 8 * 3600 + 600])
  assert.match(reportText([quietReport]), /no lag lines, so time asleep is included in the run times and the share \(the longest run: 29400 s\)\./)
  assert.doesNotMatch(reportText([periodReport({ from: T0, to: T0 + 600 * MIN, slots: 1 }, { runsText: jsonl(asleep), lagText: jsonl([lagLine(0), lagLine(1)]) })]), /time asleep is included/)
  // Three runs at once: their shared time is the 3+ share.
  const three = runsPart(rowsOf(jsonl([run(0, { ranS: 600 }), run(1, { ranS: 600 }), run(2, { ranS: 600 })]), PERIOD))
  assert.ok(three.atOnce['3+'] > 0 && Math.abs(three.atOnce['3+'] + three.atOnce['2'] + three.atOnce['1'] - 100) <= 1, JSON.stringify(three.atOnce))
  assert.deepEqual([three.atOnce['1'], three.atOnce['2'], three.atOnce['3+']], [17, 17, 67], 'from all runs together: 8 of 12 minutes with three, 2 with two, 2 with one')
  assert.equal(three.overlapping, 3)
  assert.equal(part.lastRunsMayBeMissing, true)
  assert.deepEqual(part.byLabel.find(one => one.key === 'mutant'), { key: 'mutant', n: 1, median: 300, p75: 300, max: 300 })
  assert.equal(part.byLabel.some(one => one.key === 'torn' || one.key === 'old' && one.n === 0), false)
  // Ten overlapping runs: enough.
  const many = Array.from({ length: 10 }, (_, i) => run(200 + i, { ranS: 1200 }))
  assert.equal(runsPart(rowsOf(jsonl(many), PERIOD)).tooLittle, false)
  assert.equal(runsPart(rowsOf(jsonl(many), PERIOD)).overlapping, TOO_LITTLE_OVERLAPS)
  assert.deepEqual(runsPart([]).atOnce, { 1: null, 2: null, '3+': null }, 'a period with no runs')
})

test('the go-lives: how many, landed and refused by kind, the file that failed first from the gate log, a missing log said', () => {
  const lines = [
    { at: at(10 * MIN), branch: 'b1', result: 'landed', kind: 'landed', gateLog: 'C:/logs/1.log' },
    { at: at(20 * MIN), branch: 'b2', result: 'refused', kind: 'own-gate', why: 'the gate failed', gateLog: 'C:/logs/2.log' },
    { at: at(30 * MIN), branch: 'b3', result: 'refused', kind: 'slot-busy', why: 'Worker 1 lands b1' },
    { at: at(40 * MIN), branch: 'b4', result: 'refused', kind: 'pc-fault', why: 'the clock', gateLog: 'C:/logs/4.log' },
    { at: at(50 * MIN), branch: 'b5', result: 'refused', why: 'an old line, before P3' },
  ]
  const logs = { 'C:/logs/1.log': 'ok 1 - lamps\n', 'C:/logs/2.log': 'not ok 1 - lamps\n  location: \'C:/b/test/lamps.test.mjs:12:3\'\nnot ok 2\n  location: \'C:/b/test/posts.test.mjs:1:1\'\n===== rerun alone: test/lamps.test.mjs =====\n===== rerun alone: test/posts.test.mjs =====\n===== rerun alone: test/third.test.mjs =====\n' }
  const part = landingsPart(rowsOf(jsonl(lines), PERIOD), path => logs[path] ?? null)
  assert.deepEqual([part.checks, part.landed, part.refused, part.refusedKinds], [5, 1, 4, { 'own-gate': 1, 'slot-busy': 1, 'pc-fault': 1, 'no kind (old line)': 1 }])
  assert.deepEqual(part.failedFirst, [{ at: at(20 * MIN), branch: 'b2', file: 'C:/b/test/lamps.test.mjs', count: 3 }], 'point 3: the reruns alone count the files that failed first (three), the output names two')
  assert.equal(part.logsMissing, 1, 'b4 names a log that is not there')
  assert.deepEqual(landingsPart([]), { checks: 0, landed: 0, refused: 0, refusedKinds: {}, failedFirst: [], logsMissing: 0 })
})

test('the worktrees whose queue tool allows more than one slot BY ITSELF (a DEFAULT_SLOTS above 1); a copy that only follows the mode file is no fault, counted apart', () => {
  const one = 'export const DEFAULT_SLOTS = 1\nexport function slotsOf(env) { return 1 }'
  const two = 'export const DEFAULT_SLOTS = 2\n'
  const modeFile = 'export const DEFAULT_SLOTS = 1\n// the board\'s mode file (`<lock>.mode.json`) gives the slots: its `slots` (the settings testSlots and testSlotsAway)\nmode = JSON.parse(readFileSync(`${lockPath(env)}.mode.json`))'
  assert.deepEqual(slotsAllowedBy(one), { default: 1, modeFile: false })
  assert.deepEqual(slotsAllowedBy(two), { default: 2, modeFile: false })
  assert.deepEqual(slotsAllowedBy(modeFile), { default: 1, modeFile: true })
  assert.deepEqual(slotsAllowedBy(null), { default: null, modeFile: false })
  const tools = { 'C:/a': one, 'C:/b': two, 'C:/c': modeFile, 'C:/d': null }
  const more = worktreesAllowingMore(Object.keys(tools), dir => tools[dir])
  assert.deepEqual(more.map(one => one.dir), ['C:/b'])
  assert.equal(more.followers, 1, 'the copy that follows the mode file')
  // Point 2: the repositories whose copies are listed: this checkout, and the game's from config.json (none, or no config: the board's alone).
  assert.deepEqual(repoDirs('C:/made-up/none'), ['C:/made-up/none'])
})

test('the report: the periods side by side, counts beside the numbers, "too little data" where it applies, the notes, no verdict', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'slots-compare-'))
  try {
    const one = { from: T0, to: T0 + 12 * 60 * MIN, slots: 1, words: '2026-11-30T08:00Z..2026-11-30T20:00Z' }
    const two = { from: T0 + 24 * 60 * MIN, to: T0 + 36 * 60 * MIN, slots: 2, words: '2026-12-01T08:00Z..2026-12-01T20:00Z' }
    const lag = [...Array.from({ length: 125 }, (_, i) => lagLine(i)), ...Array.from({ length: 30 }, (_, i) => lagLine(24 * 60 + i, { runs: 2, p99: 25 }))]
    const runs = [run(0), run(15, { label: 'mutant', ranS: 100 }), ...Array.from({ length: 12 }, (_, i) => run(24 * 60 + i, { ranS: 1500, label: i % 2 ? 'mutant' : 'test' }))]
    const landings = [{ at: at(10 * MIN), branch: 'b1', result: 'landed', kind: 'landed' }, { at: at((24 * 60 + 10) * MIN), branch: 'b2', result: 'refused', kind: 'own-gate', why: 'x' }]
    await writeFile(join(dir, 'lag.jsonl'), `${jsonl(lag)}\n`)
    await writeFile(join(dir, 'runs.jsonl'), `${jsonl(runs)}\n`)
    await writeFile(join(dir, 'landings.jsonl'), `${jsonl(landings)}\n{"at":"2026-11-30T20:00:00.000Z","bra`)
    const texts = { lagText: `${jsonl(lag)}\n`, runsText: `${jsonl(runs)}\n`, landingsText: `${jsonl(landings)}\n` }
    const reports = [periodReport(one, texts), periodReport(two, texts)]
    const text = reportText(reports, [{ dir: 'C:/x/worker-board-slots', default: 2, modeFile: false }])
    assert.match(text, /^period\s+\| 2026-11-30T08:00Z\.\.2026-11-30T20:00Z = 1 slot\(s\)\s+\| 2026-12-01T08:00Z\.\.2026-12-01T20:00Z = 2 slot\(s\)/m)
    assert.match(text, /Full minutes with work \(lag lines\)\s+\| 125\s+\| 30 \(too little data\)/)
    assert.match(text, /runs that overlapped another\s+\| 0 \(too little data\)\s+\| 12/)
    assert.match(text, /go-live checks \(landed \/ refused\)\s+\| 1 \(1 \/ 0\)\s+\| 1 \(0 \/ 1\) own-gate 1/)
    assert.match(text, /a run is logged when it ends, so the last runs of a period can be missing/)
    assert.match(text, /A go-live check must run alone: an overlap is a fault\. No verdict here\./)
    assert.match(text, /2026-11-30T08:00Z\.\.2026-11-30T20:00Z: no run overlapped another, so this period says nothing about 1 slots\./)
    assert.match(text, /Worktrees whose queue tool allows more than one slot by itself: C:\/x\/worker-board-slots \(default 2\)\./)
    const withFollowers = Object.assign([{ dir: 'C:/x/worker-board-slots', default: 2, modeFile: false }], { followers: 2 })
    assert.match(reportText(reports, withFollowers), /2 copies follow the board's mode file \(no fault: without a good one they allow 1\)\./)
    assert.match(text, /lag minutes by runs going at once/)
    assert.match(text, /^ {2}1 run\(s\)\s+\| 125 min; 12 \/ 12 \/ 12 \(n 125\); 10 \/ 10 \/ 10 \(n 125\); 30 \/ 30 \/ 30 \(n 125\); 0\s+\| -/m)
    assert.match(text, /^ {2}2 run\(s\)\s+\| -\s+\| 30 min; 25 \/ 25 \/ 25 \(n 30\)/m)
    assert.match(text, /run s, beside another/)
    assert.match(text, /failed, beside \/ alone\s+\| 0 of 0 \/ 0 of 2\s+\| 0 of 12 \/ 0 of 0/)
    assert.doesNotMatch(text, /worse|better|verdict:/i)
    assert.deepEqual(sharedKeys(reports), ['test', 'mutant'])
    assert.match(text, /run time \(s\) of labels in every period/)
    // The tool itself over the files (no worktree scan), its text through `log`.
    const lines = []
    const code = main(['--period', '2026-11-30T08:00Z..2026-11-30T20:00Z=1', '--period', '2026-12-01T08:00Z..2026-12-01T20:00Z=2', '--lag', join(dir, 'lag.jsonl'), '--runs', join(dir, 'runs.jsonl'), '--landings', join(dir, 'landings.jsonl'), '--no-worktrees'], { here: dir, log: line => lines.push(line) })
    assert.equal(code, 0)
    assert.match(lines.join('\n'), /No worktree's queue tool allows more than one slot by itself\./)
    assert.match(lines.join('\n'), /Full minutes with work \(lag lines\)\s+\| 125/)
    assert.equal(main(['--period', 'x'], { here: dir, log: () => {} }), 2, 'one period is no comparison')
    const missing = []
    assert.equal(main(['--period', '2026-11-30T08:00Z..2026-11-30T20:00Z=1', '--period', '2026-12-01T08:00Z..2026-12-01T20:00Z=2', '--lag', join(dir, 'none.jsonl'), '--runs', join(dir, 'none2.jsonl'), '--landings', join(dir, 'none3.jsonl'), '--no-worktrees'], { here: dir, log: line => missing.push(line) }), 0)
    assert.match(missing.join('\n'), /lag: .*none\.jsonl \(missing or empty: the recorder is not live yet\)/)
    assert.match(missing.join('\n'), /Full minutes with work \(lag lines\)\s+\| 0 \(too little data\)\s+\| 0 \(too little data\)/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
