// One heavy run at a time on this PC (2026-10-25): tools/one-at-a-time.mjs. Every test uses a lock file of its own in a
// temporary folder (HEAVY_RUN_LOCK) and a short poll, and none holds a lock for long. The same cases are in the game's
// tests (tests/tools/oneAtATime.test.mjs).
import '../src/gitEnv.mjs' // first (F125)
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { after } from 'node:test'
import { fileURLToPath } from 'node:url'
import { allEndSeen, queueLeftovers } from './helpers/queueLeftovers.mjs'
import { BEAT_STALE_MS, DEFAULT_SLOTS, FIRST_LEAD_MS, HAND_OFF_LABEL, HOLD_MAX_MS, lockNames, MAX_AGE_MS, ORDER_MARK, TICKET_MAX_AGE_MS, aheadOf, gateWaits, giveWayLookOf, givesWay, idleRoomOf, isIdleRun, markOf, orderEntry, pidRuns, queueOrder, runOneAtATime, slotPath, slotsOf, whyStale, settleRoomOf } from '../tools/one-at-a-time.mjs'

const HELPER = fileURLToPath(new URL('../tools/one-at-a-time.mjs', import.meta.url))
const scratch = mkdtempSync(join(tmpdir(), 'heavy-run-test-'))
const running = new Set()
let counter = 0

// The flags plan: this file's end, its all-end file and the preload that notes every start it makes (test/helpers/queueLeftovers.mjs).
const leftovers = queueLeftovers(scratch)
const ALL_END = leftovers.allEnd
after(() => leftovers.atEnd({ running }))

/** A lock path in a folder of its own, which exists (the first test makes one that does not). */
function newLock() {
  const folder = join(scratch, `lock-${++counter}`)
  mkdirSync(folder)
  return join(folder, 'heavy.lock')
}

/**
 * The environment of a run: this test's lock, a short poll and say, and no HEAVY_RUN_HELD (npm test itself sets it) and no
 * HEAVY_RUN_FIRST (a landing's gate sets it, F14: the runs of this test are ordinary unless a case says otherwise).
 */
function envFor(lock, extra = {}) {
  // Hotfix (2026-11-27): no fence of the run around this test (a gate inside the live fence gives HEAVY_RUN_PRIORITY, _MASK, _CORES).
  const { HEAVY_RUN_HELD: _held, HEAVY_RUN_FIRST: _first, HEAVY_RUN_PRIORITY: _priority, HEAVY_RUN_MASK: _mask, HEAVY_RUN_CORES: _cores, ...plain } = process.env
  // One slot unless a test asks for more: the older cases are about one run at a time.
  // NODE_OPTIONS: every Node process of the run notes its start (the end of this file looks for those that still run).
  return { ...plain, NODE_OPTIONS: leftovers.nodeOptions, HEAVY_RUN_LOCK: lock, HEAVY_RUN_POLL_MS: '50', HEAVY_RUN_SAY_MS: '200', HEAVY_RUN_SLOTS: '1', ...extra }
}

/** Starts the helper as the package scripts do; `done` resolves to its exit code and what it wrote. */
function start(lock, label, command, extra = {}, cwd = undefined) {
  const child = spawn(process.execPath, [HELPER, label, '--', ...command], { env: envFor(lock, extra), cwd, stdio: ['ignore', 'pipe', 'pipe'] })
  running.add(child)
  const run = { child, label, out: '', err: '' }
  child.stdout.on('data', (data) => (run.out += data))
  child.stderr.on('data', (data) => (run.err += data))
  run.done = new Promise((resolve) =>
    child.on('close', (code) => {
      running.delete(child)
      resolve({ code, out: run.out, err: run.err })
    }),
  )
  return run
}

async function until(check, what, ms = 15000) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    const found = await check()
    if (found) return found
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  assert.fail(`timed out waiting for ${what}`)
}

/** What `runs` ended with, within `ms`: one that has not ended by then fails the test, named (nothing is stopped here). */
async function ends(runs, ms = 15000) {
  let timer = null
  const late = new Promise((resolve) => { timer = setTimeout(() => resolve(null), ms) })
  const all = await Promise.race([Promise.all(runs.map((run) => run.done)), late])
  clearTimeout(timer)
  if (all === null) assert.fail(`not ended within ${ms / 1000} s: ${runs.filter((run) => run.child.exitCode === null).map((run) => run.label).join(', ')}`)
  return all
}

const lockText = (over = {}) => JSON.stringify({ pid: process.pid, label: 'someone', cwd: 'C:/elsewhere', startedAt: new Date().toISOString(), ...over })
const node = (code) => ['node', '-e', code]
const quick = node("console.log('ran')")

/**
 * Code that runs until `file` is there, or this file's end (`allEnd`); also until its folder is gone, or for 2 minutes: after a failed
 * test nothing else ends it.
 */
const untilThere = (file, allEnd = ALL_END) => `const { existsSync } = require('fs'); const until = ${JSON.stringify(file)}; const end = Date.now() + 120000; const t = setInterval(() => { if (existsSync(until) || ${allEndSeen(allEnd)} || !existsSync(require('path').dirname(until)) || Date.now() > end) clearInterval(t) }, 100)`

/** A command that runs until the file `flag` is there, or this file's end; also until its folder is gone, or for 2 minutes, so it never stays behind. */
const untilFlag = (flag, allEnd = ALL_END) => [...node(`const { existsSync } = require('fs'); const f = process.argv[1]; const end = Date.now() + 120000; (function look() { if (existsSync(f) || ${allEndSeen(allEnd)} || !existsSync(require('path').dirname(f)) || Date.now() > end) return; setTimeout(look, 20) })()`), flag]

/**
 * Starts a run that beats every 200 ms, and answers the lock as its run decided and after two beats, and how the run ended. Its command
 * ends only then, or once the 30 s are over, so all that time is for the beats: one of 1.5 s was over, and its lock gone, long before
 * a wait of 5 s (one-check's go-live, 2026-11-30). Not counted: the lock that still says `taking`, whose next text (the run decided,
 * test-slots) has a new beat time too.
 */
async function beating() {
  const lock = newLock()
  const flag = join(scratch, `beating-${++counter}`)
  const run = start(lock, 'beating', untilFlag(flag), { HEAVY_RUN_BEAT_MS: '200' })
  const beats = []
  let ended = null
  let text = 'not there yet'
  const look = () => {
    try {
      text = readFileSync(lock, 'utf8')
      const info = JSON.parse(text)
      if (info.taking === undefined && !beats.some((one) => one.beat === info.beat)) beats.push(info)
    } catch (error) {
      text = `it cannot be read (${error.code ?? error.message})`
    }
    return beats.length >= 3
  }
  try {
    const until30 = Date.now() + 30_000
    while (!look()) {
      if (Date.now() > until30) assert.fail(`${Math.max(0, beats.length - 1)} of 2 beats in 30 s; the lock: ${text}; the run: ${run.err.trim()}`)
      await new Promise((done) => setTimeout(done, 20))
    }
  } finally {
    // Also when it failed: the run has ended before the file's own end, which removes the folder with the flag. Two commands that had not
    // looked yet stayed behind for a night, and kept their test file from ending (2026-12-01).
    writeFileSync(flag, '')
    let timer = null
    ended = await Promise.race([run.done, new Promise((done) => { timer = setTimeout(() => done({ code: 'not ended in 15 s' }), 15_000) })])
    clearTimeout(timer)
  }
  return { lock, beats, ended }
}

function fixture(name, text) {
  const file = join(scratch, name)
  writeFileSync(file, text)
  return file
}

test('a run takes the lock while its command runs, and gives it back', async () => {
  const lock = join(scratch, 'not-there-yet', 'deeper', 'heavy.lock')
  const result = await start(lock, 'gate', node("console.log(JSON.stringify({ lock: JSON.parse(require('fs').readFileSync(process.env.HEAVY_RUN_LOCK, 'utf8')), held: process.env.HEAVY_RUN_HELD }))")).done
  assert.equal(result.code, 0)
  const seen = JSON.parse(result.out)
  assert.equal(seen.held, '1')
  assert.equal(seen.lock.label, 'gate')
  assert.equal(seen.lock.cwd, process.cwd())
  assert.ok(Number.isInteger(seen.lock.pid) && seen.lock.pid > 0)
  assert.ok(Math.abs(Date.now() - Date.parse(seen.lock.startedAt)) < 60000)
  assert.equal(existsSync(lock), false)
})

test('a second run waits until the first has ended, and says who it waits for', { timeout: 60000 }, async () => {
  const lock = newLock()
  const free = join(scratch, `free-${++counter}.txt`)
  // The first ends once the test has seen the second wait, never by its own clock (700 ms: on a busy PC the second came after it).
  const first = start(lock, 'first', node(`process.on('exit', () => console.log(Date.now())); ${untilThere(free)}`))
  let second = null
  try {
    await until(() => existsSync(lock), 'the first run to take the lock')
    second = start(lock, 'second', node('console.log(Date.now())'))
    await until(() => /waiting for first/.test(second.err) || second.out !== '', 'the second run waiting for the first')
    assert.equal(second.out, '', `the second command ran while the first still ran: ${second.err.trim()}`)
  } finally {
    // Also when it failed: the first run ends now, never after its 2 minutes.
    writeFileSync(free, '')
  }
  const [one, two] = await ends([first, second])
  assert.equal(one.code, 0)
  assert.equal(two.code, 0)
  assert.ok(Number(two.out) >= Number(one.out), 'the second command ran only after the first one was done')
  assert.match(two.err, /waiting for first in .+ \(since \d\d:\d\d\)/)
  assert.equal(existsSync(lock), false)
})

test('F14: a first-class run (HEAVY_RUN_FIRST=1, a landing\'s gate) goes ahead of the ordinary runs waiting, and every run says when it runs', async () => {
  const lock = newLock()
  writeFileSync(lock, lockText())
  const first = start(lock, 'first', node('console.log(Date.now())'))
  await until(() => /waiting for/.test(first.err), 'the first ordinary run waiting')
  const second = start(lock, 'second', node('console.log(Date.now())'))
  await until(() => /waiting for/.test(second.err), 'the second ordinary run waiting')
  const gate = start(lock, 'gate', node('console.log(Date.now())'), { HEAVY_RUN_FIRST: '1' })
  await until(() => /waiting for/.test(gate.err), 'the gate waiting')
  rmSync(lock)
  const [one, two, three] = await Promise.all([first.done, second.done, gate.done])
  assert.deepEqual([one.code, two.code, three.code], [0, 0, 0])
  assert.ok(Number(three.out) <= Number(one.out) && Number(three.out) <= Number(two.out), 'the gate ran before both ordinary runs that came earlier')
  assert.ok(Number(one.out) <= Number(two.out), 'the ordinary runs keep their order')
  assert.match(three.err, /one-at-a-time: gate runs now \(waited \d+ s\)/)
  assert.match(one.err, /one-at-a-time: first runs now \(waited \d+ s\)/)
  // The pure order (F39): tickets a few seconds apart, the two first-class ones go before the ordinary ones that came just before.
  const name = (seconds) => `${String(Date.parse('2026-11-21T10:00:00Z') + seconds * 1000).padStart(15, '0')}-00000001.json`
  const order = [{ name: name(0), first: false }, { name: name(1), first: false }, { name: name(2), first: true }, { name: name(3), first: true }]
  assert.deepEqual([aheadOf(order, name(2), true), aheadOf(order, name(3), true), aheadOf(order, name(0), false), aheadOf(order, name(1), false)], [0, 1, 2, 3])
})

test('it says who it waits for once in a while, not at every look', async () => {
  const lock = newLock()
  writeFileSync(lock, lockText())
  const waiting = start(lock, 'second', quick)
  await until(() => /waiting for someone in C:\/elsewhere \(since \d\d:\d\d\)/.test(waiting.err), 'the waiting line')
  rmSync(lock)
  const result = await waiting.done
  assert.equal(result.code, 0)
  assert.match(result.out, /ran/)
  // How often, in this process, where each line's own time is known: the time between two lines is never shorter than the say time
  // (200 ms; a look every 50 ms), however busy the PC is. A count of lines in a fixed time was too high once on a busy PC (2026-11-30).
  const again = newLock()
  writeFileSync(again, lockText())
  const at = []
  const run = runOneAtATime({ label: 'third', command: quick, env: envFor(again), signals: new EventEmitter(), say: (line) => { if (line.startsWith('waiting for')) at.push(Date.now()) } })
  await until(() => at.length >= 4, 'four waiting lines')
  rmSync(again)
  assert.equal(await run, 0)
  const gaps = at.slice(1).map((time, index) => time - at[index])
  assert.ok(gaps.every((gap) => gap >= 200), `the time between the lines: ${gaps.join(', ')} ms`)
})

test('a lock whose process is gone, that is too old or that cannot be read is taken over', async (t) => {
  const gone = spawnSync(process.execPath, ['-e', '0']).pid
  const cases = {
    'its process is gone': lockText({ pid: gone }),
    'it is older than 75 minutes and does not beat': lockText({ startedAt: new Date(Date.now() - 76 * 60 * 1000).toISOString() }),
    'its beat is older than 5 minutes': lockText({ startedAt: new Date(Date.now() - 20 * 60 * 1000).toISOString(), beat: new Date(Date.now() - 6 * 60 * 1000).toISOString() }),
    'an empty file': '',
    'a file of zeros': '\0'.repeat(120),
    'text that is not JSON': 'half a lock {"pid": ',
    'JSON that is no lock': JSON.stringify({ hello: 'world' }),
  }
  for (const [name, text] of Object.entries(cases)) {
    await t.test(name, async () => {
      const lock = newLock()
      writeFileSync(lock, text)
      // F39, review: a live holder with an old beat is freed after two beats of the waiter's clock (100 ms beats here).
      const result = await start(lock, 'taker', quick, { HEAVY_RUN_BEAT_MS: '100' }).done
      assert.equal(result.code, 0)
      assert.match(result.out, /ran/)
      // F39, review: an old beat of a live holder waits two beats first; the others are taken at once.
      if (name !== 'its beat is older than 5 minutes') assert.doesNotMatch(result.err, /waiting for/)
      assert.equal(existsSync(lock), false)
    })
  }
})

test('a nested run (HEAVY_RUN_HELD=1) does not wait and leaves the lock alone', async () => {
  const lock = newLock()
  const text = lockText()
  writeFileSync(lock, text)
  const result = await start(lock, 'nested', quick, { HEAVY_RUN_HELD: '1' }).done
  assert.equal(result.code, 0)
  assert.match(result.out, /ran/)
  assert.doesNotMatch(result.err, /waiting for/)
  assert.equal(readFileSync(lock, 'utf8'), text)
})

test('the exit code of the command is the exit code of the run', async () => {
  const lock = newLock()
  assert.equal((await start(lock, 'code', node('process.exit(7)')).done).code, 7)
  assert.equal((await start(lock, 'code', quick).done).code, 0)
  // one argument is a whole command line for the shell, as the package scripts give it
  assert.equal((await start(lock, 'code', ['node -e "process.exit(3)" || node -e "process.exit(4)"']).done).code, 4)
})

test('a command that fails, or cannot start, still gives the lock back', async () => {
  const lock = newLock()
  const failing = await start(lock, 'fails', node("console.error('boom'); process.exit(9)")).done
  assert.equal(failing.code, 9)
  assert.equal(existsSync(lock), false)
  const missing = await start(lock, 'missing', ['no-such-program-for-the-heavy-run-test']).done
  assert.notEqual(missing.code, 0)
  assert.equal(existsSync(lock), false)
})

test('the arguments reach the command as they are', async () => {
  const lock = newLock()
  const result = await start(lock, 'args', ['node', '-e', "process.stdout.write(process.argv.slice(1).join('|'))", 'x y (z) & q', 'plain']).done
  assert.equal(result.code, 0)
  assert.equal(result.out, 'x y (z) & q|plain')
})

test('a lock that another run has taken over is not removed by the run that lost it', async () => {
  const lock = newLock()
  const steal = fixture(
    'steal.mjs',
    "import { writeFileSync } from 'node:fs'\nwriteFileSync(process.env.HEAVY_RUN_LOCK, JSON.stringify({ pid: Number(process.argv[2]), label: 'other', cwd: 'C:/other', startedAt: new Date().toISOString() }))\n",
  )
  const result = await start(lock, 'loser', ['node', steal, String(process.pid)]).done
  assert.equal(result.code, 0)
  assert.equal(JSON.parse(readFileSync(lock, 'utf8')).label, 'other')
})

test('a signal ends the command and gives the lock back', async () => {
  const lock = newLock()
  const pidFile = join(scratch, `sleeper-${counter}.pid`)
  const sleeper = fixture('sleeper.mjs', "import { writeFileSync } from 'node:fs'\nwriteFileSync(process.argv[2], String(process.pid))\nsetTimeout(() => {}, 30000)\n")
  const signals = new EventEmitter()
  const run = runOneAtATime({ label: 'long', command: ['node', sleeper, pidFile], env: envFor(lock), signals, say: () => {} })
  const pid = Number(await until(() => existsSync(pidFile) && readFileSync(pidFile, 'utf8'), 'the command to start'))
  assert.equal(existsSync(lock), true)
  signals.emit('SIGINT')
  assert.equal(await run, 130)
  assert.equal(existsSync(lock), false)
  await until(() => !pidRuns(pid), 'the command to be gone', 5000)
  assert.equal(signals.listenerCount('SIGINT'), 0, 'its listeners are removed')
})

test('a signal while waiting ends the wait and leaves the other run its lock', async () => {
  const lock = newLock()
  const text = lockText()
  writeFileSync(lock, text)
  const said = []
  const signals = new EventEmitter()
  const run = runOneAtATime({ label: 'patient', command: quick, env: envFor(lock), signals, say: (line) => said.push(line) })
  await until(() => said.length > 0, 'the waiting line')
  signals.emit('SIGTERM')
  assert.equal(await run, 143)
  assert.equal(readFileSync(lock, 'utf8'), text)
})

test('whyStale: a lock is stale when it cannot be read, its process is gone, its beat is older than 5 minutes, or (no beat) older than 75 minutes', () => {
  const now = Date.parse('2026-10-25T12:00:00Z')
  const info = (minutesAgo, beatAgo = null) => ({ pid: 4242, label: 'x', cwd: 'y', startedAt: new Date(now - minutesAgo * 60000).toISOString(), ...(beatAgo === null ? {} : { beat: new Date(now - beatAgo * 60000).toISOString() }) })
  assert.equal(whyStale(info(10), now, () => true), null)
  assert.equal(whyStale(info(74), now, () => true), null)
  assert.match(whyStale(info(76), now, () => true), /older than 75 minutes and does not beat/)
  assert.match(whyStale(info(1), now, () => false), /process is gone/)
  assert.match(whyStale(null, now, () => true), /cannot be read/)
  // F39, the real case (2026-11-21 12:05): a gate past 45 and past 60 minutes, alive and beating, keeps its slot.
  assert.equal(whyStale(info(46, 1), now, () => true), null)
  assert.equal(whyStale(info(61, 0.5), now, () => true), null)
  assert.equal(whyStale(info(125, 4), now, () => true), null, 'beating: past the gate clock, up to the cap (review 5)')
  assert.match(whyStale(info(20, 6), now, () => true), /beat is older than 5 minutes/)
  assert.match(whyStale(info(61, 1), now, () => false), /process is gone/, 'a dead holder frees it at once')
  assert.equal(BEAT_STALE_MS, 5 * 60 * 1000)
})

test('F39: the age rule for a lock without a beat is longer than land.ps1\'s gate clock', () => {
  const land = readFileSync(new URL('../tools/land.ps1', import.meta.url), 'utf8')
  const gate = Number(land.match(/\$gateMinutes = \[double\](\d+)/)[1])
  assert.ok(MAX_AGE_MS > gate * 60 * 1000, `${MAX_AGE_MS / 60000} min > ${gate} min`)
})

test('F39: the real case of 2026-11-21 replayed: a first-class ticket counts 30 minutes earlier, so a worker waiting 30+ minutes goes before a later landing', () => {
  const at = (hhmm) => Date.parse(`2026-11-21T${hhmm}:00Z`)
  const ticket = (hhmm, label, first = false) => ({ name: `${String(at(hhmm)).padStart(15, '0')}-${String(label.length).padStart(8, '0')}.json`, first, label })
  const tickets = [
    ticket('10:30', 'Worker 3 B1294'), ticket('10:48', 'Worker 1 B1300'), ticket('10:58', 'Worker 5 B1279'), ticket('11:20', 'Worker 4 B1295'),
    ticket('10:33', 'land B1283', true), ticket('10:54', 'land A2', true), ticket('11:10', 'land A1/A3/A4', true), ticket('11:11', 'land A7', true),
  ]
  assert.deepEqual(queueOrder(tickets).map((one) => one.label), [
    'land B1283', 'land A2', 'Worker 3 B1294', 'land A1/A3/A4', 'land A7', 'Worker 1 B1300', 'Worker 5 B1279', 'Worker 4 B1295',
  ])
  // Today's rule put all four landings first: Worker 3, there since 10:30, would have waited for the landing of 11:11 too.
  assert.ok(aheadOf(tickets, tickets[0].name, false) < aheadOf(tickets, tickets[6].name, true), 'Worker 3 (40 min) before the landing of 11:10')
  assert.equal(FIRST_LEAD_MS, 30 * 60 * 1000)
  // The same order for every run: each one's place is its index in the one order.
  for (const [n, one] of queueOrder(tickets).entries()) assert.equal(aheadOf(tickets, one.name, one.first), n)
})

test('F39: the holder beats while its command runs, and gives the lock back after', async () => {
  const { lock, ended } = await beating()
  assert.equal(ended.code, 0)
  assert.equal(existsSync(lock), false)
})

test('npm test runs through the helper, and the README says that the tests wait their turn', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  assert.equal(pkg.scripts.test, 'node tools/one-at-a-time.mjs test -- node tools/test.mjs')
  assert.match(readFileSync(new URL('../README.md', import.meta.url), 'utf8'), /one heavy run at a time/i)
})

// The person, 2026-10-31: "yes do 2 at a time", and a run that waited longest goes first. Two slots stay possible with
// HEAVY_RUN_SLOTS=2; the default is one again since 2026-11-11 (below).
test('with two slots two runs go at once; a third waits for one of them', async () => {
  // A lock of its own: without one slotsOf reads the live board's mode file, and there the variable counts for nothing.
  const apart = { HEAVY_RUN_LOCK: newLock() }
  assert.equal(slotsOf({ ...apart, HEAVY_RUN_SLOTS: '1' }), 1)
  assert.equal(slotsOf({ ...apart, HEAVY_RUN_SLOTS: '2' }), 2)
  assert.equal(slotPath('C:/t/heavy.lock', 1), 'C:/t/heavy.lock')
  assert.equal(slotPath('C:/t/heavy.lock', 2), 'C:/t/heavy.2.lock')
  const lock = newLock()
  const two = { HEAVY_RUN_SLOTS: '2' }
  // 2026-11-02 (a gate flake under load: the second's node took longer to start than the first's 900 ms wait): the first
  // ends only once the second has run, by a flag file the second writes; no clock is raced.
  const flag = join(scratch, `flag-${counter}`)
  const slow = [...node(`const f = process.argv[1]; (function look() { if (require('fs').existsSync(f)) return console.log(Date.now()); setTimeout(look, 20) })()`), flag]
  const first = start(lock, 'first', slow, two)
  const second = start(lock, 'second', [...node(`console.log(Date.now()); require('fs').writeFileSync(process.argv[1], '')`), flag], two, scratch)
  await until(() => existsSync(lock), 'a slot taken')
  const two1 = await second.done
  assert.equal(two1.code, 0)
  assert.doesNotMatch(two1.err, /waiting for/, 'the second ran beside the first')
  const one = await first.done
  assert.ok(Number(two1.out) <= Number(one.out), 'the second finished while the first still ran')
  assert.equal(existsSync(lock), false)
  assert.equal(existsSync(slotPath(lock, 2)), false)
})

test('first come, first served: the run that waited longest takes the next free slot', async () => {
  const lock = newLock()
  writeFileSync(lock, lockText())
  const early = start(lock, 'early', node('console.log(Date.now())'))
  await until(() => /waiting for/.test(early.err), 'the early run waiting')
  const late = start(lock, 'late', node('console.log(Date.now())'))
  await until(() => /waiting for .*1 ahead of this run/.test(late.err), 'the late run knowing one is ahead')
  rmSync(lock)
  const [one, two] = await Promise.all([early.done, late.done])
  assert.equal(one.code, 0)
  assert.equal(two.code, 0)
  assert.ok(Number(one.out) <= Number(two.out), 'the early run went first')
  assert.equal(existsSync(lock), false)
})

test('a ticket whose process is gone does not hold up the queue', async () => {
  const lock = newLock()
  mkdirSync(lock + '.queue')
  writeFileSync(join(lock + '.queue', '000000000000001-00000001.json'), lockText({ pid: 999999 }))
  const result = await start(lock, 'after a crash', quick).done
  assert.equal(result.code, 0)
  assert.match(result.out, /ran/)
})

// The person, 2026-11-11: "too often claude slows down my pc very often ... the test suite", then "lets do A": one run at
// a time across all chats. The lock lies in the PC's temporary folder, so every worktree and chat shares it.
test('one at a time by default, across two folders: a run from another worktree waits for the first, whether it starts at once or 2 s later', { timeout: 90000 }, async () => {
  assert.equal(DEFAULT_SLOTS, 1)
  const apart = { HEAVY_RUN_LOCK: newLock() }
  assert.equal(slotsOf(apart), 1)
  assert.equal(slotsOf({ ...apart, HEAVY_RUN_SLOTS: 'x' }), 1)
  // B1691's go-live (2026-12-01): the first ended by its own clock (700 ms), so a second run that started late found the slot free and
  // passed for no wait at all. Now the first ends only once the test has seen the second wait, and a second that goes at once fails.
  for (const [what, later] of [['a plain start', 0], ['the second run 2 s later', 2000]]) {
    const lock = newLock()
    const here = join(scratch, `worktree-a-${counter}`)
    const there = join(scratch, `worktree-b-${counter}`)
    mkdirSync(here)
    mkdirSync(there)
    const free = join(scratch, `free-${++counter}.txt`)
    const ended = join(scratch, `ended-${++counter}.txt`)
    const plain = { HEAVY_RUN_SLOTS: '' }
    const first = start(lock, 'first', node(`process.on('exit', () => { require('fs').writeFileSync(${JSON.stringify(ended)}, ''); console.log(Date.now()) }); ${untilThere(free)}`), plain, here)
    let second = null
    try {
      await until(() => existsSync(lock), `${what}: the first run to take the lock`)
      if (later > 0) await new Promise((resolve) => setTimeout(resolve, later))
      // Its command says whether the first one's had ended when it began.
      second = start(lock, 'second', node(`console.log(Date.now() + ' ' + require('fs').existsSync(${JSON.stringify(ended)}))`), plain, there)
      await until(() => /waiting for first in .*worktree-a/.test(second.err) || second.out !== '', `${what}: the second run waiting for the first`)
      assert.equal(second.out, '', `${what}: the second run started before the first had ended (it did not wait): ${second.err.trim()}`)
    } finally {
      // Also when it failed: the first run ends now (Windows keeps its folder while it runs in it, so no other end would come for 2 minutes).
      writeFileSync(free, '')
    }
    const [one, two] = await ends([first, second])
    assert.deepEqual([one.code, two.code], [0, 0], `${what}: ${one.err}${two.err}`)
    const [began, firstEnded] = two.out.trim().split(' ')
    assert.equal(firstEnded, 'true', `${what}: the first run had ended when the second one's command began`)
    assert.ok(Number(began) >= Number(one.out), `${what}: the second ran only after the first was done`)
    assert.match(two.err, /waiting for first in .*worktree-a/)
  }
})

test('a slot beyond this run\'s own counts: a run allowed one waits while another copy holds its second slot', async () => {
  const lock = newLock()
  writeFileSync(slotPath(lock, 2), lockText({ label: 'the game check' }))
  const waiting = start(lock, 'board tests', quick)
  await until(() => /waiting for the game check/.test(waiting.err), 'the run waiting for slot 2')
  rmSync(slotPath(lock, 2))
  const result = await waiting.done
  assert.equal(result.code, 0)
  assert.match(result.out, /ran/)
})

// A time limit, so a stale lock that holds the run up fails here instead of hanging the gate.
test('a stale lock in a slot beyond this run\'s own (its process gone) does not hold it up and is removed', { timeout: 20000 }, async () => {
  const lock = newLock()
  const gone = spawnSync(process.execPath, ['-e', '0']).pid
  writeFileSync(slotPath(lock, 2), lockText({ pid: gone }))
  const result = await start(lock, 'after a crash', quick).done
  assert.equal(result.code, 0)
  assert.match(result.out, /ran/)
  assert.doesNotMatch(result.err, /waiting for/)
  assert.equal(existsSync(slotPath(lock, 2)), false)
})

test('a landing\'s gate waits in the same queue: land.ps1 gates with npm test, which runs through the helper', () => {
  const land = readFileSync(new URL('../tools/land.ps1', import.meta.url), 'utf8')
  // npm test with --gate (every test file), through the helper.
  assert.match(land, /\$gateBoardCommand = 'npm test -- --gate'/)
  assert.match(land, /Get-Setting 'gateBoard' 'npm test -- --gate'/)
  assert.doesNotMatch(land, /HEAVY_RUN_(HELD|LOCK|SLOTS)/, 'the landing never skips or moves the queue')
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  assert.match(pkg.scripts.test, /^node tools\/one-at-a-time\.mjs /)
})

test('logs every run beside the lock: its label, folder, wait, run time, exit code and first-class word, but not a run held by another (2026-11-23)', async () => {
  const lock = newLock()
  const free = join(scratch, `free-${++counter}.txt`)
  const first = start(lock, 'gate', node(`process.exitCode = 3; ${untilThere(free)}`))
  await until(() => existsSync(lock), 'the first run to take the lock')
  const landing = start(lock, 'landing', quick, { HEAVY_RUN_FIRST: '1' })
  await until(() => /waiting for gate/.test(landing.err), 'the landing waiting for the first run')
  writeFileSync(free, '')
  assert.equal((await landing.done).code, 0)
  assert.equal((await first.done).code, 3)
  assert.equal((await start(lock, 'inner', quick, { HEAVY_RUN_HELD: '1' }).done).code, 0)
  const lines = readFileSync(`${lock}.runs.jsonl`, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
  assert.deepEqual(lines.map((one) => [one.label, one.exit, one.first, one.stopped]), [['gate', 3, false, null], ['landing', 0, true, null]])
  assert.equal(lines[1].cwd, process.cwd())
  assert.equal(typeof lines[1].waitedS, 'number')
  assert.equal(typeof lines[1].ranS, 'number')
})

// F39, chat 1's review (2026-11-21).
const ticketName = (ms, pid = process.pid) => `${String(ms).padStart(15, '0')}-${String(pid).padStart(8, '0')}.json`

test('F39 review, blocker 1: an old copy\'s ordinary ticket goes after every first-class one, so old and new copies never wait for each other', async () => {
  const now = Date.parse('2026-11-21T11:00:00Z')
  const old = { name: ticketName(now - 40 * 60000), first: false, fair: false }
  const landing = { name: ticketName(now), first: true, fair: true }
  const worker = { name: ticketName(now - 40 * 60000 + 1), first: false, fair: true }
  assert.deepEqual(queueOrder([old, landing, worker]).map((one) => one.name), [worker.name, landing.name, old.name])
  // The live case: an unmarked ticket of a living process, 40 minutes older than a new landing: the landing runs at once.
  const lock = newLock()
  mkdirSync(`${lock}.queue`)
  writeFileSync(join(`${lock}.queue`, ticketName(Date.now() - 40 * 60000)), lockText({ startedAt: new Date(Date.now() - 40 * 60000).toISOString() }))
  const gate = await start(lock, 'gate', quick, { HEAVY_RUN_FIRST: '1' }).done
  assert.equal(gate.code, 0)
  assert.doesNotMatch(gate.err, /waiting for/)
  assert.equal(ORDER_MARK, 2)
})

test('F39 review 3: each beat moves startedAt too (old copies judge by it), and since keeps when the slot was taken', async () => {
  const { beats: [first, ...later], ended } = await beating()
  for (const one of later) {
    assert.equal(one.since, first.since)
    assert.equal(one.startedAt, one.beat)
    assert.notEqual(one.startedAt, first.startedAt)
    assert.equal(one.order, ORDER_MARK)
  }
  assert.equal(ended.code, 0)
})

test('F39 review 4: a live holder with an old beat (the PC slept) is not freed before two beats of the waiter\'s clock, nor while its lock changes', async () => {
  const lock = newLock()
  const stale = () => lockText({ since: new Date(Date.now() - 20 * 60000).toISOString(), beat: new Date(Date.now() - 6 * 60000).toISOString() })
  writeFileSync(lock, stale())
  const began = Date.now()
  const waiter = start(lock, 'after the sleep', quick, { HEAVY_RUN_BEAT_MS: '600' })
  // The holder beats again (its text changes) twice within the waiter's two beats: the waiter keeps waiting.
  await new Promise((done) => setTimeout(done, 500))
  writeFileSync(lock, stale())
  await new Promise((done) => setTimeout(done, 500))
  writeFileSync(lock, stale())
  const result = await waiter.done
  assert.equal(result.code, 0)
  assert.ok(Date.now() - began >= 2000, `freed only after its lock stayed the same for two beats (${Date.now() - began} ms)`)
})

test('F39 review 5: a run is stopped at the cap (HEAVY_RUN_MAX_MS) with code 124 and gives the slot back; a lock past the cap is stale', async () => {
  const lock = newLock()
  // S3, chat 1's review: the watch at every beat is the cap (no timer), so the beat is short here.
  const result = await start(lock, 'hangs', node('setTimeout(() => {}, 60000)'), { HEAVY_RUN_MAX_MS: '800', HEAVY_RUN_BEAT_MS: '100' }).done
  assert.equal(result.code, 124)
  assert.match(result.err, /one-at-a-time: hangs ran longer than 0 minutes and was stopped/)
  assert.equal(existsSync(lock), false)
  const now = Date.parse('2026-11-21T12:00:00Z')
  const held = (minutes) => ({ pid: 1, label: 'x', cwd: 'y', since: new Date(now - minutes * 60000).toISOString(), startedAt: new Date(now).toISOString(), beat: new Date(now).toISOString() })
  assert.equal(whyStale(held(125), now, () => true), null)
  assert.match(whyStale(held(131), now, () => true), /held the slot for over 130 minutes/)
  assert.equal(HOLD_MAX_MS, 120 * 60000)
})

test('F39 review 6: a ticket with an old beat (a reused pid), or an old copy\'s older than 3 hours, does not hold up the queue', async () => {
  for (const over of [{ order: 2, beat: new Date(Date.now() - 6 * 60000).toISOString() }, { startedAt: new Date(Date.now() - 4 * 60 * 60000).toISOString() }]) {
    const lock = newLock()
    mkdirSync(`${lock}.queue`)
    writeFileSync(join(`${lock}.queue`, ticketName(1)), lockText(over))
    const result = await start(lock, 'after it', quick).done
    assert.equal(result.code, 0)
    assert.doesNotMatch(result.err, /waiting for/)
  }
  assert.equal(TICKET_MAX_AGE_MS, 3 * 60 * 60000)
})

test('F39, the re-check: a waiter whose queue folder is removed makes it again and still runs', async () => {
  const lock = newLock()
  writeFileSync(lock, lockText())
  const waiter = start(lock, 'patient', quick)
  await until(() => /waiting for/.test(waiter.err), 'the waiter waiting')
  // The waiter may write its ticket again while the folder is being removed (ENOTEMPTY, 2026-11-30): tried again.
  rmSync(`${lock}.queue`, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 })
  await until(() => existsSync(`${lock}.queue`), 'the queue folder made again', 5000)
  rmSync(lock)
  const result = await waiter.done
  assert.equal(result.code, 0)
  assert.match(result.out, /ran/)
})

// S3 (chat 1, 2026-11-25, the PC plan's queue hygiene): work on no step's critical path waits for an idle PC, and the hold cap holds
// across a PC sleep.
test('S3: the runs that wait for an idle PC: the slow tier, a step\'s measure, draw and trial jobs, perf- and idle: runs, or HEAVY_RUN_IDLE=1; a builder\'s proof is no such run', () => {
  for (const label of ['slow-tier', 'idle:big-suite', 'perf-gate', 'b1517-measure2', 'B12-draw', 'b3-trial']) assert.equal(isIdleRun(label, {}), true, label)
  for (const label of ['test', 'check', 'check:quick', 'test:screens', 'rerun', 'f68-mutants', 'b1297-mut', 'f68-carryGit-normal', 'b1517-test', 'slow-tier-x', 'my-idle:x', 'b-measure', 'b1544-drawbridge', 'b1600-draw-order', 'b12-trials']) assert.equal(isIdleRun(label, {}), false, label)
  assert.equal(isIdleRun('check', { HEAVY_RUN_IDLE: '1' }), true)
  assert.equal(isIdleRun('check', { HEAVY_RUN_IDLE: '0' }), false)
  assert.equal(idleRoomOf('C:/t/one-heavy-run.lock'), 'C:/t/one-heavy-run.lock.idle')
})

test('S3: an idle run that came first waits in the idle room while a check waits in the queue, and goes once the queue is empty', async () => {
  const lock = newLock()
  writeFileSync(lock, lockText())
  const idle = start(lock, 'slow-tier', node('console.log(Date.now())'))
  await until(() => /waiting for an idle PC \(someone in C:\/elsewhere/.test(idle.err), 'the idle run waiting')
  // Tickets only: a beat's file beside one comes and goes.
  const tickets = (folder) => readdirSync(folder).filter((name) => name.endsWith('.json')).length
  assert.equal(tickets(idleRoomOf(lock)), 1, 'its ticket in the room')
  assert.equal(tickets(`${lock}.queue`), 0, 'none in the queue')
  const check = start(lock, 'check', node('setTimeout(() => console.log(Date.now()), 300)'))
  await until(() => /waiting for someone/.test(check.err), 'the check waiting')
  rmSync(lock)
  const [one, two] = await Promise.all([idle.done, check.done])
  assert.deepEqual([one.code, two.code], [0, 0])
  assert.ok(Number(one.out) >= Number(two.out), 'the idle run went only after the check that came later had run')
  assert.match(one.err, /one-at-a-time: slow-tier runs now \(waited \d+ s\)/)
  assert.equal(tickets(idleRoomOf(lock)), 0, 'the room is empty after')
  const logged = readFileSync(`${lock}.runs.jsonl`, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
  assert.deepEqual(logged.map((line) => [line.label, line.idle === true]), [['check', false], ['slow-tier', true]])
})

test('S3: an old copy\'s ticket or lock holds an idle run back too: the two never run at once, and never wait for each other', async () => {
  const lock = newLock()
  mkdirSync(`${lock}.queue`)
  // An old copy's ticket (unmarked, no beat) that came after the idle run.
  const old = join(`${lock}.queue`, ticketName(Date.now() + 60000))
  writeFileSync(old, lockText())
  const idle = start(lock, 'idle:job', quick)
  await until(() => /waiting for an idle PC \(no run, 1 in the queue\)/.test(idle.err), 'the idle run waiting behind the old ticket')
  // The old copy takes the slot (its lock has no beat): the idle run still waits.
  writeFileSync(lock, lockText())
  rmSync(old)
  await new Promise((done) => setTimeout(done, 400))
  assert.equal(idle.child.exitCode, null, 'still waiting while the old copy holds the slot')
  rmSync(lock)
  const result = await idle.done
  assert.equal(result.code, 0)
  assert.match(result.out, /ran/)
})

test('S3: two idle runs go oldest first, also when the younger one looks far more often', async () => {
  const lock = newLock()
  writeFileSync(lock, lockText())
  const older = start(lock, 'slow-tier', node('setTimeout(() => console.log(Date.now()), 200)'), { HEAVY_RUN_POLL_MS: '300' })
  await until(() => /waiting for an idle PC/.test(older.err), 'the older idle run waiting')
  const younger = start(lock, 'idle:younger', node('console.log(Date.now())'), { HEAVY_RUN_POLL_MS: '10' })
  await until(() => /waiting for an idle PC/.test(younger.err), 'the younger idle run waiting')
  rmSync(lock)
  const [one, two] = await Promise.all([older.done, younger.done])
  assert.deepEqual([one.code, two.code], [0, 0])
  assert.ok(Number(two.out) >= Number(one.out), 'the younger idle run went after the older one')
})

test('S3, P4: a gate that comes right after an ordinary run took the slot waits for that run to end, and no longer (measured)', { timeout: 60000 }, async (t) => {
  const lock = newLock()
  const free = join(scratch, `free-${++counter}.txt`)
  // The run ends once the test has seen the gate wait, and says when, never by its own clock: with a run of 1.5 s a gate whose start
  // was 2 s late passed though it never waited (flags-624-proof.mjs, 2026-12-06).
  const check = start(lock, 'check', node(`process.on('exit', () => console.log(Date.now())); ${untilThere(free)}`))
  let gate = null
  try {
    await until(() => existsSync(lock) && readFileSync(lock, 'utf8').includes('"check"'), 'the ordinary run holding the slot')
    gate = start(lock, 'gate', node('console.log(Date.now())'), { HEAVY_RUN_FIRST: '1' })
    await until(() => /waiting for check/.test(gate.err) || gate.out !== '', 'the gate waiting for the ordinary run')
    assert.equal(gate.out, '', `the gate's command ran beside the run: ${gate.err.trim()}`)
  } finally {
    // Also when it failed: the run ends now, never after its 2 minutes.
    writeFileSync(free, '')
  }
  const [one, two] = await ends([check, gate])
  assert.deepEqual([one.code, two.code], [0, 0])
  assert.doesNotMatch(one.err, /gives way/, 'an ordinary run never gives way')
  const waited = Number(two.out) - Number(one.out)
  t.diagnostic(`the gate's command began ${waited} ms after the run's command ended`)
  assert.ok(waited >= 0, 'the gate never runs beside the run')
  // A poll, a shell and a node start, under whatever load the PC has: the bound is wide, the diagnostic says the real number.
  assert.ok(waited < 10000, `the gate began ${waited} ms after the run had ended (a poll and a node start)`)
})

/** P4: a short settle time after a give-way (GATE_SETTLE_MS is a minute), for the cases that are not about it. */
const settle = { HEAVY_RUN_SETTLE_MS: '200' }
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

test('P4: the runs that give way to a gate: those safe to kill and rerun (yield:, HEAVY_RUN_YIELD=1, an idle run that sets it), never a plain idle run, a first-class one or one under another', () => {
  assert.deepEqual(['yield:p4-mutants', 'idle:x', 'slow-tier', 'b1517-measure2', 'check', 'gate', 'test'].map((label) => givesWay(label, {})), [true, false, false, false, false, false, false])
  assert.equal(givesWay('check', { HEAVY_RUN_YIELD: '1' }), true)
  assert.equal(givesWay('idle:big-suite', { HEAVY_RUN_YIELD: '1' }), true, 'an idle run that says it is safe to kill and rerun')
  assert.equal(givesWay('yield:x', { HEAVY_RUN_FIRST: '1' }), false, 'a gate never gives way')
  assert.equal(givesWay('idle:x', { HEAVY_RUN_FIRST: '1', HEAVY_RUN_YIELD: '1' }), false, 'nor a first-class run')
  assert.equal(givesWay('yield:x', { HEAVY_RUN_HELD: '1' }), false, 'a run under another holds no slot of its own')
  assert.equal(giveWayLookOf(5000), 1250, 'a quarter poll')
  assert.equal(giveWayLookOf(50), 250, 'never more often than every 250 ms')
  assert.equal(markOf({ HEAVY_RUN_MARK: 'ab12cd34ef' }), ' [ab12cd34ef]')
  assert.equal(markOf({ HEAVY_RUN_MARK: 'not hex at all' }), '')
})

test('P4 (chat 1, 2026-11-27, in place of core review 2): gateWaits: a first-class ticket waits, also behind an older ordinary one, and no slot is free', () => {
  const lock = newLock()
  const queue = `${lock}.queue`
  mkdirSync(queue, { recursive: true })
  const put = (ago, more) => writeFileSync(join(queue, `${String(Date.now() - ago).padStart(15, '0')}-${String(process.pid).padStart(8, '0')}.json`), JSON.stringify({ pid: process.pid, label: 'x', cwd: 'C:/x', startedAt: new Date(Date.now() - ago).toISOString(), order: ORDER_MARK, beat: new Date().toISOString(), ...more }))
  writeFileSync(lock, lockText())
  assert.equal(gateWaits(lock, 1), false, 'nobody waits')
  put(2000, {})
  assert.equal(gateWaits(lock, 1), false, 'only an ordinary ticket waits')
  put(1000, { first: true })
  assert.equal(gateWaits(lock, 1), true, 'a gate waits and the one slot is held')
  assert.equal(gateWaits(lock, 2), true, 'a second slot is free, but a gate starts only when nothing runs (RUNS_BESIDE_GATE, 2026-11-30)')
  writeFileSync(slotPath(lock, 2), lockText())
  assert.equal(gateWaits(lock, 2), true, 'both slots held')
  put(35 * 60_000, {})
  assert.equal(gateWaits(lock, 2), true, 'an ordinary ticket 35 minutes older goes first, and the gate waits all the same')
})

/** P4: a command that notes each start (its pid) in `marks`, and runs `ms` the first `long` times, else ends at once with 0. */
const startsOver = (marks, long = 1, ms = 60000) => node(`const fs = require('fs'); fs.appendFileSync(${JSON.stringify(marks)}, process.pid + '\\n'); const n = fs.readFileSync(${JSON.stringify(marks)}, 'utf8').trim().split('\\n').length; setTimeout(() => process.exit(0), n <= ${long} ? ${ms} : 100)`)
const startsOf = (marks) => (existsSync(marks) ? readFileSync(marks, 'utf8').trim().split('\n').filter(Boolean).map(Number) : [])
const pidRunsNow = (pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error.code === 'EPERM'
  }
}
const holding = (lock, label) => existsSync(lock) && readFileSync(lock, 'utf8').includes(`"${label}"`)

/**
 * P4: when each step of a give-way was first seen, in ms after `came`: the command ended, the run's lock gone, the run said it gives way,
 * the gate's lock made, the gate said it runs. So a red says by itself what was slow (2026-12-01: 4063 ms, and no way to tell): the
 * command's end (the PC's taskkill), or the time between the lock gone and the gate's lock (how often the gate looks). The lock is
 * only looked at with statSync, never read: a reader that holds it open keeps it from being removed. Another file number is another lock.
 * Also when the gate looked: it writes its ticket (`ticket`) at every look.
 */
function giveWaySteps({ lock, ticket, command, run, gate, came }) {
  const lockNumber = () => statSync(lock, { bigint: true, throwIfNoEntry: false })?.ino ?? null
  const before = lockNumber()
  const ticketWritten = () => statSync(ticket, { throwIfNoEntry: false })?.mtimeMs ?? null
  let written = ticketWritten()
  const steps = {}
  const looks = []
  const note = (name, seen) => { if (steps[name] === undefined && seen) steps[name] = Date.now() - came }
  const look = () => {
    const at = ticketWritten()
    if (at !== null && at !== written) looks.push(Date.now() - came)
    if (at !== null) written = at
    note('command ended', !pidRunsNow(command))
    const now = lockNumber()
    note('lock gone', now !== before)
    note('gives way said', /gives way to a gate/.test(run.err))
    note('gate\'s lock', now !== null && now !== before)
    note('gate runs said', /gate runs now/.test(gate.err))
  }
  const timer = setInterval(look, 10)
  return () => {
    clearInterval(timer)
    look()
    return { ...steps, words: `${Object.entries(steps).map(([name, ms]) => `${name} ${ms} ms`).join(', ')}; the gate's looks: ${looks.join(', ') || 'none seen'} ms` }
  }
}

test('P4, the real case: a gate that comes while a yield: run holds the slot gets it within one poll; the run\'s whole tree stops, it waits at the back and starts over later', async (t) => {
  const lock = newLock()
  const marks = join(scratch, `marks-${++counter}.txt`)
  // F123: a poll of 12 s, so both look every 3 s: the gate has the slot after about 6 s, and the other 6 s of the limit (one whole poll)
  // are for a loaded PC, where every step takes longer (up to 5 s more was measured; with a poll of 2 s and 4 s, 7 of 15 starts failed).
  const poll = 12000
  const slow = { HEAVY_RUN_POLL_MS: String(poll), ...settle }
  const run = start(lock, 'yield:p4-mutants', startsOver(marks), slow)
  await until(() => startsOf(marks).length === 1, 'the yield run\'s command running')
  const [first] = startsOf(marks)
  // The yield run counts its looks from its command's start, so the gate joins right after that: as right after a look. A yield run that
  // looked only every whole poll would stop no sooner than 12 s after its start; the gate's look at 9 s is then always too early.
  const gate = start(lock, 'gate', node('setTimeout(() => console.log(Date.now()), 800)'), { ...slow, HEAVY_RUN_FIRST: '1' })
  // The gate came at the time its ticket's name says (its own process start is no part of the wait).
  const ticket = await until(() => existsSync(`${lock}.queue`) && readdirSync(`${lock}.queue`).find(name => name.endsWith('.json')), 'the gate\'s ticket in the queue')
  const came = Number(ticket.slice(0, 15))
  const after = came - Date.parse(JSON.parse(readFileSync(lock, 'utf8')).startedAt)
  const stepsDone = giveWaySteps({ lock, ticket: join(`${lock}.queue`, ticket), command: first, run, gate, came })
  let took
  let steps
  try {
    await until(() => /gate runs now/.test(gate.err), 'the gate taking the slot', 30000)
    took = Date.now() - came
  } finally {
    steps = stepsDone()
    t.diagnostic(`the steps after the gate's ticket came (${after} ms after the run took its slot): ${steps.words}`)
  }
  t.diagnostic(`the gate took the slot ${took} ms after its ticket came (poll ${poll} ms)`)
  assert.ok(took < poll, `the gate takes the slot within one poll (${took} ms of ${poll}; ${steps.words})`)
  assert.match(run.err, /one-at-a-time: yield:p4-mutants gives way to a gate \(its command starts over at its next turn\)/)
  // As it was seen when it ended, before the gate's lock. Its number may be another program's by now: in three starts beside eleven test
  // files (2026-12-01) the command had ended after 3.4 s, and 2.7 s later a program ran under its number.
  assert.ok(steps['command ended'] <= steps['gate\'s lock'], `the command that gave way ended before the gate took the slot (${steps.words})`)
  // While the gate runs, the run waits in the settle room (chat 1's deadlock of 2026-11-28: never in the queue, not the idle room), its
  // ticket saying it gave way once.
  const tickets = (folder) => (existsSync(folder) ? readdirSync(folder).map((name) => JSON.parse(readFileSync(join(folder, name), 'utf8'))) : [])
  const mine = await until(() => tickets(settleRoomOf(lock)).find((one) => one.label === 'yield:p4-mutants'), 'the run\'s ticket in the settle room')
  assert.equal(mine.gaveWay, 1)
  assert.equal(tickets(`${lock}.queue`).some((one) => one.label === 'yield:p4-mutants'), false, 'none in the queue')
  const [gateEnd, end] = await Promise.all([gate.done, run.done])
  assert.deepEqual([gateEnd.code, end.code], [0, 0], end.err)
  assert.equal(startsOf(marks).length, 2, 'the command started over once, after the gate')
  assert.doesNotMatch(end.err, /times in a row/, 'once is no news')
  // Core review 4: the log has a record of the give-way itself, and one of the run's end.
  const logged = readFileSync(`${lock}.runs.jsonl`, 'utf8').trim().split('\n').map((line) => JSON.parse(line)).filter((one) => one.label === 'yield:p4-mutants')
  assert.deepEqual(logged.map((one) => [one.stopped ?? null, one.exit, one.gaveWay]), [['gave way to a gate', null, 1], [null, 0, 1]])
})

test('P4, today\'s real case (chat 1, 2026-11-27): a yield run keeps the slot while only an ordinary run waits; a gate comes behind that run (it came 35 min before), the yield run gives way, the ordinary run goes, then the gate, then the yield run starts over', async () => {
  const lock = newLock()
  const marks = join(scratch, `marks-${++counter}.txt`)
  const order = join(scratch, `order-${++counter}.txt`)
  const free = join(scratch, `free-${++counter}.txt`)
  const note = (name) => node(`require('fs').appendFileSync(${JSON.stringify(order)}, '${name}\\n'); ${name === 'check' ? untilThere(free) : ''}`)
  const yieldCommand = node(`const fs = require('fs'); fs.appendFileSync(${JSON.stringify(marks)}, process.pid + '\\n'); fs.appendFileSync(${JSON.stringify(order)}, 'yield\\n'); const n = fs.readFileSync(${JSON.stringify(marks)}, 'utf8').trim().split('\\n').length; setTimeout(() => process.exit(0), n <= 1 ? 60000 : 100)`)
  const run = start(lock, 'yield:p4-mutants', yieldCommand, settle)
  await until(() => startsOf(marks).length === 1, 'the yield run\'s command running')
  // b1568-m2 of today: an ordinary run whose ticket came 35 minutes before the gate, so the queue's order serves it first.
  const check = start(lock, 'b1568-m2', note('check'), { HEAVY_RUN_CAME_AT: String(Date.now() - 35 * 60_000) })
  await until(() => /waiting for yield:p4-mutants/.test(check.err), 'the ordinary run waiting')
  await pause(1500)
  assert.doesNotMatch(run.err, /gives way/, 'no give-way while only an ordinary run waits')
  const gate = start(lock, 'test', note('gate'), { HEAVY_RUN_FIRST: '1' })
  await until(() => /gives way to a gate/.test(run.err), 'the give-way, with an ordinary run ahead of the gate')
  // The ordinary run goes on until the gate has said that it waits for it.
  await until(() => /waiting for b1568-m2/.test(gate.err), 'the gate waiting for the ordinary run')
  writeFileSync(free, '')
  const [gateEnd, checkEnd, end] = await Promise.all([gate.done, check.done, run.done])
  assert.deepEqual([gateEnd.code, checkEnd.code, end.code], [0, 0, 0], end.err)
  assert.deepEqual(readFileSync(order, 'utf8').trim().split('\n'), ['yield', 'check', 'gate', 'yield'], 'the ordinary run first, the gate right after it, the yield run last')
  assert.match(gate.err, /waiting for b1568-m2/, 'the gate waited for the ordinary run only')
})

test('P4 (chat 1\'s re-check, 2026-11-27): queueOrder puts a settling ticket (a run that gave way) after every gate in the line, and after what goes before one; with no gate it keeps its place', () => {
  const at = Date.now()
  const name = (ago, pid) => `${String(at - ago).padStart(15, '0')}-${String(pid).padStart(8, '0')}.json`
  const settling = { name: name(35 * 60_000, 1), first: false, fair: true, settles: true }
  const ordinary = { name: name(33 * 60_000, 2), first: false, fair: true, settles: false }
  const gate = { name: name(0, 3), first: true, fair: true, settles: false }
  const order = (tickets) => queueOrder(tickets).map((one) => one.name)
  assert.deepEqual(order([settling, ordinary, gate]), [ordinary.name, gate.name, settling.name], 'a gate 35 minutes younger goes before it; the run that goes before the gate too')
  assert.equal(aheadOf([settling, ordinary, gate], gate.name, true), 1, 'the gate waits for the ordinary run only')
  assert.deepEqual(order([settling, ordinary]), [settling.name, ordinary.name], 'no gate in the line: its own place')
  const later = { ...settling, name: name(-1000, 4) }
  assert.deepEqual(order([gate, later]), [gate.name, later.name], 'one that came after the gate stays after it')
  assert.deepEqual(orderEntry('x.json', { first: true, order: ORDER_MARK, gaveWay: 2 }), { name: 'x.json', first: true, fair: true, settles: true, beside: 0 }, 'a ticket as every reader reads it')
  assert.equal(orderEntry('x.json', { order: ORDER_MARK }).settles, false)
})

test('P4, the real case of chat 1\'s re-check: a yield run that came 35 min before a gate gives way to a first gate; a second gate, 35 min younger than its ticket, goes before it while it settles (no deadlock)', async () => {
  const lock = newLock()
  const marks = join(scratch, `marks-${++counter}.txt`)
  const order = join(scratch, `order-${++counter}.txt`)
  const free = join(scratch, `free-${++counter}.txt`)
  const said = () => (existsSync(order) ? readFileSync(order, 'utf8').trim().split('\n') : [])
  const note = (name) => node(`require('fs').appendFileSync(${JSON.stringify(order)}, '${name}\\n'); ${name === 'gate1' ? untilThere(free) : ''}`)
  const yieldCommand = node(`const fs = require('fs'); fs.appendFileSync(${JSON.stringify(marks)}, process.pid + '\\n'); fs.appendFileSync(${JSON.stringify(order)}, 'yield\\n'); const n = fs.readFileSync(${JSON.stringify(marks)}, 'utf8').trim().split('\\n').length; setTimeout(() => process.exit(0), n <= 1 ? 60000 : 100)`)
  // Its ticket says it came 35 minutes ago, at every turn: so after its give-way it queues again ahead of any gate younger than 30 min.
  const run = start(lock, 'yield:big-suite', yieldCommand, { ...settle, HEAVY_RUN_CAME_AT: String(Date.now() - 35 * 60_000) })
  await until(() => startsOf(marks).length === 1, 'the yield run\'s command running')
  const first = start(lock, 'gate', note('gate1'), { HEAVY_RUN_FIRST: '1' })
  await until(() => said().includes('gate1'), 'the first gate running')
  const second = start(lock, 'test', note('gate2'), { HEAVY_RUN_FIRST: '1' })
  // The first gate ends only once the second one is in the line. When it ended by its own clock, on a busy PC the second gate came
  // after the settle time (200 ms here) and the yield run rightly went first (two go-lives of 2026-11-29).
  await until(() => /waiting for gate/.test(second.err), 'the second gate waiting for the first one')
  writeFileSync(free, '')
  // Without the fix each waits for the other here (until land.ps1's queue bound): the bound of this look fails the case instead.
  await until(() => said().includes('gate2'), 'the second gate running before the settling run', 20000)
  const [one, two, end] = await Promise.all([first.done, second.done, run.done])
  assert.deepEqual([one.code, two.code, end.code], [0, 0, 0], end.err)
  assert.deepEqual(said(), ['yield', 'gate1', 'gate2', 'yield'], 'both gates first, then the yield run starts over')
})

test('P4, core review 1: a slot file a reader holds open at the give-way is not lost: the run tries again until it is gone, and never waits for itself', { skip: process.platform !== 'win32' && 'Windows file sharing' }, async () => {
  const lock = newLock()
  const marks = join(scratch, `marks-${++counter}.txt`)
  const run = start(lock, 'yield:x', startsOver(marks), settle)
  await until(() => startsOf(marks).length === 1 && holding(lock, 'yield:x'), 'the yield run holding the slot')
  // A reader without delete sharing (as PowerShell's Get-Content or a scanner), for 2 s around the give-way.
  const reader = spawn('powershell', ['-NoProfile', '-NonInteractive', '-Command', `$f = [System.IO.File]::Open('${lock.replace(/'/g, "''")}', 'Open', 'Read', 'Read'); [Console]::Out.WriteLine('open'); Start-Sleep -Milliseconds 2000; $f.Close()`], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true })
  let opened = ''
  reader.stdout.on('data', (data) => (opened += data))
  await until(() => opened.includes('open'), 'the reader holding the slot file')
  const gate = start(lock, 'gate', quick, { HEAVY_RUN_FIRST: '1' })
  const [gateEnd, end] = await Promise.all([gate.done, run.done])
  assert.deepEqual([gateEnd.code, end.code], [0, 0], end.err)
  assert.equal(startsOf(marks).length, 2, 'it started over after the gate')
  assert.equal(existsSync(lock), false)
})

test('P4, core review 1: a slot file that names this very run while it waits is its own of before: free, never a holder to wait for', { timeout: 20000 }, async () => {
  const lock = newLock()
  writeFileSync(lock, lockText({ pid: process.pid, label: 'me', cwd: process.cwd() }))
  const said = []
  const code = await runOneAtATime({ label: 'me', command: quick, env: envFor(lock), say: (line) => said.push(line) })
  assert.equal(code, 0)
  assert.match(said.join('\n'), /one-at-a-time: me runs now/)
})

test('P4, core review 3: a run never waits behind its own ticket of before, in the queue or the idle room', { timeout: 20000 }, async () => {
  const lock = newLock()
  const leftover = (folder) => {
    mkdirSync(folder, { recursive: true })
    const ago = Date.now() - 60_000
    writeFileSync(join(folder, `${String(ago).padStart(15, '0')}-${String(process.pid).padStart(8, '0')}.json`), JSON.stringify({ pid: process.pid, label: 'me before', cwd: 'C:/elsewhere', startedAt: new Date(ago).toISOString(), order: ORDER_MARK, beat: new Date().toISOString() }))
  }
  leftover(`${lock}.queue`)
  assert.equal(await runOneAtATime({ label: 'me', command: quick, env: envFor(lock), say: () => {} }), 0)
  assert.deepEqual(readdirSync(`${lock}.queue`), [], 'its leftover went')
  leftover(idleRoomOf(lock))
  assert.equal(await runOneAtATime({ label: 'idle:me', command: quick, env: envFor(lock), say: () => {} }), 0)
  assert.deepEqual(readdirSync(idleRoomOf(lock)), [])
})

test('P4, core review 4: a run that gave way three times in a row says so with since when, and keeps its next turn with no gate in the line: a gate that comes then waits for it', async () => {
  const lock = newLock()
  const marks = join(scratch, `marks-${++counter}.txt`)
  const order = join(scratch, `order-${++counter}.txt`)
  const free = join(scratch, `free-${++counter}.txt`)
  // The first three starts go on until the gate stops them, the fourth until the test says so; it notes its own end.
  const command = node(`const fs = require('fs'); fs.appendFileSync(${JSON.stringify(marks)}, process.pid + '\\n'); const n = fs.readFileSync(${JSON.stringify(marks)}, 'utf8').trim().split('\\n').length; if (n <= 3) setTimeout(() => {}, 60000); else { process.on('exit', () => fs.appendFileSync(${JSON.stringify(order)}, 'run\\n')); ${untilThere(free)} }`)
  const run = start(lock, 'yield:big', command, settle)
  for (let time = 1; time <= 3; time += 1) {
    await until(() => startsOf(marks).length === time && holding(lock, 'yield:big'), `the run holding the slot, start ${time}`, 40000)
    const gate = start(lock, 'gate', node('setTimeout(() => {}, 500)'), { HEAVY_RUN_FIRST: '1' })
    assert.equal((await gate.done).code, 0)
  }
  await until(() => startsOf(marks).length === 4 && holding(lock, 'yield:big'), 'its fourth start', 40000)
  const gate = start(lock, 'gate', node(`require('fs').appendFileSync(${JSON.stringify(order)}, 'gate\\n')`), { HEAVY_RUN_FIRST: '1' })
  // The gate waits while the kept turn goes on, longer than a few of the run's looks for a gate (every 250 ms).
  await until(() => /waiting for yield:big/.test(gate.err), 'the gate waiting for the kept turn')
  await pause(1500)
  assert.equal(existsSync(order), false, 'the run goes on, and the gate has not started')
  writeFileSync(free, '')
  const [gateEnd, end] = await Promise.all([gate.done, run.done])
  assert.deepEqual([gateEnd.code, end.code], [0, 0], end.err)
  assert.equal(startsOf(marks).length, 4, 'not stopped in its kept turn')
  assert.deepEqual(readFileSync(order, 'utf8').trim().split('\n'), ['run', 'gate'], 'the gate started after the run had ended')
  assert.match(end.err, /one-at-a-time: yield:big keeps this turn: it gave way to a gate 3 times in a row, so a gate that comes now waits for it/)
  assert.doesNotMatch(end.err.split('\n').filter((line) => /gives way/.test(line)).slice(0, 2).join('\n'), /in a row/, 'once or twice is no news')
  assert.match(end.err, /yield:big gives way to a gate \(its command starts over at its next turn; gave way to a gate 3 times in a row, not finished since \d\d:\d\d\)/)
  assert.match(end.err, /waiting for (?:the gates to settle \()?gate in .*; gave way to a gate 3 times in a row, not finished since \d\d:\d\d/, 'its waiting lines say it too')
})

test('P4 (nit of the core review): after a give-way a run takes no slot in the gap between a gate and its rerun (the settle time)', async () => {
  const lock = newLock()
  const marks = join(scratch, `marks-${++counter}.txt`)
  // Ten seconds, so the rerun's own start on a loaded PC stays inside it.
  const run = start(lock, 'yield:x', startsOver(marks), { HEAVY_RUN_SETTLE_MS: '10000' })
  await until(() => startsOf(marks).length === 1, 'the yield run\'s command running')
  const gate = start(lock, 'gate', node('setTimeout(() => {}, 300)'), { HEAVY_RUN_FIRST: '1' })
  assert.equal((await gate.done).code, 0)
  await pause(500)
  assert.equal(startsOf(marks).length, 1, 'not started in the gap')
  const rerun = start(lock, 'rerun', node('setTimeout(() => {}, 300)'), { HEAVY_RUN_FIRST: '1' })
  assert.equal((await rerun.done).code, 0)
  const end = await run.done
  assert.equal(end.code, 0, end.err)
  assert.equal(startsOf(marks).length, 2)
  assert.equal((end.err.match(/gives way to a gate/g) ?? []).length, 1, 'it gave way once, not again at the rerun')
})

test('P4, core review 7: a plain idle run keeps the slot when a gate comes; one that says it is safe to kill and rerun (HEAVY_RUN_YIELD=1) gives way and goes back to the idle room', async () => {
  const lock = newLock()
  const plainMarks = join(scratch, `marks-${++counter}.txt`)
  const plainFree = join(scratch, `free-${++counter}.txt`)
  const plainIdle = start(lock, 'slow-tier', node(`require('fs').appendFileSync(${JSON.stringify(plainMarks)}, process.pid + '\\n'); ${untilThere(plainFree)}`))
  await until(() => startsOf(plainMarks).length === 1 && holding(lock, 'slow-tier'), 'the plain idle run holding the slot')
  const gate = start(lock, 'gate', quick, { HEAVY_RUN_FIRST: '1' })
  await until(() => /waiting for slow-tier/.test(gate.err), 'the gate waiting for the plain idle run')
  await pause(1000) // a run that gives way looks for a gate every 250 ms
  writeFileSync(plainFree, '')
  const [gateEnd, plainEnd] = await Promise.all([gate.done, plainIdle.done])
  assert.deepEqual([gateEnd.code, plainEnd.code], [0, 0])
  assert.doesNotMatch(plainEnd.err, /gives way/)
  assert.equal(startsOf(plainMarks).length, 1)
  const marks = join(scratch, `marks-${++counter}.txt`)
  const idle = start(lock, 'slow-tier', startsOver(marks), { HEAVY_RUN_YIELD: '1', ...settle })
  await until(() => startsOf(marks).length === 1 && holding(lock, 'slow-tier'), 'the idle run holding the slot')
  const secondFree = join(scratch, `free-${++counter}.txt`)
  const second = start(lock, 'gate', node(untilThere(secondFree)), { HEAVY_RUN_FIRST: '1' })
  await until(() => /gate runs now/.test(second.err), 'the gate taking the slot')
  await until(() => existsSync(idleRoomOf(lock)) && readdirSync(idleRoomOf(lock)).length === 1, 'the idle run back in the idle room')
  writeFileSync(secondFree, '')
  const [secondEnd, end] = await Promise.all([second.done, idle.done])
  assert.deepEqual([secondEnd.code, end.code], [0, 0], end.err)
  assert.match(end.err, /slow-tier gives way to a gate/)
  assert.equal(startsOf(marks).length, 2)
})

test('P4: a run that gives way never stops for a gate after a stop signal, and a signal while it waits again ends it', async () => {
  const lock = newLock()
  const marks = join(scratch, `marks-${++counter}.txt`)
  const run = start(lock, 'yield:x', startsOver(marks, 5), settle)
  await until(() => startsOf(marks).length === 1, 'the run\'s command running')
  const free = join(scratch, `free-${++counter}.txt`)
  const gate = start(lock, 'gate', node(untilThere(free)), { HEAVY_RUN_FIRST: '1' })
  await until(() => /gives way/.test(run.err), 'the run giving way')
  run.child.kill('SIGTERM')
  const end = await run.done
  assert.notEqual(end.code, 0, 'stopped while it waited again: it ends, and its command never started over')
  assert.equal(startsOf(marks).length, 1)
  writeFileSync(free, '')
  assert.equal((await gate.done).code, 0)
})

test('P4 (nit of the core review): the command does not see HEAVY_RUN_YIELD or the caller\'s mark, and the mark ends the "runs now" line', async () => {
  const result = await start(newLock(), 'yield:x', node('console.log(String(process.env.HEAVY_RUN_YIELD) + " " + String(process.env.HEAVY_RUN_MARK))'), { HEAVY_RUN_YIELD: '1', HEAVY_RUN_MARK: 'abcdef12' }).done
  assert.equal(result.code, 0)
  assert.equal(result.out.trim(), 'undefined undefined')
  assert.match(result.err, /^one-at-a-time: yield:x runs now \(waited \d+ s\) \[abcdef12\]$/m)
})

test('S3, chat 1\'s review: a sleep is no hang: a run that spans a sleep is not stopped, and its lock\'s since moves on by the time slept, so no waiter (old copies too) calls it stale', async () => {
  const lock = newLock()
  let jump = 0
  const free = join(scratch, `free-${++counter}.txt`)
  const run = runOneAtATime({
    label: 'slow-tier', command: node(untilThere(free)), env: envFor(lock, { HEAVY_RUN_BEAT_MS: '100', HEAVY_RUN_MAX_MS: String(60 * 60000) }),
    signals: new EventEmitter(), say: () => {}, now: () => Date.now() + jump,
  })
  const before = await until(() => existsSync(lock) && JSON.parse(readFileSync(lock, 'utf8')), 'the run holding the slot')
  // The PC slept three hours, well past the cap.
  jump = 3 * 60 * 60000
  const held = await until(() => { try { const info = JSON.parse(readFileSync(lock, 'utf8')); return Date.parse(info.since) > Date.parse(before.since) + 60 * 60000 && info } catch { return false } }, 'a beat that moved since on')
  // since says the time awake: an F39 copy (since alone) and this one both see a run of a few seconds, not one of three hours
  assert.ok(Date.now() + jump - Date.parse(held.since) < 60000, `awake ${Date.now() + jump - Date.parse(held.since)} ms by since`)
  assert.equal(whyStale(held, Date.now() + jump, () => true), null)
  writeFileSync(free, '')
  assert.equal(await run, 0, 'the command ran to its end')
})

test('S3, chat 1\'s review: no timer is the cap: a run past the cap in real time but not awake (a clock that slept) runs to its end', async () => {
  const lock = newLock()
  const began = Date.now()
  // The wall clock moves at a twentieth of real time: 1.5 s real are 75 ms awake, the cap is 400 ms. A timer of 400 ms would stop it.
  const run = runOneAtATime({
    label: 'long', command: node('setTimeout(() => {}, 1500)'), env: envFor(lock, { HEAVY_RUN_BEAT_MS: '50', HEAVY_RUN_MAX_MS: '400' }),
    signals: new EventEmitter(), say: () => {}, now: () => began + (Date.now() - began) / 20,
  })
  assert.equal(await run, 0)
  assert.ok(Date.now() - began >= 1400)
})

test('S3, chat 1\'s review: the hold cap counts the time awake: a run past it by the wall clock, with no gap of a sleep, is stopped with 124', async () => {
  const lock = newLock()
  const said = []
  const began = Date.now()
  // Time runs 600 times faster: each 100 ms beat is a minute, never a gap of a sleep; the 60-minute cap comes after about 6 s.
  const run = runOneAtATime({
    label: 'hangs', command: node('setTimeout(() => {}, 30000)'), env: envFor(lock, { HEAVY_RUN_BEAT_MS: '100', HEAVY_RUN_MAX_MS: String(60 * 60000) }),
    signals: new EventEmitter(), say: (line) => said.push(line), now: () => began + (Date.now() - began) * 600,
  })
  assert.equal(await run, 124)
  assert.ok(Date.now() - began < 20000, 'stopped at a beat, not when the command ended')
  assert.ok(said.some((line) => /hangs ran longer than 60 minutes and was stopped/.test(line)), said.join('\n'))
  assert.equal(existsSync(lock), false)
})

// S3, core review (2026-11-25): after a PC sleep an idle run still counts a live ticket whose beat is only old, and a waiter gives a
// holder past the cap by the wall clock two beats to stop itself; a first-class run is never idle.
test('S3 review: after a sleep an idle run still counts a live gate ticket whose beat is old, until it stayed the same for two of its beats', async () => {
  const lock = newLock()
  mkdirSync(`${lock}.queue`)
  const gate = join(`${lock}.queue`, ticketName(Date.now() - 20 * 60000))
  const slept = () => lockText({ first: true, order: ORDER_MARK, beat: new Date(Date.now() - 6 * 60000).toISOString() })
  writeFileSync(gate, slept())
  const idle = start(lock, 'slow-tier', quick, { HEAVY_RUN_BEAT_MS: '600' })
  await until(() => /waiting for an idle PC \(no run, 1 in the queue\)/.test(idle.err), 'the idle run waiting behind the gate')
  // The gate wakes and beats again (its text changes) within the idle run's two beats: still counted.
  await new Promise((done) => setTimeout(done, 700))
  assert.equal(existsSync(gate), true, 'the sleeping gate\'s ticket is not removed at once')
  writeFileSync(gate, slept())
  const changed = Date.now()
  await new Promise((done) => setTimeout(done, 700))
  assert.equal(idle.child.exitCode, null, 'the idle run still waits')
  // It stays the same from now on (its owner never woke): removed after two beats, and the idle run goes.
  const result = await idle.done
  assert.equal(result.code, 0)
  assert.ok(Date.now() - changed >= 1200, `went only after the gate's ticket stayed the same for two beats (${Date.now() - changed} ms)`)
  assert.equal(existsSync(gate), false)
})

test('S3 review: a live holder past the cap by the wall clock (the PC slept) gets two beats of the waiter\'s clock to stop itself before its slot is freed', async () => {
  const lock = newLock()
  const since = new Date(Date.now() - 131 * 60000).toISOString()
  writeFileSync(lock, lockText({ since, beat: new Date().toISOString(), order: ORDER_MARK }))
  const began = Date.now()
  const waiter = start(lock, 'after the sleep', quick, { HEAVY_RUN_BEAT_MS: '400' })
  const planted = readFileSync(lock, 'utf8')
  await new Promise((done) => setTimeout(done, 500))
  assert.equal(readFileSync(lock, 'utf8'), planted, 'the planted lock is not freed at the first look')
  const result = await waiter.done
  assert.equal(result.code, 0)
  assert.ok(Date.now() - began >= 800, `freed only after two beats (${Date.now() - began} ms)`)
})

test('S3 review: after a sleep a younger idle run waits for an older idle run whose beat is old, until it stayed the same for two beats', async () => {
  const lock = newLock()
  mkdirSync(idleRoomOf(lock))
  const older = join(idleRoomOf(lock), ticketName(Date.now() - 20 * 60000))
  writeFileSync(older, lockText({ label: 'idle:older', idle: true, order: ORDER_MARK, beat: new Date(Date.now() - 6 * 60000).toISOString() }))
  const began = Date.now()
  const younger = start(lock, 'idle:younger', quick, { HEAVY_RUN_BEAT_MS: '600' })
  await until(() => /waiting for an idle PC/.test(younger.err), 'the younger idle run waiting')
  await new Promise((done) => setTimeout(done, 700))
  assert.equal(existsSync(older), true, 'the older run\'s ticket is not removed at once')
  assert.equal(younger.child.exitCode, null, 'the younger run still waits')
  const result = await younger.done
  assert.equal(result.code, 0)
  assert.ok(Date.now() - began >= 1200, `went only after the older ticket stayed the same for two beats (${Date.now() - began} ms)`)
  assert.equal(existsSync(older), false)
})

test('S3 review: the command of an idle run does not see HEAVY_RUN_IDLE, so the runs it starts in turn are ordinary ones', async () => {
  const result = await start(newLock(), 'some job', node('console.log(String(process.env.HEAVY_RUN_IDLE))'), { HEAVY_RUN_IDLE: '1' }).done
  assert.equal(result.code, 0)
  assert.equal(result.out.trim(), 'undefined')
  assert.match(result.err, /one-at-a-time: some job runs now/)
})

test('S3 review: a first-class run with an idle label waits in the queue as first-class, never in the idle room', async () => {
  const lock = newLock()
  writeFileSync(lock, lockText())
  const check = start(lock, 'check', node('console.log(Date.now())'))
  await until(() => /waiting for someone/.test(check.err), 'the check waiting')
  const gate = start(lock, 'slow-tier', node('console.log(Date.now())'), { HEAVY_RUN_FIRST: '1' })
  await until(() => /waiting for someone/.test(gate.err), 'the first-class run waiting in the queue')
  assert.equal(existsSync(idleRoomOf(lock)), false, 'no idle room was made')
  rmSync(lock)
  const [one, two] = await Promise.all([check.done, gate.done])
  assert.deepEqual([one.code, two.code], [0, 0])
  assert.ok(Number(two.out) <= Number(one.out), 'the first-class run went before the check that came earlier')
})

test('P4 follow-up (B1579, 2026-11-28): a landing\'s rerun that keeps its gate\'s place (the gate launched 14:33:38) goes before every run that waited behind the gate; by its own arrival (15:03:28) it went after five', () => {
  const name = (hms, pid) => `${String(Date.parse(`2026-11-28T${hms}Z`)).padStart(15, '0')}-${String(pid).padStart(8, '0')}.json`
  // The queue folder of 15:26Z: the big suite (an old copy's run, at 14:04:19), then check, b1568-main2, b1577-a1, b1595, b1577-mutant.
  const waiting = [['14:04:19.696', 45324], ['14:07:38.143', 42224], ['14:08:32.971', 92104], ['14:09:15.181', 44784], ['14:26:23.053', 86956], ['14:36:30.497', 95680]]
    .map(([hms, pid]) => ({ name: name(hms, pid), first: false, fair: true, settles: false }))
  const rerun = (hms) => ({ name: name(hms, 40472), first: true, fair: true, settles: false })
  const kept = rerun('14:33:38.423')
  assert.equal(queueOrder([...waiting, kept])[0].name, kept.name, 'at its gate\'s place: first')
  assert.equal(aheadOf(queueOrder([...waiting, kept]), kept.name, true), 0)
  const own = rerun('15:03:28.462')
  assert.equal(aheadOf(queueOrder([...waiting, own]), own.name, true), 5, 'by its own arrival the five that came 14:04-14:26 go first (the live case)')
})

test('P4 follow-up, the real case: a rerun that keeps its gate\'s place (HEAVY_RUN_CAME_AT 20 min ago) goes before an ordinary run that came 45 min ago, once the gate lets go', async () => {
  const lock = newLock()
  const order = join(scratch, `order-${++counter}.txt`)
  const free = join(scratch, `free-${++counter}.txt`)
  const note = (name) => node(`require('fs').appendFileSync(${JSON.stringify(order)}, '${name}\\n')`)
  const gate = start(lock, 'test', node(untilThere(free)), { HEAVY_RUN_FIRST: '1' })
  await until(() => /test runs now/.test(gate.err), 'the gate holding the slot')
  const check = start(lock, 'check', note('check'), { HEAVY_RUN_CAME_AT: String(Date.now() - 45 * 60_000) })
  const rerun = start(lock, 'rerun', note('rerun'), { HEAVY_RUN_FIRST: '1', HEAVY_RUN_CAME_AT: String(Date.now() - 20 * 60_000) })
  await until(() => /waiting for test/.test(check.err) && /waiting for test/.test(rerun.err), 'both waiting behind the gate')
  writeFileSync(free, '')
  const ends = await Promise.all([gate.done, check.done, rerun.done])
  assert.deepEqual(ends.map((one) => one.code), [0, 0, 0], ends.map((one) => one.err).join('\n'))
  assert.deepEqual(readFileSync(order, 'utf8').trim().split('\n'), ['rerun', 'check'], 'the rerun at its gate\'s place, then the run that came 45 min ago')
})

test('P4 follow-up, the real case against a run that really waits since 45 min (an old copy\'s ticket): the rerun at its gate\'s place takes the slot; at its own arrival it would wait behind that ticket', async () => {
  const lock = newLock()
  const order = join(scratch, `order-${++counter}.txt`)
  const free = join(scratch, `free-${++counter}.txt`)
  const gate = start(lock, 'test', node(untilThere(free)), { HEAVY_RUN_FIRST: '1' })
  await until(() => /test runs now/.test(gate.err), 'the gate holding the slot')
  // The run that waits since 45 minutes: a ticket of a live process (this test's) that never takes the slot itself.
  const queue = `${lock}.queue`
  mkdirSync(queue, { recursive: true })
  const came = Date.now() - 45 * 60_000
  const waiting = join(queue, `${String(came).padStart(15, '0')}-${String(process.pid).padStart(8, '0')}.json`)
  writeFileSync(waiting, JSON.stringify({ pid: process.pid, label: 'check', cwd: scratch, startedAt: new Date(came).toISOString(), order: ORDER_MARK, beat: new Date().toISOString() }))
  try {
    const keptAt = Date.now() - 20 * 60_000
    const rerun = start(lock, 'rerun', node(`require('fs').writeFileSync(${JSON.stringify(order)}, 'rerun')`), { HEAVY_RUN_FIRST: '1', HEAVY_RUN_CAME_AT: String(keptAt) })
    await until(() => /waiting for test/.test(rerun.err), 'the rerun waiting behind its gate')
    // Chat 1's review: its ticket says when it came (the gate's place), with a beat of now, so no look takes it for stale.
    const kept = readdirSync(queue).map((one) => JSON.parse(readFileSync(join(queue, one), 'utf8'))).find((one) => one.label === 'rerun')
    assert.equal(kept.startedAt, new Date(keptAt).toISOString())
    assert.ok(Date.now() - Date.parse(kept.beat) < 60_000, `a fresh beat: ${kept.beat}`)
    writeFileSync(free, '')
    assert.equal((await gate.done).code, 0)
    // At its own arrival it ranks 30 min back, behind the ticket of 45 min: it would wait for good (a mutant: this bound fails).
    await until(() => existsSync(order), 'the rerun ran before the run that waits since 45 min', 10_000)
    assert.equal((await rerun.done).code, 0, rerun.err)
    assert.equal(readFileSync(order, 'utf8'), 'rerun')
  } finally {
    rmSync(waiting, { force: true })
  }
})

test('P4 follow-up: the command does not see HEAVY_RUN_CAME_AT (a rerun\'s tests queue their own runs as they come)', async () => {
  const result = await start(newLock(), 'rerun', node('console.log(String(process.env.HEAVY_RUN_CAME_AT))'), { HEAVY_RUN_CAME_AT: String(Date.now() - 60_000) }).done
  assert.equal(result.code, 0, result.err)
  assert.equal(result.out.trim(), 'undefined')
})

/** The hand-off holder as land.ps1 starts it (`--hold-place <ms> --watch <pid> --until <file>`); `done` resolves when it ends. */
function holder(lock, at, { watch = process.pid, until, landingLock = null, maxMs = null } = {}) {
  const extra = [...(landingLock ? ['--lock', landingLock] : []), ...(maxMs ? ['--max-ms', String(maxMs)] : [])]
  const child = spawn(process.execPath, [HELPER, '--hold-place', String(at), '--watch', String(watch), '--until', until, ...extra], { env: envFor(lock, {}), stdio: ['ignore', 'pipe', 'pipe'] })
  running.add(child)
  const run = { child, err: '' }
  child.stderr.on('data', (data) => (run.err += data))
  run.done = new Promise((resolve) => child.on('close', (code) => { running.delete(child); resolve({ code, err: run.err }) }))
  return run
}
const handOffTickets = (lock) => {
  try {
    return readdirSync(`${lock}.queue`).map((name) => ({ name, ...JSON.parse(readFileSync(join(`${lock}.queue`, name), 'utf8')) })).filter((one) => one.label === HAND_OFF_LABEL)
  } catch {
    return []
  }
}

test('chat 1\'s follow-up (the hand-off gap): the holder keeps a first-class ticket named at its moment, with a fresh beat, and leaves it at the stop file, or when the process it watches ends', async () => {
  const lock = newLock()
  const stop = join(scratch, `stop-${++counter}.txt`)
  const at = Date.now() - 20 * 60_000
  const held = holder(lock, at, { until: stop })
  await until(() => handOffTickets(lock).length === 1, 'the holder\'s ticket')
  const [ticket] = handOffTickets(lock)
  assert.equal(ticket.name, `${String(at).padStart(15, '0')}-${String(held.child.pid).padStart(8, '0')}.json`)
  assert.deepEqual([ticket.first, ticket.order, ticket.startedAt], [true, ORDER_MARK, new Date(at).toISOString()])
  assert.ok(Date.now() - Date.parse(ticket.beat) < 60_000, ticket.beat)
  writeFileSync(stop, '')
  assert.equal((await held.done).code, 0)
  assert.equal(handOffTickets(lock).length, 0, 'gone at the stop file')
  assert.match(held.err, /leaves the landing's place \(the landing let go\)/)
  // The landing it watches ends (killed, say): the holder leaves too.
  const landed = join(scratch, `free-${++counter}.txt`)
  const landing = spawn(process.execPath, ['-e', untilThere(landed)], { env: { ...process.env, NODE_OPTIONS: leftovers.nodeOptions }, stdio: 'ignore' })
  const orphan = holder(lock, Date.now(), { watch: landing.pid, until: join(scratch, `never-${++counter}.txt`) })
  await until(() => handOffTickets(lock).length === 1, 'the second holder\'s ticket')
  writeFileSync(landed, '')
  assert.equal((await orphan.done).code, 0)
  assert.equal(handOffTickets(lock).length, 0, 'gone when the landing ended')
  assert.match(orphan.err, /\(the landing ended\)/)
})

test('chat 1\'s follow-up, the real case of the gap: with the holder at the gate\'s launch + 1 ms, a run that waits behind the gate does not take the slot between the gate and its rerun; the rerun goes first', async () => {
  const lock = newLock()
  const order = join(scratch, `order-${++counter}.txt`)
  const free = join(scratch, `free-${++counter}.txt`)
  const stop = join(scratch, `stop-${++counter}.txt`)
  const note = (name) => node(`require('fs').appendFileSync(${JSON.stringify(order)}, '${name}\\n')`)
  const launched = Date.now()
  const gate = start(lock, 'test', node(untilThere(free)), { HEAVY_RUN_FIRST: '1', HEAVY_RUN_CAME_AT: String(launched) })
  await until(() => /test runs now/.test(gate.err), 'the gate holding the slot')
  // As land.ps1 at the gate's "runs now": the landing's place, 1 ms after the gate's launch.
  const held = holder(lock, launched + 1, { until: stop })
  await until(() => handOffTickets(lock).length === 1, 'the landing\'s place')
  // b1568-after3 of 15:39:07: a run that waits behind the gate (it came 20 min before it).
  const check = start(lock, 'b1568-after3', note('check'), { HEAVY_RUN_CAME_AT: String(launched - 20 * 60_000) })
  await until(() => /waiting for test/.test(check.err), 'the run waiting behind the gate')
  writeFileSync(free, '')
  assert.equal((await gate.done).code, 0)
  // The gap: land.ps1 reads the verdict and writes the rerun's ticket 0.4-4 s later.
  await pause(1500)
  assert.equal(existsSync(order), false, 'nobody took the slot in the gap')
  const rerun = start(lock, 'rerun', note('rerun'), { HEAVY_RUN_FIRST: '1', HEAVY_RUN_CAME_AT: String(launched) })
  assert.equal((await rerun.done).code, 0, rerun.err)
  writeFileSync(stop, '')
  assert.equal((await held.done).code, 0)
  assert.equal((await check.done).code, 0, check.err)
  assert.deepEqual(readFileSync(order, 'utf8').trim().split('\n'), ['rerun', 'check'])
})

test('chat 1\'s review of the holder (the net): lockNames reads the landing lock: its pid, another, gone, or unreadable for a moment', () => {
  const file = join(scratch, `landing-${++counter}.lock`)
  assert.equal(lockNames(file, 42), false, 'no lock: not its landing\'s')
  writeFileSync(file, JSON.stringify({ by: 'chat', branch: 'b1', pid: 42 }))
  assert.equal(lockNames(file, 42), true)
  assert.equal(lockNames(file, 43), false, 'another landing\'s')
  writeFileSync(file, '{"by":"chat","pi')
  assert.equal(lockNames(file, 42), null, 'half written: not judged')
})

test('chat 1\'s review of the holder (the net), real: it stays while the landing lock names the pid it watches (and while the lock is half written), leaves once the lock names another, and leaves at its cap', async () => {
  const lock = newLock()
  const landingLock = join(scratch, `landing-${++counter}.lock`)
  writeFileSync(landingLock, JSON.stringify({ by: 'chat', branch: 'b1', pid: process.pid }))
  const held = holder(lock, Date.now(), { until: join(scratch, `never-${++counter}.txt`), landingLock })
  await until(() => handOffTickets(lock).length === 1, 'the holder\'s ticket')
  writeFileSync(landingLock, '{"by":"chat","pi')
  await pause(1000)
  assert.equal(handOffTickets(lock).length, 1, 'a lock written half (a beat) is no reason to go')
  writeFileSync(landingLock, JSON.stringify({ by: 'chat', branch: 'b1', pid: process.pid }))
  await pause(500)
  assert.equal(handOffTickets(lock).length, 1, 'still its landing\'s')
  // The landing's PowerShell died and its pid came back for another process: a later landing took the lock.
  writeFileSync(landingLock, JSON.stringify({ by: 'another chat', branch: 'b2', pid: process.pid + 1 }))
  assert.equal((await held.done).code, 0)
  assert.equal(handOffTickets(lock).length, 0)
  assert.match(held.err, /\(the landing lock is not its landing's\)/)
  const capped = holder(lock, Date.now(), { until: join(scratch, `never-${++counter}.txt`), maxMs: 1500 })
  await until(() => handOffTickets(lock).length === 1, 'the capped holder\'s ticket')
  assert.equal((await capped.done).code, 0)
  assert.equal(handOffTickets(lock).length, 0)
  assert.match(capped.err, /\(its cap of \d+ min\)/)
})

// Chat 1's deadlock of 2026-11-28 18:33-18:55: a worker's copy of the queue tool from that morning (6e18ab56, before the P4 order).
const OLD_COPY = (() => {
  const made = spawnSync('git', ['show', '6e18ab56:tools/one-at-a-time.mjs'], { cwd: fileURLToPath(new URL('..', import.meta.url)), encoding: 'utf8', windowsHide: true, maxBuffer: 16 * 1024 * 1024 })
  if (made.status !== 0) return null
  const file = join(scratch, 'old-one-at-a-time.mjs')
  writeFileSync(file, made.stdout)
  return file
})()

test('chat 1\'s deadlock of 2026-11-28: a run that gave way settles in its own room, never in the queue, and stands in the queue again (same name) only once no gate was seen for the settle time', async () => {
  const lock = newLock()
  const marks = join(scratch, `marks-${++counter}.txt`)
  const free = join(scratch, `free-${++counter}.txt`)
  const run = start(lock, 'yield:f88-carry', startsOver(marks, 1, 60000), { HEAVY_RUN_YIELD: '1', HEAVY_RUN_SETTLE_MS: '1500' })
  await until(() => startsOf(marks).length === 1, 'the yield run\'s command running')
  const gate = start(lock, 'test', node(untilThere(free)), { HEAVY_RUN_FIRST: '1' })
  await until(() => /test runs now/.test(gate.err), 'the gate holding the slot')
  const mine = (folder) => (existsSync(folder) ? readdirSync(folder).filter((name) => name.endsWith(`-${String(run.child.pid).padStart(8, '0')}.json`)) : [])
  await until(() => mine(settleRoomOf(lock)).length === 1, 'the settling run\'s ticket in the settle room')
  assert.deepEqual(mine(`${lock}.queue`), [], 'no ticket of it in the queue while it settles')
  const name = mine(settleRoomOf(lock))[0]
  writeFileSync(free, '')
  assert.equal((await gate.done).code, 0)
  await until(() => startsOf(marks).length === 2, 'the yield run started over after the settle time')
  assert.deepEqual(mine(settleRoomOf(lock)), [], 'out of the settle room once it may go')
  assert.equal((await run.done).code, 0, run.err)
  assert.match(run.err, /gives way to a gate/)
  assert.ok(/^\d{15}-\d{8}\.json$/.test(name), name)
})

test('chat 1\'s deadlock of 2026-11-28, the real case: a run that gave way and settles, a worker\'s OLD copy that came after the give-way, and a gate ranked behind that old copy: the old copy no longer waits on the settling run, so all three go', { skip: OLD_COPY === null && 'no git history here for the old copy' }, async () => {
  const lock = newLock()
  const order = join(scratch, `order-${++counter}.txt`)
  const marks = join(scratch, `marks-${++counter}.txt`)
  const free = join(scratch, `free-${++counter}.txt`)
  const note = (name) => node(`require('fs').appendFileSync(${JSON.stringify(order)}, '${name}\\n')`)
  // 15:19Z: yield:f88-carry ran and gave way to a gate (gate1), and settles while gates keep coming.
  const run = start(lock, 'yield:f88-carry', node(`const fs = require('fs'); fs.appendFileSync(${JSON.stringify(marks)}, process.pid + '\\n'); const n = fs.readFileSync(${JSON.stringify(marks)}, 'utf8').trim().split('\\n').length; if (n > 1) fs.appendFileSync(${JSON.stringify(order)}, 'yield\\n'); setTimeout(() => process.exit(0), n <= 1 ? 60000 : 100)`), { HEAVY_RUN_YIELD: '1', HEAVY_RUN_SETTLE_MS: '300' })
  await until(() => startsOf(marks).length === 1, 'the yield run\'s command running')
  const gate1 = start(lock, 'test', node(untilThere(free)), { HEAVY_RUN_FIRST: '1' })
  await until(() => /test runs now/.test(gate1.err) && /gives way to a gate/.test(run.err), 'the give-way, gate1 holding the slot')
  // 15:33Z: b1568-m1, a worker's old copy, comes after the give-way and waits.
  const old = spawn(process.execPath, [OLD_COPY, 'b1568-m1', '--', ...note('old')], { env: envFor(lock), stdio: ['ignore', 'pipe', 'pipe'] })
  running.add(old)
  let oldErr = ''
  old.stderr.on('data', (data) => (oldErr += data))
  const oldDone = new Promise((resolve) => old.on('close', (code) => { running.delete(old); resolve(code) }))
  await until(() => /waiting for test/.test(oldErr), 'the old copy waiting')
  // 17:34Z: B1586's gate, ranked behind the old copy's run (it came 31 minutes later than its rank allows to go before it).
  const gate2 = start(lock, 'test', note('gate2'), { HEAVY_RUN_FIRST: '1', HEAVY_RUN_CAME_AT: String(Date.now() + 31 * 60_000) })
  await until(() => /waiting for test/.test(gate2.err), 'B1586\'s gate waiting')
  writeFileSync(free, '')
  assert.equal((await gate1.done).code, 0)
  // Before the fix the old copy waited on the settling run's ticket, it on the gate, and the gate on the old copy: nobody went.
  await until(() => existsSync(order) && readFileSync(order, 'utf8').includes('old'), 'the old copy took the slot', 15000)
  assert.equal(await oldDone, 0, oldErr)
  assert.equal((await gate2.done).code, 0, gate2.err)
  assert.equal((await run.done).code, 0, run.err)
  assert.deepEqual(readFileSync(order, 'utf8').trim().split('\n'), ['old', 'gate2', 'yield'])
})

/** Chat 1's probe of the settle room: a yield run S that notes 'S' at each start (the first runs long), a gate G that holds until `free`. */
const settleWorld = () => {
  const lock = newLock()
  const order = join(scratch, `order-${++counter}.txt`)
  const marks = join(scratch, `marks-${++counter}.txt`)
  const free = join(scratch, `free-${++counter}.txt`)
  const note = (name) => node(`require('fs').appendFileSync(${JSON.stringify(order)}, '${name}\\n')`)
  const yieldRun = node(`const fs = require('fs'); fs.appendFileSync(${JSON.stringify(marks)}, process.pid + '\\n'); fs.appendFileSync(${JSON.stringify(order)}, 'S\\n'); const n = fs.readFileSync(${JSON.stringify(marks)}, 'utf8').trim().split('\\n').length; setTimeout(() => process.exit(0), n <= 1 ? 60000 : 100)`)
  const gateRun = node(`require('fs').appendFileSync(${JSON.stringify(order)}, 'G\\n'); ${untilThere(free)}`)
  return { lock, order, marks, free, note, yieldRun, gateRun, said: () => (existsSync(order) ? readFileSync(order, 'utf8').trim().split('\n') : []) }
}

test('chat 1\'s review of the settle room: an ordinary run that came after the give-way waits for the run that settles (S, G, S, X), it never takes the slot first (S, G, X, S)', async () => {
  const w = settleWorld()
  const run = start(w.lock, 'yield:f88-carry', w.yieldRun, { HEAVY_RUN_YIELD: '1', HEAVY_RUN_SETTLE_MS: '1000' })
  await until(() => startsOf(w.marks).length === 1, 'the yield run\'s command running')
  const gate = start(w.lock, 'test', w.gateRun, { HEAVY_RUN_FIRST: '1' })
  await until(() => /test runs now/.test(gate.err) && /gives way to a gate/.test(run.err), 'the give-way, the gate holding the slot')
  // B1582's refused go-live (2026-11-30): S says it gives way a moment before it takes its new place, so X waits for its ticket.
  await until(() => existsSync(settleRoomOf(w.lock)) && readdirSync(settleRoomOf(w.lock)).some((name) => name.endsWith('.json')), 'S in the settle room')
  const check = start(w.lock, 'check', w.note('X'), {})
  await until(() => /waiting for test/.test(check.err), 'the ordinary run waiting')
  writeFileSync(w.free, '')
  const ends = await Promise.all([gate.done, run.done, check.done])
  assert.deepEqual(ends.map((one) => one.code), [0, 0, 0], ends.map((one) => one.err).join('\n'))
  assert.deepEqual(w.said(), ['S', 'G', 'S', 'X'])
})

test('chat 1\'s review of the settle room: an idle run that came after the give-way counts the run that settles as waiting (S, G, S, I)', async () => {
  const w = settleWorld()
  const run = start(w.lock, 'yield:f88-carry', w.yieldRun, { HEAVY_RUN_YIELD: '1', HEAVY_RUN_SETTLE_MS: '1000' })
  await until(() => startsOf(w.marks).length === 1, 'the yield run\'s command running')
  const gate = start(w.lock, 'test', w.gateRun, { HEAVY_RUN_FIRST: '1' })
  await until(() => /test runs now/.test(gate.err) && /gives way to a gate/.test(run.err), 'the give-way, the gate holding the slot')
  // B1582's refused go-live (2026-11-30): S says it gives way a moment before it takes its new place, so I waits for its ticket.
  await until(() => existsSync(settleRoomOf(w.lock)) && readdirSync(settleRoomOf(w.lock)).some((name) => name.endsWith('.json')), 'S in the settle room')
  const idle = start(w.lock, 'idle:measure', w.note('I'), {})
  await until(() => /waiting for an idle PC/.test(idle.err), 'the idle run waiting')
  writeFileSync(w.free, '')
  const ends = await Promise.all([gate.done, run.done, idle.done])
  assert.deepEqual(ends.map((one) => one.code), [0, 0, 0], ends.map((one) => one.err).join('\n'))
  assert.deepEqual(w.said(), ['S', 'G', 'S', 'I'])
})

test('chat 1\'s review of the settle room: a room ticket whose process is gone (a run killed while it settled) is dropped at the next look of a run', async () => {
  const lock = newLock()
  const room = settleRoomOf(lock)
  mkdirSync(room, { recursive: true })
  const gone = spawnSync(process.execPath, ['-e', 'console.log(process.pid)'], { encoding: 'utf8' })
  const pid = Number(gone.stdout.trim())
  const left = join(room, `${String(Date.now() - 60_000).padStart(15, '0')}-${String(pid).padStart(8, '0')}.json`)
  writeFileSync(left, JSON.stringify({ pid, label: 'yield:killed', cwd: scratch, startedAt: new Date(Date.now() - 60_000).toISOString(), gaveWay: 1, order: ORDER_MARK, beat: new Date().toISOString() }))
  const result = await start(lock, 'check', node("console.log('ran')")).done
  assert.equal(result.code, 0, result.err)
  assert.equal(result.out.trim(), 'ran', 'the dead ticket held nobody up')
  assert.equal(existsSync(left), false, 'and is gone')
})
