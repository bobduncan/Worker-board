// The sleep pool (src/sleepPool.mjs, tools/orderedRun.mjs mergedRuns, tools/test.mjs, tools/sleepBound.mjs; brief
// .claude/overview/briefs/sleep-pool.md): the plan of which listed files run in K slots of their own, the two pools merged into one run's
// stream, the gate's lines, and the measurement's own pieces. The real case runs the same made-up files in one pool and in two: the same
// tests, cases, whole-file failures, verdict and code.
import '../src/gitEnv.mjs' // first (F125)
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import { basename, join, resolve } from 'node:path'
import { compose, Readable } from 'node:stream'
import test from 'node:test'
import { spec } from 'node:test/reporters'

import { gateVerdict } from '../src/landing.mjs'
import { contentHash, driftOf, entryFault, gatesSince, goneOf, laneEnds, localDay, medianTimes, MOST_LISTED, MOST_LOAD_SHARE, NOT_POOLED_WHY, notPooledFault, sleepListOf, sleepPlan, sleepPlanHere, sleepSlots, slowdownLine } from '../src/sleepPool.mjs'
import { ownFailures, readRun } from '../src/testEvents.mjs'
import { fileThreads, gateRows, landedGates, listAfter, loadedLine, loadedOf, loadOf, LOGS, measureFile, measureFiles, strictSet, threadsWords, writeWhole } from '../tools/sleepBound.mjs'
import { listedReporter } from '../tools/openFilesReporter.mjs'
import { mergedRuns, optionsOf, poolEndsLine, reportedFiles, SUMMARY_WORDS } from '../tools/orderedRun.mjs'
import { fencedRun, fileTimes, ORDERED_RUN, runTests, slotsOf, threadsOf } from '../tools/test.mjs'

// As test/orderedRun.test.mjs: these runs are judged on their own, never by the fence of the run around them.
for (const name of ['HEAVY_RUN_PRIORITY', 'HEAVY_RUN_MASK', 'HEAVY_RUN_CORES', 'HEAVY_RUN_AT_ONCE']) delete process.env[name]

const HASH = 'a'.repeat(64)
const entry = (file, more = {}) => ({ file, hash: HASH, wallS: 60, cpuS: 6, threads: 0.1, measured: '2026-12-07', measuredAt: '2026-12-07T08:00:00.000Z', band: [55, 65], ...more })
const listOf = (entries) => sleepListOf(JSON.stringify({ entries }))
const record = (file, more = {}) => ({ file, hash: HASH, measured: '2026-12-07', measuredAt: '2026-12-07T08:00:00.000Z', why: 'busy', band: [55, 65], ...more })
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
  assert.deepEqual(listOf([entry('test/a.test.mjs')]), { entries: [entry('test/a.test.mjs')], notPooled: [], measured: '2026-12-07' })
  assert.equal(entryFault(entry('test/a.test.mjs')), null)
  const faults = [
    [{ file: 'src/a.mjs' }, /no test\/….test.mjs path/], [{ file: 'test\\a.test.mjs' }, /no test\/….test.mjs path/], [{ hash: 'abc' }, /no content hash/],
    [{ wallS: 19.9 }, /under 20 s/], [{ cpuS: -1 }, /no CPU seconds/], [{ threads: 0.51 }, /over 0.5/], [{ threads: undefined }, /threads are missing/],
    [{ measured: '7 Dec' }, /no date measured/], [{ band: [65, 55] }, /no time band/], [{ band: [0, 0] }, /no time band/], [{ band: [1] }, /no time band/],
    // Chat 1, 2026-12-08: the measurement's time too, so a re-measure on the day of an over-band gate clears it.
    [{ measuredAt: undefined }, /no time measured/], [{ measuredAt: '2026-12-07 08:00' }, /no time measured/], [{ measuredAt: '2026-13-07T08:00:00.000Z' }, /no time measured/],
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
  const drift = new Map([['test/drift.test.mjs', { since: '2026-12-08', seconds: 82, limit: 81.25 }]])
  const plan = sleepPlan({ files, list, hashOf, times, slots: 12, fenced: true, drift })
  assert.equal(plan.k, 4)
  // drift: over its band since a gate of 12-08 (driftOf); long: 190 s would end after the CPU pool's 182 s; new: no time in the gate, its 40 s measured.
  assert.deepEqual(plan.sleep, ['test/s1.test.mjs', 'test/s2.test.mjs', 'test/s3.test.mjs', 'test/new.test.mjs'])
  assert.deepEqual(plan.cpu, ['test/changed.test.mjs', 'test/drift.test.mjs', 'test/long.test.mjs', ...cpu])
  assert.deepEqual(plan.lines, ['sleep pool: 4 at once, 4 files (list of 2026-12-07); back in the 12: changed: test/changed.test.mjs; test/drift.test.mjs (82 s over 81) over band since 2026-12-08: needs a measurement; no room before the CPU pool\'s end (182 s): test/long.test.mjs'])
  // Without its drift, it is in.
  assert.deepEqual(sleepPlan({ files, list, hashOf, times, slots: 12, fenced: true }).sleep.includes('test/drift.test.mjs'), true)
  // Two sleep slots (a lane of 8: the CPU pool ends at 200 s there): long 190 on one; s1 90, s2 60 and s3 50 on the other (200 s);
  // new 40 would end at 230 s on either.
  assert.deepEqual(sleepPlan({ files, list, hashOf, times, slots: 8, fenced: true, drift }).sleep, ['test/s1.test.mjs', 'test/s2.test.mjs', 'test/s3.test.mjs', 'test/long.test.mjs'])
  // Nothing to say: the line has no "back in" part.
  assert.deepEqual(sleepPlan({ files: ['test/s1.test.mjs', ...cpu], list: listOf([entry('test/s1.test.mjs', { band: [85, 95] })]), hashOf, times, slots: 12, fenced: true }).lines, ['sleep pool: 4 at once, 1 file (list of 2026-12-07)'])
})

test('the plan has no sleep pool outside the fence, at K = 0 (Low), without a list, or with a list that fails its check: every file in the CPU slots', () => {
  const files = ['test/a.test.mjs', 'test/b.test.mjs']
  const list = listOf([entry('test/a.test.mjs')])
  const times = new Map([['test/a.test.mjs', 60], ['test/b.test.mjs', 500]])
  const none = (plan, line) => assert.deepEqual(plan, { cpu: files, sleep: [], k: 0, lines: [line] })
  none(sleepPlan({ files, list, hashOf: () => HASH, times, fenced: true, slots: 2 }), 'sleep pool: none (K = 0 at 2 slots)')
  // Outside the fence (its call failed), 12 slots say nothing of Low: no pool.
  none(sleepPlan({ files, list, hashOf: () => HASH, times, fenced: false, slots: 12 }), 'sleep pool: none (the run is unfenced)')
  none(sleepPlan({ files, list, hashOf: () => HASH, times, slots: 12 }), 'sleep pool: none (the run is unfenced)')
  assert.deepEqual([fencedRun({ HEAVY_RUN_CORES: '20' }), fencedRun({}), fencedRun({ HEAVY_RUN_CORES: '' }), fencedRun({ HEAVY_RUN_CORES: '0' })], [true, false, false, false])
  assert.deepEqual([threadsOf({ HEAVY_RUN_CORES: '20' }, 24), threadsOf({}, 24)], [20, 12])
  none(sleepPlan({ files, list, hashOf: () => HASH, times, fenced: true, slots: 1 }), 'sleep pool: none (K = 0 at 1 slot)')
  none(sleepPlan({ files, list: null, hashOf: () => HASH, times, fenced: true, slots: 12 }), 'sleep pool: none (the list could not be read (data/sleep-bound.json, test/sleep-bound.json))')
  none(sleepPlan({ files, list: sleepListOf('nonsense'), hashOf: () => HASH, times, fenced: true, slots: 12 }), 'sleep pool: none (test/sleep-bound.json is not JSON)')
  none(sleepPlan({ files, list: listOf([]), hashOf: () => HASH, times, fenced: true, slots: 12 }), 'sleep pool: none (test/sleep-bound.json lists no file)')
  // A listed file that cannot be read now is changed: it runs in the CPU slots.
  assert.deepEqual(sleepPlan({ files, list, hashOf: () => null, times, fenced: true, slots: 12 }).sleep, [])
  assert.equal(sleepPlan({ files, list, hashOf: () => HASH, times, fenced: true, slots: 12 }).sleep[0], 'test/a.test.mjs')
})

test('the plan here reads the list and the files\' hashes from the folder', () => {
  const disk = new Map([[join('C:', 'b', 'test', 'sleep-bound.json'), Buffer.from(JSON.stringify({ entries: [entry('test/a.test.mjs', { hash: contentHash(Buffer.from('A')) })] }))], [join('C:', 'b', 'test', 'a.test.mjs'), Buffer.from('A')]])
  const read = (file) => disk.get(file) ?? null
  const times = new Map([['test/a.test.mjs', 60], ['test/b.test.mjs', 500]])
  const plan = sleepPlanHere({ files: ['test/b.test.mjs', 'test/a.test.mjs'], times, slots: 12, fenced: true, cwd: join('C:', 'b'), read })
  assert.deepEqual([plan.sleep, plan.cpu], [['test/a.test.mjs'], ['test/b.test.mjs']])
  disk.set(join('C:', 'b', 'test', 'a.test.mjs'), Buffer.from('A changed'))
  assert.deepEqual(sleepPlanHere({ files: ['test/b.test.mjs', 'test/a.test.mjs'], times, slots: 12, fenced: true, cwd: join('C:', 'b'), read }).sleep, [])
  assert.match(sleepPlanHere({ files: ['test/a.test.mjs'], times, slots: 12, fenced: true, cwd: join('C:', 'nowhere'), read }).lines[0], /could not be read/)
})

const timesLog = (rows) => [`test files by time (seconds), ${rows.length} files:`, ...rows.map(([seconds, file]) => `${seconds.toFixed(1).padStart(7)}  ${file}`)].join('\n')

test('the drift check is sticky: a listed file over its band × 1.25 in any landed gate since its measurement stays in the CPU slots until a new measurement', () => {
  // Band 55-65: the limit is 81.25 s, and exactly that stays in.
  const one = entry('test/a.test.mjs', { measured: '2026-12-07', measuredAt: '2026-12-07T08:00:00.000Z', band: [55, 65] })
  const gate = (day, seconds, at = `${day}T12:00:00.000Z`) => ({ day, at, times: new Map([['test/a.test.mjs', seconds]]) })
  assert.deepEqual(driftOf({ entries: [one], gates: [gate('2026-12-07', 81.25)] }), new Map())
  // Over in the gate of 12-08, within its band again in the one of 12-09: still over (the highest time since its measurement).
  const gates = [gate('2026-12-06', 300), gate('2026-12-08', 90), gate('2026-12-09', 60)]
  assert.deepEqual(driftOf({ entries: [one], gates }), new Map([['test/a.test.mjs', { since: '2026-12-08', seconds: 90, limit: 81.25 }]]))
  // A gate before its measurement does not count; a new measurement (12-09) clears it.
  assert.deepEqual(driftOf({ entries: [one], gates: [gate('2026-12-06', 300), gate('2026-12-07', 60)] }), new Map())
  assert.deepEqual(driftOf({ entries: [{ ...one, measured: '2026-12-09', measuredAt: '2026-12-09T08:00:00.000Z' }], gates }), new Map())
  // Chat 1, 2026-12-08: the landing's time against the measurement's time, not the day. A re-measure at 13:00 after the over-band gate that
  // landed at 12:00 the same day clears it; an over-band gate that lands after it, the same day, counts. Mutant: the day compared.
  const again = { ...one, measured: '2026-12-08', measuredAt: '2026-12-08T13:00:00.000Z' }
  assert.deepEqual(driftOf({ entries: [again], gates }), new Map())
  assert.deepEqual(driftOf({ entries: [again], gates: [...gates, gate('2026-12-08', 95, '2026-12-08T14:00:00.000Z')] }), new Map([['test/a.test.mjs', { since: '2026-12-08', seconds: 95, limit: 81.25 }]]))
  // The landed gates of a day or later, read as the medians are; from the main checkout's records for a go-live here.
  const day = (at) => localDay(at)
  const landings = [
    { at: '2026-12-06T10:00:00Z', result: 'landed', gateLog: 'old.log' }, { at: '2026-12-08T10:00:00Z', result: 'landed', gateLog: 'over.log' },
    { at: '2026-12-08T11:00:00Z', result: 'refused', gateLog: 'refused.log' }, { at: '2026-12-09T10:00:00Z', result: 'landed', gateLog: 'within.log' },
  ].map((record) => JSON.stringify(record)).join('\n')
  const logs = { 'old.log': timesLog([[300, 'test/a.test.mjs']]), 'over.log': timesLog([[90, 'test/A.test.mjs']]), 'refused.log': timesLog([[999, 'test/a.test.mjs']]), 'within.log': timesLog([[60, 'test/a.test.mjs']]) }
  const found = gatesSince(landings, (log) => logs[log] ?? null, '2026-12-07')
  assert.deepEqual(found.map((one) => [one.day, one.at, one.times.get('test/a.test.mjs')]), [[day('2026-12-08T10:00:00Z'), '2026-12-08T10:00:00Z', 90], [day('2026-12-09T10:00:00Z'), '2026-12-09T10:00:00Z', 60]])
  const main = join('C:/main', 'data', 'landings.jsonl')
  const disk = new Map([[join('C:', 'b', 'test', 'sleep-bound.json'), Buffer.from(JSON.stringify({ entries: [{ ...one, hash: contentHash(Buffer.from('A')) }] }))], [join('C:', 'b', 'test', 'a.test.mjs'), Buffer.from('A')],
    [main, Buffer.from(landings)], ...Object.entries(logs).map(([log, text]) => [log, Buffer.from(text)])])
  const git = () => 'C:/main/.git\n'
  const here = sleepPlanHere({ files: ['test/b.test.mjs', 'test/a.test.mjs'], times: new Map([['test/a.test.mjs', 60], ['test/b.test.mjs', 500]]), slots: 12, fenced: true, git, cwd: join('C:', 'b'), read: (file) => disk.get(file) ?? null })
  assert.deepEqual(here.sleep, [])
  assert.match(here.lines[0], /test\/a\.test\.mjs \(90 s over 81\) over band since 2026-12-0\d: needs a measurement/)
})

test('the guard\'s check: the listed files that are gone', () => {
  assert.deepEqual(goneOf([entry('test/here.test.mjs'), entry('test/gone.test.mjs')], (file) => file === 'test/here.test.mjs'), ['test/gone.test.mjs'])
  assert.deepEqual(goneOf([entry('test/here.test.mjs')], () => true), [])
})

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
  // Without a pool (the gates before it, Low, no list): the number alone, the baseline.
  assert.equal(slowdownLine({ times: [{ file: 'test/a.test.mjs', seconds: 24 }], sleep: [], medians }), 'sleep pool: CPU files at 1.20x their median')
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

// Each event after so many turns of the event loop, so the two pools' events come in a set order.
const ticked = async function * (steps) {
  for (const [turns, event] of steps) {
    for (let turn = 0; turn < turns; turn += 1) await new Promise((done) => setImmediate(done))
    yield event
  }
}
const said = (type, name, nesting = 0) => ({ type, data: { nesting, name, file: `${name}.mjs`, details: { duration_ms: 1 } } })
const specText = async (events) => {
  let text = ''
  for await (const chunk of compose(Readable.from(events, { objectMode: true }), new spec())) text += String(chunk)
  return text
}

test('the two pools never cross inside a test: the pool whose test started owns the stream until its next pass or fail, so node\'s spec reporter reads it whole; a describe holds no pool', async () => {
  const end = (count) => runEnd({ files: 1, counts: { tests: count, pass: count, fail: 0 }, success: true, ms: 10 }).map((event) => [1, event])
  // As they come: A starts x, B starts y, A's x passes, B's y passes: passed on in that order, node's spec reporter fails its own check.
  const crossing = await collect(mergedRuns([ticked([[1, said('test:start', 'x')], [4, said('test:pass', 'x')], ...end(1)]), ticked([[2, said('test:start', 'y')], [4, said('test:pass', 'y')], ...end(1)])]))
  assert.deepEqual(crossing.filter((event) => event.data.file !== undefined).map((event) => `${event.type.slice(5)} ${event.data.name}`), ['start x', 'pass x', 'start y', 'pass y'])
  const text = await specText(crossing)
  assert.match(text, /✔ x \(/)
  assert.match(text, /✔ y \(/)
  assert.match(text, /ℹ tests 2\n/)
  // A describe: its pool owns the stream only until its first test passed; the other pool's test comes in before the describe's end.
  const group = await collect(mergedRuns([
    ticked([[1, said('test:start', 'D')], [0, said('test:start', 'a', 1)], [0, said('test:pass', 'a', 1)], [6, said('test:start', 'b', 1)], [0, said('test:pass', 'b', 1)], [0, said('test:pass', 'D')], ...end(3)]),
    ticked([[3, said('test:start', 'y')], [0, said('test:pass', 'y')], ...end(1)]),
  ]))
  assert.deepEqual(group.filter((event) => event.data.file !== undefined).map((event) => `${event.type.slice(5)} ${event.data.name}`),
    ['start D', 'start a', 'pass a', 'start y', 'pass y', 'start b', 'pass b', 'pass D'])
  assert.match(await specText(group), /ℹ tests 4\n/)
  // A pool whose stream ends while it owns the stream lets the other go on.
  const cut = await collect(mergedRuns([ticked([[1, said('test:start', 'x')]]), ticked([[2, said('test:start', 'y')], [1, said('test:pass', 'y')], ...end(1)])]))
  assert.deepEqual(cut.filter((event) => event.data.file !== undefined).map((event) => `${event.type.slice(5)} ${event.data.name}`), ['start x', 'start y', 'pass y'])
})

test('a real run whose two pools report at the same moment: node\'s spec reporter reads it whole, one summary, green', { timeout: 120_000 }, async (t) => {
  const folder = mkdtempSync(join(os.tmpdir(), 'sleep-pool-burst-'))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  // Every file waits for one moment, then its 1,500 tests report at once: in both pools at the same time.
  const at = Date.now() + 6000
  const burst = (tag) => `import { describe, test } from 'node:test'\nconst until = () => new Promise((done) => setTimeout(done, Math.max(0, ${at} - Date.now())))\n`
    + `for (let n = 0; n < 1000; n += 1) test('${tag} ' + n, n === 0 ? until : () => {})\n`
    + `describe('${tag} group', () => { for (let n = 0; n < 500; n += 1) test('${tag} in ' + n, () => {}) })\n`
  const names = ['c1', 'c2', 's1', 's2']
  for (const name of names) writeFileSync(join(folder, `${name}.test.mjs`), burst(name))
  const path = (name) => join(folder, `${name}.test.mjs`).replace(/\\/g, '/')
  const out = sink()
  const code = await runTests({ files: [path('c1'), path('c2')], sleep: [path('s1'), path('s2')], sleepAt: 2, cores: 4, start: realStart(), env: {}, cwd: folder, out: out.stream, err: out.stream, eventsFile: join(folder, 'events.jsonl'), ordered: true })
  assert.doesNotMatch(out.seen.text, /ERR_INTERNAL_ASSERTION|AssertionError/, out.seen.text.slice(-1500))
  assert.deepEqual([code, (out.seen.text.match(/^ℹ tests 6000$/gm) ?? []).length, (out.seen.text.match(/^ℹ fail 0$/gm) ?? []).length], [0, 1, 1], out.seen.text.slice(-1500))
  for (const name of names) assert.match(out.seen.text, new RegExp(`✔ ${name} in 499 \\(`))
})

test('a pooled run whose only failure is a sleep-pool case that timed out ends with 1: its summary says "fail 0", and it is no go-live', { timeout: 120_000 }, async (t) => {
  const folder = mkdtempSync(join(os.tmpdir(), 'sleep-pool-cancelled-'))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  writeFileSync(join(folder, 'pass.test.mjs'), `${T}test('passes', () => {})\n`)
  writeFileSync(join(folder, 'slow.test.mjs'), `${T}test('waits too long', () => new Promise((done) => setTimeout(done, 5000)))\n`)
  const path = (name) => join(folder, `${name}.test.mjs`).replace(/\\/g, '/')
  const out = sink()
  const code = await runTests({ files: [path('pass')], sleep: [path('slow')], sleepAt: 1, cores: 4, start: realStart(), env: {}, cwd: folder, out: out.stream, err: out.stream, eventsFile: join(folder, 'events.jsonl'), timeoutMs: 1000, ordered: true })
  assert.match(out.seen.text, /^ℹ fail 0$/m)
  assert.match(out.seen.text, /^ℹ cancelled 1$/m)
  assert.equal(code, 1, out.seen.text.slice(-800))
  assert.equal(gateVerdict(out.seen.text, 'board', code).ok, false)
})

test('the listed reporter hears of both pools\' files: a sleep file that never started is named and red', async () => {
  const options = optionsOf(['--test-concurrency=2', '--test-reporter=spec', '--test-reporter-destination=stdout', '--sleep-concurrency=1', '--sleep-file=test/never.test.mjs', 'test/a.test.mjs'])
  assert.deepEqual(reportedFiles(options), ['test/a.test.mjs', 'test/never.test.mjs'])
  // The CPU pool's file ran; the sleep pool's run broke before it started its file.
  const ran = (type) => ({ type, data: { nesting: 0, name: 'passes', file: resolve('test/a.test.mjs'), details: { duration_ms: 1 } } })
  const cpu = [{ type: 'test:dequeue', data: { nesting: 0, name: resolve('test/a.test.mjs'), file: resolve('test/a.test.mjs') } },
    { type: 'test:enqueue', data: { nesting: 0, name: 'passes', type: 'test', file: resolve('test/a.test.mjs') } }, ran('test:start'), ran('test:pass'),
    { type: 'test:summary', data: { file: resolve('test/a.test.mjs'), success: true, counts: { tests: 1, passed: 1 } } }, ...runEnd({ files: 1, counts: { tests: 1, pass: 1, fail: 0 }, success: true, ms: 5 })]
  const merged = mergedRuns([streamOf(cpu), streamOf([], { throws: new Error('the sleep pool broke') })])
  let text = ''
  for await (const chunk of compose(Readable.from(merged, { objectMode: true }), listedReporter(reportedFiles(options)))) text += String(chunk)
  const named = text.split('\n').filter(Boolean).map((line) => JSON.parse(line)).filter((one) => one.at === 'fail').map((one) => [basename(one.file), one.why])
  assert.deepEqual(named, [['never.test.mjs', 'none']])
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
  // F169 (c), review (cheap 2): the daily start reads them inside the landing lock, so only the newest `count` landed gates' logs are read.
  const asked = []
  assert.deepEqual(landedGates(landings, (log) => asked.push(log) && (logs[log] ?? null), { least: 2, count: 2 }).map((times) => times.get('test/a.test.mjs')), [6])
  assert.deepEqual(asked, ['c.log', 'd.log'])
})

test('a measurement\'s list: old entries kept unless measured again, gone or out of today\'s strict set; only passed, long, quiet files with a band go in', () => {
  const old = [entry('test/kept.test.mjs'), entry('test/again.test.mjs'), entry('test/gone.test.mjs'), entry('test/left.test.mjs')]
  const measured = [
    { file: 'test/again.test.mjs', hash: HASH, wallS: 70.04, cpuS: 7.04, threads: 0.1004, passed: true, band: [66.04, 74] },
    { file: 'test/busy.test.mjs', hash: HASH, wallS: 70, cpuS: 70, threads: 1, passed: true, band: [60, 70] },
    { file: 'test/failed.test.mjs', hash: HASH, wallS: 70, cpuS: 1, threads: 0.01, passed: false, band: [60, 70] },
    { file: 'test/short.test.mjs', hash: HASH, wallS: 19, cpuS: 1, threads: 0.05, passed: true, band: [18, 20] },
    { file: 'test/noBand.test.mjs', hash: HASH, wallS: 70, cpuS: 1, threads: 0.01, passed: true, band: null },
    { file: 'test/edge.test.mjs', hash: HASH, wallS: 20, cpuS: 10, threads: 0.5, passed: true, band: [19, 21] },
  ]
  // Chat 1, 2026-12-08: an old entry lives only while its file is in today's strict set (one that left it could never be measured again, nor
  // dropped), and the measurement says so. Mutant: old entries kept whatever the strict set.
  const strict = ['test/kept.test.mjs', 'test/again.test.mjs', 'test/gone.test.mjs', ...measured.map((one) => one.file)]
  const { entries: list, lines } = listAfter({ old, measured, today: '2026-12-08', at: '2026-12-08T10:30:00.000Z', strict, exists: (file) => file !== 'test/gone.test.mjs' })
  assert.deepEqual(list.map((one) => one.file), ['test/again.test.mjs', 'test/edge.test.mjs', 'test/kept.test.mjs'])
  assert.deepEqual(list[0], { file: 'test/again.test.mjs', hash: HASH, wallS: 70, cpuS: 7, threads: 0.1, measured: '2026-12-08', measuredAt: '2026-12-08T10:30:00.000Z', band: [66, 74] })
  assert.deepEqual(lines, ['left the strict set: dropped test/left.test.mjs'])
  assert.ok(list.every((one) => entryFault(one) === null))
  // By the file's key, as everywhere: a strict set that spells it otherwise keeps it.
  assert.deepEqual(listAfter({ old: [entry('test/Kept.test.mjs')], measured: [], today: '2026-12-08', at: '2026-12-08T10:30:00.000Z', strict: ['test/kept.test.mjs'], exists: () => true }).lines, [])
})

test('a file\'s threads: its run\'s busy threads less the mean of the idle looks before and after it; looks far apart or a negative reading are no measurement', () => {
  const look = (threads) => ({ busy: threads * 20_000, ms: 20_000 })
  assert.deepEqual(fileThreads({ busy: 60_000, wallMs: 60_000, idle: [look(0.4), look(0.6)] }), { threads: 0.5 })
  // Never clamped: a busy idle look must not make a file look quiet.
  assert.deepEqual(fileThreads({ busy: 6_000, wallMs: 60_000, idle: [look(0.3), look(0.5)] }), { why: 'a reading of -0.30 threads' })
  // The PC's own load moved by more than MOST_THREADS (0.5) between the looks, and even the bound from the quieter look is over it: not
  // measured. Exactly 0.5 apart is measured.
  assert.deepEqual(fileThreads({ busy: 60_000, wallMs: 60_000, idle: [look(0), look(0.75)] }), { why: 'the idle looks differ by 0.75 threads, and the bound from the quieter look is 1.00, over 0.5' })
  assert.deepEqual(fileThreads({ busy: 60_000, wallMs: 60_000, idle: [look(0), look(0.5)] }), { threads: 0.75 })
})

test('F152: looks far apart still give a bound: the run less the QUIETER look, listed when it is at most MOST_THREADS, and said as a bound', () => {
  const look = (threads) => ({ busy: threads * 20_000, ms: 20_000 })
  // oldLimitBoard, 2026-12-10: three runs whose looks differed by 0.68, 4.11 and 1.66 threads were never measured.
  const apart = { busy: 30_000, wallMs: 60_000, idle: [look(1.2), look(0.1)] }
  assert.deepEqual(fileThreads(apart), { threads: 0.4, bound: true }, 'run 0.5 less the quieter look 0.1; the louder one would give a negative reading')
  // At exactly MOST_THREADS the bound is listed; over it, not.
  assert.deepEqual(fileThreads({ busy: 36_000, wallMs: 60_000, idle: [look(0.1), look(1.2)] }), { threads: 0.5, bound: true })
  assert.deepEqual(fileThreads({ busy: 37_200, wallMs: 60_000, idle: [look(0.1), look(1.2)] }).why, 'the idle looks differ by 1.10 threads, and the bound from the quieter look is 0.52, over 0.5')
  // A run quieter than both looks breaks the bound's own condition: no measurement.
  assert.deepEqual(fileThreads({ busy: 3_000, wallMs: 60_000, idle: [look(0.3), look(1.0)] }), { why: 'a reading of -0.25 threads' })
  // The line: a bound never reads as a measure; the run's busy threads and both looks stand beside it.
  assert.equal(threadsWords({ ...apart, reading: fileThreads(apart) }), '≤ 0.40 threads (bound from the quieter look; run 0.50, idle looks 1.20 and 0.10)')
  const close = { busy: 60_000, wallMs: 60_000, idle: [look(0.4), look(0.6)] }
  assert.equal(threadsWords({ ...close, reading: fileThreads(close) }), '0.50 threads (run 1.00, idle looks 0.40 and 0.60)')
  const far = { busy: 60_000, wallMs: 60_000, idle: [look(0), look(0.75)] }
  assert.equal(threadsWords({ ...far, reading: fileThreads(far) }), 'not measured (the idle looks differ by 0.75 threads, and the bound from the quieter look is 1.00, over 0.5; run 1.00, idle looks 0.00 and 0.75)')
})

test('F169 (c) part 2: the PC\'s own load in a file\'s idle looks (the higher one, as a share of its threads): over MOST_LOAD_SHARE the reading is not counted, and its line says the number', () => {
  const look = (threads) => ({ busy: threads * 20_000, ms: 20_000 })
  assert.equal(MOST_LOAD_SHARE, 0.25)
  // 24 threads: 6 busy is a quarter, at the line; the higher look counts.
  assert.deepEqual(loadOf({ idle: [look(2), look(6)], threads: 24 }), { share: 0.25, loaded: false })
  assert.deepEqual(loadOf({ idle: [look(7.2), look(1)], threads: 24 }), { share: 0.3, loaded: true })
  assert.equal(loadOf({ idle: [look(0.4), look(0.6)], threads: 24 }).loaded, false)
  // The line, and the daily job's reading of it.
  const line = loadedLine({ wallMs: 24_300, share: 0.275, file: 'test/a.test.mjs' })
  assert.equal(line, '    24.3 s  loaded: the PC\'s own load was 28% in its idle looks, over 25%: not counted today  test/a.test.mjs')
  assert.deepEqual(loadedOf(line), { file: 'test/a.test.mjs', percent: 28 })
  assert.equal(loadedOf('    24.3 s  0.10 threads (run 0.20, idle looks 0.10 and 0.10)  sleep-bound  test/a.test.mjs'), null)
})

test('F169 (c) part 2: one file of a measurement: a loaded reading is not counted (no entry, its line says so); a quiet one counts', async () => {
  const look = (threads) => ({ busy: threads * 20_000, ms: 20_000 })
  const lines = []
  const base = { file: 'test/a.test.mjs', threads: 24, band: [55, 65], hashOf: () => HASH, say: (line) => lines.push(line), run: async () => ({ passed: true, wallMs: 60_000, busy: 60_000 * 4.2 }) }
  const loaded = await measureFile({ ...base, before: look(4), look: async () => look(7) })
  assert.deepEqual(loaded, { one: null, after: look(7) })
  assert.equal(lines.at(-1), '    60.0 s  loaded: the PC\'s own load was 29% in its idle looks, over 25%: not counted today  test/a.test.mjs')
  const quiet = await measureFile({ ...base, before: look(4), look: async () => look(4) })
  assert.equal(quiet.one.threads.toFixed(2), '0.20')
  assert.equal(quiet.one.file, 'test/a.test.mjs')
  assert.equal(quiet.one.hash, HASH)
  assert.match(lines.at(-1), /^ {4}60\.0 s {2}0\.20 threads \(run 4\.20, idle looks 4\.00 and 4\.00\) {2}sleep-bound {2}test\/a\.test\.mjs$/)
  // A noisy reading on a quiet PC is still counted as noisy, as before.
  const noisy = await measureFile({ ...base, before: look(1), look: async () => look(4) })
  assert.equal(noisy.one.noisy, true)
  // Loaded comes first: a noisy reading under load is not counted at all (never kept as noisy, measured).
  const both = await measureFile({ ...base, before: look(1), look: async () => look(8) })
  assert.equal(both.one, null)
  assert.match(lines.at(-1), /loaded: the PC's own load was 33% in its idle looks/)
})

test('a measurement takes today\'s strict set, or the named files of it; F169 (c), review 5: a named file outside it is dropped, the rest measured', () => {
  const strict = ['test/a.test.mjs', 'test/b.test.mjs']
  assert.deepEqual(measureFiles({ asked: [], strict }), { files: strict, dropped: [] })
  assert.deepEqual(measureFiles({ asked: ['test/B.test.mjs'], strict }), { files: ['test/B.test.mjs'], dropped: [] })
  // The daily job names files due at its start; one may have left the strict set by its turn, up to 20 h later.
  assert.deepEqual(measureFiles({ asked: ['test/a.test.mjs', 'test/busy.test.mjs'], strict }), { files: ['test/a.test.mjs'], dropped: ['test/busy.test.mjs'] })
  assert.deepEqual(measureFiles({ asked: ['test/busy.test.mjs'], strict }), { files: [], dropped: ['test/busy.test.mjs'] })
  assert.equal(basename(LOGS), 'sleep-bound-logs')
})

test('the measurement runs only alone in the queue: outside it, it starts nothing', () => {
  const { HEAVY_RUN_HELD: _held, HEAVY_RUN_AT_ONCE: _once, NODE_TEST_CONTEXT: _context, ...env } = process.env
  for (const extra of [{}, { HEAVY_RUN_HELD: '1', HEAVY_RUN_AT_ONCE: '2' }, { HEAVY_RUN_AT_ONCE: '1' }]) {
    const ran = spawnSync(process.execPath, ['tools/sleepBound.mjs', 'measure', 'test/none.test.mjs'], { encoding: 'utf8', windowsHide: true, env: { ...env, ...extra } })
    assert.equal(ran.status, 2, JSON.stringify(extra))
    assert.match(ran.stderr, /runs only alone in the queue/)
  }
})

test('F169 (c): the plan here reads the main checkout\'s data list first, and says so; without it, the repo\'s list in the folder (one release)', () => {
  const one = (file, bytes) => entry(file, { hash: contentHash(Buffer.from(bytes)) })
  const disk = new Map([
    [join('C:/main', 'data', 'sleep-bound.json'), Buffer.from(JSON.stringify({ entries: [one('test/a.test.mjs', 'A')] }))],
    [join('C:', 'b', 'test', 'sleep-bound.json'), Buffer.from(JSON.stringify({ entries: [one('test/b.test.mjs', 'B')] }))],
    [join('C:', 'b', 'test', 'a.test.mjs'), Buffer.from('A')], [join('C:', 'b', 'test', 'b.test.mjs'), Buffer.from('B')],
  ])
  const read = (file) => disk.get(file) ?? null
  const git = () => 'C:/main/.git\n'
  const times = new Map([['test/a.test.mjs', 60], ['test/b.test.mjs', 60], ['test/c.test.mjs', 500]])
  const files = ['test/c.test.mjs', 'test/a.test.mjs', 'test/b.test.mjs']
  const fromData = sleepPlanHere({ files, times, slots: 12, fenced: true, git, cwd: join('C:', 'b'), read })
  assert.deepEqual(fromData.sleep, ['test/a.test.mjs'])
  assert.match(fromData.lines[0], /^sleep pool: 4 at once, 1 file \(list of 2026-12-07 in data\)$/)
  disk.delete(join('C:/main', 'data', 'sleep-bound.json'))
  const fromRepo = sleepPlanHere({ files, times, slots: 12, fenced: true, git, cwd: join('C:', 'b'), read })
  assert.deepEqual(fromRepo.sleep, ['test/b.test.mjs'])
  assert.match(fromRepo.lines[0], /^sleep pool: 4 at once, 1 file \(list of 2026-12-07\)$/)
  // Review (cheap 1): a data list that does not parse: the repo's, and the line says why.
  disk.set(join('C:/main', 'data', 'sleep-bound.json'), Buffer.from('{"entries": ['))
  const broken = sleepPlanHere({ files, times, slots: 12, fenced: true, git, cwd: join('C:', 'b'), read })
  assert.deepEqual(broken.sleep, ['test/b.test.mjs'])
  assert.match(broken.lines[0], /^sleep pool: 4 at once, 1 file \(list of 2026-12-07; data\/sleep-bound\.json is not JSON: the repo's list\)$/)
  disk.delete(join('C:', 'b', 'test', 'sleep-bound.json'))
  assert.deepEqual(sleepPlanHere({ files, times, slots: 12, fenced: true, git, cwd: join('C:', 'b'), read }).lines, ['sleep pool: none (data/sleep-bound.json is not JSON, and test/sleep-bound.json could not be read)'])
})

test('F169 (c), review 4: the list keeps the files measured but not pooled apart: whole records with a known reason, none named twice; the gate never pools them', () => {
  const whole = sleepListOf(JSON.stringify({ entries: [entry('test/a.test.mjs')], notPooled: [record('test/b.test.mjs'), record('test/c.test.mjs', { why: 'no band', band: null })] }))
  assert.deepEqual(whole.notPooled, [record('test/b.test.mjs'), record('test/c.test.mjs', { why: 'no band', band: null })])
  assert.deepEqual(whole.entries, [entry('test/a.test.mjs')])
  assert.deepEqual(sleepListOf(JSON.stringify({ entries: [] })).notPooled, [], 'an older list has none')
  assert.match(sleepListOf(JSON.stringify({ entries: [], notPooled: {} })).why, /has no list of files measured but not pooled/)
  assert.match(sleepListOf(JSON.stringify({ entries: [], notPooled: [record('test/b.test.mjs', { why: 'tired' })] })).why, /test\/b\.test\.mjs: no known reason it was not pooled/)
  assert.match(sleepListOf(JSON.stringify({ entries: [], notPooled: [record('test/b.test.mjs', { hash: 'x' })] })).why, /test\/b\.test\.mjs: no content hash/)
  assert.match(sleepListOf(JSON.stringify({ entries: [], notPooled: [record('test/b.test.mjs', { measuredAt: 'today' })] })).why, /test\/b\.test\.mjs: no time measured/)
  assert.match(sleepListOf(JSON.stringify({ entries: [entry('test/b.test.mjs')], notPooled: [record('test/B.test.mjs')] })).why, /names a file twice/)
  for (const one of NOT_POOLED_WHY) assert.equal(notPooledFault(record('test/b.test.mjs', { why: one })), null, one)
  const plan = sleepPlan({ files: ['test/b.test.mjs', 'test/c.test.mjs', 'test/d.test.mjs'], list: whole, hashOf: () => HASH, times: new Map([['test/b.test.mjs', 60], ['test/c.test.mjs', 60], ['test/d.test.mjs', 500]]), slots: 12, fenced: true })
  assert.deepEqual(plan.sleep, [])
})

test('F169 (c), review 4: a measured file that is not sleep-bound is kept as measured, not pooled, with its day and hash; a noisy reading keeps an entry that still holds', () => {
  const measured = [
    { file: 'test/busy.test.mjs', hash: HASH, wallS: 70, cpuS: 70, threads: 1, passed: true, band: [60, 70] },
    { file: 'test/failed.test.mjs', hash: HASH, wallS: 70, cpuS: 1, threads: 0.01, passed: false, band: [60, 70] },
    { file: 'test/short.test.mjs', hash: HASH, wallS: 19, cpuS: 1, threads: 0.05, passed: true, band: [18, 20] },
    { file: 'test/noBand.test.mjs', hash: HASH, wallS: 70, cpuS: 1, threads: 0.01, passed: true, band: null },
    { file: 'test/noisy.test.mjs', hash: HASH, noisy: true, band: [60.04, 70] },
    { file: 'test/noisyHeld.test.mjs', hash: HASH, noisy: true, band: [55, 65] },
    { file: 'test/noisyStale.test.mjs', hash: HASH, noisy: true, band: [55, 65] },
    { file: 'test/again.test.mjs', hash: HASH, wallS: 60, cpuS: 6, threads: 0.1, passed: true, band: [55, 65] },
  ]
  const strict = [...measured.map((one) => one.file), 'test/old.test.mjs']
  const old = [entry('test/noisyHeld.test.mjs'), entry('test/noisyStale.test.mjs', { hash: 'b'.repeat(64) })]
  const oldNotPooled = [record('test/old.test.mjs'), record('test/again.test.mjs'), record('test/out.test.mjs')]
  const after = listAfter({ old, oldNotPooled, measured, today: '2026-12-12', at: '2026-12-12T09:00:00.000Z', strict, exists: () => true, holds: (one) => one.hash === HASH })
  assert.deepEqual(after.entries.map((one) => one.file), ['test/again.test.mjs', 'test/noisyHeld.test.mjs'])
  assert.deepEqual(after.notPooled.map((one) => [one.file, one.why]), [['test/busy.test.mjs', 'busy'], ['test/failed.test.mjs', 'failed'], ['test/noBand.test.mjs', 'no band'], ['test/noisy.test.mjs', 'noisy'], ['test/noisyStale.test.mjs', 'noisy'], ['test/old.test.mjs', 'busy'], ['test/short.test.mjs', 'short']])
  assert.deepEqual(after.notPooled[0], { file: 'test/busy.test.mjs', hash: HASH, measured: '2026-12-12', measuredAt: '2026-12-12T09:00:00.000Z', why: 'busy', band: [60, 70] })
  assert.deepEqual(after.notPooled[3].band, [60, 70])
  assert.equal(after.notPooled[2].band, null)
  assert.ok(after.notPooled.every((one) => notPooledFault(one) === null))
  const back = sleepListOf(JSON.stringify({ entries: after.entries, notPooled: after.notPooled }))
  assert.equal(back.why, undefined, back.why)
  assert.equal(back.notPooled.length, 7)
})

test('F169 (c), review (cheap 1): the list is written whole: a new file moved into place, never written where it lies', () => {
  const calls = []
  const fs = { mkdirSync: (dir) => calls.push(['mkdir', dir]), writeFileSync: (file, text) => calls.push(['write', file, text]), renameSync: (from, to) => calls.push(['rename', from, to]), rmSync: (file) => calls.push(['rm', file]) }
  writeWhole(join('D:', 'data', 'sleep-bound.json'), 'x\n', { fs, pid: 7 })
  assert.deepEqual(calls, [['mkdir', join('D:', 'data')], ['write', join('D:', 'data', 'sleep-bound.json.7.tmp'), 'x\n'], ['rename', join('D:', 'data', 'sleep-bound.json.7.tmp'), join('D:', 'data', 'sleep-bound.json')]])
  // A move that fails takes its new file away and throws.
  const removed = []
  assert.throws(() => writeWhole(join('D:', 'l.json'), 'y', { fs: { ...fs, renameSync: () => { throw new Error('in use') }, rmSync: (file) => removed.push(file) }, pid: 7 }), /in use/)
  assert.deepEqual(removed, [join('D:', 'l.json.7.tmp')])
})

test('F169 (c): a trial copy (a clone of the main checkout) reads its own data list, never the main checkout\'s', (t) => {
  const root = mkdtempSync(join(os.tmpdir(), 'sleep-trial-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const main = join(root, 'main')
  const trial = join(root, 'trial')
  const run = (cwd, ...args) => {
    const done = spawnSync('git', ['-c', 'commit.gpgsign=false', '-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8', windowsHide: true })
    assert.equal(done.status, 0, `git ${args.join(' ')}: ${done.stderr}`)
    return done.stdout
  }
  spawnSync('git', ['init', '-q', '-b', 'main', main], { windowsHide: true })
  writeFileSync(join(main, '.gitignore'), 'data/\n')
  mkdirSync(join(main, 'test'))
  writeFileSync(join(main, 'test', 'a.test.mjs'), 'A')
  writeFileSync(join(main, 'test', 'b.test.mjs'), 'B')
  run(main, 'add', '-A')
  run(main, 'commit', '-q', '-m', 'main')
  run(root, 'clone', '-q', main, trial)
  const listed = (file, bytes) => `${JSON.stringify({ entries: [entry(file, { hash: contentHash(Buffer.from(bytes)) })] })}\n`
  for (const [folder, file, bytes] of [[main, 'test/a.test.mjs', 'A'], [trial, 'test/b.test.mjs', 'B']]) {
    mkdirSync(join(folder, 'data'), { recursive: true })
    writeFileSync(join(folder, 'data', 'sleep-bound.json'), listed(file, bytes))
  }
  const gitIn = (args) => {
    const done = spawnSync('git', args, { cwd: trial, encoding: 'utf8', windowsHide: true })
    return done.status === 0 ? done.stdout : null
  }
  const plan = sleepPlanHere({ files: ['test/c.test.mjs', 'test/a.test.mjs', 'test/b.test.mjs'], times: new Map([['test/a.test.mjs', 60], ['test/b.test.mjs', 60], ['test/c.test.mjs', 500]]), slots: 12, fenced: true, git: gitIn, cwd: trial })
  assert.deepEqual(plan.sleep, ['test/b.test.mjs'], plan.lines.join('\n'))
  assert.match(plan.lines[0], / in data\)/)
})
