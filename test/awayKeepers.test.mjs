// The Away switch's keepers: the board owns only the guard it started, ends it reliably, and says when a start or an end failed.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { keeperStartScript, keepers, startedPid, untilText } from '../src/away.mjs'
import { fileTimeOf } from '../src/cpu.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))

/** A fake PC: the keeper folder with the scripts, WMI answering "0 4321" to a start, the stop files written, the owned-guard file in memory. */
function fakeKeepers({ scripts = true, clock = { now: 6_000_000 }, answer = '0 4321', saved = null } = {}) {
  const starts = []
  const stops = []
  const store = { value: saved }
  const made = keepers({
    dir: 'K:\\keep', now: () => clock.now, exists: () => scripts,
    run: async script => { starts.push(script); return typeof answer === 'function' ? answer() : answer },
    writeStop: async path => { stops.push(path) },
    owned: { read: async () => store.value, write: async one => { store.value = one }, clear: async () => { store.value = null } },
  })
  return { made, starts, stops, clock, store }
}
const guardOf = (pid, bornMs = 6_000_500) => ({ pid, name: 'powershell.exe', created: fileTimeOf(bornMs), createdText: String(fileTimeOf(bornMs)), commandLine: 'powershell.exe -NoProfile -File "K:\\keep\\stay-awake-guard.ps1" -Until "2026-11-29 18:00"' })
const GUARD = guardOf(7, 1_000_000)
const OURS = guardOf(4321)
const AWAY = { since: 1, who: 'x', until: null, weekStopAt: null }
const STOP = 'K:\\keep\\stay-awake.stop'

test('keepers: with Away on and no guard in the listing, start once and own it, not again within 2 minutes, again after', async () => {
  const { made, starts, clock, store } = fakeKeepers()
  await made.sync(AWAY, { list: [] })
  assert.equal(starts.length, 1)
  assert.deepEqual([store.value.pid, made.owned().pid], [4321, 4321], 'the owned guard is kept in the file')
  clock.now += 119_000
  await made.sync(AWAY, { list: [] })
  assert.equal(starts.length, 1, 'not again within 2 minutes')
  clock.now += 1_000
  await made.sync(AWAY, { list: [] })
  assert.equal(starts.length, 2, 'again after 2 minutes')
  await made.sync(AWAY, { list: [OURS] })
  clock.now += 10 * 60_000
  await made.sync(AWAY, { list: [OURS] })
  assert.equal(starts.length, 2, 'a guard in the listing: no start')
  await made.sync(AWAY, { list: [] })
  assert.equal(starts.length, 3, 'the guard shown once, then gone: started at once')
})

test('keepers: a guard that already runs is the person\'s: none started, none owned, and Away off writes no stop file', async () => {
  const { made, starts, stops, store } = fakeKeepers()
  await made.sync(AWAY, { list: [GUARD] })
  await made.sync(null, { list: [GUARD] })
  await made.sync(null, null)
  assert.deepEqual([starts.length, stops.length, store.value, made.owned()], [0, 0, null, null])
})

test('keepers: an owned guard that is gone while another runs is forgotten: the person guard is never stopped', async () => {
  const { made, stops, store } = fakeKeepers({ saved: { pid: 4321, at: 5 } })
  await made.sync(AWAY, { list: [GUARD] })
  assert.deepEqual([made.owned(), store.value], [null, null])
  await made.sync(null, null)
  assert.equal(stops.length, 0)
})

test('keepers: Away that was never on writes nothing, and nothing is ever killed', async () => {
  const { made, starts, stops } = fakeKeepers()
  await made.sync(null, { list: [] })
  await made.sync(null, null)
  assert.deepEqual([starts.length, stops.length], [0, 0])
  assert.equal(readFileSync(join(HERE, '..', 'src', 'away.mjs'), 'utf8').match(/\b(?:kill|taskkill|Stop-Process)\b/gi)?.length ?? 0, 0, 'never any kill')
})

test('keepers: Away off with an owned guard writes the stop file, again on each listing that still shows it, gives up after 10 minutes with a note, clears when it is gone', async () => {
  const { made, stops, clock, store } = fakeKeepers()
  await made.sync(AWAY, { list: [] })
  await made.sync(null, null)
  assert.deepEqual(stops, [STOP])
  await made.sync(null, null)
  assert.equal(stops.length, 1, 'no listing: not again')
  clock.now += 60_000
  await made.sync(null, { list: [OURS] })
  assert.equal(stops.length, 2, 'the keeper deleted the stop file but still runs: written again')
  clock.now += 9 * 60_000 - 1
  await made.sync(null, { list: [OURS] })
  assert.equal(stops.length, 3)
  clock.now += 1
  await made.sync(null, { list: [OURS] })
  assert.equal(stops.length, 3, 'after 10 minutes: no more')
  assert.equal(made.note(), 'The keepers did not end: the PC may stay awake.')
  await made.sync(null, { list: [] })
  assert.deepEqual([made.owned(), store.value, made.note()], [null, null, null], 'gone: forgotten, the note goes')
  await made.sync(null, { list: [] })
  assert.equal(stops.length, 3)
})

test('keepers: the owned guard is remembered through a restart, and Away found off stops it', async () => {
  const { made, stops } = fakeKeepers({ saved: { pid: 4321, created: String(fileTimeOf(5_900_000)), at: 5_900_000 } })
  await made.sync(null, null)
  assert.equal(stops.length, 0, 'a listing must confirm it first')
  await made.sync(null, { list: [guardOf(4321, 5_900_000)] })
  assert.deepEqual(stops, [STOP])
  assert.equal(made.owned().pid, 4321)
})

test('keepers: Away on again while a stop is being written ends the stop and starts as usual', async () => {
  const { made, starts, stops, clock } = fakeKeepers()
  await made.sync(AWAY, { list: [] })
  await made.sync(null, null)
  await made.sync(null, { list: [OURS] })
  assert.equal(stops.length, 2)
  await made.sync(AWAY, { list: [OURS] })
  await made.sync(AWAY, { list: [OURS] })
  assert.equal(stops.length, 2, 'no more stop files')
  assert.equal(starts.length, 1)
  clock.now += 130_000
  await made.sync(AWAY, { list: [] })
  assert.equal(starts.length, 2, 'the guard ended: a new one starts (its script removes the leftover stop file)')
})

test('keepers: calls run one after another; Away off during a start ends what the start made, once', async () => {
  let release
  const starts = []
  const stops = []
  const made = keepers({
    dir: 'K:\\keep', now: () => 6_000_000, exists: () => true,
    run: script => new Promise(done => { starts.push(script); release = () => done('0 99') }),
    writeStop: async path => { stops.push(path) },
  })
  const on = made.sync(AWAY, { list: [] })
  const off = made.sync(null, null)
  await new Promise(done => setImmediate(done))
  assert.equal(stops.length, 0, 'the stop waits for the start to return')
  release()
  await Promise.all([on, off])
  assert.deepEqual([starts.length, stops.length, made.owned()?.pid], [1, 1, 99])
})

test('keepers: no scripts in the folder means nothing happens and the note says so', async () => {
  const { made, starts, stops } = fakeKeepers({ scripts: false })
  await made.sync(AWAY, { list: [] })
  assert.deepEqual([starts.length, stops.length], [0, 0])
  assert.equal(made.note(), 'No keepers here: the PC may sleep.')
  assert.equal(fakeKeepers().made.note(), null)
})

test('keepers: a failed start (WMI refused, no pid, or a throw) is told in the note until a listing shows a guard, and tried again after 2 minutes', async () => {
  for (const answer of ['8 0', '', () => { throw new Error('wmi') }]) {
    const { made, starts, clock, store } = fakeKeepers({ answer })
    await made.sync(AWAY, { list: [] })
    assert.equal(made.note(), 'The keepers did not start: the PC may sleep.')
    assert.equal(made.owned(), null)
    assert.equal(store.value, null)
    clock.now += 121_000
    await made.sync(AWAY, { list: [] })
    assert.equal(starts.length, 2)
    await made.sync(AWAY, { list: [GUARD] })
    assert.equal(made.note(), null, 'a guard shows: the note goes')
  }
})

test('keeperStartScript: WMI Create with a hidden startup, the guard hidden, its until, a quote in the path kept safe, a stale stop file removed first, the answer printed', () => {
  const script = keeperStartScript({ dir: "C:\\Users\\o'brien\\keep", until: '2026-11-29 18:00' })
  assert.match(script, /New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @\{ ShowWindow = \[uint16\]0 \}/)
  assert.match(script, /Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @\{ CommandLine = \$line; ProcessStartupInformation = \$si \}/)
  assert.match(script, /-WindowStyle Hidden -File "C:\\Users\\o''brien\\keep\\stay-awake-guard\.ps1" -Until "2026-11-29 18:00"/)
  assert.match(script, /Remove-Item -LiteralPath 'C:\\Users\\o''brien\\keep\\stay-awake\.stop'/)
  assert.doesNotMatch(script, /o'brien/, 'the single quote is doubled everywhere')
  assert.doesNotMatch(script, /Out-Null/, 'the WMI answer is printed, not thrown away')
  assert.match(script, /Write-Output[^\n]*ReturnValue[^\n]*ProcessId/)
  assert.equal(startedPid('0 4321'), 4321)
  assert.equal(startedPid('8 0'), null)
  assert.equal(startedPid('2 77'), null, 'a refusal with a pid is no start')
  assert.equal(untilText(new Date(2026, 10, 29, 7, 5).getTime()), '2026-11-29 07:05')
})
