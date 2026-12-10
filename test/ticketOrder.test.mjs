// Ticket order (2026-11-30, chat 1; B1582's refused go-live): a waiting run's ticket is never out of sight. It moves between the queue
// and the settle room by making the new one first, it appears whole, and one that cannot be read keeps its place. Chat 1's review:
// nothing Windows refuses ends a run or leaves it without a ticket. Every test uses a lock of its own in a temporary folder, and
// holds each state with files it controls, never with a length of time.
import '../src/gitEnv.mjs' // first (F125)
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmdirSync, rmSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import test, { after } from 'node:test'
import { fileURLToPath } from 'node:url'

import { readTestQueue } from '../src/testQueue.mjs'
import * as tool from '../tools/one-at-a-time.mjs'

const { BEAT_STALE_MS, MOVE_LINGER_MS, ORDER_MARK, aheadOf, copyStands, gateInLine, gateWaits, holdPlace, idleRoomOf, lineFolders, newTicketsOf, orderEntry, queueOrder, runOneAtATime, settleRoomOf, ticketsIn } = tool
const ROOT = fileURLToPath(new URL('..', import.meta.url))
const HELPER = join(ROOT, 'tools', 'one-at-a-time.mjs')
const scratch = mkdtempSync(join(tmpdir(), 'ticket-order-test-'))
const running = new Set()
let counter = 0

after(() => {
  for (const child of running) child.kill()
  rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

/** A copy of the tool from `text`, with `edits` (each text once). */
function copyOf(text, edits = []) {
  let changed = text.replaceAll('\r\n', '\n')
  for (const [from, to] of edits) {
    assert.equal(changed.split(from).length, 2, `once in the copy: ${from}`)
    changed = changed.replace(from, () => to)
  }
  const file = join(scratch, `copy-${++counter}.mjs`)
  writeFileSync(file, changed)
  return file
}
/** A real copy of before (`commit`); null without the git history. */
function oldCopy(commit, edits = []) {
  const made = spawnSync('git', ['show', `${commit}:tools/one-at-a-time.mjs`], { cwd: ROOT, encoding: 'utf8', windowsHide: true, maxBuffer: 16 * 1024 * 1024 })
  return made.status === 0 ? copyOf(made.stdout, edits) : null
}
/** Code for a copy: while the test's file `<dir>/hold-<name>` is there, stand still (and say so in `held-<name>`) until `let-<name>` is. */
const holdCode = name => `{ const at = process.env.TICKET_TEST_DIR; if (existsSync(at + '/hold-${name}')) { writeFileSync(at + '/held-${name}', ''); while (!existsSync(at + '/let-${name}')) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20) } }`
/** The last copy before this change (it knows the settle room), and one from before the settle room and P4's order. */
const BEFORE = '8b01e129'
const BEFORE_ROOM = '6e18ab56'
const hasHistory = [BEFORE, BEFORE_ROOM].every(commit => oldCopy(commit) !== null)
const withOld = { skip: !hasHistory && 'no git history here for the old copies', timeout: 90000 }
const onWindows = { skip: process.platform !== 'win32' && 'Windows file sharing', timeout: 60000 }

function newLock() {
  const folder = join(scratch, `lock-${++counter}`)
  mkdirSync(folder)
  return join(folder, 'heavy.lock')
}
function envFor(lock, extra = {}) {
  const plain = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('HEAVY_RUN_')))
  return { ...plain, TICKET_TEST_DIR: dirname(lock), HEAVY_RUN_LOCK: lock, HEAVY_RUN_POLL_MS: '50', HEAVY_RUN_SAY_MS: '100', HEAVY_RUN_SLOTS: '1', ...extra }
}
const FIRST = { HEAVY_RUN_FIRST: '1' }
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
const runs = run => / runs now /.test(run.err)
const waitLines = run => run.err.split('waiting for').length - 1
/** The run looked several more times and still waits (its own lines say so, so no clock is raced); it had `turns` turns before. */
async function staysWaiting(run, what, turns = 0) {
  const before = waitLines(run)
  const went = () => run.err.split(' runs now ').length - 1 > turns
  await until(() => went() || waitLines(run) >= before + 4, `${what}: more looks`)
  assert.equal(went(), false, `it must wait: ${what}`)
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
/** The slot held by this process, until the file is removed. */
const holdSlot = lock => writeFileSync(lock, JSON.stringify({ pid: process.pid, label: 'holder', cwd: 'C:/x', startedAt: new Date().toISOString(), beat: new Date().toISOString() }))
/**
 * A process id no process holds, for the tests that need an ended run's ticket. B1640 (remark 6): it was the id of a process that had
 * just ended, but Windows may give that id to a new process before the queue looks, and the ticket then reads as a live run's (a
 * test that fails now and then). This id is above every id Linux hands out (its most is 4,194,304) and far above those Windows reuses,
 * a multiple of 4 as Windows' ids are, and 8 digits as a ticket's name needs (one-at-a-time.mjs `pidOfTicket`). Checked not running.
 */
const NO_PID = 99_999_996
const endedPid = () => {
  assert.equal(tool.pidRuns(NO_PID), false, `no process may hold ${NO_PID}`)
  return NO_PID
}

/**
 * A process that runs this copy and stands still (its event loop too, as a process on a loaded PC does) at each of `stops` in turn:
 * '<written, moving or moved> <queue, settle or idle>', with ' after settle' only once it has written a settle-room ticket (its
 * first queue ticket comes at its start). It writes `<dir>/still-<n>` then, and goes on once the test writes `<dir>/go-<n>`.
 */
const STANDS = join(scratch, 'stands.mjs')
writeFileSync(STANDS, `
import { existsSync, writeFileSync } from 'node:fs'
import { runOneAtATime } from ${JSON.stringify(new URL('../tools/one-at-a-time.mjs', import.meta.url).href)}
const [dir, list, label, ...command] = process.argv.slice(2)
const stops = list.split(',')
let n = 0
let settled = false
process.exitCode = await runOneAtATime({ label, command, atTicket: (when, folder) => {
  const here = when + ' ' + folder.split('.').at(-1)
  if (here === 'written settle') settled = true
  const stop = stops[n]
  if (stop === undefined || here !== stop.replace(' after settle', '') || (stop.endsWith(' after settle') && !settled)) return
  const mine = n
  n += 1
  writeFileSync(dir + '/still-' + mine, settled ? 'after the settle room' : 'before it')
  while (!existsSync(dir + '/go-' + mine)) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20)
} })
`)
const stands = (lock, stops, label, command, extra = {}) => watch(spawn(process.execPath, [STANDS, dirname(lock), stops.join(','), label, ...command], { env: envFor(lock, extra), stdio: ['ignore', 'ignore', 'pipe'] }))
const flag = (dir, name) => writeFileSync(join(dir, name), '')

/**
 * Chat 1's case: S (a yield run) runs and gives way to the gate G; X comes after S has its place in the settle room (at once, or with
 * `startX`). `free` ends G. `stops`: where S stands still; `s` and `x`: other copies for S and X.
 */
async function sgsx({ stops = [], s = HELPER, x = HELPER, xNow = true, settleMs = '300', env = {} } = {}) {
  const lock = newLock()
  const dir = dirname(lock)
  const order = join(dir, 'order.txt')
  const note = name => `require('fs').appendFileSync(${JSON.stringify(order)}, '${name}')`
  const said = () => (existsSync(order) ? readFileSync(order, 'utf8') : '')
  const sCommand = node(`${note('S')}; setTimeout(() => process.exit(0), require('fs').readFileSync(${JSON.stringify(order)}, 'utf8') === 'S' ? 60000 : 100)`)
  const sEnv = { HEAVY_RUN_SETTLE_MS: settleMs, ...env }
  const run = stops.length === 0 ? start(lock, 'yield:s', sCommand, sEnv, s) : stands(lock, stops, 'yield:s', sCommand, sEnv)
  await until(() => said() === 'S', 'S at work')
  const gate = start(lock, 'test', node(`${note('G')}; setInterval(() => { if (require('fs').existsSync(${JSON.stringify(join(dir, 'free'))})) process.exit(0) }, 50)`), FIRST)
  await until(() => said() === 'SG' && jsonIn(settleRoomOf(lock)).length === 1, 'the give-way, and S in the settle room')
  const world = { lock, dir, run, gate, said, note, late: null }
  world.startX = () => (world.late = start(lock, 'check', node(note('X')), {}, x))
  world.free = () => flag(dir, 'free')
  world.ends = async () => {
    const all = [run, gate, world.late].filter(Boolean)
    assert.deepEqual(await Promise.all(all.map(one => one.done)), all.map(() => 0), all.map(one => one.err).join('\n'))
    assert.deepEqual([jsonIn(`${lock}.queue`), jsonIn(settleRoomOf(lock))], [[], []], 'no ticket left')
    return said()
  }
  if (xNow) {
    world.startX()
    await until(() => /waiting for test/.test(world.late.err), 'X waiting')
  }
  return world
}
/** S stands still at `stop` on its way back to the queue, while X looks several times with a free slot; then the order of all. */
async function heldAt(stop, setup = {}) {
  const world = await sgsx({ ...setup, stops: [stop] })
  world.free()
  await until(() => existsSync(join(world.dir, 'still-0')), 'S standing still')
  assert.equal(readFileSync(join(world.dir, 'still-0'), 'utf8'), 'after the settle room', 'on its way back to the queue')
  assert.equal(await world.gate.done, 0)
  await staysWaiting(world.late, `S stands still at ${stop}`)
  flag(world.dir, 'go-0')
  return world.ends()
}

test('fault 1: S stands still between the two steps of its move from the settle room to the queue: X, which came later, still waits (S, G, S, X)', { timeout: 60000 }, async () => {
  assert.equal(await heldAt('moving queue'), 'SGSX')
})

test('fault 2: S stands still while it writes its queue ticket on its way back: X neither goes first nor removes it (S, G, S, X)', { timeout: 60000 }, async () => {
  assert.equal(await heldAt('written queue after settle'), 'SGSX')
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

test('a run reads its unread tickets once more, after one pause for all of them; without the pause a reader reads each once; nothing but .json is a ticket', () => {
  const look = (outcomes, pause) => {
    const reads = []
    const names = Object.keys(outcomes)
    const found = ticketsIn(['/q'], {
      pause,
      list: () => [...names, `${names[0]}.7.beat`, `queue.${names[0]}.7-1.new`],
      read: file => {
        const name = basename(file)
        const next = outcomes[name][Math.min(reads.filter(one => one === name).length, outcomes[name].length - 1)]
        reads.push(name)
        if (next === 'ok') return ticketText(1)
        if (next === '') return ''
        throw Object.assign(new Error(next), { code: next })
      },
    })
    return { found: found.map(one => [one.name, one.info !== null]), reads }
  }
  const [a, b, c, d] = [1, 2, 3, 4].map(at => ticketName(at))
  const outcomes = { [a]: ['EBUSY', 'ok'], [b]: ['ok'], [c]: ['ENOENT', 'ok'], [d]: ['', 'ok'] }
  assert.deepEqual(look(outcomes, true), { found: [[a, true], [b, true], [c, true], [d, true]], reads: [a, b, c, d, a, c, d] })
  assert.deepEqual(look(outcomes, false), { found: [[a, false], [b, true], [d, false]], reads: [a, b, c, d] })
  assert.deepEqual(look({ [a]: ['EBUSY'], [b]: ['ENOENT'] }, true).found, [[a, false]], 'refused keeps its place, gone is none')
})

test('a ticket that cannot be read is never removed for it, and nobody goes before it: an ordinary run and a gate both wait; it counts as no gate for the give-way and the settle time', { timeout: 60000 }, async () => {
  for (const env of [{}, FIRST]) {
    const lock = newLock()
    const file = put(`${lock}.queue`, ticketName(Date.now() - 5000), '')
    holdSlot(lock)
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

test('an unread ticket never moves another run back: with S (gave way), X and an unread U that came 30 minutes or more after both, X still waits for S', { timeout: 30000 }, async () => {
  const now = Date.now()
  const at = minutes => now - minutes * 60_000
  const s = orderEntry(ticketName(at(50), 1), { order: ORDER_MARK, gaveWay: 1 })
  const x = orderEntry(ticketName(at(45), 2), { order: ORDER_MARK })
  const u = orderEntry(ticketName(at(10), 3), null)
  assert.deepEqual(queueOrder([s, x, u]).map(one => one.name), [x, u, s].map(one => one.name), 'as a gate U moves S behind X')
  assert.equal(aheadOf([s, x, u], x.name, false), 1, 'X waits for S')
  assert.equal(aheadOf([s, x, u], s.name, false), 2, 'S waits too: U may be a gate')
  assert.equal(aheadOf([s, x, { ...u, unknown: false, first: false }], s.name, false), 0, 'once U can be read, S goes')
  const lock = newLock()
  const files = [put(`${lock}.queue`, ticketName(at(50)), ticketText(at(50), { gaveWay: 1 })), put(`${lock}.queue`, ticketName(at(10)), '')]
  const run = start(lock, 'check', node(''), { HEAVY_RUN_CAME_AT: String(at(45)) })
  await staysWaiting(run, 'S came first')
  for (const file of files) rmSync(file)
  assert.equal(await run.done, 0)
})

test('a run mends its own damaged ticket: an ordinary run and a later gate never wait on each other for it', { timeout: 60000 }, async () => {
  const lock = newLock()
  holdSlot(lock)
  const came = Date.now() - 5 * 60_000
  const ordinary = start(lock, 'ordinary', node(''), { HEAVY_RUN_CAME_AT: String(came) })
  const ticket = join(`${lock}.queue`, ticketName(came, ordinary.child.pid))
  await until(() => existsSync(ticket) && waitLines(ordinary) > 0, 'the ordinary run in the queue')
  const gate = start(lock, 'test', node(''), FIRST)
  await until(() => waitLines(gate) > 0, 'the gate waiting')
  writeFileSync(ticket, '')
  rmSync(lock)
  await until(() => runs(ordinary) && runs(gate), 'both runs going')
  assert.deepEqual(await Promise.all([ordinary.done, gate.done]), [0, 0])
})

test('a run mends its own damaged ticket: a settling run and a gate never wait on each other for its room ticket', { timeout: 60000 }, async () => {
  const world = await sgsx({ xNow: false })
  const second = start(world.lock, 'test', node(world.note('T')), FIRST)
  await until(() => waitLines(second) > 0, 'the second gate waiting')
  const [name] = jsonIn(settleRoomOf(world.lock))
  writeFileSync(join(settleRoomOf(world.lock), name), '')
  world.free()
  await until(() => world.said() === 'SGTS', 'the second gate and then S')
  assert.equal(await second.done, 0)
  assert.equal(await world.ends(), 'SGTS')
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
    await until(() => runs(run), `${label}: its turn, with every dead ticket gone`)
    assert.equal(await run.done, 0, label)
    assert.deepEqual(files.filter(file => existsSync(file)), [], label)
  }
})

test('a ticket with an old beat is read again before it is removed: one its run has beaten meanwhile stands', () => {
  const lock = newLock()
  const at = Date.now() - 60_000
  const old = ticketText(at, { beat: new Date(Date.now() - BEAT_STALE_MS - 60_000).toISOString() })
  const file = put(`${lock}.queue`, ticketName(at), ticketText(at))
  const seen = { file, raw: old, info: JSON.parse(old) }
  assert.equal(copyStands(ticketName(at), seen), true)
  assert.ok(existsSync(file))
  writeFileSync(file, old)
  assert.equal(copyStands(ticketName(at), seen), false)
  assert.equal(existsSync(file), false)
})

test('a process that ends between the two steps of its move: both its tickets go, and X goes', { timeout: 60000 }, async () => {
  const world = await sgsx({ stops: ['moving queue'] })
  world.free()
  await until(() => existsSync(join(world.dir, 'still-0')), 'S standing still with both tickets')
  assert.deepEqual([jsonIn(`${world.lock}.queue`).length, jsonIn(settleRoomOf(world.lock)).length], [2, 1], 'S in both, X in the queue')
  await staysWaiting(world.late, 'S is ahead by both tickets')
  world.run.child.kill('SIGKILL')
  assert.equal(await world.late.done, 0)
  assert.equal(world.said(), 'SGX')
  assert.deepEqual([jsonIn(`${world.lock}.queue`), jsonIn(settleRoomOf(world.lock))], [[], []])
})

test('a process that ends while it writes a new ticket: what it wrote is no ticket, and the next run clears it, as every .beat file of an ended process in the queue and both rooms; a live process\'s stays', { timeout: 60000 }, async () => {
  const lock = newLock()
  const dir = dirname(lock)
  const run = stands(lock, ['written queue'], 'check', node(''))
  await until(() => existsSync(join(dir, 'still-0')), 'the run standing still')
  assert.equal(readdirSync(newTicketsOf(lock)).length, 1)
  assert.deepEqual(readdirSync(`${lock}.queue`), [], 'nothing in the queue itself, under any name')
  run.child.kill('SIGKILL')
  await run.done
  const ended = endedPid()
  const rooms = [`${lock}.queue`, idleRoomOf(lock), settleRoomOf(lock)]
  const left = rooms.map(room => put(room, `${ticketName(1, ended)}.${ended}.beat`, 'x'))
  const live = put(`${lock}.queue`, `${ticketName(2)}.${process.pid}.beat`, 'x')
  assert.equal(await start(lock, 'next', node('')).done, 0)
  assert.deepEqual(readdirSync(newTicketsOf(lock)), [])
  assert.deepEqual([...left.map(file => existsSync(file)), existsSync(live)], [false, false, false, true])
})

test('a beat of a slot\'s lock that Windows refuses leaves no .beat file beside it', onWindows, async () => {
  const lock = newLock()
  // This copy, which says so when the rename of a beat is refused: a handle that shares no deletes refuses each one while it is open.
  const helper = copyOf(readFileSync(HELPER, 'utf8'), [['    // A reader may hold the lock: nothing stays beside it', "    if (file === lockPath()) writeFileSync(process.env.TICKET_TEST_DIR + '/refused', '')\n    // A reader may hold the lock: nothing stays beside it"]])
  const run = start(lock, 'check', [...node("const f = process.argv[1]; setInterval(() => { if (require('fs').existsSync(f)) process.exit(0) }, 20)"), join(dirname(lock), 'free')], { HEAVY_RUN_BEAT_MS: '20' }, helper)
  await until(() => runs(run) && existsSync(lock), 'the run holding its slot')
  const close = await holdOpen(lock, 'ReadWrite')
  // A refusal before the handle was open (a reader of the moment) does not count.
  rmSync(join(dirname(lock), 'refused'), { force: true })
  await until(() => existsSync(join(dirname(lock), 'refused')), 'a refused beat')
  flag(dirname(lock), 'free')
  assert.equal(await run.done, 0)
  assert.deepEqual(readdirSync(dirname(lock)).filter(name => name.endsWith('.beat')), [])
  await close()
})

/** A run in this process that waits for a held slot; `atTicket` as given. `stop` ends it as a stop signal does. */
function waiting(lock, { env = {}, ...more } = {}) {
  holdSlot(lock)
  const said = []
  const signals = new EventEmitter()
  const done = runOneAtATime({ label: 'check', command: node(''), cwd: scratch, env: envFor(lock, env), signals, say: line => said.push(line), fence: async () => ({ fenced: false, why: 'a test' }), ...more })
  return { said, done, stop: () => { signals.emit('SIGTERM'); return done } }
}

test('whatever is refused beside the queue, a run has its ticket at once: the write refused, or the rename', { timeout: 30000 }, async () => {
  const refuse = () => { throw Object.assign(new Error('refused'), { code: 'EPERM' }) }
  for (const [what, atTicket] of [['write', undefined], ['rename', refuse]]) {
    const lock = newLock()
    // A file where the folder of new tickets should be: nothing can be written there.
    if (what === 'write') writeFileSync(newTicketsOf(lock), '')
    const run = waiting(lock, { atTicket, env: { HEAVY_RUN_POLL_MS: '600000' } })
    await until(() => run.said.some(line => /waiting for holder/.test(line)), 'the run waiting')
    const [name] = jsonIn(`${lock}.queue`)
    assert.equal(JSON.parse(readFileSync(join(`${lock}.queue`, name), 'utf8')).label, 'check', what)
    if (what === 'rename') assert.deepEqual(readdirSync(newTicketsOf(lock)), [], 'nothing stays beside the queue')
    // Its poll is ten minutes.
    await run.stop()
  }
  const lock = newLock()
  const run = waiting(lock, { atTicket: refuse })
  await until(() => run.said.length > 2, 'more looks, each with a refused rename')
  rmSync(lock)
  assert.equal(await run.done, 0)
})

test('when a run ends it removes its ticket by its name, whatever the ticket holds', { timeout: 30000 }, async () => {
  const lock = newLock()
  const run = waiting(lock, { env: { HEAVY_RUN_POLL_MS: '600000' } })
  await until(() => run.said.some(line => /waiting for holder/.test(line)), 'the run waiting, its next look ten minutes away')
  const ticket = join(`${lock}.queue`, jsonIn(`${lock}.queue`)[0])
  writeFileSync(ticket, '{damaged')
  await run.stop()
  assert.equal(existsSync(ticket), false)
})

/** Holds `file` open as another program does, sharing only `share` (.NET's FileShare), until `close`. */
async function holdOpen(file, share) {
  const stop = join(scratch, `close-${++counter}`)
  const quoted = text => `'${text.replaceAll("'", "''")}'`
  const child = spawn('powershell', ['-NoProfile', '-NonInteractive', '-Command', `$f = $null; while ($null -eq $f) { try { $f = [System.IO.File]::Open(${quoted(file)}, 'Open', 'Read', '${share}') } catch { Start-Sleep -Milliseconds 10 } }; [Console]::Out.WriteLine('open'); while (-not (Test-Path ${quoted(stop)})) { Start-Sleep -Milliseconds 50 }; $f.Close()`], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true })
  running.add(child)
  const closed = new Promise(resolve => child.on('close', () => { running.delete(child); resolve() }))
  await new Promise(resolve => child.stdout.once('data', resolve))
  return async () => {
    writeFileSync(stop, '')
    await closed
  }
}

test('another program holds the new file open, sharing reads only or reads and writes: a gate has its ticket, keeps waiting, and ends with 0', onWindows, async () => {
  for (const share of ['Read', 'ReadWrite', 'None']) {
    const lock = newLock()
    holdSlot(lock)
    const gate = stands(lock, ['written queue'], 'test', node(''), FIRST)
    await until(() => existsSync(join(dirname(lock), 'still-0')), 'the gate with its new file')
    const [name] = readdirSync(newTicketsOf(lock))
    const close = await holdOpen(join(newTicketsOf(lock), name), share)
    flag(dirname(lock), 'go-0')
    await until(() => waitLines(gate) > 0, `${share}: the gate waiting`)
    assert.equal(jsonIn(`${lock}.queue`).length, 1, `${share}: its ticket is in the queue`)
    // The held file is still there under its name: each beat goes through under a name of its own.
    const beatOf = () => { try { return JSON.parse(readFileSync(join(`${lock}.queue`, jsonIn(`${lock}.queue`)[0]), 'utf8')).beat } catch { return null } }
    let seen = null
    await until(() => (seen = beatOf()) !== null, 'its ticket read')
    await until(() => ![null, seen].includes(beatOf()), `${share}: a later beat while the first file is still held`)
    rmSync(lock)
    assert.equal(await gate.done, 0, `${share}: ${gate.err}`)
    await close()
  }
})

test('a run whose ticket cannot be put in its place looks again soon, not after a whole poll, and has it once it can', { timeout: 30000 }, async () => {
  const lock = newLock()
  const came = Date.now()
  // A folder under the ticket's name: neither the rename nor a new file can take its place.
  const inTheWay = join(`${lock}.queue`, ticketName(came))
  mkdirSync(inTheWay, { recursive: true })
  // A poll of ten minutes: only the short looks of a run without its ticket can do this.
  const run = waiting(lock, { env: { HEAVY_RUN_POLL_MS: '600000', HEAVY_RUN_CAME_AT: String(came) } })
  await until(() => run.said.length > 2, 'more looks')
  rmdirSync(inTheWay)
  await until(() => existsSync(inTheWay) && readFileSync(inTheWay, 'utf8').includes('"check"'), 'its ticket')
  await run.stop()
  assert.equal(existsSync(inTheWay), false)
})

test('the hand-off holder says it holds its place only once its ticket is there, and tries at every look', { timeout: 30000 }, async () => {
  const lock = newLock()
  const at = Date.now()
  const inTheWay = join(`${lock}.queue`, ticketName(at))
  mkdirSync(inTheWay, { recursive: true })
  const stop = join(dirname(lock), 'stop')
  const said = []
  let looks = 0
  const done = holdPlace({ at, until: stop, env: envFor(lock), lookMs: 20, watch: 1, runs: () => { looks += 1; return true }, signals: new EventEmitter(), say: line => said.push(line) })
  await until(() => looks > 5, 'several looks')
  assert.deepEqual(said, [], 'no word without its ticket')
  rmdirSync(inTheWay)
  await until(() => said.length === 1, 'its word, long before its beat at 60 s')
  assert.match(said[0], /holds the landing's place/)
  assert.equal(JSON.parse(readFileSync(inTheWay, 'utf8')).first, true)
  flag(dirname(lock), 'stop')
  assert.equal(await done, 'the landing let go')
  assert.equal(existsSync(inTheWay), false)
})

test('a move whose new ticket seems not there and cannot be removed: the run keeps it in mind and removes it at its next look, also when a gate came', { timeout: 60000 }, async () => {
  // This copy, with the two refusals of chat 1's review once, at S's first queue ticket after its give-way; then it stands still.
  const s = copyOf(readFileSync(HELPER, 'utf8'), [
    ['    there() {\n', `    there() {\n      if (folder.endsWith('.queue') && gaveWay?.times > 0 && refusedMoves === 0) {\n        refusedMoves = 1\n        ${holdCode('there')}\n        return false\n      }\n`],
    ['    leave: () => removeFile(file),', "    leave: () => (folder.endsWith('.queue') && gaveWay?.times > 0 && refusedMoves === 1 ? ((refusedMoves = 2), false) : removeFile(file)),"],
    ['let newTickets = 0\n', 'let newTickets = 0\nlet refusedMoves = 0\n'],
  ])
  const world = await sgsx({ s, xNow: false })
  flag(world.dir, 'hold-there')
  world.free()
  await until(() => existsSync(join(world.dir, 'held-there')), 'S at its refused move')
  const mine = folder => jsonIn(folder).filter(name => name.endsWith(`-${String(world.run.child.pid).padStart(8, '0')}.json`)).length
  assert.deepEqual([mine(`${world.lock}.queue`), mine(settleRoomOf(world.lock))], [1, 1])
  const gate = put(`${world.lock}.queue`, ticketName(Date.now()), ticketText(Date.now(), { first: true }))
  flag(world.dir, 'let-there')
  await until(() => mine(`${world.lock}.queue`) === 0, 'the queue ticket of the failed move gone while the gate waits')
  assert.equal(mine(settleRoomOf(world.lock)), 1, 'S in the room')
  rmSync(gate)
  assert.equal(await world.ends(), 'SGS')
})

/** S in the queue with a held slot after its give-way (`env`: its linger; `stops`: where it stands still); `both` gives its tickets as '<queue>,<room>'. */
async function backInQueue(env, stops = []) {
  const lock = newLock()
  const order = join(dirname(lock), 'order.txt')
  const left = join(dirname(lock), 'left.txt')
  const launch = stops.length === 0 ? start : (at, ...more) => stands(at, stops, ...more)
  const run = launch(lock, 'yield:s', node(`const fs = require('fs'); fs.appendFileSync(${JSON.stringify(order)}, 'S'); const again = fs.readFileSync(${JSON.stringify(order)}, 'utf8') !== 'S'; if (again) fs.writeFileSync(${JSON.stringify(left)}, String(fs.readdirSync(${JSON.stringify(settleRoomOf(lock))}).filter(name => name.endsWith('.json')).length)); setTimeout(() => process.exit(0), again ? 50 : 60000)`), { HEAVY_RUN_SETTLE_MS: '300', ...env })
  await until(() => existsSync(order), 'S at work')
  const mine = folder => jsonIn(folder).filter(name => name.endsWith(`-${String(run.child.pid).padStart(8, '0')}.json`))
  const both = () => `${mine(`${lock}.queue`).length},${mine(settleRoomOf(lock)).length}`
  const newGate = () => put(`${lock}.queue`, ticketName(Date.now()), ticketText(Date.now(), { first: true }))
  const gate = newGate()
  await until(() => both() === '0,1', 'S in the settle room')
  holdSlot(lock)
  rmSync(gate)
  return { lock, run, mine, both, newGate, order, left }
}

test('after its move to the queue a run keeps its room ticket for the linger (1 s); a gate sends it back, with one ticket in all, and its turn takes both', { timeout: 60000 }, async () => {
  assert.equal(MOVE_LINGER_MS, 1000)
  // A linger longer than the test: every state stays until the test changes it.
  const s = await backInQueue({ HEAVY_RUN_LINGER_MS: '600000' })
  for (let round = 1; round <= 2; round += 1) {
    await until(() => s.both() === '1,1', 'both tickets')
    await staysWaiting(s.run, 'the slot is held', 1)
    assert.equal(s.both(), '1,1', 'within the linger')
    assert.equal(s.mine(`${s.lock}.queue`)[0], s.mine(settleRoomOf(s.lock))[0], 'the same name: its place does not change')
    const gate = s.newGate()
    await until(() => s.both() === '0,1', 'back in the room, out of the queue at once')
    rmSync(gate)
  }
  await until(() => s.both() === '1,1', 'both tickets again')
  rmSync(s.lock)
  assert.equal(await s.run.done, 0, s.run.err)
  assert.equal(readFileSync(s.order, 'utf8'), 'SS')
  assert.equal(readFileSync(s.left, 'utf8'), '0', 'its room ticket went before its command started')
  assert.equal(s.both(), '0,0')
})

test('when the linger is over the room ticket goes', { timeout: 60000 }, async () => {
  const s = await backInQueue({ HEAVY_RUN_LINGER_MS: '1' })
  await until(() => s.both() === '1,0', 'the room ticket gone')
  rmSync(s.lock)
  assert.equal(await s.run.done, 0, s.run.err)
})

test('a run whose queue ticket cannot be put back keeps its room ticket, also after the linger: others always see one of the two', { timeout: 60000 }, async () => {
  const s = await backInQueue({ HEAVY_RUN_LINGER_MS: '1' }, ['moved queue'])
  await until(() => existsSync(join(dirname(s.lock), 'still-0')), 'S at the end of the look that moved it')
  assert.equal(s.both(), '1,1')
  // Its queue ticket is gone, and a folder under its name keeps every new one out.
  const name = s.mine(`${s.lock}.queue`)[0]
  const inQueue = join(`${s.lock}.queue`, name)
  const inRoom = join(settleRoomOf(s.lock), name)
  rmSync(inQueue)
  mkdirSync(inQueue)
  flag(dirname(s.lock), 'go-0')
  await staysWaiting(s.run, 'the slot is held', 1)
  assert.equal(JSON.parse(readFileSync(inRoom, 'utf8')).label, 'yield:s', 'its room ticket is still there')
  rmdirSync(inQueue)
  await until(() => s.both() === '1,0', 'its queue ticket back, and then the room ticket gone')
  rmSync(s.lock)
  assert.equal(await s.run.done, 0, s.run.err)
})

test('a failed move from the queue to the room: the run keeps its queue ticket, and moves once it can', { timeout: 60000 }, async () => {
  const s = await backInQueue({ HEAVY_RUN_LINGER_MS: '1' })
  await until(() => s.both() === '1,0', 'S in the queue alone')
  const name = s.mine(`${s.lock}.queue`)[0]
  const inRoom = join(settleRoomOf(s.lock), name)
  mkdirSync(inRoom)
  const gate = s.newGate()
  await staysWaiting(s.run, 'the slot is held, and a gate waits', 1)
  // A ticket that is not written for 5 minutes counts as gone: while the move fails, the run goes on writing this one.
  const beatOf = () => { try { return JSON.parse(readFileSync(join(`${s.lock}.queue`, name), 'utf8')).beat } catch { return null } }
  let seen = null
  await until(() => (seen = beatOf()) !== null, 'its queue ticket read')
  await until(() => ![null, seen].includes(beatOf()), 'a later beat of its queue ticket')
  assert.equal(JSON.parse(readFileSync(join(`${s.lock}.queue`, name), 'utf8')).label, 'yield:s', 'its queue ticket is still there')
  rmdirSync(inRoom)
  await until(() => s.both() === '0,1', 'S in the room alone')
  assert.equal(JSON.parse(readFileSync(inRoom, 'utf8')).label, 'yield:s')
  rmSync(gate)
  await until(() => s.both() === '1,0', 'back in the queue')
  rmSync(s.lock)
  assert.equal(await s.run.done, 0, s.run.err)
})

test('an idle run is never out of sight while it stands in the queue for its one look: its ticket in the idle room stays', { timeout: 30000 }, async () => {
  const lock = newLock()
  const run = stands(lock, ['written queue'], 'idle:job', node(''))
  await until(() => existsSync(join(dirname(lock), 'still-0')), 'the idle run on its way to the queue')
  assert.equal(jsonIn(idleRoomOf(lock)).length, 1)
  assert.deepEqual(readTestQueue({ tool, env: envFor(lock) }).map(one => [one.label, one.idle]), [['idle:job', true]], 'the board sees it once')
  flag(dirname(lock), 'go-0')
  assert.equal(await run.done, 0)
  assert.deepEqual([jsonIn(idleRoomOf(lock)), jsonIn(`${lock}.queue`)], [[], []])
})

test('the board\'s view shows a run once while both its tickets exist, and while it moves between the view\'s reads; it reads an unread ticket once per listing, without a pause', () => {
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
  let reads = 0
  const read = (file, ...more) => {
    if (basename(file) !== ticketName(at)) return readFileSync(file, ...more)
    reads += 1
    throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' })
  }
  assert.deepEqual(view({ read }), [])
  assert.equal(reads, 2, 'the queue is listed twice')
})

test('old copy waiting, new run moving: an old copy that read the queue before the move and the room after it still finds S, by the linger alone', withOld, async () => {
  const x = oldCopy(BEFORE, [['const order = [...queueOf(queue), ...queueOf(settleRoomOf(file))]', `const oldQueue = queueOf(queue); ${holdCode('x')} const order = [...oldQueue, ...queueOf(settleRoomOf(file))]`]])
  // S stands still before its queue ticket is there, and again at the end of the look that moved it, before it takes the free slot.
  const world = await sgsx({ stops: ['written queue after settle', 'moved queue'], x, xNow: false })
  world.free()
  await until(() => existsSync(join(world.dir, 'still-0')), 'S before its move')
  assert.equal(await world.gate.done, 0)
  flag(world.dir, 'hold-x')
  world.startX()
  await until(() => existsSync(join(world.dir, 'held-x')), 'X between its two reads, with the slot free')
  flag(world.dir, 'go-0')
  await until(() => existsSync(join(world.dir, 'still-1')), 'S moved, with the slot not taken')
  flag(world.dir, 'let-x')
  await staysWaiting(world.late, 'the old copy finds S in the room')
  flag(world.dir, 'go-1')
  assert.equal(await world.ends(), 'SGSX')
})

test('old copy waiting, new run standing still in its move or while it writes: the copy of before waits and removes neither ticket', withOld, async () => {
  assert.equal(await heldAt('moving queue', { x: oldCopy(BEFORE) }), 'SGSX')
  assert.equal(await heldAt('written queue after settle', { x: oldCopy(BEFORE) }), 'SGSX')
})

test('old run writing, new run waiting: a half-written ticket of the copy of before is not removed by a run of this copy, which waits for it (S, G, S, X)', withOld, async () => {
  const s = oldCopy(BEFORE, [['    writeSync(fd, text)', `    if (text.includes('"gaveWay"') && !file.includes('.settle')) ${holdCode('s')}\n    writeSync(fd, text)`]])
  const world = await sgsx({ s })
  flag(world.dir, 'hold-s')
  world.free()
  await until(() => existsSync(join(world.dir, 'held-s')), 'S with a half-written queue ticket')
  assert.equal(await world.gate.done, 0)
  await staysWaiting(world.late, 'S is writing its ticket')
  flag(world.dir, 'let-s')
  assert.equal(await world.ends(), 'SGSX')
})

test('both old copies wait for a run that has both tickets, longer if need be, and remove neither; a new ticket being written is nothing to them', withOld, async () => {
  for (const commit of [BEFORE, BEFORE_ROOM]) {
    const lock = newLock()
    const at = Date.now() - 5000
    const text = ticketText(at, { gaveWay: 1 })
    const files = [put(`${lock}.queue`, ticketName(at), text), put(settleRoomOf(lock), ticketName(at), text)]
    const beside = put(newTicketsOf(lock), `heavy.lock.queue.${ticketName(at)}.${process.pid}-1.new`, text)
    const run = start(lock, 'check', node(''), {}, oldCopy(commit))
    await staysWaiting(run, commit)
    assert.deepEqual(files.map(file => existsSync(file)), [true, true], commit)
    for (const file of files) rmSync(file)
    assert.equal(await run.done, 0, commit)
    assert.ok(existsSync(beside), `${commit} left the new ticket alone`)
  }
})

test('B1772: the board\'s view ranks a settling run with the queue: one that first came before a queued ordinary run shows ahead of it (X at t1 in the queue, S at t0 in the settle room, no gate ticket)', () => {
  const lock = newLock()
  const t0 = Date.now() - 60_000
  const t1 = t0 + 30_000
  put(`${lock}.queue`, ticketName(t1, 2), ticketText(t1, { pid: 2, label: 'X' }))
  put(settleRoomOf(lock), ticketName(t0, 1), ticketText(t0, { pid: 1, label: 'S', gaveWay: 1 }))
  const view = readTestQueue({ tool, env: { HEAVY_RUN_LOCK: lock }, runs: () => true })
  assert.deepEqual(view.map(one => [one.label, one.ahead, one.settles === true]), [['S', 0, true], ['X', 1, false]], 'the run that settles goes first, and keeps its settles mark')
})
