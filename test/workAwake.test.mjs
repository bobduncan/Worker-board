// F148: the board holds the PC awake on its own while work is in flight (a landing, a test run that holds a slot, a ticket in the queue
// or its settle room), by a keeper pair of its own (-Name work), and lets it sleep 15 minutes after the last work ended. The scripts
// are never run here: only their text and made-up listings.

import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { isBoardPair, isOtherPair, isPairNamed, keepers, WORK_PAIR_NAME } from '../src/away.mjs'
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
  assert.deepEqual([...new Set(stops)], ['K:\\keep\\stay-awake-work.stop'])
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
  // Away off: only Away's stop file.
  await away.sync(null, fake.listing(AWAY_PAIR, WORK_PAIR))
  await made.hear(fake.listing(AWAY_PAIR, WORK_PAIR))
  assert.deepEqual([...new Set(fake.stops)], ['K:\\keep\\stay-awake-away.stop'])
  // Away on again, work ends: only the work pair's stop file.
  fake.stops.length = 0
  await away.sync(AWAY, fake.listing(AWAY_PAIR, WORK_PAIR))
  work.busy = false
  fake.clock.now += WORK_QUIET_MS
  await made.hear(fake.listing(AWAY_PAIR, WORK_PAIR))
  await away.sync(AWAY, fake.listing(AWAY_PAIR, WORK_PAIR))
  assert.deepEqual([...new Set(fake.stops)], ['K:\\keep\\stay-awake-work.stop'])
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

test('F172: the work pair is started again right at its end (under 30 s after its until), with no listing in between: the PC that idle-sleeps then never waits for the next look', async () => {
  const clock = { now: new Date(2026, 11, 14, 10, 16, 11).getTime() }
  const seam = fakeTimers(clock)
  const starts = []
  const pair = keepers({
    dir: 'K:\\keep', name: WORK_PAIR_NAME, now: () => clock.now, exists: () => true, setTimer: seam.setTimer, clearTimer: seam.clearTimer,
    run: async script => { starts.push({ script, at: clock.now }); return '0 4321' },
    writeStop: async () => {}, removeStop: async () => {},
  })
  const made = workAwake({ pair, inFlight: () => true, now: () => clock.now })
  await made.hear({ list: [], takenAt: clock.now })
  assert.equal(starts.length, 1)
  assert.match(starts[0].script, /-Until "2026-12-14 12:16" -Name work/)
  const listed = until => [proc(51, `powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "K:\\keep\\stay-awake-guard.ps1" -Until "${until}" -Name work`), proc(52, `powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "K:\\keep\\stay-awake.ps1" -Until ${until.replace(' ', 'T')} -Name work`)]
  // Listings every 30 s show the pair while it runs; the last one comes 10 s before its end.
  const end = new Date(2026, 11, 14, 12, 16, 0).getTime()
  while (clock.now + 30_000 <= end - 10_000) {
    clock.now += 30_000
    await made.hear({ list: listed('2026-12-14 12:16'), takenAt: clock.now })
  }
  assert.equal(starts.length, 1, 'no start while the pair is listed')
  // Then the PC goes quiet: no listing at all (it went to sleep, or the CPU pass is slow).
  await runTo(clock, seam, end + 10 * MIN)
  assert.equal(starts.length, 2, 'started again at its end without a listing')
  assert.ok(starts[1].at - end < 30_000, `the gap was ${starts[1].at - end} ms`)
  assert.ok(starts[1].at - end >= 5_000, 'not before the old guard let go of its mutex (it looks every 5 s)')
  assert.match(starts[1].script, /-Until "2026-12-14 14:16" -Name work/)
  assert.ok(seam.timers.every(one => one.unrefd), 'every timer is unref\'d')
  assert.equal(seam.pending().length, 1, 'one timer, armed for the new pair\'s end')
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
  assert.equal(seam.pending().length, 1)
  work.busy = false
  clock.now += WORK_QUIET_MS
  made.wanted()
  await settle()
  assert.equal(seam.pending().length, 0, 'taken back when the wish went off')
  await runTo(clock, seam, new Date(2026, 11, 14, 12, 30, 0).getTime())
  assert.equal(starts.length, 1)
})
