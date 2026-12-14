// F165 (chat 1, 2026-12-11): no test slot idles behind a measurement. A yield run may take a free slot ahead of the measurements before it
// (a backfill), beside a run that is no backfill, and gives way as soon as only backfills hold a slot and the measurement may start; the
// measurement still runs alone, after the backfill's whole tree has ended, and the backfill keeps its place right behind it. The rule:
// tools/one-at-a-time.mjs, its header's F165 paragraph. Every test uses a lock of its own in a temporary folder, never the PC's real one.
import '../src/gitEnv.mjs' // first (F125)
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { after } from 'node:test'
import { fileURLToPath } from 'node:url'

import { LANES_MARK, ORDER_MARK, aloneWaits, besideOf, mayBackfill, mayStart, orderEntry, runOneAtATime, slotPath } from '../tools/one-at-a-time.mjs'

const HELPER = fileURLToPath(new URL('../tools/one-at-a-time.mjs', import.meta.url))
const scratch = mkdtempSync(join(tmpdir(), 'heavy-backfill-test-'))
const running = new Set()
const stops = new Set()
let counter = 0

after(async () => {
  writeFileSync(join(scratch, 'all-end'), '')
  for (const stop of stops) stop()
  for (const child of running) child.kill()
  await new Promise(resolve => setTimeout(resolve, 500))
  rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

const newLock = () => {
  const folder = join(scratch, `lock-${++counter}`)
  mkdirSync(folder)
  return join(folder, 'heavy.lock')
}
const newFile = (what) => join(scratch, `${what}-${++counter}`)
const newFolder = () => {
  const folder = join(scratch, `work-${++counter}`)
  mkdirSync(folder)
  return folder
}
const newCheckout = () => {
  const folder = newFolder()
  writeFileSync(join(folder, '.git'), 'gitdir: elsewhere')
  return folder
}

// ---- the pure rule ------------------------------------------------------------------------------------------------------------------

const NOW = 1_800_000_000_000
const nameOf = (ago, pid) => `${String(NOW - ago).padStart(15, '0')}-${String(pid).padStart(8, '0')}.json`
const MIN = 60_000
/** A ticket of this copy that came `ago` ms before NOW. */
const ticket = (ago, pid, more = {}) => orderEntry(nameOf(ago, pid), { pid, label: 'x', cwd: 'C:/x', startedAt: new Date(NOW - ago).toISOString(), order: ORDER_MARK, lanes: LANES_MARK, ...more })
const measure = (ago, pid) => ticket(ago, pid, { label: 'yield:b1884-measure' })
const H = { pid: 1, label: 'f163-round', cwd: 'C:/h', order: ORDER_MARK, lanes: LANES_MARK }
const fillHolder = (pid) => ({ pid, label: 'yield:b9-mutants', cwd: `C:/y${pid}`, yields: true, backfill: true, order: ORDER_MARK, lanes: LANES_MARK })
const YIELD = { yields: true, own: besideOf({ label: 'yield:b9-mutants', lanes: LANES_MARK }) }

test('C1, today\'s case: H holds slot 1 and a measurement waits; the first yield run behind it backfills slot 2, the second waits', () => {
  const M = measure(30 * MIN, 2)
  const Y1 = ticket(20 * MIN, 3, { label: 'yield:b1-mutants' })
  const Y2 = ticket(10 * MIN, 4, { label: 'yield:b2-mutants' })
  assert.equal(mayStart([M, Y1, Y2], Y1.name, false, { slots: 2, own: YIELD.own, holders: [H] }), false, 'held back by the measurement')
  assert.equal(mayBackfill([M, Y1, Y2], Y1.name, { slots: 2, holders: [H], ...YIELD }), true, 'Y1 takes slot 2 at once')
  assert.equal(mayBackfill([M, Y1, Y2], Y2.name, { slots: 2, holders: [H], ...YIELD }), false, 'Y2: Y1 waits before it')
  assert.equal(mayBackfill([M, Y2], Y2.name, { slots: 2, holders: [H, fillHolder(3)], ...YIELD }), false, 'Y2 once Y1 holds slot 2: the backfill counts against the slots')
  assert.equal(mayBackfill([M, Y2], Y2.name, { slots: 3, holders: [H, fillHolder(3)], ...YIELD }), true, 'with three slots Y2 takes the third')
})

test('C3: Y1 ends before H; Y2 backfills', () => {
  const M = measure(30 * MIN, 2)
  const Y2 = ticket(10 * MIN, 4, { label: 'yield:b2-mutants' })
  assert.equal(mayBackfill([M, Y2], Y2.name, { slots: 2, holders: [H], ...YIELD }), true)
})

test('C4: no holder and the measurement first: it starts, and nobody backfills (also not beside backfills alone)', () => {
  const M = measure(30 * MIN, 2)
  const Y = ticket(10 * MIN, 3, { label: 'yield:b1-mutants' })
  assert.equal(mayStart([M, Y], M.name, false, { slots: 2, own: 0, holders: [] }), true, 'the measurement starts')
  assert.equal(mayBackfill([M, Y], Y.name, { slots: 2, holders: [], ...YIELD }), false, 'no holder')
  assert.equal(mayBackfill([M, Y], Y.name, { slots: 3, holders: [fillHolder(5)], ...YIELD }), false, 'only a backfill holds a slot')
})

test('C5 and C6: a plain run and an idle run behind the measurement keep waiting; so does a first-class run or one that must be alone', () => {
  const M = measure(30 * MIN, 2)
  const R = ticket(10 * MIN, 3, { label: 'check' })
  assert.equal(mayBackfill([M, R], R.name, { slots: 2, holders: [H], yields: false }), false, 'C5: not a yield run')
  assert.equal(mayBackfill([M, R], R.name, { slots: 2, holders: [H], ...YIELD, idle: true }), false, 'C6: an idle run')
  assert.equal(mayBackfill([M, R], R.name, { slots: 2, holders: [H], ...YIELD, first: true }), false, 'a first-class run')
  assert.equal(mayBackfill([M, R], R.name, { slots: 2, holders: [H], yields: true, own: 0 }), false, 'a run that must be alone itself')
})

test('C7: a gate in the line, waiting behind the run or holding a slot, means no backfill', () => {
  const M = measure(50 * MIN, 2)
  const Y = ticket(40 * MIN, 3, { label: 'yield:b1-mutants' })
  const gate = ticket(5 * MIN, 4, { label: 'test', first: true })
  assert.equal(mayBackfill([M, Y], Y.name, { slots: 2, holders: [H], ...YIELD }), true, 'without the gate')
  assert.equal(mayBackfill([M, Y, gate], Y.name, { slots: 2, holders: [H], ...YIELD }), false, 'a gate that ranks behind the run (it waited 35 minutes longer)')
  assert.equal(mayBackfill([M, Y], Y.name, { slots: 3, holders: [H, { ...H, pid: 9, first: true }], ...YIELD }), false, 'a gate that holds a slot')
})

test('C8: an old copy\'s ticket or one that cannot be read before the run means no backfill', () => {
  const M = measure(50 * MIN, 2)
  const Y = ticket(10 * MIN, 3, { label: 'yield:b1-mutants' })
  const oldMeasure = orderEntry(nameOf(30 * MIN, 5), { pid: 5, label: 'yield:b1884-measure', cwd: 'C:/o', startedAt: new Date(NOW - 30 * MIN).toISOString(), order: ORDER_MARK })
  assert.equal(oldMeasure.beside, 0, 'an old copy\'s run must be alone')
  assert.equal(mayBackfill([M, oldMeasure, Y], Y.name, { slots: 2, holders: [H], ...YIELD }), false, 'an old copy\'s ticket, though its label is a measurement')
  assert.equal(mayBackfill([M, orderEntry(nameOf(30 * MIN, 6), null), Y], Y.name, { slots: 2, holders: [H], ...YIELD }), false, 'an unread ticket')
  assert.equal(mayBackfill([M, Y], Y.name, { slots: 2, holders: [{ pid: 7, label: 'old', cwd: 'C:/o', order: ORDER_MARK }], ...YIELD }), false, 'an old copy\'s holder (it may be a gate)')
})

test('C10: two measurements, each alone; a backfill may go ahead of both, beside a run that is no backfill', () => {
  const M1 = measure(40 * MIN, 2)
  const M2 = measure(30 * MIN, 3)
  const Y = ticket(10 * MIN, 4, { label: 'yield:b1-mutants' })
  assert.equal(mayBackfill([M1, M2, Y], Y.name, { slots: 2, holders: [H], ...YIELD }), true)
  const M1lock = { pid: 2, label: 'yield:b1884-measure', cwd: 'C:/m', order: ORDER_MARK, lanes: LANES_MARK }
  assert.equal(mayStart([M2, Y], M2.name, false, { slots: 3, own: 0, holders: [M1lock] }), false, 'M2 never beside M1')
  assert.equal(mayBackfill([M2, Y], Y.name, { slots: 3, holders: [M1lock], ...YIELD }), false, 'nothing beside M1')
  assert.equal(mayBackfill([M2, Y], M2.name, { slots: 3, holders: [H], yields: true, own: 0 }), false, 'a measurement never backfills')
})

test('C11: one slot means no backfill', () => {
  const M = measure(30 * MIN, 2)
  const Y = ticket(10 * MIN, 3, { label: 'yield:b1-mutants' })
  assert.equal(mayBackfill([M, Y], Y.name, { slots: 1, holders: [H], ...YIELD }), false)
})

test('mayStart is unchanged: it counts a backfill as any holder, so a measurement never starts beside one', () => {
  const M = measure(30 * MIN, 2)
  assert.equal(mayStart([M], M.name, false, { slots: 3, own: 0, holders: [fillHolder(3)] }), false)
  assert.equal(mayStart([M], M.name, false, { slots: 3, own: 0, holders: [] }), true)
})

// ---- aloneWaits, with lock files written by hand ------------------------------------------------------------------------------------

const lockText = (over = {}) => JSON.stringify({ pid: process.pid, label: 'someone', cwd: 'C:/elsewhere', startedAt: new Date().toISOString(), order: ORDER_MARK, lanes: LANES_MARK, ...over })
function putTicket(lock, ago, more = {}) {
  mkdirSync(`${lock}.queue`, { recursive: true })
  const at = Date.now() - ago
  const file = join(`${lock}.queue`, `${String(at).padStart(15, '0')}-${String(process.pid).padStart(8, '0')}.json`)
  writeFileSync(file, JSON.stringify({ pid: process.pid, label: 'x', cwd: 'C:/x', startedAt: new Date(at).toISOString(), order: ORDER_MARK, lanes: LANES_MARK, beat: new Date().toISOString(), ...more }))
  return file
}

test('aloneWaits: a run that must be alone waits and only backfills hold a slot; never while a run that is no backfill holds one', () => {
  const lock = newLock()
  writeFileSync(slotPath(lock, 2), lockText({ label: 'yield:b1-mutants', backfill: true }))
  assert.equal(aloneWaits(lock, 2), false, 'nobody waits')
  const plain = putTicket(lock, 2000, { label: 'yield:b2-mutants' })
  assert.equal(aloneWaits(lock, 2), false, 'only a run that need not be alone waits')
  rmSync(plain)
  putTicket(lock, 1000, { label: 'yield:b1884-measure' })
  writeFileSync(slotPath(lock, 1), lockText({ label: 'f163-round' }))
  assert.equal(aloneWaits(lock, 2), false, 'H still holds slot 1')
  writeFileSync(slotPath(lock, 1), 'not a lock')
  assert.equal(aloneWaits(lock, 2), false, 'a lock that cannot be read is no backfill')
  const gone = spawnSync(process.execPath, ['-e', ''], { windowsHide: true }).pid
  writeFileSync(slotPath(lock, 1), lockText({ pid: gone, label: 'f163-round' }))
  assert.equal(aloneWaits(lock, 2), true, 'a holder whose process is gone counts for nothing')
  rmSync(slotPath(lock, 1))
  assert.equal(aloneWaits(lock, 2), true, 'H ended: the backfill gives way')
  writeFileSync(slotPath(lock, 3), lockText({ label: 'yield:b3-mutants', backfill: true }))
  assert.equal(aloneWaits(lock, 2), true, 'every backfill, also beyond the slots')
  rmSync(slotPath(lock, 2))
  rmSync(slotPath(lock, 3))
  assert.equal(aloneWaits(lock, 2), false, 'nothing held: nobody to give way')
})

// ---- real runs ------------------------------------------------------------------------------------------------------------------------

function envFor(lock, extra = {}) {
  const plain = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('HEAVY_RUN_')))
  return { ...plain, HEAVY_RUN_LOCK: lock, HEAVY_RUN_SLOTS: '2', HEAVY_RUN_POLL_MS: '50', HEAVY_RUN_SAY_MS: '100', ...extra }
}

function start(lock, label, command, { cwd = newFolder(), extra = {} } = {}) {
  const child = spawn(process.execPath, [HELPER, label, '--', ...command], { env: envFor(lock, extra), cwd, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
  running.add(child)
  const run = { child, err: '' }
  child.stderr.on('data', data => (run.err += data))
  run.done = new Promise(resolve => child.on('close', code => {
    running.delete(child)
    resolve(code)
  }))
  return run
}

/** A run in this process (for the seams); stopped by the file's end if a test fails. */
function startHere(lock, label, command, seams = {}) {
  const signals = new EventEmitter()
  const said = []
  const stop = () => signals.emit('SIGTERM')
  stops.add(stop)
  const done = runOneAtATime({ label, command, env: envFor(lock), cwd: newFolder(), signals, say: line => said.push({ line, at: Date.now() }), ...seams })
  done.finally(() => stops.delete(stop))
  return { said, done, stop, saw: (pattern) => said.find(one => pattern.test(one.line)) }
}

async function until(check, what, ms = 15000) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (check()) return
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  assert.fail(`timed out waiting for ${what}`)
}

const allEnd = join(scratch, 'all-end')
/** A yield job: writes its pid, says it started (and whether the piece it saves was kept from a start before), and runs until `flag`. */
const JOB = `const fs = require('fs'); const [name, order, flag, pidFile, results, allEnd] = process.argv.slice(1);
fs.writeFileSync(pidFile, String(process.pid));
let found = '';
if (results !== '-') { found = fs.existsSync(results) ? ' kept' : ' none'; fs.writeFileSync(results, 'piece-1'); if (process.env.HEAVY_RUN_PIECES) fs.appendFileSync(process.env.HEAVY_RUN_PIECES, 'kept piece-1\\n') }
fs.appendFileSync(order, name + ' start' + found + '\\n');
(function look() { if (fs.existsSync(flag) || fs.existsSync(allEnd)) { fs.appendFileSync(order, name + ' end\\n'); return } setTimeout(look, 20) })()`
// Scripts in files: a command line with new lines or quotes in it does not reach the shell whole on Windows.
const jobFile = join(scratch, 'job.cjs')
writeFileSync(jobFile, JOB.replace('process.argv.slice(1)', 'process.argv.slice(2)'))
const job = (name, { order, flag, pidFile, results = '-' }) => ['node', jobFile, name, order, flag, pidFile, results, allEnd]

/** The measurement: says whether it started alone (no other slot held, no process of the backfill's left), and runs until `flag`. */
const MEASURE = `const fs = require('fs'); const [order, flag, slots, pids, allEnd] = process.argv.slice(1);
// as the queue's pidRuns: on Linux an ended process its parent has not collected (state Z) is gone
const ended = pid => { if (process.platform !== 'linux') return false; try { const s = fs.readFileSync('/proc/' + pid + '/stat', 'utf8'); return s[s.lastIndexOf(')') + 2] === 'Z' } catch { return false } };
const alive = pid => { try { process.kill(pid, 0); return !ended(pid) } catch (error) { return error.code !== 'ESRCH' } };
const held = JSON.parse(fs.readFileSync(slots, 'utf8')).filter(one => fs.existsSync(one));
const left = JSON.parse(fs.readFileSync(pids, 'utf8')).filter(one => fs.existsSync(one)).map(one => Number(fs.readFileSync(one, 'utf8'))).filter(alive);
fs.appendFileSync(order, 'm start ' + (held.length === 0 && left.length === 0 ? 'alone' : 'NOT alone: ' + JSON.stringify({ held, left })) + '\\n');
(function look() { if (flag === '-' || fs.existsSync(flag) || fs.existsSync(allEnd)) { fs.appendFileSync(order, 'm end\\n'); return } setTimeout(look, 20) })()`
const measureFile = join(scratch, 'measure.cjs')
writeFileSync(measureFile, MEASURE.replace('process.argv.slice(1)', 'process.argv.slice(2)'))
const listFile = (list) => {
  const file = newFile('list')
  writeFileSync(file, JSON.stringify(list))
  return file
}
const measureJob = (lock, { order, flag = '-', pidFiles }) => ['node', measureFile, order, flag, listFile([2, 3].map(n => slotPath(lock, n))), listFile(pidFiles), allEnd]

const lines = (order) => (existsSync(order) ? readFileSync(order, 'utf8').trim().split('\n') : [])
const runsNow = (run) => / runs now /.test(run.err)
const waiting = (run) => run.err.includes('waiting for')

/** H: a run that is no backfill, holding slot 1 (this process, so it lives). */
const holdSlot1 = (lock) => writeFileSync(slotPath(lock, 1), lockText({ label: 'f163-round', cwd: 'C:/h' }))

test('C2: H ends while the backfill runs: it gives way, the measurement starts alone, and the backfill runs again after it', { timeout: 20000 }, async () => {
  const lock = newLock()
  const order = newFile('order')
  const ypid = newFile('ypid')
  const yflag = newFile('yflag')
  holdSlot1(lock)
  const M = start(lock, 'yield:b1884-measure', measureJob(lock, { order, pidFiles: [ypid] }))
  await until(() => waiting(M), 'the measurement waiting')
  const Y = start(lock, 'yield:f165-y1', job('y1', { order, flag: yflag, pidFile: ypid }))
  await until(() => lines(order).includes('y1 start'), 'Y1 backfilling slot 2 at once')
  assert.equal(JSON.parse(readFileSync(slotPath(lock, 2), 'utf8')).backfill, true, 'its lock says it is a backfill')
  assert.equal(runsNow(M), false, 'the measurement does not start beside it')
  rmSync(slotPath(lock, 1))
  await until(() => lines(order).filter(one => one === 'y1 start').length === 2, 'Y1 again after the measurement')
  writeFileSync(yflag, '')
  assert.equal(await Y.done, 0)
  assert.equal(await M.done, 0)
  assert.deepEqual(lines(order), ['y1 start', 'm start alone', 'm end', 'y1 start', 'y1 end'])
  assert.match(Y.err, /gives way to a run that must be alone/)
})

test('C9, the race: H ends just as the backfill takes its slot; it gives way within one look and the measurement starts alone', { timeout: 20000 }, async () => {
  const lock = newLock()
  const order = newFile('order')
  const ypid = newFile('ypid')
  const yflag = newFile('yflag')
  holdSlot1(lock)
  const M = start(lock, 'yield:b1884-measure', measureJob(lock, { order, pidFiles: [ypid] }))
  await until(() => waiting(M), 'the measurement waiting')
  let raced = false
  const Y = startHere(lock, 'yield:f165-race', job('y', { order, flag: yflag, pidFile: ypid }), {
    // Once, between its last look and its decision: H ends.
    atTake: async (when, slot) => {
      if (when !== 'decide' || raced) return
      raced = true
      assert.equal(slot, slotPath(lock, 2), 'it takes slot 2, beside H')
      rmSync(slotPath(lock, 1), { force: true })
    },
  })
  await until(() => Y.saw(/gives way to a run that must be alone/), 'the backfill giving way')
  const ran = Y.saw(/runs now .*in a free slot ahead/)
  assert.ok(ran, 'it had taken the slot as a backfill')
  assert.ok(Y.saw(/gives way/).at - ran.at < 2000, `within a look (${Y.saw(/gives way/).at - ran.at} ms)`)
  await until(() => lines(order).includes('m end') && lines(order).at(-1) === 'y start', 'the measurement, then the backfill again')
  writeFileSync(yflag, '')
  assert.equal(await Y.done, 0)
  assert.equal(await M.done, 0)
  assert.ok(lines(order).includes('m start alone'), lines(order).join(' | '))
})

test('C12, chat 1\'s condition 1: a process of the backfill\'s tree that outlives its stop holds the measurement back until it ends', { timeout: 20000 }, async () => {
  const lock = newLock()
  const order = newFile('order')
  const ypid = newFile('ypid')
  const yflag = newFile('yflag')
  let lingered = null
  holdSlot1(lock)
  const M = start(lock, 'yield:b1884-measure', measureJob(lock, { order, pidFiles: [ypid] }))
  await until(() => waiting(M), 'the measurement waiting')
  const Y = startHere(lock, 'yield:f165-linger', job('y', { order, flag: yflag, pidFile: ypid }), {
    // The shell goes at once; the job under it (its tree's other process) only 1.5 s later.
    stopTreeWith: (child) => {
      const pid = Number(readFileSync(ypid, 'utf8'))
      process.kill(child.pid)
      lingered = setTimeout(() => {
        try {
          process.kill(pid)
        } catch {
          // gone
        }
      }, 1500)
      return [child.pid, pid]
    },
  })
  await until(() => lines(order).includes('y start'), 'the backfill running')
  rmSync(slotPath(lock, 1))
  await until(() => lines(order).includes('m end'), 'the measurement')
  clearTimeout(lingered)
  assert.equal(lines(order)[1], 'm start alone', 'it started only once the tree had ended and the lock was gone')
  await until(() => lines(order).at(-1) === 'y start', 'the backfill again')
  writeFileSync(yflag, '')
  assert.equal(await Y.done, 0)
  assert.equal(await M.done, 0)
})

test('C13, chat 1\'s condition 2: after giving way the backfill keeps its place ahead of a yield run that came after it, and its pieces', { timeout: 20000 }, async () => {
  const lock = newLock()
  const order = newFile('order')
  const [y1pid, y2pid] = [newFile('y1pid'), newFile('y2pid')]
  const [y1flag, mflag] = [newFile('y1flag'), newFile('mflag')]
  const results = newFile('results')
  const both = newCheckout() // one work: the two never go at once, so the order shows
  holdSlot1(lock)
  const M = start(lock, 'yield:b1884-measure', measureJob(lock, { order, flag: mflag, pidFiles: [y1pid, y2pid] }))
  await until(() => waiting(M), 'the measurement waiting')
  const Y1 = start(lock, 'yield:f165-y1', job('y1', { order, flag: y1flag, pidFile: y1pid, results }), { cwd: both })
  await until(() => lines(order).includes('y1 start none'), 'Y1 backfilling')
  const y2flag = newFile('y2flag')
  writeFileSync(y2flag, '')
  const Y2 = start(lock, 'yield:f165-y2', job('y2', { order, flag: y2flag, pidFile: y2pid }), { cwd: both })
  await until(() => waiting(Y2), 'Y2 waiting')
  rmSync(slotPath(lock, 1))
  await until(() => lines(order).some(one => one.startsWith('m start')), 'the measurement')
  // A run that is no backfill holds slot 2 from now on, so one slot is left: who takes it shows the order.
  writeFileSync(slotPath(lock, 2), lockText({ label: 'other-work', cwd: 'C:/o' }))
  writeFileSync(mflag, '')
  await until(() => lines(order).length >= 4, 'the next run after the measurement')
  writeFileSync(y1flag, '')
  assert.equal(await Y2.done, 0)
  assert.equal(await Y1.done, 0)
  assert.equal(await M.done, 0)
  rmSync(slotPath(lock, 2), { force: true })
  assert.deepEqual(lines(order), ['y1 start none', 'm start alone', 'm end', 'y1 start kept', 'y1 end', 'y2 start', 'y2 end'])
  const logged = readFileSync(`${lock}.runs.jsonl`, 'utf8').trim().split('\n').map(line => JSON.parse(line)).filter(one => one.label === 'yield:f165-y1')
  assert.deepEqual(logged.map(one => [one.stopped ?? null, one.kept ?? 0, one.gaveWay ?? 0]), [['gave way to a run that must be alone', 1, 0], [null, 0, 0]], 'its pieces kept, and no give-way counted against a gate')
})

// ---- the kept turn (chat 1's core review of F165) -----------------------------------------------------------------------------------

/** A job that says when (ms) it starts and ends, and runs until `flag` ('-': ends at once). */
const TIMED = `const fs = require('fs'); const [name, order, flag, pidFile, allEnd] = process.argv.slice(2);
fs.writeFileSync(pidFile, String(process.pid)); fs.appendFileSync(order, name + ' start ' + Date.now() + '\\n');
(function look() { if (flag === '-' || fs.existsSync(flag) || fs.existsSync(allEnd)) { fs.appendFileSync(order, name + ' end ' + Date.now() + '\\n'); return } setTimeout(look, 20) })()`
const timedFile = join(scratch, 'timed.cjs')
writeFileSync(timedFile, TIMED)
const timed = (name, { order, flag = '-', pidFile = newFile('pid') }) => ['node', timedFile, name, order, flag, pidFile, allEnd]
const starts = (order, name) => lines(order).filter(one => one.startsWith(`${name} start`))
const timeOf = (line) => Number(line.split(' ').at(-1))
const count = (run, pattern) => (run.err.match(pattern) ?? []).length
/** A gate's ticket (first-class), written by hand: it never takes a slot, it only waits. */
function putGate(lock) {
  mkdirSync(`${lock}.queue`, { recursive: true })
  const at = Date.now()
  const file = join(`${lock}.queue`, `${String(at).padStart(15, '0')}-${String(process.pid).padStart(8, '0')}.json`)
  writeFileSync(file, JSON.stringify({ pid: process.pid, label: 'gate', cwd: 'C:/g', startedAt: new Date(at).toISOString(), order: ORDER_MARK, lanes: LANES_MARK, first: true, beat: new Date().toISOString() }))
  return file
}
/** Whether `label` holds a slot and has decided (`backfill`: as a backfill, or not). */
const holds = (lock, label, backfill) => [1, 2].some(n => {
  try {
    const held = JSON.parse(readFileSync(slotPath(lock, n), 'utf8'))
    return held.label === label && typeof held.taking !== 'string' && (held.backfill === true) === backfill
  } catch {
    return false
  }
})

test('C14: a backfill in a turn it keeps (three bare give-ways to gates) still gives way to the measurement, which starts alone; the give-way counts toward nothing, and no settle time follows it', { timeout: 30000 }, async () => {
  const lock = newLock()
  const order = newFile('order')
  const [yflag, mflag] = [newFile('yflag'), newFile('mflag')]
  const t0 = Date.now()
  const env = { HEAVY_RUN_SETTLE_MS: '2500' }
  const Y = start(lock, 'yield:f165-kt', timed('y', { order, flag: yflag }), { extra: env })
  let gate = null
  for (let i = 1; i <= 3; i += 1) {
    await until(() => starts(order, 'y').length === i && holds(lock, 'yield:f165-kt', false), `Y's turn ${i}`)
    gate = putGate(lock)
    await until(() => count(Y, /gives way to a gate/g) === i, `give-way ${i}`)
    if (i < 3) rmSync(gate)
  }
  // Y waits (the third gate is still there). H holds slot 1; M ranks ahead of Y.
  holdSlot1(lock)
  const M = start(lock, 'yield:b1884-measure', timed('m', { order, flag: mflag }), { extra: { ...env, HEAVY_RUN_CAME_AT: String(t0 - 60_000) } })
  await until(() => waiting(M), 'M waiting')
  rmSync(gate)
  await until(() => starts(order, 'y').length === 4 && holds(lock, 'yield:f165-kt', true), 'Y backfilling in its kept turn')
  assert.match(Y.err, /keeps this turn: it gave way to a gate 3 times in a row/)
  rmSync(slotPath(lock, 1))
  await until(() => /gives way to a run that must be alone/.test(Y.err), 'Y giving way to M', 5000)
  await until(() => starts(order, 'm').length === 1, 'M starting', 5000)
  writeFileSync(mflag, '')
  await until(() => lines(order).some(one => one.startsWith('m end')), 'M ending', 5000)
  const mEnd = timeOf(lines(order).find(one => one.startsWith('m end')))
  await until(() => starts(order, 'y').length === 5, 'Y again after M', 8000)
  assert.ok(timeOf(starts(order, 'y')[4]) - mEnd < 1500, `Y again ${timeOf(starts(order, 'y')[4]) - mEnd} ms after M: no settle time after its give-way to M`)
  writeFileSync(yflag, '')
  assert.equal(await Y.done, 0)
  assert.equal(await M.done, 0)
  assert.deepEqual(Y.err.match(/keeps this turn: it gave way to a gate \d+ times/g), Array(2).fill('keeps this turn: it gave way to a gate 3 times'), 'its next turn still says 3: the give-way to M counted toward nothing')
  assert.deepEqual(lines(order).map(one => one.replace(/ \d+$/, '')).slice(3), ['y start', 'm start', 'm end', 'y start', 'y end'])
})

test('core review, 1: three gates that bump a backfill earn it no turn of its own: its next normal turn is not kept, and a fourth gate stops it', { timeout: 30000 }, async () => {
  const lock = newLock()
  const order = newFile('order')
  const yflag = newFile('yflag')
  holdSlot1(lock)
  const M = start(lock, 'yield:b1884-measure', timed('m', { order }), { extra: { HEAVY_RUN_SETTLE_MS: '500' } })
  await until(() => waiting(M), 'M waiting')
  const Y = start(lock, 'yield:f165-bumped', timed('y', { order, flag: yflag }), { extra: { HEAVY_RUN_SETTLE_MS: '500' } })
  for (let i = 1; i <= 3; i += 1) {
    await until(() => starts(order, 'y').length === i && holds(lock, 'yield:f165-bumped', true), `Y backfilling, ${i}`)
    const gate = putGate(lock)
    await until(() => count(Y, /gives way to a gate/g) === i, `gate ${i} bumping the backfill`)
    rmSync(gate)
  }
  await until(() => starts(order, 'y').length === 4 && holds(lock, 'yield:f165-bumped', true), 'Y backfilling again')
  rmSync(slotPath(lock, 1))
  await until(() => lines(order).some(one => one.startsWith('m end')) && starts(order, 'y').length === 5 && holds(lock, 'yield:f165-bumped', false), 'M, then Y in a normal turn')
  assert.doesNotMatch(Y.err, /keeps this turn/, 'no turn of its own')
  const gate = putGate(lock)
  await until(() => count(Y, /gives way to a gate/g) === 4, 'the fourth gate stopping it', 5000)
  rmSync(gate)
  writeFileSync(yflag, '')
  assert.equal(await Y.done, 0)
  assert.equal(await M.done, 0)
})
