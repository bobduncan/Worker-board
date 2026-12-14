// F170 (2026-12-12): the landing lock keeps its holder's process start time beside its pid, so a killed go-live's pid that another
// process took again is never read as a live landing (F169 (c): "chat 3 lands feat-a since 08:03" refused the next landing).
// src/landing.mjs holderRuns, takeLock, the readers (startSoon, processStart, landingRestartsOnce, lockPidOf) and tools/landing.mjs lock-take.
// Temporary folders only. Two real reads of a start time (review P6); every other read is a fake.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { after } from 'node:test'
import { fileURLToPath } from 'node:url'

import { dmtfMs, goLiveNow, holderRuns, landingPidRuns, landingRestarts, landingRestartsOnce, landingRuns, lockHolder, lockPidOf, ownStart, processStart, refreshLock, START_TOLERANCE_MS, startOfOutput, startReadersForTests, startSoon, takeLock } from '../src/landing.mjs'
import { landingResult } from '../src/work/goliveLine.mjs'
import { jobAlive } from '../tools/sleepDaily.mjs'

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

/** A WMI DMTF time for Unix ms `ms` in a zone `offset` minutes from UTC, as Get-WmiObject prints it. */
const dmtf = (ms, offset = 60) => {
  const local = new Date(ms + offset * MIN)
  const two = n => String(n).padStart(2, '0')
  return `${local.getUTCFullYear()}${two(local.getUTCMonth() + 1)}${two(local.getUTCDate())}${two(local.getUTCHours())}${two(local.getUTCMinutes())}${two(local.getUTCSeconds())}.${String(local.getUTCMilliseconds() * 1000).padStart(6, '0')}${offset < 0 ? '-' : '+'}${String(Math.abs(offset)).padStart(3, '0')}`
}

test('F170: a read of a start time: a DMTF time is the start, "gone" no process, anything else (a failed query, no time, an error) unread', () => {
  assert.deepEqual(startOfOutput({ status: 0, stdout: '20261212102233.123456+060\r\n' }), { state: 'started', ms: Date.parse('2026-12-12T09:22:33.123Z') })
  assert.deepEqual(startOfOutput({ status: 0, stdout: 'gone\r\n' }), { state: 'gone' })
  assert.equal(startOfOutput({ status: 4, stdout: '' }).state, 'unread', 'a query that failed (exit 4) is never gone')
  assert.equal(startOfOutput({ status: 4, stdout: 'gone' }).state, 'unread')
  assert.equal(startOfOutput({ status: 3, stdout: '' }).state, 'unread', 'no creation time')
  assert.equal(startOfOutput({ status: 0, stdout: '1765526520000' }).state, 'unread', 'only a DMTF time is a start')
  assert.equal(startOfOutput({ error: Object.assign(new Error('spawnSync powershell.exe ETIMEDOUT'), { code: 'ETIMEDOUT' }), status: null }).state, 'unread')
  let seen = null
  const fake = (cmd, args, options) => { seen = { cmd, args, options }; return { status: 0, stdout: '20261212080200.000000+060\n' } }
  assert.deepEqual(processStart(4242, { spawn: fake, platform: 'win32' }), { state: 'started', ms: Date.parse('2026-12-12T07:02:00Z') })
  assert.equal(seen.options.windowsHide, true)
  assert.ok(seen.options.timeout > 0)
  const script = seen.args.at(-1)
  assert.match(script, /\$ErrorActionPreference = 'Stop'; try \{ \$p = Get-WmiObject Win32_Process -Filter 'ProcessId=4242' \} catch \{ exit 4 \}; if \(-not \$p\) \{ 'gone'; exit 0 \}/)
  seen = null
  assert.equal(processStart(4242, { spawn: fake, platform: 'linux' }).state, 'unread')
  assert.equal(seen, null, 'nothing started on another platform')
  assert.equal(processStart(-1, { spawn: fake, platform: 'win32' }).state, 'unread')
})

test('F170, review L6: a DMTF time is read by its own offset, whatever the zone or DST: across the October change and west of UTC', () => {
  // 2026-10-25: Central Europe goes from +120 (CEST) to +060 (CET) at 03:00 local; 02:30 comes twice.
  assert.equal(dmtfMs('20261025014500.000000+120'), Date.parse('2026-10-24T23:45:00Z'))
  assert.equal(dmtfMs('20261025023000.000000+120'), Date.parse('2026-10-25T00:30:00Z'), 'the first 02:30 (CEST)')
  assert.equal(dmtfMs('20261025023000.000000+060'), Date.parse('2026-10-25T01:30:00Z'), 'the second 02:30 (CET)')
  assert.equal(dmtfMs('20261025030000.250000+060'), Date.parse('2026-10-25T02:00:00.250Z'))
  assert.equal(dmtfMs('20261101013000.000000-240'), Date.parse('2026-11-01T05:30:00Z'), 'west of UTC')
  assert.equal(dmtfMs('20261212102233.123456+000'), Date.parse('2026-12-12T10:22:33.123Z'))
  assert.equal(dmtfMs('2026121210223'), null)
  assert.equal(dmtfMs(''), null)
})

/** A background reader the test answers by hand: `calls[n].answer(stdout | Error)`. */
function handReader() {
  const calls = []
  const exec = (cmd, args, options, done) => {
    calls.push({ args, options, answer: said => (said instanceof Error ? done(said, '') : done(null, said)) })
    return { unref() {}, stdout: { unref() {} }, stderr: { unref() {} } }
  }
  return { calls, exec }
}

test('F170, reviews P3 and P4: the board\'s kept reads: unread until the first answer, a live answer kept and read again in the background, a failed read never replacing it, another start or gone kept for good, by pid and lock', () => {
  const { calls, exec } = handReader()
  const put = startReadersForTests({ exec, spawn: () => { throw new Error('no sync read here') } })
  try {
    const pid = 999_917
    const at = t => ({ started: STARTED, now: t, platform: 'win32' })
    assert.deepEqual(startSoon(pid, at(NOW)), { state: 'unread', why: 'reading' })
    assert.equal(calls.length, 1)
    assert.equal(calls[0].options.windowsHide, true)
    assert.ok(calls[0].options.timeout > 0)
    assert.equal(startSoon(pid, at(NOW + 100)).state, 'unread', 'still reading')
    assert.equal(calls.length, 1, 'one read at a time')
    calls[0].answer(`${dmtf(STARTED)}\r\n`)
    const live = { state: 'started', ms: STARTED }
    assert.deepEqual(startSoon(pid, at(Date.now())), live)
    assert.equal(calls.length, 1, 'kept')
    // 30 s on: read again in the background, the live answer stays meanwhile (no flicker to unread).
    assert.deepEqual(startSoon(pid, at(Date.now() + 31_000)), live)
    assert.equal(calls.length, 2)
    calls[1].answer(new Error('timed out'))
    assert.deepEqual(startSoon(pid, at(Date.now() + 100)), live, 'a failed read never replaces a definite answer')
    // Another lock with the same pid (another start) is its own answer.
    assert.equal(startSoon(pid, { ...at(Date.now()), started: STARTED + MIN }).state, 'unread')
    assert.equal(calls.length, 3)
    calls[2].answer(`${dmtf(STARTED + 8 * MIN)}\r\n`)
    const other = startSoon(pid, { ...at(Date.now()), started: STARTED + MIN })
    assert.deepEqual(other, { state: 'started', ms: STARTED + 8 * MIN })
    assert.deepEqual(startSoon(pid, at(Date.now() + 100)), live, 'the first lock keeps its own')
    // Another start is kept for good: never read again, never back to alive.
    assert.deepEqual(startSoon(pid, { ...at(Date.now() + 10 * MIN), started: STARTED + MIN }), other)
    assert.equal(calls.length, 3)
    // Gone is kept for good too.
    assert.equal(startSoon(4243, at(NOW)).state, 'unread')
    calls[3].answer('gone\r\n')
    assert.deepEqual(startSoon(4243, at(Date.now() + 10 * MIN)), { state: 'gone' })
    assert.equal(calls.length, 4)
    // A first read that fails is unread (the pid alone) and is read again later.
    assert.equal(startSoon(4244, at(NOW)).state, 'unread')
    calls[4].answer(new Error('exit 4'))
    assert.equal(startSoon(4244, at(Date.now() + 100)).state, 'unread')
    assert.equal(calls.length, 5)
    startSoon(4244, at(Date.now() + 31_000))
    assert.equal(calls.length, 6)
    assert.equal(startSoon(4245, { ...at(NOW), platform: 'linux' }).state, 'unread')
    assert.equal(calls.length, 6, 'nothing started on another platform')
  } finally {
    put()
  }
})

test('F170, review P5: the board\'s readers (goLiveNow, landingRestarts, landingRuns, the line\'s lockPidOf) go through the kept reads by default', { skip: process.platform !== 'win32' }, () => {
  const { calls, exec } = handReader()
  const put = startReadersForTests({ exec, spawn: () => { throw new Error('no sync read here') } })
  try {
    const file = lockFile()
    const dir = join(file, '..')
    // A fresh lock in its land phase whose pid runs (this test's own), with a start time this process does not have.
    const now = Date.now()
    writeFileSync(file, JSON.stringify({ by: 'chat 3', branch: 'feat-a', at: new Date(now).toISOString(), since: new Date(now).toISOString(), phase: 'land', pid: process.pid, started: ownStart() - 10 * MIN }))
    assert.deepEqual(goLiveNow(dir, now), { branch: 'feat-a', phase: 'land' }, 'unread at first: the pid alone')
    assert.equal(calls.length, 1)
    calls[0].answer(`${dmtf(ownStart())}\r\n`)
    assert.equal(goLiveNow(dir, now), null, 'its pid runs another process: no go-live')
    const holder = lockHolder(file, now)
    assert.equal(landingRestarts(holder), false)
    assert.equal(landingRuns(holder), false)
    assert.equal(lockPidOf(holder), null, 'the go-live line counts no landing for it')
    // The same pid at its own start: a landing that runs.
    writeFileSync(file, JSON.stringify({ by: 'chat 3', branch: 'feat-a', at: new Date(now).toISOString(), since: new Date(now).toISOString(), phase: 'land', pid: process.pid, started: ownStart() }))
    const own = lockHolder(file, now)
    lockPidOf(own)
    calls.at(-1).answer(`${dmtf(ownStart())}\r\n`)
    assert.equal(lockPidOf(own), process.pid)
    assert.deepEqual(goLiveNow(dir, now), { branch: 'feat-a', phase: 'land' })
    assert.equal(landingRestarts(own), true)
  } finally {
    put()
  }
})

test('F170, review P2: the go-live line\'s lockBusy in server.mjs is the board\'s one rule (landingRuns), never the pid and age alone', () => {
  const server = readFileSync(fileURLToPath(new URL('../server.mjs', import.meta.url)), 'utf8')
  const busy = server.slice(server.indexOf('lockBusy: () => {'), server.indexOf('lands ${holder.branch}`'))
  assert.match(busy, /if \(!landingRuns\(holder\)\) return null/)
  assert.doesNotMatch(busy, /pidRuns|STALE_LOCK_MS/)
  assert.match(server, /lockPid: \(\) => lockPidOf\(lockHolder\(lockFile, clock\(\)\)\)/)
})

test('F170, review P1: the one-shot tools read the start at once (landingRestartsOnce); watch-boards and carry use it', () => {
  let answer = ''
  let reads = 0
  const put = startReadersForTests({ spawn: () => { reads += 1; return { status: 0, stdout: answer } }, exec: () => ({ unref() {} }) })
  try {
    const holder = { by: 'chat 3', branch: 'feat-a', phase: 'land', pid: process.pid, started: STARTED, ageMs: MIN }
    answer = `${dmtf(STARTED + 8 * MIN)}\r\n`
    if (process.platform === 'win32') {
      assert.equal(landingRestartsOnce(holder, { staleMs: Infinity }), false, 'its pid runs another process')
      answer = `${dmtf(STARTED)}\r\n`
      assert.equal(landingRestartsOnce(holder, { staleMs: Infinity }), true)
      assert.equal(reads, 2)
    }
  } finally {
    put()
  }
  for (const tool of ['tools/watch-boards.mjs', 'tools/carry.mjs']) {
    const text = readFileSync(fileURLToPath(new URL(`../${tool}`, import.meta.url)), 'utf8')
    assert.match(text, /landingRestartsOnce\(/, tool)
    assert.doesNotMatch(text, /[^.\w]landingRestarts\(/, `${tool}: no kept reads in a one-shot process`)
  }
})

test('F170, review P7: takeLock reads a holder\'s start once, not on each of its tries', () => {
  const file = lockFile()
  takeLock(file, { by: 'chat 3', branch: 'feat-a', pid: 777, started: STARTED, now: NOW - MIN })
  // Another breaker's fresh guard keeps this one trying.
  writeFileSync(`${file}.breaking`, JSON.stringify({ pid: 1, at: new Date().toISOString() }))
  let reads = 0
  const took = takeLock(file, { by: 'chat 4', branch: 'feat-a', pid: 888, now: NOW, runs: alive, startOf: () => { reads += 1; return { state: 'started', ms: STARTED + 8 * MIN } } })
  assert.deepEqual(took, { ok: false, why: 'the landing lock could not be taken: it stays busy' })
  assert.equal(reads, 1)
})

test('F170, the real PC: a system process the user cannot open (pid 4, "System") reads as a start time, never unread', { skip: process.platform !== 'win32' }, () => {
  const system = processStart(4)
  assert.equal(system.state, 'started', JSON.stringify(system))
  assert.ok(system.ms > Date.parse('2020-01-01') && system.ms <= Date.now(), String(system.ms))
})

test('F170, the real PC: lock-take --check-pid breaks a fresh lock whose live pid started at another time, and writes its holder\'s start', { skip: process.platform !== 'win32' }, () => {
  const file = lockFile()
  // This test's process stands for land.ps1: lock-take is its child and names it by --pid, as land.ps1 does with $PID. The lock says the
  // same live pid with another start time: a process that took the pid of a killed landing. One read: the holder is this very pid.
  writeFileSync(file, JSON.stringify({ by: 'chat 3', branch: 'feat-a', at: new Date().toISOString(), since: new Date().toISOString(), phase: 'gate', pid: process.pid, started: ownStart() - 10 * MIN }))
  const ran = spawnSync(process.execPath, [CLI, 'lock-take', '--file', file, '--by', 'chat 4', '--branch', 'feat-a', '--pid', String(process.pid), '--check-pid', 'yes'], { encoding: 'utf8', windowsHide: true, timeout: 60_000 })
  assert.equal(ran.status, 0, `${ran.stdout}${ran.stderr}`)
  assert.match(JSON.parse(ran.stdout.trim()).broke, /^broke a stale landing lock of chat 3 \(feat-a, since \d\d:\d\d: its landing is gone\)$/)
  const started = JSON.parse(readFileSync(file, 'utf8')).started
  assert.ok(Math.abs(started - ownStart()) <= START_TOLERANCE_MS, `${started} vs ${ownStart()}`)
})

test('F170, review P2: the go-live line judges its item\'s pid by the lock\'s start time when the lock names it (landingPidRuns), also in its start-up grace', () => {
  const item = { state: 'landing', step: 'B1', branch: 'feat-a', pid: 4242, startedAt: NOW - MIN }
  const holder = { by: 'chat 3', branch: 'feat-a', phase: 'gate', pid: 4242, started: STARTED, ageMs: MIN }
  const result = startOf => landingResult(item, [], { now: NOW, runs: pid => landingPidRuns(pid, holder, { runs: alive, startOf }), lockPid: null })
  assert.deepEqual(result(startedAt(STARTED + 8 * MIN)), { kind: 'gone' }, 'its pid runs another process: no landing, grace or not')
  assert.deepEqual(result(startedAt(STARTED)), { kind: 'running' })
  assert.deepEqual(result(() => ({ state: 'unread', why: 'reading' })), { kind: 'running' }, 'unread: the pid alone')
  assert.equal(landingPidRuns(4242, null, { runs: alive, startOf: startedAt(1) }), true, 'no lock: the pid alone')
  assert.equal(landingPidRuns(4242, { ...holder, pid: 5555 }, { runs: alive, startOf: startedAt(1) }), true, 'another\'s lock: the pid alone')
  assert.equal(landingPidRuns(4242, null, { runs: () => false }), false)
  // The runner (src/goliveRunner.mjs) wires it for both of its reads of an item's pid.
  const runner = readFileSync(fileURLToPath(new URL('../src/goliveRunner.mjs', import.meta.url)), 'utf8')
  assert.match(runner, /landingResult\(item, await readLandings\(\), \{ now: now\(\), runs: pid => landingPidRuns\(pid, holderNow, \{ runs \}\)/)
  assert.match(runner, /pidCounts && Number\.isInteger\(item\.pid\) && landingPidRuns\(item\.pid, holder, \{ runs \}\)/)
  assert.doesNotMatch(runner, /runs\(item\.pid\)/, 'no read of an item\'s pid by the pid alone')
})

test('F170, chat 1\'s one rule: tools/sleepDaily.mjs jobAlive reads a creation time through the landing lock\'s reader, and keeps "unreadable counts as running"', () => {
  const at = Date.parse('2026-12-12T03:00:05Z')
  let seen = null
  const said = answer => (cmd, args, options) => { seen = { cmd, args, options }; return answer }
  const ask = answer => jobAlive(process.pid, at, { run: said(answer), platform: 'win32' })
  assert.equal(ask({ status: 0, stdout: `${dmtf(at - 2000)}\r\n` }), true, 'made when the state says')
  assert.match(seen.args.at(-1), /^\$ErrorActionPreference = 'Stop'; try \{ \$p = Get-WmiObject Win32_Process -Filter 'ProcessId=\d+' \} catch \{ exit 4 \}/, 'the shared script')
  assert.equal(seen.options.windowsHide, true)
  assert.equal(seen.options.timeout, 20_000, 'its own bound kept')
  assert.equal(ask({ status: 0, stdout: `${dmtf(at + 10 * MIN, -300)}\r\n` }), false, 'a later process that got the pid again (read by its own offset)')
  assert.equal(ask({ status: 0, stdout: 'gone\r\n' }), false, 'gone after a query that answered')
  assert.equal(ask({ status: 4, stdout: '' }), true, 'a failed query counts as running')
  assert.equal(ask({ status: 0, stdout: '' }), true, 'nothing said is no "gone"')
  assert.equal(ask({ error: Object.assign(new Error('ETIMEDOUT'), { code: 'ETIMEDOUT' }), status: null, stdout: '' }), true, 'a slow read counts as running')
  seen = null
  assert.equal(jobAlive(process.pid, at, { run: said({ status: 0, stdout: 'gone' }), platform: 'linux' }), true, 'no reader on another platform')
  assert.equal(seen, null)
  const tool = readFileSync(fileURLToPath(new URL('../tools/sleepDaily.mjs', import.meta.url)), 'utf8')
  assert.match(tool, /import \{ processStart \} from '\.\.\/src\/landing\.mjs'/)
  assert.doesNotMatch(tool, /CreationDate|ToFileTimeUtc|Get-CimInstance Win32_Process -Filter/, 'no reader of its own')
})
