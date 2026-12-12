// S0 of the PC plan (.claude/plans/pc-lag-test-speed-plan.md, chat 1, 2026-11-25): the probes and the run-share report that
// measure whether keeping heavy runs off the person's cores takes the stutter away (tools/perf).

import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { spawn } from 'node:child_process'
import { constants, getPriority, setPriority } from 'node:os'
import { counterRows, fullMask, holderRows, holderScript, latenessStats, loadStats, probe, quantile, samplerScript, startHolder, startSampler, tickLoop } from '../../tools/perf/lag-probe.mjs'
import { CASES, MASKS, caseOf, folderOf, loadCommand, queuedCaseArgs, tableOf, unfenceSelf, withoutFence } from '../../tools/perf/matrix.mjs'
import { gateResults, gatesOf, groupOf, parseRuns, perDay, readAll, report, shareOf, stepShare, unionMs } from '../../tools/perf/run-share.mjs'
import { clipArgs, edgeArgs, frameStats, serveProbe } from '../../tools/perf/video-probe/video-probe.mjs'
import { lockPath } from '../../tools/one-at-a-time.mjs'

test('lag probe: p99 lateness and the share of late ticks, over planted lateness; a stall is a gap of over 1 ms in the work', () => {
  const lates = [...Array(95).fill(2), 9, 10, 12, 20, 30]
  const stats = latenessStats(lates, [0.1, 0.2, 1.5, 0.3])
  assert.equal(stats.ticks, 100)
  assert.equal(stats.p50, 2)
  assert.equal(stats.p99, 20)
  assert.equal(stats.max, 30)
  assert.equal(stats.latePct, 5, 'over 8 ms: 9, 10, 12, 20, 30')
  assert.equal(latenessStats([8, 8, 8]).latePct, 0, 'exactly 8 ms is not late')
  assert.equal(stats.stallPct, 25)
  assert.equal(stats.stallMax, 1.5)
  assert.equal(quantile([], 0.99), 0)
})

test('lag probe: the sampler reads LP0-3, the whole PC and Defender by the performance classes, and its lines become rows', () => {
  const script = samplerScript(5)
  assert.match(script, /Win32_PerfFormattedData_PerfOS_Processor/)
  assert.match(script, /Name='MsMpEng'/)
  assert.match(script, /Start-Sleep -Seconds 5/)
  const text = [
    'WARNING: noise',
    JSON.stringify({ at: 'x', lp0: 10, lp1: 20, lp2: 30, lp3: 40, lp4: 99, lp_Total: 55, msmpeng: 250 }),
    JSON.stringify({ at: 'y', lp0: 0, lp1: 0, lp2: 0, lp3: 100, lp_Total: 20, msmpeng: 0 }),
    '{"no":"total"}',
  ].join('\r\n')
  const rows = counterRows(text)
  assert.deepEqual(rows, [{ lp: [10, 20, 30, 40], total: 55, msmpengCores: 2.5 }, { lp: [0, 0, 0, 100], total: 20, msmpengCores: 0 }])
  assert.deepEqual(loadStats(rows), { samples: 2, lp03Mean: 25, lp03Max: 100, totalMean: 37.5, msmpengMean: 1.3, msmpengMax: 2.5 })
})

test('lag probe: a short real loop ticks 60 times a second and stops when asked', async () => {
  const run = await tickLoop(0.5)
  assert.ok(run.lates.length >= 28 && run.lates.length <= 30, `${run.lates.length} ticks`)
  assert.ok(run.stalls.every(gap => gap >= 0))
  let calls = 0
  const stopped = await tickLoop(5, { stopped: () => ++calls > 3 })
  assert.equal(stopped.lates.length, 3)
})

test('B1831: the holder sets the probe and itself back to Normal on every core, and its lines say how often and to what it was lowered', () => {
  assert.equal(fullMask(24), 'FFFFFF')
  assert.equal(fullMask(4), 'F')
  const script = holderScript(4242, 'FFFFFF', 100)
  assert.match(script, /Get-Process -Id 4242/)
  assert.match(script, /\$mask = \[int64\]0xFFFFFF/)
  assert.match(script, /foreach \(\$q in @\(\$p, \$me\)\)/, 'the holder holds itself too')
  assert.match(script, /\$q\.PriorityClass = "Normal"; \$q\.ProcessorAffinity = \[IntPtr\]\$mask/)
  assert.match(script, /Start-Sleep -Milliseconds 100/)
  assert.deepEqual(holderRows('noise\r\nlowered 1 BelowNormal FFFFFF\r\nlowered 2 Idle C00000\r\n'), { lowered: 2, loweredTo: 'BelowNormal FFFFFF' })
  assert.deepEqual(holderRows(''), { lowered: 0, loweredTo: '' })
})

test('B1831: a probe says how often it was lowered (none where there is no holder)', async () => {
  const run = await probe({ seconds: 0.2, platform: 'linux' })
  assert.deepEqual([run.lowered, run.loweredTo], [0, ''])
})

test('B1831: a probe holds itself: started lowered, it runs at Normal and says what it found', { skip: process.platform === 'win32' ? false : 'Windows only', timeout: 60_000 }, async () => {
  const before = getPriority()
  try {
    setPriority(constants.priority.PRIORITY_BELOW_NORMAL)
    const run = await probe({ seconds: 1.5 })
    assert.ok(run.lowered >= 1, `lowered ${run.lowered} times`)
    assert.match(run.loweredTo, /^BelowNormal [0-9A-F]+$/)
    assert.equal(getPriority(), constants.priority.PRIORITY_NORMAL)
  } finally {
    setPriority(before)
  }
})

test('B1831, the real case of 2026-12-11: a process lowered beside the probe is set back to Normal, each time, and counted', { skip: process.platform === 'win32' ? false : 'Windows only', timeout: 60_000 }, async () => {
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 50000)'], { stdio: 'ignore', windowsHide: true })
  try {
    setPriority(child.pid, constants.priority.PRIORITY_BELOW_NORMAL)
    const holder = startHolder({ pid: child.pid, everyMs: 50 })
    const normal = async (what) => {
      for (const end = Date.now() + 30_000; Date.now() < end; await new Promise(resolve => setTimeout(resolve, 50))) if (getPriority(child.pid) === constants.priority.PRIORITY_NORMAL) return
      assert.fail(`not set back to Normal ${what}`)
    }
    await normal('the first time')
    setPriority(child.pid, constants.priority.PRIORITY_LOW)
    await normal('the second time')
    const held = await holder.stop()
    assert.ok(held.lowered >= 2, `lowered ${held.lowered} times`)
    assert.match(held.loweredTo, /^BelowNormal [0-9A-F]+$/)
  } finally {
    child.kill()
  }
})

test('video probe: dropped frames and the gaps between shown frames; the server serves the page, the clip by range, and takes the result', async t => {
  assert.deepEqual(frameStats({ dropped: 3, total: 600, gaps: [...Array(98).fill(16.7), 30, 50] }), { dropped: 3, total: 600, droppedPct: 0.5, gapP99: 30, gapMax: 50, hitches: 2 })
  assert.equal(frameStats({}).droppedPct, 0)
  assert.deepEqual(clipArgs('out.mp4').slice(-1), ['out.mp4'])
  assert.ok(clipArgs('x').includes('testsrc2=size=1920x1080:rate=60'))
  const args = edgeArgs('http://127.0.0.1:1/', 'C:/p', 30)
  assert.ok(args.includes('--user-data-dir=C:/p'))
  assert.ok(args.includes('--app=http://127.0.0.1:1/?seconds=30'))
  const clip = join(import.meta.dirname, 'perfProbes.test.mjs')
  const served = await serveProbe({ clip })
  t.after(() => served.close())
  assert.match(served.url, /^http:\/\/127\.0\.0\.1:\d+\/$/)
  const page = await fetch(served.url)
  assert.match(await page.text(), /requestVideoFrameCallback/)
  const part = await fetch(`${served.url}clip.mp4`, { headers: { range: 'bytes=0-9' } })
  assert.equal(part.status, 206)
  assert.equal((await part.arrayBuffer()).byteLength, 10)
  assert.equal((await fetch(`${served.url}elsewhere`)).status, 404)
  await fetch(`${served.url}result`, { method: 'POST', body: JSON.stringify({ dropped: 1, total: 60, gaps: [16] }) })
  assert.deepEqual(await served.result, { dropped: 1, total: 60, gaps: [16] })
})

test('matrix: the cases a-h, a pinned load starts under start /AFFINITY with its mask (Low at Idle), each case queued as an ordinary run', () => {
  assert.deepEqual(CASES.map(one => one.id), ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'])
  assert.deepEqual(MASKS, { all: 'FFFFFF', work: 'FFFFF0', eCores: 'FF0000', low: 'C00000' })
  assert.equal(loadCommand(caseOf('a')), null)
  // Since S5 the queue fences the case's run: "as before the fence" is every core, said by its own mask.
  assert.equal(loadCommand(caseOf('b')), 'start "" /B /WAIT /AFFINITY FFFFFF cmd /d /s /c "npm run test:screens"')
  assert.equal(loadCommand(caseOf('f')), 'start "" /B /WAIT /AFFINITY FFFFFF cmd /d /s /c "npm test"')
  assert.deepEqual(withoutFence({ HEAVY_RUN_MASK: '0xF', HEAVY_RUN_CORES: '2', HEAVY_RUN_PRIORITY: 'Idle', PATH: 'p' }), { PATH: 'p' })
  assert.equal(unfenceSelf({ platform: 'linux' }), 'not Windows')
  let script = ''
  assert.equal(unfenceSelf({ platform: 'win32', run: text => { script = text; return { status: 0 } } }), null)
  assert.match(script, /ProcessorAffinity = \[IntPtr\]\[long\]\d+; \$p\.PriorityClass = 'Normal'/)
  assert.equal(loadCommand(caseOf('c')), 'start "" /B /WAIT /AFFINITY FFFFF0 cmd /d /s /c "npm run test:screens"')
  assert.equal(loadCommand(caseOf('d')), 'start "" /B /WAIT /AFFINITY FF0000 cmd /d /s /c "npm run test:screens"')
  assert.equal(loadCommand(caseOf('g')), 'start "" /B /WAIT /AFFINITY FFFFF0 cmd /d /s /c "npm test"')
  assert.match(loadCommand(caseOf('h')), /^start "" \/B \/WAIT \/LOW \/AFFINITY C00000 cmd \/d \/s \/c "node tools\/visual\/getChromium\.mjs && npx vitest run -c vitest\.screens\.config\.ts"$/)
  assert.equal(folderOf(caseOf('e'), { game: 'G', card: 'C' }), 'C')
  assert.equal(folderOf(caseOf('f'), { board: 'B' }), 'B')
  const args = queuedCaseArgs('c', { out: 'C:/d/s0.jsonl', game: 'C:/Repo/game tactics', card: undefined })
  assert.match(args[0], /one-at-a-time\.mjs$/)
  assert.equal(args[1], 'perf-s0-c')
  assert.equal(args[2], '--')
  assert.match(args[3], /matrix\.mjs" --case c --out C:\/d\/s0\.jsonl --game "C:\/Repo\/game tactics"$/)
  assert.doesNotMatch(args.join(' '), /HEAVY_RUN_FIRST/, 'never ahead of a landing gate')
  assert.match(groupOf({ label: 'perf-s0-c', cwd: 'C:/x' }), /perf probe/)
})

test('matrix: the table names each case with its probe numbers, the frames dropped and the load\'s own run time', () => {
  const table = tableOf([
    { case: 'a', what: 'idle', p99: 15.8, latePct: 3, stallP99: 0.2, stallPct: 0.5, lp03Mean: 4, lp03Max: 20, totalMean: 6, msmpengMean: 0.1, msmpengMax: 0.4, dropped: 0, frames: 10800 },
    { case: 'f', what: 'a board gate as today', p99: 30, latePct: 40, lp03Mean: 90, lp03Max: 100, totalMean: 95, msmpengMean: 2, msmpengMax: 4.5, loadRunS: 1320, loadExit: 0 },
  ])
  assert.match(table, /^\| case \| what \| p99 late ms/)
  assert.match(table, /\| a \| idle \| 15\.8 \| 3 \| 0\.2 \| 0\.5 \| 4 \/ 20 \| 6 \| 0\.1 \/ 0\.4 \| 0 of 10800 \|  \|  \|/)
  assert.match(table, /\| f \| a board gate as today \| 30 \| 40 \|  \|  \| 90 \/ 100 \| 95 \| 2 \/ 4\.5 \|  \| 1320 \| 0 \|/)
})

const at = (local, extra = {}) => ({ at: new Date(local).toISOString(), ...extra })

test('run share: wait against run per day, the slot busy counted once, kinds, gates landed and refused, the test share of a step', () => {
  const lines = [
    at('2026-11-25T10:00:00', { label: 'check', cwd: 'C:/Repo/game-b7', waitedS: 600, ranS: 120, exit: 0 }),
    at('2026-11-25T10:05:00', { label: 'check', cwd: 'C:/Repo/game-b7', waitedS: 300, ranS: 60, exit: 1 }),
    at('2026-11-25T10:00:00', { label: 'test', cwd: 'C:/T/land-gate-1', waitedS: 0, ranS: 900, exit: 0 }),
    at('2026-11-25T12:00:00', { label: 'check', cwd: 'C:/Repo/game-b8', waitedS: 0, ranS: 8 * 3600, exit: 0 }),
    'not json',
  ]
  const runs = parseRuns(lines.map(l => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n'))
  assert.equal(runs.length, 4)
  const [day] = perDay(runs)
  assert.equal(day.day, '2026-11-25')
  assert.equal(day.waitS, 900)
  assert.equal(day.runS, 180 + 900 + 8 * 3600)
  assert.equal(day.runNoHangS, 180 + 900, 'a run over 120 min is a hang')
  assert.equal(day.hangs, 1)
  assert.equal(day.failed, 1)
  // Busy: the gate 10:00-10:15 holds the check 10:10-10:12 inside it, and the second check 10:10-10:11: 15 min, plus the 8 h.
  assert.equal(day.busyS, 900 + 8 * 3600)
  assert.equal(unionMs([[0, 10], [5, 15], [20, 30]]), 25)
  const gates = gatesOf([
    { gateLog: 'C:\\b\\data\\landings\\20261125-100000-b7-shop.log', branch: 'b7-shop', at: new Date('2026-11-25T10:20:00').toISOString(), result: 'landed' },
    { gateLog: 'C:\\b\\data\\landings\\20261125-110000-b9-x.log', branch: 'b9-x', at: new Date('2026-11-25T11:30:00').toISOString(), result: 'refused' },
    { gateLog: null, branch: 'b10', result: 'refused' },
  ], name => (name.startsWith('20261125-100000') ? 'one-at-a-time: test runs now (waited 120 s)' : ''))
  assert.equal(gates.length, 2)
  assert.equal(gates[0].waitS, 120)
  assert.deepEqual(gateResults(gates), [{ day: '2026-11-25', gates: 2, landed: 1, refused: 1 }])
  const tasks = [{ step: 'B7', area: 'game', startedAt: new Date('2026-11-25T09:50:00').getTime(), reportedAt: new Date('2026-11-25T10:30:00').getTime(), workMs: 35 * 6e4 }]
  const [row] = stepShare(tasks, runs, gates)
  assert.equal(row.runs, 2)
  assert.equal(row.gates, 1)
  assert.equal(Math.round(row.waitMin), 10, 'its checks wait 10:00-10:10 and 10:05-10:10')
  assert.equal(Math.round(row.waitMin + row.runMin), 20, 'with its gate (waits 10:00-10:02, runs 10:02-10:20) and checks (run 10:10-10:12): 10:00-10:20')
  assert.equal(shareOf([row]).tasks, 1)
  assert.equal(Math.round(shareOf([row]).testPct), 50, '20 of its 40 min wall time')
})

// The plan's baseline (chat 1, 2026-11-25 19:5x): 8 of 15 gates refused on 11-25; a step's test share 54% over 11-23 to 11-25
// and 71% on 11-25. Read from this PC's own logs, so only where they are there.
const runsFile = `${lockPath()}.runs.jsonl`
const hasBaseline = existsSync(runsFile) && readFileSync(runsFile, 'utf8').includes('"at":"2026-11-23')
test('run share reproduces the plan\'s baseline from this PC\'s logs', { skip: hasBaseline ? false : 'no 11-23..25 run log on this PC' }, () => {
  const all = readAll({ until: Date.parse('2026-11-25T19:57:00+01:00') })
  const one = report(all, { day: '2026-11-25' })
  assert.deepEqual(one.gates.map(g => [g.gates, g.refused]), [[15, 8]])
  assert.equal(Math.round(one.share.find(s => s.day === 'all').testPct), 71)
  const three = report(all, { days: 3, now: Date.parse('2026-11-25T19:57:00+01:00') })
  assert.equal(Math.round(three.share.find(s => s.day === 'all').testPct), 54)
  assert.ok(tmpdir())
})

test('F156: the sampler\'s stop reads its rows after the close, also the lines written but not read yet at the kill', async () => {
  const { EventEmitter } = await import('node:events')
  const { PassThrough } = await import('node:stream')
  const child = Object.assign(new EventEmitter(), { pid: 1, stdout: new PassThrough() })
  child.kill = () => {
    setImmediate(async () => {
      child.emit('exit', 1)
      child.stdout.end('{"lp0":10,"lp1":20,"lp2":30,"lp3":40,"lp_Total":25,"msmpeng":50}\n')
      await new Promise(resolve => setImmediate(resolve))
      child.emit('close', 1)
    })
  }
  let given = null
  const sampler = startSampler({ platform: 'win32', spawnChild: (file, args, options) => { given = options; return child } })
  assert.deepEqual(await sampler.stop(), [{ lp: [10, 20, 30, 40], total: 25, msmpengCores: 0.5 }])
  // F156 (review): the seam starts the sampler hidden (no console window pops up, 758178e5).
  assert.equal(given.windowsHide, true)
})

// F156 (clean-up E1): a grandchild may keep the sampler's output open after the kill, so 'close' never comes: 2 s after it, stop answers.
test('F156: the sampler\'s stop answers about 2 s after the kill when its output is never closed', { timeout: 10_000 }, async () => {
  const { EventEmitter } = await import('node:events')
  const { PassThrough } = await import('node:stream')
  const child = Object.assign(new EventEmitter(), { pid: 1, stdout: new PassThrough() })
  child.kill = () => { setImmediate(() => child.emit('exit', 1)) }
  const sampler = startSampler({ platform: 'win32', spawnChild: () => child })
  child.stdout.write('{"lp0":10,"lp1":20,"lp2":30,"lp3":40,"lp_Total":25,"msmpeng":50}\n')
  await new Promise(resolve => setImmediate(resolve))
  const began = Date.now()
  const deadline = new Promise(resolve => { setTimeout(() => resolve('no answer'), 6000).unref() })
  const rows = await Promise.race([sampler.stop(), deadline])
  assert.deepEqual(rows, [{ lp: [10, 20, 30, 40], total: 25, msmpengCores: 0.5 }])
  assert.ok(Date.now() - began < 4000, `answered after ${Date.now() - began} ms`)
})
