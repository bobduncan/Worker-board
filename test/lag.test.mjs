// The lag recorder (chat 1's brief, 2026-11-27): one line a minute in data/perf/lag.jsonl from the limiter's listings and a probe child;
// old lines dropped after 30 days; spikes per hour while work ran, for the retrospective's eighth row.
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { culpritsOf, isSpike, isWorthWriting, keepRecent, kindsOf, lagLine, lagRecorder, LISTING_GAP_MS, linesOf, loadBetween, nvidiaGpu, probeChild, spikesPerHour, SPIKE_LATE_MS, SPIKE_STALL_MS, threadsBusy, threadsOf } from '../src/lag.mjs'
import { summaryOf } from '../tools/lag-summary.mjs'

const A = 'aaaaaaaa-1111-2222-3333-444444444444'
const chat = { pid: 200, parent: 100, name: 'claude.exe', commandLine: `D:\\claude.exe --resume=${A}`, created: 20, cpuMs: 1000 }
const bash = { pid: 201, parent: 200, name: 'bash.exe', commandLine: null, created: 21, cpuMs: 0 }
const vitest = { pid: 202, parent: 201, name: 'node.exe', commandLine: 'node node_modules/vitest/vitest.mjs run', created: 22, cpuMs: 0 }
const find = { pid: 300, parent: 299, name: 'find.exe', commandLine: null, created: 30, cpuMs: 0 }
const board = { pid: 400, parent: 1, name: 'node.exe', commandLine: 'node server.mjs', created: 40, cpuMs: 0 }
const probe = { pid: 401, parent: 400, name: 'node.exe', commandLine: 'node src/lagProbe.mjs', created: 41, cpuMs: 0 }
const defender = { pid: 500, parent: 1, name: 'MsMpEng.exe', commandLine: null, created: 50, cpuMs: 0 }
const idle = { pid: 0, parent: 0, name: 'System Idle Process', commandLine: null, created: null, cpuMs: 0 }
const found = [
  { ...chat, key: 'c', parentKey: null }, { ...bash, key: 'b', parentKey: 'c' }, { ...vitest, key: 'v', parentKey: 'b' },
  // As the limiter answers: the board itself is left out of `found`; its children name it by its key.
  { ...probe, key: 'p', parentKey: 'o' },
]
const MIN = 60_000
const T0 = Date.parse('2026-11-28T10:00:00Z')
const at = (one, cpuMs) => ({ ...one, cpuMs })

test('lag: the CPU between two listings: each process\'s cores and the whole PC; a reused pid counts from its own start', () => {
  const before = { at: T0, list: [idle, chat, bash, vitest, defender] }
  const after = { at: T0 + MIN, list: [at(idle, 999_999), at(chat, 1000 + 6000), at(bash, 0), at(vitest, 120_000), at(defender, 30_000), { ...find, cpuMs: 60_000 }] }
  const load = loadBetween(before, after, 24)
  assert.equal(load.cores.get(vitest.pid), 2)
  assert.equal(load.cores.get(find.pid), 1, 'born between the listings: from its start')
  assert.equal(load.cores.has(0), false, 'the idle process is no load')
  assert.equal(load.total, Math.round(1000 * (6000 + 120_000 + 30_000 + 60_000) / (MIN * 24)) / 10)
  const reused = { at: T0 + 2 * MIN, list: [{ ...vitest, created: 99, cpuMs: 3000 }] }
  assert.equal(loadBetween(after, reused, 24).cores.get(vitest.pid), 0.05, 'another process on the same pid starts from 0')
  assert.equal(loadBetween(before, { ...after, at: T0 + 10 * MIN }, 24), null, 'too far apart: no numbers')
  assert.equal(loadBetween(after, before, 24), null)
})

test('lag: kinds: a test run, the board, a chat helper, an orphan (F87)', () => {
  const kinds = kindsOf({ found, adopted: [find], boardPids: [board.pid] })
  assert.equal(kinds.get(vitest.pid), 'test run')
  assert.equal(kinds.get(bash.pid), 'chat helper')
  assert.equal(kinds.get(probe.pid), 'board', 'the board\'s child, though the board itself is not in found')
  assert.equal(kinds.get(board.pid), 'board')
  assert.equal(kinds.get(find.pid), 'orphan')
  assert.equal(kinds.get(chat.pid), 'chat', 'a chat\'s own claude.exe runs on every core: it can be the culprit too')
})

test('lag: the minute\'s line names the PC\'s busiest process and whether it is the project\'s; a project one beside it only above half a core', () => {
  const load = { total: 40, cores: new Map([[vitest.pid, 2], [find.pid, 3], [defender.pid, 1.5], [chat.pid, 0.5], [board.pid, 0.25]]) }
  const listing = { list: [chat, bash, vitest, find, board, probe, defender], found, adopted: [find] }
  const line = lagLine({ at: T0, level: 'full', probe: { p99: 15, lateMax: 60, stallMax: 0.3 }, load, listing, gpu: 37, person: { avg: 12.5, max: 40 }, runs: 1, boardPids: [board.pid] })
  assert.deepEqual(line, {
    at: '2026-11-28T10:00:00.000Z', level: 'full', p99: 15, lateMax: 60, stallMax: 0.3, cpu: 40, gpu: 37, person: { avg: 12.5, max: 40 }, runs: 1, work: true, projectCores: 5,
    top: { name: 'find.exe', pid: find.pid, cores: 3, project: true, kind: 'orphan' }, project: null,
  }, 'the board and the chat\'s own CLI are named, never counted as work')
  // The board and a chat's CLI alone (always about a core between them) are no work, and in Low no reason for a line.
  const always = lagLine({ at: T0, level: 'low', load: { total: 5, cores: new Map([[board.pid, 0.7], [chat.pid, 0.8]]) }, listing, boardPids: [board.pid] })
  assert.deepEqual([always.work, always.projectCores, always.top.name], [false, 0, 'claude.exe'])
  assert.equal(isWorthWriting(always), false)
  const busyBoard = lagLine({ at: T0, level: 'full', load: { total: 9, cores: new Map([[board.pid, 2]]) }, listing, boardPids: [board.pid] })
  assert.deepEqual(busyBoard.top, { name: 'node.exe', pid: board.pid, cores: 2, project: true, kind: 'board' }, 'the board is the project\'s when it is the hog')
  // The PC's hog is not the project's: it is named, and the project's busiest beside it only above the floor.
  const probe60 = { p99: 15, lateMax: 60, stallMax: 0.3 }
  const hog = lagLine({ at: T0, level: 'full', probe: probe60, load: { total: 50, cores: new Map([[defender.pid, 6], [vitest.pid, 2]]) }, listing, boardPids: [board.pid] })
  assert.deepEqual([hog.top, hog.project], [{ name: 'MsMpEng.exe', pid: defender.pid, cores: 6, project: false }, { name: 'node.exe', pid: vitest.pid, cores: 2, project: true, kind: 'test run' }])
  const trivial = lagLine({ at: T0, level: 'full', probe: probe60, load: { total: 30, cores: new Map([[defender.pid, 6], [vitest.pid, 0.4]]) }, listing, boardPids: [board.pid] })
  assert.deepEqual([trivial.top.name, trivial.project], ['MsMpEng.exe', null], 'a trivial project process is never blamed')
  const quiet = lagLine({ at: T0, level: 'full', probe: { p99: 15, lateMax: 16, stallMax: 0.3 }, load: { total: 2, cores: new Map([[vitest.pid, 0.2]]) }, listing })
  assert.equal(quiet.work, false)
  assert.equal(lagLine({ at: T0, level: 'full', runs: 2 }).work, true, 'a heavy run that holds a slot is work')
  assert.equal(lagLine({ at: T0, level: 'full', runs: 0 }).work, false)
  const unknown = lagLine({ at: T0, level: 'full' })
  assert.deepEqual([unknown.person, unknown.runs, unknown.work], [null, null, false], 'not known is no number')
})

/** A reading of three threads as os.cpus() gives them; each thread's [busy, idle] ms. */
const reading = (at, ...threads) => ({ at, cpus: threads.map(([user, idle]) => ({ times: { user, nice: 0, sys: 0, idle, irq: 0 } })) })

test('lag: the person\'s threads come from the core map\'s mask, and how busy they were is the average and the busiest of them alone', () => {
  assert.deepEqual(threadsOf(0x00000Fn), [0, 1, 2, 3])
  assert.deepEqual(threadsOf(0x8000000000000011n), [0, 4, 63])
  assert.deepEqual(threadsOf(0n), [])
  const before = reading(T0, [100, 900], [0, 1000], [500, 500])
  const after = reading(T0 + 60_000, [700, 1300], [100, 1900], [1500, 500])
  assert.deepEqual(threadsBusy(before, after, [0, 1]), { avg: 35, max: 60 }, 'thread 2 (100%) is not the person\'s')
  assert.deepEqual(threadsBusy(before, after, [2]), { avg: 100, max: 100 })
  // No number rather than a wrong one.
  assert.equal(threadsBusy(null, after, [0]), null)
  assert.equal(threadsBusy(before, after, []), null, 'no core map')
  assert.equal(threadsBusy(before, after, [0, 3]), null, 'a thread that is not there')
  assert.equal(threadsBusy(before, before, [0]), null, 'no time between them')
  assert.equal(threadsBusy(before, reading(T0 + 60_000, [700, 800], [0, 0], [0, 0]), [0]), null, 'a counter that went back')
  assert.equal(threadsBusy(before, { ...after, at: T0 + LISTING_GAP_MS + 1 }, [0]), null, 'a sleep between them')
})

test('lag: each line has the person\'s threads since the minute before (not across a sleep) and the test runs going; a failed look at the queue is no number', async t => {
  const clock = { now: T0 }
  const readings = [reading(0, [0, 1000]), reading(0, [300, 1700]), reading(0, [300, 2700]), reading(0, [1300, 2700])]
  let n = 0
  const counts = [0, 2, new Error('the queue'), 3]
  const { file, recorder } = await recorderOn(t, {
    now: () => clock.now, probe: async () => ({ ticks: 60, p99: 1, lateMax: 1, stallMax: 0 }), threads: () => [0],
    cpus: () => readings[n].cpus, runs: async () => { const one = counts[n]; if (one instanceof Error) throw one; return one },
  })
  for (const step of [60_000, 60_000, LISTING_GAP_MS + 1]) {
    await recorder.minute()
    clock.now += step
    n += 1
  }
  await recorder.minute()
  const lines = linesOf(await readFile(file, 'utf8'))
  assert.deepEqual(lines.map(one => one.person), [null, { avg: 30, max: 30 }, { avg: 0, max: 0 }, null])
  assert.deepEqual(lines.map(one => one.runs), [0, 2, null, 3])
  assert.deepEqual(lines.map(one => one.work), [false, true, false, true])
})

test('lag: in Low the readings go on, so the first line of Full has its own minute alone', async t => {
  const clock = { now: T0 }
  const readings = [reading(0, [0, 1000]), reading(0, [1000, 1000]), reading(0, [1200, 1800])]
  let n = 0
  let level = 'full'
  const { file, recorder } = await recorderOn(t, { now: () => clock.now, probe: async () => ({ ticks: 60, p99: 1, lateMax: 1, stallMax: 0 }), threads: () => [0], cpus: () => readings[n].cpus, level: () => level })
  for (const next of ['low', 'full']) {
    await recorder.minute()
    clock.now += 60_000
    n += 1
    level = next
  }
  await recorder.minute()
  assert.deepEqual(linesOf(await readFile(file, 'utf8')).map(one => one.person), [null, { avg: 20, max: 20 }], 'no line in Low, and its 100% is in none')
})

test('lag: the server gives the recorder the core map\'s person threads, node\'s own readings, and the running runs of the board\'s view of the queue', async () => {
  const server = await readFile(new URL('../server.mjs', import.meta.url), 'utf8')
  assert.match(server, /personThreads = masks === null \? \[\] : threadsOf\(masks\.person\)/)
  assert.match(server, /cpus: osCpus, threads: \(\) => personThreads,/)
  assert.match(server, /runs: async \(\) => readTestQueue\(\{ tool: await import\('\.\/tools\/one-at-a-time\.mjs'\) \}\)\.filter\(one => one\.state === 'running'\)\.length/)
})

test('lag: a spike is a tick over 40 ms late or a gap over 8 ms in its work; a line without a probe never is', () => {
  assert.equal(isSpike({ lateMax: SPIKE_LATE_MS + 0.1, stallMax: 0 }), true)
  assert.equal(isSpike({ lateMax: SPIKE_LATE_MS, stallMax: SPIKE_STALL_MS }), false, 'an idle PC (16 ms late, 0.3 ms gaps) is no spike')
  assert.equal(isSpike({ lateMax: 16, stallMax: SPIKE_STALL_MS + 0.1 }), true)
  assert.equal(isSpike({ lateMax: null, stallMax: null }), false)
})

test('lag: spikes per hour count only minutes with a probe while work ran', () => {
  const line = (minute, lateMax, work) => ({ at: new Date(T0 + minute * MIN).toISOString(), lateMax, stallMax: 0, work })
  const lines = [line(0, 100, true), line(1, 10, true), line(2, 10, true), line(3, 100, false), { at: new Date(T0).toISOString(), lateMax: null, stallMax: null, work: true }]
  assert.deepEqual(spikesPerHour(lines), { workMinutes: 3, spikes: 1, perHour: 20 })
  assert.deepEqual(spikesPerHour([]), { workMinutes: 0, spikes: 0, perHour: null })
})

test('lag: the culprits of the spikes, most first: the PC\'s busiest, by its kind when it is the project\'s', () => {
  const spike = top => ({ lateMax: 100, stallMax: 0, top })
  assert.deepEqual(culpritsOf([spike({ name: 'find.exe', project: true, kind: 'orphan', cores: 3 }), spike({ name: 'find.exe', project: true, kind: 'orphan', cores: 3 }), spike({ name: 'MsMpEng.exe', project: false, cores: 2 }), { lateMax: 1, stallMax: 0, top: { name: 'x', project: true, kind: 'other', cores: 1 } }]), [
    { kind: 'orphan', name: 'find.exe', spikes: 2 }, { kind: 'not the project', name: 'MsMpEng.exe', spikes: 1 },
  ])
  // A 0.15-core chat on top of a driver's spike explains nothing.
  assert.deepEqual(culpritsOf([spike({ name: 'claude.exe', project: true, kind: 'chat', cores: 0.15 })]), [{ kind: 'none clear', name: 'none clear', spikes: 1 }])
})

test('lag: rotation drops lines older than 30 days and rows that are no line', () => {
  const now = T0
  const old = JSON.stringify({ at: new Date(now - 31 * 24 * 60 * MIN).toISOString() })
  const recent = JSON.stringify({ at: new Date(now - 29 * 24 * 60 * MIN).toISOString() })
  assert.deepEqual(keepRecent(`${old}\n${recent}\nnot json\n`, now), { text: `${recent}\n`, dropped: 2 })
  assert.deepEqual(keepRecent(`${old}\n`, now), { text: '', dropped: 1 })
  assert.deepEqual(linesOf(`${old}\n${recent}\n`, { from: now - 30 * 24 * 60 * MIN }).length, 1)
})

async function recorderOn(t, options) {
  const dir = await mkdtemp(join(tmpdir(), 'lag-'))
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))
  const file = join(dir, 'perf', 'lag.jsonl')
  return { file, recorder: lagRecorder({ file, cores: 24, boardPids: [board.pid], ...options }) }
}

test('lag: the recorder writes a line a minute in Full; in Low no probe, and a line only when the project used over a core', async t => {
  const clock = { now: T0 }
  let level = 'full'
  let probes = 0
  let gpus = 0
  const { file, recorder } = await recorderOn(t, { now: () => clock.now, level: () => level, probe: async () => { probes += 1; return { p99: 15, lateMax: 50, stallMax: 0.2 } }, gpu: async () => { gpus += 1; return 12 } })
  recorder.hear({ at: clock.now - MIN, list: [chat, bash, vitest, board, probe], found, adopted: [] })
  recorder.hear({ at: clock.now, list: [chat, bash, at(vitest, 30_000), board, probe], found, adopted: [] })
  const line = await recorder.minute()
  assert.equal(line.top.name, 'node.exe')
  assert.equal(line.top.kind, 'test run')
  assert.equal(line.gpu, 12)
  level = 'low'
  clock.now += MIN
  recorder.hear({ at: clock.now, list: [chat, bash, at(vitest, 40_000), board, probe], found, adopted: [] })
  assert.equal(await recorder.minute(), null, 'Low, the project quiet (1/6 core): nothing written')
  assert.equal(gpus, 1, 'no nvidia-smi for a minute that writes no line')
  clock.now += MIN
  recorder.hear({ at: clock.now, list: [chat, bash, at(vitest, 40_000), board, probe, { ...find, cpuMs: 90_000 }], found, adopted: [find] })
  const inGame = await recorder.minute()
  assert.equal(probes, 1, 'the probe never runs in Low')
  assert.deepEqual([inGame.level, inGame.p99, inGame.top.name, inGame.top.kind], ['low', null, 'find.exe', 'orphan'])
  const lines = linesOf(await readFile(file, 'utf8'))
  assert.equal(lines.length, 2)
})

test('lag: with no fresh listing the line has no CPU numbers; a failing probe or GPU gives null, never a missing line', async t => {
  const clock = { now: T0 }
  const { recorder } = await recorderOn(t, { now: () => clock.now, probe: async () => { throw new Error('child gone') }, gpu: async () => { throw new Error('no gpu') } })
  recorder.hear({ at: T0 - 10 * MIN, list: [chat], found: [], adopted: [] })
  const line = await recorder.minute()
  assert.equal(line, null, 'no probe and no load: nothing to write')
  const { recorder: second } = await recorderOn(t, { now: () => clock.now, probe: async () => ({ p99: 15, lateMax: 16, stallMax: 0.2 }), gpu: async () => { throw new Error('no gpu') } })
  second.hear({ at: T0 - 10 * MIN, list: [chat], found: [], adopted: [] })
  const stale = await second.minute()
  assert.deepEqual([stale.cpu, stale.gpu, stale.top, stale.p99], [null, null, null, 15])
})

test('lag: the recorder drops old lines at its first minute and once a day after', async t => {
  const clock = { now: T0 }
  const { file, recorder } = await recorderOn(t, { now: () => clock.now, probe: async () => ({ p99: 15, lateMax: 16, stallMax: 0.2 }) })
  await recorder.minute()
  const old = JSON.stringify({ at: new Date(T0 - 40 * 24 * 60 * MIN).toISOString() })
  await writeFile(file, `${old}\n${await readFile(file, 'utf8')}`)
  clock.now += MIN
  await recorder.minute()
  assert.equal(linesOf(await readFile(file, 'utf8')).length, 3, 'not again within the day')
  clock.now += 24 * 60 * MIN
  await recorder.minute()
  assert.equal(linesOf(await readFile(file, 'utf8')).length, 3, 'the old line went, the new one came')
  assert.ok(!(await readFile(file, 'utf8')).includes(old))
})

test('lag: the retrospective\'s row: this week beside last week, marked better or worse', () => {
  const to = T0
  const line = (daysAgo, lateMax) => JSON.stringify({ at: new Date(to - daysAgo * 24 * 60 * MIN).toISOString(), lateMax, stallMax: 0, work: true, top: { name: 'node.exe', project: true, kind: 'test run', cores: 2 } })
  const text = [line(1, 100), line(1, 10), line(1, 10), line(1, 10), line(8, 100), line(8, 100), line(8, 10), line(8, 10)].join('\n')
  const summary = summaryOf(text, to)
  assert.equal(summary.row, '| lag spikes per hour while work ran | 15 (1 in 0.1 h) [+] | 30 (2 in 0.1 h) |')
  assert.deepEqual(summary.culprits, [{ kind: 'test run', name: 'node.exe', spikes: 1 }])
  assert.equal(summaryOf('', to).row, '| lag spikes per hour while work ran | not measured | not measured |')
})

test('lag: the GPU from nvidia-smi; with none it is null and never asked again', async () => {
  let calls = 0
  const answer = (error, stdout) => (_cmd, _args, _opts, done) => { calls += 1; done(error, stdout) }
  assert.equal(await nvidiaGpu({ run: answer(null, '37\n') })(), 37)
  const missing = nvidiaGpu({ run: answer(Object.assign(new Error('not found'), { code: 'ENOENT' })) })
  assert.equal(await missing(), null)
  assert.equal(await missing(), null)
  assert.equal(calls, 2, 'the missing one was asked once')
})

test('lag: the probe child measures a second and answers, and is started again after it died', async t => {
  const child = probeChild()
  t.after(() => child.stop())
  const first = await child.run()
  assert.ok(first.ticks >= 50 && first.ticks <= 60, `${first.ticks} ticks`)
  assert.ok(Number.isFinite(first.p99) && Number.isFinite(first.lateMax) && Number.isFinite(first.stallMax))
  child.stop()
  const again = await child.run()
  assert.ok(again.ticks >= 50)
})
