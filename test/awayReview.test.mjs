// Away switch, the core review of 2026-11-30 (nine findings). The PC must not sleep while the page says it stays awake, and Away must never
// come back or end by itself: one read of cpu.json, one rule for a change that cannot be saved, a note until a listing shows the keepers,
// the end at Shut down, and the until box. No keeper, PowerShell or PC setting is touched here: only made-up listings and files.

import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

import { endAwayAtShutdown, keepers, NOT_SHOWN_MS } from '../src/away.mjs'
import { cpuLimiter, readKept } from '../src/cpu.mjs'
import { settleWithin } from '../src/loops.mjs'
import { keepAwakeDirOf } from '../src/projectPaths.mjs'
import { openPage, reply } from './pageHarness.mjs'
import { ask, asSent, build, MIN, NOW as STATE_NOW } from './partnerState.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const HOUR = 3_600_000
const T0 = 6_000_000
const STOP = 'K:\\keep\\stay-awake-away.stop'
const AWAY = { since: 1, who: 'x', until: null, weekStopAt: null }
const GUARD = { pid: 4321, name: 'powershell.exe', commandLine: 'powershell.exe -File "K:\\keep\\stay-awake-guard.ps1" -Until "2026-11-29 18:00" -Name away' }
const NOTE = 'The keepers did not start: the PC may sleep.'
const busy = (code = 'EBUSY') => Object.assign(new Error(`${code}: held`), { code })

async function folder(t) {
  const dir = await mkdtemp(join(tmpdir(), 'away-review-'))
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))
  return dir
}

/** A board on a made-up PC: the limiter and the keepers wired as the server wires them, with no core map. */
function boardOn(dir, { clock = { now: T0 }, listing = () => [], spare = [], more = {} } = {}) {
  const heard = []
  const stops = []
  const starts = []
  const calls = []
  const pair = keepers({
    dir: 'K:\\keep', now: () => clock.now, exists: () => true,
    run: async script => { starts.push(script); return '0 4321' },
    writeStop: async path => { stops.push(path) }, removeStop: async () => {},
  })
  const limiter = cpuLimiter({
    file: join(dir, 'cpu.json'), platform: 'win32', cores: 8, sessions: async () => [], now: () => clock.now, awayHere: true, spare,
    processes: { list: async () => { calls.push('list'); return listing() }, set: async changes => { calls.push('set'); return changes.map(one => one.pid) } },
    onLevel: state => { heard.push(state); pair.sync(state.away, null) },
    onList: one => pair.sync(one.away, one), listFor: () => pair.wantsListing(), awayNote: () => pair.note(), ...more,
  })
  return { limiter, pair, heard, stops, starts, calls, clock }
}

/** Every save of cpu.json fails while a folder stands in its place; `free()` takes it away. */
async function holdPlace(dir) {
  const file = join(dir, 'cpu.json')
  const before = await readFile(file, 'utf8')
  await rm(file)
  await mkdir(file)
  await writeFile(join(file, 'in.txt'), 'x')
  return async () => {
    await rm(file, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    await writeFile(file, before)
  }
}

// ---- cpu.json is read once, and a file that is held is not "no Away"
test('cpu.json is one read: tried again while it is held; only a file that is not there, or broken, keeps nothing; any other error is thrown', async t => {
  const file = join(await folder(t), 'cpu.json')
  const nothing = { level: 'low', at: null, who: null, away: null }
  assert.deepEqual(await readKept(file, 'low'), nothing, 'not there')
  await writeFile(file, '{ broken')
  assert.deepEqual(await readKept(file, 'low'), nothing, 'broken')
  await writeFile(file, 'null')
  assert.deepEqual(await readKept(file, 'low'), nothing)
  const text = JSON.stringify({ level: 'full', at: 5, who: 'x', away: AWAY })
  for (const code of ['EBUSY', 'EPERM', 'EACCES']) {
    let reads = 0
    const read = async () => { reads += 1; if (reads < 3) throw busy(code); return text }
    assert.deepEqual(await readKept(file, 'low', read), { level: 'full', at: 5, who: 'x', away: AWAY }, code)
    assert.equal(reads, 3)
    await assert.rejects(readKept(file, 'low', async () => { throw busy(code) }), { code })
  }
  await assert.rejects(readKept(file, 'low', async () => { throw busy('EIO') }), { code: 'EIO' })
})

test('a board start while cpu.json is held: its own Normal comes first and waits for nothing, nobody is told anything, and the next pass reads it once and keeps Away', async t => {
  const dir = await folder(t)
  let held = true
  const text = JSON.stringify({ level: 'full', at: 5, who: 'x', away: AWAY })
  const board = boardOn(dir, { listing: () => [GUARD], spare: [99], more: { read: async () => { board.calls.push('read'); if (held) throw busy(); return text } } })
  await assert.rejects(board.limiter.apply(), { code: 'EBUSY' })
  assert.equal(board.calls[0], 'set', 'F24: the board\'s own priority before the read')
  assert.deepEqual([board.heard, board.calls.includes('list')], [[], false])
  assert.equal(board.calls.filter(one => one === 'set').length, 1)
  board.calls.length = 0
  held = false
  await board.limiter.apply()
  await board.pair.sync(AWAY, null)
  assert.equal(board.calls.filter(one => one === 'read').length, 1, 'level, time, who and Away from one read')
  assert.equal(board.calls.filter(one => one === 'set').length, 0, 'its own Normal is not set again')
  assert.deepEqual(board.heard, [{ level: 'full', since: 5, who: 'x', away: AWAY }])
  assert.deepEqual([board.stops, board.starts], [[], []], 'the running keepers go on')
})

test('a click on a board whose cpu.json is held changes nothing and gets the error; a slow first read never undoes a click made meanwhile', async t => {
  const dir = await folder(t)
  const refused = boardOn(dir, { more: { read: async () => { throw busy() } } })
  await assert.rejects(refused.limiter.away({ on: true }, 'x'), { code: 'EBUSY' })
  assert.deepEqual([refused.heard, refused.limiter.view().away], [[], null])
  const answers = []
  const board = boardOn(dir, { more: { read: () => new Promise(done => answers.push(done)) } })
  const text = JSON.stringify({ level: 'full', at: 5, who: 'old', away: AWAY })
  const first = board.limiter.ready()
  const click = board.limiter.set('low', 'me')
  await new Promise(done => setImmediate(done))
  assert.equal(answers.length, 2)
  answers[1](text)
  assert.equal((await click).ok, true)
  answers[0](text)
  await first
  assert.deepEqual([board.limiter.view().level, board.limiter.view().away, board.limiter.view().who], ['low', null, 'me'])
})

// ---- a change that cannot be saved
for (const [what, change] of [
  ['a click Away off', board => board.limiter.away({ on: false }, 'x')],
  ['Low', board => board.limiter.set('low', 'x')],
  ['its until time', async board => { board.clock.now += HOUR; await board.limiter.apply(); return null }],
]) {
  test(`Away ends by ${what} and cannot be saved: the keepers stop with no core map, the error is told, a later pass saves it, and a board start does not bring Away back`, { timeout: 30000 }, async t => {
    const dir = await folder(t)
    const board = boardOn(dir, { listing: () => [GUARD] })
    assert.equal((await board.limiter.away({ on: true, until: T0 + HOUR }, 'x')).ok, true)
    await board.pair.sync(AWAY, null)
    const free = await holdPlace(dir)
    const done = await change(board)
    if (done !== null) assert.deepEqual([done.ok, done.status, /^Switched, but not saved yet/.test(done.why)], [false, 500, true])
    assert.deepEqual([board.heard.at(-1).away, board.limiter.view().away, board.limiter.view().unsaved], [null, null, true])
    await board.pair.sync(null, null)
    assert.deepEqual([...new Set(board.stops)], [STOP])
    await free()
    assert.notEqual(JSON.parse(await readFile(join(dir, 'cpu.json'), 'utf8')).away, undefined, 'the file still has the old Away')
    await board.limiter.apply()
    assert.equal(board.limiter.view().unsaved, false)
    const after = boardOn(dir)
    await after.limiter.ready()
    assert.deepEqual([after.limiter.view().away, after.heard.at(-1).away], [null, null])
  })
}

test('Away switched on that cannot be saved is on and told, and saved at a later pass; a save that works says nothing', { timeout: 30000 }, async t => {
  const dir = await folder(t)
  const board = boardOn(dir)
  assert.equal((await board.limiter.set('full', 'x')).ok, true)
  assert.equal(board.limiter.view().unsaved, false)
  const free = await holdPlace(dir)
  assert.equal((await board.limiter.away({ on: true }, 'x')).status, 500)
  assert.deepEqual([board.heard.at(-1).away === null, board.limiter.view().away === null], [false, false])
  await free()
  await board.limiter.apply()
  assert.deepEqual([board.limiter.view().unsaved, JSON.parse(await readFile(join(dir, 'cpu.json'), 'utf8')).away.who], [false, 'x'])
})

test('a kept Away that cannot stand is dropped and told at the start, also when that cannot be saved; a later pass saves it', { timeout: 30000 }, async t => {
  const dir = await folder(t)
  const text = JSON.stringify({ level: 'full', at: 5, away: { ...AWAY, until: T0 - 1 } })
  await writeFile(join(dir, 'cpu.json'), text)
  const free = await holdPlace(dir)
  const board = boardOn(dir, { more: { read: async () => text } })
  await board.limiter.ready()
  assert.deepEqual([board.heard.length, board.heard[0].away, board.limiter.view().unsaved], [1, null, true])
  await free()
  await board.limiter.apply()
  assert.equal(JSON.parse(await readFile(join(dir, 'cpu.json'), 'utf8')).away, undefined)
})

// ---- the note: only a listing that shows the pair proves that the PC stays awake
function pairOn({ answer = '0 4321', clock = { now: T0 } } = {}) {
  const starts = []
  const pair = keepers({ dir: 'K:\\keep', now: () => clock.now, exists: () => true, run: async script => { starts.push(script); return answer }, writeStop: async () => {}, removeStop: async () => {} })
  return { pair, starts, clock }
}

test('keepers that WMI took but that end at once: the note comes after 2 minutes, stays through every retry, and goes once a listing shows the pair', async () => {
  const { pair, starts, clock } = pairOn()
  assert.equal(NOT_SHOWN_MS, 2 * 60_000)
  await pair.sync(AWAY, { list: [] })
  clock.now += NOT_SHOWN_MS - 1
  assert.equal(pair.note(), null)
  clock.now += 1
  assert.equal(pair.note(), NOTE)
  for (let pass = 0; pass < 120; pass += 1) {
    await pair.sync(AWAY, { list: [] })
    assert.equal(pair.note(), NOTE, `pass ${pass}`)
    clock.now += 30_000
  }
  assert.ok(starts.length >= 29, `${starts.length} starts in the hour`)
  await pair.sync(AWAY, { list: [GUARD] })
  assert.equal(pair.note(), null)
  // One that was seen and is gone gets its start at once, without a note while that start has its 2 minutes.
  clock.now += 30_000
  await pair.sync(AWAY, { list: [] })
  assert.equal(pair.note(), null)
  await pair.sync(null, null)
  clock.now += HOUR
  assert.equal(pair.note(), null, 'nothing is wrong while Away is off')
  await pair.sync(AWAY, null)
  assert.equal(pair.note(), null, 'a new Away has its own 2 minutes')
})

test('a refused start is told at once, and an accepted one after it does not take the note away: only a listing that shows the pair does', async () => {
  let answer = '8 0'
  const clock = { now: T0 }
  const pair = keepers({ dir: 'K:\\keep', now: () => clock.now, exists: () => true, run: async () => answer, writeStop: async () => {} })
  await pair.sync(AWAY, { list: [] })
  assert.equal(pair.note(), NOTE)
  clock.now += 121_000
  answer = '0 4321'
  await pair.sync(AWAY, { list: [] })
  assert.equal(pair.note(), NOTE)
  await pair.sync(AWAY, { list: [GUARD] })
  assert.equal(pair.note(), null)
})

test('listings that keep failing: the note comes after 2 minutes on the board\'s own passes, and goes once a listing shows the pair', async t => {
  let fails = true
  const board = boardOn(await folder(t), { listing: () => { if (fails) throw new Error('timeout'); return [GUARD] } })
  await board.limiter.away({ on: true }, 'x')
  for (let at = 0; at < 3; at += 1) {
    board.clock.now += 30_000
    await board.limiter.apply()
  }
  assert.equal(board.limiter.view().awayNote, null)
  board.clock.now += 30_000
  await board.limiter.apply()
  assert.deepEqual([board.limiter.view().awayNote, board.starts.length], [NOTE, 0])
  fails = false
  board.clock.now += 30_000
  await board.limiter.apply()
  await board.pair.sync(AWAY, null)
  assert.equal(board.limiter.view().awayNote, null)
})

test('keepAwakeDir is always a whole path: one that is not is read from the board\'s folder, not from the folder WMI works in', async () => {
  const here = resolve('/boards/x')
  assert.equal(keepAwakeDirOf({ keepAwakeDir: 'keep' }, here), join(here, 'keep'))
  assert.equal(keepAwakeDirOf({ keepAwakeDir: ' ../keep ' }, here), resolve(here, '../keep'))
  const whole = resolve('/else/keep')
  assert.equal(keepAwakeDirOf({ keepAwakeDir: whole }, here), whole)
  for (const none of [{}, { keepAwakeDir: ' ' }]) assert.match(keepAwakeDirOf(none, here), /[\\/]\.claude[\\/]keep-awake$/)
  assert.match(await readFile(join(HERE, '..', 'server.mjs'), 'utf8'), /keepAwakeDirOf\(config, HERE\)/)
})

// ---- Shut down
test('the person\'s Shut down ends Away and waits for the stop file, also when the save fails or the listing hangs; with Away off it does nothing; what hangs longer is said', { timeout: 30000 }, async t => {
  for (const how of ['works', 'the save fails', 'the listing hangs']) {
    const dir = await folder(t)
    let hangs = false
    const board = boardOn(dir, { listing: () => (hangs ? new Promise(() => {}) : [GUARD]) })
    const logs = []
    const end = () => endAwayAtShutdown({ cpu: board.limiter, keepers: board.pair, settle: settleWithin, ms: how === 'works' ? 5000 : 8000, log: line => logs.push(line) })
    await board.limiter.set('full', 'x')
    await end()
    assert.deepEqual([board.stops, board.heard.length], [[], 2], 'Away off: nothing')
    await board.limiter.away({ on: true }, 'x')
    board.clock.now += 30_000
    hangs = how === 'the listing hangs'
    const free = how === 'the save fails' ? await holdPlace(dir) : async () => {}
    await end()
    assert.deepEqual([board.stops[0], board.limiter.view().away, logs], [STOP, null, []], how)
    await free()
  }
  const logs = []
  await endAwayAtShutdown({ cpu: { view: () => ({ away: AWAY }), away: async () => ({ ok: true }) }, keepers: { sync: () => new Promise(() => {}) }, settle: settleWithin, ms: 40, log: line => logs.push(line) })
  assert.equal(logs.length, 1)
  for (const [cpu, pair] of [[null, {}], [{ view: () => ({ away: AWAY }) }, null]]) await endAwayAtShutdown({ cpu, keepers: pair, settle: settleWithin, ms: 40 })
})

test('only the Shut down ends Away: once in the server, in its own function, before the board ends; never at a restart, a signal or an exit', async () => {
  const server = (await readFile(join(HERE, '..', 'server.mjs'), 'utf8')).replaceAll('\r\n', '\n')
  assert.equal(server.split('endAwayAtShutdown(').length, 2)
  const look = server.slice(server.indexOf('const shutdownLook = async () => {'), server.indexOf('const shutdownNow = async body => {'))
  assert.match(look, /leaving = \{ at: clock\(\), why: 'shutdown' \}[^]*await endAwayAtShutdown\(\{ cpu, keepers: awayKeepers, settle: settleWithin, ms: RESTART_WAIT_MS[^]*process\.exit\(0\)/)
})

// ---- the page
const pageScript = async () => {
  const script = await readFile(join(HERE, '..', 'public', 'board.js'), 'utf8')
  const page = {}
  vm.runInNewContext(`${script.slice(script.indexOf('// cpu:start'), script.indexOf('// cpu:end'))}\nObject.assign(this, { cpuView, awayUntilValue, awayUntilRefusal })`, page)
  return page
}
const CPU = { available: true, level: 'full', count: 0, fault: null, cores: 24, lowCores: 2, since: null, who: null, coreMap: null, away: null, awayNote: null, awayInfo: null, awayAvailable: true, unsaved: false }

test('the line never says that the PC stays awake while the keepers\' note is up; a choice that is not saved is told until it is, after a fault', async () => {
  const page = await pageScript()
  const until = new Date(2030, 0, 2, 18, 5).getTime()
  assert.equal(page.cpuView({ ...CPU, away: AWAY }).count, 'Away: full power, the PC stays awake until you switch Away off')
  assert.equal(page.cpuView({ ...CPU, away: AWAY, awayNote: NOTE }).count, 'Away: full power until you switch Away off')
  assert.match(page.cpuView({ ...CPU, away: { ...AWAY, until }, awayNote: NOTE }).count, /^Away: full power until \w+ 2 Jan 18:05$/)
  assert.equal(page.cpuView(CPU).note, null)
  assert.match(page.cpuView({ ...CPU, unsaved: true }).note, /not saved yet/)
  assert.equal(page.cpuView({ ...CPU, unsaved: true, fault: 'a fault' }).note, 'a fault')
})

test('the until box: half filled in is refused, empty is no end; with Away on and no end it is empty unless it is being typed in, and with Away off it keeps its text', async () => {
  const page = await pageScript()
  const now = Date.now()
  assert.equal(page.awayUntilRefusal('', now, true), 'Fill in the date and the time, or empty the box.')
  assert.equal(page.awayUntilRefusal('', now, false), null)
  assert.equal(page.awayUntilRefusal('', now), null)
  const old = '2026-11-30T18:00'
  assert.equal(page.awayUntilValue(true, null, old, now, {}), '')
  assert.equal(page.awayUntilValue(true, null, old, now, { focused: true }), old)
  assert.equal(page.awayUntilValue(true, null, old, now, { edited: true }), old)
  assert.equal(page.awayUntilValue(false, null, old, now, {}), old)
})

const stateWith = cpu => ({ ...asSent(build([ask('Q2', 'person', STATE_NOW - 40 * MIN)])), cpu })

test('the click itself: a half-filled box sends nothing and says why; filled in it sends its time, emptied it sends no end', async () => {
  const page = await openPage({ state: () => stateWith(CPU), answers: () => reply({ ...CPU }) })
  try {
    const box = page.find('#cpu-away-until')
    let half = true
    Object.defineProperty(box, 'validity', { configurable: true, get: () => ({ badInput: half }) })
    await page.click('[data-cpu="away"]')
    assert.deepEqual(page.sent('/api/cpu'), [])
    assert.deepEqual([page.find('#cpu-away-refusal').hidden, page.text('#cpu-away-refusal')], [false, 'Fill in the date and the time, or empty the box.'])
    half = false
    await page.click('[data-cpu="away"]')
    assert.deepEqual(page.sent('/api/cpu').map(one => one.body), [{ away: true }])
    assert.equal(page.find('#cpu-away-refusal').hidden, true)
    const text = '2099-01-02T18:05'
    await page.type('#cpu-away-until', text)
    await page.click('[data-cpu="away"]')
    assert.deepEqual(page.sent('/api/cpu').at(-1).body, { away: true, until: new Date(text).getTime() })
  } finally { await page.close() }
})

test('a click that is refused keeps the time just chosen; one that is switched but not saved is no "not changed": the page reads the board again', async () => {
  let cpu = CPU
  let answer = reply('no', 409)
  const page = await openPage({ state: () => stateWith(cpu), answers: () => answer })
  try {
    const text = '2099-01-02T18:05'
    await page.type('#cpu-away-until', text)
    await page.click('[data-cpu="away"]')
    assert.deepEqual([page.find('#cpu-away-until').value, /CPU for Claude not changed: no/.test(page.text('#cpu-note'))], [text, true])
    cpu = { ...CPU, away: AWAY, unsaved: true }
    answer = reply('Switched, but not saved yet: the board tries again at each refresh.', 500)
    await page.click('[data-cpu="away"]')
    await page.reread()
    assert.doesNotMatch(page.text('#cpu-note'), /not changed/)
    assert.match(page.text('#cpu-note'), /not saved yet/)
    cpu = { ...cpu, unsaved: false }
    await page.reread()
    assert.equal(page.find('#cpu-note').hidden, true, 'gone once it is saved')
  } finally { await page.close() }
})
