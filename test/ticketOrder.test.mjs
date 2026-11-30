// Ticket order (2026-11-30, chat 1; B1582's refused go-live): a waiting run's ticket is never out of sight. It moves between the queue
// and the settle room by making the new one first, it appears whole, and one that cannot be read keeps its place. Every test
// uses a lock of its own in a temporary folder.
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import test, { after } from 'node:test'
import { fileURLToPath } from 'node:url'

import { readTestQueue } from '../src/testQueue.mjs'
import * as tool from '../tools/one-at-a-time.mjs'

const { BEAT_STALE_MS, MOVE_LINGER_MS, ORDER_MARK, gateInLine, gateWaits, idleRoomOf, lineFolders, newTicketsOf, orderEntry, settleRoomOf, ticketsIn } = tool
const ROOT = fileURLToPath(new URL('..', import.meta.url))
const HELPER = join(ROOT, 'tools', 'one-at-a-time.mjs')
const scratch = mkdtempSync(join(tmpdir(), 'ticket-order-test-'))
const running = new Set()
let counter = 0

after(() => {
  for (const child of running) child.kill()
  rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

/** A real copy of before (`commit`), with `edits` that make it stand still somewhere; null without the git history. */
function oldCopy(commit, edits = []) {
  const made = spawnSync('git', ['show', `${commit}:tools/one-at-a-time.mjs`], { cwd: ROOT, encoding: 'utf8', windowsHide: true, maxBuffer: 16 * 1024 * 1024 })
  if (made.status !== 0) return null
  let text = made.stdout.replaceAll('\r\n', '\n')
  for (const [from, to] of edits) {
    assert.equal(text.split(from).length, 2, `once in ${commit}: ${from}`)
    text = text.replace(from, () => to)
  }
  const file = join(scratch, `old-${++counter}.mjs`)
  writeFileSync(file, text)
  return file
}
const still = ms => `Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ${ms});`
/** The last copy before this change (it knows the settle room), and one from before the settle room and P4's order. */
const BEFORE = '8b01e129'
const BEFORE_ROOM = '6e18ab56'
const hasHistory = [BEFORE, BEFORE_ROOM].every(commit => oldCopy(commit) !== null)
const withOld = { skip: !hasHistory && 'no git history here for the old copies', timeout: 90000 }

function newLock() {
  const folder = join(scratch, `lock-${++counter}`)
  mkdirSync(folder)
  return join(folder, 'heavy.lock')
}
function envFor(lock, extra = {}) {
  const plain = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('HEAVY_RUN_')))
  return { ...plain, HEAVY_RUN_LOCK: lock, HEAVY_RUN_POLL_MS: '50', HEAVY_RUN_SAY_MS: '100', HEAVY_RUN_SLOTS: '1', ...extra }
}
function watch(child) {
  running.add(child)
  const run = { child, err: '' }
  child.stderr.on('data', data => (run.err += data))
  run.done = new Promise(resolve => child.on('close', code => {
    running.delete(child)
    resolve(code)
  }))
  return run
}
const start = (lock, label, command, extra = {}, helper = HELPER) => watch(spawn(process.execPath, [helper, label, '--', ...command], { env: envFor(lock, extra), stdio: ['ignore', 'ignore', 'pipe'] }))
const node = code => ['node', '-e', code]
async function until(check, what, ms = 20000) {
  for (const end = Date.now() + ms; !check(); await new Promise(resolve => setTimeout(resolve, 20))) if (Date.now() > end) assert.fail(`timed out waiting for ${what}`)
}
const waitLines = run => run.err.split('waiting for').length - 1
/** The run looked several more times and still waits (its own lines say so, so no clock is raced). */
async function staysWaiting(run, what) {
  const before = waitLines(run)
  await until(() => / runs now /.test(run.err) || waitLines(run) >= before + 4, `${what}: more looks`)
  assert.doesNotMatch(run.err, / runs now /, what)
}
const jsonIn = folder => (existsSync(folder) ? readdirSync(folder).filter(name => name.endsWith('.json')) : [])
const ticketName = (at, pid = process.pid) => `${String(at).padStart(15, '0')}-${String(pid).padStart(8, '0')}.json`
const ticketText = (at, more = {}) => JSON.stringify({ pid: process.pid, label: 'x', cwd: 'C:/x', startedAt: new Date(at).toISOString(), order: ORDER_MARK, beat: new Date().toISOString(), ...more })
function put(folder, name, text) {
  mkdirSync(folder, { recursive: true })
  const file = join(folder, name)
  writeFileSync(file, text)
  return file
}
/** A process id that has ended. */
const endedPid = () => Number(spawnSync(process.execPath, ['-e', 'console.log(process.pid)'], { encoding: 'utf8' }).stdout)

/**
 * A process that runs this copy and stands still once (its event loop too, as a process on a loaded PC does) where `at` says:
 * '<written or moving> <queue, settle or idle>', with ' after settle' only once it has written a settle-room ticket (its first queue
 * ticket comes at its start, long before the gate). It writes `<dir>/still` then, and goes on after `ms`, or never when `ms` is 0.
 */
const STANDS = join(scratch, 'stands.mjs')
writeFileSync(STANDS, `
import { writeFileSync } from 'node:fs'
import { runOneAtATime } from ${JSON.stringify(new URL('../tools/one-at-a-time.mjs', import.meta.url).href)}
const [dir, at, ms, label, ...command] = process.argv.slice(2)
let stood = false
let settled = false
process.exitCode = await runOneAtATime({ label, command, atTicket: (when, folder) => {
  const here = when + ' ' + folder.split('.').at(-1)
  if (here === 'written settle') settled = true
  if (stood || here !== at.replace(' after settle', '') || (at.endsWith(' after settle') && !settled)) return
  stood = true
  writeFileSync(dir + '/still', settled ? 'after the settle room' : 'before it')
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Number(ms) || 600000)
} })
`)

/**
 * Chat 1's case: S (a yield run) runs and gives way to the gate G; X comes after S has its place in the settle room; G ends. Gives the
 * order in which their commands started. `standsAt` and `ms`: where S stands still; `s` and `x`: other copies for S and X.
 */
async function sgsx({ standsAt = null, ms = 400, s = HELPER, x = HELPER, settleMs = '1000' } = {}) {
  const lock = newLock()
  const dir = dirname(lock)
  const order = join(dir, 'order.txt')
  const free = join(dir, 'free')
  const note = name => `require('fs').appendFileSync(${JSON.stringify(order)}, '${name}')`
  const said = () => (existsSync(order) ? readFileSync(order, 'utf8') : '')
  const sCommand = node(`${note('S')}; setTimeout(() => process.exit(0), require('fs').readFileSync(${JSON.stringify(order)}, 'utf8') === 'S' ? 60000 : 100)`)
  const sEnv = { HEAVY_RUN_SETTLE_MS: settleMs }
  const run = standsAt === null
    ? start(lock, 'yield:s', sCommand, sEnv, s)
    : watch(spawn(process.execPath, [STANDS, dir, standsAt, String(ms), 'yield:s', ...sCommand], { env: envFor(lock, sEnv), stdio: ['ignore', 'ignore', 'pipe'] }))
  await until(() => said() === 'S', 'S at work')
  const gate = start(lock, 'test', node(`${note('G')}; setInterval(() => { if (require('fs').existsSync(${JSON.stringify(free)})) process.exit(0) }, 50)`), { HEAVY_RUN_FIRST: '1' })
  await until(() => said() === 'SG' && jsonIn(settleRoomOf(lock)).length === 1, 'the give-way, and S in the settle room')
  const late = start(lock, 'check', node(note('X')), {}, x)
  await until(() => /waiting for test/.test(late.err), 'X waiting')
  writeFileSync(free, '')
  return { lock, dir, run, gate, late, said }
}
async function orderOf(setup) {
  const world = await sgsx(setup)
  assert.deepEqual(await Promise.all([world.run.done, world.gate.done, world.late.done]), [0, 0, 0], world.run.err + world.late.err)
  if (setup?.standsAt) assert.equal(readFileSync(join(world.dir, 'still'), 'utf8'), 'after the settle room', 'S stood still on its way back to the queue')
  for (const folder of [`${world.lock}.queue`, settleRoomOf(world.lock), newTicketsOf(world.lock)]) assert.deepEqual(existsSync(folder) ? readdirSync(folder) : [], [], `nothing left in ${basename(folder)}`)
  return world.said()
}

test('fault 1: S stands still between the two steps of its move from the settle room to the queue: X, which came later, still waits (S, G, S, X)', { timeout: 60000 }, async () => {
  assert.equal(await orderOf({ standsAt: 'moving queue' }), 'SGSX')
})

test('fault 2: S stands still while it writes its queue ticket: X neither goes first nor removes it (S, G, S, X)', { timeout: 60000 }, async () => {
  assert.equal(await orderOf({ standsAt: 'written queue after settle' }), 'SGSX')
})

test('the one reader finds a ticket that moves while it reads, wherever the two steps of the move fall and in both directions, exactly once', () => {
  const name = ticketName(1)
  const [queue, room] = lineFolders('/q')
  assert.deepEqual(lineFolders('/q'), [queue, room, queue])
  for (const [from, to] of [[queue, room], [room, queue]]) {
    // The make comes before read `make`, the leave before read `leave` (3: after the last), never the other way round.
    for (let make = 0; make <= 3; make += 1) for (let leave = make; leave <= 3; leave += 1) {
      const there = new Set([from])
      let read = 0
      const found = ticketsIn(lineFolders('/q'), {
        list: folder => {
          if (read === make) there.add(to)
          if (read === leave) there.delete(from)
          read += 1
          return there.has(folder) ? [name] : []
        },
        read: () => ticketText(1),
      })
      assert.deepEqual(found.map(one => [one.name, one.info?.label]), [[name, 'x']], `${basename(from)} to ${basename(to)}, made before read ${make}, left before read ${leave}`)
    }
  }
})

test('the one reader tries again at once: a ticket gone or refused for a moment is read; one that stays refused keeps its place unread; one that is gone is none; nothing but .json is a ticket', () => {
  const reads = outcomes => {
    let at = 0
    return ticketsIn(['/q'], {
      list: () => [ticketName(1), `${ticketName(1)}.7.beat`, `queue.${ticketName(2)}.7.new`],
      read: () => {
        const next = outcomes[Math.min(at, outcomes.length - 1)]
        at += 1
        if (next === 'ok') return ticketText(1)
        if (next === '') return ''
        throw Object.assign(new Error(next), { code: next })
      },
    }).map(one => [one.name, one.info !== null])
  }
  assert.deepEqual(reads(['ok']), [[ticketName(1), true]])
  assert.deepEqual(reads(['EBUSY', 'EPERM', 'ok']), [[ticketName(1), true]])
  assert.deepEqual(reads(['ENOENT', 'ok']), [[ticketName(1), true]], 'replaced at the moment of the read')
  assert.deepEqual(reads(['', 'ok']), [[ticketName(1), true]], 'an old copy that had only just made it')
  assert.deepEqual(reads(['EBUSY']), [[ticketName(1), false]])
  assert.deepEqual(reads(['ENOENT']), [])
})

test('a ticket that cannot be read is never removed for it, and nobody goes before it: an ordinary run and a gate both wait; it counts as no gate for the give-way and the settle time', { timeout: 60000 }, async () => {
  for (const env of [{}, { HEAVY_RUN_FIRST: '1' }]) {
    const lock = newLock()
    const file = put(`${lock}.queue`, ticketName(Date.now() - 5000), '')
    writeFileSync(lock, JSON.stringify({ pid: process.pid, label: 'someone', cwd: 'C:/x', startedAt: new Date().toISOString() }))
    assert.equal(gateWaits(lock, 1), false)
    assert.equal(gateInLine(lock, 1), false)
    rmSync(lock)
    const run = start(lock, 'check', node(''), env)
    await staysWaiting(run, 'a half-written ticket is ahead')
    assert.ok(existsSync(file), 'it is still there')
    rmSync(file)
    assert.equal(await run.done, 0)
  }
  assert.equal(orderEntry('x', null).unknown, true)
})

test('a dead run\'s ticket goes in the end, also when it cannot be read: at once when its name\'s process has ended, else when it was not written for 5 minutes; for an idle run too', { timeout: 60000 }, async () => {
  for (const label of ['check', 'idle:job']) {
    const lock = newLock()
    const ended = endedPid()
    const old = new Date(Date.now() - BEAT_STALE_MS - 60_000)
    const files = [
      put(`${lock}.queue`, ticketName(Date.now() - 5000, ended), ''),
      put(settleRoomOf(lock), ticketName(Date.now() - 6000, ended), '{half'),
      put(`${lock}.queue`, ticketName(Date.now() - 7000, ended), ticketText(Date.now() - 7000, { pid: ended })),
      put(`${lock}.queue`, ticketName(Date.now() - 8000), ''),
    ]
    utimesSync(files[3], old, old)
    // An idle run gives an unread ticket two of its own beats.
    const run = start(lock, label, node(''), { HEAVY_RUN_BEAT_MS: '200' })
    await until(() => / runs now /.test(run.err), `${label}: its turn, with every dead ticket gone`)
    assert.equal(await run.done, 0, label)
    assert.deepEqual(files.filter(file => existsSync(file)), [], label)
  }
})

test('a beat never hides a ticket: while its run writes it again and again, every look of a reader finds it, read', { timeout: 30000 }, async () => {
  const lock = newLock()
  const file = put(`${lock}.queue`, ticketName(1), ticketText(1))
  const beater = watch(spawn(process.execPath, ['-e', `const fs = require('fs'); const [file] = process.argv.slice(1); const text = fs.readFileSync(file, 'utf8'); for (const end = Date.now() + 1500; Date.now() < end;) { try { fs.writeFileSync(file + '.1.beat', text); fs.renameSync(file + '.1.beat', file) } catch {} }`, file], { stdio: ['ignore', 'ignore', 'pipe'] }))
  let looks = 0
  let hidden = 0
  while (running.has(beater.child)) {
    for (let n = 0; n < 50; n += 1) {
      looks += 1
      if (ticketsIn(lineFolders(lock))[0]?.info?.label !== 'x') hidden += 1
    }
    await new Promise(resolve => setImmediate(resolve))
  }
  assert.ok(looks > 100, `${looks} looks`)
  assert.equal(hidden, 0)
})

test('a process that ends between the two steps of its move: both its tickets go, and X goes', { timeout: 60000 }, async () => {
  const world = await sgsx({ standsAt: 'moving queue', ms: 0 })
  await until(() => existsSync(join(world.dir, 'still')), 'S standing still with both tickets')
  assert.deepEqual([jsonIn(`${world.lock}.queue`).length >= 1, jsonIn(settleRoomOf(world.lock)).length], [true, 1])
  await staysWaiting(world.late, 'S is ahead by both tickets')
  world.run.child.kill('SIGKILL')
  assert.equal(await world.late.done, 0)
  assert.equal(world.said(), 'SGX')
  assert.deepEqual([jsonIn(`${world.lock}.queue`), jsonIn(settleRoomOf(world.lock))], [[], []])
})

test('a process that ends while it writes a new ticket: what it wrote is no ticket, and the next run clears it', { timeout: 60000 }, async () => {
  const lock = newLock()
  const dir = dirname(lock)
  const run = watch(spawn(process.execPath, [STANDS, dir, 'written queue', '0', 'check', ...node('')], { env: envFor(lock), stdio: ['ignore', 'ignore', 'pipe'] }))
  await until(() => existsSync(join(dir, 'still')), 'the run standing still')
  assert.equal(readdirSync(newTicketsOf(lock)).length, 1)
  assert.deepEqual(readdirSync(`${lock}.queue`), [], 'nothing in the queue itself, under any name')
  run.child.kill('SIGKILL')
  await run.done
  assert.equal(await start(lock, 'next', node('')).done, 0)
  assert.deepEqual(readdirSync(newTicketsOf(lock)), [])
})

test('after its move to the queue a run keeps its room ticket for the linger, then lets it go; a gate sends it back, with one ticket in all', { timeout: 60000 }, async () => {
  const lock = newLock()
  const order = join(dirname(lock), 'order.txt')
  const left = join(dirname(lock), 'left.txt')
  const run = start(lock, 'yield:s', node(`const fs = require('fs'); fs.appendFileSync(${JSON.stringify(order)}, 'S'); if (fs.readFileSync(${JSON.stringify(order)}, 'utf8') !== 'S') fs.writeFileSync(${JSON.stringify(left)}, String(fs.readdirSync(${JSON.stringify(settleRoomOf(lock))}).length)); setTimeout(() => process.exit(0), fs.readFileSync(${JSON.stringify(order)}, 'utf8') === 'S' ? 60000 : 50)`), { HEAVY_RUN_SETTLE_MS: '300' })
  await until(() => existsSync(order), 'S at work')
  const mine = folder => jsonIn(folder).filter(name => name.endsWith(`-${String(run.child.pid).padStart(8, '0')}.json`))
  const both = () => [mine(`${lock}.queue`).length, mine(settleRoomOf(lock)).length].join()
  const gate = put(`${lock}.queue`, ticketName(Date.now()), ticketText(Date.now(), { first: true }))
  await until(() => both() === '0,1', 'S in the settle room')
  // An ordinary run of this test holds the slot, so S waits in the queue once it has settled.
  writeFileSync(lock, JSON.stringify({ pid: process.pid, label: 'holder', cwd: 'C:/x', startedAt: new Date().toISOString(), beat: new Date().toISOString() }))
  rmSync(gate)
  await until(() => both() === '1,1', 'both tickets')
  const since = Date.now()
  assert.equal(mine(`${lock}.queue`)[0], mine(settleRoomOf(lock))[0], 'the same name: its place does not change')
  await until(() => both() === '1,0', 'the room ticket gone')
  assert.ok(Date.now() - since >= MOVE_LINGER_MS / 2, `it stayed ${Date.now() - since} ms after both were seen`)
  const second = put(`${lock}.queue`, ticketName(Date.now()), ticketText(Date.now(), { first: true }))
  await until(() => both() === '0,1', 'back in the room, out of the queue')
  rmSync(second)
  await until(() => both() === '1,1', 'on its way again')
  // A gate within the linger: the room ticket that is still there is used again.
  const third = put(`${lock}.queue`, ticketName(Date.now()), ticketText(Date.now(), { first: true }))
  await until(() => both() === '0,1', 'back again')
  rmSync(third)
  rmSync(lock)
  assert.equal(await run.done, 0, run.err)
  assert.equal(readFileSync(order, 'utf8'), 'SS')
  assert.equal(readFileSync(left, 'utf8'), '0', 'its turn came within the linger, and its room ticket went with its queue ticket')
  assert.equal(both(), '0,0')
})

test('an idle run is never out of sight while it stands in the queue for its one look: its ticket in the idle room stays', { timeout: 30000 }, async () => {
  const lock = newLock()
  const dir = dirname(lock)
  const run = watch(spawn(process.execPath, [STANDS, dir, 'written queue', '800', 'idle:job', ...node('')], { env: envFor(lock), stdio: ['ignore', 'ignore', 'pipe'] }))
  await until(() => existsSync(join(dir, 'still')), 'the idle run on its way to the queue')
  assert.equal(jsonIn(idleRoomOf(lock)).length, 1)
  assert.deepEqual(readTestQueue({ tool, env: envFor(lock) }).map(one => [one.label, one.idle]), [['idle:job', true]], 'the board sees it once')
  assert.equal(await run.done, 0)
  assert.deepEqual([jsonIn(idleRoomOf(lock)), jsonIn(`${lock}.queue`)], [[], []])
})

test('the board\'s view shows a run once while both its tickets exist, and while it moves between the view\'s reads', () => {
  const lock = newLock()
  const at = Date.now() - 1000
  const [queue, room] = lineFolders(lock)
  const text = ticketText(at, { label: 'yield:s', gaveWay: 1, gaveWaySince: new Date(at).toISOString() })
  const inQueue = put(queue, ticketName(at), text)
  const inRoom = put(room, ticketName(at), text)
  const view = more => readTestQueue({ tool, env: envFor(lock), ...more }).map(one => [one.label, one.settles === true])
  assert.deepEqual(view(), [['yield:s', false]])
  unlinkSync(inQueue)
  assert.deepEqual(view(), [['yield:s', true]])
  let moved = false
  const list = folder => {
    if (folder === room && !moved) {
      moved = true
      put(queue, ticketName(at), text)
      unlinkSync(inRoom)
    }
    return readdirSync(folder)
  }
  assert.deepEqual(view({ list }), [['yield:s', false]], 'it moved after the first read of the queue')
})

test('old copy waiting, new run moving: the copy of before this change, standing still between its two reads of the line at every look, never goes before a run of this copy', withOld, async () => {
  const x = oldCopy(BEFORE, [['const order = [...queueOf(queue), ...queueOf(settleRoomOf(file))]', `const oldQueue = queueOf(queue); ${still(300)} const order = [...oldQueue, ...queueOf(settleRoomOf(file))]`]])
  for (let round = 1; round <= 3; round += 1) assert.equal(await orderOf({ x }), 'SGSX', `round ${round}`)
})

test('old copy waiting, new run standing still in its move: the copy of before waits and removes neither ticket', withOld, async () => {
  assert.equal(await orderOf({ x: oldCopy(BEFORE), standsAt: 'moving queue' }), 'SGSX')
  assert.equal(await orderOf({ x: oldCopy(BEFORE), standsAt: 'written queue after settle' }), 'SGSX')
})

test('old run writing, new run waiting: a half-written ticket of the copy of before is not removed by a run of this copy, which waits for it (S, G, S, X)', withOld, async () => {
  const s = oldCopy(BEFORE, [['    writeSync(fd, text)', `    if (text.includes('"gaveWay"') && !file.includes('.settle')) ${still(400)}\n    writeSync(fd, text)`]])
  assert.equal(await orderOf({ s }), 'SGSX')
})

test('both old copies wait for a run that has both tickets, longer if need be, and remove neither; a new ticket being written is nothing to them', withOld, async () => {
  for (const commit of [BEFORE, BEFORE_ROOM]) {
    const lock = newLock()
    const at = Date.now() - 5000
    const text = ticketText(at, { gaveWay: 1 })
    const files = [put(`${lock}.queue`, ticketName(at), text), put(settleRoomOf(lock), ticketName(at), text)]
    const beside = put(newTicketsOf(lock), `queue.${ticketName(at)}.${process.pid}.new`, text)
    const run = start(lock, 'check', node(''), {}, oldCopy(commit))
    await staysWaiting(run, commit)
    assert.deepEqual(files.map(file => existsSync(file)), [true, true], commit)
    for (const file of files) rmSync(file)
    assert.equal(await run.done, 0, commit)
    assert.ok(existsSync(beside), `${commit} left the new ticket alone`)
  }
})
