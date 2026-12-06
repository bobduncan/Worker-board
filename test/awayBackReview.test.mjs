// Away part 6, go-live 1: the early core review's fix round (.claude/plans/review-away6-golive1-2026-12-05.md, chat 1's decision 22:12).
// One test per fix (big 1-6, small 7, 8, 9, 10, 12, 13, 14); each fails with its fix reverted (the revert proofs and the mutants in
// .claude/overview/chat4/away6-mutants.mjs). A clock of their own, fake readers; no PowerShell, no board of the person's.

import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { NEWER_BEING_MADE, NOT_READ, NOT_SAVED, awayBackKeeper, awayBackRecords, threadedSleepRead } from '../src/awayBack.mjs'
import { OLD_REASONS, awaySummary, goLivesOf, keptSummaryOf, workersOf } from '../src/awaySummary.mjs'
import { RETELL_FIRST_MS, cpuLimiter } from '../src/cpu.mjs'
import { EVENT_LOG, KERNEL_GENERAL, KERNEL_POWER, OFF_AT_END, TROUBLESHOOTER, pcOf } from '../src/sleepLog.mjs'
import { awayBackRoutes, createBoard } from '../server.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const MIN = 60_000
const HOUR = 60 * MIN
const NOW7 = 1_800_000_000_000
const at = (h, m = 0) => new Date(2026, 11, 3, h, m).getTime()
const FROM = at(9)
const TO = at(17)
const ENDED = { since: FROM, who: 'p', until: null, at: TO, how: 'off', by: 'q' }
const EMPTY_LOG = async () => ({ ok: true, oldest: 0, events: [] })
const busy = code => Object.assign(new Error(code), { code })
const line = one => JSON.stringify(one)

async function within(fn) {
  const dir = await mkdtemp(join(tmpdir(), 'away6-review-'))
  try {
    await fn(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
const keptFile = dir => join(dir, 'away-back.json')
const summaryOf = (more = {}) => ({ ...awaySummary(ENDED, {}, TO + 1), ...more })

// ---- Big 1: a held read is tried again, never "none kept"

test('review 1: a read of away-back.json that Windows holds for a moment is tried again: the kept summary and its Seen stay, nothing is rebuilt', () => within(async dir => {
  const file = keptFile(dir)
  await writeFile(file, `${line(summaryOf({ seen: TO + 5, pc: { lines: [], noSleepSeen: true, notKnown: null, readAt: TO } }))}\n`)
  let reads = 0
  let builds = 0
  const keeper = awayBackKeeper({
    file, now: () => TO + HOUR, readPc: EMPTY_LOG, records: async () => { builds += 1; return {} },
    read: async path => { reads += 1; if (reads === 1) throw busy('EBUSY'); return readFile(path, 'utf8') },
  })
  assert.equal(await keeper.hear(ENDED), false)
  assert.equal(reads, 2, 'tried again within the one hearing')
  assert.equal(builds, 0, 'not rebuilt')
  assert.equal(JSON.parse(await readFile(file, 'utf8')).seen, TO + 5, 'the Seen on disk stands')
  assert.equal((await keeper.view()).seen, TO + 5)
}))

test('review 1: a read that keeps failing builds nothing, caches nothing, and the next call reads again', () => within(async dir => {
  const file = keptFile(dir)
  await writeFile(file, `${line(summaryOf({ seen: TO + 5 }))}\n`)
  let fail = true
  let builds = 0
  const logged = []
  const keeper = awayBackKeeper({
    file, now: () => TO, readPc: EMPTY_LOG, log: one => logged.push(one), records: async () => { builds += 1; return {} },
    read: async path => { if (fail) throw busy('EIO'); return readFile(path, 'utf8') },
  })
  assert.equal(await keeper.hear(ENDED), null, 'R2: nothing kept because a read failed')
  assert.equal(await keeper.view(), null)
  assert.equal(builds, 0)
  fail = false
  assert.equal((await keeper.view()).seen, TO + 5, 'read again, not cached as none')
  assert.ok(logged.some(one => /EIO/.test(one)))
}))

// ---- Big 2: a PC line left null is filled at the next hearing

test('review 2: a kept summary whose PC line never came (the board stopped) gets its read at the next hearing, without a rebuild', () => within(async dir => {
  const file = keptFile(dir)
  await writeFile(file, `${line(summaryOf({ seen: TO + 5 }))}\n`)
  let builds = 0
  const keeper = awayBackKeeper({ file, now: () => TO + HOUR, readPc: EMPTY_LOG, records: async () => { builds += 1; return {} } })
  assert.equal(await keeper.hear(ENDED), true)
  const kept = JSON.parse(await readFile(file, 'utf8'))
  assert.deepEqual([builds, kept.seen, kept.pc.noSleepSeen], [0, TO + 5, true])
  assert.equal(await keeper.hear(ENDED), false, 'filled: nothing more to do')
}))

// ---- Big 3: a sleep without its gap line yet

test('review 3: the board\'s last look 8 hours before the end and no gap line yet: those hours are no worker minutes and not "recorded"', () => {
  const history = [line({ at: at(8), chat: 'Worker 1', state: 'free' }), line({ at: at(8), chat: 'Worker 2', state: 'waiting' })].join('\n')
  const found = workersOf(history, FROM, TO, { aliveAt: TO - 8 * HOUR, names: ['Worker 1', 'Worker 2'] })
  assert.deepEqual([found.known, found.freeMinutes, found.waitingMinutes, found.recordedMinutes], [true, 0, 0, 0])
  const half = workersOf(history, FROM, TO, { aliveAt: at(13), names: ['Worker 1', 'Worker 2'] })
  assert.deepEqual([half.freeMinutes, half.waitingMinutes, half.recordedMinutes], [240, 240, 240])
  const made = awaySummary(ENDED, { history, aliveAt: TO - 8 * HOUR, workers: ['Worker 1', 'Worker 2'] }, TO)
  assert.equal(made.workers.freeMinutes, 0, 'the summary passes the last look on')
})

// ---- Big 4: only the workers the board lists

test('review 4: a worker that left the board\'s list keeps no state: only listed workers count; an unreadable list is not known', () => {
  const history = [line({ at: at(8), chat: 'Worker 1', state: 'free' }), line({ at: at(8), chat: 'Worker 7', state: 'free' })].join('\n')
  assert.equal(workersOf(history, FROM, TO, { names: ['Worker 1'] }).freeMinutes, 480)
  assert.equal(awaySummary(ENDED, { history, workers: ['Worker 1'] }, TO).workers.freeMinutes, 480)
  assert.equal(awaySummary(ENDED, { history, workers: null }, TO).workers.known, false)
})

// ---- Big 5: the PC down at the end of Away

test('review 5: a start with its unexpected end after the end of Away and an empty window: a restart line and "not known", never "no sleep seen"', () => {
  const events = [
    { provider: KERNEL_GENERAL, id: 12, at: TO + HOUR }, { provider: KERNEL_POWER, id: 41, at: TO + HOUR + 20_000 }, { provider: EVENT_LOG, id: 6008, at: TO + HOUR + 40_000 },
  ].map(one => ({ sleepAt: null, wakeAt: null, ...one }))
  const pc = pcOf({ ok: true, oldest: 0, events }, { from: FROM, to: TO })
  assert.deepEqual([pc.noSleepSeen, pc.notKnown], [false, OFF_AT_END])
  assert.deepEqual(pc.lines, [{ kind: 'restart', at: TO + HOUR, unexpected: true, stoppedAt: null, afterEnd: true }])
  // A clean stop after the end before that start: the PC ran to the end; nothing changes.
  const clean = pcOf({ ok: true, oldest: 0, events: [{ provider: KERNEL_GENERAL, id: 13, at: TO + MIN, sleepAt: null, wakeAt: null }, ...events.slice(0, 1)] }, { from: FROM, to: TO })
  assert.deepEqual([clean.noSleepSeen, clean.lines], [true, []])
})

// ---- Big 6: the wiring and the routes

test('review 6: the keeper only on the mode-writer board, heard only for a kept end', async () => {
  const server = await readFile(join(HERE, '..', 'server.mjs'), 'utf8')
  assert.match(server, /const awayBack = heavyMode === null \? null : awayBackKeeper\(/)
  // R2: the hearing's answer goes back to the limiter (null: told again), never `void`.
  assert.match(server, /onEnded: ended => awayBack\?\.hear\(ended\),/)
  // Go-live 2: the demo's made-up keeper stands in only on the demo (demoBack is null elsewhere).
  assert.match(server, /\.\.\.awayBackRoutes\(demoBack \?\? awayBack\)/)
  assert.match(server, /let demoBack = null\n/)
})

test('review 6: without a keeper GET gives null and Seen 409; with one, Seen passes the body on', async () => {
  const none = awayBackRoutes(null)
  assert.equal(await none.awayBack(), null)
  assert.deepEqual(await none.awayBackSeen({ to: 5 }), { ok: false, status: 409, why: "Only the PC's first board keeps the summary of an Away." })
  const heard = []
  const some = awayBackRoutes({ view: async () => ({ to: 5 }), seen: async body => { heard.push(body); return { ok: true, result: {} } } })
  assert.deepEqual(await some.awayBack(), { to: 5, building: false })
  await some.awayBackSeen({ to: 5 })
  assert.deepEqual(heard, [{ to: 5 }])
})

const TOKEN = 'f'.repeat(64)
function get(port, path, token) {
  return new Promise((done, fail) => {
    const req = request({ host: '127.0.0.1', port, path, headers: token ? { 'X-Board-Token': token } : {} }, res => {
      let text = ''
      res.on('data', chunk => { text += chunk })
      res.on('end', () => done({ status: res.statusCode, text }))
    })
    req.on('error', fail)
    req.end()
  })
}

test('review 6: GET /api/away-back needs the page\'s token: without it 403 and the keeper is not asked; with it the summary', async () => {
  let asked = 0
  const server = createBoard({ token: TOKEN, getState: async () => ({}), say: async () => ({ ok: true, message: {} }), awayBack: async () => { asked += 1; return { to: 7 } } })
  await new Promise(done => server.listen(0, '127.0.0.1', done))
  try {
    const port = server.address().port
    assert.deepEqual(await get(port, '/api/away-back', null).then(one => one.status), 403)
    assert.equal(asked, 0)
    const answer = await get(port, '/api/away-back', TOKEN)
    assert.deepEqual([answer.status, JSON.parse(answer.text)], [200, { to: 7 }])
  } finally {
    await new Promise(done => server.close(done))
  }
})

// ---- Small 7: a summary only for an end cpu.json holds

test('review 7: an end whose save failed is not told; it is told once the save took, and a kept end is told at the start', () => within(async dir => {
  const clock = { now: NOW7 }
  const told = []
  let fail = false
  const save = async (...args) => { if (fail) throw busy('EIO'); const { saveLevel } = await import('../src/cpu.mjs'); return saveLevel(...args) }
  const make = () => cpuLimiter({
    file: join(dir, 'cpu.json'), platform: 'win32', cores: 8, sessions: async () => [], now: () => clock.now, awayHere: true, save,
    processes: { list: async () => [], set: async changes => changes.map(one => one.pid) }, onEnded: one => told.push(one),
  })
  const limiter = make()
  await limiter.away({ on: true }, 'p')
  fail = true
  clock.now = NOW7 + HOUR
  await limiter.away({ on: false }, 'q')
  assert.deepEqual(told, [], 'not kept: not told')
  fail = false
  await limiter.apply()
  assert.deepEqual(told.map(one => [one.at, one.how]), [[NOW7 + HOUR, 'off']])
  await limiter.apply()
  assert.equal(told.length, 1, 'told once')
  const again = []
  await cpuLimiter({ file: join(dir, 'cpu.json'), platform: 'win32', cores: 8, sessions: async () => [], now: () => clock.now, onEnded: one => again.push(one) }).ready()
  assert.deepEqual(again.map(one => one.at), [NOW7 + HOUR], 'a restarted board tells the kept end')
}))

test('review 7: a kept Away dropped at a start whose save fails is never told; the next start drops it once and tells that one', () => within(async dir => {
  const file = join(dir, 'cpu.json')
  await writeFile(file, line({ level: 'low', at: 5, away: { since: NOW7, who: 'p', until: null, weekStopAt: null } }))
  const boot = async (now, fails) => {
    const told = []
    await cpuLimiter({
      file, platform: 'win32', cores: 8, sessions: async () => [], now: () => now, awayHere: true, onEnded: one => told.push(one),
      save: async (...args) => { if (fails) throw busy('EIO'); const { saveLevel } = await import('../src/cpu.mjs'); return saveLevel(...args) },
    }).ready()
    return told
  }
  assert.deepEqual(await boot(NOW7 + HOUR, true), [])
  assert.deepEqual((await boot(NOW7 + 2 * HOUR, false)).map(one => [one.at, one.how]), [[NOW7 + 2 * HOUR, 'dropped']])
}))

// ---- Small 8: Away on while on

test('review 8: Away switched on while on keeps its start and who; one whose until passed ends by it first', () => within(async dir => {
  const clock = { now: NOW7 }
  const told = []
  const limiter = cpuLimiter({
    file: join(dir, 'cpu.json'), platform: 'win32', cores: 8, sessions: async () => [], now: () => clock.now, awayHere: true,
    processes: { list: async () => [], set: async changes => changes.map(one => one.pid) }, onEnded: one => told.push(one),
  })
  await limiter.away({ on: true, until: NOW7 + 9 * HOUR }, 'p')
  clock.now = NOW7 + HOUR
  await limiter.away({ on: true, until: NOW7 + 10 * HOUR }, 'q')
  assert.deepEqual([limiter.view().away.since, limiter.view().away.who, limiter.view().away.until], [NOW7, 'p', NOW7 + 10 * HOUR])
  assert.deepEqual(told, [])
  clock.now = NOW7 + 10 * HOUR + 5_000
  await limiter.away({ on: true }, 'r')
  assert.deepEqual(told.map(one => [one.since, one.at, one.how]), [[NOW7, NOW7 + 10 * HOUR, 'until']])
  assert.deepEqual([limiter.view().away.since, limiter.view().away.who], [NOW7 + 10 * HOUR + 5_000, 'r'])
}))

// ---- Small 9: a broken line in the window

test('review 9: a line that cannot be read and may lie in the window makes the count not known; one well before it does not', () => {
  const ok = ms => line({ at: new Date(ms).toISOString(), branch: 'b', result: 'landed' })
  assert.equal(goLivesOf([ok(at(8)), ok(at(10)), '{"at":"2026-12', ok(at(12))].join('\n'), FROM, TO).known, false)
  assert.equal(goLivesOf([ok(at(10)), '{"at":"2026-12'].join('\n'), FROM, TO).known, false, 'the last line torn')
  const before = goLivesOf([ok(at(6)), '{"torn', ok(at(7)), ok(at(10))].join('\n'), FROM, TO)
  assert.deepEqual([before.known, before.landed], [true, 1])
  const history = [line({ at: at(8), chat: 'Worker 1', state: 'free' }), '{"at":17', line({ at: at(18), chat: 'Worker 1', state: 'working' })].join('\n')
  assert.equal(workersOf(history, FROM, TO, { names: ['Worker 1'] }).known, false)
})

// ---- Small 10: the wake event comes after the first read

test('review 10: a sleep without its wake is read once more a little later; the second read\'s wake makes "slept from-to"', () => within(async dir => {
  const asleep = { provider: KERNEL_POWER, id: 42, at: at(15), sleepAt: null, wakeAt: null }
  const woke = { provider: TROUBLESHOOTER, id: 1, at: TO + HOUR + 20_000, sleepAt: at(15), wakeAt: TO + HOUR }
  let reads = 0
  const waits = []
  const keeper = awayBackKeeper({
    file: keptFile(dir), now: () => TO + HOUR, records: async () => ({}), wait: async ms => { waits.push(ms) },
    readPc: async () => { reads += 1; return { ok: true, oldest: 0, events: reads === 1 ? [asleep] : [asleep, woke] } },
  })
  assert.equal(await keeper.hear(ENDED), true)
  assert.deepEqual([reads, waits], [2, [2 * MIN]])
  assert.deepEqual((await keeper.view()).pc.lines, [{ kind: 'sleep', from: at(15), to: TO + HOUR }])
}))

// ---- Small 12: an Away whose start is not known

test('review 12: an Away whose start is not known gets "not known" for the PC, and the log is not read', () => within(async dir => {
  let reads = 0
  const keeper = awayBackKeeper({ file: keptFile(dir), now: () => TO, records: async () => ({}), readPc: async () => { reads += 1; return { ok: true, oldest: 0, events: [] } } })
  assert.equal(await keeper.hear({ ...ENDED, since: null }), true)
  const pc = (await keeper.view()).pc
  assert.deepEqual([reads, pc.noSleepSeen, pc.notKnown], [0, false, 'when Away went on is not known'])
}))

// ---- Small 13: Seen names its summary

test('review 13: Seen names the summary\'s end; a stale Seen (an older summary) changes nothing; one that names none is refused', () => within(async dir => {
  const clock = { now: TO }
  const keeper = awayBackKeeper({ file: keptFile(dir), now: () => clock.now, records: async () => ({}), readPc: EMPTY_LOG })
  await keeper.hear(ENDED)
  await keeper.hear({ ...ENDED, since: at(18), at: at(19) })
  const stale = await keeper.seen({ to: TO })
  assert.deepEqual([stale.ok, stale.status], [false, 409])
  // C2: this 409 is the one of a summary that came, not the one of a build still being made.
  assert.equal(stale.why, 'A newer summary came: look at it first.')
  assert.equal((await keeper.view()).seen, null)
  assert.equal((await keeper.seen({})).status, 400)
  clock.now = at(20)
  assert.equal((await keeper.seen({ to: at(19) })).result.seen, at(20))
}))

// ---- Small 14: GET never waits for a build; the records' read has a limit

test('review 14: GET answers at once from what is kept while a build waits on the records; a records read that hangs gives not known lines', () => within(async dir => {
  const file = keptFile(dir)
  await writeFile(file, `${line(summaryOf({ pc: { lines: [], noSleepSeen: true, notKnown: null, readAt: TO } }))}\n`)
  const keeper = awayBackKeeper({ file, now: () => at(19), records: () => new Promise(() => {}), readPc: EMPTY_LOG, recordsMs: 200 })
  assert.equal((await keeper.view()).to, TO)
  const building = keeper.hear({ ...ENDED, since: at(18), at: at(19) })
  let answered = false
  const view = keeper.view().then(one => { answered = true; return one })
  await new Promise(done => setTimeout(done, 50))
  assert.equal(answered, true, 'GET did not wait for the build')
  assert.equal((await view).to, TO)
  assert.equal(await building, true)
  const made = await keeper.view()
  assert.deepEqual([made.to, made.done.known, made.workers.known], [at(19), false, false])
}))

// ---- Short check R1, R3: the records as the board reads them (awayBackRecords, the keeper's records in server.mjs)

test('R1: the records pass the store\'s last look and only the listed workers (no leftover lane, no Main); an unreadable list is null', async () => {
  const state = { chatPrefix: 'Game - ', forYou: [], chats: [
    { name: 'Game - Worker 1' }, { name: 'Game - Worker 2', isLeftover: true }, { name: 'Game - Main', isMain: true }, { name: 'Game - Worker 3' }] }
  const read = await awayBackRecords({ work: async () => ({ ok: true, items: [] }), readState: async () => state, store: { aliveAt: () => at(12) }, text: async name => name })
  assert.equal(read.aliveAt, at(12), 'the store\'s last look reaches the summary')
  assert.deepEqual(read.workers, ['Game - Worker 1', 'Game - Worker 3'], 'only the listed workers, without leftover lanes and Main')
  assert.deepEqual([read.landings, read.history], ['landings.jsonl', 'history.jsonl'])
  const none = await awayBackRecords({ work: async () => ({ ok: true, items: [] }), readState: async () => ({}), store: {}, text: async () => null })
  assert.deepEqual([none.aliveAt, none.workers], [null, null])
})

test('R3: the last look is taken before the history is read, so a look after the history text never closes a gap the history holds', async () => {
  let look = at(10)
  const text = async name => { if (name === 'history.jsonl') look = at(16); return name }
  const read = await awayBackRecords({ work: async () => ({ ok: true, items: [] }), readState: async () => ({ chats: [] }), store: { aliveAt: () => look }, text })
  assert.equal(read.aliveAt, at(10), 'the look as it was before the history text was taken')
})

// ---- Short check R5: the reversed window

test('R5: an Away whose start lies after its end (since TO + 1 h) gets "not known" for the PC, and the log is not read', () => within(async dir => {
  let reads = 0
  const keeper = awayBackKeeper({ file: keptFile(dir), now: () => TO, records: async () => ({}), readPc: async () => { reads += 1; return { ok: true, oldest: 0, events: [] } } })
  assert.equal(await keeper.hear({ ...ENDED, since: TO + HOUR }), true)
  const pc = (await keeper.view()).pc
  assert.deepEqual([reads, pc.noSleepSeen, pc.notKnown], [0, false, 'when Away went on is not known'])
}))

// ---- R7 (the page step): Seen answers at once; a Seen whose save fails is written with the next save

test('R7: a Seen while a build for a newer end waits on slow records answers at once: 409 with plain words; the old summary keeps no Seen', () => within(async dir => {
  const file = keptFile(dir)
  await writeFile(file, `${line(summaryOf({ pc: { lines: [], noSleepSeen: true, notKnown: null, readAt: TO } }))}\n`)
  let release
  const keeper = awayBackKeeper({ file, now: () => at(19), records: () => new Promise(done => { release = done }), readPc: EMPTY_LOG })
  assert.equal((await keeper.view()).to, TO)
  const building = keeper.hear({ ...ENDED, since: at(18), at: at(19) })
  let answered = null
  const seen = keeper.seen({ to: TO }).then(one => { answered = one; return one })
  await new Promise(done => setTimeout(done, 30))
  assert.notEqual(answered, null, 'Seen did not wait behind the build')
  assert.deepEqual([answered.ok, answered.status, answered.why], [false, 409, NEWER_BEING_MADE])
  await seen
  release({})
  assert.equal(await building, true)
  const made = await keeper.view()
  assert.deepEqual([made.to, made.seen], [at(19), null], 'the newer summary shows, not seen')
  // Once built, a Seen of the newer one is marked as before.
  assert.equal((await keeper.seen({ to: at(19) })).result.seen, at(19))
}))

test('R7: a Seen whose save fails answers 503 and memory shows no Seen; the next save of that summary writes it, and the file keeps it', () => within(async dir => {
  const file = keptFile(dir)
  await writeFile(file, `${line(summaryOf())}\n`)
  let fails = 1
  const write = async (path, text) => { if (fails > 0) { fails -= 1; throw busy('EPERM') } const { writeAtomic } = await import('../src/write.mjs'); return writeAtomic(path, text) }
  const clock = { now: TO + 5 * MIN }
  const keeper = awayBackKeeper({ file, now: () => clock.now, records: async () => ({}), readPc: EMPTY_LOG, write })
  const refused = await keeper.seen({ to: TO })
  assert.deepEqual([refused.ok, refused.status], [false, 503])
  assert.equal(refused.why, NOT_SAVED)
  assert.equal((await keeper.view()).seen, null, 'memory claims no save that did not happen')
  assert.equal(JSON.parse(await readFile(file, 'utf8')).seen, null, 'the file keeps the old text')
  // The next save of the same summary (its PC line, at the next hearing) writes the held Seen too.
  clock.now = TO + 9 * MIN
  assert.equal(await keeper.hear(ENDED), true)
  const kept = JSON.parse(await readFile(file, 'utf8'))
  assert.deepEqual([kept.seen, kept.pc.noSleepSeen], [TO + 5 * MIN, true])
  assert.equal((await keeper.view()).seen, TO + 5 * MIN)
}))

// ---- The demo board: a made-up summary, and a Seen that writes nothing

test('demo: GET /api/away-back gives the demo\'s made-up summary (one line not known); its Seen answers 200, writes nothing, and hides it', async () => {
  const { demoAwayBack } = await import('../fixtures/demo.mjs')
  const routes = awayBackRoutes(demoAwayBack(() => NOW7))
  const summary = await routes.awayBack()
  assert.deepEqual([summary.to, summary.seen, summary.needsYou.asks.map(one => one.id), summary.goLives.known], [NOW7 - 25 * MIN, null, ['Q95', 'Q96'], false])
  assert.equal((await routes.awayBackSeen({ to: 1 })).status, 409)
  assert.equal((await routes.awayBackSeen({})).status, 400)
  const done = await routes.awayBackSeen({ to: summary.to })
  assert.deepEqual([done.ok, done.result.seen], [true, NOW7])
  assert.equal((await routes.awayBack()).seen, NOW7)
  const server = await readFile(join(HERE, '..', 'server.mjs'), 'utf8')
  assert.match(server, /demoBack = demoAwayBack\(clock\)/)
  assert.match(server, /\.\.\.awayBackRoutes\(demoBack \?\? awayBack\),/)
})

// ---- The short check of go-live 2 (C1-C4, C7; chat 1's decision 3)

/** A write that fails `count` times first (Windows holding the file), with Node's own words and paths, then writes as the board does. */
const failingWrite = (count, path = 'D:\\garden\\board\\data\\away-back.json') => {
  let left = count
  return async (file, text) => {
    if (left > 0) {
      left -= 1
      throw Object.assign(new Error(`EPERM: operation not permitted, rename '${path}.1.ab.tmp' -> '${path}'`), { code: 'EPERM' })
    }
    const { writeAtomic } = await import('../src/write.mjs')
    return writeAtomic(file, text)
  }
}

test('C1: a held Seen (its save failed) is dropped when another summary is saved: the newer Away\'s card shows, unseen', () => within(async dir => {
  const file = keptFile(dir)
  await writeFile(file, `${line(summaryOf({ pc: { lines: [], noSleepSeen: true, notKnown: null, readAt: TO } }))}\n`)
  const keeper = awayBackKeeper({ file, now: () => at(19), records: async () => ({}), readPc: EMPTY_LOG, write: failingWrite(1) })
  assert.equal((await keeper.seen({ to: TO })).status, 503)
  assert.equal(await keeper.hear({ ...ENDED, since: at(18), at: at(19) }), true)
  const shown = await keeper.view()
  assert.deepEqual([shown.to, shown.seen], [at(19), null], 'in memory')
  const kept = JSON.parse(await readFile(file, 'utf8'))
  assert.deepEqual([kept.to, kept.seen], [at(19), null], 'in the file')
}))

test('C2: the "being made" mark is cleared when its build fails: the older summary can be Seen again at once', () => within(async dir => {
  const file = keptFile(dir)
  await writeFile(file, `${line(summaryOf({ pc: { lines: [], noSleepSeen: true, notKnown: null, readAt: TO } }))}\n`)
  const keeper = awayBackKeeper({ file, now: () => at(20), records: async () => ({}), readPc: EMPTY_LOG, write: failingWrite(1) })
  assert.equal(await keeper.hear({ ...ENDED, since: at(18), at: at(19) }), null, 'the build failed (its save)')
  assert.equal((await keeper.view()).to, TO)
  const seen = await keeper.seen({ to: TO })
  assert.deepEqual([seen.ok, seen.result?.seen], [true, at(20)], 'not "being made" for good')
}))

test('C2: the "being made" mark is cleared when its build ends: a Seen of an older summary then gets "a newer summary came"', () => within(async dir => {
  const file = keptFile(dir)
  await writeFile(file, `${line(summaryOf({ pc: { lines: [], noSleepSeen: true, notKnown: null, readAt: TO } }))}\n`)
  const keeper = awayBackKeeper({ file, now: () => at(20), records: async () => ({}), readPc: EMPTY_LOG })
  assert.equal(await keeper.hear({ ...ENDED, since: at(18), at: at(19) }), true)
  const stale = await keeper.seen({ to: TO })
  assert.deepEqual([stale.status, stale.why], [409, 'A newer summary came: look at it first.'])
}))

test('C3: a Seen while the same summary is heard again (its PC line filled at a start) is marked, not refused as "being made"', () => within(async dir => {
  const file = keptFile(dir)
  await writeFile(file, `${line(summaryOf())}\n`)
  let release
  const read = path => new Promise(done => { release = () => done(readFile(path, 'utf8')) })
  const keeper = awayBackKeeper({ file, now: () => at(20), records: async () => ({}), readPc: EMPTY_LOG, read })
  const hearing = keeper.hear(ENDED)
  await new Promise(done => setImmediate(done))
  const seen = keeper.seen({ to: TO })
  release()
  const answer = await seen
  assert.deepEqual([answer.ok, answer.status ?? 200], [true, 200], 'the same end is no newer summary')
  assert.equal(await hearing, true)
  assert.equal(JSON.parse(await readFile(file, 'utf8')).seen, at(20))
}))

test('C4: a Seen that cannot be saved answers plain words without a path; the raw error with its path goes to the log', () => within(async dir => {
  const file = keptFile(dir)
  await writeFile(file, `${line(summaryOf())}\n`)
  const logged = []
  const keeper = awayBackKeeper({ file, now: () => at(20), records: async () => ({}), readPc: EMPTY_LOG, write: failingWrite(1), log: one => logged.push(one) })
  const refused = await keeper.seen({ to: TO })
  assert.deepEqual([refused.status, refused.why], [503, NOT_SAVED])
  assert.doesNotMatch(refused.why, /[\/]|\.json|\.tmp|EPERM/)
  assert.ok(logged.some(one => one.includes('away-back.json') && one.includes('EPERM')), 'the log keeps the raw error')
  // A kept file that cannot be read: plain words too (D2: that it could not be read).
  const unread = awayBackKeeper({ file, now: () => at(20), records: async () => ({}), readPc: EMPTY_LOG, read: async () => { throw busy('EIO') } })
  const refusedRead = await unread.seen({ to: TO })
  assert.deepEqual([refusedRead.status, refusedRead.why], [503, NOT_READ])
}))

test('C7: a summary kept by go-live 1 is read with today\'s words: no not-known reason names a file', () => within(async dir => {
  const old = summaryOf({
    goLives: { known: false, why: 'a line of data/landings.jsonl in that time cannot be read' },
    workers: { known: false, why: 'data/history.jsonl begins after Away went on' },
    done: { known: false, why: 'when Away went on is not known' },
  })
  const read = keptSummaryOf(JSON.stringify(old))
  assert.deepEqual([read.goLives.why, read.workers.why, read.done.why],
    ['the go-live record has a line from that time that cannot be read', "the board's record of the workers begins after Away went on", 'when Away went on is not known'])
  assert.ok(Object.values(OLD_REASONS).every(why => !/data\/|\.jsonl/.test(why)))
  assert.deepEqual(Object.keys(OLD_REASONS).map(why => keptSummaryOf(JSON.stringify(summaryOf({ workers: { known: false, why } }))).workers.why), Object.values(OLD_REASONS))
  // Through the keeper, as the card reads it.
  const file = keptFile(dir)
  await writeFile(file, `${line(old)}\n`)
  const keeper = awayBackKeeper({ file, now: () => at(20), records: async () => ({}), readPc: EMPTY_LOG })
  assert.equal((await keeper.view()).workers.why, "the board's record of the workers begins after Away went on")
}))

// ---- The clean-up round (2026-12-06, chat 4): R2, R4, 11, 15, C9, D1, D2

test('R2: a summary whose save failed once is saved at the CPU limiter\'s next pass, without a new click or a restart', () => within(async dir => {
  const clock = { now: NOW7 }
  const file = keptFile(dir)
  const keeper = awayBackKeeper({ file, now: () => clock.now, records: async () => ({}), readPc: EMPTY_LOG, write: failingWrite(1) })
  const hearings = []
  const limiter = cpuLimiter({
    file: join(dir, 'cpu.json'), platform: 'win32', cores: 8, sessions: async () => [], now: () => clock.now, awayHere: true,
    processes: { list: async () => [], set: async changes => changes.map(one => one.pid) },
    onEnded: one => { const heard = keeper.hear(one); hearings.push(heard); return heard },
  })
  await limiter.away({ on: true }, 'p')
  clock.now = NOW7 + HOUR
  await limiter.away({ on: false }, 'q')
  assert.deepEqual(await Promise.all(hearings), [null], 'the first save failed: nothing kept')
  await new Promise(done => setImmediate(done))
  assert.equal(await keeper.view(), null)
  // The clean-up's review 1: not before the back-off's first wait.
  await limiter.apply()
  assert.equal(hearings.length, 1, 'not again at once')
  clock.now += RETELL_FIRST_MS
  await limiter.apply()
  assert.equal(hearings.length, 2, 'told again at the next pass after 10 s')
  assert.equal(await hearings[1], true)
  const kept = JSON.parse(await readFile(file, 'utf8'))
  assert.deepEqual([kept.from, kept.to, kept.pc.noSleepSeen], [NOW7, NOW7 + HOUR, true])
  await new Promise(done => setImmediate(done))
  await limiter.apply()
  assert.equal(hearings.length, 2, 'once it took: not told again')
}))

test('R4: a kept summary with no PC line, read again after the PC stopped uncleanly after the save: no "down at the end" line', () => within(async dir => {
  const file = keptFile(dir)
  await writeFile(file, `${line(summaryOf({ builtAt: TO + 1000 }))}\n`)
  const events = [
    { provider: KERNEL_GENERAL, id: 12, at: TO + 5 * MIN }, { provider: KERNEL_POWER, id: 41, at: TO + 5 * MIN + 10_000 }, { provider: EVENT_LOG, id: 6008, at: TO + 5 * MIN + 20_000 },
  ].map(one => ({ sleepAt: null, wakeAt: null, ...one }))
  const keeper = awayBackKeeper({ file, now: () => TO + HOUR, records: async () => ({}), readPc: async () => ({ ok: true, oldest: 0, events }) })
  assert.equal(await keeper.hear(ENDED), true)
  const pc = JSON.parse(await readFile(file, 'utf8')).pc
  assert.deepEqual([pc.lines, pc.noSleepSeen, pc.notKnown], [[], true, null], 'the board saw the PC running when it saved the summary')
  // A start before the save (the PC was off when Away ended by its until; the board started after it): still "down at the end".
  const before = pcOf({ ok: true, oldest: 0, events }, { from: FROM, to: TO, builtAt: TO + HOUR })
  assert.deepEqual([before.lines.map(one => [one.at, one.afterEnd]), before.notKnown], [[[TO + 5 * MIN, true]], OFF_AT_END])
}))

test('review 11: a clean restart a few minutes after a crash\'s start is not unexpected, in either order', () => {
  const ev = (provider, id, ms) => ({ provider, id, at: ms, sleepAt: null, wakeAt: null })
  // A crash and its start at 03:00 (41 at 03:00:30, 6008 at 03:01), then a clean update restart (13 at 03:06, 12 at 03:07).
  const crashFirst = pcOf({ ok: true, oldest: 0, events: [
    ev(KERNEL_GENERAL, 12, at(3)), ev(KERNEL_POWER, 41, at(3) + 30_000), ev(EVENT_LOG, 6008, at(3, 1)), ev(KERNEL_GENERAL, 13, at(3, 6)), ev(KERNEL_GENERAL, 12, at(3, 7)),
  ] }, { from: at(2), to: at(4) })
  assert.deepEqual(crashFirst.lines.map(one => [one.at, one.unexpected, one.stoppedAt]), [[at(3), true, null], [at(3, 7), false, at(3, 6)]])
  // The other order: a clean restart at 03:00 (13 at 02:59), then a crash whose start at 03:07 writes 41 and 6008.
  const cleanFirst = pcOf({ ok: true, oldest: 0, events: [
    ev(KERNEL_GENERAL, 13, at(2, 59)), ev(KERNEL_GENERAL, 12, at(3)), ev(KERNEL_GENERAL, 12, at(3, 7)), ev(KERNEL_POWER, 41, at(3, 7) + 30_000), ev(EVENT_LOG, 6008, at(3, 8)),
  ] }, { from: at(2), to: at(4) })
  assert.deepEqual(cleanFirst.lines.map(one => [one.at, one.unexpected, one.stoppedAt]), [[at(3), false, at(2, 59)], [at(3, 7), true, null]])
})

test('review 15: the sleep read\'s PowerShell starts in a children\'s thread (made once, at the first read), never on the board\'s loop', () => within(async dir => {
  const made = []
  const thread = () => {
    const runs = []
    made.push(runs)
    return { run: async (file, args, options) => { runs.push([file, options.timeoutMs]); return { code: 0, stdout: JSON.stringify({ oldest: 0, events: [] }), stderr: '', error: null } } }
  }
  const read = threadedSleepRead({ thread })
  assert.equal(made.length, 0, 'no thread before the first read')
  assert.deepEqual(await read(FROM), { ok: true, oldest: 0, events: [] })
  await read(FROM)
  assert.deepEqual(made.map(runs => runs.map(one => one[0])), [['powershell.exe', 'powershell.exe']], 'one thread, both reads in it')
  // The keeper's own read (the board passes no readPc) goes through it.
  const file = keptFile(dir)
  const keeper = awayBackKeeper({ file, now: () => TO + HOUR, records: async () => ({}), thread })
  assert.equal(await keeper.hear(ENDED), true)
  assert.equal(made.length, 2)
  assert.deepEqual(made[1].map(one => one[0]), ['powershell.exe'])
  assert.equal(JSON.parse(await readFile(file, 'utf8')).pc.noSleepSeen, true)
}))

test('C9: the demo\'s made-up summary is made only inside `if (isDemo) {`: its import and its one assignment, nowhere else', async () => {
  const server = await readFile(join(HERE, '..', 'server.mjs'), 'utf8').then(text => text.replaceAll('\r\n', '\n'))
  const start = server.indexOf('let demoBack = null\n  if (isDemo) {\n')
  assert.ok(start > 0, 'the demo block follows `let demoBack = null`')
  // The clean-up's review 2: the block ends at the if branch's own close, never at the end of the real board's else branch.
  const end = server.indexOf('\n  } else {', start)
  assert.ok(end > start, 'the demo block has its else branch')
  const block = server.slice(start, end)
  assert.ok(!block.includes('} else {'), 'the cut holds the if branch only')
  const outside = server.slice(0, start) + server.slice(end)
  assert.match(block, /const \{[^}]*\bdemoAwayBack\b[^}]*\} = await import\('\.\/fixtures\/demo\.mjs'\)/)
  assert.match(block, /\n    demoBack = demoAwayBack\(clock\)\n/)
  assert.doesNotMatch(outside, /demoAwayBack/, 'demoAwayBack is named nowhere outside the demo block')
  assert.equal([...server.matchAll(/\bdemoBack\s*=[^=]/g)].length, 2, 'only `let demoBack = null` and the demo block assign it')
  assert.equal([...outside.matchAll(/\bdemoBack\s*=[^=]/g)].length, 0)
})

test('D1: all six reasons go-live 1 wrote, word for word, map to the words today\'s code writes for the same case', () => {
  const torn = ['{"at":"2026-12', JSON.stringify({ at: new Date(TO - MIN).toISOString(), branch: 'b', result: 'landed' })].join('\n')
  const history = line({ at: FROM + MIN, chat: 'Worker 1', state: 'free' })
  const names = { names: ['Worker 1'] }
  const today = {
    'data/landings.jsonl could not be read': goLivesOf(null, FROM, TO).why,
    'a line of data/landings.jsonl in that time cannot be read': goLivesOf(torn, FROM, TO).why,
    'data/history.jsonl could not be read': workersOf(null, FROM, TO, names).why,
    'a line of data/history.jsonl in that time cannot be read': workersOf(`{"at":${FROM}\n${history}`, FROM, TO, names).why,
    'data/history.jsonl has no line': workersOf('', FROM, TO, names).why,
    'data/history.jsonl begins after Away went on': workersOf(history, FROM, TO, names).why,
  }
  assert.ok(Object.values(today).every(why => typeof why === 'string' && !/data\/|\.jsonl/.test(why)))
  assert.deepEqual(Object.keys(OLD_REASONS).sort(), Object.keys(today).sort(), 'the six old reasons, as go-live 1 wrote them')
  for (const [old, now] of Object.entries(today)) {
    const part = old.includes('landings') ? 'goLives' : 'workers'
    assert.equal(keptSummaryOf(JSON.stringify(summaryOf({ [part]: { known: false, why: old } })))[part].why, now, old)
  }
})

test('D2: a Seen whose read of the kept file fails says the board could not read it; one whose save fails, that it could not write', () => within(async dir => {
  const file = keptFile(dir)
  await writeFile(file, `${line(summaryOf())}\n`)
  const unread = awayBackKeeper({ file, now: () => at(20), records: async () => ({}), readPc: EMPTY_LOG, read: async () => { throw busy('EBUSY') } })
  assert.deepEqual(await unread.seen({ to: TO }), { ok: false, status: 503, why: 'Not saved: the board could not read the summary just now. Click Seen again.' })
  const unsaved = awayBackKeeper({ file, now: () => at(20), records: async () => ({}), readPc: EMPTY_LOG, write: failingWrite(1) })
  assert.deepEqual(await unsaved.seen({ to: TO }), { ok: false, status: 503, why: 'Not saved: the board could not write the summary just now. Click Seen again.' })
  assert.doesNotMatch(NOT_READ, /[\/]|\.json|EBUSY/)
}))

// ---- The clean-up's review (chat 1's decision, 14:32): 1, 2 (in C9 above), 3, 4, 11's one case

test('clean-up 1: a write that always fails is heard only a few times over 20 passes (backed off), logged once; the first success saves and stops', () => within(async dir => {
  const clock = { now: NOW7 }
  const file = keptFile(dir)
  let fail = true
  const logged = []
  const keeper = awayBackKeeper({
    file, now: () => clock.now, records: async () => ({}), readPc: EMPTY_LOG, log: one => logged.push(one),
    write: async (path, text) => { if (fail) throw busy('EPERM'); const { writeAtomic } = await import('../src/write.mjs'); return writeAtomic(path, text) },
  })
  const hearings = []
  const limiter = cpuLimiter({
    file: join(dir, 'cpu.json'), platform: 'win32', cores: 8, sessions: async () => [], now: () => clock.now, awayHere: true,
    processes: { list: async () => [], set: async changes => changes.map(one => one.pid) },
    onEnded: one => { const heard = keeper.hear(one); hearings.push(heard); return heard },
  })
  const settle = async () => { await Promise.all(hearings); await new Promise(done => setImmediate(done)) }
  await limiter.away({ on: true }, 'p')
  clock.now = NOW7 + HOUR
  await limiter.away({ on: false }, 'q')
  await settle()
  for (let pass = 0; pass < 20; pass += 1) {
    clock.now += 5_000
    await limiter.apply()
    await settle()
  }
  // 100 s of passes: told at the end, then again after 10, 20 and 40 s more (+10, +30, +70 s).
  assert.equal(RETELL_FIRST_MS, 10_000)
  assert.deepEqual(await Promise.all(hearings), [null, null, null, null], 'four hearings in 20 passes, never one per pass')
  assert.equal(logged.filter(one => one.startsWith("Away's summary:")).length, 1, 'only the first failure of the streak is logged')
  fail = false
  clock.now = NOW7 + HOUR + 150_000
  await limiter.apply()
  await settle()
  assert.equal(hearings.length, 5)
  assert.equal(await hearings[4], true, 'the first success saves')
  assert.equal(JSON.parse(await readFile(file, 'utf8')).to, NOW7 + HOUR)
  for (let pass = 0; pass < 5; pass += 1) {
    clock.now += 60_000
    await limiter.apply()
    await settle()
  }
  assert.equal(hearings.length, 5, 'and stops')
}))

test('clean-up 3: GET says whether a build for a newer end runs (`building`), while its records are read; false once it is saved', () => within(async dir => {
  const file = keptFile(dir)
  await writeFile(file, `${line(summaryOf({ pc: { lines: [], noSleepSeen: true, notKnown: null, readAt: TO } }))}\n`)
  let release
  const keeper = awayBackKeeper({ file, now: () => at(20), records: () => new Promise(done => { release = () => done({}) }), readPc: EMPTY_LOG })
  const routes = awayBackRoutes(keeper)
  assert.deepEqual([(await routes.awayBack()).to, (await routes.awayBack()).building], [TO, false])
  const hearing = keeper.hear({ ...ENDED, since: at(18), at: at(19) })
  for (let turn = 0; turn < 200 && release === undefined; turn += 1) await new Promise(done => setImmediate(done))
  assert.deepEqual([(await routes.awayBack()).to, (await routes.awayBack()).building], [TO, true], 'the older summary, and a newer one being made')
  release()
  assert.equal(await hearing, true)
  assert.deepEqual([(await routes.awayBack()).to, (await routes.awayBack()).building], [at(19), false])
}))

test('clean-up 4: the sleep read\'s thread is made with the board\'s marks (`block`), as the other children\'s threads are', () => within(async dir => {
  const block = () => {}
  const options = []
  const thread = given => { options.push(given); return { run: async () => ({ code: 0, stdout: JSON.stringify({ oldest: 0, events: [] }), stderr: '', error: null }) } }
  await threadedSleepRead({ thread, block })(FROM)
  assert.equal(options[0]?.block, block)
  const keeper = awayBackKeeper({ file: keptFile(dir), now: () => TO + HOUR, records: async () => ({}), thread, block })
  assert.equal(await keeper.hear(ENDED), true)
  assert.equal(options[1]?.block, block, 'the keeper passes it on')
  const server = (await readFile(join(HERE, '..', 'server.mjs'), 'utf8')).replaceAll('\r\n', '\n')
  assert.match(server, /awayBackKeeper\(\{\n[^\n]*\n[^\n]*\n\s+block: marks\.job\('away summary'\)\.block,\n/)
}))

test('clean-up 11: a 41 stamped just before its own start (12) at the same boot gives one restart line, unexpected', () => {
  const ev = (provider, id, ms) => ({ provider, id, at: ms, sleepAt: null, wakeAt: null })
  // The 41 alone (no 6008 after the start to mark it), and with one.
  const alone = pcOf({ ok: true, oldest: 0, events: [ev(KERNEL_POWER, 41, at(3) - 2000), ev(KERNEL_GENERAL, 12, at(3))] }, { from: at(2), to: at(4) })
  assert.deepEqual(alone.lines, [{ kind: 'restart', at: at(3), unexpected: true, stoppedAt: null }])
  const pc = pcOf({ ok: true, oldest: 0, events: [ev(KERNEL_POWER, 41, at(3) - 2000), ev(KERNEL_GENERAL, 12, at(3)), ev(EVENT_LOG, 6008, at(3) + 20_000)] }, { from: at(2), to: at(4) })
  assert.deepEqual(pc.lines, [{ kind: 'restart', at: at(3), unexpected: true, stoppedAt: null }])
})
