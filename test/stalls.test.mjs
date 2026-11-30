// B934 (X93 on 2026-11-02): the board's stall log. A delay of its event loop over 2 s, and a work call answered after 2 s,
// is written with the requests and the board's own jobs that ran then (the real case: 16:40:15 Worker 5's save-log
// answered after 12.6 s at its hand-over, nothing named what the board did); a delay of 1.5 s is none; the file keeps
// the newest 50. The rule board-slow cites the newest stalls: boardDeaf.test.mjs.

import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { loopRecord } from '../src/loops.mjs'
import { rebuildMarks, withHolds } from '../src/rebuildMarks.mjs'
import { DELAY_MS, MOST_STALLS, STALL_MS, stallLog, watchLoop } from '../src/stalls.mjs'
import { stallOf, stallWords } from '../src/stallWords.mjs'

const at = (h, m, s = 0) => new Date(2026, 10, 2, h, m, s).getTime()

/** A clock the test moves by hand. */
function fakeClock(start) {
  let now = start
  return { now: () => now, move: ms => { now += ms } }
}

test('a stall of the loop over 2 s is logged with the request and the job that ran then; one of 1.5 s is not', async () => {
  const clock = fakeClock(at(16, 40, 0))
  const log = stallLog({ now: clock.now })
  // Worker 5's save-log at its hand-over, and the chat log the board writes beside it.
  const call = log.begin('request', 'work save-log by Worker 5')
  const job = log.begin('job', 'chat log of Worker 5 (copy)')
  const from = clock.now()
  clock.move(1500 + 500)
  assert.equal(log.tick(from, clock.now(), 500), null, 'a delay of 1.5 s is no stall')
  const again = clock.now()
  clock.move(12_600 + 500)
  call()
  job()
  const stall = log.tick(again, clock.now(), 500)
  assert.deepEqual(stall, { at: clock.now(), ms: 12_600, kind: 'loop', requests: ['work save-log by Worker 5'], jobs: ['chat log of Worker 5 (copy)'] })
  assert.deepEqual(log.recent(), [stall])
})

test('a stall names what ended during it and what still runs, but not what ended before it', () => {
  const clock = fakeClock(at(16, 48, 0))
  const log = stallLog({ now: clock.now })
  log.begin('job', 'the supervisor\'s sweep')()
  clock.move(5000)
  const from = clock.now()
  const rebuild = log.begin('job', 'state rebuild')
  const take = log.begin('request', 'POST /api/bridge/take')
  clock.move(3000)
  rebuild()
  clock.move(4000)
  const stall = log.tick(from, clock.now(), 500)
  assert.deepEqual([stall.requests, stall.jobs], [['POST /api/bridge/take'], ['state rebuild']])
  take()
})

test('a work call answered after 2 s is a stall of its own, with the jobs beside it; one in 2 s is not; its chat is named once known', () => {
  const clock = fakeClock(at(16, 49, 51))
  const log = stallLog({ now: clock.now })
  const end = log.begin('request', 'work take by session 82d5e5c6')
  end.as('work take by Worker 2')
  const other = log.begin('request', 'work next by Worker 3')
  const handover = log.begin('job', 'hand-over Worker 2 (turn-ended)')
  const begun = clock.now()
  clock.move(STALL_MS)
  assert.equal(log.slowCall('work take by Worker 2', begun, clock.now()), null)
  clock.move(8700)
  handover()
  end()
  const stall = log.slowCall('work take by Worker 2', begun, clock.now())
  assert.deepEqual(stall, { at: clock.now(), ms: 10_700, kind: 'call', call: 'work take by Worker 2', requests: ['work next by Worker 3'], jobs: ['hand-over Worker 2 (turn-ended)'] })
  other()
})

test('the file stays small: the newest 50 stalls, read again at the next start', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'stalls-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'data', 'stalls.json')
  const clock = fakeClock(at(17, 0))
  const log = stallLog({ now: clock.now, file })
  for (let n = 0; n < MOST_STALLS + 10; n += 1) {
    const from = clock.now()
    clock.move(3000 + n)
    log.tick(from, clock.now())
  }
  await log.saved()
  const kept = JSON.parse(await readFile(file, 'utf8')).stalls
  assert.equal(kept.length, MOST_STALLS)
  assert.equal(kept.at(-1).ms, 3000 + MOST_STALLS + 9)
  assert.equal(kept[0].ms, 3010)
  const again = stallLog({ now: clock.now, file })
  await again.load()
  assert.deepEqual(again.recent(), kept)
})

test('the loop\'s watch: a timer run 2.6 s late is a stall, one 1 s late is not', () => {
  const clock = fakeClock(at(16, 37, 20))
  const log = stallLog({ now: clock.now })
  let tick = null
  const stop = watchLoop(log, { every: 500, now: clock.now, setTimer: fn => { tick = fn; return 1 }, clearTimer: () => { tick = null } })
  clock.move(500)
  tick()
  clock.move(1500)
  tick()
  assert.deepEqual(log.recent(), [])
  const job = log.begin('job', 'measure')
  clock.move(3100)
  tick()
  job()
  assert.deepEqual(log.recent().map(one => [one.ms, one.jobs]), [[2600, ['measure']]])
  stop()
  assert.equal(tick, null)
})

test('the loops run through the log: a loop that ran during a stall is named', async () => {
  const clock = fakeClock(at(16, 40, 0))
  const log = stallLog({ now: clock.now })
  const loops = loopRecord({ now: clock.now, track: (name, fn) => log.track('job', name, fn) })
  const from = clock.now()
  await loops.run('sweep', async () => { clock.move(6000) })
  assert.deepEqual(log.tick(from, clock.now()).jobs, ['sweep'])
  assert.equal(loops.all()[0].lastOk, clock.now())
})

test('B1638, the 15:26:06 case: a stall is saved with its holder, or with none; it stays after 10 min and a restart; an old one is not known', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'stalls-held-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'data', 'stalls.json')
  // The log of before B1638: the stall of 3.55 s whose holder was never kept.
  const old = { at: new Date(2026, 10, 30, 15, 26, 6).getTime(), ms: 3550, kind: 'loop', requests: [], jobs: ['cpu', 'state rebuild'] }
  await mkdir(join(dir, 'data'))
  await writeFile(file, JSON.stringify({ stalls: [old] }))
  const clock = fakeClock(at(16, 0))
  let mono = 0
  const marks = rebuildMarks({ now: clock.now, clock: () => mono })
  const log = stallLog({ now: clock.now, file, blocks: marks.blocks })
  await log.load()
  // A rule of sync's holds the loop 2.4 s, and the timer runs late after it.
  const from = clock.now()
  marks.job('sync').sync('watch rule stale-checkpoint', () => { clock.move(2900); mono += 2400 })
  const first = log.tick(from, clock.now(), 500)
  assert.deepEqual(first.held, { part: 'watch rule stale-checkpoint', ms: 2400, job: 'sync' })
  // A minute later another job holds it, none that the marks time.
  clock.move(60_000)
  const next = clock.now()
  clock.move(3500)
  const second = log.tick(next, clock.now(), 500)
  assert.equal(second.held, null, 'none is an answer')
  await log.saved()
  const saved = JSON.parse(await readFile(file, 'utf8')).stalls
  assert.deepEqual(saved.map(one => one.held), [undefined, { part: 'watch rule stale-checkpoint', ms: 2400, job: 'sync' }, null])
  assert.equal('held' in saved[0], false)
  // 10 minutes later the marks know nothing of either (and a block now lies where the second stall was): each read answers the same.
  clock.move(11 * 60_000)
  marks.job('sync').block('view', 150)
  assert.deepEqual(marks.blocks().map(one => one.part), ['view'])
  assert.deepEqual(log.recent(), saved)
  // And after a restart, where the marks are empty; the stall of before B1638 stays not known.
  const again = stallLog({ now: clock.now, file, blocks: rebuildMarks().blocks })
  await again.load()
  assert.deepEqual(again.recent(), saved)
  again.tick(clock.now() - 4000, clock.now(), 500)
  await again.saved()
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')).stalls.slice(0, 3), saved, 'the next stall\'s write keeps them')
  // An answer is never made anew, also "none" when a block would fit it now.
  const fits = [{ part: 'json', at: second.at - 3000, ms: 2900 }]
  assert.deepEqual(withHolds([first, second], fits), [first, second])
  // In words: the holder, none, or nothing said.
  const words = saved.map(one => stallWords(stallOf(one), () => '15:26'))
  assert.deepEqual(words, [
    '15:26 3.5 s the loop blocked (jobs: cpu, state rebuild)',
    "15:26 2.4 s the loop blocked (held by sync's watch rule stale-checkpoint 2.4 s)",
    '15:26 3.0 s the loop blocked (held by no timed part)',
  ])
})

test('B1638, chat 1\'s review: a part that ended in the millisecond the timer last ran is never blamed for the hold after it', () => {
  const clock = fakeClock(at(16, 0))
  let mono = 0
  const marks = rebuildMarks({ now: clock.now, clock: () => mono })
  const log = stallLog({ now: clock.now, blocks: marks.blocks })
  // Sync's rules run right before the timers: the rule's block ends, and the timer runs in the same millisecond.
  const from = clock.now()
  marks.job('sync').sync('watch rule stale-checkpoint', () => { clock.move(3000); mono += 3000 })
  const ran = clock.now()
  assert.deepEqual(log.tick(from, ran, 500).held, { part: 'watch rule stale-checkpoint', ms: 3000, job: 'sync' })
  // What queued up meanwhile holds the loop 2.9 s, in no timed part.
  clock.move(2900)
  assert.equal(log.tick(ran, clock.now(), 500).held, null)
  // The same for a delay of 1.2 s; and with a short part of its own in it, that part holds it, not the longer one before it.
  for (const part of [null, 'json']) {
    const again = clock.now()
    marks.job('sync').sync('view', () => { clock.move(1900); mono += 1900 })
    const then = clock.now()
    log.tick(again, then, 500)
    clock.move(1700)
    if (part !== null) marks.after(part, 200)
    log.tick(then, clock.now(), 500)
    assert.deepEqual(log.delaysDuring(then, clock.now()).map(one => [one.ms, one.held]), [[1200, part === null ? null : { part, ms: 200 }]])
  }
})

test('B1638: a delay of 1 to 2 s is kept with its holder and the jobs then, for the sync run\'s line, and is no stall; a sleep is neither', () => {
  const clock = fakeClock(at(16, 0))
  let mono = 0
  const marks = rebuildMarks({ now: clock.now, clock: () => mono })
  const log = stallLog({ now: clock.now, blocks: marks.blocks })
  const job = log.begin('job', 'sync')
  const begun = clock.now()
  clock.move(DELAY_MS + 500)
  assert.equal(log.tick(begun, clock.now(), 500), null)
  assert.deepEqual(log.delaysDuring(begun, clock.now()), [], 'a delay of 1 s is none')
  const from = clock.now()
  marks.job('sync').sync('view', () => { clock.move(1900); mono += 1400 })
  assert.equal(log.tick(from, clock.now(), 500), null, 'a delay of 1.4 s is no stall')
  const at1 = clock.now()
  job()
  const late = { at: at1, ms: 1400, held: { part: 'view', ms: 1400, job: 'sync' }, jobs: ['sync'] }
  assert.deepEqual(log.delaysDuring(begun, at1), [late])
  clock.move(60_000)
  const other = clock.now()
  clock.move(3000)
  assert.equal(log.tick(other, clock.now(), 500).ms, 2500)
  assert.deepEqual(log.delaysDuring(begun, at1), [late], 'only those of that time')
  assert.deepEqual(log.delaysDuring(begun, clock.now()), [late, { at: clock.now(), ms: 2500, held: null, jobs: [] }], 'a stall is a delay too')
  assert.deepEqual(log.recent().map(one => one.ms), [2500])
  // A delay that ended in the millisecond a time begins, or that could begin only as it ends, is not of that time: a hold makes the
  // timer and sync's own due together, so sync begins as the delay before it ends.
  assert.deepEqual(log.delaysDuring(clock.now(), clock.now() + 1000), [])
  assert.deepEqual(log.delaysDuring(other - 1000, other), [])
  // A clock jump of 6 s in a delay of 1.5 s, and a night: no delay, and only the night is written.
  const jump = clock.now()
  clock.move(2000)
  assert.equal(log.tick(jump, clock.now(), 500, 8000), null)
  const night = clock.now()
  clock.move(8 * 60 * 60_000)
  assert.equal(log.tick(night, clock.now(), 500).kind, 'sleep')
  assert.deepEqual(log.delaysDuring(jump, clock.now()), [])
})

test('a stall that is not whole is not kept', () => {
  assert.equal(stallOf({ at: 1, ms: 2, kind: 'other' }), null)
  assert.equal(stallOf({ at: 1, kind: 'loop' }), null)
  assert.deepEqual(stallOf({ at: 1, ms: 2500, kind: 'loop', requests: ['a', 3, ''], jobs: 'b' }), { at: 1, ms: 2500, kind: 'loop', requests: ['a'], jobs: [] })
  // B1638: a holder that is not whole is none saved: not known, never "none".
  assert.equal('held' in stallOf({ at: 1, ms: 2500, kind: 'loop', held: { part: 'json' } }), false)
  assert.equal('held' in stallOf({ at: 1, ms: 2500, kind: 'call', call: 'x', held: null }), false)
  assert.equal(stallWords({ at: at(9, 5, 7), ms: 2049, kind: 'loop', requests: [], jobs: [] }, ms => new Date(ms).toTimeString().slice(0, 8)), '09:05:07 2.0 s the loop blocked, nothing named')
})
