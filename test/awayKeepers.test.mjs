// The Away switch's keepers: the board runs a pair of its own (-Name away, its own stop file) and sees, starts and stops only that.
// The scripts are never run here: only their text and made-up listings.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { isBoardPair, keeperStartScript, keepers, startedPid, untilText } from '../src/away.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const T0 = 6_000_000
const STOP = 'K:\\keep\\stay-awake-away.stop'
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

test('the board\'s pair is any keeper script with -Name away, in any spelling; nothing else', () => {
  for (const name of ['-Name away', '-Name "away"', "-Name 'away'", '-name AWAY']) {
    assert.equal(isBoardPair(proc(1, guardLine(` ${name}`))), true, name)
    assert.equal(isBoardPair(proc(1, keeperLine(` ${name}`))), true, name)
  }
  for (const tail of ['', ' -Name other', ' -Name awayx', ' -Name "away2"']) assert.equal(isBoardPair(proc(1, guardLine(tail))), false, tail)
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
  assert.deepEqual(stops, [STOP], 'never stay-awake.stop')
  await made.sync(null, null)
  assert.equal(stops.length, 1, 'no listing: not again')
  assert.equal(made.wantsListing(), true)
  clock.now += 30_000
  await made.sync(null, { list: [BOARD_GUARD, BOARD_KEEPER] })
  assert.equal(stops.length, 2)
  clock.now += 9 * 60_000 - 30_001
  await made.sync(null, { list: [BOARD_KEEPER] })
  assert.equal(stops.length, 3)
  clock.now = T0 + 10 * 60_000 - 1
  await made.sync(null, { list: [BOARD_KEEPER] })
  assert.equal(stops.length, 4, 'still writing at 9:59')
  clock.now += 1
  await made.sync(null, { list: [BOARD_KEEPER] })
  assert.equal(stops.length, 4, 'given up')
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
  assert.equal(done.stops.length, 2)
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
  assert.deepEqual(stops, [STOP])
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
  assert.deepEqual(removed, [STOP])
  await made.sync(AWAY, { list: [BOARD_GUARD] })
  assert.equal(removed.length, 1)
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
  assert.deepEqual([starts.length, stops], [1, [STOP]])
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
