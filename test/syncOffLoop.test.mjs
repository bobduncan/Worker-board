// B1603 (X93, its sixth return): the Supervisor's sync held the board's loop 2-4 s every 3 minutes. B1579's proof hour (2026-11-28
// 20:03-21:03, N2625) had four loop stalls over 1 s, all with sync in flight (20:06:47 2.3 s, 20:18:43 2.3 s with sync alone, 20:55:06
// 3.4 s, 21:01:07 3.7 s), none held by a part of the state rebuild. Measured on this PC: one git start blocks the loop that makes it
// 0.4-1.7 s (10 starts from the loop: its longest gap 1012 ms; the same from a worker thread: 17 ms), and sync made about 15 of them and
// one PowerShell listing per run; its rules ran ~240 ms in one block. Here: the children start from a thread (src/spawnThread.mjs), the
// rules run one per turn of the loop, sync's parts are blocks of the job 'sync' in the marks, and the stall log names them.

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { subscribe, unsubscribe } from 'node:diagnostics_channel'
import { EventEmitter } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { PassThrough } from 'node:stream'
import { join } from 'node:path'
import test from 'node:test'

import { slowCause } from '../src/callTrace.mjs'
import { powershell, windowsProcesses } from '../src/cpu.mjs'
import { inUtf8 } from '../src/psText.mjs'
import { gitRunner } from '../src/folders.mjs'
import { heldBy, holderWords, rebuildMarks, withHolds } from '../src/rebuildMarks.mjs'
import { MOST_FAILURES, queueOf, runChild, runHere, spawnThread } from '../src/spawnThread.mjs'
import { stallOf, stallWords } from '../src/stallWords.mjs'
import { stallLog, watchLoop } from '../src/stalls.mjs'
import { createSupervisor } from '../src/supervisor/index.mjs'
import { runRules, runRulesApart, syncRunner } from '../src/supervisor/loop.mjs'
import { syncPorts } from '../src/supervisor/syncPorts.mjs'
import { removeDir } from './tempDir.mjs'
import { MOST_RUNS, MOST_SIZE, newestOf, partsOf, syncRuns } from '../src/supervisor/syncRuns.mjs'
import { WATCH_RULES } from '../src/supervisor/rules/watch.mjs'
import { buildView } from '../src/supervisor/view.mjs'
import { keptItemsOf, storeKeeper } from '../src/work/read.mjs'
import { readStore, writeItem, writeStore } from '../src/work/store.mjs'

const AT = new Date(2026, 10, 28, 20, 18, 43).getTime()
const clockOf = ms => new Date(ms).toTimeString().slice(0, 5)

test('the 20:18:43 case: a stall a part of sync held names sync and the part; a rebuild part keeps its own words', () => {
  // The 2.3 s stall with sync alone in flight, and a watch rule of sync's that held the loop 1.4 s inside it.
  const stall = { at: AT, ms: 2300, kind: 'loop', requests: [], jobs: ['sync'] }
  let clock = 0
  const timed = rebuildMarks({ now: () => AT - 600, clock: () => clock })
  timed.job('sync').sync('watch rule stale-checkpoint', () => { clock += 1400 })
  const blocks = timed.blocks()
  assert.deepEqual(blocks, [{ part: 'watch rule stale-checkpoint', at: AT - 2000, ms: 1400, job: 'sync' }])
  assert.deepEqual(heldBy(stall, blocks), { part: 'watch rule stale-checkpoint', ms: 1400, job: 'sync' })
  const [held] = withHolds([stall], blocks)
  assert.deepEqual(stallOf(held).held, { part: 'watch rule stale-checkpoint', ms: 1400, job: 'sync' })
  assert.equal(stallWords(stallOf(held), clockOf), "20:18 2.3 s the loop blocked (jobs: sync; held by sync's watch rule stale-checkpoint 1.4 s)")
  // A part of sync's in the table, and a child started on the loop (the fallback).
  assert.equal(holderWords({ job: 'sync', part: 'memory' }), "sync's memory JSON")
  assert.equal(holderWords({ job: 'sync', part: 'process start' }), "sync's process start on the loop")
  // The rebuild's own block, as before B1603.
  const rebuild = [{ part: 'copyBack', at: AT - 2000, ms: 1400 }]
  assert.match(stallWords(stallOf(withHolds([stall], rebuild)[0]), clockOf), /held by the state rebuild's copy back 1\.4 s\)$/)
  // The rule board-slow counts the holder by job and part, and names it in the same words.
  const call = { request: 's-1-1', attempt: 1, sent: AT - 8000, arrived: AT - 7990, action: 'turn-ended', chat: 'Worker 2', marks: { answered: 8000 }, total: 8000, beforeBoard: 10, loopMax: 2300, cpuMax: 60, boardCpuMs: 2000 }
  const cause = slowCause([call], { from: AT - 10 * 60_000, stalls: withHolds([stall], blocks) })
  assert.deepEqual(cause.holders, [['sync:watch rule stale-checkpoint', 1]])
  const rule = WATCH_RULES.find(one => one.id === 'board-slow')
  const late = [{ at: AT - 60_000, ms: 30_000 }, { at: AT, ms: 28_000 }]
  const [found] = rule.check(buildView({ state: { lateCalls: late, slowCause: { ...cause, build: 'thread' } }, items: new Map(), now: AT + 60_000 }), { seen: new Map(), observed: [] })
  assert.match(found.evidence, /; the loop stalls then were held by sync's watch rule stale-checkpoint 1\. answered /)
})

/** Rules as the sync run has them: one that finds two, one that skips, one that throws, one that finds one. */
const rulesOf = (seen = []) => [
  { id: 'first', kind: 'repair', check: view => { seen.push('first'); return [{ key: 'a 1', rule: 'first' }, { key: 'a 2', rule: 'first' }] } },
  { id: 'paused', kind: 'repair', skips: () => 'the person pauses', check: () => { seen.push('paused'); return [{ key: 'never' }] } },
  { id: 'broken', kind: 'watch', check: () => { seen.push('broken'); throw new Error('bad data') } },
  { id: 'last', kind: 'watch', check: (view, ctx) => { seen.push('last'); ctx.observed.push('k'); return [{ key: `b ${view.n}`, rule: 'last' }] } },
]

test('the rules one per turn of the loop: the same findings, failures and states, in the same order, as all at once', async () => {
  const view = Object.freeze({ n: 7 })
  const together = runRules(rulesOf(), view, { seen: new Map(), observed: [] })
  const ctx = { seen: new Map(), observed: [] }
  const apart = await runRulesApart(rulesOf(), view, ctx)
  const plain = run => ({ findings: run.findings, failed: run.failed.map(one => ({ ...one, evidence: undefined })), states: run.states.map(one => [one.rule.id, one.found, one.failed?.key ?? null, one.skipped]) })
  assert.deepEqual(plain(apart), plain(together))
  assert.deepEqual(apart.findings.map(one => one.key), ['a 1', 'a 2', 'b 7'])
  assert.deepEqual(apart.failed.map(one => one.text), ['rule broken failed: bad data'])
  assert.deepEqual(ctx.observed, ['k'])
})

test('a turn of the loop between two rules: what waits (a call, a timer) runs before the next rule', async () => {
  let waited = false
  const rules = [
    { id: 'one', kind: 'watch', check: () => { setImmediate(() => { waited = true }); return [] } },
    { id: 'two', kind: 'watch', check: () => [{ key: `the call ran: ${waited}` }] },
  ]
  assert.deepEqual(runRules(rules, {}, {}).findings, [{ key: 'the call ran: false' }], 'all at once: nothing runs between')
  waited = false
  assert.deepEqual((await runRulesApart(rules, {}, {})).findings, [{ key: 'the call ran: true' }])
})

test('a sync run keeps each rule, the view and the memory as blocks of sync\'s, so a stall it makes names its part', async () => {
  let clock = 0
  let wall = AT
  const marks = rebuildMarks({ now: () => wall, clock: () => clock })
  const slow = { id: 'stale-checkpoint', kind: 'watch', says: 'x', check: () => { clock += 1400; wall += 1400; return [{ key: 'slow 1', rule: 'stale-checkpoint', subject: 'B1', text: 'slow' }] } }
  const quick = { id: 'old-mod', kind: 'watch', says: 'y', check: () => [] }
  const runner = syncRunner({
    state: async () => ({ chats: [], chatPrefix: '' }), items: async () => new Map(), outbox: () => [], refused: () => [],
    apply: async () => ({ ok: true, result: {} }), wake: async () => null, noted: { load: async () => [], save: async () => {} },
    memory: { load: async () => null, save: async () => {} }, now: () => AT, marks: marks.job('sync'),
  }, [], [slow, quick])
  const answer = await runner.run()
  assert.deepEqual(answer.findings.map(one => one.key), ['slow 1'])
  const parts = marks.blocks().map(one => [one.part, one.ms, one.job])
  // B1638: and every other part of the run, in its order (the memory's copy too: the run changed it).
  assert.deepEqual(parts, [
    ['memoryRead', 0, 'sync'], ['memoryBefore', 0, 'sync'], ['view', 0, 'sync'], ['seen', 0, 'sync'], ['apply', 0, 'sync'],
    ['watch rule stale-checkpoint', 1400, 'sync'], ['watch rule old-mod', 0, 'sync'], ['memory', 0, 'sync'], ['memoryCopy', 0, 'sync'],
  ])
  const stall = { at: wall + 100, ms: 2300, kind: 'loop', requests: [], jobs: ['sync'] }
  assert.deepEqual(heldBy(stall, marks.blocks()), { part: 'watch rule stale-checkpoint', ms: 1400, job: 'sync' })
})

test('a child from the thread answers as one from the loop, and its start is never told to the marks as a block', async () => {
  const blocks = []
  const thread = spawnThread({ block: (part, ms) => blocks.push([part, ms]) })
  try {
    assert.deepEqual(await thread.run(process.execPath, ['-e', 'process.stdout.write("out"); process.stderr.write("err")']), { code: 0, stdout: 'out', stderr: 'err', error: null })
    assert.deepEqual(await thread.run(process.execPath, ['-e', 'process.stdin.pipe(process.stdout)'], { input: 'piped' }), { code: 0, stdout: 'piped', stderr: '', error: null })
    assert.deepEqual(await thread.run(process.execPath, ['-e', 'process.exit(3)']), { code: 3, stdout: '', stderr: '', error: null })
    assert.equal((await thread.run(process.execPath, ['-e', 'setTimeout(() => {}, 20000)'], { timeoutMs: 200 })).error, 'timeout')
    assert.equal((await thread.run(process.execPath, ['-e', 'process.stdout.write("x".repeat(5000))'], { maxBuffer: 100 })).error, 'maxBuffer')
    assert.match((await thread.run('no-such-program-b1603', [])).error, /ENOENT/)
    assert.equal(thread.onLoop(), false)
    assert.deepEqual(blocks, [], 'no start was made on the loop')
    // git through the thread answers as git from the loop.
    const here = ['-C', process.cwd(), 'rev-parse', 'HEAD']
    const head = await gitRunner(thread.run)(here)
    assert.match(head, /^[0-9a-f]{40}\r?\n$/)
    assert.equal(head, await gitRunner()(here))
    // A child that ends before it reads its input (EPIPE on its stdin) answers, and the thread lives on.
    assert.equal((await thread.run(process.execPath, ['-e', 'process.exit(0)'], { input: 'x'.repeat(4 * 1024 * 1024) })).code, 0)
    assert.equal((await thread.run(process.execPath, ['-e', 'process.stdout.write("still")'])).stdout, 'still')
    // Each stream counts its own bytes against maxBuffer, as execFile counts them.
    assert.deepEqual(await thread.run(process.execPath, ['-e', 'process.stdout.write("é".repeat(40)); process.stderr.write("e".repeat(60))'], { maxBuffer: 80 }), { code: 0, stdout: 'é'.repeat(40), stderr: 'e'.repeat(60), error: null })
    assert.equal((await thread.run(process.execPath, ['-e', 'process.stdout.write("é".repeat(41))'], { maxBuffer: 80 })).error, 'maxBuffer')
    assert.equal(await gitRunner(thread.run)(['-C', process.cwd(), 'rev-parse', 'no-such-ref-b1603']), null)
  } finally {
    await thread.close()
  }
})

test('no thread: the children start on the loop as before, and each start is a block of the marks', async () => {
  const blocks = []
  const thread = spawnThread({ makeWorker: () => { throw new Error('no threads here') }, block: (part, ms) => blocks.push([part, ms]) })
  assert.deepEqual(await thread.run(process.execPath, ['-e', 'process.stdout.write("on the loop")']), { code: 0, stdout: 'on the loop', stderr: '', error: null })
  assert.equal(thread.onLoop(), true)
  assert.deepEqual(blocks.map(([part, ms]) => [part, Number.isFinite(ms) && ms >= 0]), [['process start', true]])
})

test('a thread that ends answers its children as failed; after MOST_FAILURES ends in a row the children start on the loop', async () => {
  let made = 0
  const dying = () => {
    made += 1
    const worker = new EventEmitter()
    worker.postMessage = () => setImmediate(() => worker.emit('exit', 1))
    return worker
  }
  const thread = spawnThread({ makeWorker: dying })
  for (let one = 0; one < MOST_FAILURES; one++) {
    assert.deepEqual(await thread.run(process.execPath, ['-e', '']), { code: null, stdout: '', stderr: '', error: "the children's thread ended: exit 1" })
  }
  assert.equal(made, MOST_FAILURES, 'a new thread after each end')
  assert.equal(thread.onLoop(), true)
  assert.equal((await thread.run(process.execPath, ['-e', 'process.stdout.write("1")'])).stdout, '1')
  assert.equal(made, MOST_FAILURES)
})

test('git and PowerShell through a thread: the same flags, priority, input and answers as from the loop', async () => {
  const asked = []
  const run = answer => async (file, args, options) => { asked.push([file, args, options]); return answer }
  assert.equal(await gitRunner(run({ code: 0, stdout: 'abc\n', stderr: '', error: null }))(['status']), 'abc\n')
  assert.deepEqual(asked[0], ['git', ['--no-optional-locks', 'status'], { timeoutMs: 5000, maxBuffer: 4 * 1024 * 1024 }])
  assert.equal(await gitRunner(run({ code: 128, stdout: 'x', stderr: 'fatal', error: null }))(['status']), null)
  assert.equal(await gitRunner(run({ code: null, stdout: '', stderr: '', error: 'timeout' }))(['status']), null)
  asked.length = 0
  assert.equal(await powershell('Get-Process', '[1]', 9000, run({ code: 0, stdout: '[]', stderr: '', error: null })), '[]')
  const [[file, args, options]] = asked
  assert.equal(file, 'powershell.exe')
  // B1712: the script runs behind the one UTF-8 rule (src/psText.mjs).
  assert.deepEqual(args.slice(-2), ['-Command', inUtf8('Get-Process')])
  assert.deepEqual(options, { input: '[1]', timeoutMs: 9000, maxBuffer: 256 * 1024 * 1024, priority: 10 })
  await assert.rejects(powershell('x', '', 9000, run({ code: 1, stdout: '', stderr: 'Access denied\nmore', error: null })), /^Error: Access denied$/)
  await assert.rejects(powershell('x', '', 9000, run({ code: null, stdout: '', stderr: '', error: 'timeout' })), /^Error: PowerShell did not answer in 9 s$/)
})

test('one runner for every git and PowerShell start: always windowsHide (no console window), in the thread and in this process', async () => {
  const made = []
  const fake = (file, args, options) => {
    made.push([file, options.windowsHide])
    const child = new EventEmitter()
    child.pid = 1
    child.kill = () => {}
    const pipe = () => Object.assign(new EventEmitter(), { setEncoding() { return this }, end() {} })
    Object.assign(child, { stdin: pipe(), stdout: pipe(), stderr: pipe() })
    setImmediate(() => child.emit('close', 0))
    return child
  }
  const tools = { spawn: fake, setPriority: () => {}, clock: () => 0 }
  // The fallback on the loop and the thread's code are the same runChild; the default runners (no thread) go through it too.
  const thread = spawnThread({ makeWorker: () => { throw new Error('none') }, tools })
  await gitRunner(thread.run)(['status'])
  await powershell('x', '', 1000, thread.run)
  assert.deepEqual(made, [['git', true], ['powershell.exe', true]])
  assert.equal(gitRunner().length, 1)
  assert.match(String(gitRunner), /run = runHere/, 'the board\'s other git looks (and the state thread\'s) start through the same runner')
  assert.match(String(powershell), /run = runHere/)
  // F156 (clean-up E2): the exit runners moved onto the same runner start through it by default (an answer at 'close'; a cut is an error).
  const { gitCall } = await import('../src/goliveRunner.mjs')
  const { runOnce } = await import('../src/newProject.mjs')
  const { powershell: browsersPowershell } = await import('../src/supervisor/browsers.mjs')
  const { callClaude } = await import('../src/dayRecap.mjs')
  for (const [name, one] of [['goliveRunner gitCall', gitCall], ['newProject runOnce', runOnce], ['supervisor/browsers powershell', browsersPowershell], ['dayRecap callClaude', callClaude]]) {
    assert.match(String(one), /\brun = runHere\b/, `${name} starts through runHere by default`)
  }
})

// F156 (exit runners): Node may give a child's 'exit' before its output is read; the one runner answers at 'close', and a child
// whose time limit fired between its 'exit' and its 'close' answers 'timeout' (a cut), never a clean code 0.
const exitFirstChild = () => {
  const child = new EventEmitter()
  child.pid = 1
  child.kill = () => {}
  Object.assign(child, { stdin: null, stdout: new PassThrough(), stderr: new PassThrough() })
  return child
}

test('F156: a child that exits 0 and is cut by its time limit before its close answers "timeout", never a clean answer', async () => {
  const child = exitFirstChild()
  const tools = { spawn: () => child, setPriority: () => {}, clock: () => 0 }
  const answer = new Promise(resolve => { runChild({ file: 'git', args: [], input: null, timeoutMs: 5, maxBuffer: 1024 }, tools, resolve) })
  child.emit('exit', 0)
  await new Promise(resolve => setTimeout(resolve, 40))
  child.stdout.end()
  child.stderr.end()
  child.emit('close', 0)
  const done = await answer
  assert.equal(done.error, 'timeout')
})

test('F156: a child that exits 0 before its output is read answers with all of its output, at its close', async () => {
  const child = exitFirstChild()
  const tools = { spawn: () => child, setPriority: () => {}, clock: () => 0 }
  const answer = new Promise(resolve => { runChild({ file: 'git', args: [], input: null, timeoutMs: 5000, maxBuffer: 1024 }, tools, resolve) })
  child.emit('exit', 0)
  child.stdout.end('abc123 refs/heads/x\n')
  child.stderr.end('')
  await new Promise(resolve => setImmediate(resolve))
  child.emit('close', 0)
  assert.deepEqual(await answer, { code: 0, stdout: 'abc123 refs/heads/x\n', stderr: '', error: null })
})

test('sync reads the store the board keeps: a write and its reset show at the next run, never the read from before it', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'b1603-store-'))
  try {
    const item = (id, title) => ({ head: new Map([['Id', id], ['Kind', 'step'], ['Title', title], ['State', 'new']]), sections: new Map() })
    await writeStore(dir, { items: new Map([['B1', item('B1', 'One')]]), activities: [] })
    let now = 0
    const keeper = storeKeeper({ dir, clock: () => now })
    let fresh = 0
    const readFresh = () => { fresh += 1; return readStore(dir) }
    assert.deepEqual([...(await keptItemsOf(keeper, readFresh)).keys()], ['B1'])
    await writeItem(dir, item('B2', 'Two'))
    now += 1000
    assert.deepEqual([...(await keptItemsOf(keeper, readFresh)).keys()], ['B1'], 'kept within its reread time: the board resets it on each write')
    keeper.reset()
    assert.deepEqual([...(await keptItemsOf(keeper, readFresh)).keys()].sort(), ['B1', 'B2'], 'after the write\'s reset: read anew')
    assert.equal(fresh, 0, 'never a whole read of its own while the keeper reads')
    assert.deepEqual([...(await keptItemsOf(null, readFresh)).keys()].sort(), ['B1', 'B2'])
    assert.equal(fresh, 1)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('review lens 2: no thread given (null) is the default runner, never a call of null: the CPU keeper\'s listing still works', async () => {
  assert.equal(await gitRunner(null)(['-C', process.cwd(), 'rev-parse', 'HEAD']), await gitRunner()(['-C', process.cwd(), 'rev-parse', 'HEAD']))
  if (process.platform === 'win32') {
    assert.equal((await powershell('Write-Output 7', '', 20_000, null)).trim(), '7')
    assert.ok((await windowsProcesses.list()).some(one => one.pid === process.pid))
  }
})

test('review lens 2: a keeper read that began before a write\'s reset is answered but never kept, so the next read is fresh', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'b1603-race-'))
  try {
    const item = id => ({ head: new Map([['Id', id], ['Kind', 'step'], ['Title', id], ['State', 'new']]), sections: new Map() })
    await writeStore(dir, { items: new Map([['B1', item('B1')]]), activities: [] })
    let release
    const gate = new Promise(done => { release = done })
    let held = true
    const real = await import('node:fs/promises')
    const fs = { readFile: real.readFile, writeFile: real.writeFile, rename: real.rename, rm: real.rm, mkdir: real.mkdir, open: real.open, stat: real.stat, readdir: async (...args) => { const names = await real.readdir(...args); if (held) { held = false; await gate } return names } }
    const keeper = storeKeeper({ dir, clock: () => 0, fs })
    // A read starts (a state build, a chat's call) and lists the store; then a write lands and resets the keeper.
    const early = keeper()
    await new Promise(done => setTimeout(done, 50))
    // The board's write, through the same files (a write drops the shared listing, work/store.mjs B917).
    await writeItem(dir, item('B2'), fs)
    keeper.reset()
    release()
    assert.deepEqual([...(await early).items.keys()], ['B1'], 'the early read answers its caller with what it listed')
    assert.deepEqual([...(await keeper()).items.keys()].sort(), ['B1', 'B2'], 'and is not kept: the next read is anew')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('review lens 2: the rules of one run judge the outbox as it stood at the run\'s start, also when a word changes between rules', async () => {
  const live = [{ id: 'w1', to: 'Worker 2', state: 'waiting' }]
  const states = []
  const first = { id: 'first', kind: 'watch', says: 'x', check: view => { states.push(view.outbox[0].state); setImmediate(() => { live[0].state = 'delivered' }); return [] } }
  const second = { id: 'second', kind: 'watch', says: 'y', check: view => { states.push(view.outbox[0].state); return [] } }
  const runner = syncRunner({
    state: async () => ({ chats: [] }), items: async () => new Map(), outbox: () => live, refused: () => [],
    apply: async () => ({ ok: true, result: {} }), wake: async () => null, noted: { load: async () => [], save: async () => {} }, now: () => AT,
  }, [], [first, second])
  await runner.run()
  assert.deepEqual(states, ['waiting', 'waiting'])
  assert.equal(live[0].state, 'delivered', 'the store\'s own record changed meanwhile')
})

test('chat 1\'s review: the thread starts one child per turn, in order, so a batch never eats the first ones\' time limits', async () => {
  const turns = []
  const started = []
  const jobs = queueOf(job => started.push(job), next => turns.push(next))
  jobs.push('a')
  jobs.push('b')
  jobs.push('c')
  assert.deepEqual(started, [], 'nothing starts in the turn that queued it')
  assert.equal(turns.length, 1, 'one turn asked for, not one per job')
  turns.shift()()
  assert.deepEqual(started, ['a'])
  turns.shift()()
  assert.deepEqual(started, ['a', 'b'])
  jobs.push('d')
  assert.equal(turns.length, 1, 'a job queued while the queue turns asks for no second turn')
  turns.shift()()
  turns.shift()()
  assert.deepEqual(started, ['a', 'b', 'c', 'd'])
  turns.shift()()
  assert.equal(turns.length, 0, 'an empty queue stops turning')
  jobs.push('e')
  assert.equal(turns.length, 1)
  turns.shift()()
  assert.deepEqual(started, ['a', 'b', 'c', 'd', 'e'])
  // A real batch through the thread: every child answers its own words.
  const thread = spawnThread()
  try {
    const answers = await Promise.all([1, 2, 3, 4, 5, 6].map(n => thread.run(process.execPath, ['-e', `process.stdout.write("${n}")`])))
    assert.deepEqual(answers.map(one => one.stdout), ['1', '2', '3', '4', '5', '6'])
  } finally {
    await thread.close()
  }
})

test('chat 1\'s review: the rules see the outbox as it stands after the looks, so a word sent during them is seen as sent', async () => {
  const live = [{ id: 'w1', to: 'Worker 2', state: 'waiting' }]
  let seen = null
  const rule = { id: 'counts', kind: 'watch', says: 'x', check: view => { seen = view.outbox.map(one => one.id); return [] } }
  const runner = syncRunner({
    state: async () => ({ chats: [] }), items: async () => new Map(), outbox: () => live, refused: () => [],
    apply: async () => ({ ok: true, result: {} }), wake: async () => null, noted: { load: async () => [], save: async () => {} }, now: () => AT,
    // The git looks take seconds; the reconciler sends a word meanwhile.
    bases: async () => { live.push({ id: 'w2', to: 'Worker 3', state: 'waiting' }); return [] },
  }, [], [rule])
  await runner.run()
  assert.deepEqual(seen, ['w1', 'w2'])
})

// B1638: B1603's check undid the wiring of all this in server.mjs (git and PowerShell back on the loop, the whole store read anew, no
// marks), and every test still passed. It now stands in one function (src/supervisor/syncPorts.mjs), and these look at it.

const item = (id, title = id) => ({ head: new Map([['Id', id], ['Kind', 'step'], ['Title', title], ['State', 'new']]), sections: new Map() })

/** The sync run's ports as the board wires them, over files in memory; `started` is every child its thread was asked for. */
function wired({ marks = rebuildMarks(), keeper = async () => ({ ok: true, items: new Map() }), readFresh = async () => ({ items: new Map() }), texts = {}, listsProcesses = true } = {}) {
  const started = []
  const written = []
  const ports = syncPorts({
    marks, keeper, readFresh, repos: () => [{ dir: 'C:/one', base: 'main' }, { dir: 'C:/two', base: 'trunk' }],
    leftoverRules: () => ({ project: '', keep: [] }), listsProcesses,
    files: { sync: 'sync.json', syncBefore: 'data/sync.json', supervisor: 'supervisor.json' },
    kept: async (file, parse, report) => { report?.({ missing: texts[file] === undefined }); return texts[file] === undefined ? null : parse(texts[file]) }, write: async (file, text) => { written.push([file, text]) },
    thread: ({ block }) => ({
      block,
      run: async (file, args) => {
        started.push([file, args.find(one => ['rev-parse', 'for-each-ref', 'worktree', '-Command'].includes(one))])
        return { code: 0, stdout: file === 'git' ? '' : '[]', stderr: '', error: null }
      },
    }),
  })
  return { ports, started, written }
}

test('B1638, the board\'s wiring: sync\'s git and its process listing start in the thread', async () => {
  const { ports, started } = wired()
  await ports.bases()
  assert.deepEqual(started.splice(0).map(one => one.join(' ')).sort(), ['git for-each-ref', 'git for-each-ref', 'git rev-parse', 'git rev-parse', 'git rev-parse', 'git rev-parse'])
  await ports.branches()
  assert.deepEqual([...new Set(started.map(one => one.join(' ')))].sort(), ['git for-each-ref', 'git worktree'])
  assert.equal(started.splice(0).length, 8)
  await ports.leftovers({ items: new Map(), now: AT })
  assert.deepEqual([...new Set(started.splice(0).map(one => one.join(' ')))], ['git worktree'])
  assert.deepEqual(await ports.processes(), [])
  assert.deepEqual(started, [['powershell.exe', '-Command']])
  assert.equal('processes' in wired({ listsProcesses: false }).ports, false)
  // Its starts on the loop (the fallback) are told to sync's marks.
  const marks = rebuildMarks()
  let told = null
  syncPorts({ marks, keeper: async () => null, thread: ({ block }) => { told = block; return { run: async () => null } } })
  told('process start', 900)
  assert.deepEqual(marks.blocks().map(one => [one.part, one.ms, one.job]), [['process start', 900, 'sync']])
})

// B1677: the test above gives a thread of its own, so the board's real one was never looked at: syncPorts with its own default put
// back to the loop passed every test. Here the default is used as it is, over a real repository, and Node itself says where each
// child starts: the channel 'child_process' tells only of children this thread (the loop's) starts, never of a worker thread's. No
// clock, no stand-in. The same calls with the loop's runner are the control: the channel must hear them, so it cannot go silent.
async function startsOnLoop(thread) {
  const dir = await mkdtemp(join(tmpdir(), 'b1677-'))
  const heard = []
  const hear = message => { heard.push(message) }
  try {
    const git = args => execFileSync('git', ['-C', dir, ...args], { windowsHide: true, stdio: 'ignore' })
    git(['init', '-q', '-b', 'main'])
    git(['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'one'])
    const ports = syncPorts({
      marks: rebuildMarks(), keeper: async () => ({ ok: true, items: new Map() }), readFresh: async () => ({ items: new Map() }),
      repos: () => [{ dir, base: 'main' }], leftoverRules: () => ({ project: '', keep: [] }), listsProcesses: process.platform === 'win32',
      files: { sync: 'sync.json', syncBefore: 'data/sync.json', supervisor: 'supervisor.json' }, kept: async () => null, write: async () => {},
      ...(thread === undefined ? {} : { thread }),
    })
    const counts = {}
    const answers = {}
    subscribe('child_process', hear)
    for (const [name, call] of [['bases', () => ports.bases()], ['branches', () => ports.branches()],
      ['leftovers', () => ports.leftovers({ items: new Map(), now: AT })], ...(ports.processes ? [['processes', () => ports.processes()]] : [])]) {
      const before = heard.length
      answers[name] = await call()
      counts[name] = heard.length - before
    }
    return { counts, answers, dir }
  } finally {
    unsubscribe('child_process', hear)
    await removeDir(dir)
  }
}

test('B1677, the board\'s wiring with its own thread: sync\'s git and its PowerShell start in the thread, never on the loop', async () => {
  const { counts, answers, dir } = await startsOnLoop(undefined)
  // The children ran: their answers are the repository's.
  assert.equal(answers.bases.length, 1)
  assert.equal(answers.bases[0].name, dir.split(/[\\/]/).at(-1))
  assert.deepEqual(answers.branches[0].heads, ['main'])
  if (process.platform === 'win32') assert.ok(answers.processes.some(one => one.pid === process.pid), 'the listing holds this test\'s own process')
  // None of them started on the loop.
  assert.deepEqual(counts, { bases: 0, branches: 0, leftovers: 0, ...(process.platform === 'win32' ? { processes: 0 } : {}) })
  // The control: the same calls with the loop's runner are heard, each of them.
  const loop = await startsOnLoop(() => ({ run: runHere }))
  for (const [name, count] of Object.entries(loop.counts)) assert.ok(count > 0, `${name} on the loop is heard`)
  assert.deepEqual(loop.answers.branches[0].heads, ['main'])
})

test('B1638, the board\'s wiring: sync reads the store the board keeps, timed as its own only for the run', async () => {
  const given = []
  let fresh = 0
  const marks = rebuildMarks()
  const { ports } = wired({
    marks,
    keeper: async ({ mark }) => { given.push(mark); return { ok: true, items: new Map([['B1', item('B1')]]) } },
    readFresh: async () => { fresh += 1; return { items: new Map() } },
  })
  assert.deepEqual([...(await ports.items({ mark: ports.marks })).keys()], ['B1'])
  assert.equal(fresh, 0, 'never a whole read of its own')
  assert.equal(given[0], ports.marks)
  // The health summary's and the incidents' reads are not sync's.
  await ports.items()
  given[1].sync('storeCopy', () => {})
  assert.deepEqual(marks.blocks(), [])
  // Without the board's keeper every run would read the whole store anew: the board does not start so (the real board of
  // stallLogBoard.test.mjs shows that server.mjs hands it in).
  assert.throws(() => wired({ keeper: null }), /store keeper/)
  // A keeper that cannot read: a whole read, with the same marks.
  const asked = []
  const unread = wired({ keeper: async () => ({ ok: false }), readFresh: async read => { asked.push(read.mark); return { items: new Map() } } })
  await unread.ports.items({ mark: unread.ports.marks })
  assert.deepEqual(asked, [unread.ports.marks])
})

test('B1638: sync.json and supervisor.json are read and written as before (the older sync.json while the new one is not there)', async () => {
  const { ports, written } = wired({ texts: { 'data/sync.json': '{"noted":["a",3],"seen":{"k":1}}', 'supervisor.json': '{"runs":{}}' } })
  assert.deepEqual(await ports.noted.load(), { noted: ['a'], seen: { k: 1 } })
  assert.deepEqual(await ports.memory.load(), { runs: {} })
  await ports.noted.save({ noted: ['b'], seen: {} })
  await ports.memory.save({ runs: { x: [] } })
  assert.deepEqual(written, [['sync.json', '{"noted":["b"],"seen":{}}'], ['supervisor.json', '{"runs":{"x":[]}}']])
  assert.deepEqual(await wired({ texts: { 'sync.json': '{"noted":["new"]}', 'data/sync.json': '{"noted":["old"]}' } }).ports.noted.load(), { noted: ['new'], seen: {} })
  assert.equal(await wired().ports.noted.load(), null, "B1708: nothing to read, or it cannot be read: null, not an empty start")
})

/**
 * A whole sync run as the board wires it, over a store of 70 files, where `slow(hold)` makes one thing slow: `hold()` is 1.4 s on the
 * loop, once. Answers the stall the loop's timer then notes (its holder found by the marks) in words.
 */
async function slowRun(t, slow) {
  let wall = AT
  let clock = 0
  let held = false
  const hold = () => {
    if (held) return
    held = true
    clock += 1400
    wall += 1400
  }
  const names = Array.from({ length: 70 }, (one, n) => `B${n + 1}.md`)
  const text = name => `Id: ${name.slice(0, -3)}\nKind: step\nTitle: One\nState: new\n`
  const marks = rebuildMarks({ now: () => wall, clock: () => clock })
  const made = { hold, marks, names, text, findings: [], apply: async () => ({ ok: true, result: {} }) }
  slow(made)
  const keeper = storeKeeper({ dir: `b1638-${Math.random()}`, clock: () => wall, fs: { readdir: async () => made.names, readFile: async (file, kind) => (/B\d+\.md$/.test(file) ? made.text(file.split(/[\\/]/).at(-1), kind) : Promise.reject(Object.assign(new Error('none'), { code: 'ENOENT' }))) } })
  const { ports } = wired({ marks, keeper, texts: { 'sync.json': '{"noted":["sync-mark"],"seen":{"seen-mark":1}}', 'supervisor.json': `{"queueSeen":{"memory-mark":${AT}}}` } })
  const log = stallLog({ now: () => wall, startedAt: AT - 60_000, blocks: marks.blocks, overMs: 1000 })
  const from = wall
  const runner = syncRunner({
    ...ports, state: async () => ({ chats: [], chatPrefix: '' }), outbox: () => [], refused: () => [], apply: made.apply, wake: async () => null, now: () => AT,
    processes: undefined, bases: undefined, branches: undefined, leftovers: undefined,
  }, [{ id: 'repairs', kind: 'repair', says: 'x', check: (view, ctx) => { ctx.observed.push('seen-again'); return made.findings } }], [{ id: 'watches', kind: 'watch', says: 'y', check: () => [] }])
  await log.track('job', 'sync', () => runner.run())
  assert.equal(held, true, 'the slow part ran')
  t.mock.restoreAll()
  const stall = log.tick(from, wall, 0)
  assert.equal(stall.ms, 1400)
  return stallWords(stallOf(stall), clockOf)
}
const heldWords = words => `20:18 1.4 s the loop blocked (jobs: sync; held by sync's ${words} 1.4 s)`

/** `JSON[name]` held at its `nth` call that `is` true for. */
const slowJson = (t, name, hold, is, nth = 1) => {
  const real = JSON[name]
  let seen = 0
  t.mock.method(JSON, name, (...args) => {
    if (is(args[0]) && (seen += 1) === nth) hold()
    return real(...args)
  })
}
const isMemoryText = value => typeof value === 'string' && value.includes('memory-mark')
const isMemory = value => value?.queueSeen?.['memory-mark'] !== undefined

const SLOW_PARTS = {
  'store listing': () => one => { one.names = Object.assign([...one.names], { filter(...args) { one.hold(); return Array.prototype.filter.apply(this, args) } }) },
  'store parse': () => one => {
    const { text } = one
    one.text = name => (name === 'B65.md' ? { toString: () => { one.hold(); return text(name) } } : text(name))
  },
  'store copy': t => one => {
    const real = Map.prototype.set
    t.mock.method(Map.prototype, 'set', function set(key, value) {
      if (value?.head instanceof Map && value?.sections instanceof Map) one.hold()
      return real.call(this, key, value)
    })
  },
  'carrying out of the findings': () => one => { one.findings = [{ check: 'x', key: 'x', get text() { one.hold(); return 'a worktree' }, fix: { do: 'list' } }] },
  'sync.json read': t => one => slowJson(t, 'parse', one.hold, value => typeof value === 'string' && value.includes('sync-mark')),
  'sync.json write': t => one => slowJson(t, 'stringify', one.hold, value => Array.isArray(value?.noted) && value.noted.includes('sync-mark')),
  'sync.json compare': t => one => slowJson(t, 'stringify', one.hold, value => Array.isArray(value) && value[0]?.[0] === 'seen-mark'),
  'memory read': t => one => slowJson(t, 'parse', one.hold, isMemoryText),
  'first memory text': t => one => slowJson(t, 'stringify', one.hold, isMemory),
  'memory JSON': t => one => slowJson(t, 'stringify', one.hold, isMemory, 2),
  'memory copy': t => one => slowJson(t, 'parse', one.hold, isMemoryText, 2),
  'memory write': t => one => slowJson(t, 'stringify', one.hold, isMemory, 3),
}

for (const [words, slow] of Object.entries(SLOW_PARTS)) {
  test(`B1638: a slow ${words} in a sync run: its stall names it`, async t => {
    assert.equal(await slowRun(t, slow(t)), heldWords(words))
  })
}

test('B1638: a port that works 1.4 s while a finding is carried out is never sync\'s own part', async t => {
  const words = await slowRun(t, one => {
    one.findings = [{ check: 'x', key: 'x', text: 'B1 waits', fix: { do: 'unblock', id: 'B1', on: 'B2' } }]
    one.apply = async () => { one.hold(); return { ok: true, result: {} } }
  })
  assert.equal(words, '20:18 1.4 s the loop blocked (jobs: sync; held by no timed part)')
})

test('B1638: a read of a store of 5,800 files adds a few blocks to the marks, never one per file; one that nobody times adds none', async () => {
  const FILES = 5800
  const names = Array.from({ length: FILES }, (one, n) => `B${n + 1}.md`)
  const gone = async () => { throw Object.assign(new Error('none'), { code: 'ENOENT' }) }
  let parsed = 0
  const fs = {
    readdir: async () => names,
    stat: async () => ({ mtimeMs: 1, ctimeMs: 1, size: 1, ino: 1 }),
    readFile: async file => {
      const id = /(B\d+)\.md$/.exec(file)?.[1]
      if (id === undefined) return gone()
      parsed += 1
      return `Id: ${id}\nKind: step\nTitle: One\nState: new\n`
    },
  }
  // Each clock read is 0.1 ms later, so every parse takes 0.1 ms: 580 ms in all.
  let clock = 0
  const marks = rebuildMarks({ clock: () => (clock += 0.1) })
  const keeper = storeKeeper({ dir: 'b1638-5800', fs })
  assert.equal((await keptItemsOf(keeper, null, marks.job('sync'))).size, FILES)
  assert.equal(parsed, FILES)
  const blocks = marks.blocks()
  assert.deepEqual([...new Set(blocks.map(one => `${one.job} ${one.part}`))].sort(), ['sync storeCopy', 'sync storeList', 'sync storeParse'])
  // At most 5 stretches of 100 ms or more and one shorter, with the listing and the copy.
  assert.ok(blocks.length <= 8, `${blocks.length} blocks`)
  keeper.reset()
  await keeper()
  assert.equal(marks.blocks().length, blocks.length)
})

test('B1638: a run writes a line with its parts\' longest blocks and its delays over 1 s; the file stays capped, also after a restart', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'b1638-runs-'))
  try {
    const file = join(dir, 'data', 'sync-runs.jsonl')
    let wall = AT
    let clock = 0
    const hold = ms => { wall += ms; clock += ms }
    const marks = rebuildMarks({ now: () => wall, clock: () => clock })
    const stalls = stallLog({ now: () => wall, startedAt: AT - 60_000, blocks: marks.blocks })
    let tick = null
    watchLoop(stalls, { now: () => wall, mono: () => wall, setTimer: fn => { tick = fn } })
    // The loop's timer runs once after the run (its last block ends with it), before the line is made.
    const options = { file, blocks: marks.blocks, delays: stalls.delaysDuring, now: () => wall, settle: async () => tick() }
    const runs = syncRuns(options)
    const sync = marks.job('sync')
    // Before the run: not its part, nor its delay.
    sync.sync('view', () => hold(1700))
    tick()
    const end = runs.begin()
    const job = stalls.begin('job', 'sync')
    const from = wall
    sync.sync('view', () => hold(20))
    sync.sync('watch rule stale-checkpoint', () => hold(300))
    sync.sync('watch rule stale-checkpoint', () => hold(90))
    marks.after('json', 250)
    tick()
    hold(400)
    sync.sync('memory', () => hold(1900))
    const to = wall
    end()
    job()
    await runs.saved()
    const read = async () => (await readFile(file, 'utf8')).trimEnd().split('\n').map(line => JSON.parse(line))
    const [line, ...more] = await read()
    assert.deepEqual(more, [])
    assert.deepEqual(line, {
      from, to, parts: { view: 20, 'watch rule stale-checkpoint': 300, memory: 1900 },
      delays: [{ at: to, ms: 1800, held: { part: 'memory', ms: 1900, job: 'sync' }, jobs: ['sync'] }],
    })
    // Over the newest MOST_RUNS the oldest go; a board that starts anew goes on with the file's.
    for (let n = 0; n < MOST_RUNS + 2; n += 1) {
      hold(1000)
      const done = runs.begin()
      tick()
      done()
      await runs.saved()
    }
    assert.equal((await read()).length, MOST_RUNS)
    const last = (await read()).at(-1).from
    const again = syncRuns(options)
    hold(1000)
    again.begin()()
    await again.saved()
    const after = await read()
    assert.deepEqual([after.length, after.at(-2).from, after.at(-1).from], [MOST_RUNS, last, wall])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('B1638: a part of a run is one of sync\'s whose block ended in it', () => {
  const blocks = [
    { part: 'view', at: 100, ms: 50, job: 'sync' }, { part: 'view', at: 190, ms: 20, job: 'sync' }, { part: 'memory', at: 300, ms: 0, job: 'sync' },
    { part: 'json', at: 250, ms: 500 }, { part: 'memory', at: 401, ms: 90, job: 'sync' },
  ]
  assert.deepEqual(partsOf(blocks, 200, 400), { view: 20, memory: 0 })
})

test('B1638: a line that cannot be made or written never stops sync; each run of the Supervisor has its line, to the end of what follows it', async t => {
  const told = []
  const loops = { run: async (name, fn) => { try { return await fn() } catch (error) { told.push(['failed', name, error.message]); return null } }, failed: (name, error) => told.push(['failed', name, error.message]) }
  const ports = {
    loops, state: async () => ({ chats: [], chatPrefix: '' }), items: async () => new Map(), outbox: () => [], refused: () => [],
    apply: async () => { told.push('filed'); return { ok: true, result: {} } }, wake: async () => null, noted: { load: async () => [], save: async () => {} }, now: () => AT,
  }
  const timers = { setInterval: (fn, ms) => { if (ms === 180_000) timers.sync = fn; return 1 }, clearInterval: () => {} }
  // B1886 (B1650 remark 3): `saved` is the real runs' write wait; a run must never call it (a write that hangs would hold the run), so a call
  // of it is told, and 'end' must stay last.
  const lines = { begin: () => { told.push('begin'); return () => told.push('end') }, saved: async () => { told.push('saved') } }
  const supervisor = createSupervisor({ ...ports, timers, runs: lines })
  supervisor.start()
  for (const run of [() => timers.sync(), () => supervisor.run({ asked: true }), () => supervisor.checkNow()]) {
    told.length = 0
    assert.notEqual(await run(), null)
    assert.deepEqual([told[0], told.at(-1)], ['begin', 'end'], JSON.stringify(told))
    assert.equal(told.filter(one => one === 'begin' || one === 'end').length, 2)
    assert.ok(!told.includes('saved'), 'a run never waits for its line\'s write: ' + JSON.stringify(told))
  }
  // A run that fails has its line too, and is told as before.
  const failing = createSupervisor({ ...ports, runs: lines, state: async () => { throw new Error('no state') } })
  told.length = 0
  assert.equal(await failing.run({ asked: true }), null)
  assert.deepEqual(told, ['begin', ['failed', 'sync', 'no state'], 'end'])
  // A disk that fails, a file that cannot be read, marks that fail: the run goes on, and the next line is written once it can be.
  let fails = 'write'
  const wrote = []
  const dir = await mkdtemp(join(tmpdir(), 'b1638-disk-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const runs = syncRuns({
    file: join(dir, 'sync-runs.jsonl'), settle: async () => {}, now: () => AT, delays: () => [],
    blocks: () => { if (fails === 'blocks') throw new Error('no marks'); return [] },
    read: async () => { if (fails === 'read') throw Object.assign(new Error('busy'), { code: 'EBUSY' }); return '' },
    write: async (file, text) => { if (fails === 'write') throw Object.assign(new Error('full'), { code: 'ENOSPC' }); wrote.push(text) },
  })
  const steady = createSupervisor({ ...ports, runs })
  for (fails of ['read', 'write', 'blocks', null]) {
    assert.notEqual(await steady.run({ asked: true }), null, `with ${fails} failing`)
    await runs.saved()
  }
  assert.equal(wrote.length, 1)
  assert.equal(wrote[0].trimEnd().split('\n').length, 3, 'the lines the failed read and write left go with the next')
})

test('B1638, chat 1\'s review: the runs\' file is capped by number and by size, the oldest lines go first', async () => {
  assert.deepEqual(newestOf(['a', 'b', 'c'], 2, 100), ['b', 'c'])
  // Each line counts with its line end: 3 + 1 and 3 + 1 fit in 8, not in 7.
  assert.deepEqual(newestOf(['aaa', 'bbb', 'ccc'], 9, 8), ['bbb', 'ccc'])
  assert.deepEqual(newestOf(['aaa', 'bbb', 'ccc'], 9, 7), ['ccc'])
  assert.deepEqual(newestOf(['a', 'x'.repeat(20)], 9, 10), ['a'], 'a line too long for the file is left out, alone')
  // 300 runs whose lines are 20 KB each, on a board started on a file that is already too large: never over MOST_SIZE.
  const wrote = []
  const runs = syncRuns({
    file: join(tmpdir(), 'sync-runs.jsonl'), settle: async () => {}, now: () => AT, blocks: () => [],
    delays: () => [{ at: AT, ms: 1200, held: null, jobs: ['x'.repeat(20_000)] }],
    read: async () => `${'{"old":1}\n'.repeat(90_000)}`, write: async (file, text) => { wrote.push(text.length) },
  })
  for (let n = 0; n < 300; n += 1) {
    runs.begin()()
    await runs.saved()
  }
  assert.equal(wrote.length, 300)
  assert.ok(Math.max(...wrote) <= MOST_SIZE, `${Math.max(...wrote)}`)
  assert.ok(wrote.at(-1) > MOST_SIZE - 25_000, 'and no smaller than it may be')
})

test('B1638, chat 1\'s review: a write that never ends holds no run, and nothing piles up behind it; once it ends, one write takes the newest lines', async () => {
  const writes = []
  let free
  const stuck = new Promise(done => { free = done })
  let at = AT
  const runs = syncRuns({
    file: join(tmpdir(), 'sync-runs.jsonl'), settle: async () => {}, now: () => at, delays: () => [], blocks: () => [], read: async () => '',
    write: (file, text) => { writes.push(text); return writes.length === 1 ? stuck : Promise.resolve() },
  })
  const supervisor = createSupervisor({
    loops: { run: async (name, fn) => fn(), failed: (name, error) => { throw error } }, runs,
    state: async () => ({ chats: [], chatPrefix: '' }), items: async () => new Map(), outbox: () => [], refused: () => [],
    apply: async () => ({ ok: true, result: {} }), wake: async () => null, noted: { load: async () => [], save: async () => {} }, now: () => AT,
  })
  // Far more runs than the file keeps, all while the first write hangs: each ends, and no second write starts.
  for (let n = 0; n < MOST_RUNS + 30; n += 1) {
    at += 1000
    assert.notEqual(await supervisor.run({ asked: true }), null)
  }
  await new Promise(done => setImmediate(done))
  assert.equal(writes.length, 1, 'one write at a time')
  free()
  await runs.saved()
  assert.equal(writes.length, 2, 'one write for all that waited')
  const kept = writes[1].trimEnd().split('\n').map(line => JSON.parse(line).from)
  assert.deepEqual([kept.length, kept[0], kept.at(-1)], [MOST_RUNS, AT + 31_000, AT + 130_000])
})

test('B1638, chat 1\'s review: the marks and the run\'s line add no read of the store or its files and no state rebuild of their own', async () => {
  /** What a run with what follows it reads, the board's marks and lines kept (`kept`) or not. */
  const reads = async isKept => {
    const told = []
    const marks = rebuildMarks()
    const fs = {
      readdir: async () => { told.push('readdir'); return ['B1.md', 'B2.md'] },
      stat: async file => { told.push(`stat ${file.slice(-5)}`); return { mtimeMs: 1, ctimeMs: 1, size: 1, ino: 1 } },
      readFile: async file => {
        told.push(`read ${file.split(/[\\/]/).at(-1)}`)
        if (!/B\d\.md$/.test(file)) throw Object.assign(new Error('none'), { code: 'ENOENT' })
        return `Id: ${file.slice(-5, -3)}\nKind: step\nTitle: One\nState: new\n`
      },
    }
    const keeper = storeKeeper({ dir: `b1638-reads-${isKept}`, fs, clock: () => AT })
    const { ports, started } = wired({ marks, keeper, texts: { 'sync.json': '{}', 'supervisor.json': '{}' } })
    const { load } = ports.memory
    const stalls = stallLog({ blocks: marks.blocks })
    const supervisor = createSupervisor({
      ...ports, ...(isKept ? {} : { marks: undefined }),
      memory: { ...ports.memory, load: async given => { told.push('supervisor.json'); return load(given) } },
      runs: isKept ? syncRuns({ file: 'sync-runs.jsonl', blocks: marks.blocks, delays: stalls.delaysDuring, settle: async () => {}, read: async () => '', write: async () => {} }) : null,
      loops: { run: async (name, fn) => fn(), failed: (name, error) => { throw error } },
      state: async () => { told.push('state'); return { chats: [], chatPrefix: '' } },
      outbox: () => [], refused: () => [], apply: async () => ({ ok: true, result: {} }), wake: async () => null, now: () => AT,
    })
    for (let n = 0; n < 3; n += 1) {
      keeper.reset()
      assert.notEqual(await supervisor.run({ asked: true }), null)
    }
    assert.equal(marks.blocks().some(one => one.part === 'storeCopy'), isKept)
    return { told, started: started.map(one => one.join(' ')) }
  }
  const without = await reads(false)
  assert.ok(without.told.filter(one => one === 'state').length >= 3 && without.told.includes('readdir'))
  assert.deepEqual(await reads(true), without)
})
