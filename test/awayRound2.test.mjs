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
const GUARD_LINE = 'powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "K:\\keep\\stay-awake-guard.ps1" -Until "2026-11-29 18:00" -Name away'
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
    clock.now += 130_000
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

test('N4: the page shows the keepers\' note whatever the Away state', async () => {
  const script = await readFile(join(HERE, '..', 'public', 'board.js'), 'utf8')
  const page = {}
  vm.runInNewContext(`${script.slice(script.indexOf('// cpu:start'), script.indexOf('// cpu:end'))}\nthis.cpuView = cpuView`, page)
  const cpu = { available: true, level: 'full', count: 0, fault: null, cores: 24, lowCores: 2, away: null, awayNote: 'The keepers did not end: the PC may stay awake.' }
  assert.equal(page.cpuView(cpu).awayNote, 'The keepers did not end: the PC may stay awake.')
  assert.equal(page.cpuView({ ...cpu, awayNote: null }).awayNote, null)
  assert.match(script, /shown\?\.awayNote/)
})

test('chat 1\'s re-check: a chat\'s keeper pair is quiet information in the CPU line (never the problem banner), and the until box is written only when its value differs', async () => {
  const script = await readFile(join(HERE, '..', 'public', 'board.js'), 'utf8')
  const page = {}
  vm.runInNewContext(`${script.slice(script.indexOf('// cpu:start'), script.indexOf('// cpu:end'))}\nthis.cpuView = cpuView`, page)
  const info = 'The PC still stays awake: a keeper a chat started runs until 18:00.'
  const cpu = { available: true, level: 'full', count: 0, fault: null, cores: 24, lowCores: 2, away: null, awayNote: null, awayInfo: info }
  const shown = page.cpuView(cpu)
  assert.equal(shown.awayNote, null)
  assert.match(shown.count, /full power · The PC still stays awake: a keeper a chat started runs until 18:00\./)
  assert.doesNotMatch(page.cpuView({ ...cpu, awayInfo: null }).count, /still stays awake/)
  assert.match(script, /if \(untilBox\.value !== next\) untilBox\.value = next/)
  const limiter = await readFile(join(HERE, '..', 'src', 'cpu.mjs'), 'utf8')
  assert.match(limiter, /awayInfo: awayInfo\(\)/)
  const server = await readFile(join(HERE, '..', 'server.mjs'), 'utf8')
  assert.match(server, /awayInfo: \(\) => awayKeepers\?\.info\(\) \?\? null/)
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

test('R4: the until box keeps what the person types (focus or an edit since the last draw), is never emptied silently, and a past time is refused beside the box', async () => {
  const [script, html] = await Promise.all([readFile(join(HERE, '..', 'public', 'board.js'), 'utf8'), readFile(join(HERE, '..', 'public', 'index.html'), 'utf8')])
  const page = {}
  vm.runInNewContext(`${script.slice(script.indexOf('// cpu:start'), script.indexOf('// cpu:end'))}\nthis.awayUntilValue = awayUntilValue; this.awayUntilRefusal = awayUntilRefusal`, page)
  const now = new Date(2026, 10, 29, 12, 0).getTime()
  const running = new Date(2026, 10, 29, 18, 5).getTime()
  const idle = { focused: false, edited: false }
  assert.equal(page.awayUntilValue(true, running, '', now, idle), '2026-11-29T18:05', 'a fresh draw with no edit fills it from the state')
  assert.equal(page.awayUntilValue(true, running, '2026-11-29T20:00', now, { focused: true, edited: false }), '2026-11-29T20:00', 'focus keeps the text')
  assert.equal(page.awayUntilValue(true, running, '2026-11-29T20:00', now, { focused: false, edited: true }), '2026-11-29T20:00', 'an edit keeps the text')
  assert.equal(page.awayUntilValue(false, null, '2026-11-29T09:00', now, idle), '2026-11-29T09:00', 'a past time is not emptied silently')
  assert.equal(page.awayUntilRefusal('2026-11-29T09:00', now), 'That time has passed: pick a later one or empty the box.')
  assert.equal(page.awayUntilRefusal('2026-11-29T12:00', now), 'That time has passed: pick a later one or empty the box.', 'now is not ahead')
  assert.equal(page.awayUntilRefusal('2026-11-29T18:00', now), null)
  assert.equal(page.awayUntilRefusal('', now), null, 'an empty box is no until')
  assert.match(html, /id="cpu-away-refusal"/)
  assert.match(script, /activeElement/)
  assert.match(script, /addEventListener\('input'/)
  assert.match(script, /awayUntilRefusal\(/)
  assert.match(script, /awayUntilRefusal\([^]*?if \(refusal !== null\) return\n[^]*?cpuPending = button\.dataset\.cpu/, 'a refused time returns before anything is sent')
})
