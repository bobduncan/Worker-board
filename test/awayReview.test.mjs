// Away switch, the core review of 2026-11-30 (nine findings). The PC must not sleep while the page says it stays awake, and Away must never
// come back or end by itself: one read of cpu.json, one rule for a change that cannot be saved, a note until a listing shows the keepers,
// the end at Shut down, and the until box. No keeper, PowerShell or PC setting is touched here: only made-up listings and files.

import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

import { endAwayAtShutdown, keepers, NOT_SHOWN_MS } from '../src/away.mjs'
import { cpuLimiter, readKept, saveLevel } from '../src/cpu.mjs'
import { settleWithin } from '../src/loops.mjs'
import { keepAwakeDirOf } from '../src/projectPaths.mjs'
import { openPage, reply } from './pageHarness.mjs'
import { ask, asSent, build, MIN, NOW as STATE_NOW } from './partnerState.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const HOUR = 3_600_000
const T0 = 6_000_000
const STOP = 'K:\\keep\\stay-awake-away.stop'
// F172 part 2: off writes the stop file of both of Away's names.
const BOTH = [STOP, 'K:\\keep\\stay-awake-away2.stop']
const AWAY = { since: 1, who: 'x', until: null, weekStopAt: null }
const GUARD = { pid: 4321, name: 'powershell.exe', commandLine: 'powershell.exe -File "K:\\keep\\stay-awake-guard.ps1" -Until "2026-11-29 18:00" -Name away' }
const NOTE = 'The keepers did not start: the PC may sleep.'
const NOT_SEEN = 'The board does not see its keepers running: the PC may sleep.'
const busy = (code = 'EBUSY') => Object.assign(new Error(`${code}: held`), { code })

async function folder(t) {
  const dir = await mkdtemp(join(tmpdir(), 'away-review-'))
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))
  return dir
}

/** A board on a made-up PC: the limiter and the keepers wired as the server wires them, with no core map. */
function boardOn(dir, { clock = { now: T0 }, listing = () => [], spare = [], more = {}, refuseStop = () => false } = {}) {
  const heard = []
  const stops = []
  const starts = []
  const calls = []
  /** While `held`, Windows refuses every save of cpu.json, as after the write's own tries (test/awayLimiter.test.mjs has a real one). */
  const board = { held: false }
  const pair = keepers({
    dir: 'K:\\keep', now: () => clock.now, exists: () => true,
    run: async script => { starts.push(script); return '0 4321' },
    writeStop: async path => { if (refuseStop()) throw busy('EPERM'); stops.push(path) }, removeStop: async () => {},
  })
  const limiter = cpuLimiter({
    file: join(dir, 'cpu.json'), platform: 'win32', cores: 8, sessions: async () => [], now: () => clock.now, awayHere: true, spare,
    processes: { list: async () => { calls.push('list'); return listing() }, set: async changes => { calls.push('set'); return changes.map(one => one.pid) } },
    onLevel: state => { heard.push(state); pair.sync(state.away, null) },
    onList: one => pair.sync(one.away, one), listFor: () => pair.wantsListing(), awayNote: () => pair.note(),
    save: async (...kept) => { if (board.held) throw busy('EPERM'); return saveLevel(...kept) }, ...more,
  })
  return Object.assign(board, { limiter, pair, heard, stops, starts, calls, clock })
}

// ---- cpu.json is read once, and a file that is held is not "no Away"
test('cpu.json is one read: tried again while it is held; only a file that is not there, or broken, keeps nothing; any other error is thrown', async t => {
  const file = join(await folder(t), 'cpu.json')
  const nothing = { level: 'low', at: null, who: null, away: null, ended: null }
  assert.deepEqual(await readKept(file, 'low'), nothing, 'not there')
  await writeFile(file, '{ broken')
  assert.deepEqual(await readKept(file, 'low'), nothing, 'broken')
  await writeFile(file, 'null')
  assert.deepEqual(await readKept(file, 'low'), nothing)
  const text = JSON.stringify({ level: 'full', at: 5, who: 'x', away: AWAY })
  for (const code of ['EBUSY', 'EPERM', 'EACCES']) {
    let reads = 0
    const read = async () => { reads += 1; if (reads < 3) throw busy(code); return text }
    assert.deepEqual(await readKept(file, 'low', read), { level: 'full', at: 5, who: 'x', away: AWAY, ended: null }, code)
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
  assert.deepEqual(board.heard, [{ level: 'full', since: 5, who: 'x', away: AWAY, ended: null }])
  assert.deepEqual([board.stops, board.starts], [[], []], 'the running keepers go on')
})

test('what is kept is told before the board\'s own priority is set, which is still begun first; a set that fails is never left unhandled', async t => {
  for (const kept of [{ level: 'low', at: 5, who: 'x' }, { level: 'full', at: 5, who: 'x', away: { ...AWAY, until: T0 + HOUR } }]) {
    const order = []
    let release
    const board = boardOn(await folder(t), {
      spare: [99],
      more: {
        read: async () => { order.push('read'); return JSON.stringify(kept) },
        processes: { list: async () => [], set: () => { order.push('set'); return new Promise(done => { release ??= done }) } },
      },
    })
    const pass = board.limiter.apply()
    for (let turn = 0; turn < 20 && board.heard.length === 0; turn += 1) await new Promise(done => setImmediate(done))
    assert.deepEqual(order, ['set', 'read'])
    assert.deepEqual(board.heard, [{ level: kept.level, since: 5, who: 'x', away: kept.away ?? null, ended: null }])
    assert.deepEqual([board.limiter.view().level, board.limiter.view().away], [kept.level, kept.away ?? null])
    release([99])
    await pass
    assert.deepEqual(order, ['set', 'read'], 'set once')
  }
  // The set fails before or after the read, which fails too, or while it is called: the pass gives the read's own error.
  const later = ms => new Promise(done => setTimeout(done, ms))
  for (const [setMs, readMs] of [[1, 30], [30, 1], [null, 1]]) {
    const board = boardOn(await folder(t), {
      spare: [99],
      more: {
        read: async () => { await later(readMs); throw busy('EIO') },
        processes: { list: async () => [], set: () => { if (setMs === null) throw busy('EPERM'); return later(setMs).then(() => { throw busy('EPERM') }) } },
      },
    })
    await assert.rejects(board.limiter.apply(), { code: 'EIO' })
    assert.deepEqual(board.heard, [])
  }
})

test('a click made while the first pass still sets the board\'s own priority counts for that pass: a kept Low that was clicked to Full limits nothing', async t => {
  const child = { pid: 201, parent: 200, name: 'node.exe', commandLine: 'node run.js', priority: 8, created: 21 }
  const chat = { pid: 200, parent: 1, name: 'claude.exe', commandLine: 'C:\\x\\claude-code\\2.1.0\\claude.exe --output-format stream-json --resume=aaaaaaaa-1111-2222-3333-444444444444', priority: 8, created: 20 }
  const sets = []
  let release
  const board = boardOn(await folder(t), {
    spare: [99],
    more: {
      sessions: async () => ['aaaaaaaa-1111-2222-3333-444444444444'],
      read: async () => JSON.stringify({ level: 'low', at: 5 }),
      processes: { list: async () => [chat, child], set: changes => { sets.push(changes); return release === undefined ? new Promise(done => { release = done }) : Promise.resolve(changes.map(one => one.pid)) } },
    },
  })
  const pass = board.limiter.apply()
  while (board.heard.length === 0) await new Promise(done => setImmediate(done))
  const click = board.limiter.set('full', 'me')
  while (board.heard.length < 2) await new Promise(done => setImmediate(done))
  release([99])
  await pass
  assert.equal((await click).ok, true)
  assert.deepEqual(sets.flat().filter(one => one.priority === 'Idle'), [])
})

// ---- only a choice that is not saved gives a click an error
test('a click that is saved answers ok when its own pass fails; the board\'s own passes still report that failure', async t => {
  const dir = await folder(t)
  const board = boardOn(dir, { more: { sessions: async () => { throw busy('EPERM') } } })
  const done = await board.limiter.set('low', 'x')
  assert.deepEqual([done.ok, done.result?.level, done.result?.unsaved], [true, 'low', false])
  assert.equal(JSON.parse(await readFile(join(dir, 'cpu.json'), 'utf8')).level, 'low')
  await assert.rejects(board.limiter.apply(), { code: 'EPERM' })
})

test('a click that waits for a pass which then fails still runs its own pass, and answers ok; that pass reports its own failure', async t => {
  const reads = []
  let saves = 0
  const board = boardOn(await folder(t), {
    more: { read: () => new Promise((done, no) => reads.push({ done, no })), save: async (...kept) => { await saveLevel(...kept); saves += 1 } },
  })
  const first = board.limiter.apply()
  const failed = assert.rejects(first, { code: 'EIO' })
  // The pass reads first, so the first read is its own.
  while (reads.length < 1) await new Promise(done => setImmediate(done))
  const click = board.limiter.set('low', 'x')
  while (reads.length < 2) await new Promise(done => setImmediate(done))
  reads[1].done(JSON.stringify({ level: 'full', at: 5 }))
  // The click tells first and then saves. Its save has ended, and one more turn later it has come to its own pass, which waits.
  while (saves < 1) await new Promise(done => setImmediate(done))
  await new Promise(done => setImmediate(done))
  assert.deepEqual([board.heard.map(one => one.level), board.calls.includes('list')], [['full', 'low'], false], 'it waits for the first pass')
  reads[0].no(busy('EIO'))
  await failed
  const done = await click
  assert.deepEqual([done.ok, done.result?.level, done.result?.unsaved], [true, 'low', false])
  assert.equal(board.calls.filter(one => one === 'list').length, 1)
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
    board.held = true
    const done = await change(board)
    if (done !== null) assert.deepEqual([done.ok, done.status, /^Switched, but not saved yet/.test(done.why)], [false, 500, true])
    assert.deepEqual([board.heard.at(-1).away, board.limiter.view().away, board.limiter.view().unsaved], [null, null, true])
    await board.pair.sync(null, null)
    assert.deepEqual([...new Set(board.stops)], BOTH)
    board.held = false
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
  board.held = true
  assert.equal((await board.limiter.away({ on: true }, 'x')).status, 500)
  assert.deepEqual([board.heard.at(-1).away === null, board.limiter.view().away === null], [false, false])
  board.held = false
  await board.limiter.apply()
  assert.deepEqual([board.limiter.view().unsaved, JSON.parse(await readFile(join(dir, 'cpu.json'), 'utf8')).away.who], [false, 'x'])
})

test('a kept Away that cannot stand is dropped and told at the start, also when that cannot be saved; a later pass saves it', { timeout: 30000 }, async t => {
  const dir = await folder(t)
  const text = JSON.stringify({ level: 'full', at: 5, away: { ...AWAY, until: T0 - 1 } })
  await writeFile(join(dir, 'cpu.json'), text)
  const board = boardOn(dir)
  board.held = true
  await board.limiter.ready()
  assert.deepEqual([board.heard.length, board.heard[0].away, board.limiter.view().unsaved], [1, null, true])
  board.held = false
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
  assert.equal(pair.note(), NOT_SEEN)
  for (let pass = 0; pass < 120; pass += 1) {
    await pair.sync(AWAY, { list: [] })
    assert.equal(pair.note(), NOT_SEEN, `pass ${pass}`)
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

test('keepers that were seen for 5 minutes, and then listings that fail: the note says that the board does not see them, never that they did not start', async () => {
  const { pair, starts, clock } = pairOn()
  for (let at = 0; at < 10; at += 1) {
    await pair.sync(AWAY, { list: [GUARD] })
    clock.now += 30_000
  }
  clock.now += NOT_SHOWN_MS - 30_001
  await pair.sync(AWAY, null)
  assert.equal(pair.note(), null)
  clock.now += 1
  assert.deepEqual([pair.note(), starts.length], [NOT_SEEN, 0])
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
  assert.deepEqual([board.limiter.view().awayNote, board.starts.length], [NOT_SEEN, 0])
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
    let shown = []
    const board = boardOn(dir, { listing: () => (hangs ? new Promise(() => {}) : shown) })
    const logs = []
    const end = () => endAwayAtShutdown({ cpu: board.limiter, keepers: board.pair, settle: settleWithin, ms: 1500, log: line => logs.push(line) })
    await board.limiter.set('full', 'x')
    await end()
    assert.deepEqual([board.stops, board.heard.length], [[], 2], 'Away off: nothing')
    shown = [GUARD]
    await board.limiter.away({ on: true }, 'x')
    board.clock.now += 30_000
    hangs = how === 'the listing hangs'
    board.held = how === 'the save fails'
    await end()
    assert.deepEqual([board.stops[0], board.limiter.view().away, logs], [STOP, null, []], how)
  }
  // The stop file itself is refused: once, and it is written at once; always, and the log says what that means.
  for (const [times, written, said] of [[1, BOTH, 0], [Infinity, [], 1]]) {
    let tries = 0
    const board = boardOn(await folder(t), { listing: () => [GUARD], refuseStop: () => { tries += 1; return tries <= times } })
    await board.limiter.away({ on: true }, 'x')
    const logs = []
    await endAwayAtShutdown({ cpu: board.limiter, keepers: board.pair, settle: settleWithin, ms: 3000, log: line => logs.push(line) })
    assert.deepEqual([board.stops, logs.length, tries > 1], [written, said, true], `refused ${times} times`)
    if (said === 1) assert.match(logs[0], /stop file could not be written: they keep the PC awake until their own time/)
  }
  const logs = []
  await endAwayAtShutdown({ cpu: { isRead: () => true, view: () => ({ away: AWAY }), away: async () => ({ ok: true }) }, keepers: { sync: () => new Promise(() => {}) }, settle: settleWithin, ms: 40, log: line => logs.push(line) })
  assert.equal(logs.length, 1)
  for (const [cpu, pair] of [[null, {}], [{ view: () => ({ away: AWAY }) }, null]]) await endAwayAtShutdown({ cpu, keepers: pair, settle: settleWithin, ms: 40 })
})

test('Shut down when cpu.json could not be read since the start: one more read; when that fails or hangs the log says so, and no stop file is written without a listing', { timeout: 30000 }, async t => {
  const kept = JSON.stringify({ level: 'full', at: 5, who: 'x', away: AWAY })
  for (const [how, read, stops, said] of [
    ['it works now', async () => kept, BOTH, 0],
    ['it works now, and Away is off', async () => JSON.stringify({ level: 'full', at: 5 }), [], 0],
    ['it fails again', async () => { throw busy() }, [], 1],
    ['it hangs', () => new Promise(() => {}), [], 1],
  ]) {
    let isStart = true
    const board = boardOn(await folder(t), { listing: () => [], more: { read: path => (isStart ? Promise.reject(busy()) : read(path)) } })
    await assert.rejects(board.limiter.apply(), { code: 'EBUSY' })
    assert.equal(board.limiter.isRead(), false)
    isStart = false
    const logs = []
    const began = Date.now()
    await endAwayAtShutdown({ cpu: board.limiter, keepers: board.pair, settle: settleWithin, ms: 2400, log: line => logs.push(line) })
    assert.deepEqual([board.stops, logs.length], [stops, said], how)
    if (said === 1) assert.match(logs[0], /could not be read, so nobody knows whether Away is on: its keepers may keep the PC awake until their own time/, how)
    assert.ok(Date.now() - began < 10_000, how)
  }
})

test('a stop file that was refused and is written at a later listing is no failure any more, and neither is one that Away on takes back', async () => {
  let refused = true
  const clock = { now: T0 }
  const pair = keepers({ dir: 'K:\\keep', now: () => clock.now, exists: () => true, run: async () => '0 4321', writeStop: async () => { if (refused) throw busy('EIO') }, removeStop: async () => {} })
  await pair.sync(AWAY, { list: [GUARD] })
  assert.equal(pair.stopRefused(), false)
  await pair.sync(null, null)
  assert.equal(pair.stopRefused(), true)
  refused = false
  clock.now += 30_000
  await pair.sync(null, { list: [GUARD] })
  assert.equal(pair.stopRefused(), false)
  refused = true
  clock.now += 30_000
  await pair.sync(null, { list: [GUARD] })
  assert.equal(pair.stopRefused(), true)
  await pair.sync(AWAY, null)
  assert.equal(pair.stopRefused(), false)
  await pair.sync(null, null)
  assert.equal(pair.stopRefused(), true)
  await pair.sync(null, { list: [] })
  assert.equal(pair.stopRefused(), false, 'the pair ended by itself')
})

test('only the Shut down ends Away: once in the server, in its own function, before the board ends; never at a restart, a signal or an exit', async () => {
  const server = (await readFile(join(HERE, '..', 'server.mjs'), 'utf8')).replaceAll('\r\n', '\n')
  assert.equal(server.split('endAwayAtShutdown(').length, 2)
  const look = server.slice(server.indexOf('const shutdownLook = async () => {'), server.indexOf('const shutdownNow = async body => {'))
  assert.match(look, /leaving = \{ at: clock\(\), why: 'shutdown' \}[^]*await restBeforeExit\('Shut down', \(\) => endAwayAtShutdown\(\{ cpu, keepers: awayKeepers, settle: settleWithin, ms: AWAY_END_MS[^]*process\.exit\(0\)/)
  // B1726: Away's end keeps its 10 s; the board's own wait for its work has its own number.
  assert.match(server, /^const AWAY_END_MS = 10_000$/m)
})

// ---- the page
const pageScript = async () => {
  const script = await readFile(join(HERE, '..', 'public', 'board.js'), 'utf8')
  const page = {}
  vm.runInNewContext(`${script.slice(script.indexOf('// cpu:start'), script.indexOf('// cpu:end'))}\nObject.assign(this, { cpuView, awayUntilValue, awayUntilRefusal })`, page)
  return page
}
const CPU = { available: true, level: 'full', count: 0, fault: null, cores: 24, lowCores: 2, since: null, who: null, coreMap: null, away: null, awayNote: null, awayInfo: null, awayAvailable: true, unsaved: false }

test('the line never says that the PC stays awake while the keepers\' note is up; a choice that is not saved is told until it is, also beside a fault', async () => {
  const page = await pageScript()
  const until = new Date(2030, 0, 2, 18, 5).getTime()
  assert.equal(page.cpuView({ ...CPU, away: AWAY }).count, 'Away: full power, the PC stays awake until you switch Away off')
  for (const awayNote of [NOTE, NOT_SEEN]) assert.equal(page.cpuView({ ...CPU, away: AWAY, awayNote }).count, 'Away: full power until you switch Away off', awayNote)
  assert.match(page.cpuView({ ...CPU, away: { ...AWAY, until }, awayNote: NOTE }).count, /^Away: full power until \w+ 2 Jan 18:05$/)
  assert.equal(page.cpuView(CPU).note, null)
  assert.match(page.cpuView({ ...CPU, unsaved: true }).note, /not saved yet/)
  assert.match(page.cpuView({ ...CPU, unsaved: true, fault: 'A fault.' }).note, /^A fault\. .*not saved yet/)
  assert.equal(page.cpuView({ ...CPU, fault: 'A fault.' }).note, 'A fault.')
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
    // A redraw first: from then on the box no longer counts as just typed in.
    await page.reread()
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
