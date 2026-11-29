// Away switch, review round 2 (the verifier): listings while the keepers have work, stale listings, a guard known by pid AND start time,
// a start that timed out, the note on the page, the stop file taken back, and no Away on a board that cannot end it.

import assert from 'node:assert/strict'
import { readFile, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

import { keepers } from '../src/away.mjs'
import { cpuLimiter, fileTimeOf } from '../src/cpu.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const T0 = 6_000_000
const STOP = 'K:\\keep\\stay-awake.stop'
const AWAY = { since: 1, who: 'x', until: null, weekStopAt: null }
const GUARD_LINE = 'powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "K:\\keep\\stay-awake-guard.ps1" -Until "2026-11-29 18:00"'
/** A guard in a listing, born at `bornMs` (a clock time); `line` may be another command line. */
const guard = (pid, bornMs, line = GUARD_LINE) => ({ pid, name: 'powershell.exe', commandLine: line, created: fileTimeOf(bornMs), createdText: String(fileTimeOf(bornMs)) })
const keyOf = bornMs => String(fileTimeOf(bornMs))

/** Keepers on a fake PC; `startTakes` ms pass during a start. */
function fake({ answer = '0 4321', startTakes = 0, saved = null, clock = { now: T0 } } = {}) {
  const starts = []
  const stops = []
  const removed = []
  const store = { value: saved }
  const made = keepers({
    dir: 'K:\\keep', now: () => clock.now, exists: () => true,
    run: async script => { starts.push(script); clock.now += startTakes; return typeof answer === 'function' ? answer() : answer },
    writeStop: async path => { stops.push(path) },
    removeStop: async path => { removed.push(path) },
    owned: { read: async () => store.value, write: async one => { store.value = one }, clear: async () => { store.value = null } },
  })
  return { made, starts, stops, removed, store, clock }
}

test('N1: the keepers want a listing while they own a guard or write a stop, and not otherwise', async () => {
  const { made } = fake()
  assert.equal(made.wantsListing(), false)
  await made.sync(AWAY, { list: [] })
  assert.equal(made.wantsListing(), true, 'a guard is owned')
  await made.sync(null, null)
  assert.equal(made.wantsListing(), true, 'the stop is being written')
  await made.sync(null, { list: [] })
  assert.equal(made.wantsListing(), false, 'gone')
})

test('N1: Away off on a PC with no core map keeps listing every 30 s while the guard lives, writes the stop file again, and stops listing once it is gone', async () => {
  const clock = { now: T0 }
  const stops = []
  let lists = 0
  let guardAlive = false
  const made = keepers({
    dir: 'K:\\keep', now: () => clock.now, exists: () => true,
    run: async () => { guardAlive = true; return '0 4321' },
    writeStop: async path => { stops.push(path) }, removeStop: async () => {},
  })
  const dir = await mkdtemp(join(tmpdir(), 'away3-'))
  try {
    const limiter = cpuLimiter({
      file: join(dir, 'cpu.json'), platform: 'win32', cores: 8, sessions: async () => [], now: () => clock.now, awayHere: true,
      processes: { list: async () => { lists += 1; return guardAlive ? [guard(4321, T0 + 500)] : [] }, set: async changes => changes.map(one => one.pid) },
      onLevel: state => made.sync(state.away, null), onList: listing => made.sync(listing.away, listing), listFor: () => made.wantsListing(),
    })
    await limiter.away({ on: true }, 'x')
    await made.sync(null, null).catch(() => {})
    await limiter.away({ on: false }, 'x')
    const written = stops.length
    assert.ok(written >= 1, 'the first stop file')
    clock.now += 30_000
    await limiter.apply()
    await made.sync(null, { list: [guard(4321, T0 + 500)] })
    assert.ok(stops.length > written, 'listed again, so the stop file is written again')
    guardAlive = false
    clock.now += 30_000
    await limiter.apply()
    assert.equal(made.wantsListing(), false, 'the guard is gone')
    const listed = lists
    clock.now += 30_000
    await limiter.apply()
    assert.equal(lists, listed, 'no listing any more')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('N2: a listing taken before the start returned never makes the board forget the guard it just started', async () => {
  const { made, clock } = fake({ startTakes: 1_000 })
  await made.sync(AWAY, { list: [] })
  assert.equal(made.owned().pid, 4321)
  await made.sync(AWAY, { list: [], takenAt: T0 + 500 })
  assert.equal(made.owned()?.pid, 4321, 'a snapshot from during the start says nothing')
  clock.now += 5_000
  await made.sync(AWAY, { list: [], takenAt: clock.now - 10 })
  assert.equal(made.owned(), null, 'a snapshot from after it does')
})

test('N3: only a command line that runs the guard with -File is a guard; the board\'s own starter (-Command) is none', async () => {
  const { made, starts } = fake()
  const starter = guard(50, T0 - 1_000, 'powershell.exe -NoProfile -NonInteractive -Command $line = \'powershell.exe -File "K:\\keep\\stay-awake-guard.ps1"\'')
  await made.sync(AWAY, { list: [starter] })
  assert.equal(starts.length, 1)
})

test('N3: the guard is ours by pid AND start time: a pid that came back for another process is never stopped, and is no guard of ours', async () => {
  const { made, stops, store } = fake()
  await made.sync(AWAY, { list: [] })
  await made.sync(AWAY, { list: [guard(4321, T0 + 500)] })
  assert.deepEqual([store.value.pid, store.value.created], [4321, keyOf(T0 + 500)], 'the first listing that shows it fixes its start time')
  await made.sync(null, { list: [guard(4321, T0 + 90_000_000)] })
  assert.equal(stops.length, 0, 'same pid, other process: no stop')
  assert.equal(made.owned(), null)
  assert.equal(store.value, null)
})

test('N8: after a restart a stop is written only once a listing confirms pid and start time; a listing without it clears the file and writes nothing', async () => {
  const saved = { pid: 4321, created: keyOf(T0 - 100_000), at: T0 - 100_000 }
  const a = fake({ saved })
  await a.made.sync(null, null)
  assert.equal(a.stops.length, 0, 'no listing yet: nothing written')
  await a.made.sync(null, { list: [guard(4321, T0 - 100_000)] })
  assert.deepEqual(a.stops, [STOP], 'confirmed')
  const b = fake({ saved })
  await b.made.sync(null, null)
  await b.made.sync(null, { list: [guard(4321, T0 - 5)] })
  assert.deepEqual([b.stops.length, b.store.value, b.made.owned()], [0, null, null], 'same pid, new process')
  const c = fake({ saved })
  await c.made.sync(null, { list: [] })
  assert.deepEqual([c.stops.length, c.store.value], [0, null])
})

test('N7: after a start that failed or timed out, a guard that appears within 2 minutes and was born after the start began is adopted; an older one or a later one is not', async () => {
  for (const answer of ['', '8 0', () => { throw new Error('timeout') }]) {
    const { made, stops, store, clock } = fake({ answer })
    await made.sync(AWAY, { list: [] })
    assert.equal(made.owned(), null)
    clock.now += 30_000
    await made.sync(AWAY, { list: [guard(900, T0 + 10_000)] })
    assert.equal(made.owned()?.pid, 900, 'adopted')
    assert.equal(store.value.created, keyOf(T0 + 10_000))
    assert.equal(made.note(), null)
    await made.sync(null, null)
    assert.deepEqual(stops, [STOP])
  }
  const old = fake({ answer: '' })
  await old.made.sync(AWAY, { list: [] })
  await old.made.sync(AWAY, { list: [guard(901, T0 - 60_000)] })
  assert.equal(old.made.owned(), null, 'born before the start: the person\'s')
  const late = fake({ answer: '' })
  await late.made.sync(AWAY, { list: [] })
  late.clock.now += 121_000
  await late.made.sync(AWAY, { list: [guard(902, late.clock.now - 1_000)] })
  assert.equal(late.made.owned(), null, 'after 2 minutes: not adopted')
})

test('N4: a start that succeeds clears the "did not start" note at once', async () => {
  let answer = ''
  const { made, clock } = fake({ answer: () => answer })
  await made.sync(AWAY, { list: [] })
  assert.equal(made.note(), 'The keepers did not start: the PC may sleep.')
  clock.now += 121_000
  answer = '0 4321'
  await made.sync(AWAY, { list: [] })
  assert.equal(made.note(), null)
})

test('N4: the page shows the keepers\' note whatever the Away state', async () => {
  const script = await readFile(join(HERE, '..', 'public', 'board.js'), 'utf8')
  const page = {}
  vm.runInNewContext(`${script.slice(script.indexOf('// cpu:start'), script.indexOf('// cpu:end'))}\nthis.cpuView = cpuView`, page)
  const cpu = { available: true, level: 'full', count: 0, fault: null, cores: 24, lowCores: 2, away: null, awayNote: 'The keepers did not end: the PC may stay awake.' }
  assert.equal(page.cpuView(cpu).awayNote, 'The keepers did not end: the PC may stay awake.')
  assert.equal(page.cpuView({ ...cpu, awayNote: null }).awayNote, null)
  assert.match(script, /shown\?\.awayNote/)
})

test('N5: Away on again while a stop is being written takes the stop file back at once', async () => {
  const { made, removed } = fake()
  await made.sync(AWAY, { list: [] })
  await made.sync(null, null)
  assert.equal(removed.length, 0)
  await made.sync(AWAY, { list: [guard(4321, T0 + 500)] })
  assert.deepEqual(removed, [STOP])
  await made.sync(AWAY, { list: [guard(4321, T0 + 500)] })
  assert.equal(removed.length, 1, 'once')
})

test('N6: a kept Away on a board that cannot end it (no keepers there) is dropped and saved when read', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'away3-'))
  try {
    await writeFile(join(dir, 'cpu.json'), JSON.stringify({ level: 'full', at: 5, away: { since: 1, who: 'x', until: null, weekStopAt: null } }))
    const limiter = cpuLimiter({ file: join(dir, 'cpu.json'), platform: 'win32', cores: 8, sessions: async () => [], now: () => T0, awayHere: false })
    await limiter.ready()
    assert.equal(limiter.view().away, null)
    assert.equal(JSON.parse(await readFile(join(dir, 'cpu.json'), 'utf8')).away, undefined)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('N2/N1 wiring: the limiter stamps each listing with the time before the call and asks the keepers whether to list', async () => {
  const cpu = await readFile(join(HERE, '..', 'src', 'cpu.mjs'), 'utf8')
  assert.match(cpu, /takenAt/)
  const server = await readFile(join(HERE, '..', 'server.mjs'), 'utf8')
  assert.match(server, /listFor: \(\) => awayKeepers\?\.wantsListing\(\) \?\? false/)
})

test('N2: each listing the limiter hands on carries the time taken before the call', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'away3-'))
  try {
    const clock = { now: T0 }
    const seen = []
    const limiter = cpuLimiter({
      file: join(dir, 'cpu.json'), platform: 'win32', cores: 8, sessions: async () => [], now: () => clock.now, awayHere: true,
      processes: { list: async () => { clock.now += 700; return [] }, set: async changes => changes.map(one => one.pid) },
      onList: listing => seen.push(listing),
    })
    await limiter.away({ on: true }, 'x')
    assert.equal(seen[0].takenAt, T0)
    assert.ok(seen[0].at > seen[0].takenAt)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('N4: with no scripts the "no keepers" note shows only while Away is on', async () => {
  const made = keepers({ dir: 'K:\keep', now: () => T0, exists: () => false, run: async () => '' })
  assert.equal(made.note(), null)
  await made.sync(AWAY, { list: [] })
  assert.equal(made.note(), 'No keepers here: the PC may sleep.')
  await made.sync(null, null)
  assert.equal(made.note(), null)
})

test('R1: Away off clears the failed-start note, and that note shows only while Away is on', async () => {
  const { made } = fake({ answer: '' })
  await made.sync(AWAY, { list: [] })
  assert.equal(made.note(), 'The keepers did not start: the PC may sleep.')
  await made.sync(null, null)
  assert.equal(made.note(), null)
  await made.sync(AWAY, { list: [] })
  assert.equal(made.note(), null, 'the old failure is not told again when Away comes back, before a new start')
})

test('R2: a failed start followed by Away off: a guard born after it within 2 minutes is adopted and stopped; listings go on until then', async () => {
  const { made, stops, clock } = fake({ answer: '' })
  await made.sync(AWAY, { list: [] })
  await made.sync(null, null)
  assert.equal(made.wantsListing(), true, 'the adoption is pending')
  clock.now += 30_000
  await made.sync(null, { list: [guard(900, T0 + 10_000)] })
  assert.equal(made.owned()?.pid, 900)
  assert.deepEqual(stops, [STOP])
  const late = fake({ answer: '' })
  await late.made.sync(AWAY, { list: [] })
  await late.made.sync(null, null)
  late.clock.now += 121_000
  await late.made.sync(null, { list: [guard(901, late.clock.now - 1_000)] })
  assert.deepEqual([late.made.owned(), late.stops.length, late.made.wantsListing()], [null, 0, false], 'after 2 minutes: nothing')
})

test('R3: listings stop once the stop has given up, and when the keeper scripts are gone (owned is forgotten)', async () => {
  const { made, clock } = fake()
  await made.sync(AWAY, { list: [] })
  await made.sync(null, null)
  clock.now += 60_000
  await made.sync(null, { list: [guard(4321, T0 + 500)] })
  assert.equal(made.wantsListing(), true)
  clock.now += 10 * 60_000
  await made.sync(null, { list: [guard(4321, T0 + 500)] })
  assert.equal(made.note(), 'The keepers did not end: the PC may stay awake.')
  assert.equal(made.wantsListing(), false, 'given up')
  let scripts = true
  const store = { value: null }
  const gone = keepers({
    dir: 'K:\keep', now: () => T0, exists: () => scripts, run: async () => '0 4321', writeStop: async () => {}, removeStop: async () => {},
    owned: { read: async () => store.value, write: async one => { store.value = one }, clear: async () => { store.value = null } },
  })
  await gone.sync(AWAY, { list: [] })
  assert.equal(gone.wantsListing(), true)
  scripts = false
  await gone.sync(null, null)
  assert.deepEqual([gone.wantsListing(), gone.owned(), store.value], [false, null, null])
})

test('R3: the moment the scripts are gone no listing is wanted, before any sync has noticed', async () => {
  let scripts = true
  const made = keepers({ dir: 'K:\keep', now: () => T0, exists: () => scripts, run: async () => '0 4321', writeStop: async () => {}, removeStop: async () => {} })
  await made.sync(AWAY, { list: [] })
  assert.equal(made.wantsListing(), true)
  scripts = false
  assert.equal(made.wantsListing(), false)
})
