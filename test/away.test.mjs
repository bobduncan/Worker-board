// The Away switch (parts 1+2): a third choice beside Full and Low under "CPU for Claude". Away on: Full, the PC kept awake by the
// person's keeper pair, every reader of the mode file sees it. Away off: a click, Low, or the until time passing.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

import { keeperStartScript, keepers, untilText } from '../src/away.mjs'
import { cpuLimiter, parseAway, readAway, saveLevel } from '../src/cpu.mjs'
import { masksOf, modeOf, modeWriter, parseTopology } from '../src/cpuTopology.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const HOUR = 3_600_000
const THIS_PC = '0,0,0,1;0,1,0,1;0,2,2,1;0,3,2,1;0,4,4,1;0,5,4,1;0,6,6,1;0,7,6,1;0,8,8,1;0,9,8,1;0,10,10,1;0,11,10,1;0,12,12,1;0,13,12,1;0,14,14,1;0,15,14,1;0,16,16,0;0,17,17,0;0,18,18,0;0,19,19,0;0,20,20,0;0,21,21,0;0,22,22,0;0,23,23,0;'
const temp = () => mkdtemp(join(tmpdir(), 'away-'))

/** A limiter on a made-up Windows with no processes; `clock.now` is the time. */
function limiter(dir, { clock = { now: 1_000_000 }, fallback = 'full', heard = [], listings = [] } = {}) {
  const made = cpuLimiter({
    file: join(dir, 'cpu.json'), fallback, platform: 'win32', cores: 8, sessions: async () => [], now: () => clock.now,
    processes: { list: async () => [], set: async changes => changes.map(one => one.pid) },
    onLevel: state => heard.push(state), onList: listing => listings.push(listing),
  })
  return { made, clock, heard, listings }
}

test('parseAway: until must be in the future and at most 7 days ahead, weekStopAt 50-100', () => {
  const now = 1_000_000
  assert.deepEqual(parseAway({ on: false }, now), { ok: true, on: false })
  assert.deepEqual(parseAway({ on: true }, now), { ok: true, on: true, until: null, weekStopAt: null })
  assert.deepEqual(parseAway({ on: true, until: now + HOUR, weekStopAt: 80 }, now), { ok: true, on: true, until: now + HOUR, weekStopAt: 80 })
  assert.equal(parseAway({ on: true, until: new Date(now + HOUR).toISOString() }, now).until, now + HOUR, 'a date text reads too')
  assert.equal(parseAway({ on: true, until: now }, now).ok, false, 'until now is not in the future')
  assert.equal(parseAway({ on: true, until: now - 1 }, now).ok, false)
  assert.equal(parseAway({ on: true, until: now + 7 * 24 * HOUR }, now).ok, true)
  assert.equal(parseAway({ on: true, until: now + 7 * 24 * HOUR + 1 }, now).ok, false)
  assert.equal(parseAway({ on: true, until: 'soon' }, now).ok, false)
  assert.equal(parseAway({ on: true, weekStopAt: 49 }, now).ok, false)
  assert.equal(parseAway({ on: true, weekStopAt: 101 }, now).ok, false)
  assert.equal(parseAway({ on: true, weekStopAt: 50 }, now).ok, true)
  assert.equal(parseAway({ on: true, weekStopAt: 100 }, now).ok, true)
  assert.equal(parseAway({ on: 'yes' }, now).ok, false, 'away is true or false')
  for (const bad of [parseAway({ on: true, until: now - 1 }, now), parseAway({ on: true, weekStopAt: 3 }, now)]) assert.match(bad.why, /^[^\n]+$/)
})

test('Away on while Low sets Full and is kept; Full keeps it; Low ends it; the saved shape survives a reload', async () => {
  const dir = await temp()
  try {
    const { made, clock, heard } = limiter(dir, { fallback: 'low' })
    await made.ready()
    assert.equal(made.view().level, 'low')
    assert.equal(made.view().away, null)
    const on = await made.away({ on: true, until: clock.now + HOUR, weekStopAt: 90 }, 'the board page')
    assert.equal(on.ok, true)
    assert.equal(made.view().level, 'full', 'Away on implies Full')
    assert.deepEqual(made.view().away, { since: 1_000_000, who: 'the board page', until: 1_000_000 + HOUR, weekStopAt: 90 })
    assert.deepEqual(heard.at(-1).away, made.view().away)
    const saved = JSON.parse(await readFile(join(dir, 'cpu.json'), 'utf8'))
    assert.equal(saved.level, 'full')
    assert.deepEqual(saved.away, made.view().away)
    // A new limiter (a restart) reads it back.
    const again = limiter(dir, { clock })
    await again.made.ready()
    assert.deepEqual(again.made.view().away, saved.away)
    assert.deepEqual(await readAway(join(dir, 'cpu.json')), saved.away)
    // Full keeps Away.
    await made.set('full', 'a chat')
    assert.deepEqual(made.view().away, saved.away)
    // Low ends it.
    await made.set('low', 'a chat')
    assert.equal(made.view().away, null)
    assert.equal(heard.at(-1).away, null)
    assert.equal(JSON.parse(await readFile(join(dir, 'cpu.json'), 'utf8')).away, undefined)
    // Away off by a click.
    await made.away({ on: true }, 'x')
    assert.equal(made.view().away.until, null)
    await made.away({ on: false }, 'x')
    assert.equal(made.view().away, null)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('a refused Away says why in one line and changes nothing', async () => {
  const dir = await temp()
  try {
    const { made, clock } = limiter(dir)
    const past = await made.away({ on: true, until: clock.now - 5 }, 'x')
    assert.deepEqual([past.ok, past.status], [false, 400])
    assert.match(past.why, /^[^\n]+$/)
    assert.equal(made.view().away, null)
    const elsewhere = cpuLimiter({ file: join(dir, 'cpu.json'), platform: 'linux', cores: 8, sessions: async () => [] })
    const refused = await elsewhere.away({ on: true }, 'x')
    assert.deepEqual([refused.ok, refused.status], [false, 409])
    assert.match(refused.why, /Not available here/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('with an until, the next pass at or after it ends Away by itself, saves it and tells the listeners; without one it stays', async () => {
  const dir = await temp()
  try {
    const { made, clock, heard } = limiter(dir)
    await made.away({ on: true, until: clock.now + HOUR }, 'x')
    clock.now += HOUR - 1
    await made.apply()
    assert.notEqual(made.view().away, null, 'one ms before: still on')
    clock.now += 1
    await made.apply()
    assert.equal(made.view().away, null, 'at until: off')
    assert.equal(heard.at(-1).away, null)
    assert.equal(JSON.parse(await readFile(join(dir, 'cpu.json'), 'utf8')).away, undefined)
    await made.away({ on: true }, 'x')
    clock.now += 100 * HOUR
    await made.apply()
    assert.notEqual(made.view().away, null, 'no until: stays on')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('while Away is on the limiter lists the processes (so the keepers hear it) and the listing says away', async () => {
  const dir = await temp()
  try {
    const { made, listings } = limiter(dir)
    await made.away({ on: true }, 'x')
    assert.ok(listings.length > 0)
    assert.notEqual(listings.at(-1).away, null)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('an old cpu.json without away reads as off', async () => {
  const dir = await temp()
  try {
    await writeFile(join(dir, 'cpu.json'), `${JSON.stringify({ level: 'low', at: 5, who: 'a chat' })}\n`)
    assert.equal(await readAway(join(dir, 'cpu.json')), null)
    const { made } = limiter(dir)
    await made.ready()
    assert.deepEqual([made.view().level, made.view().away], ['low', null])
    await writeFile(join(dir, 'cpu.json'), '{ broken')
    assert.equal(await readAway(join(dir, 'cpu.json')), null)
    await saveLevel(join(dir, 'cpu.json'), 'full', 7, 'x')
    assert.equal(JSON.parse(await readFile(join(dir, 'cpu.json'), 'utf8')).away, undefined)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('the mode file carries away only when it is on, with every field it had', () => {
  const masks = masksOf(parseTopology(THIS_PC))
  const owner = { pid: 1, port: 4310, project: 'p' }
  const off = modeOf({ level: 'full', masks, since: 1, who: 'w', away: null, owner, beat: 9 })
  assert.equal('away' in off, false)
  for (const key of ['level', 'masks', 'threads', 'since', 'who', 'pid', 'port', 'project', 'beat']) assert.ok(key in off, key)
  const on = modeOf({ level: 'full', masks, since: 1, who: 'w', away: { since: 2, who: 'v', until: 3, weekStopAt: 90 }, owner, beat: 9 })
  assert.deepEqual(on.away, { since: 2, who: 'v', until: 3, weekStopAt: 90 })
})

test('the mode writer writes the away it hears and drops it when Away ends', async () => {
  const masks = masksOf(parseTopology(THIS_PC))
  const writes = []
  const writer = modeWriter({ file: 'mode.json', owner: { pid: 1, port: 1, project: 'p' }, write: async (file, text) => writes.push(JSON.parse(text)) })
  await writer.masks(masks)
  await writer.level({ level: 'full', since: 1, who: 'w', away: { since: 2, who: 'v', until: null, weekStopAt: null } })
  assert.equal(writes.at(-1).away.who, 'v')
  await writer.level({ level: 'full', since: 1, who: 'w', away: null })
  assert.equal('away' in writes.at(-1), false)
  await writer.level({ level: 'low', since: 1, who: 'w' })
  assert.equal('away' in writes.at(-1), false, 'a hearer that sends no away is off')
})

// ---- the keepers ----

/** A fake PC: the keeper folder `dir` with the scripts, the starts and stop files made. */
function fakeKeepers({ scripts = true, clock = { now: 1_000_000 } } = {}) {
  const starts = []
  const stops = []
  const made = keepers({
    dir: 'K:\\keep', now: () => clock.now, exists: () => scripts,
    run: async script => { starts.push(script) },
    writeStop: async path => { stops.push(path) },
  })
  return { made, starts, stops, clock }
}
const GUARD = { pid: 7, name: 'powershell.exe', commandLine: 'powershell.exe -NoProfile -File "K:\\keep\\stay-awake-guard.ps1" -Until "2026-11-29 18:00"' }
const AWAY = { since: 1, who: 'x', until: null, weekStopAt: null }

test('keepers: with Away on and no guard in the listing, start once, not again within 2 minutes, again after', async () => {
  const { made, starts, clock } = fakeKeepers()
  await made.sync(AWAY, { list: [] })
  assert.equal(starts.length, 1)
  clock.now += 119_000
  await made.sync(AWAY, { list: [] })
  assert.equal(starts.length, 1, 'not again within 2 minutes')
  clock.now += 1_000
  await made.sync(AWAY, { list: [] })
  assert.equal(starts.length, 2, 'again after 2 minutes')
  await made.sync(AWAY, { list: [GUARD] })
  clock.now += 10 * 60_000
  await made.sync(AWAY, { list: [GUARD] })
  assert.equal(starts.length, 2, 'a guard in the listing: no start')
  await made.sync(AWAY, { list: [] })
  assert.equal(starts.length, 3, 'the guard shown once, then gone: started at once')
})

test('keepers: the stop file is written once when Away goes from on to off, never when it was off, and nothing is killed', async () => {
  const { made, starts, stops } = fakeKeepers()
  await made.sync(null, { list: [] })
  await made.sync(null, { list: [] })
  assert.deepEqual([starts.length, stops.length], [0, 0], 'off and always was: nothing')
  await made.sync(AWAY, { list: [GUARD] })
  await made.sync(null, { list: [GUARD] })
  await made.sync(null, { list: [GUARD] })
  await made.sync(null, null)
  assert.deepEqual(stops, ['K:\\keep\\stay-awake.stop'])
  assert.equal(starts.length, 0)
  await made.sync(AWAY, { list: [] })
  await made.sync(null, null)
  assert.equal(stops.length, 2, 'a second Away, a second stop')
  assert.equal(readFileSync(join(HERE, '..', 'src', 'away.mjs'), 'utf8').match(/\b(?:kill|taskkill|Stop-Process)\b/gi)?.length ?? 0, 0, 'never any kill')
})

test('keepers: no scripts in the folder means nothing happens and the note says so', async () => {
  const { made, starts, stops } = fakeKeepers({ scripts: false })
  await made.sync(AWAY, { list: [] })
  await made.sync(null, { list: [] })
  assert.deepEqual([starts.length, stops.length], [0, 0])
  assert.equal(made.note(), 'No keepers here: the PC may sleep.')
  assert.equal(fakeKeepers().made.note(), null)
})

test('keepers: a failing start is tried again after 2 minutes, never thrown', async () => {
  const clock = { now: 5 }
  let tries = 0
  const made = keepers({ dir: 'K', now: () => clock.now, exists: () => true, run: async () => { tries += 1; throw new Error('wmi') }, writeStop: async () => {} })
  await made.sync(AWAY, { list: [] })
  clock.now += 121_000
  await made.sync(AWAY, { list: [] })
  assert.equal(tries, 2)
})

test('keeperStartScript: WMI Create with a hidden startup, the guard hidden, its until, a quote in the path kept safe, a stale stop file removed first', () => {
  const script = keeperStartScript({ dir: "C:\\Users\\o'brien\\keep", until: '2026-11-29 18:00' })
  assert.match(script, /New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @\{ ShowWindow = \[uint16\]0 \}/)
  assert.match(script, /Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @\{ CommandLine = \$line; ProcessStartupInformation = \$si \}/)
  assert.match(script, /-WindowStyle Hidden -File "C:\\Users\\o''brien\\keep\\stay-awake-guard\.ps1" -Until "2026-11-29 18:00"/)
  assert.match(script, /Remove-Item -LiteralPath 'C:\\Users\\o''brien\\keep\\stay-awake\.stop'/)
  assert.doesNotMatch(script, /o'brien/, 'the single quote is doubled everywhere')
  assert.equal(untilText(new Date(2026, 10, 29, 7, 5).getTime()), '2026-11-29 07:05')
})

test('src/away.mjs starts nothing itself: no child_process, only the hidden PowerShell helper', () => {
  const text = readFileSync(join(HERE, '..', 'src', 'away.mjs'), 'utf8')
  assert.doesNotMatch(text, /child_process/)
  const server = readFileSync(join(HERE, '..', 'server.mjs'), 'utf8')
  assert.match(server, /keepers\(\{[^}]*run: script => powershell\(script/)
})

test('the page has an Away button and an until input, and says plainly what Away does', async () => {
  const [script, html] = await Promise.all([readFile(join(HERE, '..', 'public', 'board.js'), 'utf8'), readFile(join(HERE, '..', 'public', 'index.html'), 'utf8')])
  assert.match(html, /data-cpu="full"[^]*?data-cpu="low"[^]*?data-cpu="away"[^]*?type="datetime-local"/)
  const page = {}
  vm.runInNewContext(`${script.slice(script.indexOf('// cpu:start'), script.indexOf('// cpu:end'))}\nthis.cpuView = cpuView`, page)
  const cpu = { available: true, level: 'full', count: 0, fault: null, cores: 24, lowCores: 2, away: null }
  assert.equal(page.cpuView(cpu).away, false)
  assert.equal(page.cpuView(cpu).count, 'full power')
  const today = new Date()
  const until = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 18, 0).getTime()
  const timed = page.cpuView({ ...cpu, away: { since: 1, who: 'x', until, weekStopAt: null } })
  assert.equal(timed.away, true)
  assert.equal(timed.level, 'full')
  assert.match(timed.count, /^Away: full power, the PC stays awake until 18:00/)
  const later = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 2, 18, 0)
  assert.match(page.cpuView({ ...cpu, away: { since: 1, who: 'x', until: later.getTime(), weekStopAt: null } }).count, /stays awake until [A-Za-z]{3} [0-9]{1,2} [A-Za-z]{3} 18:00/)
  const open = page.cpuView({ ...cpu, away: { since: 1, who: 'x', until: null, weekStopAt: null } })
  assert.match(open.count, /^Away: full power, the PC stays awake until you switch Away off/)
  assert.match(page.cpuView({ ...cpu, away: { since: 1, who: 'x', until: null }, awayNote: 'No keepers here: the PC may sleep.' }).count, /No keepers here: the PC may sleep\./)
  // A click on Away sends the opposite of what is on.
  assert.match(script, /away: !on/)
  assert.doesNotMatch(html, /data-cpu="away"[^>]*(amber|orange|red)/)
})
