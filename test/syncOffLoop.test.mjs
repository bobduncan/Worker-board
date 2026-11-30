// B1603 (X93, its sixth return): the Supervisor's sync held the board's loop 2-4 s every 3 minutes. B1579's proof hour (2026-11-28
// 20:03-21:03, N2625) had four loop stalls over 1 s, all with sync in flight (20:06:47 2.3 s, 20:18:43 2.3 s with sync alone, 20:55:06
// 3.4 s, 21:01:07 3.7 s), none held by a part of the state rebuild. Measured on this PC: one git start blocks the loop that makes it
// 0.4-1.7 s (10 starts from the loop: its longest gap 1012 ms; the same from a worker thread: 17 ms), and sync made about 15 of them and
// one PowerShell listing per run; its rules ran ~240 ms in one block. Here: the children start from a thread (src/spawnThread.mjs), the
// rules run one per turn of the loop, sync's parts are blocks of the job 'sync' in the marks, and the stall log names them.

import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { slowCause } from '../src/callTrace.mjs'
import { powershell, windowsProcesses } from '../src/cpu.mjs'
import { gitRunner } from '../src/folders.mjs'
import { heldBy, holderWords, rebuildMarks, withHolds } from '../src/rebuildMarks.mjs'
import { MOST_FAILURES, queueOf, spawnThread } from '../src/spawnThread.mjs'
import { stallOf, stallWords } from '../src/stallWords.mjs'
import { runRules, runRulesApart, syncRunner } from '../src/supervisor/loop.mjs'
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
  assert.deepEqual(parts, [['view', 0, 'sync'], ['watch rule stale-checkpoint', 1400, 'sync'], ['watch rule old-mod', 0, 'sync'], ['memory', 0, 'sync']])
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
  assert.deepEqual(args.slice(-2), ['-Command', 'Get-Process'])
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
