// The Away switch's keepers: the board runs a pair of its own (-Name away, its own stop file) and sees, starts and stops only that.
// The scripts are never run here: only their text and made-up listings.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { isBoardPair, isOtherPair, keeperStartScript, keepers, OPEN_ASK_MS, OVERLAP_MS, RENEW_AFTER_MS, startedPid, untilMs, untilText } from '../src/away.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const T0 = 6_000_000
const STOP = 'K:\\keep\\stay-awake-away.stop'
// F172 part 2: Away's second name's stop file; off writes both, Away on again takes both back.
const STOP2 = 'K:\\keep\\stay-awake-away2.stop'
const BOTH = [STOP, STOP2]
const AWAY = { since: 1, who: 'x', until: null, weekStopAt: null }

const guardLine = tail => `powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "K:\\keep\\stay-awake-guard.ps1" -Until "2026-11-29 18:00"${tail}`
const keeperLine = tail => `powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "K:\\keep\\stay-awake.ps1" -Until 2026-11-29T18:00${tail}`
const proc = (pid, commandLine) => ({ pid, name: 'powershell.exe', commandLine })
const BOARD_GUARD = proc(4321, guardLine(' -Name away'))
const BOARD_KEEPER = proc(4322, keeperLine(' -Name away'))
const PERSON_GUARD = proc(7, guardLine(''))
const PERSON_KEEPER = proc(8, keeperLine(''))

/** Keepers on a fake PC: WMI answers `answer` to a start, `startTakes` ms pass during it; the stop files written and taken back are listed. */
function fake({ answer = '0 4321', startTakes = 0, scripts = true, clock = { now: T0 } } = {}) {
  const starts = []
  const stops = []
  const removed = []
  const gone = []
  const made = keepers({
    dir: 'K:\\keep', now: () => clock.now, exists: () => scripts,
    run: async script => { starts.push(script); clock.now += startTakes; return typeof answer === 'function' ? answer() : answer },
    writeStop: async path => { stops.push(path) },
    removeStop: async path => { removed.push(path) },
    leftover: async () => { gone.push(1) },
  })
  return { made, starts, stops, removed, gone, clock }
}

test('the board\'s pair is any keeper script with -Name away (F172 part 2: or away2), in any spelling; nothing else', () => {
  for (const name of ['-Name away', '-Name "away"', "-Name 'away'", '-name AWAY', '-Name away2', '-Name "away2"', '-name AWAY2']) {
    assert.equal(isBoardPair(proc(1, guardLine(` ${name}`))), true, name)
    assert.equal(isBoardPair(proc(1, keeperLine(` ${name}`))), true, name)
  }
  for (const tail of ['', ' -Name other', ' -Name awayx', ' -Name "away3"', ' -Name away22']) assert.equal(isBoardPair(proc(1, guardLine(tail))), false, tail)
  // away2 is the board's own, never a chat's pair.
  for (const one of [proc(1, guardLine(' -Name away2')), proc(2, keeperLine(' -Name away2'))]) assert.equal(isOtherPair(one), false)
  assert.equal(isBoardPair(proc(1, 'powershell.exe -NoProfile -Command $line = \'powershell.exe -File "K:\\keep\\stay-awake-guard.ps1" -Name away\'')), false, 'the board\'s own starter')
  assert.equal(isBoardPair(proc(1, 'node.exe C:\\tools\\other.js -Name away')), false)
})

test('Away on and no board pair in the listing: start once, not again within 2 minutes, again after; a listed pair needs no start; a pair that vanished is started at once', async () => {
  const { made, starts, clock } = fake()
  await made.sync(AWAY, { list: [] })
  assert.equal(starts.length, 1)
  clock.now += 119_000
  await made.sync(AWAY, { list: [] })
  assert.equal(starts.length, 1)
  clock.now += 1_000
  await made.sync(AWAY, { list: [] })
  assert.equal(starts.length, 2)
  await made.sync(AWAY, { list: [BOARD_GUARD] })
  clock.now += 10 * 60_000
  await made.sync(AWAY, { list: [BOARD_GUARD, BOARD_KEEPER] })
  assert.equal(starts.length, 2)
  await made.sync(AWAY, { list: [] })
  assert.equal(starts.length, 3)
})

test('the person\'s own pair and the board\'s starter are never seen as ours: Away on still starts its own pair, Away off writes nothing', async () => {
  const starter = proc(50, 'powershell.exe -NonInteractive -Command $line = \'powershell.exe -File "K:\\keep\\stay-awake-guard.ps1" -Name away\'')
  const { made, starts, stops } = fake()
  await made.sync(AWAY, { list: [PERSON_GUARD, PERSON_KEEPER, starter] })
  assert.equal(starts.length, 1)
  assert.match(starts[0], /-Name away/)
  await made.sync(null, { list: [PERSON_GUARD, PERSON_KEEPER] })
  assert.deepEqual(stops, [], 'a pair without -Name away is never stopped')
})

test('Away off writes the pair\'s own stop file once, again on each listing that still shows the pair, gives up after 10 minutes with a note, and is done when the pair is gone', async () => {
  const { made, stops, clock } = fake()
  await made.sync(AWAY, { list: [] })
  await made.sync(null, null)
  assert.deepEqual(stops, BOTH, 'never stay-awake.stop')
  await made.sync(null, null)
  assert.equal(stops.length, 2, 'no listing: not again')
  assert.equal(made.wantsListing(), true)
  clock.now += 30_000
  await made.sync(null, { list: [BOARD_GUARD, BOARD_KEEPER] })
  assert.equal(stops.length, 4)
  clock.now += 9 * 60_000 - 30_001
  await made.sync(null, { list: [BOARD_KEEPER] })
  assert.equal(stops.length, 6)
  clock.now = T0 + 10 * 60_000 - 1
  await made.sync(null, { list: [BOARD_KEEPER] })
  assert.equal(stops.length, 8, 'still writing at 9:59')
  clock.now += 1
  await made.sync(null, { list: [BOARD_KEEPER] })
  assert.equal(stops.length, 8, 'given up')
  assert.equal(made.note(), 'The keepers did not end: the PC may stay awake.')
  assert.equal(made.wantsListing(), false)
  const done = fake()
  await done.made.sync(AWAY, { list: [] })
  await done.made.sync(null, null)
  done.clock.now += 130_000
  await done.made.sync(null, { list: [BOARD_GUARD] })
  await done.made.sync(null, { list: [] })
  assert.equal(done.made.wantsListing(), false, 'the pair is gone')
  await done.made.sync(null, { list: [] })
  assert.equal(done.stops.length, 4)
})

test('Away that was never on writes nothing', async () => {
  const { made, stops, starts } = fake()
  await made.sync(null, null)
  await made.sync(null, { list: [] })
  assert.deepEqual([stops.length, starts.length], [0, 0])
  assert.equal(readFileSync(join(HERE, '..', 'src', 'away.mjs'), 'utf8').match(/\b(?:kill|taskkill|Stop-Process)\b/gi)?.length ?? 0, 0, 'never any kill')
})

test('after a restart with Away off, one listing is wanted, and a board pair still listed is stopped the same way', async () => {
  const { made, stops } = fake()
  assert.equal(made.wantsListing(), true, 'nothing read yet')
  await made.sync(null, null)
  assert.equal(stops.length, 0)
  assert.equal(made.wantsListing(), true)
  await made.sync(null, { list: [BOARD_GUARD, BOARD_KEEPER] })
  assert.deepEqual(stops, BOTH)
  const clean = fake()
  await clean.made.sync(null, { list: [PERSON_GUARD] })
  assert.deepEqual([clean.stops.length, clean.made.wantsListing()], [0, false])
})

test('Away on again while a stop is being written takes the pair\'s stop file back at once, once', async () => {
  const { made, removed, starts } = fake()
  await made.sync(AWAY, { list: [] })
  await made.sync(null, null)
  assert.equal(removed.length, 0)
  await made.sync(AWAY, { list: [BOARD_GUARD] })
  assert.deepEqual(removed, BOTH)
  await made.sync(AWAY, { list: [BOARD_GUARD] })
  assert.equal(removed.length, 2)
  assert.equal(starts.length, 1)
})

test('calls run one after another: Away off during a start writes the stop once after it returns; a listing taken before it returned says nothing', async () => {
  let release
  const starts = []
  const stops = []
  const clock = { now: T0 }
  const made = keepers({
    dir: 'K:\\keep', now: () => clock.now, exists: () => true,
    run: script => new Promise(done => { starts.push(script); release = () => { clock.now += 1_000; done('0 99') } }),
    writeStop: async path => { stops.push(path) },
  })
  const on = made.sync(AWAY, { list: [] })
  const off = made.sync(null, null)
  await new Promise(done => setImmediate(done))
  assert.equal(stops.length, 0)
  release()
  await Promise.all([on, off])
  assert.deepEqual([starts.length, stops], [1, BOTH])
  // Stale: a snapshot from during the start, after the 2 minutes: ignored, so no second start; a fresh one starts again.
  const a = fake({ startTakes: 1_000 })
  await a.made.sync(AWAY, { list: [] })
  a.clock.now += 130_000
  await a.made.sync(AWAY, { list: [], takenAt: T0 + 500 })
  assert.equal(a.starts.length, 1)
  await a.made.sync(AWAY, { list: [], takenAt: a.clock.now })
  assert.equal(a.starts.length, 2)
})

test('a failed start (WMI refused, no answer, or a throw) is told while Away is on, cleared by a listing that shows the pair or by Away off, and tried again after 2 minutes', async () => {
  for (const answer of ['8 0', '', () => { throw new Error('timeout') }]) {
    const { made, starts, clock } = fake({ answer })
    await made.sync(AWAY, { list: [] })
    assert.equal(made.note(), 'The keepers did not start: the PC may sleep.')
    clock.now += 121_000
    await made.sync(AWAY, { list: [] })
    assert.equal(starts.length, 2)
    await made.sync(null, null)
    assert.equal(made.note(), null)
  }
  let answer = ''
  const { made, clock } = fake({ answer: () => answer })
  await made.sync(AWAY, { list: [] })
  clock.now += 121_000
  answer = '0 4321'
  await made.sync(AWAY, { list: [] })
  assert.equal(made.note(), 'The keepers did not start: the PC may sleep.', 'WMI only says that a process was made')
  await made.sync(AWAY, { list: [BOARD_GUARD] })
  assert.equal(made.note(), null, 'a listing that shows the pair clears it')
})

test('without the scripts nothing happens, no listing is wanted, and the note says so only while Away is on', async () => {
  const { made, starts, stops } = fake({ scripts: false })
  assert.equal(made.note(), null)
  await made.sync(AWAY, { list: [] })
  assert.equal(made.note(), 'No keepers here: the PC may sleep.')
  await made.sync(null, { list: [BOARD_GUARD] })
  assert.deepEqual([starts.length, stops.length, made.wantsListing(), made.note()], [0, 0, false, null])
})

test('the old ownership file is removed once, at the first call', async () => {
  const { made, gone } = fake()
  await made.sync(null, null)
  await made.sync(AWAY, { list: [] })
  assert.equal(gone.length, 1)
})

test('a keeper pair a chat started is plain information (info, never the problem note), told only in the 10 minutes after the person switches Away off', async () => {
  const clock = { now: T0 }
  const { made } = fake({ clock })
  // Never Away in this run: a chat's pair all night is not told at all.
  await made.sync(null, { list: [PERSON_KEEPER] })
  assert.deepEqual([made.note(), made.info()], [null, null])
  await made.sync(AWAY, { list: [BOARD_GUARD] })
  assert.equal(made.info(), null)
  await made.sync(null, { list: [PERSON_KEEPER] })
  assert.deepEqual([made.note(), made.info()], [null, 'The PC still stays awake: a keeper a chat started runs until 18:00.'])
  await made.sync(null, { list: [proc(9, 'powershell.exe -File "K:\\keep\\stay-awake-guard.ps1"')] })
  assert.equal(made.info(), 'The PC still stays awake: a keeper a chat started runs.')
  clock.now += 10 * 60_000
  assert.equal(made.info(), null)
  await made.sync(AWAY, { list: [BOARD_GUARD, PERSON_GUARD] })
  assert.equal(made.info(), null)
})

test('keeperStartScript: WMI Create with a hidden startup, the guard hidden and named away, its until, a quote in the path kept safe, the pair\'s own stop file removed first, the answer printed', () => {
  const script = keeperStartScript({ dir: "C:\\Users\\o'brien\\keep", until: '2026-11-29 18:00' })
  assert.match(script, /New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @\{ ShowWindow = \[uint16\]0 \}/)
  assert.match(script, /Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @\{ CommandLine = \$line; ProcessStartupInformation = \$si \}/)
  assert.match(script, /-WindowStyle Hidden -File "C:\\Users\\o''brien\\keep\\stay-awake-guard\.ps1" -Until "2026-11-29 18:00" -Name away'/)
  assert.match(script, /Remove-Item -LiteralPath 'C:\\Users\\o''brien\\keep\\stay-awake-away\.stop'/)
  assert.doesNotMatch(script, /stay-awake\.stop/, 'the person\'s own stop file is never touched')
  assert.doesNotMatch(script, /o'brien/, 'the single quote is doubled everywhere')
  assert.doesNotMatch(script, /Out-Null/)
  assert.match(script, /Write-Output[^\n]*ReturnValue[^\n]*ProcessId/)
  assert.equal(startedPid('0 4321'), 4321)
  assert.equal(startedPid('8 0'), null)
  assert.equal(startedPid('2 77'), null)
  assert.equal(untilText(new Date(2026, 10, 29, 7, 5).getTime()), '2026-11-29 07:05')
})

/** F172: Away's keepers with a fake timer seam on a fake clock (local December 2026 times, as the guard reads them). */
function timed(answer = '0 4321') {
  const clock = { now: new Date(2026, 11, 14, 10, 0, 30).getTime() }
  const timers = []
  const starts = []
  const stops = []
  const made = keepers({
    dir: 'K:\\keep', now: () => clock.now, exists: () => true,
    setTimer: (fn, ms) => { const one = { fn, at: clock.now + ms, cleared: false, fired: false, unref() { this.unrefd = true } }; timers.push(one); return one },
    clearTimer: one => { one.cleared = true },
    run: async script => { starts.push({ script, at: clock.now }); return answer },
    writeStop: async path => { stops.push(path) }, removeStop: async () => {},
  })
  const pending = () => timers.filter(one => !one.cleared && !one.fired)
  const settle = async () => { for (let i = 0; i < 5; i += 1) await new Promise(done => setImmediate(done)) }
  const runTo = async to => {
    while (clock.now < to) {
      clock.now = Math.min(to, clock.now + 1000)
      for (const one of pending()) if (one.at <= clock.now) { one.fired = true; one.fn() }
      await settle()
    }
  }
  const at = (h, m, s = 0, d = 14) => new Date(2026, 11, d, h, m, s).getTime()
  const pairUntil = until => [proc(4321, `powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "K:\\keep\\stay-awake-guard.ps1" -Until "${until}" -Name away`)]
  return { clock, timers, pending, starts, stops, made, runTo, at, pairUntil, settle }
}

test('F172: untilMs reads both spellings of an until as local time, and untilText back', () => {
  assert.equal(untilMs('2026-12-14 12:16'), new Date(2026, 11, 14, 12, 16).getTime())
  assert.equal(untilMs('2026-12-14T12:16'), new Date(2026, 11, 14, 12, 16).getTime())
  assert.equal(untilText(untilMs('2026-12-14 12:16')), '2026-12-14 12:16')
  assert.equal(untilMs(''), null)
  assert.equal(untilMs(undefined), null)
})

test('F172: Away\'s pair keeps the person\'s until: no renewal timer is armed, and nothing starts it again past that until without a listing', async () => {
  const t = timed()
  const away = { ...AWAY, until: t.at(12, 16, 30) }
  await t.made.sync(away, { list: [], takenAt: t.clock.now })
  assert.equal(t.starts.length, 1)
  assert.match(t.starts[0].script, /-Until "2026-12-14 12:16" -Name away/)
  assert.equal(t.pending().length, 0, 'no renewal armed at the start')
  t.clock.now += 3 * 60_000
  await t.made.sync(away, { list: t.pairUntil('2026-12-14 12:16'), takenAt: t.clock.now })
  assert.equal(t.pending().length, 0, 'nor from a listing that shows the pair')
  await t.runTo(t.at(12, 40))
  assert.equal(t.starts.length, 1, 'never renewed past the person\'s until')
})

test('F172: Away without an until (the 24-hour ask) is renewed OVERLAP_MS before its end under away2 (F172 part 2), the end timer the fallback; a timer that fires early is armed again; a new end re-arms and takes the old timers back', async () => {
  const t = timed()
  await t.made.sync(AWAY, { list: [], takenAt: t.clock.now })
  assert.match(t.starts[0].script, /-Until "2026-12-15 10:00" -Name away'/)
  assert.deepEqual(t.pending().map(one => one.at), [t.at(10, 0, 0, 15) - OVERLAP_MS, t.at(10, 0, 0, 15) + RENEW_AFTER_MS], 'the overlap and the fallback')
  const first = t.pending()
  assert.ok(first.every(one => one.unrefd))
  // A listing that shows a pair with another until (a pair of an earlier run of the board) moves the timers.
  t.clock.now += 60_000
  await t.made.sync(AWAY, { list: t.pairUntil('2026-12-14 20:00'), takenAt: t.clock.now })
  assert.ok(first.every(one => one.cleared))
  assert.deepEqual(t.pending().map(one => one.at), [t.at(20, 0) - OVERLAP_MS, t.at(20, 0) + RENEW_AFTER_MS])
  // Early: the overlap timer fires 10 s before its time (a clock that moved): nothing starts, it is armed for the rest.
  const second = t.pending()[0]
  t.clock.now = second.at - 10_000
  second.fired = true
  second.fn()
  await t.settle()
  assert.equal(t.starts.length, 1)
  assert.equal(t.pending().length, 2)
  await t.runTo(t.at(20, 5))
  assert.equal(t.starts.length, 2, 'renewed before its end with no listing, once')
  assert.equal(t.starts[1].at, t.at(20, 0) - OVERLAP_MS)
  assert.match(t.starts[1].script, /-Until "2026-12-15 19:58" -Name away2'/)
})

test('F172: Away off (its stop runs) means no renewal: the timer is taken back; Away on again with a pair that was started from a listing after the end starts nothing more', async () => {
  const t = timed()
  await t.made.sync(AWAY, { list: [], takenAt: t.clock.now })
  t.clock.now += 3 * 60_000
  await t.made.sync(AWAY, { list: t.pairUntil('2026-12-14 12:00'), takenAt: t.clock.now })
  assert.equal(t.pending().length, 2)
  await t.made.sync(null, { list: t.pairUntil('2026-12-14 12:00'), takenAt: t.clock.now })
  assert.equal(t.pending().length, 0, 'off takes the timers back')
  assert.deepEqual(t.stops, BOTH)
  await t.runTo(t.at(12, 5))
  assert.equal(t.starts.length, 1, 'no start while off')
  // On again: the listing shows the pair (until 13:00); the PC sleeps through the overlap; at 13:00:02 a listing finds it gone and starts
  // it: the fallback timer starts no second one.
  const u = timed()
  await u.made.sync(AWAY, { list: u.pairUntil('2026-12-14 13:00'), takenAt: u.clock.now })
  assert.equal(u.starts.length, 0)
  u.clock.now = u.at(13, 0, 2)
  await u.made.sync(AWAY, { list: [], takenAt: u.clock.now })
  assert.equal(u.starts.length, 1)
  await u.runTo(u.at(13, 5))
  assert.equal(u.starts.length, 1, 'no double start')
})

test('F172: a start WMI refused arms no renewal (the 2-minute rule and the listings go on as before)', async () => {
  const t = timed('5 0')
  await t.made.sync(AWAY, { list: [], takenAt: t.clock.now })
  assert.equal(t.starts.length, 1)
  assert.equal(t.pending().length, 0)
})

/**
 * F172 part 2: a fake PC that runs the Away pairs the keepers start (as workAwake.test.mjs's pairPc for the work pair). A guard runs from
 * its start to its until plus 2 s (it looks every 5 s) and holds the PC from 3 s after its start to its until; a start under a name that
 * already runs ends at once (the mutex); a start takes 1.5 s.
 */
function awayPc(startAt) {
  const clock = { now: startAt }
  const timers = []
  const pending = () => timers.filter(one => !one.cleared && !one.fired)
  const running = []
  const starts = []
  const stops = []
  const removed = []
  const run = async script => {
    const name = /-Name (\w+)'/.exec(script)[1]
    const until = untilMs(/-Until "([^"]+)"/.exec(script)[1])
    const clash = running.some(one => one.name === name && clock.now < one.endsAt)
    starts.push({ name, until, at: clock.now, clash })
    if (!clash) running.push({ name, until, from: clock.now, endsAt: until + 2_000, pid: 100 + starts.length })
    clock.now += 1_500
    return `0 ${100 + starts.length}`
  }
  const make = () => keepers({
    dir: 'K:\\keep', now: () => clock.now, exists: () => true, run,
    setTimer: (fn, ms) => { const one = { fn, at: clock.now + ms, cleared: false, fired: false, unrefd: false, unref() { this.unrefd = true } }; timers.push(one); return one },
    clearTimer: one => { one.cleared = true },
    writeStop: async path => { stops.push(path) }, removeStop: async path => { removed.push(path) },
  })
  const alive = () => running.filter(one => one.from <= clock.now && clock.now < one.endsAt)
  const line = one => proc(one.pid, `powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "K:\\keep\\stay-awake-guard.ps1" -Until "${untilText(one.until)}" -Name ${one.name}`)
  const listing = () => ({ list: alive().map(line), takenAt: clock.now })
  const holds = () => alive().some(one => clock.now >= one.from + 3_000 && clock.now < one.until)
  const settle = async () => { for (let i = 0; i < 5; i += 1) await new Promise(done => setImmediate(done)) }
  /** Second by second to `to`: each due timer fires, a listing every 30 s; `each()` after every second. */
  const runTo = async (made, wish, to, each = () => {}) => {
    let tick = 0
    while (clock.now < to) {
      clock.now += 1000
      tick += 1
      for (const one of pending()) if (one.at <= clock.now) { one.fired = true; one.fn() }
      if (tick % 30 === 0) await made.sync(wish(), listing())
      else await settle()
      each()
    }
  }
  return { clock, timers, pending, running, starts, stops, removed, make, alive, listing, holds, runTo }
}
const at = (h, m, s = 0, d = 14) => new Date(2026, 11, d, h, m, s).getTime()
/** The wish as the CPU limiter gives it: Away ends by its until once that passed (src/cpu.mjs endAway('until')). */
const until = (fake, wish) => () => (wish.until !== null && fake.clock.now >= wish.until ? null : { ...wish })
const OPEN = { since: 1, who: 'x', until: null, weekStopAt: null }

test('F172 part 2: an open Away wish across its renewals: at every second one name is listed and holds the PC; the next pair starts under the other name before the old one ends, away -> away2 -> away', async () => {
  const fake = awayPc(at(10, 16, 11))
  const made = fake.make()
  await made.sync(OPEN, fake.listing())
  assert.deepEqual(fake.starts.map(one => [one.name, one.until]), [['away', at(10, 16, 0, 15)]])
  let gaps = 0
  for (let round = 0; round < 2; round += 1) {
    const end = fake.starts.at(-1).until
    // Asleep-free hours in between: the pair runs on by itself; the look is the 5 minutes around each end.
    fake.clock.now = end - 5 * 60_000
    await made.sync(OPEN, fake.listing())
    await fake.runTo(made, () => OPEN, end + 5 * 60_000, () => {
      if (fake.listing().list.length === 0 || !fake.holds()) gaps += 1
      assert.ok(new Set(fake.alive().map(one => one.name)).size <= 2)
    })
  }
  assert.equal(gaps, 0, `seconds with no pair listed that holds the PC: ${gaps}`)
  assert.deepEqual(fake.starts.map(one => one.name), ['away', 'away2', 'away'], 'two renewals, taking turns')
  assert.ok(fake.starts.every(one => !one.clash), 'no start under a name that still runs')
  for (let i = 1; i < fake.starts.length; i += 1) {
    const before = fake.starts[i - 1].until
    assert.ok(fake.starts[i].at < before && before - fake.starts[i].at <= 2 * 60_000, `start ${i} came ${(before - fake.starts[i].at) / 1000} s before the old until`)
    assert.ok(fake.starts[i].until - fake.starts[i].at <= OPEN_ASK_MS, 'an open wish asks OPEN_ASK_MS')
  }
  assert.deepEqual(fake.stops, [], 'the old pair ends by itself')
  assert.ok(fake.timers.every(one => one.unrefd))
})

test('F172 part 2: the person moves Away\'s until later while it stays on: one name holds across the old until, the new pair asks the new until, nothing is renewed at it', async () => {
  const fake = awayPc(at(10, 16, 11))
  const made = fake.make()
  const wish = { ...OPEN, until: at(12, 0) }
  await made.sync(wish, fake.listing())
  assert.deepEqual(fake.starts.map(one => [one.name, one.until]), [['away', at(12, 0)]])
  assert.equal(fake.pending().length, 0, 'the person\'s until: no renewal armed')
  // 11:00: the person moves it to 14:00; it reaches the keepers by the level change, with no listing.
  fake.clock.now = at(11, 0)
  wish.until = at(14, 0)
  await made.sync({ ...wish }, null)
  assert.deepEqual(fake.pending().map(one => one.at), [at(12, 0) - OVERLAP_MS, at(12, 0) + RENEW_AFTER_MS], 'armed at once, without a listing')
  let gaps = 0
  await fake.runTo(made, until(fake, wish), at(14, 10), () => {
    if (fake.clock.now < at(14, 0) && (fake.listing().list.length === 0 || !fake.holds())) gaps += 1
  })
  assert.equal(gaps, 0, `seconds before 14:00 with no pair that holds the PC: ${gaps}`)
  assert.deepEqual(fake.starts.map(one => [one.name, one.until]), [['away', at(12, 0)], ['away2', at(14, 0)]], 'one renewal, under away2, until the person\'s 14:00')
  assert.ok(fake.starts[1].at < at(12, 0) && !fake.starts[1].clash)
  assert.deepEqual(fake.alive(), [], 'nothing runs past 14:00')
  assert.equal(fake.pending().length, 0, 'no renewal at 14:00')
})

test('F172 part 2: never past the person\'s until: an unmoved until starts no second pair and ends at it; a moved one never runs a pair past the new until', async () => {
  // The guard reads the until to the minute: an until with seconds in the pair's own minute is not later, and arms nothing.
  for (const end of [at(12, 0), at(12, 0, 30)]) {
    const fake = awayPc(at(10, 16, 11))
    const made = fake.make()
    const wish = { ...OPEN, until: end }
    await made.sync(wish, fake.listing())
    // A level change with the same until arms nothing either.
    await made.sync({ ...wish }, null)
    assert.equal(fake.pending().length, 0, 'no renewal armed')
    if (end !== at(12, 0)) continue
    await fake.runTo(made, until(fake, wish), at(12, 10))
    assert.equal(fake.starts.length, 1, 'no second pair')
    assert.equal(fake.starts[0].until, at(12, 0))
    assert.deepEqual(fake.alive(), [], 'it ended at the until')
    assert.equal(fake.pending().length, 0)
  }
  const fake = awayPc(at(10, 16, 11))
  const made = fake.make()
  const wish = { ...OPEN, until: at(12, 0) }
  await made.sync(wish, fake.listing())
  fake.clock.now = at(11, 0)
  wish.until = at(13, 0)
  await made.sync({ ...wish }, null)
  const past = []
  await fake.runTo(made, until(fake, wish), at(13, 30), () => {
    for (const one of fake.alive()) if (one.until > wish.until || fake.clock.now >= wish.until + 3_000) past.push([one.name, untilText(one.until), untilText(fake.clock.now)])
  })
  assert.deepEqual(past.slice(0, 3), [], 'no pair past the person\'s until')
  assert.ok(fake.starts.every(one => one.until <= wish.until))
})

test('F172 part 2: Away off with away and away2 both running writes both stop files and starts nothing more; on again takes both back', async () => {
  const fake = awayPc(at(10, 16, 11))
  const made = fake.make()
  await made.sync(OPEN, fake.listing())
  const end = fake.starts[0].until
  fake.clock.now = end - 60_000
  for (const one of fake.pending()) if (one.at <= fake.clock.now) { one.fired = true; one.fn() }
  await made.sync(OPEN, null)
  await made.sync(OPEN, fake.listing())
  assert.deepEqual(fake.alive().map(one => one.name).sort(), ['away', 'away2'])
  await made.sync(null, fake.listing())
  assert.deepEqual([...new Set(fake.stops)].sort(), BOTH)
  assert.equal(fake.pending().length, 0)
  await made.sync(OPEN, fake.listing())
  assert.deepEqual(fake.removed, BOTH, 'on again takes both back')
  await made.sync(null, fake.listing())
  fake.clock.now += 3 * 60 * 60_000
  for (const one of fake.pending()) if (one.at <= fake.clock.now) { one.fired = true; one.fn() }
  await made.sync(null, { list: [], takenAt: fake.clock.now })
  assert.equal(fake.starts.length, 2)
})

test('F172 part 2: a board restart while away and away2 both run starts no third; the newer one is renewed once, under the free name', async () => {
  const fake = awayPc(at(12, 15))
  // Left from the board before the restart: away ends at 12:16, away2 (its renewal) runs until 12:14 the next day.
  fake.running.push({ name: 'away', until: at(12, 16), from: fake.clock.now - 60 * 60_000, endsAt: at(12, 16, 2), pid: 61 })
  fake.running.push({ name: 'away2', until: at(12, 14, 0, 15), from: fake.clock.now - 30_000, endsAt: at(12, 14, 2, 15), pid: 62 })
  const made = fake.make()
  await made.sync(OPEN, fake.listing())
  await fake.runTo(made, () => OPEN, at(12, 30))
  assert.equal(fake.starts.length, 0, 'no third start')
  fake.clock.now = at(12, 5, 0, 15)
  await made.sync(OPEN, fake.listing())
  await fake.runTo(made, () => OPEN, at(12, 20, 0, 15))
  assert.deepEqual(fake.starts.map(one => [one.name, one.clash]), [['away', false]], 'one renewal, under away')
  assert.ok(fake.starts[0].at < at(12, 14, 0, 15))
})
