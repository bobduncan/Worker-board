// The Away switch, part 3 (2026-11-30): while the board's mode file says Away, three heavy runs go at once. Every test uses a
// lock (and so a mode file) of its own in a temporary folder.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { after } from 'node:test'
import { fileURLToPath } from 'node:url'

import { AWAY_SLOTS, HAND_OFF_LABEL, LANES_MARK, MODE_STALE_MS, ORDER_MARK, gateWaits, readMode, slotPath, slotsOf } from '../tools/one-at-a-time.mjs'

const HELPER = fileURLToPath(new URL('../tools/one-at-a-time.mjs', import.meta.url))
const scratch = mkdtempSync(join(tmpdir(), 'heavy-away-test-'))
const running = new Set()
let counter = 0

after(() => {
  for (const child of running) child.kill()
  rmSync(scratch, { recursive: true, force: true })
})

function newLock() {
  const folder = join(scratch, `lock-${++counter}`)
  mkdirSync(folder)
  return join(folder, 'heavy.lock')
}

const AWAY = { since: 1, who: 'the board page', until: null, weekStopAt: null }
/** Writes the mode file of `lock` as the board does (its owner this process, its beat now). */
function setMode(lock, extra = {}) {
  writeFileSync(`${lock}.mode.json`, JSON.stringify({ level: 'full', masks: { person: '0x00000F', work: '0xFFFFF0', low: '0xC00000' }, threads: { work: 20, low: 2 }, since: 1, who: 'the board page', pid: process.pid, port: 4310, project: 'D:\\boards\\x', beat: Date.now(), ...extra }))
}

function envFor(lock, extra = {}) {
  const { HEAVY_RUN_HELD: _held, HEAVY_RUN_FIRST: _first, HEAVY_RUN_IDLE: _idle, HEAVY_RUN_YIELD: _yield, HEAVY_RUN_SLOTS: _slots, HEAVY_RUN_PRIORITY: _priority, HEAVY_RUN_MASK: _mask, HEAVY_RUN_CORES: _cores, ...plain } = process.env
  return { ...plain, HEAVY_RUN_LOCK: lock, HEAVY_RUN_POLL_MS: '50', HEAVY_RUN_SAY_MS: '200', ...extra }
}

function start(lock, label, command, extra = {}) {
  const child = spawn(process.execPath, [HELPER, label, '--', ...command], { env: envFor(lock, extra), stdio: ['ignore', 'pipe', 'pipe'] })
  running.add(child)
  const run = { child, out: '', err: '' }
  child.stdout.on('data', data => (run.out += data))
  child.stderr.on('data', data => (run.err += data))
  run.done = new Promise(resolve => child.on('close', code => {
    running.delete(child)
    resolve({ code, out: run.out, err: run.err })
  }))
  return run
}

async function until(check, what, ms = 20000) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (check()) return
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  assert.fail(`timed out waiting for ${what}`)
}

const node = code => ['node', '-e', code]
/** A command that runs until `flag` is there. */
const untilFlag = flag => [...node("const f = process.argv[1]; (function look() { if (require('fs').existsSync(f)) return; setTimeout(look, 20) })()"), flag]
const newFlag = () => join(scratch, `flag-${++counter}`)
const runs = one => / runs now /.test(one.err)
const waits = one => /waiting for/.test(one.err)
const ended = (...all) => Promise.all(all.map(one => one.done))

const lockText = (over = {}) => JSON.stringify({ pid: process.pid, label: 'someone', cwd: 'C:/elsewhere', startedAt: new Date().toISOString(), ...over })
/** A queue ticket of this process that came `ago` ms ago; `lanes` as this copy writes it unless taken out. */
function putTicket(lock, ago, more = {}) {
  mkdirSync(`${lock}.queue`, { recursive: true })
  const at = Date.now() - ago
  const name = `${String(at).padStart(15, '0')}-${String(process.pid).padStart(8, '0')}.json`
  writeFileSync(join(`${lock}.queue`, name), JSON.stringify({ pid: process.pid, label: 'x', cwd: 'C:/x', startedAt: new Date(at).toISOString(), order: ORDER_MARK, lanes: LANES_MARK, beat: new Date().toISOString(), ...more }))
  return join(`${lock}.queue`, name)
}

test('Away: slotsOf gives three from the mode file, whatever HEAVY_RUN_SLOTS says; without Away, or with a file there is no going by, the env or one', () => {
  const lock = newLock()
  const slots = (extra = {}, seams = {}) => slotsOf({ HEAVY_RUN_LOCK: lock, ...extra }, seams)
  assert.equal(AWAY_SLOTS, 3)
  assert.equal(slots(), 1, 'no mode file')
  setMode(lock)
  assert.equal(slots(), 1, 'Full without Away')
  assert.equal(slots({ HEAVY_RUN_SLOTS: '2' }), 2, 'the env as before')
  setMode(lock, { away: AWAY })
  assert.equal(slots(), 3, 'Away')
  assert.equal(slots({ HEAVY_RUN_SLOTS: '1' }), 3, 'no env lowers it')
  assert.equal(slots({ HEAVY_RUN_SLOTS: '5' }), 3, 'nor raises it')
  setMode(lock, { away: { ...AWAY, until: Date.now() + 60_000 } })
  assert.equal(slots(), 3, 'an until still ahead')
  setMode(lock, { away: { ...AWAY, until: Date.now() - 1 } })
  assert.equal(slots(), 1, 'an until that passed')
  setMode(lock, { level: 'low', away: AWAY })
  assert.equal(slots(), 1, 'Low is never Away')
  setMode(lock, { away: true })
  assert.equal(slots(), 1, 'no shape the board writes')
  setMode(lock, { away: AWAY, beat: Date.now() - MODE_STALE_MS - 1000 })
  assert.equal(slots(), 1, 'an old beat')
  setMode(lock, { away: AWAY })
  assert.equal(slots({}, { alive: () => false }), 1, 'its board is gone')
  writeFileSync(`${lock}.mode.json`, '{broken')
  assert.equal(slots(), 1, 'a broken file')
})

test('Away: readMode says away only while it is on, beside the level and cores of before', () => {
  const lock = newLock()
  setMode(lock, { away: AWAY })
  assert.deepEqual(readMode({ HEAVY_RUN_LOCK: lock }), { level: 'full', mask: 0xFFFFF0n, cores: 20, away: true })
  setMode(lock)
  assert.deepEqual(readMode({ HEAVY_RUN_LOCK: lock }), { level: 'full', mask: 0xFFFFF0n, cores: 20 })
})

test('Away, the real case: three runs go at once and a fourth waits; after Away off nothing new starts until no run holds a slot', { timeout: 60000 }, async () => {
  const lock = newLock()
  setMode(lock, { away: AWAY })
  const flags = [newFlag(), newFlag(), newFlag(), newFlag()]
  const held = []
  for (const [at, flag] of flags.slice(0, 3).entries()) {
    held.push(start(lock, `run-${at + 1}`, untilFlag(flag)))
    await until(() => runs(held[at]), `run ${at + 1} running beside the others`)
  }
  for (const n of [1, 2, 3]) assert.ok(existsSync(slotPath(lock, n)), `slot ${n} is held`)
  const fourth = start(lock, 'run-4', untilFlag(flags[3]))
  await until(() => waits(fourth), 'the fourth waiting')
  setMode(lock)
  writeFileSync(flags[0], '')
  writeFileSync(flags[1], '')
  await ended(held[0], held[1])
  await new Promise(resolve => setTimeout(resolve, 600))
  assert.equal(runs(fourth), false, 'one run still holds slot 3, and the limit is one again')
  writeFileSync(flags[2], '')
  await held[2].done
  await until(() => runs(fourth), 'the fourth running')
  writeFileSync(flags[3], '')
  assert.equal((await fourth.done).code, 0)
  assert.deepEqual([1, 2, 3].filter(n => existsSync(slotPath(lock, n))), [])
})

test('Away switched on while a run waits: it starts at its next look', { timeout: 30000 }, async () => {
  const lock = newLock()
  setMode(lock)
  const flag = newFlag()
  const first = start(lock, 'first', untilFlag(flag))
  await until(() => runs(first), 'the first running')
  const second = start(lock, 'second', node(''))
  await until(() => waits(second), 'the second waiting')
  setMode(lock, { away: AWAY })
  assert.equal((await second.done).code, 0)
  assert.equal(first.child.exitCode, null, 'the first still runs')
  writeFileSync(flag, '')
  await first.done
})

test('Away: an old copy\'s ticket ahead (no lanes mark) drains the line: nothing starts beside the run at work, so the old copy gets its turn; one of this copy does not', { timeout: 30000 }, async () => {
  const lock = newLock()
  setMode(lock, { away: AWAY })
  writeFileSync(lock, lockText())
  const old = putTicket(lock, 5000, { lanes: undefined })
  const late = start(lock, 'late', node(''))
  await until(() => waits(late), 'the late run waiting')
  await new Promise(resolve => setTimeout(resolve, 600))
  assert.equal(runs(late), false, 'two slots are free, but the old copy needs an empty queue')
  rmSync(old)
  putTicket(lock, 5000)
  assert.equal((await late.done).code, 0, 'a marked ticket ahead takes one of the two free slots, and this run the other')
})

test('Away: an old copy\'s ordinary ticket never holds up a gate that goes before it', { timeout: 30000 }, async () => {
  const lock = newLock()
  setMode(lock, { away: AWAY })
  writeFileSync(lock, lockText())
  putTicket(lock, 5000, { lanes: undefined })
  assert.equal((await start(lock, 'gate', node(''), { HEAVY_RUN_FIRST: '1' }).done).code, 0)
})

test('Away: the tickets of this copy carry the lanes mark', { timeout: 30000 }, async () => {
  const lock = newLock()
  writeFileSync(lock, lockText())
  const run = start(lock, 'mine', node(''))
  await until(() => waits(run), 'the run waiting')
  const { readFileSync } = await import('node:fs')
  const [name] = readdirSync(`${lock}.queue`)
  assert.equal(JSON.parse(readFileSync(join(`${lock}.queue`, name), 'utf8')).lanes, LANES_MARK)
  rmSync(lock)
  await run.done
})

test('Away: gateWaits counts every held slot, also beyond the limit; not for the hand-off holder\'s ticket; one slot for an old copy\'s gate', () => {
  const lock = newLock()
  const gate = putTicket(lock, 1000, { first: true })
  assert.equal(gateWaits(lock, 1), false, 'nothing is held')
  writeFileSync(slotPath(lock, 2), lockText())
  writeFileSync(slotPath(lock, 3), lockText())
  assert.equal(gateWaits(lock, 1), true, 'slot 1 is free, but two runs hold slots beyond it: the gate cannot start')
  assert.equal(gateWaits(lock, 3), false, 'one of three is free')
  writeFileSync(lock, lockText())
  assert.equal(gateWaits(lock, 3), true, 'all three held')
  rmSync(gate)
  const holder = putTicket(lock, 1000, { first: true, label: HAND_OFF_LABEL })
  assert.equal(gateWaits(lock, 3), false, 'the hand-off holder never takes a slot')
  rmSync(holder)
  rmSync(lock)
  putTicket(lock, 1000, { first: true, lanes: undefined })
  assert.equal(gateWaits(lock, 3), true, 'an old copy\'s gate starts only when nothing runs')
})

test('Away: an idle run waits for an idle PC, not for a free slot', { timeout: 30000 }, async () => {
  const lock = newLock()
  setMode(lock, { away: AWAY })
  writeFileSync(lock, lockText())
  const idle = start(lock, 'idle:job', node(''))
  await until(() => /waiting for an idle PC/.test(idle.err), 'the idle run waiting')
  await new Promise(resolve => setTimeout(resolve, 600))
  assert.equal(runs(idle), false, 'two slots are free, but the PC is not idle')
  rmSync(lock)
  assert.equal((await idle.done).code, 0)
})

test('Away: a run that gives way follows the switch: it keeps its slot while one of three is free, and stops for the waiting gate once Away is off', { timeout: 60000 }, async () => {
  const lock = newLock()
  setMode(lock, { away: AWAY })
  const flag = newFlag()
  const gives = start(lock, 'yield:job', untilFlag(flag), { HEAVY_RUN_SETTLE_MS: '300' })
  await until(() => runs(gives), 'the yield run running')
  // Its lock is slot 1; an ordinary run holds slot 2, and a gate of this copy stands in the line.
  writeFileSync(slotPath(lock, 2), lockText())
  const gate = putTicket(lock, 1000, { first: true })
  await new Promise(resolve => setTimeout(resolve, 1200))
  assert.doesNotMatch(gives.err, /gives way/, 'the third slot is free for the gate')
  setMode(lock)
  await until(() => /gives way to a gate/.test(gives.err), 'the yield run giving way')
  rmSync(gate)
  rmSync(slotPath(lock, 2))
  writeFileSync(flag, '')
  assert.equal((await gives.done).code, 0)
})
