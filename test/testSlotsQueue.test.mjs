// Test-slots (2026-11-30): as many heavy runs go at once as the board's mode file says, but a gate and a measurement are alone (chat 1),
// and Low, or no good mode file, is always one. Every test uses a lock (and so a mode file) of its own in a temporary folder. The
// count for unread tickets is in aheadOfMixes.test.mjs, the setting in testSlots.test.mjs.
import '../src/gitEnv.mjs' // first (F125)
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import test, { after } from 'node:test'
import { fileURLToPath } from 'node:url'

import { modeOf } from '../src/cpuTopology.mjs'
import { namesStep } from '../src/work/stepNames.mjs'
import { HAND_OFF_LABEL, LANES_MARK, LOCK_NAME, MODE_STALE_MS, ORDER_MARK, RUNS_BESIDE_GATE, besideOf, checkoutOf, stepInLabel, workOf, gateWaits, isIdleRun, mayStart, orderEntry, readMode, runOneAtATime, settleRoomOf, slotPath, slotsOf } from '../tools/one-at-a-time.mjs'

const HELPER = fileURLToPath(new URL('../tools/one-at-a-time.mjs', import.meta.url))
const scratch = mkdtempSync(join(tmpdir(), 'heavy-slots-test-'))
const running = new Set()
let counter = 0

after(async () => {
  // A test that failed may leave a command that still waits for its flag: it ends at this file (untilFlag), or this one never would.
  writeFileSync(join(scratch, 'all-end'), '')
  for (const child of running) child.kill()
  await new Promise(resolve => setTimeout(resolve, running.size > 0 ? 500 : 0))
  rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

/** The real copy of before P4's order (6e18ab56): its tickets and locks have no lanes mark, and its lock never says it is a gate's. */
const OLD_COPY = (() => {
  const made = spawnSync('git', ['show', '6e18ab56:tools/one-at-a-time.mjs'], { cwd: fileURLToPath(new URL('..', import.meta.url)), encoding: 'utf8', windowsHide: true, maxBuffer: 16 * 1024 * 1024 })
  if (made.status !== 0) return null
  const file = join(scratch, 'old-one-at-a-time.mjs')
  writeFileSync(file, made.stdout)
  return file
})()
const withOld = { skip: OLD_COPY === null && 'no git history here for the old copy', timeout: 90000 }

function newLock() {
  const folder = join(scratch, `lock-${++counter}`)
  mkdirSync(folder)
  return join(folder, 'heavy.lock')
}
const newFlag = () => join(scratch, `flag-${++counter}`)
const newFolder = () => {
  const folder = join(scratch, `worktree-${++counter}`)
  mkdirSync(folder)
  return folder
}

/** A folder that is a checkout (or a worktree: there .git is a file). */
const newCheckout = () => {
  const folder = newFolder()
  writeFileSync(join(folder, '.git'), 'gitdir: elsewhere')
  return folder
}

/** Writes the mode file of `lock` as the board writes it (its own modeOf; its owner this process, its beat now). */
function setMode(lock, { level = 'full', slots = 1, beat = Date.now() } = {}) {
  const masks = { person: 0x00000Fn, work: 0xFFFFF0n, low: 0xC00000n, threads: { work: 20, low: 2 } }
  writeFileSync(`${lock}.mode.json`, JSON.stringify(modeOf({ level, masks, since: 1, who: 'the board page', slots, owner: { pid: process.pid, port: 4310, project: 'D:\\boards\\x' }, beat })))
}
const modeFile = lock => `${lock}.mode.json`

function envFor(lock, extra = {}) {
  const plain = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('HEAVY_RUN_')))
  return { ...plain, HEAVY_RUN_LOCK: lock, HEAVY_RUN_POLL_MS: '50', HEAVY_RUN_SAY_MS: '100', ...extra }
}
const FIRST = { HEAVY_RUN_FIRST: '1' }

/** Starts a run (of this copy, or of `helper`) in a folder of its own: two runs of one folder never go at once. */
function start(lock, label, command, extra = {}, { helper = HELPER, cwd = newFolder() } = {}) {
  const child = spawn(process.execPath, [helper, label, '--', ...command], { env: envFor(lock, extra), cwd, stdio: ['ignore', 'pipe', 'pipe'] })
  running.add(child)
  const run = { child, err: '' }
  child.stderr.on('data', data => (run.err += data))
  run.done = new Promise(resolve => child.on('close', code => {
    running.delete(child)
    resolve(code)
  }))
  return run
}

async function until(check, what, ms = 30000) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (check()) return
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  assert.fail(`timed out waiting for ${what}`)
}

const node = code => ['node', '-e', code]
/** A command that runs until `flag` is there, or until this file ends. */
const untilFlag = flag => [...node("const f = process.argv[1]; (function look() { if ([f, process.argv[2]].some(one => require('fs').existsSync(one))) return; setTimeout(look, 20) })()"), flag, join(scratch, 'all-end')]
const raise = flag => writeFileSync(flag, '')
const runs = one => / runs now /.test(one.err)
const waitLines = one => one.err.split('waiting for').length - 1
/** The run is started and looked several more times, each time still waiting (its own lines say so, so no clock is raced). */
async function staysWaiting(one, what) {
  const before = waitLines(one)
  await until(() => runs(one) || waitLines(one) >= before + 4, `${what}: more looks`)
  assert.equal(runs(one), false, what)
}

/** Three runs that hold the three slots until their flag. */
async function threeRuns(lock) {
  const all = []
  for (const n of [1, 2, 3]) {
    const flag = newFlag()
    const run = start(lock, `run-${n}`, untilFlag(flag))
    await until(() => runs(run), `run ${n} beside the others`)
    all.push({ ...run, flag, end: async () => { raise(flag); assert.equal(await run.done, 0) } })
  }
  for (const n of [1, 2, 3]) assert.equal(JSON.parse(readFileSync(slotPath(lock, n), 'utf8')).taking, undefined, `slot ${n} is held, and its run has decided`)
  return all
}

const lockText = (over = {}) => JSON.stringify({ pid: process.pid, label: 'someone', cwd: 'C:/elsewhere', startedAt: new Date().toISOString(), lanes: LANES_MARK, ...over })
/** A queue ticket of this process that came `ago` ms ago, as this copy writes it unless `more` says otherwise. */
function putTicket(lock, ago, more = {}) {
  mkdirSync(`${lock}.queue`, { recursive: true })
  const at = Date.now() - ago
  const file = join(`${lock}.queue`, `${String(at).padStart(15, '0')}-${String(process.pid).padStart(8, '0')}.json`)
  writeFileSync(file, JSON.stringify({ pid: process.pid, label: 'x', cwd: 'C:/x', startedAt: new Date(at).toISOString(), order: ORDER_MARK, lanes: LANES_MARK, beat: new Date().toISOString(), ...more }))
  return file
}

test('slotsOf gives the number of the file the board writes in Full; Low, and every file there is no going by, is one', () => {
  const lock = newLock()
  const slots = (seams = {}) => slotsOf({ HEAVY_RUN_LOCK: lock }, seams)
  assert.equal(slots(), 1, 'no mode file')
  for (const number of [1, 2, 3]) {
    setMode(lock, { slots: number })
    assert.equal(slots(), number)
    assert.deepEqual(readMode({ HEAVY_RUN_LOCK: lock }), { level: 'full', mask: 0xFFFFF0n, cores: 20, slots: { full: number } })
    setMode(lock, { level: 'low', slots: number })
    assert.equal(slots(), 1, `Low is one, whatever is set (${number})`)
    setMode(lock, { slots: number, beat: Date.now() - MODE_STALE_MS - 1000 })
    assert.equal(slots(), 1, 'an old beat')
  }
  setMode(lock, { slots: 3 })
  assert.equal(slots({ alive: () => false }), 1, 'its board is gone')
  for (const wrong of [0, -1, 1.5, '2']) {
    setMode(lock, { slots: wrong })
    assert.equal(slots(), 1, `no right number: ${JSON.stringify(wrong)}`)
  }
  setMode(lock, { slots: null })
  assert.equal(slots(), 1, 'a board of before gives no number')
  for (const text of ['{broken', '', '{"level":"full","slots":{"full":3}}', 'null']) {
    writeFileSync(modeFile(lock), text)
    assert.equal(slots(), 1, `a file that cannot be read, or without its cores: ${text}`)
  }
})

test('HEAVY_RUN_SLOTS counts only on a lock of a test\'s own, never on this PC\'s real one, by default or written out', () => {
  const lock = newLock()
  assert.equal(slotsOf({ HEAVY_RUN_LOCK: lock, HEAVY_RUN_SLOTS: '2' }), 2)
  for (const wrong of ['0', 'x', '']) assert.equal(slotsOf({ HEAVY_RUN_LOCK: lock, HEAVY_RUN_SLOTS: wrong }), 1, wrong)
  // The real lock: only what its mode file says, as without the variable (whatever this PC has now).
  const real = join(tmpdir(), LOCK_NAME)
  const gone = { alive: () => false }
  for (const env of [{}, { HEAVY_RUN_LOCK: real }, { HEAVY_RUN_LOCK: real.toUpperCase() }, { HEAVY_RUN_LOCK: join(tmpdir(), 'x', '..', LOCK_NAME) }]) {
    assert.equal(slotsOf({ ...env, HEAVY_RUN_SLOTS: '3' }, gone), 1, JSON.stringify(env))
  }
})

test('B1772: raising RUNS_BESIDE_GATE above 0 needs the settle step of a run that gave way to go by gateWaits first', () => {
  const source = readFileSync(new URL('../tools/one-at-a-time.mjs', import.meta.url), 'utf8')
  const settleStep = source.split('\n').filter((line) => /if \(settles && gate\w+\(file, slots\)\) gateSeenAt/.test(line))
  assert.equal(settleStep.length, 1, 'the settle step of takeTurn is found')
  assert.ok(RUNS_BESIDE_GATE === 0 || settleStep[0].includes('gateWaits('), 'a gate with room beside it: settle only while a gate waits for a slot (DESIGN.md, "This run must be alone")')
})

test('the one check "this run must be alone": a gate, a measurement, an old copy\'s run and a lock that cannot be read; never the big suite, the slow tier, a draw or trial job', () => {
  const beside = (label, more = {}) => besideOf({ label, lanes: LANES_MARK, ...more })
  assert.equal(RUNS_BESIDE_GATE, 0)
  assert.equal(beside('test', { first: true }), RUNS_BESIDE_GATE)
  assert.equal(beside(HAND_OFF_LABEL, { first: true }), RUNS_BESIDE_GATE)
  for (const label of ['perf-battle', 'b1517-measure', 'B12-measure2']) {
    assert.equal(beside(label), 0, label)
    assert.equal(isIdleRun(label, {}), true, `${label} waits for an idle PC too`)
  }
  for (const label of ['measure-light-20-1', 'yield:measure-light-16-1', 'Measure x']) {
    assert.equal(beside(label), 0, label)
    assert.equal(isIdleRun(label, {}), false, `${label} waits in the queue`)
  }
  // The core review (2026-11-30): also under the prefixes roles/worker.md gives a worker's measures.
  for (const label of ['yield:b1629-measure1', 'yield:b1629-measure', 'YIELD:B1629-measure2', 'yield:perf-x', 'idle:perf-x', 'idle:measure-light', 'idle:b12-measure', 'yield:idle:measure']) assert.equal(beside(label), 0, label)
  for (const label of ['idle:big-suite', 'yield:big-suite', 'yield:b1629-mutant1', 'yield:b12-measured', 'idle:my-perf-x', 'slow-tier', 'b12-draw', 'b12-trial2', 'test', 'check', 'yield:mutants', 'b12-measured', 'remeasure', 'yield:my-measure']) assert.equal(beside(label), Infinity, label)
  assert.equal(besideOf({ label: 'check', order: ORDER_MARK }), 0, 'an old copy\'s')
  assert.equal(besideOf({ label: 'check', order: ORDER_MARK, lanes: 1 }), 0, 'the first version of these rules (away-slots) counts as an old copy')
  assert.equal(besideOf(null), 0, 'a lock that cannot be read')
})

test('mayStart: fewer tickets ahead than there is room; the run itself, a holder or a ticket ahead that must be alone makes the room that of one slot; a ticket behind changes nothing', () => {
  const entry = (ms, info) => orderEntry(`${String(ms).padStart(15, '0')}-00000001.json`, { order: ORDER_MARK, lanes: LANES_MARK, label: 'check', ...info })
  const me = entry(5_000_000, {})
  const gate = { first: true, lanes: LANES_MARK }
  const run = { label: 'check', lanes: LANES_MARK }
  const may = (others, { slots = 3, ...more } = {}) => mayStart([me, ...others], me.name, false, { slots, ...more })
  assert.deepEqual([0, 1, 2, 3].map(n => may([], { holders: Array(n).fill(run) })), [true, true, true, false], 'beside 0, 1 and 2, not 3')
  assert.deepEqual([1, 2, 3].map(slots => may([entry(4_000_000, {})], { slots })), [false, true, true], 'one ticket ahead')
  assert.equal(may([entry(4_000_000, {})], { holders: [run] }), true)
  assert.equal(may([entry(4_000_000, {})], { holders: [run, run] }), false)
  assert.deepEqual([may([], { own: 0 }), may([], { own: 0, holders: [run] })], [true, false], 'a run that must be alone')
  assert.equal(may([], { holders: [gate] }), false, 'a gate holds a slot')
  assert.equal(may([], { holders: [{ label: 'check' }] }), false, 'an old copy holds one')
  assert.equal(may([entry(4_000_000, { lanes: undefined })]), false, 'an old copy\'s ticket ahead')
  assert.equal(may([entry(6_000_000, { lanes: undefined })], { holders: [run] }), true, 'one behind')
  assert.equal(may([entry(5_000_000 + 29 * 60_000, gate)]), false, 'a gate inside its 30-minute lead')
  assert.equal(may([entry(5_000_000 + 31 * 60_000, gate)], { holders: [run] }), true, 'a gate beyond it is behind')
})

test('the real case: with three slots three runs go at once and a fourth waits; a number set higher reaches a run that waits already', { timeout: 60000 }, async () => {
  const lock = newLock()
  setMode(lock)
  const flag = newFlag()
  const first = start(lock, 'first', untilFlag(flag))
  await until(() => runs(first), 'the first running')
  const second = start(lock, 'second', node(''))
  await staysWaiting(second, 'one slot')
  setMode(lock, { slots: 3 })
  assert.equal(await second.done, 0)
  assert.equal(first.child.exitCode, null, 'the first still runs')
  raise(flag)
  await first.done
  const three = await threeRuns(lock)
  const fourth = start(lock, 'run-4', node(''))
  await staysWaiting(fourth, 'all three slots are held')
  await three[1].end()
  assert.equal(await fourth.done, 0)
  await three[0].end()
  await three[2].end()
  assert.deepEqual([1, 2, 3].filter(n => existsSync(slotPath(lock, n))), [])
})

test('case 1: a gate that comes while three run starts only when nothing runs, and nothing starts beside it; meanwhile the rest waits, so the slots drain', { timeout: 90000 }, async () => {
  const lock = newLock()
  setMode(lock, { slots: 3 })
  const three = await threeRuns(lock)
  const gateFlag = newFlag()
  const gate = start(lock, 'test', untilFlag(gateFlag), FIRST)
  await until(() => waitLines(gate) > 0, 'the gate waiting')
  const late = start(lock, 'late', node(''))
  await until(() => waitLines(late) > 0, 'the late run waiting')
  await three[0].end()
  await staysWaiting(late, 'a slot is free, but a gate waits before it')
  await three[1].end()
  await staysWaiting(gate, 'one run still goes: no gate beside it')
  await three[2].end()
  await until(() => runs(gate), 'the gate running')
  await staysWaiting(late, 'nothing starts beside a gate')
  assert.deepEqual([1, 2, 3].filter(n => existsSync(slotPath(lock, n))), [1])
  raise(gateFlag)
  assert.equal(await gate.done, 0)
  assert.equal(await late.done, 0)
})

test('case 1, the holder alone: a run with no ticket ahead of it never starts beside a gate that holds a slot', { timeout: 30000 }, async () => {
  const lock = newLock()
  setMode(lock, { slots: 3 })
  writeFileSync(slotPath(lock, 1), lockText({ label: 'test', first: true }))
  const run = start(lock, 'check', node(''))
  await staysWaiting(run, 'a gate holds slot 1')
  rmSync(slotPath(lock, 1))
  assert.equal(await run.done, 0)
})

test('case 2: a run 31 minutes older than a waiting gate starts beside the run at work, before the gate; one 29 minutes older waits', { timeout: 60000 }, async () => {
  const lock = newLock()
  setMode(lock, { slots: 3 })
  const flag = newFlag()
  const work = start(lock, 'work', untilFlag(flag))
  await until(() => runs(work), 'a run at work')
  const gateCame = Date.now()
  const gate = start(lock, 'test', node(''), { ...FIRST, HEAVY_RUN_CAME_AT: String(gateCame) })
  await until(() => waitLines(gate) > 0, 'the gate waiting')
  const younger = start(lock, 'younger', node(''), { HEAVY_RUN_CAME_AT: String(gateCame - 29 * 60_000) })
  await staysWaiting(younger, 'the gate goes before it')
  const older = start(lock, 'older', node(''), { HEAVY_RUN_CAME_AT: String(gateCame - 31 * 60_000) })
  assert.equal(await older.done, 0)
  assert.equal(runs(gate), false, 'the gate still waits for the run at work')
  raise(flag)
  assert.deepEqual(await Promise.all([work.done, gate.done, younger.done]), [0, 0, 0])
})

test('case 3: in the gap between a gate and its rerun alone, where the hand-off holder\'s ticket is all there is, nothing starts (no idle run either); the rerun does, alone', { timeout: 60000 }, async () => {
  const lock = newLock()
  setMode(lock, { slots: 3 })
  const came = Date.now()
  const stop = newFlag()
  const holder = spawn(process.execPath, [HELPER, '--hold-place', String(came + 1), '--until', stop], { env: envFor(lock), stdio: 'ignore' })
  running.add(holder)
  const held = new Promise(resolve => holder.on('close', () => { running.delete(holder); resolve() }))
  await until(() => existsSync(`${lock}.queue`) && readdirSync(`${lock}.queue`).length === 1, 'the hand-off holder\'s ticket')
  const late = start(lock, 'late', node(''))
  await staysWaiting(late, 'no run holds a slot, but the landing keeps its place')
  const idle = start(lock, 'slow-tier', node(''))
  await staysWaiting(idle, 'nor an idle run')
  const flag = newFlag()
  const rerun = start(lock, 'rerun', untilFlag(flag), { ...FIRST, HEAVY_RUN_CAME_AT: String(came) })
  await until(() => runs(rerun), 'the rerun going before the holder\'s place')
  await staysWaiting(late, 'nothing beside the rerun')
  raise(flag)
  assert.equal(await rerun.done, 0)
  await staysWaiting(late, 'the gap after it')
  raise(stop)
  await held
  assert.deepEqual(await Promise.all([late.done, idle.done]), [0, 0])
})

for (const [what, change] of [
  ['set back to one', lock => setMode(lock)],
  ['Low, with three still set', lock => setMode(lock, { level: 'low', slots: 3 })],
  ['an old mode file', lock => setMode(lock, { slots: 3, beat: Date.now() - MODE_STALE_MS - 1000 })],
  ['a missing mode file', lock => rmSync(modeFile(lock))],
  ['a mode file that cannot be read', lock => writeFileSync(modeFile(lock), '{broken')],
]) {
  test(`case 4: ${what} while three run and a gate waits: the three go on, the gate starts after the last, then one run at a time`, { timeout: 90000 }, async () => {
    const lock = newLock()
    setMode(lock, { slots: 3 })
    const three = await threeRuns(lock)
    const gate = start(lock, 'test', node(''), FIRST)
    await until(() => waitLines(gate) > 0, 'the gate waiting')
    change(lock)
    await staysWaiting(gate, 'the three still run')
    assert.deepEqual(three.map(one => one.child.exitCode), [null, null, null])
    await three[0].end()
    await three[1].end()
    await staysWaiting(gate, 'slots 1 and 2 are free, slot 3 is held')
    const flag = newFlag()
    const next = start(lock, 'next', untilFlag(flag))
    await staysWaiting(next, 'the gate goes first')
    await three[2].end()
    assert.equal(await gate.done, 0)
    await until(() => runs(next), 'the next run')
    const last = start(lock, 'last', node(''))
    await staysWaiting(last, 'one at a time again')
    raise(flag)
    assert.deepEqual(await Promise.all([next.done, last.done]), [0, 0])
  })
}

for (const [what, change] of [
  ['set back to one', lock => setMode(lock)],
  ['a missing mode file', lock => rmSync(modeFile(lock))],
  ['an old mode file (its own time, without a beat)', lock => {
    const { beat: _beat, pid: _pid, ...unbeaten } = JSON.parse(readFileSync(modeFile(lock), 'utf8'))
    writeFileSync(modeFile(lock), JSON.stringify(unbeaten))
    const then = (Date.now() - MODE_STALE_MS - 60_000) / 1000
    utimesSync(modeFile(lock), then, then)
  }],
]) {
  test(`with no gate in the line, ${what} is one slot, also while another run still runs: a run waits until none holds a slot`, { timeout: 60000 }, async () => {
    const lock = newLock()
    setMode(lock, { slots: 3 })
    const three = await threeRuns(lock)
    change(lock)
    const next = start(lock, 'next', node(''))
    await three[0].end()
    await three[1].end()
    await staysWaiting(next, 'slot 1 is free, but slot 3 is held')
    await three[2].end()
    assert.equal(await next.done, 0)
  })
}

test('set from three to two with three going: nothing starts until fewer than two run', { timeout: 60000 }, async () => {
  const lock = newLock()
  setMode(lock, { slots: 3 })
  const three = await threeRuns(lock)
  setMode(lock, { slots: 2 })
  const flag = newFlag()
  const next = start(lock, 'next', untilFlag(flag))
  await staysWaiting(next, 'three run')
  await three[0].end()
  await staysWaiting(next, 'two still run, and two is the number')
  await three[1].end()
  await until(() => runs(next), 'the next one beside the last of the three')
  assert.equal(three[2].child.exitCode, null)
  raise(flag)
  await next.done
  await three[2].end()
})

test('case 5, the real old copy: an old run behind three new ones sees slots 2 and 3 and waits for them; new runs behind it let the slots drain, so it gets its turn, alone', withOld, async () => {
  const lock = newLock()
  setMode(lock, { slots: 3 })
  const three = await threeRuns(lock)
  const oldFlag = newFlag()
  const old = start(lock, 'old-check', untilFlag(oldFlag), {}, { helper: OLD_COPY })
  await until(() => waitLines(old) > 0, 'the old copy waiting')
  const late = start(lock, 'late', node(''))
  await until(() => waitLines(late) > 0, 'a new run behind it')
  await three[0].end()
  const seenFrom = old.err.length
  await until(() => /waiting for run-2 in .*; run-3 in /.test(old.err.slice(seenFrom)), 'the old copy naming the runs in slots 2 and 3 while slot 1 is free')
  assert.equal(existsSync(slotPath(lock, 1)), false)
  await staysWaiting(late, 'two slots are not full, but an old copy waits before it')
  await three[1].end()
  await staysWaiting(old, 'slot 3 alone holds the old copy back')
  await three[2].end()
  await until(() => runs(old), 'the old copy\'s turn')
  await staysWaiting(late, 'an old copy\'s lock may be a gate\'s: nothing beside it')
  raise(oldFlag)
  assert.deepEqual(await Promise.all([old.done, late.done]), [0, 0])
})

test('case 5, the real old copy: an old gate with new runs waiting goes first and alone, though its lock never says it is a gate', withOld, async () => {
  const lock = newLock()
  setMode(lock, { slots: 3 })
  const flag = newFlag()
  const work = start(lock, 'work', untilFlag(flag))
  await until(() => runs(work), 'a new run at work')
  const gateFlag = newFlag()
  const gate = start(lock, 'test', untilFlag(gateFlag), FIRST, { helper: OLD_COPY })
  await until(() => waitLines(gate) > 0, 'the old gate waiting')
  const late = start(lock, 'late', node(''))
  await staysWaiting(late, 'an old gate waits before it, though two slots are free')
  raise(flag)
  assert.equal(await work.done, 0)
  await until(() => runs(gate), 'the old gate running')
  const held = JSON.parse(readFileSync(lock, 'utf8'))
  assert.deepEqual([held.first, held.lanes], [undefined, undefined], 'its lock says neither')
  await staysWaiting(late, 'nothing beside the old gate')
  raise(gateFlag)
  assert.deepEqual(await Promise.all([gate.done, late.done]), [0, 0])
})

test('case 5: a new gate waits for an old copy\'s run, and an old copy waits for a new gate', withOld, async () => {
  const lock = newLock()
  setMode(lock, { slots: 3 })
  const [oldFlag, gateFlag] = [newFlag(), newFlag()]
  const old = start(lock, 'old-check', untilFlag(oldFlag), {}, { helper: OLD_COPY })
  await until(() => runs(old), 'the old run at work')
  const gate = start(lock, 'test', untilFlag(gateFlag), FIRST)
  await staysWaiting(gate, 'an old run goes')
  raise(oldFlag)
  assert.equal(await old.done, 0)
  await until(() => runs(gate), 'the new gate running')
  const old2 = start(lock, 'old-check-2', node(''), {}, { helper: OLD_COPY })
  await staysWaiting(old2, 'a new gate runs')
  raise(gateFlag)
  assert.deepEqual(await Promise.all([gate.done, old2.done]), [0, 0])
})

test('case 6, the 18:54 deadlock with three slots: a settling run, an old copy that came after the give-way and a gate ranked behind it all go, with two other runs at work', withOld, async () => {
  const lock = newLock()
  setMode(lock, { slots: 3 })
  const order = newFlag()
  const marks = newFlag()
  const note = name => node(`require('fs').appendFileSync(${JSON.stringify(order)}, '${name}\\n')`)
  const gave = start(lock, 'yield:f88-carry', node(`const fs = require('fs'); fs.appendFileSync(${JSON.stringify(marks)}, 'x'); const n = fs.readFileSync(${JSON.stringify(marks)}, 'utf8').length; if (n > 1) fs.appendFileSync(${JSON.stringify(order)}, 'yield\\n'); setTimeout(() => process.exit(0), n <= 1 ? 60000 : 100)`), { HEAVY_RUN_SETTLE_MS: '300' })
  await until(() => existsSync(marks), 'the yield run at work')
  const flags = [newFlag(), newFlag()]
  const work = flags.map((flag, at) => start(lock, `work-${at}`, untilFlag(flag)))
  await until(() => work.every(runs), 'two runs beside it: three slots held')
  const gateFlag = newFlag()
  const gate1 = start(lock, 'test', untilFlag(gateFlag), FIRST)
  await until(() => /gives way to a gate/.test(gave.err), 'the give-way')
  await until(() => existsSync(settleRoomOf(lock)) && readdirSync(settleRoomOf(lock)).length === 1, 'its ticket in the settle room')
  const old = start(lock, 'b1568-m1', note('old'), {}, { helper: OLD_COPY })
  await until(() => waitLines(old) > 0, 'the old copy waiting')
  const gate2 = start(lock, 'test', note('gate2'), { ...FIRST, HEAVY_RUN_CAME_AT: String(Date.now() + 31 * 60_000) })
  await until(() => waitLines(gate2) > 0, 'the second gate waiting')
  flags.forEach(raise)
  await until(() => runs(gate1), 'the first gate running, alone')
  raise(gateFlag)
  assert.deepEqual(await Promise.all([gate1, old, gate2, gave, ...work].map(one => one.done)), [0, 0, 0, 0, 0, 0])
  assert.deepEqual(readFileSync(order, 'utf8').trim().split('\n'), ['old', 'gate2', 'yield'])
})

test('gateWaits: every run beside a waiting gate counts, also beyond the limit, and also when an old copy\'s ticket goes before the gate (both reviews)', () => {
  const lock = newLock()
  putTicket(lock, 1000, { first: true })
  assert.equal(gateWaits(lock, 3), false, 'nothing is held')
  writeFileSync(slotPath(lock, 3), lockText())
  assert.equal(gateWaits(lock, 3), true, 'two slots are free, but the gate is alone')
  assert.equal(gateWaits(lock, 2), true)
  assert.equal(gateWaits(lock, 1), true, 'a slot beyond the limit')
  putTicket(lock, 35 * 60_000, { lanes: undefined })
  assert.equal(gateWaits(lock, 3), true, 'the old ticket goes first, and both wait for the run')
})

test('the give-way: a yield run beside others stops for a waiting gate though a slot is free', { timeout: 60000 }, async () => {
  const lock = newLock()
  setMode(lock, { slots: 3 })
  const flag = newFlag()
  const gives = start(lock, 'yield:job', untilFlag(flag), { HEAVY_RUN_SETTLE_MS: '300' })
  await until(() => runs(gives), 'the yield run running')
  const gate = start(lock, 'test', node(''), FIRST)
  assert.equal(await gate.done, 0)
  assert.match(gives.err, /gives way to a gate/)
  raise(flag)
  assert.equal(await gives.done, 0)
})

test('a measurement waits for an idle PC and nothing starts beside it; an ordinary run starts beside the big suite', { timeout: 90000 }, async () => {
  const lock = newLock()
  setMode(lock, { slots: 3 })
  const [workFlag, perfFlag, bigFlag] = [newFlag(), newFlag(), newFlag()]
  const work = start(lock, 'work', untilFlag(workFlag))
  await until(() => runs(work), 'a run at work')
  const perf = start(lock, 'perf-battle', untilFlag(perfFlag))
  await staysWaiting(perf, 'two slots are free, but the PC is not idle')
  raise(workFlag)
  await work.done
  await until(() => runs(perf), 'the measurement running')
  const late = start(lock, 'late', node(''))
  await staysWaiting(late, 'nothing beside a measurement')
  raise(perfFlag)
  assert.deepEqual(await Promise.all([perf.done, late.done]), [0, 0])
  const big = start(lock, 'idle:big-suite', untilFlag(bigFlag))
  await until(() => runs(big), 'the big suite running')
  assert.equal(await start(lock, 'beside', node('')).done, 0)
  assert.equal(big.child.exitCode, null)
  raise(bigFlag)
  assert.equal(await big.done, 0)
})

test('an idle run that need not be alone (the slow tier) still waits until nothing runs, with two slots free', { timeout: 60000 }, async () => {
  const lock = newLock()
  setMode(lock, { slots: 3 })
  const flag = newFlag()
  const work = start(lock, 'work', untilFlag(flag))
  await until(() => runs(work), 'a run at work')
  const idle = start(lock, 'slow-tier', node(''))
  await staysWaiting(idle, 'the PC is not idle')
  raise(flag)
  assert.deepEqual(await Promise.all([work.done, idle.done]), [0, 0])
})

test('a run that just took its slot counts once, though its ticket is still there for a moment; a ticket that is another run\'s counts beside the lock', { timeout: 30000 }, async () => {
  const lock = newLock()
  setMode(lock, { slots: 2 })
  const ticket = putTicket(lock, 5000)
  // Its own lock names that ticket: one run holds a slot, so there is room for one more.
  writeFileSync(slotPath(lock, 1), lockText({ ticket: ticket.slice(-'000000000000000-00000000.json'.length) }))
  assert.equal(await start(lock, 'beside', node('')).done, 0)
  // Without the name it is another run's: one holds a slot and one is ahead.
  writeFileSync(slotPath(lock, 1), lockText())
  const next = start(lock, 'next', node(''))
  await staysWaiting(next, 'one slot is held, and the other is for the ticket ahead')
  rmSync(ticket)
  assert.equal(await next.done, 0)
})

test('a run\'s lock names its ticket, so others can tell', { timeout: 30000 }, async () => {
  const lock = newLock()
  const came = Date.now() - 1000
  const flag = newFlag()
  const run = start(lock, 'check', untilFlag(flag), { HEAVY_RUN_CAME_AT: String(came) })
  await until(() => runs(run), 'the run at work')
  assert.equal(JSON.parse(readFileSync(slotPath(lock, 1), 'utf8')).ticket, `${String(came).padStart(15, '0')}-${String(run.child.pid).padStart(8, '0')}.json`)
  raise(flag)
  assert.equal(await run.done, 0)
})

test('two runs of one checkout never go at once, also from folders in it and with other labels; a run elsewhere does', { timeout: 60000 }, async () => {
  const lock = newLock()
  setMode(lock, { slots: 3 })
  const checkout = newCheckout()
  const inside = join(checkout, 'a', 'b')
  mkdirSync(inside, { recursive: true })
  const flag = newFlag()
  const one = start(lock, 'one', untilFlag(flag), {}, { cwd: checkout })
  await until(() => runs(one), 'the first run of the checkout')
  const same = start(lock, 'same', node(''), {}, { cwd: inside })
  await staysWaiting(same, 'its checkout has a run at work')
  assert.equal(await start(lock, 'one', node('')).done, 0, 'a run elsewhere, with one ticket ahead')
  assert.equal(one.child.exitCode, null, 'beside the one at work')
  raise(flag)
  assert.deepEqual(await Promise.all([one.done, same.done]), [0, 0])
})

test('in a folder that is no checkout (the project folder) two runs of the same work, by the first part of their labels, never go at once; other work goes beside it, and so does the same label in another folder', { timeout: 60000 }, async () => {
  const lock = newLock()
  setMode(lock, { slots: 3 })
  const plain = newFolder()
  const flag = newFlag()
  const one = start(lock, 'yield:b1629-mutants2', untilFlag(flag), {}, { cwd: plain })
  await until(() => runs(one), 'the first run of b1629')
  assert.equal(await start(lock, 'yield:ticket-side', node(''), {}, { cwd: plain }).done, 0, 'other work')
  assert.equal(await start(lock, 'b1629-related', node('')).done, 0, 'the same label elsewhere')
  assert.equal(await start(lock, 'check-b1700', node(''), {}, { cwd: plain }).done, 0, 'the check of another step')
  const same = start(lock, 'check-b1629', node(''), {}, { cwd: plain })
  await staysWaiting(same, 'its work has a run going')
  assert.equal(one.child.exitCode, null)
  raise(flag)
  assert.deepEqual(await Promise.all([one.done, same.done]), [0, 0])
})

test('what a run works on: its checkout, whatever its label; elsewhere its folder and the step its label names, or else the first part of its label, without yield: and idle:', () => {
  const checkout = newCheckout()
  assert.equal(workOf({ cwd: checkout, label: 'b1-mutants' }), checkoutOf(checkout))
  assert.equal(workOf({ cwd: join(checkout, 'in'), label: 'yield:b2' }), checkoutOf(checkout))
  const plain = newFolder()
  const of = label => workOf({ cwd: plain, label })
  for (const label of ['b1629', 'yield:b1629-mutants2', 'idle:b1629-measure', 'B1629-x', 'yield:idle:b1629', 'Yield:b1629-a-b', 'check-b1629', 'CHECK-B1629', 'b1629-r2', 'yield:ticket-b1629-x', 'check b1629', 'b1629b']) assert.equal(of(label), of('b1629-related'), label)
  for (const label of ['b162-related', 'b16290', 'check-b1700', 'check-b16290', 'check-xb1629', 'check', '', undefined]) assert.notEqual(of(label), of('b1629-related'), String(label))
  assert.notEqual(of('check-b1700'), of('check-b1701'), 'the checks of two steps')
  assert.equal(of('yield:ticket-side'), of('idle:Ticket-mutants'), 'no step: the first part')
  assert.notEqual(of('yield:ticket-side'), of('yield:testslots-side'))
  assert.notEqual(workOf({ cwd: newFolder(), label: 'b1629' }), of('b1629'))
  assert.equal(workOf({ cwd: `${plain}${sep}`, label: 'b1629' }), of('b1629'), 'a trailing slash')
  if (process.platform === 'win32') assert.equal(workOf({ cwd: plain.toUpperCase().replaceAll('\\', '/'), label: 'b1629' }), of('b1629'), 'written differently')
  for (const none of [{}, undefined, { cwd: '', label: 'x' }, { cwd: null, label: 'x' }]) assert.equal(workOf(none), null)
})

test('the step in a label: this tool (one file, copied alone) and the board\'s own rule (namesStep) agree', () => {
  const ids = ['b1', 'b16', 'b162', 'b1629', 'b16290', 'b1700', 'b1701']
  const labels = ['b1629', 'check-b1629', 'yield:b1629-mutant1', 'b1629-r2', 'B1629', 'b1629b', 'xb1629', 'check-xb1629', '1b1629', 'b16290-x', 'b1-x', 'yield:b16', 'a_b162', 'a.b1700.c', 'b-1629', 'check', 'b', 'yield:ticket-side', 'idle:big-suite', '', 'check b1701']
  for (const label of labels) assert.deepEqual(stepInLabel(label), ids.find(id => namesStep(label, id)) ?? null, label)
  assert.equal(stepInLabel('b1700-against-b1629'), 'b1700', 'two steps: the first')
  assert.equal(stepInLabel(undefined), null)
})

test('with two slots two runs go at once and a third waits; a gate runs alone; set back to one, nothing starts until no run holds a slot', { timeout: 60000 }, async () => {
  const lock = newLock()
  setMode(lock, { slots: 2 })
  const [a, b, gateFlag] = [newFlag(), newFlag(), newFlag()]
  const first = start(lock, 'first', untilFlag(a))
  await until(() => runs(first), 'the first run')
  const second = start(lock, 'second', untilFlag(b))
  await until(() => runs(second), 'the second beside it')
  const third = start(lock, 'third', node(''))
  await staysWaiting(third, 'two slots are held')
  setMode(lock)
  raise(a)
  await first.done
  await staysWaiting(third, 'set back to one: the second still runs')
  raise(b)
  assert.deepEqual(await Promise.all([second.done, third.done]), [0, 0])
  setMode(lock, { slots: 2 })
  const gate = start(lock, 'test', untilFlag(gateFlag), FIRST)
  await until(() => runs(gate), 'the gate')
  const beside = start(lock, 'beside', node(''))
  await staysWaiting(beside, 'nothing beside a gate, also in Full')
  raise(gateFlag)
  assert.deepEqual(await Promise.all([gate.done, beside.done]), [0, 0])
})

/** A run in this process whose `atTake` makes `lockOf` in slot 2 once, between its look and its own lock. */
async function raced(label, env, other) {
  const lock = newLock()
  setMode(lock, { slots: 3 })
  const cwd = newCheckout()
  const said = []
  let once = false
  const done = runOneAtATime({
    label, command: node(''), cwd, env: envFor(lock, env), signals: new EventEmitter(), say: line => said.push(line), fence: async () => ({ fenced: false, why: 'a test' }),
    atTake: when => {
      if (once || when !== 'before') return
      once = true
      writeFileSync(slotPath(lock, 2), lockText({ cwd: 'C:/elsewhere', ...other(cwd) }))
    },
  })
  const ran = () => said.some(line => / runs now /.test(line))
  await until(() => ran() || said.some(line => /waiting for/.test(line)), 'the run going or waiting')
  const beside = ran()
  const left = existsSync(slotPath(lock, 1))
  rmSync(slotPath(lock, 2))
  assert.equal(await done, 0)
  return { beside, left }
}

test('two runs that take a slot at the same moment: the one that sees the other gives its slot back when one of them must be alone, or both are of one checkout', { timeout: 60000 }, async () => {
  assert.deepEqual(await raced('test', FIRST, () => ({})), { beside: false, left: false }, 'a gate, and an ordinary run that took slot 2')
  assert.deepEqual(await raced('check', {}, () => ({ label: 'test', first: true })), { beside: false, left: false }, 'an ordinary run, and a gate')
  assert.deepEqual(await raced('check', {}, () => ({ lanes: undefined })), { beside: false, left: false }, 'an ordinary run, and an old copy\'s')
  assert.deepEqual(await raced('slow-tier', {}, () => ({})), { beside: false, left: false }, 'an idle run, and an ordinary one')
  assert.deepEqual(await raced('check', {}, cwd => ({ cwd })), { beside: false, left: false }, 'two of one checkout')
  assert.equal((await raced('check', {}, () => ({}))).beside, true, 'two ordinary runs go on')
})

test('a run that takes a slot waits for a run behind it that still decides, and keeps its slot once that one is gone; one that never decides costs only the take wait', { timeout: 30000 }, async () => {
  for (const goes of [true, false]) {
    const lock = newLock()
    setMode(lock, { slots: 3 })
    const said = []
    const ran = () => said.some(line => / runs now /.test(line))
    let takes = 0
    const done = runOneAtATime({
      label: 'test', command: node(''), cwd: newFolder(), env: envFor(lock, { ...FIRST, HEAVY_RUN_TAKE_MS: goes ? '20000' : '300' }), signals: new EventEmitter(), say: line => said.push(line), fence: async () => ({ fenced: false, why: 'a test' }),
      atTake: when => {
        if (when !== 'after') return
        takes += 1
        if (takes === 1) writeFileSync(slotPath(lock, 2), lockText({ taking: '000009999999999-00000001.json' }))
      },
    })
    await until(() => takes === 1, 'the slot made')
    if (goes) {
      await new Promise(resolve => setTimeout(resolve, 300))
      assert.equal(ran(), false, 'it waits for the other to decide')
      assert.ok(existsSync(slotPath(lock, 1)), 'and keeps its slot')
    } else {
      await until(() => !existsSync(slotPath(lock, 1)), 'the slot given back after the take wait', 5000)
      const lines = said.length
      await until(() => said.length >= lines + 8, 'more looks')
      assert.equal(takes, 1, 'no second try while that very lock still decides')
      assert.equal(ran(), false)
    }
    rmSync(slotPath(lock, 2))
    assert.equal(await done, 0)
    assert.equal(takes, goes ? 1 : 2, goes ? 'it never gave its slot back' : 'one more try, once the lock is gone')
  }
})

/**
 * A process that runs this copy's runOneAtATime and stops at the barriers `stops` names of its first take: 'before' its lock is
 * made, 'after' it is, and between its last look and its decision ('decide'); with `hangs` its event loop stands still there, as in a
 * paused process. At each it writes `<name>.<barrier>` and waits for `<name>.<barrier>.go`. It notes every lock it makes
 * ('take'), and its command notes its start and its end.
 */
const RACER = join(scratch, 'racer.mjs')
writeFileSync(RACER, `
import { appendFileSync, existsSync, writeFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { runOneAtATime } from ${JSON.stringify(new URL('../tools/one-at-a-time.mjs', import.meta.url).href)}
const [dir, name, label, stops, hangs] = process.argv.slice(2)
const note = what => appendFileSync(dir + '/notes.txt', name + ' ' + what + '\\n')
const passed = new Set()
async function barrier(at) {
  if (passed.has(at) || !stops.split(',').includes(at)) return
  passed.add(at)
  writeFileSync(dir + '/' + name + '.' + at, '')
  if (hangs === 'hangs') while (!existsSync(dir + '/' + name + '.' + at + '.go')) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20)
  while (!existsSync(dir + '/' + name + '.' + at + '.go')) await sleep(5)
}
const code = "const fs = require('fs'); const note = what => fs.appendFileSync(process.argv[1] + '/notes.txt', process.argv[2] + ' ' + what + String.fromCharCode(10)); note('start'); setTimeout(() => note('end'), 150)"
process.exitCode = await runOneAtATime({
  label, command: ['node', '-e', code, dir, name], cwd: process.cwd(), fence: async () => ({ fenced: false, why: 'a test' }), say: () => {},
  atTake: async when => {
    if (when === 'after') note('take')
    await barrier(when)
  },
})
`)

/** One race: `first` looks and stops before its take, then `second` (ahead of it in the line) does; then both take. */
async function race({ round, first, second, after }) {
  const lock = newLock()
  const dir = newFolder()
  setMode(lock, { slots: 3 })
  const came = Date.now()
  const racer = (name, { label, env = {}, ago = 0 }) => {
    const child = spawn(process.execPath, [RACER, dir, name, label, after ? 'before,after' : 'before'], { env: envFor(lock, { ...env, HEAVY_RUN_CAME_AT: String(came - ago) }), cwd: newFolder(), stdio: ['ignore', 'ignore', 'pipe'] })
    running.add(child)
    let err = ''
    child.stderr.on('data', data => (err += data))
    return new Promise(resolve => child.on('close', code => { running.delete(child); resolve({ code, err }) }))
  }
  const at = (name, barrier) => existsSync(join(dir, `${name}.${barrier}`))
  const go = (name, barrier) => writeFileSync(join(dir, `${name}.${barrier}.go`), '')
  // With two barriers each must make a slot of its own: slot 1 is held while the first looks, and free when the second does.
  if (after) writeFileSync(slotPath(lock, 1), lockText())
  const one = racer('first', first)
  await until(() => at('first', 'before'), 'the first at its take')
  if (after) rmSync(slotPath(lock, 1))
  const two = racer('second', second)
  await until(() => at('second', 'before'), 'the second at its take')
  // Without the second barrier both want slot 1: each is the quicker one in half of the rounds.
  const [quick, slow] = round % 2 === 0 ? ['first', 'second'] : ['second', 'first']
  const began = Date.now()
  go(quick, 'before')
  if (after) {
    go(slow, 'before')
    await until(() => at('first', 'after') && at('second', 'after'), 'each with a lock of its own')
    assert.deepEqual([1, 2].map(n => JSON.parse(readFileSync(slotPath(lock, n), 'utf8')).taking !== undefined), [true, true], 'both still decide')
    go(quick, 'after')
  }
  await new Promise(resolve => setTimeout(resolve, 60))
  go(slow, after ? 'after' : 'before')
  const ends = await Promise.all([one, two])
  const took = Date.now() - began
  assert.deepEqual(ends.map(end => end.code), [0, 0], ends.map(end => end.err).join('\n'))
  const notes = readFileSync(join(dir, 'notes.txt'), 'utf8').trim().split('\n')
  return { took, ran: notes.filter(line => !line.endsWith(' take')), takes: name => notes.filter(line => line === `${name} take`).length }
}

/** Twenty races, four at a time (each has its own lock). */
async function twenty(setup, check) {
  for (let from = 0; from < 20; from += 4) {
    const results = await Promise.all([0, 1, 2, 3].map(n => race({ round: from + n, ...setup })))
    results.forEach((result, n) => {
      const round = `round ${from + n + 1}`
      assert.deepEqual(result.ran, ['second start', 'second end', 'first start', 'first end'], `${round}: the one ahead goes first, and they never overlap`)
      assert.ok(result.took < 15000, `${round}: both done in ${result.took} ms`)
      check(result, round)
    })
  }
}

test('chat 1\'s fixed rule, 20 times with real processes: a gate and an ordinary run that each hold a slot and see each other: the gate keeps its slot at once, the other gives its back and goes after it', { timeout: 240000 }, async () => {
  await twenty({ after: true, first: { label: 'check' }, second: { label: 'test', env: FIRST } }, (result, round) => {
    assert.equal(result.takes('second'), 1, `${round}: the gate never gave its slot back`)
    assert.ok(result.takes('first') >= 2, `${round}: the ordinary run gave its slot back`)
  })
})

test('chat 1\'s fixed rule, 20 times with real processes: two gates that take at the same moment: the one ahead in the line goes first, whoever made the lock first', { timeout: 240000 }, async () => {
  await twenty({ after: false, first: { label: 'test', env: FIRST }, second: { label: 'rerun', env: FIRST, ago: 60000 } }, () => {})
})

/** An ordinary run that hangs (a real process whose event loop stands still) at `at` of its take, and a gate; `end` ends the hang. */
async function hung(at, gateStops) {
  const lock = newLock()
  const dir = newFolder()
  setMode(lock, { slots: 3 })
  const racer = (name, label, stops, hangs, env = {}) => {
    const child = spawn(process.execPath, [RACER, dir, name, label, stops, hangs], { env: envFor(lock, env), cwd: newFolder(), stdio: 'ignore' })
    running.add(child)
    return { child, done: new Promise(resolve => child.on('close', code => { running.delete(child); resolve(code) })) }
  }
  const there = (name, barrier) => existsSync(join(dir, `${name}.${barrier}`))
  const go = (name, barrier) => writeFileSync(join(dir, `${name}.${barrier}.go`), '')
  const notes = () => (existsSync(join(dir, 'notes.txt')) ? readFileSync(join(dir, 'notes.txt'), 'utf8').trim().split('\n') : [])
  // The ordinary run looks while slot 1 is held, so it makes slot 2 and the gate slot 1.
  writeFileSync(slotPath(lock, 1), lockText())
  const ordinary = racer('ordinary', 'check', gateStops ? `before,${at}` : at, 'hangs')
  if (gateStops) await until(() => there('ordinary', 'before'), 'the ordinary run at its take')
  else await until(() => there('ordinary', at), 'the ordinary run hanging')
  rmSync(slotPath(lock, 1))
  const gate = racer('gate', 'test', gateStops, '', FIRST)
  if (gateStops) {
    await until(() => there('gate', 'before'), 'the gate at its take')
    go('ordinary', 'before')
    await until(() => there('ordinary', at), 'the ordinary run hanging')
    go('gate', 'before')
  }
  return { lock, ordinary, gate, notes, takes: () => notes().filter(line => line === 'gate take').length, end: () => go('ordinary', at) }
}
const ranOf = notes => notes.filter(line => !line.endsWith(' take'))

test('a real process that hangs over 5 s before its look: the gate gives its slot back once, makes none while that lock stands, and goes first when the process wakes', { timeout: 60000 }, async () => {
  const { lock, ordinary, gate, notes, takes, end } = await hung('after', 'before')
  await until(() => takes() === 1 && existsSync(slotPath(lock, 1)), 'the gate with a slot of its own')
  const took = Date.now()
  await until(() => !existsSync(slotPath(lock, 1)), 'the gate giving its slot back')
  assert.ok(Date.now() - took > 4000, 'after the real take wait, 5 s')
  await new Promise(resolve => setTimeout(resolve, 6000)) // real time on purpose: past the queue's own 5 s take wait there must be no second try
  assert.equal(takes(), 1, 'one try against that lock, over a whole take wait later too')
  assert.deepEqual(ranOf(notes()), [], 'nobody ran beside the hung run')
  end()
  assert.deepEqual(await Promise.all([gate.done, ordinary.done]), [0, 0])
  assert.deepEqual(ranOf(notes()), ['gate start', 'gate end', 'ordinary start', 'ordinary end'])
  assert.equal(takes(), 2, 'one more take, its last')
})

test('a real process that hangs over 5 s between its last look and its decision: the gate starts nothing beside it; on waking it goes on, and the gate goes after it', { timeout: 60000 }, async () => {
  const { gate, ordinary, notes, takes, end } = await hung('decide', '')
  await new Promise(resolve => setTimeout(resolve, 7000)) // real time on purpose: past the queue's own 5 s take wait the gate must start nothing
  assert.deepEqual([takes(), ranOf(notes())], [0, []])
  end()
  assert.deepEqual(await Promise.all([gate.done, ordinary.done]), [0, 0])
  assert.deepEqual(ranOf(notes()), ['ordinary start', 'ordinary end', 'gate start', 'gate end'])
})

test('a real process that dies while it takes a slot holds nobody up: the gate that had made its slot goes without giving it back', { timeout: 60000 }, async () => {
  const { lock, ordinary, gate, notes, takes } = await hung('after', 'before')
  await until(() => takes() === 1 && existsSync(slotPath(lock, 1)), 'the gate with a slot of its own')
  ordinary.child.kill('SIGKILL')
  await ordinary.done
  assert.equal(await gate.done, 0)
  assert.deepEqual([takes(), ranOf(notes())], [1, ['gate start', 'gate end']])
})

/** A run in this process; `atTake` gets the barrier, the slot, the lock's path and how many slots it made so far. */
function inProcess(label, env, atTake) {
  const lock = newLock()
  setMode(lock, { slots: 3 })
  const said = []
  const run = { lock, said, takes: 0, ran: () => said.some(line => / runs now /.test(line)), cwd: newCheckout() }
  run.start = () => runOneAtATime({
    label, command: node(''), cwd: run.cwd, env: envFor(lock, env), signals: new EventEmitter(), say: line => said.push(line), fence: async () => ({ fenced: false, why: 'a test' }),
    atTake: (when, slot) => {
      if (when === 'after') run.takes += 1
      atTake(when, slot, run)
    },
  })
  return run
}

test('a taking lock that never wakes is freed as any hung holder\'s (its beat stands still), and then the gate goes', { timeout: 30000 }, async () => {
  const old = new Date(Date.now() - 6 * 60_000).toISOString()
  const run = inProcess('test', { ...FIRST, HEAVY_RUN_TAKE_MS: '300', HEAVY_RUN_BEAT_MS: '400' }, (when, slot, one) => {
    if (when === 'after' && one.takes === 1) writeFileSync(slotPath(one.lock, 2), lockText({ taking: '000009999999999-00000001.json', startedAt: old, beat: old }))
  })
  assert.equal(await run.start(), 0)
  assert.equal(run.takes, 2, 'given back once, then its own')
  assert.equal(existsSync(slotPath(run.lock, 2)), false)
})

test('a taking run that may go beside this one is not waited for, also when it hangs; one of the same checkout is', { timeout: 30000 }, async () => {
  for (const same of [false, true]) {
    const run = inProcess('check', { HEAVY_RUN_TAKE_MS: '300' }, (when, slot, one) => {
      if (when === 'after' && one.takes === 1) writeFileSync(slotPath(one.lock, 2), lockText({ taking: '000009999999999-00000001.json', ...(same ? { cwd: one.cwd } : {}) }))
    })
    const done = run.start()
    if (same) {
      await until(() => run.said.some(line => /waiting for/.test(line)), 'the run waiting after its give-back')
      assert.equal(run.ran(), false)
      rmSync(slotPath(run.lock, 2))
    }
    assert.equal(await done, 0)
    assert.equal(run.takes, same ? 2 : 1)
  }
})

test('a taking run ahead counts by its lock, also when its ticket was dropped in a long pause: this run gives its slot back at once', { timeout: 30000 }, async () => {
  let at = 0
  let gone = 0
  const run = inProcess('test', { ...FIRST, HEAVY_RUN_TAKE_MS: '20000' }, (when, slot, one) => {
    if (when !== 'after' || one.takes !== 1) return
    at = Date.now()
    writeFileSync(slotPath(one.lock, 2), lockText({ taking: '000000000000001-00000001.json', order: ORDER_MARK, first: true }))
  })
  const done = run.start()
  await until(() => run.takes === 1 && !existsSync(slotPath(run.lock, 1)) && (gone = Date.now()), 'the slot given back')
  assert.ok(gone - at < 10000, `given back in ${gone - at} ms, not after the take wait of 20 s`)
  assert.equal(run.ran(), false)
  rmSync(slotPath(run.lock, 2))
  assert.equal(await done, 0)
})

test('a run that must be alone only ever makes slot 1: when an old copy is quicker there, it makes no other slot', { timeout: 30000 }, async () => {
  const slots = []
  const run = inProcess('test', FIRST, (when, slot, one) => {
    slots.push(slot)
    if (when === 'before' && slots.length === 1) writeFileSync(slotPath(one.lock, 1), lockText({ lanes: undefined }))
  })
  const done = run.start()
  await until(() => run.said.some(line => /waiting for someone/.test(line)), 'the run waiting for the old copy')
  assert.equal(run.ran(), false)
  rmSync(slotPath(run.lock, 1))
  assert.equal(await done, 0)
  assert.deepEqual([...new Set(slots)], [slotPath(run.lock, 1)])
})

test('a taking run ahead of the same work: this run gives its slot back, though there is room for both', { timeout: 30000 }, async () => {
  for (const same of [true, false]) {
    const run = inProcess('check', {}, (when, slot, one) => {
      if (when === 'after' && one.takes === 1) writeFileSync(slotPath(one.lock, 2), lockText({ taking: '000000000000001-00000001.json', order: ORDER_MARK, ...(same ? { cwd: one.cwd } : {}) }))
    })
    const done = run.start()
    if (same) {
      await until(() => run.said.some(line => /waiting for/.test(line)), 'the run waiting after its give-back')
      assert.equal(run.ran(), false)
      rmSync(slotPath(run.lock, 2))
    }
    assert.equal(await done, 0)
    assert.equal(run.takes, same ? 2 : 1)
  }
})

test('a run paused so long that its slot was freed and taken by another never starts on it, whether it was paused before its look or just before its decision, and leaves the other\'s lock alone', { timeout: 30000 }, async () => {
  for (const pausedAt of ['after', 'decide']) {
    const other = lockText({ label: 'the other', first: true })
    let paused = false
    const run = inProcess('check', {}, (when, slot) => {
      if (paused || when !== pausedAt) return
      paused = true
      writeFileSync(slot, other)
    })
    const done = run.start()
    await until(() => run.ran() || run.said.some(line => /waiting for the other/.test(line)), 'the run waiting for the other')
    assert.equal(run.ran(), false, pausedAt)
    assert.equal(readFileSync(slotPath(run.lock, 1), 'utf8'), other, pausedAt)
    rmSync(slotPath(run.lock, 1))
    assert.equal(await done, 0)
  }
})

test('one checkout written differently is one: upper and lower case, slashes, a trailing slash, a folder in it', { timeout: 60000, skip: process.platform !== 'win32' && 'Windows paths' }, async () => {
  const cwd = newCheckout()
  const ways = { upper: cwd.toUpperCase(), lower: cwd.toLowerCase(), slashes: cwd.replaceAll('\\', '/'), trailing: `${cwd}\\`, 'trailing slash': `${cwd.replaceAll('\\', '/')}/`, all: `${cwd.replaceAll('\\', '/').toUpperCase()}/`, inside: join(cwd, 'not', 'made') }
  for (const [way, folder] of Object.entries(ways)) assert.equal(checkoutOf(folder), checkoutOf(cwd), way)
  assert.notEqual(checkoutOf(cwd), null)
  assert.notEqual(checkoutOf(newCheckout()), checkoutOf(cwd))
  assert.equal(checkoutOf(`${cwd}2`), null, 'a folder whose name only begins the same')
  for (const none of [newFolder(), undefined, '', null]) assert.equal(checkoutOf(none), null)
  for (const way of ['all', 'trailing']) {
    const lock = newLock()
    setMode(lock, { slots: 3 })
    writeFileSync(slotPath(lock, 1), lockText({ cwd: ways[way] }))
    const run = start(lock, 'check', node(''), {}, { cwd })
    await staysWaiting(run, way)
    rmSync(slotPath(lock, 1))
    assert.equal(await run.done, 0)
  }
})

test('a command is told how many runs may go at once: the slots when its run took its own; one for a gate and a measurement; a run under it keeps that, and a run of its own never passes on one it was started with', { timeout: 60000 }, async () => {
  const said = async (lock, label, extra = {}, command = node("require('fs').writeFileSync(process.env.TOLD, String(process.env.HEAVY_RUN_AT_ONCE))")) => {
    const told = newFlag()
    assert.equal(await start(lock, label, command, { TOLD: told, ...extra }).done, 0)
    return readFileSync(told, 'utf8')
  }
  const lock = newLock()
  for (const slots of [1, 2, 3]) {
    setMode(lock, { slots })
    assert.equal(await said(lock, 'check'), String(slots))
    assert.equal(await said(lock, 'slow-tier'), String(slots), 'others may start beside it')
  }
  for (const [label, extra] of [['test', FIRST], ['measure-x', {}], ['perf-x', {}]]) assert.equal(await said(lock, label, extra), '1', label)
  setMode(lock, { level: 'low', slots: 3 })
  assert.equal(await said(lock, 'check'), '1', 'Low')
  // Started with an old number: its own counts. Under another run: the outer one's.
  setMode(lock, { slots: 2 })
  assert.equal(await said(lock, 'check', { HEAVY_RUN_AT_ONCE: '3' }), '2')
  const inner = ['node', HELPER, 'inner', '--', ...node("require('fs').writeFileSync(process.env.TOLD, String(process.env.HEAVY_RUN_AT_ONCE))")]
  assert.equal(await said(lock, 'test', FIRST, inner), '1', 'under a gate')
  assert.equal(await said(lock, 'check', {}, inner), '2')
})

test('the run log names the slots of when the run took its slot', { timeout: 30000 }, async () => {
  const lock = newLock()
  setMode(lock, { slots: 3 })
  const flag = newFlag()
  const run = start(lock, 'check', untilFlag(flag))
  await until(() => runs(run), 'the run at work')
  await new Promise(resolve => setTimeout(resolve, 300))
  setMode(lock)
  raise(flag)
  assert.equal(await run.done, 0)
  assert.equal(JSON.parse(readFileSync(`${lock}.runs.jsonl`, 'utf8').trim()).slots, 3)
})
