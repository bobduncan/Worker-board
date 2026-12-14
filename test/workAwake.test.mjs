// F148: the board holds the PC awake on its own while work is in flight (a landing, a test run that holds a slot, a ticket in the queue
// or its settle room), by a keeper pair of its own (-Name work), and lets it sleep 15 minutes after the last work ended. The scripts
// are never run here: only their text and made-up listings.

import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { isBoardPair, isOtherPair, isPairNamed, keepers, OVERLAP_MS, RETRY_MS, START_FAILED_NOTE, untilMs, untilText, WORK_PAIR_NAME } from '../src/away.mjs'
import { STALE_LOCK_MS } from '../src/landing.mjs'
import { landingInFlight, WORK_QUIET_MS, workAwake, workInFlight } from '../src/workAwake.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))

const T0 = 6_000_000
const MIN = 60_000
const guardLine = name => `powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "K:\\keep\\stay-awake-guard.ps1" -Until "2026-12-08 18:00" -Name ${name}`
const keeperLine = name => `powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "K:\\keep\\stay-awake.ps1" -Until 2026-12-08T18:00 -Name ${name}`
const proc = (pid, commandLine) => ({ pid, name: 'powershell.exe', commandLine })
const WORK_PAIR = [proc(51, guardLine('work')), proc(52, keeperLine('work'))]
const AWAY_PAIR = [proc(41, guardLine('away')), proc(42, keeperLine('away'))]
const PERSON_PAIR = [proc(7, guardLine('golive')), proc(8, keeperLine('golive'))]

/** A fake PC: one clock, the start scripts each pair ran, the stop files written and taken back. */
function pc() {
  const clock = { now: T0 }
  const starts = []
  const stops = []
  const removed = []
  const pairOf = name => keepers({
    dir: 'K:\\keep', name, now: () => clock.now, exists: () => true,
    run: async script => { starts.push(script); return '0 4321' },
    writeStop: async path => { stops.push(path) },
    removeStop: async path => { removed.push(path) },
  })
  const listing = (...pairs) => ({ list: pairs.flat(), takenAt: clock.now })
  return { clock, starts, stops, removed, pairOf, listing }
}

/** The work pair on a fake PC, with work in flight while `work.busy`. */
function worked() {
  const fake = pc()
  const work = { busy: false }
  const lines = []
  const made = workAwake({ pair: fake.pairOf(WORK_PAIR_NAME), inFlight: () => work.busy, now: () => fake.clock.now, log: line => lines.push(line) })
  return { ...fake, work, made, lines }
}

test('work in flight: the landing lock, a run that holds a slot, a ticket in the queue or its settle room; never a run that waits for an idle PC', () => {
  assert.equal(workInFlight({ landing: true }), true, 'a landing')
  assert.equal(workInFlight({ queue: [{ state: 'running', label: 'gate' }] }), true, 'a held lock')
  assert.equal(workInFlight({ queue: [{ state: 'waiting', label: 'yield:x' }] }), true, 'a ticket')
  assert.equal(workInFlight({ queue: [{ state: 'waiting', settles: true }] }), true, 'the settle room')
  assert.equal(workInFlight({ queue: [{ state: 'waiting', idle: true }] }), false, 'waits for an idle PC')
  assert.equal(workInFlight({ landing: false, queue: [] }), false)
  assert.equal(workInFlight(), false)
})

test('the work pair is the board\'s own, never Away\'s and never a chat\'s; Away\'s pair is never the work pair', () => {
  const isWork = isPairNamed(WORK_PAIR_NAME)
  for (const one of WORK_PAIR) {
    assert.equal(isWork(one), true)
    assert.equal(isBoardPair(one), false, 'not Away\'s pair')
    assert.equal(isOtherPair(one), false, 'not a chat\'s pair')
  }
  for (const one of AWAY_PAIR) assert.equal(isWork(one), false)
  for (const one of PERSON_PAIR) assert.equal(isWork(one), false)
  for (const name of ['workx', '"work2"']) assert.equal(isWork(proc(1, guardLine(name))), false, name)
})

for (const [why, busy] of [['a landing lock', () => workInFlight({ landing: true })], ['a held test lock', () => workInFlight({ queue: [{ state: 'running' }] })], ['a ticket', () => workInFlight({ queue: [{ state: 'waiting' }] })]]) {
  test(`work in flight (${why}): the pair is wanted and started once, named work, its own stop file removed first; no double start`, async () => {
    const fake = pc()
    const made = workAwake({ pair: fake.pairOf(WORK_PAIR_NAME), inFlight: busy, now: () => fake.clock.now })
    assert.equal(made.wanted(), true)
    await made.hear(fake.listing())
    assert.equal(fake.starts.length, 1)
    assert.match(fake.starts[0], /-Name work'/)
    assert.match(fake.starts[0], /stay-awake-work\.stop/)
    assert.doesNotMatch(fake.starts[0], /stay-awake-away\.stop|-Name away/)
    fake.clock.now += 30_000
    await made.hear(fake.listing())
    assert.equal(fake.starts.length, 1, 'no second start within 2 minutes')
    fake.clock.now += 3 * MIN
    await made.hear(fake.listing(WORK_PAIR))
    assert.equal(fake.starts.length, 1, 'a listed pair needs no start')
  })
}

test('without work the pair is never wanted and never started', async () => {
  const { made, starts, stops, listing, clock } = worked()
  await made.hear(listing())
  clock.now += 20 * MIN
  await made.hear(listing())
  assert.equal(starts.length, 0)
  assert.equal(stops.length, 0)
  assert.equal(made.isOn(), false)
})

test('the pair stops by its own stop file 15 minutes after the last work ended, not before; then the PC may sleep', async () => {
  const { made, work, starts, stops, listing, clock, lines } = worked()
  work.busy = true
  await made.hear(listing())
  assert.equal(starts.length, 1)
  clock.now += 10 * MIN
  await made.hear(listing(WORK_PAIR))
  work.busy = false
  clock.now += WORK_QUIET_MS - 1
  assert.equal(made.wanted(), true)
  await made.hear(listing(WORK_PAIR))
  assert.deepEqual(stops, [], 'still in the quiet minutes')
  clock.now += 1
  await made.hear(listing(WORK_PAIR))
  assert.deepEqual([...new Set(stops)], ['K:\\keep\\stay-awake-work.stop', 'K:\\keep\\stay-awake-work2.stop'], 'the stop file of both names')
  assert.equal(made.wanted(), true, 'a listing is wanted until the pair is gone')
  await made.hear(listing())
  assert.equal(made.wanted(), false)
  assert.equal(starts.length, 1)
  assert.equal(lines.length, 2, 'one line at the start of the wish, one at its end')
})

test('work that comes back in the quiet minutes keeps the pair; a pair that ended while work goes on is started again', async () => {
  const { made, work, starts, stops, listing, clock } = worked()
  work.busy = true
  await made.hear(listing())
  work.busy = false
  clock.now += 10 * MIN
  await made.hear(listing(WORK_PAIR))
  work.busy = true
  clock.now += 10 * MIN
  await made.hear(listing(WORK_PAIR))
  assert.deepEqual(stops, [])
  clock.now += 3 * MIN
  await made.hear(listing())
  assert.equal(starts.length, 2, 'the renewal')
})

test('Away on and work in flight together: each pair is started and stopped on its own; Away off never stops the work pair, the end of work never stops Away\'s', async () => {
  const fake = pc()
  const work = { busy: true }
  const away = fake.pairOf('away')
  const made = workAwake({ pair: fake.pairOf(WORK_PAIR_NAME), inFlight: () => work.busy, now: () => fake.clock.now })
  const AWAY = { since: 1, who: 'x', until: null, weekStopAt: null }
  await away.sync(AWAY, fake.listing())
  await made.hear(fake.listing())
  assert.equal(fake.starts.length, 2)
  assert.equal(fake.starts.filter(one => /-Name away'/.test(one)).length, 1)
  assert.equal(fake.starts.filter(one => /-Name work'/.test(one)).length, 1)
  fake.clock.now += 3 * MIN
  // Each sees only its own pair: the other's in the listing is no reason to start or stop.
  await away.sync(AWAY, fake.listing(AWAY_PAIR, WORK_PAIR))
  await made.hear(fake.listing(AWAY_PAIR, WORK_PAIR))
  assert.equal(fake.starts.length, 2)
  // Away off: only Away's stop files (F172 part 2: of both its names).
  await away.sync(null, fake.listing(AWAY_PAIR, WORK_PAIR))
  await made.hear(fake.listing(AWAY_PAIR, WORK_PAIR))
  assert.deepEqual([...new Set(fake.stops)], ['K:\\keep\\stay-awake-away.stop', 'K:\\keep\\stay-awake-away2.stop'])
  // Away on again, work ends: only the work pair's stop file.
  fake.stops.length = 0
  await away.sync(AWAY, fake.listing(AWAY_PAIR, WORK_PAIR))
  work.busy = false
  fake.clock.now += WORK_QUIET_MS
  await made.hear(fake.listing(AWAY_PAIR, WORK_PAIR))
  await away.sync(AWAY, fake.listing(AWAY_PAIR, WORK_PAIR))
  assert.deepEqual([...new Set(fake.stops)], ['K:\\keep\\stay-awake-work.stop', 'K:\\keep\\stay-awake-work2.stop'], 'the stop file of both names')
})

test('review round 2: a landing counts only while it runs (fresh beat, live pid); a stale lock, a dead pid\'s lock or no lock is no work', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'work-awake-'))
  try {
    const NOW = Date.parse('2026-12-09T12:00:00Z')
    const lock = async info => writeFile(join(dir, 'landing.lock'), JSON.stringify({ by: 'chat 4', branch: 'b1-x', phase: 'gate', ...info }))
    assert.equal(landingInFlight(dir, NOW), false, 'no lock')
    await lock({ at: new Date(NOW - 60_000).toISOString(), pid: process.pid })
    assert.equal(landingInFlight(dir, NOW), true, 'a landing that runs')
    await lock({ at: new Date(NOW - STALE_LOCK_MS - 1000).toISOString(), pid: process.pid })
    assert.equal(landingInFlight(dir, NOW), false, 'a cut-off landing\'s stale lock')
    await lock({ at: new Date(NOW - 60_000).toISOString(), pid: 2 ** 30 + 7 })
    assert.equal(landingInFlight(dir, NOW), false, 'a dead pid\'s lock')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('review round 2: the server wires it: the landing by the board\'s rule and the queue by its reader, the pair heard on every listing, asked on every pass', async () => {
  const server = await readFile(join(HERE, '..', 'server.mjs'), 'utf8')
  assert.match(server, /const workKeepers = heavyMode === null \? null : workAwake\(\{/)
  assert.match(server, /inFlight: \(\) => workInFlight\(\{ landing: landingInFlight\(join\(HERE, 'data'\), clock\(\)\), queue: queueTool === null \? \[\] : readTestQueue\(\{ tool: queueTool \}\) \}\)/)
  assert.match(server, /pair: keepers\(\{ dir: keepAwakeDirOf\(config, HERE\), run: script => powershell\(script, '', 30_000\), name: WORK_PAIR_NAME \}\)/)
  assert.match(server, /onList: listing => \{[^}]*awayKeepers\?\.sync\(listing\.away, listing\)\s*workKeepers\?\.hear\(listing\)/)
  assert.match(server, /listFor: \(\) => \(workKeepers\?\.wanted\(\) \?\? false\) \|\| \(awayKeepers\?\.wantsListing\(\) \?\? false\)/)
  assert.match(server, /import\('\.\/tools\/one-at-a-time\.mjs'\)\.then\(tool => \{ queueTool = tool \}\)/)
})

test('a read of the work that throws counts as no work', async () => {
  const fake = pc()
  const made = workAwake({ pair: fake.pairOf(WORK_PAIR_NAME), inFlight: () => { throw new Error('gone') }, now: () => fake.clock.now })
  made.wanted()
  assert.equal(made.isOn(), false)
  await made.hear(fake.listing())
  assert.equal(fake.starts.length, 0)
  assert.equal(made.wanted(), false, 'nothing wanted once a listing was read')
})

/** F172: a fake timer seam on the fake clock: each armed timer, whether it was taken back, fired or unref'd. */
function fakeTimers(clock) {
  const timers = []
  return {
    timers,
    setTimer: (fn, ms) => { const one = { fn, at: clock.now + ms, cleared: false, fired: false, unrefd: false, unref() { this.unrefd = true } }; timers.push(one); return one },
    clearTimer: one => { one.cleared = true },
    pending: () => timers.filter(one => !one.cleared && !one.fired),
  }
}
const settle = async () => { for (let i = 0; i < 5; i += 1) await new Promise(done => setImmediate(done)) }
/** Moves the fake clock second by second to `to`, firing each timer that is due. */
async function runTo(clock, seam, to) {
  while (clock.now < to) {
    clock.now = Math.min(to, clock.now + 1000)
    for (const one of seam.pending()) if (one.at <= clock.now) { one.fired = true; one.fn() }
    await settle()
  }
}

/**
 * F172: a fake PC that runs the pairs the keepers start. A guard runs from its start to its until plus 2 s (it looks every 5 s) and holds
 * the PC from 3 s after its start (PowerShell and Add-Type) to its until; a start under a name that already runs ends at once (the mutex);
 * a start takes 1.5 s.
 */
function pairPc(startAt, refuse = () => false) {
  const clock = { now: startAt }
  const seam = fakeTimers(clock)
  const running = []
  const starts = []
  const stops = []
  const run = async script => {
    const name = /-Name (\w+)'/.exec(script)[1]
    const until = untilMs(/-Until "([^"]+)"/.exec(script)[1])
    const clash = running.some(one => one.name === name && clock.now < one.endsAt)
    const refused = refuse(starts.length)
    starts.push({ name, until, at: clock.now, clash, refused })
    if (refused) {
      clock.now += 1_500
      return '5 0'
    }
    if (!clash) running.push({ name, until, from: clock.now, endsAt: until + 2_000, pid: 100 + starts.length })
    // WMI takes a moment: a listing taken before the start returned says nothing.
    clock.now += 1_500
    return `0 ${100 + starts.length}`
  }
  const make = () => keepers({ dir: 'K:\\keep', name: WORK_PAIR_NAME, now: () => clock.now, exists: () => true, setTimer: seam.setTimer, clearTimer: seam.clearTimer, run, writeStop: async path => { stops.push(path) }, removeStop: async () => {} })
  const alive = () => running.filter(one => one.from <= clock.now && clock.now < one.endsAt)
  const line = one => proc(one.pid, `powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "K:\\keep\\stay-awake-guard.ps1" -Until "${untilText(one.until)}" -Name ${one.name}`)
  const listing = () => ({ list: alive().map(line), takenAt: clock.now })
  const holds = () => alive().some(one => clock.now >= one.from + 3_000 && clock.now < one.until)
  return { clock, seam, running, starts, stops, make, alive, listing, holds }
}

test('F172 overlap: across renewals at every second one of the two names is listed as running and holds the PC; the next pair starts under the other name before the old one ends, which ends by itself', async () => {
  const fake = pairPc(new Date(2026, 11, 14, 10, 16, 11).getTime())
  const made = workAwake({ pair: fake.make(), inFlight: () => true, now: () => fake.clock.now })
  await made.hear(fake.listing())
  assert.equal(fake.starts.length, 1)
  assert.equal(fake.starts[0].name, 'work')
  const stopAt = fake.clock.now + 5 * 60 * MIN
  let gaps = 0
  let tick = 0
  while (fake.clock.now < stopAt) {
    fake.clock.now += 1000
    tick += 1
    for (const one of fake.seam.pending()) if (one.at <= fake.clock.now) { one.fired = true; one.fn() }
    // A listing every 30 s, as the CPU limiter's fence pass makes them.
    if (tick % 30 === 0) await made.hear(fake.listing())
    else await settle()
    if (fake.clock.now > fake.starts[0].at + 5_000 && (fake.alive().length === 0 || !fake.holds())) gaps += 1
    assert.ok(new Set(fake.alive().map(one => one.name)).size <= 2)
  }
  assert.equal(gaps, 0, `seconds with no pair that holds the PC: ${gaps}`)
  assert.deepEqual(fake.starts.map(one => one.name), ['work', 'work2', 'work'], 'two renewals, taking turns')
  assert.ok(fake.starts.every(one => !one.clash), 'no start under a name that still runs')
  for (const [i, one] of fake.starts.entries()) {
    if (i === 0) continue
    const before = fake.starts[i - 1].until
    assert.ok(one.at < before && before - one.at <= 2 * MIN, `start ${i} came ${(before - one.at) / 1000} s before the old until`)
  }
  assert.deepEqual(fake.stops, [], 'the old pair ends by itself')
  assert.ok(fake.seam.timers.every(one => one.unrefd), 'every timer is unref\'d')
})

test('F172 overlap: the PC asleep through the early start: the start at the end is the fallback, under the name that is not running', async () => {
  const fake = pairPc(new Date(2026, 11, 14, 10, 16, 11).getTime())
  const made = workAwake({ pair: fake.make(), inFlight: () => true, now: () => fake.clock.now })
  await made.hear(fake.listing())
  const end = fake.starts[0].until
  // Asleep from 3 min before the end to 10 s after: no timer fires and no listing comes; at the wake the timers are late.
  fake.clock.now = end + 10_000
  for (const one of fake.seam.pending()) if (one.at <= fake.clock.now) { one.fired = true; one.fn() }
  await settle()
  assert.equal(fake.starts.length, 2, 'one start, not one per late timer')
  assert.equal(fake.starts[1].name, 'work2')
})

test('F172 overlap: Away off with both names running stops both, and starts nothing more', async () => {
  const fake = pairPc(new Date(2026, 11, 14, 10, 16, 11).getTime())
  const work = { busy: true }
  const made = workAwake({ pair: fake.make(), inFlight: () => work.busy, now: () => fake.clock.now })
  await made.hear(fake.listing())
  fake.clock.now = fake.starts[0].until - 60_000
  for (const one of fake.seam.pending()) if (one.at <= fake.clock.now) { one.fired = true; one.fn() }
  await settle()
  await made.hear(fake.listing())
  assert.deepEqual(fake.alive().map(one => one.name).sort(), ['work', 'work2'])
  work.busy = false
  fake.clock.now += WORK_QUIET_MS
  await made.hear(fake.listing())
  assert.deepEqual([...new Set(fake.stops)].sort(), ['K:\\keep\\stay-awake-work.stop', 'K:\\keep\\stay-awake-work2.stop'])
  assert.equal(fake.seam.pending().length, 0)
  fake.clock.now += 3 * 60 * MIN
  for (const one of fake.seam.pending()) if (one.at <= fake.clock.now) { one.fired = true; one.fn() }
  await made.hear({ list: [], takenAt: fake.clock.now })
  assert.equal(fake.starts.length, 2)
})

test('F172 overlap: a board restart while both run starts no third; it waits for the older one\'s end and renews the newer one once, under the free name', async () => {
  const fake = pairPc(new Date(2026, 11, 14, 12, 15, 0).getTime())
  // Left from the board before the restart: work ends at 12:16, work2 (its renewal) runs until 14:15.
  fake.running.push({ name: 'work', until: new Date(2026, 11, 14, 12, 16).getTime(), from: fake.clock.now - 2 * 60 * MIN, endsAt: new Date(2026, 11, 14, 12, 16, 2).getTime(), pid: 61 })
  fake.running.push({ name: 'work2', until: new Date(2026, 11, 14, 14, 15).getTime(), from: fake.clock.now - 30_000, endsAt: new Date(2026, 11, 14, 14, 15, 2).getTime(), pid: 62 })
  const made = workAwake({ pair: fake.make(), inFlight: () => true, now: () => fake.clock.now })
  const to = new Date(2026, 11, 14, 14, 20).getTime()
  let tick = 0
  while (fake.clock.now < to) {
    fake.clock.now += 1000
    tick += 1
    for (const one of fake.seam.pending()) if (one.at <= fake.clock.now) { one.fired = true; one.fn() }
    if (tick % 30 === 0) await made.hear(fake.listing())
    else await settle()
    if (fake.clock.now < new Date(2026, 11, 14, 14, 0).getTime()) assert.equal(fake.starts.length, 0, 'no third start')
  }
  assert.equal(fake.starts.length, 1, 'one renewal')
  assert.equal(fake.starts[0].name, 'work')
  assert.ok(fake.starts[0].at < new Date(2026, 11, 14, 14, 15).getTime())
  assert.equal(fake.starts[0].clash, false)
})

test('F172: no renewal once the work is over (the wish went off): the timer is taken back and its end starts nothing', async () => {
  const clock = { now: new Date(2026, 11, 14, 10, 16, 11).getTime() }
  const seam = fakeTimers(clock)
  const starts = []
  const pair = keepers({
    dir: 'K:\\keep', name: WORK_PAIR_NAME, now: () => clock.now, exists: () => true, setTimer: seam.setTimer, clearTimer: seam.clearTimer,
    run: async script => { starts.push(script); return '0 4321' }, writeStop: async () => {}, removeStop: async () => {},
  })
  const work = { busy: true }
  const made = workAwake({ pair, inFlight: () => work.busy, now: () => clock.now })
  await made.hear({ list: [], takenAt: clock.now })
  assert.equal(seam.pending().length, 2, 'the overlap timer and the end timer')
  work.busy = false
  clock.now += WORK_QUIET_MS
  made.wanted()
  await settle()
  assert.equal(seam.pending().length, 0, 'taken back when the wish went off')
  await runTo(clock, seam, new Date(2026, 11, 14, 12, 30, 0).getTime())
  assert.equal(starts.length, 1)
})

test('F172 overlap: work2 is the board\'s own (never a chat\'s pair, never Away\'s); Away\'s pair has its own second name, away2 (F172 part 2)', async () => {
  for (const one of [proc(71, guardLine('work2')), proc(72, keeperLine('work2'))]) {
    assert.equal(isOtherPair(one), false)
    assert.equal(isBoardPair(one), false)
    assert.equal(isPairNamed(WORK_PAIR_NAME)(one), false, 'the name rule stays exact')
  }
  // The work keepers count a listed work2 as their pair: no start beside it.
  const fake = pc()
  const work = fake.pairOf(WORK_PAIR_NAME)
  await work.sync({ ask: 2 * 60 * MIN }, fake.listing([proc(71, guardLine('work2'))]))
  assert.equal(fake.starts.length, 0)
  // Away's keepers start under away first, and off writes the stop file of away and away2, never work's.
  const away = fake.pairOf('away')
  await away.sync({ since: 1, who: 'x', until: null, weekStopAt: null }, fake.listing())
  await away.sync(null, fake.listing(AWAY_PAIR))
  assert.deepEqual([...new Set(fake.stops)], ['K:\\keep\\stay-awake-away.stop', 'K:\\keep\\stay-awake-away2.stop'])
  assert.match(fake.starts[0], /-Name away'/)
  for (const one of [proc(73, guardLine('away2')), proc(74, keeperLine('away2'))]) {
    assert.equal(isOtherPair(one), false, 'away2 is never a chat\'s pair')
    assert.equal(isBoardPair(one), true, 'away2 is Away\'s')
    assert.equal(isPairNamed(WORK_PAIR_NAME)(one), false)
  }
})

/** F172 (chat 1's review): runs the work pair on the fake PC for `hours`, a listing every 30 s; answers the seconds no pair held the PC. */
async function runWork(fake, made, hours, each = () => {}) {
  const stopAt = fake.clock.now + hours * 60 * MIN
  let gaps = 0
  let tick = 0
  while (fake.clock.now < stopAt) {
    fake.clock.now += 1000
    tick += 1
    for (const one of fake.seam.pending()) if (one.at <= fake.clock.now) { one.fired = true; one.fn() }
    if (tick % 30 === 0) await made.hear(fake.listing())
    else await settle()
    if (fake.clock.now > fake.starts[0].at + 5_000 && !fake.holds()) gaps += 1
    each()
  }
  return gaps
}

test('F172 review: an overlap start WMI refuses once is tried again 15 s later, while the old pair runs: no second without a pair that holds the PC; "did not start" stands until then', async () => {
  const fake = pairPc(new Date(2026, 11, 14, 10, 16, 11).getTime(), i => i === 1)
  const pair = fake.make()
  const made = workAwake({ pair, inFlight: () => true, now: () => fake.clock.now })
  await made.hear(fake.listing())
  const end = fake.starts[0].until
  const notes = []
  const gaps = await runWork(fake, made, 2.5, () => { if (fake.clock.now > end - OVERLAP_MS && fake.clock.now < end) notes.push(pair.note()) })
  assert.equal(gaps, 0, `seconds with no pair that holds the PC: ${gaps}`)
  assert.equal(fake.starts[1].refused, true)
  assert.equal(fake.starts[1].name, 'work2')
  assert.equal(fake.starts[2].name, 'work2')
  assert.equal(fake.starts[2].refused, false)
  const retryAfter = fake.starts[2].at - fake.starts[1].at
  assert.ok(retryAfter >= RETRY_MS && retryAfter < RETRY_MS + 3_000, `tried again after ${retryAfter} ms`)
  assert.equal(fake.starts.length, 3, 'nothing more until the next renewal')
  assert.ok(notes.includes(START_FAILED_NOTE), 'the refusal is told, also while a listing shows the old pair')
  assert.equal(pair.note(), null, 'gone once the new pair runs')
})

test('F172 review: an overlap start refused every time is tried every 15 s until the fallback, never in a burst, and "did not start" stands', async () => {
  const fake = pairPc(new Date(2026, 11, 14, 10, 16, 11).getTime(), i => i >= 1)
  const pair = fake.make()
  const made = workAwake({ pair, inFlight: () => true, now: () => fake.clock.now })
  await made.hear(fake.listing())
  const end = fake.starts[0].until
  let noteAtEnd = null
  await runWork(fake, made, 2 + 1 / 60, () => { if (fake.clock.now === end - 10_000) noteAtEnd = pair.note() })
  const tried = fake.starts.slice(1).filter(one => one.at <= end + 60_000)
  // 90 s before the end, then 15 s after each refusal (a start takes 1.5 s here) while that is before the fallback, then the fallback
  // 6 s after the end: -89.5, -73, -56.5, -40, -23.5, -7, +6.5 s.
  assert.equal(tried.length, 7, JSON.stringify(tried.map(one => (one.at - end) / 1000)))
  for (let i = 1; i < tried.length; i += 1) assert.ok(tried[i].at - tried[i - 1].at >= 5_000, 'no burst')
  assert.ok(tried.every(one => one.refused))
  assert.equal(noteAtEnd, START_FAILED_NOTE)
  assert.equal(pair.note(), START_FAILED_NOTE)
})
