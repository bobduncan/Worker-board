// The sleep pool (src/sleepPool.mjs, tools/orderedRun.mjs mergedRuns, tools/test.mjs, tools/sleepBound.mjs; brief
// .claude/overview/briefs/sleep-pool.md): the plan of which listed files run in K slots of their own, the two pools merged into one run's
// stream, the gate's lines, and the measurement's own pieces. The real case runs the same made-up files in one pool and in two: the same
// tests, cases, whole-file failures, verdict and code.
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import { basename, join } from 'node:path'
import test from 'node:test'

import { gateVerdict } from '../src/landing.mjs'
import { BAND_SLACK, contentHash, entryFault, laneEnds, medianTimes, MOST_LISTED, sleepListOf, sleepPlan, sleepPlanHere, sleepSlots, slowdownLine } from '../src/sleepPool.mjs'
import { ownFailures, readRun } from '../src/testEvents.mjs'
import { fileThreads, gateRows, landedGates, listAfter, strictSet } from '../tools/sleepBound.mjs'
import { mergedRuns, optionsOf, poolEndsLine, SUMMARY_WORDS } from '../tools/orderedRun.mjs'
import { fileTimes, ORDERED_RUN, runTests, slotsOf } from '../tools/test.mjs'

// As test/orderedRun.test.mjs: these runs are judged on their own, never by the fence of the run around them.
for (const name of ['HEAVY_RUN_PRIORITY', 'HEAVY_RUN_MASK', 'HEAVY_RUN_CORES', 'HEAVY_RUN_AT_ONCE']) delete process.env[name]

const HASH = 'a'.repeat(64)
const entry = (file, more = {}) => ({ file, hash: HASH, wallS: 60, cpuS: 6, threads: 0.1, measured: '2026-12-07', band: [55, 65], ...more })
const listOf = (entries) => sleepListOf(JSON.stringify({ entries }))
const sink = () => {
  const seen = { text: '' }
  return { seen, stream: { write: (chunk) => { seen.text += String(chunk) } } }
}

test('K: min(4, floor(slots / 3)): Full\'s 12 give 4, a lane of 8 gives 2, Low\'s 2 give none; the run\'s slots are one rule', () => {
  assert.deepEqual([12, 24, 8, 6, 3, 2, 1, 0, -3, 2.5, '12', undefined].map(sleepSlots), [4, 4, 2, 2, 1, 0, 0, 0, 0, 0, 0, 0])
  assert.equal(slotsOf({ HEAVY_RUN_CORES: '20', HEAVY_RUN_AT_ONCE: '1' }, 24), 12)
  assert.equal(slotsOf({ HEAVY_RUN_CORES: '2', HEAVY_RUN_AT_ONCE: '1' }, 24), 2)
  assert.equal(sleepSlots(slotsOf({ HEAVY_RUN_CORES: '2', HEAVY_RUN_AT_ONCE: '1' }, 24)), 0)
})

test('the list: whole entries measured sleep-bound, at most 40 files, none twice; anything else says why', () => {
  assert.deepEqual(listOf([entry('test/a.test.mjs')]), { entries: [entry('test/a.test.mjs')], measured: '2026-12-07' })
  assert.equal(entryFault(entry('test/a.test.mjs')), null)
  const faults = [
    [{ file: 'src/a.mjs' }, /no test\/….test.mjs path/], [{ file: 'test\\a.test.mjs' }, /no test\/….test.mjs path/], [{ hash: 'abc' }, /no content hash/],
    [{ wallS: 19.9 }, /under 20 s/], [{ cpuS: -1 }, /no CPU seconds/], [{ threads: 0.51 }, /over 0.5/], [{ threads: undefined }, /threads are missing/],
    [{ measured: '7 Dec' }, /no date measured/], [{ band: [65, 55] }, /no time band/], [{ band: [0, 0] }, /no time band/], [{ band: [1] }, /no time band/],
  ]
  for (const [more, why] of faults) assert.match(entryFault(entry('test/a.test.mjs', more)), why, JSON.stringify(more))
  assert.match(entryFault(null), /no object/)
  assert.match(listOf([entry('test/a.test.mjs'), entry('test/A.test.mjs')]).why, /names a file twice/)
  assert.match(listOf(Array.from({ length: MOST_LISTED + 1 }, (_, n) => entry(`test/f${n}.test.mjs`))).why, /holds 41 files, over 40/)
  assert.equal(listOf(Array.from({ length: MOST_LISTED }, (_, n) => entry(`test/f${n}.test.mjs`))).why, undefined)
  assert.match(sleepListOf('nonsense').why, /is not JSON/)
  assert.match(sleepListOf('{}').why, /no list of entries/)
  assert.equal(sleepListOf('﻿{"entries":[]}').entries.length, 0)
})

test('lanes: each file, in the order given, on the slot that ends first', () => {
  assert.deepEqual(laneEnds([5, 4, 3, 2], 2), [7, 7])
  assert.deepEqual(laneEnds([10, 1, 1, 1], 3), [10, 2, 1])
  assert.deepEqual(laneEnds([], 4), [0, 0, 0, 0])
})

test('the plan: listed files whose content and time still hold, longest first, as far as they end by the CPU pool\'s end; the rest named', () => {
  // The CPU pool: changed 60 s, drift 82 s and twelve of 100 s, in that order, on 12 slots end at 182 s (60 + 100 and 82 + 100).
  const cpu = Array.from({ length: 12 }, (_, n) => `test/c${n}.test.mjs`)
  const sleepy = ['test/s1.test.mjs', 'test/s2.test.mjs', 'test/s3.test.mjs', 'test/new.test.mjs', 'test/changed.test.mjs', 'test/drift.test.mjs', 'test/long.test.mjs']
  const files = [...sleepy, ...cpu]
  const times = new Map([...cpu.map((file) => [file, 100]), ['test/s1.test.mjs', 90], ['test/s2.test.mjs', 60], ['test/s3.test.mjs', 50], ['test/changed.test.mjs', 60], ['test/drift.test.mjs', 82], ['test/long.test.mjs', 190]])
  const list = listOf([
    entry('test/s1.test.mjs', { band: [85, 95] }), entry('test/S2.test.mjs'), entry('test/s3.test.mjs', { band: [45, 55] }), entry('test/new.test.mjs', { wallS: 40, band: [38, 42] }),
    entry('test/changed.test.mjs'), entry('test/drift.test.mjs'), entry('test/long.test.mjs', { band: [180, 200] }), entry('test/notInRun.test.mjs'),
  ])
  const hashOf = (file) => (file === 'test/changed.test.mjs' ? 'b'.repeat(64) : HASH)
  const plan = sleepPlan({ files, list, hashOf, times, slots: 12 })
  assert.equal(plan.k, 4)
  // drift: 82 s over its band's top 65 × 1.25 = 81.25; long: 190 s would end after the CPU pool's 182 s; new: no time in the gate, its 40 s measured.
  assert.deepEqual(plan.sleep, ['test/s1.test.mjs', 'test/s2.test.mjs', 'test/s3.test.mjs', 'test/new.test.mjs'])
  assert.deepEqual(plan.cpu, ['test/changed.test.mjs', 'test/drift.test.mjs', 'test/long.test.mjs', ...cpu])
  assert.deepEqual(plan.lines, ['sleep pool: 4 at once, 4 files (list of 2026-12-07); back in the 12: changed: test/changed.test.mjs; over band: test/drift.test.mjs (82 s over 81); no room before the CPU pool\'s end (182 s): test/long.test.mjs'])
  assert.equal(65 * BAND_SLACK, 81.25)
  // A file at its band's top × 1.25 exactly stays in.
  assert.deepEqual(sleepPlan({ files, list, hashOf, times: new Map([...times, ['test/drift.test.mjs', 81.25]]), slots: 12 }).sleep.includes('test/drift.test.mjs'), true)
  // Two sleep slots (a lane of 8: the CPU pool ends at 200 s there): long 190 on one; s1 90, s2 60 and s3 50 on the other (200 s);
  // new 40 would end at 230 s on either.
  assert.deepEqual(sleepPlan({ files, list, hashOf, times, slots: 8 }).sleep, ['test/s1.test.mjs', 'test/s2.test.mjs', 'test/s3.test.mjs', 'test/long.test.mjs'])
  // Nothing to say: the line has no "back in" part.
  assert.deepEqual(sleepPlan({ files: ['test/s1.test.mjs', ...cpu], list: listOf([entry('test/s1.test.mjs', { band: [85, 95] })]), hashOf, times, slots: 12 }).lines, ['sleep pool: 4 at once, 1 file (list of 2026-12-07)'])
})

test('the plan has no sleep pool at K = 0 (Low), without a list, or with a list that fails its check: every file in the CPU slots', () => {
  const files = ['test/a.test.mjs', 'test/b.test.mjs']
  const list = listOf([entry('test/a.test.mjs')])
  const times = new Map([['test/a.test.mjs', 60], ['test/b.test.mjs', 500]])
  const none = (plan, line) => assert.deepEqual(plan, { cpu: files, sleep: [], k: 0, lines: [line] })
  none(sleepPlan({ files, list, hashOf: () => HASH, times, slots: 2 }), 'sleep pool: none (K = 0 at 2 slots)')
  none(sleepPlan({ files, list, hashOf: () => HASH, times, slots: 1 }), 'sleep pool: none (K = 0 at 1 slot)')
  none(sleepPlan({ files, list: null, hashOf: () => HASH, times, slots: 12 }), 'sleep pool: none (test/sleep-bound.json could not be read)')
  none(sleepPlan({ files, list: sleepListOf('nonsense'), hashOf: () => HASH, times, slots: 12 }), 'sleep pool: none (test/sleep-bound.json is not JSON)')
  none(sleepPlan({ files, list: listOf([]), hashOf: () => HASH, times, slots: 12 }), 'sleep pool: none (test/sleep-bound.json lists no file)')
  // A listed file that cannot be read now is changed: it runs in the CPU slots.
  assert.deepEqual(sleepPlan({ files, list, hashOf: () => null, times, slots: 12 }).sleep, [])
  assert.equal(sleepPlan({ files, list, hashOf: () => HASH, times, slots: 12 }).sleep[0], 'test/a.test.mjs')
})

test('the plan here reads the list and the files\' hashes from the folder', () => {
  const disk = new Map([[join('C:', 'b', 'test', 'sleep-bound.json'), Buffer.from(JSON.stringify({ entries: [entry('test/a.test.mjs', { hash: contentHash(Buffer.from('A')) })] }))], [join('C:', 'b', 'test', 'a.test.mjs'), Buffer.from('A')]])
  const read = (file) => disk.get(file) ?? null
  const times = new Map([['test/a.test.mjs', 60], ['test/b.test.mjs', 500]])
  const plan = sleepPlanHere({ files: ['test/b.test.mjs', 'test/a.test.mjs'], times, slots: 12, cwd: join('C:', 'b'), read })
  assert.deepEqual([plan.sleep, plan.cpu], [['test/a.test.mjs'], ['test/b.test.mjs']])
  disk.set(join('C:', 'b', 'test', 'a.test.mjs'), Buffer.from('A changed'))
  assert.deepEqual(sleepPlanHere({ files: ['test/b.test.mjs', 'test/a.test.mjs'], times, slots: 12, cwd: join('C:', 'b'), read }).sleep, [])
  assert.match(sleepPlanHere({ files: ['test/a.test.mjs'], times, slots: 12, cwd: join('C:', 'nowhere'), read }).lines[0], /could not be read/)
})

const timesLog = (rows) => [`test files by time (seconds), ${rows.length} files:`, ...rows.map(([seconds, file]) => `${seconds.toFixed(1).padStart(7)}  ${file}`)].join('\n')

test('the medians come from the newest landed gates\' logs; the CPU files\' slowdown leaves out the sleep files and those under 1 s', () => {
  const landings = [
    { result: 'landed', gateLog: 'g1.log' }, { result: 'refused', gateLog: 'r.log' }, { result: 'landed', gateLog: 'g2.log' },
    { result: 'landed' }, { result: 'landed', gateLog: 'gone.log' }, { result: 'landed', gateLog: 'g3.log' },
  ].map((one) => JSON.stringify(one)).join('\n') + '\nnot json\n'
  const logs = { 'g1.log': timesLog([[10, 'test/a.test.mjs'], [100, 'test/s.test.mjs']]), 'g2.log': timesLog([[20, 'test/a.test.mjs']]), 'g3.log': timesLog([[30, 'test/A.test.mjs'], [0.5, 'test/tiny.test.mjs']]), 'r.log': timesLog([[999, 'test/a.test.mjs']]) }
  const readLog = (log) => logs[log] ?? null
  assert.deepEqual(medianTimes(landings, readLog), new Map([['test/a.test.mjs', 20], ['test/s.test.mjs', 100], ['test/tiny.test.mjs', 0.5]]))
  assert.deepEqual(medianTimes(landings, readLog, 2), new Map([['test/a.test.mjs', 25], ['test/tiny.test.mjs', 0.5]]))
  const medians = medianTimes(landings, readLog)
  const line = (times) => slowdownLine({ times, sleep: ['test/s.test.mjs'], medians })
  assert.equal(line([{ file: 'test/a.test.mjs', seconds: 22 }, { file: 'test/s.test.mjs', seconds: 500 }, { file: 'test/tiny.test.mjs', seconds: 9 }]), 'sleep pool: CPU files at 1.10x their median')
  assert.equal(line([{ file: 'test/a.test.mjs', seconds: 24 }]), 'sleep pool: CPU files at 1.20x their median (over 1.15 while the sleep pool ran)')
  assert.equal(line([{ file: 'test/new.test.mjs', seconds: 24 }]), 'sleep pool: the CPU files\' slowdown cannot be told (no medians)')
})

// A run() stream's events as node gives them: the files' events, then the run's own end (its plan, the summary lines, its summary).
const runEnd = ({ files, counts, success, ms }) => [
  { type: 'test:plan', data: { nesting: 0, count: files } },
  ...SUMMARY_WORDS.map((word) => ({ type: 'test:diagnostic', data: { nesting: 0, message: `${word} ${word === 'duration_ms' ? ms : counts[word] ?? 0}` } })),
  { type: 'test:summary', data: { success, counts: { tests: counts.tests, passed: counts.pass, failed: counts.fail }, duration_ms: ms, file: undefined } },
]
const streamOf = async function * (events, { throws = null } = {}) {
  for (const event of events) {
    await new Promise((done) => setImmediate(done))
    yield event
  }
  if (throws !== null) throw throws
}
const collect = async (iterable) => {
  const out = []
  for await (const event of iterable) out.push(event)
  return out
}

test('two pools merged: every event passes, and one plan, one pool line, one set of summary lines and one summary close the run', async () => {
  const fileEvent = (file, type) => ({ type, data: { nesting: 0, file, name: file } })
  const late = { type: 'test:diagnostic', data: { nesting: 0, message: 'Error: x generated asynchronous activity after the test ended. This activity created the error' } }
  const cpu = [fileEvent('c.mjs', 'test:start'), fileEvent('c.mjs', 'test:pass'), { type: 'test:summary', data: { file: 'c.mjs', success: true } }, late,
    ...runEnd({ files: 2, counts: { tests: 5, pass: 5, fail: 0, suites: 1 }, success: true, ms: 900 })]
  const sleep = [fileEvent('s.mjs', 'test:start'), fileEvent('s.mjs', 'test:fail'), ...runEnd({ files: 1, counts: { tests: 2, pass: 1, fail: 1 }, success: false, ms: 400 })]
  let clock = 0
  const now = () => (clock += 1000)
  const out = await collect(mergedRuns([streamOf(cpu), streamOf(sleep)], { now, poolEnds: poolEndsLine }))
  // Each pool's own events pass in their order, the late error's diagnostic too (it is no summary line).
  const passed = out.slice(0, -11)
  assert.deepEqual(passed.filter((event) => cpu.includes(event)), cpu.slice(0, 4))
  assert.deepEqual(passed.filter((event) => sleep.includes(event)), sleep.slice(0, 2))
  assert.equal(passed.length, 6)
  const tail = out.slice(-11)
  assert.deepEqual(tail[0], { type: 'test:plan', data: { nesting: 0, count: 3 } })
  assert.match(tail[1].data.message, /^sleep pool ended at \d+ s, CPU pool at \d+ s$/)
  assert.deepEqual(tail.slice(2, 9).map((event) => event.data.message), ['tests 7', 'suites 1', 'pass 6', 'fail 1', 'cancelled 0', 'skipped 0', 'todo 0'])
  assert.match(tail[9].data.message, /^duration_ms \d+$/)
  assert.equal(tail[10].type, 'test:summary')
  assert.deepEqual([tail[10].data.success, tail[10].data.counts, tail[10].data.file], [false, { tests: 7, passed: 6, failed: 1 }, undefined])
  // Both green: green. A pool whose stream fails: not green, and it is told.
  const green = await collect(mergedRuns([streamOf(cpu), streamOf([...sleep.slice(0, 1), ...runEnd({ files: 1, counts: { tests: 1, pass: 1 }, success: true, ms: 1 })])]))
  assert.equal(green.at(-1).data.success, true)
  assert.equal(green.filter((event) => event.type === 'test:diagnostic' && /^sleep pool ended/.test(event.data.message)).length, 0)
  const told = []
  const broken = await collect(mergedRuns([streamOf(cpu), streamOf(sleep.slice(0, 1), { throws: new Error('the pool broke') })], { told: (error) => told.push(error.message) }))
  assert.deepEqual([broken.at(-1).data.success, told], [false, ['the pool broke']])
  // A pool that never sent its summary is not green either.
  const cut = await collect(mergedRuns([streamOf(cpu), streamOf(sleep.slice(0, 2))]))
  assert.equal(cut.at(-1).data.success, false)
  assert.equal(poolEndsLine([61_400, 30_600]), 'sleep pool ended at 31 s, CPU pool at 61 s')
})

test('the runner\'s sleep words: files and their concurrency, together or not at all, no file in both pools', () => {
  const base = ['--test', '--test-concurrency=12', '--test-reporter=spec', '--test-reporter-destination=stdout']
  assert.deepEqual(optionsOf([...base, '--sleep-concurrency=4', '--sleep-file=test/s.test.mjs', '--sleep-file=test/t.test.mjs', 'test/a.test.mjs']).sleep, ['test/s.test.mjs', 'test/t.test.mjs'])
  assert.equal(optionsOf([...base, '--sleep-concurrency=4', '--sleep-file=test/s.test.mjs', 'test/a.test.mjs']).sleepConcurrency, 4)
  assert.throws(() => optionsOf([...base, '--sleep-file=test/s.test.mjs', 'test/a.test.mjs']), /sleep files without a --sleep-concurrency of 1 or more/)
  assert.throws(() => optionsOf([...base, '--sleep-concurrency=0', '--sleep-file=test/s.test.mjs', 'test/a.test.mjs']), /sleep files without a --sleep-concurrency of 1 or more/)
  assert.throws(() => optionsOf([...base, '--sleep-concurrency=4', 'test/a.test.mjs']), /--sleep-concurrency without a --sleep-file/)
  assert.throws(() => optionsOf([...base, '--sleep-concurrency=4', '--sleep-file=test/a.test.mjs', 'test/a.test.mjs']), /a file given twice/)
  assert.throws(() => optionsOf([...base, '--sleep-file=', 'test/a.test.mjs']), /a word this script does not know/)
})

test('runTests gives the runner the sleep pool only on an ordered run, and writes the line after the file times', async (t) => {
  const folder = mkdtempSync(join(os.tmpdir(), 'sleep-pool-'))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  const calls = []
  const start = (program, args) => {
    calls.push(args)
    const child = new EventEmitter()
    child.pid = 4242
    setImmediate(() => child.emit('exit', 0))
    return child
  }
  const eventsFile = join(folder, 'events.jsonl')
  writeFileSync(eventsFile, `${JSON.stringify({ at: 'end', file: 'test/a.test.mjs', test: null, ms: 2000 })}\n`)
  const quiet = { cores: 24, start, setPriority: () => {}, getPriority: () => 10, env: { HEAVY_RUN_CORES: '20', HEAVY_RUN_AT_ONCE: '1' }, eventsFile, cwd: folder }
  const out = sink()
  await runTests({ files: ['test/a.test.mjs'], sleep: ['test/s.test.mjs'], sleepAt: 4, sleepLine: (times) => `seen ${times.map(({ file, seconds }) => `${file} ${seconds}`).join()}`, ordered: true, ...quiet, out: out.stream })
  await runTests({ files: ['test/a.test.mjs'], sleep: ['test/s.test.mjs'], sleepAt: 4, ordered: false, ...quiet, out: sink().stream })
  assert.equal(calls[0][0], ORDERED_RUN)
  const words = optionsOf(calls[0].slice(1))
  assert.deepEqual([words.files, words.sleep, words.sleepConcurrency, words.concurrency], [['test/a.test.mjs'], ['test/s.test.mjs'], 4, 12])
  // Not ordered (or K = 0): the sleep files run with the rest, none left out.
  assert.equal(calls[1].some((word) => word.startsWith('--sleep')), false)
  assert.deepEqual(calls[1].slice(-2), ['test/a.test.mjs', 'test/s.test.mjs'])
  await runTests({ files: ['test/a.test.mjs'], sleep: ['test/s.test.mjs'], sleepAt: 0, ordered: true, ...quiet, out: sink().stream })
  assert.deepEqual(optionsOf(calls[2].slice(1)).files, ['test/a.test.mjs', 'test/s.test.mjs'])
  assert.match(out.seen.text, /test files by time \(seconds\), 1 files:\n {4}2\.0 {2}test\/a\.test\.mjs\nseen test\/a\.test\.mjs 2\n/)
})

const T = "import { test } from 'node:test'\n"
const realStart = () => {
  const { NODE_TEST_CONTEXT: _context, ...env } = process.env
  return (program, args, options) => spawn(program, args, { ...options, env })
}

// As test/orderedRun.test.mjs's "both ways side by side", with the files split over two pools: nothing of the run may be lost in the merge.
test('one pool or two: the same tests, cases, whole-file failures, verdict and code; every file timed, the pool line said', { timeout: 120_000 }, async (t) => {
  const folder = mkdtempSync(join(os.tmpdir(), 'sleep-pool-real-'))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  const made = {
    'pass.test.mjs': `${T}test('passes', () => {})\n`,
    'fail.test.mjs': `${T}import assert from 'node:assert'\ntest('fine', () => {})\ntest('wrong', () => assert.equal(1, 2))\n`,
    'load.test.mjs': 'this is not javascript (\n',
    'none.test.mjs': 'export {}\n',
    'early.test.mjs': `${T}test('a', () => new Promise((done) => setTimeout(done, 300)))\ntest('ends the process', () => { process.exit(0) })\ntest('never', () => {})\n`,
    'late.test.mjs': `${T}test('passes, then throws', () => { setTimeout(() => { throw new Error('too late') }, 10) })\n`,
    'slow.test.mjs': `${T}test('waits too long', () => new Promise((done) => setTimeout(done, 6000)))\n`,
    'sleepy.test.mjs': `${T}test('waits a while', () => new Promise((done) => setTimeout(done, 500)))\n`,
  }
  for (const [name, body] of Object.entries(made)) writeFileSync(join(folder, name), body)
  const path = (name) => join(folder, `${name}.test.mjs`).replace(/\\/g, '/')
  const all = ['pass', 'fail', 'load', 'none', 'early', 'late', 'slow', 'sleepy'].map(path)
  // The sleep pool gets a failing file, a whole-file failure and a late error too: the merge must carry each.
  const sleep = ['sleepy', 'fail', 'none', 'late'].map(path)
  const both = []
  for (const split of [false, true]) {
    const out = sink()
    const eventsFile = join(folder, `events-${split}.jsonl`)
    const code = await runTests({ files: split ? all.filter((file) => !sleep.includes(file)) : all, sleep: split ? sleep : [], sleepAt: 2, cores: 4, start: realStart(), env: {}, cwd: folder, out: out.stream, err: out.stream, eventsFile, timeoutMs: 2000, ordered: true })
    const lines = readFileSync(eventsFile, 'utf8')
    const run = readRun(lines)
    const verdict = gateVerdict(out.seen.text, 'board', code)
    both.push({
      code, ended: run.ended, tests: run.tests, cases: run.cases.map((one) => one.join(' > ')).sort(), fileFailed: run.fileFailed,
      whole: ownFailures(lines).map(({ file, why }) => `${basename(file)} ${why}`).sort(),
      ok: verdict.ok, why: verdict.why, failing: (verdict.files ?? []).map((file) => basename(file)).sort(),
      timed: fileTimes(lines, folder).map(({ file }) => file).sort(),
      summaries: (out.seen.text.match(/^ℹ tests \d+$/gm) ?? []).length, recaps: (out.seen.text.match(/^✖ failing tests:$/gm) ?? []).length,
    })
    if (split) assert.match(out.seen.text, /^ℹ sleep pool ended at \d+ s, CPU pool at \d+ s$/m)
    else assert.doesNotMatch(out.seen.text, /sleep pool ended/)
  }
  assert.deepEqual(both[1], both[0])
  assert.equal(both[0].code, 1)
  assert.deepEqual(both[0].whole, ['early.test.mjs early', 'late.test.mjs late', 'none.test.mjs none'])
  assert.deepEqual(both[0].cases, ['waits too long', 'wrong'])
  assert.deepEqual([both[0].summaries, both[0].recaps], [1, 1])
  assert.ok(both[1].timed.length >= 7, both[1].timed.join())
  // And green when every file passes, in both pools.
  const out = sink()
  const green = await runTests({ files: [path('pass')], sleep: [path('sleepy')], sleepAt: 1, cores: 4, start: realStart(), env: {}, cwd: folder, out: out.stream, err: out.stream, eventsFile: join(folder, 'green.jsonl'), ordered: true })
  assert.equal(green, 0, out.seen.text.slice(-600))
})

test('the strict set from the gates\' times: most of the time fixed and a narrow band; the bands are the 10th to 90th percentile', () => {
  // Ten gates whose load goes 1.0 to 1.9: a file that waits on a clock (60 s), one that grows with the load, a short one, a rare one.
  const gates = Array.from({ length: 10 }, (_, n) => new Map([
    ...Array.from({ length: 5 }, (_, c) => [`test/c${c}.test.mjs`, 10 * (1 + n / 10)]),
    ['test/wait.test.mjs', 60 + (n % 2)], ['test/load.test.mjs', 40 * (1 + n / 10)], ['test/short.test.mjs', 1.5],
    ...(n < 3 ? [['test/rare.test.mjs', 60]] : []),
  ]))
  const rows = gateRows(gates)
  const row = (file) => rows.find((one) => one.file === file)
  assert.ok(row('test/wait.test.mjs').fixed > 0.95, JSON.stringify(row('test/wait.test.mjs')))
  assert.ok(row('test/load.test.mjs').fixed < 0.05, JSON.stringify(row('test/load.test.mjs')))
  assert.deepEqual([row('test/wait.test.mjs').p10, row('test/wait.test.mjs').p90], [60, 61])
  assert.equal(row('test/short.test.mjs'), undefined)
  assert.equal(row('test/rare.test.mjs'), undefined)
  assert.deepEqual(strictSet(rows).map((one) => one.file), ['test/wait.test.mjs'])
  // Fixed but spread over more than 1.25: out.
  assert.deepEqual(strictSet([{ file: 'x', fixed: 0.9, p10: 40, p90: 51 }, { file: 'y', fixed: 0.9, p10: 40, p90: 50 }, { file: 'z', fixed: 0.74, p10: 40, p90: 41 }]).map((one) => one.file), ['y'])
})

test('the landed gates: the newest ones whose logs list enough files, oldest first', () => {
  const landings = ['a', 'b', 'c', 'd'].map((name) => JSON.stringify({ result: name === 'b' ? 'refused' : 'landed', gateLog: `${name}.log` })).join('\n')
  const logs = { 'a.log': timesLog([[1, 'test/a.test.mjs'], [2, 'test/b.test.mjs']]), 'b.log': timesLog([[3, 'test/a.test.mjs'], [4, 'test/b.test.mjs']]), 'c.log': timesLog([[5, 'test/a.test.mjs']]), 'd.log': timesLog([[6, 'test/a.test.mjs'], [7, 'test/b.test.mjs']]) }
  const gates = landedGates(landings, (log) => logs[log] ?? null, { least: 2, count: 5 })
  assert.deepEqual(gates.map((times) => times.get('test/a.test.mjs')), [1, 6])
  assert.deepEqual(landedGates(landings, (log) => logs[log] ?? null, { least: 2, count: 1 }).map((times) => times.get('test/a.test.mjs')), [6])
})

test('a measurement\'s list: old entries kept unless measured again or gone; only passed, long, quiet files with a band go in', () => {
  const old = [entry('test/kept.test.mjs'), entry('test/again.test.mjs'), entry('test/gone.test.mjs')]
  const measured = [
    { file: 'test/again.test.mjs', hash: HASH, wallS: 70.04, cpuS: 7.04, threads: 0.1004, passed: true, band: [66.04, 74] },
    { file: 'test/busy.test.mjs', hash: HASH, wallS: 70, cpuS: 70, threads: 1, passed: true, band: [60, 70] },
    { file: 'test/failed.test.mjs', hash: HASH, wallS: 70, cpuS: 1, threads: 0.01, passed: false, band: [60, 70] },
    { file: 'test/short.test.mjs', hash: HASH, wallS: 19, cpuS: 1, threads: 0.05, passed: true, band: [18, 20] },
    { file: 'test/noBand.test.mjs', hash: HASH, wallS: 70, cpuS: 1, threads: 0.01, passed: true, band: null },
    { file: 'test/edge.test.mjs', hash: HASH, wallS: 20, cpuS: 10, threads: 0.5, passed: true, band: [19, 21] },
  ]
  const list = listAfter({ old, measured, today: '2026-12-08', exists: (file) => file !== 'test/gone.test.mjs' })
  assert.deepEqual(list.map((one) => one.file), ['test/again.test.mjs', 'test/edge.test.mjs', 'test/kept.test.mjs'])
  assert.deepEqual(list[0], { file: 'test/again.test.mjs', hash: HASH, wallS: 70, cpuS: 7, threads: 0.1, measured: '2026-12-08', band: [66, 74] })
  assert.ok(list.every((one) => entryFault(one) === null))
  // The busy threads less the idle look's, never under 0.
  assert.equal(fileThreads({ busy: 60_000, wallMs: 60_000, idleBusy: 10_000, idleMs: 20_000 }), 0.5)
  assert.equal(fileThreads({ busy: 0, wallMs: 60_000, idleBusy: 10_000, idleMs: 20_000 }), 0)
})

test('the measurement runs only alone in the queue: outside it, it starts nothing', () => {
  const { HEAVY_RUN_HELD: _held, HEAVY_RUN_AT_ONCE: _once, NODE_TEST_CONTEXT: _context, ...env } = process.env
  for (const extra of [{}, { HEAVY_RUN_HELD: '1', HEAVY_RUN_AT_ONCE: '2' }, { HEAVY_RUN_AT_ONCE: '1' }]) {
    const ran = spawnSync(process.execPath, ['tools/sleepBound.mjs', 'measure', 'test/none.test.mjs'], { encoding: 'utf8', windowsHide: true, env: { ...env, ...extra } })
    assert.equal(ran.status, 2, JSON.stringify(extra))
    assert.match(ran.stderr, /runs only alone in the queue/)
  }
})
