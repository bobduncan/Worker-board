// F170 (2026-12-12): the landing lock keeps its holder's process start time beside its pid, so a killed go-live's pid that another
// process took again is never read as a live landing (F169 (c): "chat 3 lands feat-a since 08:03" refused the next landing).
// src/landing.mjs holderRuns, takeLock, landingRestarts and tools/landing.mjs lock-take. Temporary folders only.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { after } from 'node:test'
import { fileURLToPath } from 'node:url'

import { holderRuns, landingRestarts, lockHolder, ownStart, processStart, refreshLock, START_TOLERANCE_MS, startOfOutput, startSoon, takeLock } from '../src/landing.mjs'

const CLI = fileURLToPath(new URL('../tools/landing.mjs', import.meta.url))
const scratch = mkdtempSync(join(tmpdir(), 'landing-start-test-'))
after(() => rmSync(scratch, { recursive: true, force: true }))
let counter = 0
const lockFile = () => {
  const folder = join(scratch, `lock-${++counter}`)
  mkdirSync(folder)
  return join(folder, 'landing.lock')
}
const MIN = 60_000
const NOW = Date.parse('2026-12-12T08:10:00Z')
const STARTED = Date.parse('2026-12-12T08:02:00Z')
const alive = () => true
const startedAt = ms => () => ({ state: 'started', ms })

test('F170: a pid that runs another process now (same pid, other start time) is no holder; the same pid and start time is', () => {
  const holder = { pid: 4242, started: STARTED, ageMs: MIN }
  assert.equal(holderRuns(holder, { runs: alive, startOf: startedAt(STARTED + 40_000) }), false, 'the pid was taken again 40 s later')
  assert.equal(holderRuns(holder, { runs: alive, startOf: startedAt(STARTED) }), true)
  assert.equal(holderRuns(holder, { runs: alive, startOf: startedAt(STARTED + 15) }), true, 'a few ms off (a holder that wrote its own) is the same')
  assert.equal(holderRuns(holder, { runs: alive, startOf: startedAt(STARTED + START_TOLERANCE_MS - 1) }), true, 'within the tolerance')
  assert.equal(holderRuns(holder, { runs: alive, startOf: startedAt(STARTED + START_TOLERANCE_MS + 1000) }), false, 'past the tolerance')
  assert.equal(holderRuns(holder, { runs: alive, startOf: startedAt(STARTED - 5000) }), false, 'an earlier start is another process too')
  assert.equal(holderRuns(holder, { runs: alive, startOf: () => ({ state: 'gone' }) }), false, 'gone by the time it was read')
  assert.equal(holderRuns(holder, { runs: () => false, startOf: startedAt(STARTED) }), false, 'no process with the pid: gone, as before')
})

test('F170: a lock without a start time keeps the old rule (the pid alone); so does a start time that cannot be read now', () => {
  const old = { pid: 4242, ageMs: MIN }
  let asked = 0
  const never = () => { asked += 1; return { state: 'started', ms: 1 } }
  assert.equal(holderRuns(old, { runs: alive, startOf: never }), true, 'a lock of before F170 whose pid runs holds')
  assert.equal(holderRuns(old, { runs: () => false, startOf: never }), false)
  assert.equal(asked, 0, 'nothing to compare: not read')
  const holder = { pid: 4242, started: STARTED, ageMs: MIN }
  assert.equal(holderRuns(holder, { runs: alive, startOf: () => ({ state: 'unread', why: 'ETIMEDOUT' }) }), true, 'a slow read never calls a live holder dead')
  assert.equal(holderRuns(holder, { runs: alive, startOf: () => ({ state: 'unread', why: 'no start time on this platform' }) }), true)
  assert.equal(holderRuns(holder, { runs: alive }), true, 'no reader given: the pid alone')
  assert.equal(holderRuns({ pid: null, ageMs: MIN }, { runs: () => false }), true, 'no pid at all: held, as before')
})

test('F170: takeLock keeps the start time; with runs and startOf a lock whose pid was taken again is broken, a live one holds, an old one counts by its pid', () => {
  const file = lockFile()
  takeLock(file, { by: 'chat 3', branch: 'feat-a', pid: 777, started: STARTED, now: NOW - MIN })
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).started, STARTED)
  assert.equal(lockHolder(file, NOW).started, STARTED)
  const held = takeLock(file, { by: 'chat 4', branch: 'feat-a', pid: 888, now: NOW, runs: alive, startOf: startedAt(STARTED) })
  assert.equal(held.ok, false)
  assert.match(held.why, /^chat 3 lands feat-a since \d\d:\d\d: land after it$/)
  const unread = takeLock(file, { by: 'chat 4', branch: 'feat-a', pid: 888, now: NOW, runs: alive, startOf: () => ({ state: 'unread', why: 'ETIMEDOUT' }) })
  assert.equal(unread.ok, false, 'an unread start time: the pid alone, which runs')
  const took = takeLock(file, { by: 'chat 4', branch: 'feat-a', pid: 888, started: STARTED + 9 * MIN, now: NOW, runs: alive, startOf: startedAt(STARTED + 8 * MIN) })
  assert.equal(took.ok, true, 'the pid runs another process: the lock is free')
  assert.match(took.broke, /: its landing is gone\)$/)
  assert.equal(lockHolder(file, NOW).started, STARTED + 9 * MIN)
  // A lock of before F170: no start time, its pid runs: refused as before, whatever the reader would say.
  const old = lockFile()
  writeFileSync(old, JSON.stringify({ by: 'chat 3', branch: 'x', at: new Date(NOW - MIN).toISOString(), since: new Date(NOW - MIN).toISOString(), phase: 'gate', pid: 777 }))
  assert.equal(lockHolder(old, NOW).started, undefined)
  assert.equal(takeLock(old, { by: 'chat 4', branch: 'y', pid: 888, now: NOW, runs: alive, startOf: startedAt(STARTED + 8 * MIN) }).ok, false)
})

test('F170: the heartbeat keeps the start time; landingRestarts counts a pid taken again as no landing', () => {
  const file = lockFile()
  const took = takeLock(file, { by: 'chat 1', branch: 'f170', pid: 4242, started: STARTED, now: NOW - MIN })
  const beat = refreshLock(file, took.token, NOW, 'land')
  assert.equal(beat.ok, true)
  const holder = lockHolder(file, NOW)
  assert.deepEqual([holder.phase, holder.started], ['land', STARTED])
  assert.equal(landingRestarts(holder, { runs: alive, startOf: startedAt(STARTED) }), true)
  assert.equal(landingRestarts(holder, { runs: alive, startOf: startedAt(STARTED + MIN) }), false)
  assert.equal(landingRestarts(holder, { runs: alive, startOf: () => ({ state: 'unread', why: 'reading' }) }), true)
})

test('F170: a read of a start time: a number is the start, "gone" no process, anything else (an error, a timeout, a refusal) unread', () => {
  assert.deepEqual(startOfOutput({ status: 0, stdout: '1765526520000\r\n' }), { state: 'started', ms: 1765526520000 })
  assert.deepEqual(startOfOutput({ status: 0, stdout: 'gone\r\n' }), { state: 'gone' })
  assert.equal(startOfOutput({ status: 1, stdout: '' }).state, 'unread')
  assert.equal(startOfOutput({ status: 0, stdout: 'Access is denied' }).state, 'unread')
  assert.equal(startOfOutput({ error: Object.assign(new Error('spawnSync powershell.exe ETIMEDOUT'), { code: 'ETIMEDOUT' }), status: null }).state, 'unread')
  // The program it starts is hidden and bounded; on another platform nothing is started.
  let seen = null
  const fake = (cmd, args, options) => { seen = { cmd, options }; return { status: 0, stdout: '123\n' } }
  assert.deepEqual(processStart(4242, { spawn: fake, platform: 'win32' }), { state: 'started', ms: 123 })
  assert.equal(seen.options.windowsHide, true)
  assert.ok(seen.options.timeout > 0)
  seen = null
  assert.equal(processStart(4242, { spawn: fake, platform: 'linux' }).state, 'unread')
  assert.equal(seen, null)
  assert.equal(processStart(-1, { spawn: fake, platform: 'win32' }).state, 'unread')
})

test('F170: the board\'s readers never wait for a read: unread at first and one hidden background read, its answer kept 30 s, then read again', () => {
  const calls = []
  const fake = (cmd, args, options, done) => { calls.push({ options, done }); return { unref() {}, stdout: { unref() {} }, stderr: { unref() {} } } }
  const pid = 999_917
  assert.deepEqual(startSoon(pid, { now: NOW, run: fake, platform: 'win32' }), { state: 'unread', why: 'reading' })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].options.windowsHide, true)
  assert.ok(calls[0].options.timeout > 0)
  assert.equal(startSoon(pid, { now: NOW + 100, run: fake, platform: 'win32' }).state, 'unread', 'still reading')
  assert.equal(calls.length, 1, 'one read at a time')
  calls[0].done(null, '1765526520000\r\n')
  assert.deepEqual(startSoon(pid, { now: Date.now(), run: fake, platform: 'win32' }), { state: 'started', ms: 1765526520000 })
  assert.equal(calls.length, 1, 'the kept answer')
  assert.equal(startSoon(pid, { now: Date.now() + 31_000, run: fake, platform: 'win32' }).state, 'unread', 'too old: read again')
  assert.equal(calls.length, 2)
  calls[1].done(Object.assign(new Error('timed out'), { killed: true, code: null }), '')
  assert.equal(startSoon(pid, { now: Date.now() + 100, run: fake, platform: 'win32' }).state, 'unread', 'a failed read: unread (the pid alone)')
  assert.equal(startSoon(pid, { now: NOW, run: fake, platform: 'linux' }).state, 'unread')
  assert.equal(calls.length, 2, 'nothing started on another platform')
})

test('F170, the real PC: the OS start time of a running process is its own within the tolerance; an ended one is gone', { skip: process.platform !== 'win32' }, () => {
  const read = processStart(process.pid)
  assert.equal(read.state, 'started', JSON.stringify(read))
  assert.ok(Math.abs(read.ms - ownStart()) <= START_TOLERANCE_MS, `${read.ms} vs ${ownStart()}`)
  const ended = spawnSync(process.execPath, ['-e', '0'], { windowsHide: true }).pid
  const gone = processStart(ended)
  // The pid may already run another process; then its start time is after this test's start.
  assert.ok(gone.state === 'gone' || (gone.state === 'started' && gone.ms > read.ms), JSON.stringify(gone))
})

test('F170, the real PC: a system process the user cannot open (pid 4, "System"; csrss) still reads as a start time, never unread', { skip: process.platform !== 'win32' }, () => {
  const system = processStart(4)
  assert.equal(system.state, 'started', JSON.stringify(system))
  assert.ok(system.ms > Date.parse('2020-01-01') && system.ms <= Date.now(), String(system.ms))
  const csrss = Number(spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '(Get-Process csrss | Select-Object -First 1).Id'], { encoding: 'utf8', windowsHide: true, timeout: 30_000 }).stdout.trim())
  if (Number.isInteger(csrss) && csrss > 0) assert.equal(processStart(csrss).state, 'started')
})

/** Runs tools/landing.mjs; `{ status, said }`. */
function run(...args) {
  const ran = spawnSync(process.execPath, [CLI, ...args.map(String)], { encoding: 'utf8', windowsHide: true, timeout: 60_000 })
  const text = ran.stdout.trim()
  return { status: ran.status, said: text === '' ? null : JSON.parse(text), err: ran.stderr }
}

test('F170: lock-take writes the holder\'s start time, and --check-pid breaks a fresh lock whose live pid started at another time', { skip: process.platform !== 'win32' }, () => {
  const file = lockFile()
  // This test's process stands for land.ps1: lock-take is its child and names it by --pid, as land.ps1 does with $PID.
  const took = run('lock-take', '--file', file, '--by', 'chat 3', '--branch', 'feat-a', '--pid', process.pid)
  assert.equal(took.status, 0, took.err)
  const started = JSON.parse(readFileSync(file, 'utf8')).started
  assert.ok(Math.abs(started - ownStart()) <= START_TOLERANCE_MS, `${started} vs ${ownStart()}`)
  const refused = run('lock-take', '--file', file, '--by', 'chat 4', '--branch', 'feat-a', '--pid', process.pid, '--check-pid', 'yes')
  assert.equal(refused.status, 1, 'its holder runs, at its start time')
  assert.match(refused.said.why, /^chat 3 lands feat-a since /)
  // The same live pid with another start time: a process that took the pid of a killed landing.
  const lock = JSON.parse(readFileSync(file, 'utf8'))
  writeFileSync(file, JSON.stringify({ ...lock, started: started - 10 * MIN }))
  const broke = run('lock-take', '--file', file, '--by', 'chat 4', '--branch', 'feat-a', '--pid', process.pid, '--check-pid', 'yes')
  assert.equal(broke.status, 0, broke.err)
  assert.match(broke.said.broke, /^broke a stale landing lock of chat 3 \(feat-a, since \d\d:\d\d: its landing is gone\)$/)
  // A lock of before F170 (no start time) whose pid runs: refused, as before.
  const old = lockFile()
  writeFileSync(old, JSON.stringify({ by: 'chat 3', branch: 'x', at: new Date().toISOString(), pid: process.pid }))
  assert.equal(run('lock-take', '--file', old, '--by', 'chat 4', '--branch', 'y', '--pid', process.pid, '--check-pid', 'yes').status, 1)
})
