// B1718 (X93: a turn end with 14.6 s in decide and a partner-answer with 12.3 s in action, and the trace could not say why): each
// work call's `action` and `decide` are cut into what it waited for (callTrace.mjs `waits`), with the real places that time them:
// the store's queue and the hand-over's (`serial`, `inTurn`), a state build (folders.mjs `cached`), the store's reads, git, the lock,
// a write with its flush and rename apart (write.mjs), and `rest`. Each with made-up slow work on a clock the test moves.

import assert from 'node:assert/strict'
import test from 'node:test'

import {
  FILE_KINDS, FILE_OPS, WAITS, callCause, callCauseWords, callTracer, fileKindOf, fsWhyOf, outsideCall, slowCause, timed, waitPart, callWaitWords,
} from '../src/callTrace.mjs'
import { stateThread } from '../src/stateThread.mjs'
import { cached, gitRunner } from '../src/folders.mjs'
import { WATCH_RULES } from '../src/supervisor/rules/watch.mjs'
import { buildView } from '../src/supervisor/view.mjs'
import { workApi } from '../src/work/api.mjs'
import { inTurn } from '../src/work/handoverBoard.mjs'
import { readStore, writeItem } from '../src/work/store.mjs'
import { parseItem } from '../src/work/item.mjs'
import { appendLines, writeAtomic } from '../src/write.mjs'
import { cpuWords, fileWords, waitsWords } from '../tools/call-trace-read.mjs'

const SENT = 1_800_000_000_000
const idAt = ms => `session-${ms}-1`

/** A tracer on a clock the test moves (`clock.t`), and `step(ms)`: the clock on, then one turn of the loop. */
function rig(ports = {}) {
  const clock = { t: SENT }
  const now = () => clock.t
  const tracer = callTracer({ now, fine: now, ...ports })
  const step = async ms => {
    clock.t += ms
    await new Promise(done => setImmediate(done))
  }
  return { clock, now, tracer, step }
}

/** A promise the test settles: `{ promise, done(value), fail(error) }`. */
function held() {
  let done
  let fail
  const promise = new Promise((resolve, reject) => {
    done = resolve
    fail = reject
  })
  return { promise, done, fail }
}

/** One call: marks ctx, runs `inAction` as its action, then the action mark; answers its line. */
async function oneCall(tracer, inAction, { request = idAt(SENT), action = 'take', step } = {}) {
  const trace = tracer.open({ request, arrived: SENT })
  trace.set({ action })
  await trace.within(async () => {
    trace.mark('ctx')
    await inAction()
    trace.mark('action')
  })
  await step(0)
  return trace.end()
}

test('each wait alone, by the real place that times it: its time, and rest the time none was under way', async () => {
  // queue: the hand-over's one-at-a-time (handoverBoard.mjs inTurn), held 400 ms by the decision before it.
  {
    const { tracer, step } = rig()
    const before = held()
    void inTurn('C:/store-q', () => before.promise)
    const line = await oneCall(tracer, async () => {
      await step(100)
      const mine = inTurn('C:/store-q', async () => step(30))
      await step(400)
      before.done()
      await mine
    }, { step })
    assert.deepEqual(line.waits, { action: { queue: 400, rest: 130 } })
  }
  // build: a state read (folders.mjs cached with part 'build') of 2 s.
  {
    const { tracer, step, now } = rig()
    const build = held()
    const readState = cached(() => build.promise, 5000, now, { part: 'build' })
    const line = await oneCall(tracer, async () => {
      const read = readState()
      await step(2000)
      build.done({ chats: [] })
      await read
      // A kept answer is no wait.
      await readState()
    }, { step })
    assert.deepEqual(line.waits, { action: { build: 2000, rest: 0 } })
  }
  // store: the work store's reads (store.mjs readStore: its listing, the item files' stats and reads, the small files).
  {
    const { tracer, step } = rig()
    const fs = slowFs(step, { readdir: 300, stat: 50, readFile: 20 })
    const line = await oneCall(tracer, async () => {
      await readStore('C:/store-s', fs)
    }, { step })
    assert.ok(line.waits.action.store >= 300 + 50 + 20, JSON.stringify(line.waits))
    assert.deepEqual(Object.keys(line.waits.action), ['store', 'rest'])
    assert.equal(line.waits.action.rest, 0)
    assert.equal(line.slowFile.op, 'stat')
    assert.equal(line.slowFile.ms, 300, 'the folder\'s listing, the slowest one call')
  }
  // git: folders.mjs gitRunner, a git that answers after 1.5 s.
  {
    const { tracer, step } = rig()
    const git = gitRunner(async () => {
      await step(1500)
      return { error: null, code: 0, stdout: 'origin/b1' }
    })
    const line = await oneCall(tracer, async () => {
      assert.equal(await git(['branch', '-r']), 'origin/b1')
    }, { step })
    assert.deepEqual(line.waits, { action: { git: 1500, rest: 0 } })
  }
  // lock and transcript: the server's reads of the landing lock and of a chat's tail go through waitPart and timed.
  {
    const { tracer, step } = rig()
    const line = await oneCall(tracer, async () => {
      await waitPart('lock', () => step(700))
      await timed(() => step(90), { wait: 'transcript', op: 'read', file: 'C:/t/0d6a5c2e-1111-2222-3333-444455556666.jsonl' })
    }, { step })
    assert.deepEqual(line.waits, { action: { lock: 700, transcript: 90, rest: 0 } })
    assert.deepEqual(line.slowFile, { op: 'read', file: 'transcript', ms: 90, poolMs: null, why: null })
  }
  // write, flush and rename apart (write.mjs writeAtomic: written beside, flushed, put in place with its tries).
  {
    const { tracer, step } = rig()
    const fs = slowFs(step, { open: 10, write: 40, sync: 3100, close: 5, rename: 250 })
    const line = await oneCall(tracer, async () => {
      await writeAtomic('C:/store-w/B12.md', 'text', fs)
    }, { step })
    assert.deepEqual(line.waits, { action: { write: 55, flush: 3100, rename: 250, rest: 0 } })
    assert.deepEqual(line.slowFile, { op: 'flush', file: 'item', ms: 3100, poolMs: null, why: null })
  }
})

/** A file system whose every call takes `ms[name]` on the test's clock (`step`). The store has one item, B12. */
function slowFs(step, ms) {
  const later = async (name, value) => {
    await step(ms[name] ?? 0)
    return value
  }
  const handle = { writeFile: () => later('write'), sync: () => later('sync'), close: () => later('close'), stat: () => later('stat', { size: 0 }), read: () => later('read') }
  const item = 'Id: B12\nKind: step\nTitle: A step\nState: refined\n\n## History\n'
  return {
    readdir: () => later('readdir', ['B12.md']),
    stat: () => later('stat', { mtimeMs: 1, ctimeMs: 1, size: item.length, ino: 1 }),
    readFile: file => later('readFile', /B12\.md$/.test(file) ? item : null).then(text => {
      if (text === null) throw Object.assign(new Error('not there'), { code: 'ENOENT' })
      return text
    }),
    open: () => later('open', handle),
    rename: () => later('rename'),
    rm: () => later('rm'),
    mkdir: () => later('mkdir'),
    writeFile: () => later('write'),
    appendFile: () => later('append'),
  }
}

test('queue: a work call behind another in the store one-at-a-time (work/api.mjs serial) waits for it, then reads the store itself', async () => {
  const { tracer, step } = rig()
  const fs = slowFs(step, { readdir: 500, stat: 1, readFile: 1 })
  const ctx = { dir: 'C:/store-serial', fs, as: 'person' }
  const line = await oneCall(tracer, async () => {
    // The call before it, from outside any call, holds the store's turn while it reads (its listing 500 ms).
    const before = outsideCall(() => workApi({ action: 'list' }, ctx))
    const mine = workApi({ action: 'list' }, ctx)
    const [first, second] = await Promise.all([before, mine])
    assert.equal(first.ok, true, JSON.stringify(first))
    assert.equal(second.ok, true, JSON.stringify(second))
  }, { step })
  assert.ok(line.waits.action.queue >= 500, JSON.stringify(line.waits))
  assert.ok(line.waits.action.store > 0, JSON.stringify(line.waits))
})

test('two of a kind at once count once; two kinds at once each count whole, and rest is the time neither ran', async () => {
  const { tracer, step } = rig()
  const line = await oneCall(tracer, async () => {
    const a = held()
    const b = held()
    const c = held()
    const one = waitPart('store', () => a.promise)
    await step(100)
    const two = waitPart('store', () => b.promise)
    const three = waitPart('git', () => c.promise)
    await step(200)
    a.done()
    await step(100)
    b.done()
    c.done()
    await Promise.all([one, two, three])
    await step(50)
  }, { step })
  // store: 0..400 (two reads at once count once); git: 100..400; rest: the last 50.
  assert.deepEqual(line.waits, { action: { store: 400, git: 300, rest: 50 } })
})

test('a state build two calls wait for is the work of the call that started it: the other shows the wait alone', async () => {
  const { tracer, step, now } = rig()
  const gate = held()
  const readState = cached(async () => {
    await gate.promise
    // The build's own read of the store, in the starter's context.
    await waitPart('store', () => step(600))
    await step(400)
    return { chats: [] }
  }, 5000, now, { part: 'build' })
  const first = tracer.open({ request: idAt(SENT), arrived: SENT })
  const second = tracer.open({ request: `other-${SENT}-2`, arrived: SENT })
  const run = trace => trace.within(async () => {
    trace.mark('ctx')
    await readState()
    trace.mark('action')
  })
  first.mark('lock')
  const started = run(first)
  const joined = run(second)
  await step(0)
  gate.done()
  await Promise.all([started, joined])
  const [a, b] = [first.end(), second.end()]
  assert.deepEqual(a.waits, { action: { build: 1000, store: 600, rest: 0 } })
  assert.deepEqual(b.waits, { action: { build: 1000, rest: 0 } }, 'the joiner never counts the starter\'s store read as its own')
})

test('a wait that throws ends there; one that never ends, and a cut call, end with their part; work after the answer and outside the call never counts', async () => {
  const { tracer, step } = rig()
  // Throws after 300 ms: counted, and the call gets the error as it was.
  const thrown = await oneCall(tracer, async () => {
    await assert.rejects(waitPart('git', async () => {
      await step(300)
      throw new Error('git failed')
    }), /git failed/)
    await step(20)
  }, { step })
  assert.deepEqual(thrown.waits, { action: { git: 300, rest: 20 } })
  // Never ends: it counts up to the action's end, and nothing after.
  const never = await oneCall(tracer, async () => {
    void waitPart('rename', () => new Promise(() => {}))
    await step(800)
  }, { step })
  assert.deepEqual(never.waits, { action: { rename: 800, rest: 0 } })
  // Cut while in the action (the mod gave up): the action part ends with the call.
  const trace = tracer.open({ request: idAt(SENT + 1), arrived: SENT })
  trace.set({ action: 'next' })
  const cutRun = trace.within(async () => {
    trace.mark('ctx')
    void waitPart('build', () => new Promise(() => {}))
    await step(5000)
  })
  await cutRun
  const cut = trace.end({ isCut: true })
  assert.deepEqual(cut.waits, { action: { build: 5000, rest: 0 } })
  // A run after the answer (server.mjs afterAnswer, a report's check) runs outside the call: its git is no part of it.
  const after = await oneCall(tracer, async () => {
    const gate = held()
    outsideCall(() => void waitPart('git', () => gate.promise))
    await step(900)
    gate.done()
    await step(10)
  }, { step })
  assert.deepEqual(after.waits, { action: { rest: 910 } })
  // A call that never reached its action (refused before it): no waits at all.
  const refused = tracer.open({ request: idAt(SENT + 2), arrived: SENT })
  refused.mark('lock')
  const none = refused.end()
  assert.equal(none.waits, undefined)
  assert.equal(none.slowFile, undefined)
  // Outside any call nothing is timed, and the work runs as it is.
  assert.equal(await waitPart('git', async () => 'plain'), 'plain')
  assert.equal(timed(() => 7, { wait: 'store' }), 7)
})

test('decide is timed from the store\'s answer to the decision, and only a turn end that decided (or was cut deciding) keeps it', async () => {
  const { tracer, step } = rig({ threadCpu: () => ({ user: cpu.main, system: 0 }), boardCpu: () => ({ user: cpu.all, system: 0 }) })
  const cpu = { main: 0, all: 0 }
  const turn = tracer.open({ request: idAt(SENT), arrived: SENT })
  turn.set({ action: 'turn-ended' })
  await turn.within(async () => {
    turn.mark('ctx')
    await waitPart('store', () => step(100))
    cpu.main += 50_000
    cpu.all += 80_000
    turn.mark('action')
    await waitPart('queue', () => step(1200))
    await waitPart('build', () => step(9000))
    await step(400)
    cpu.main += 2_000_000
    cpu.all += 9_000_000
    turn.mark('decide')
    // The hand-out after it is no part of decide.
    await waitPart('write', () => step(300))
    turn.mark('handout')
  })
  const line = turn.end()
  assert.deepEqual(line.waits, { action: { store: 100, rest: 0 }, decide: { queue: 1200, build: 9000, rest: 400 } })
  assert.deepEqual(line.cpuParts, { action: { main: 50, other: 30 }, decide: { main: 2000, other: 7000 } })
  assertShape(line)
  // A next has no decide: the time after its action is its answer's.
  const next = await oneCall(tracer, async () => step(10), { action: 'next', step })
  assert.deepEqual(Object.keys(next.waits), ['action'])
})

test('the two probes: a slow file probe with a slow thread probe waited for a thread; with a quick one, for the file', async () => {
  const { tracer, step, clock } = rig({ statProbe: () => fileProbe.promise, poolProbe: () => poolProbe.promise })
  let fileProbe = held()
  let poolProbe = held()
  const trace = tracer.open({ request: idAt(SENT), arrived: SENT })
  tracer.probe()
  await step(900)
  fileProbe.done()
  poolProbe.done()
  await step(0)
  const threads = trace.end()
  assert.deepEqual([threads.fsMax, threads.poolMax, threads.fsWhy], [900, 900, 'threads'])
  assertShape(threads)
  fileProbe = held()
  poolProbe = held()
  await step(1)
  const disk = tracer.open({ request: idAt(clock.t), arrived: clock.t })
  tracer.probe()
  await step(2)
  poolProbe.done()
  await step(0)
  await step(1200)
  fileProbe.done()
  await step(0)
  const line = disk.end()
  assert.deepEqual([line.fsMax, line.poolMax, line.fsWhy], [1202, 2, 'disk'])
  assertShape(line)
  // The rule itself, at its edges.
  assert.equal(fsWhyOf(299, 299), null)
  assert.equal(fsWhyOf(1000, 500), 'threads')
  assert.equal(fsWhyOf(1000, 499), 'disk')
  assert.equal(fsWhyOf(1000, null), null)
})

test('a slow file call names its kinds, never its path; every new field is a number or a listed kind', async () => {
  const { tracer, step } = rig()
  const secret = 'C:/Users/someone/very-secret-folder/B42.md'
  const line = await oneCall(tracer, async () => {
    await timed(() => step(120), { wait: 'write', op: 'write', file: secret })
    await appendLines('C:/data/outbox.jsonl', 'a line', slowFs(step, { append: 30 }))
  }, { step })
  const text = JSON.stringify(line)
  for (const words of ['very-secret-folder', 'someone', 'B42', 'outbox.jsonl', 'C:/']) assert.ok(!text.includes(words), `${words} in ${text}`)
  assert.deepEqual(line.slowFile, { op: 'write', file: 'item', ms: 120, poolMs: null, why: null })
  assertShape(line)
  assert.deepEqual([fileKindOf('x/B1.md'), fileKindOf('x/B1.md.123.0a0b0c0d.tmp'), fileKindOf('x/outbox.jsonl'), fileKindOf('x/0d6a5c2e-1111-2222-3333-444455556666.jsonl'), fileKindOf('x/activities.json'), fileKindOf('x/call-trace.jsonl')],
    ['item', 'item', 'outbox', 'transcript', 'state', 'other'])
})

/** The shape the trace promises: every wait a listed one or rest, every value a number, the file's kinds listed. */
function assertShape(line) {
  for (const [part, waits] of Object.entries(line.waits ?? {})) {
    assert.ok(['action', 'decide'].includes(part), part)
    for (const [wait, ms] of Object.entries(waits)) {
      assert.ok([...WAITS, 'rest'].includes(wait), `${wait} is no listed wait`)
      assert.ok(Number.isFinite(ms) && ms >= 0, `${wait}: ${ms}`)
    }
  }
  for (const used of Object.values(line.cpuParts ?? {})) for (const ms of Object.values(used)) assert.ok(Number.isFinite(ms), String(ms))
  if (line.slowFile !== undefined) {
    assert.ok(FILE_OPS.includes(line.slowFile.op), line.slowFile.op)
    assert.ok(FILE_KINDS.includes(line.slowFile.file), line.slowFile.file)
    assert.ok(Number.isFinite(line.slowFile.ms))
    assert.ok(line.slowFile.poolMs === null || Number.isFinite(line.slowFile.poolMs), String(line.slowFile.poolMs))
    assert.ok([null, 'threads', 'disk'].includes(line.slowFile.why), String(line.slowFile.why))
    assert.deepEqual(Object.keys(line.slowFile), ['op', 'file', 'ms', 'poolMs', 'why'])
  }
  // Chat 1's review, finding 14: the probes' fields and the CPU's keys too.
  if (line.fsWhy !== undefined) assert.ok([null, 'threads', 'disk'].includes(line.fsWhy), String(line.fsWhy))
  if (line.poolMax !== undefined) assert.ok(line.poolMax === null || Number.isFinite(line.poolMax), String(line.poolMax))
  for (const used of Object.values(line.cpuParts ?? {})) assert.deepEqual(Object.keys(used), ['main', 'other'])
}

test('a fault of the measuring never fails a call: a CPU port that throws, a wait off the list', async () => {
  const { tracer, step } = rig({ threadCpu: () => { throw new Error('no CPU') }, boardCpu: () => ({ user: 0, system: 0 }) })
  const line = await oneCall(tracer, async () => {
    assert.equal(await waitPart('nonsense', async () => 'answered'), 'answered')
    await step(5)
  }, { step })
  assert.deepEqual(line.waits, { action: { rest: 5 } })
  assert.equal(line.cpuParts, undefined)
})

/** The 14:17:13 turn end's shape (decide 14.6 s), with every kind of wait in it, as the board's server takes it. */
const SHAPE = { request: idAt(SENT), attempt: 1, sent: SENT, arrived: SENT + 5, action: 'turn-ended', chat: 'Worker 2', marks: { lock: 1, body: 1, known: 1, begin: 1, fresh: 1, ctx: 20, action: 300, decide: 14_911, handout: 14_920, answered: 14_921 }, total: 14_926, beforeBoard: 5 }

test('the cause of one call: its largest part and what it waited for most there; rest the largest says the cause is not known', () => {
  const build = { ...SHAPE, waits: { action: { store: 200, rest: 80 }, decide: { queue: 300, build: 12_100, store: 900, transcript: 40, git: 10, lock: 5, write: 60, flush: 900, rename: 120, rest: 1300 } } }
  assert.deepEqual(callCause(build), { part: 'decide', wait: 'build', ms: 12_100, of: 14_926 })
  assert.equal(callCauseWords(callCause(build)), 'the hand-over\'s decide: waited for a state build, 12.1 s of 14.9 s')
  const unknown = { ...SHAPE, waits: { decide: { build: 100, rest: 14_000 } } }
  assert.equal(callCauseWords(callCause(unknown)), 'the hand-over\'s decide: cause not known, no timed wait, 14.0 s of 14.9 s')
  const flush = { ...SHAPE, action: 'checked', marks: { ctx: 10, action: 6718, answered: 6720 }, total: 6725, waits: { action: { flush: 3100, rename: 200, rest: 300 } } }
  assert.equal(callCauseWords(callCause(flush)), 'the store: flush, 3.1 s of 6.7 s')
  // A line written before B1718 reads by its part alone.
  const old = { ...SHAPE }
  assert.deepEqual(callCause(old), { part: 'decide', wait: null, ms: 14_611, of: 14_926 })
  assert.equal(callCauseWords(callCause(old)), 'the hand-over\'s decide, 14.6 s of 14.9 s')
  // A wait off the list, or not a number, is not taken for a cause.
  assert.deepEqual(callCause({ ...SHAPE, waits: { decide: { '/secret/path': 99_999, build: 'many', rest: 10 } } }).wait, 'rest')
})

test('slowCause and board-slow name each slow action by that same cause; old lines read as before', () => {
  const lines = [
    { ...SHAPE, waits: { decide: { queue: 300, build: 12_100, rest: 1300 } } },
    { ...SHAPE, request: idAt(SENT + 10), sent: SENT + 10, arrived: SENT + 20, waits: { decide: { build: 9000, rest: 200 } }, total: 14_900 },
    { ...SHAPE, request: idAt(SENT + 30), sent: SENT + 30, arrived: SENT + 40, action: 'partner-answer', marks: { ctx: 10, action: 12_335, answered: 12_336 }, total: 12_340, waits: { action: { rest: 11_000, store: 900 } }, fsWhy: 'threads' },
    // A line written before B1718.
    { ...SHAPE, request: idAt(SENT + 50), sent: SENT + 50, arrived: SENT + 60, action: 'take', marks: { ctx: 10, action: 6000, answered: 6001 }, total: 6010 },
  ]
  const slow = slowCause(lines).slow
  const turn = slow.find(one => one.action === 'turn-ended')
  assert.deepEqual([turn.part, turn.wait, turn.calls], ['decide', 'build', 2])
  assert.equal(turn.waitPct, Math.round(((12_100 + 9000) / (14_611 + 14_611)) * 100))
  assert.deepEqual(slow.find(one => one.action === 'partner-answer').wait, 'rest')
  const take = slow.find(one => one.action === 'take')
  assert.equal(take.wait, undefined, 'a group of old lines has no wait, as before')
  assert.equal(take.waitPct, undefined)
  const cause = slowCause(lines)
  assert.deepEqual(cause.fsWhys, { threads: 1, disk: 0 })
  const rule = WATCH_RULES.find(one => one.id === 'board-slow')
  const at = SENT + 60_000
  const state = { lateCalls: [{ at: at - 5000, ms: 14_926 }, { at: at - 4000, ms: 12_340 }], slowCause: { ...cause, build: 'thread' } }
  const evidence = rule.check(buildView({ state, items: new Map(), now: at }), { seen: new Map(), observed: [] })[0].evidence
  assert.match(evidence, /slow turn-ended: the hand-over's decide \d+% \(waited for a state build \d+% of it\) of 2 calls/)
  assert.match(evidence, /slow partner-answer: the store \d+% \(cause not known, no timed wait \d+% of it\) of 1 call/)
  assert.match(evidence, /slow take: the store \d+% of 1 call/)
  assert.match(evidence, /by the file probes 1 waited for node's file threads/)
})

test('the tool reads the new parts, and an old line as before', () => {
  const line = { ...SHAPE, waits: { decide: { build: 12_100, rest: 1300 } }, cpuParts: { decide: { main: 2000, other: 9500 } }, slowFile: { op: 'flush', file: 'item', ms: 3100, poolMs: 2900, why: 'threads' } }
  assert.equal(waitsWords(line), 'decide build 12.1 rest 1.3')
  assert.equal(cpuWords(line), 'decide 2.0/9.5')
  assert.equal(fileWords(line), 'flush item 3.1 (threads 2.9)')
  assert.deepEqual([waitsWords(SHAPE), cpuWords(SHAPE), fileWords(SHAPE)], ['-', '-', '-'])
})

test('the real case\'s shape through the board\'s own server: a turn end whose decide waits for every kind', async t => {
  const { createBoard } = await import('../server.mjs')
  const { request } = await import('node:http')
  const KEY = 'c'.repeat(64)
  const { tracer, step } = rig()
  const fs = slowFs(step, { open: 10, write: 40, sync: 2100, close: 5, rename: 150, readdir: 20, stat: 2, readFile: 3 })
  const server = createBoard({
    token: 'a'.repeat(64), getState: async () => ({ readAt: 1, chats: [] }), say: async () => ({ ok: false, status: 400, why: 'No.' }), bridgeKey: KEY,
    traceCall: id => tracer.open({ request: id, arrived: SENT }),
    bridgeWork: async (body, trace) => {
      trace.set({ action: body.action, chat: 'Worker 2' })
      trace.mark('ctx')
      await readStore('C:/real-store', fs)
      trace.mark('action')
      const before = held()
      void inTurn('C:/real-store', () => before.promise)
      const mine = inTurn('C:/real-store', async () => {
        await waitPart('build', () => step(8000))
        await timed(() => step(40), { wait: 'transcript', op: 'read', file: '0d6a5c2e-1111-2222-3333-444455556666.jsonl' })
        await waitPart('lock', () => step(5))
        await gitRunner(async () => {
          await step(60)
          return { error: null, code: 0, stdout: '' }
        })(['status'])
        await writeItem('C:/real-store', parseItem('Id: B12\nKind: step\nTitle: A step\nState: queued\n\n## History\n'), fs)
        await step(700)
      })
      await step(1200)
      before.done()
      await mine
      trace.mark('decide')
      return { ok: true, result: { text: 'decided' } }
    },
  })
  await new Promise(done => server.listen(0, '127.0.0.1', done))
  t.after(() => new Promise(done => server.close(done)))
  const status = await new Promise((done, fail) => {
    const req = request({ host: '127.0.0.1', port: server.address().port, method: 'POST', path: '/api/bridge/work', headers: { 'Content-Type': 'application/json', 'X-Board-Key': KEY, 'X-Work-Request': idAt(SENT) } }, res => {
      res.resume()
      res.on('end', () => done(res.statusCode))
    })
    req.on('error', fail)
    req.end(JSON.stringify({ action: 'turn-ended' }))
  })
  assert.equal(status, 200)
  await new Promise(done => setTimeout(done, 50))
  const line = tracer.lines().at(-1)
  assertShape(line)
  const decide = line.waits.decide
  assert.deepEqual(Object.keys(decide).sort(), ['build', 'flush', 'git', 'lock', 'queue', 'rename', 'rest', 'store', 'transcript', 'write'])
  assert.deepEqual([decide.queue, decide.build, decide.transcript, decide.lock, decide.git, decide.flush, decide.rename], [1200, 8000, 40, 5, 60, 2100, 150])
  assert.equal(decide.rest, 700)
  assert.equal(callCause(line).wait, 'build')
  assert.deepEqual(Object.keys(line.waits.action), ['store', 'rest'])
})

test('chat 1\'s review, finding 1: a slow file call while node\'s thread probe still waits at the end is a thread wait', async () => {
  const { tracer, step, clock } = rig({ poolProbe: () => poolProbe.promise })
  const poolProbe = held()
  const trace = tracer.open({ request: idAt(clock.t), arrived: clock.t })
  trace.set({ action: 'next' })
  await trace.within(async () => {
    trace.mark('ctx')
    // The thread probe starts and waits for a thread; the store's read waits 4 s behind the same full threads, and ends.
    tracer.probe()
    await timed(() => step(4000), { wait: 'store', op: 'read', file: 'x/B12.md' })
    trace.mark('action')
  })
  const line = trace.end()
  assert.deepEqual(line.slowFile, { op: 'read', file: 'item', ms: 4000, poolMs: 4000, why: 'threads' })
  assert.equal(line.fsWhy, null, 'no file probe in this rig: the line says nothing of the disk')
  assertShape(line)
  poolProbe.done()
})

test('chat 1\'s review, findings 2 and 5: work a call fires and forgets behind its own turn (outsideCall) is never its queue', async () => {
  const { tracer, step } = rig()
  let fired = null
  const line = await oneCall(tracer, async () => {
    await inTurn('C:/store-fire', async () => {
      // As server.mjs runLater launches a loop run: it queues behind this very turn.
      outsideCall(() => { fired = inTurn('C:/store-fire', async () => waitPart('store', () => step(50))) })
      await step(300)
    })
  }, { step })
  await fired
  // Its own turn's wait was none; the fired run's 50 ms read, after that turn, is no wait of this call either (rest).
  assert.deepEqual(line.waits, { action: { queue: 0, rest: 350 } })
})

test('chat 1\'s review, finding 3: the go-live line\'s git is timed as git (server.mjs lineGitIn), a slow ls-remote too', async () => {
  const { lineGitIn } = await import('../server.mjs')
  const { tracer, step } = rig()
  const asked = []
  const line = await oneCall(tracer, async () => {
    const found = await lineGitIn({ branch: 'b801-bed' }, {
      cwd: 'C:/nowhere', timeout: 15_000,
      git: async args => {
        asked.push(args[0])
        await step(args[0] === 'ls-remote' ? 6000 : 40)
        return args[0] === 'ls-remote' ? { code: 0, out: 'abc123\trefs/heads/b801-bed', err: '' } : { code: 0, out: '', err: '' }
      },
    })
    assert.equal(found.remoteHead, 'abc123')
  }, { action: 'line', step })
  assert.deepEqual(asked, ['ls-remote', 'worktree'])
  assert.deepEqual(line.waits, { action: { git: 6040, rest: 0 } })
  assert.equal(callCauseWords(callCause({ ...line, total: 6100 })), 'the store: git, 6.0 s of 6.1 s')
})

test('chat 1\'s review, finding 4: a state thread a call\'s build starts is made outside that call', async () => {
  const { tracer, step } = rig()
  let madeInCall = null
  const builder = stateThread({
    inLoop: () => ({ built: 'in the loop' }),
    // A thread that cannot start: its maker would time a wait for the call it runs in.
    start: () => {
      madeInCall = timed(() => true, { wait: 'lock' }) === true
      throw new Error('no thread here')
    },
  })
  const line = await oneCall(tracer, async () => {
    assert.deepEqual(await builder.build({}, {}), { built: 'in the loop' })
  }, { step })
  assert.equal(madeInCall, true)
  assert.equal(line.waits.action.lock, undefined, JSON.stringify(line.waits))
})

test('chat 1\'s review, finding 11: one rule for a wait\'s words, with its share', () => {
  assert.equal(callWaitWords('build', 82), 'waited for a state build 82% of it')
  assert.equal(callWaitWords('rest'), 'cause not known, no timed wait')
  assert.equal(callWaitWords('rest', 80), 'cause not known, no timed wait 80% of it')
  assert.equal(callWaitWords('flush'), 'flush')
})

test('two kinds that cross in decide: a queue wait inside a build each count whole, rest the time neither ran', async () => {
  const { tracer, step } = rig()
  const trace = tracer.open({ request: idAt(SENT), arrived: SENT })
  trace.set({ action: 'turn-ended' })
  await trace.within(async () => {
    trace.mark('ctx')
    trace.mark('action')
    const build = held()
    const building = waitPart('build', () => build.promise)
    await step(1000)
    const before = held()
    void inTurn('C:/store-cross', () => before.promise)
    const queued = inTurn('C:/store-cross', async () => {})
    await step(2000)
    build.done()
    await step(0)
    await step(500)
    before.done()
    await Promise.all([building, queued])
    await step(100)
    trace.mark('decide')
  })
  const line = trace.end()
  assert.deepEqual(line.waits.decide, { queue: 2500, build: 3000, rest: 100 })
  assertShape(line)
})

test('chat 1\'s short check R2: runLater (callTrace.mjs runLaterOf) launches a loop run outside the call; server.mjs launches every one so', async () => {
  const { loopRecord } = await import('../src/loops.mjs')
  const { runLaterOf } = await import('../src/callTrace.mjs')
  const { tracer, step, now } = rig()
  const runLater = runLaterOf(loopRecord({ now }))
  let fired = null
  const line = await oneCall(tracer, async () => {
    await inTurn('C:/store-later', async () => {
      // A loop run fired from inside the call's own turn: it queues behind that turn and reads the store 50 ms.
      runLater('guard', () => {
        fired = inTurn('C:/store-later', () => waitPart('store', () => step(50)))
        return fired
      })
      await step(300)
    })
  }, { step })
  await fired
  assert.equal(line.waits.action.store, undefined, JSON.stringify(line.waits))
  assert.equal(line.waits.action.queue, 0, JSON.stringify(line.waits))
  // The real sites: no loop run fired by hand in server.mjs; each through runLater, which is runLaterOf's; the savers' timers armed outside.
  const { readFile } = await import('node:fs/promises')
  const server = await readFile(new URL('../server.mjs', import.meta.url), 'utf8')
  assert.doesNotMatch(server, /void loops\.run\(/)
  assert.match(server, /\n {2}const runLater = countedLater\(runLaterOf\(loops\), restOpen\)\n/)
  for (const name of ['rethink-free', 'guard', 'app-account-ask', 'state-revalidate', 'golive-line', 'autopilot', 'opener']) assert.ok(server.includes(`runLater('${name}', `), name)
  assert.match(server, /const wakesChanged = \(\) => \{\n[^\n]*\n {4}outsideCall\(\(\) => wakesSave\?\.changed\(\)\)/)
  assert.match(server, /if \(entryAfter !== entryBefore\) outsideCall\(\(\) => reportsSave\?\.changed\(\)\)/)
  const callTrace = await readFile(new URL('../src/callTrace.mjs', import.meta.url), 'utf8')
  assert.match(callTrace, /export const runLaterOf = loops => \(name, run\) => outsideCall\(\(\) => void loops\.run\(name, run\)\)/)
})

test('chat 1\'s short check R3: a decide waiting for the outbox\'s kept write counts it as write; one that never ends, up to its limit', async () => {
  const { fileStore, KEPT_WRITE_MS } = await import('../src/store.mjs')
  const { mkdtemp, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  for (const [name, ends] of [['4 s', true], ['never', false]]) {
    const { tracer, step, clock } = rig()
    const timers = []
    const time = { now: () => clock.t, after: (ms, run) => { const one = { at: clock.t + ms, run }; timers.push(one); return () => { one.run = null } } }
    const due = () => { for (const one of timers) if (one.run !== null && one.at <= clock.t) { const run = one.run; one.run = null; run() } }
    const dir = await mkdtemp(join(tmpdir(), 'b1718-kept-'))
    try {
      const write = held()
      const store = await fileStore(dir, SENT, { time, append: () => write.promise })
      const trace = tracer.open({ request: idAt(clock.t), arrived: clock.t })
      trace.set({ action: 'turn-ended' })
      await trace.within(async () => {
        trace.mark('ctx')
        trace.mark('action')
        const said = store.sayKept([{ id: `w-${name}`, to: 'Worker 1', text: 'go on', at: clock.t, state: 'waiting' }])
        await step(ends ? 4000 : KEPT_WRITE_MS)
        if (ends) write.done()
        due()
        await said
        trace.mark('decide')
      })
      const line = trace.end()
      assert.equal(line.waits.decide.write, ends ? 4000 : KEPT_WRITE_MS, `${name}: ${JSON.stringify(line.waits)}`)
      assert.equal(callCause({ ...line, total: line.marks.answered }).wait, 'write', name)
      write.done()
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  }
})

/** Board clean-up 2: a port whose every call answers the next of `list` (a probe that each tick starts anew). */
const each = list => () => list.shift().promise

test('clean-up 2, B1718 point 6: fsWhy pairs the slowest file probe with the thread probe of its own tick, never one from another moment', async () => {
  const files = [held(), held()]
  const pool = [held(), held()]
  const { tracer, step, clock } = rig({ statProbe: each([...files]), poolProbe: each([...pool]) })
  const trace = tracer.open({ request: idAt(clock.t), arrived: clock.t })
  // One tick: a held file (3 s), the threads free (2 ms).
  tracer.probe()
  await step(2)
  pool[0].done()
  await step(0)
  await step(2998)
  files[0].done()
  await step(0)
  // A later tick: the threads full, both probes 1.6 s.
  tracer.probe()
  await step(1600)
  files[1].done()
  pool[1].done()
  await step(0)
  const line = trace.end()
  assert.deepEqual([line.fsMax, line.poolMax, line.fsWhy], [3000, 1600, 'disk'])
  assertShape(line)
})

test('clean-up 2, B1718 point 6: a file probe still running at the end pairs with the thread probe of its tick, also one still running', async () => {
  const file = held()
  const pool = held()
  const { tracer, step, clock } = rig({ statProbe: () => file.promise, poolProbe: () => pool.promise })
  const trace = tracer.open({ request: idAt(clock.t), arrived: clock.t })
  tracer.probe()
  await step(2000)
  const line = trace.end()
  assert.deepEqual([line.fsMax, line.poolMax, line.fsWhy], [2000, 2000, 'threads'])
  file.done()
  pool.done()
})

test('clean-up 2, B1718 point 7: a file call works out its kind and its time only when it is the slowest so far', async () => {
  const { waitsRecorder } = await import('../src/callTrace.mjs')
  let walls = 0
  const waits = waitsRecorder({ now: () => 0, wall: () => ++walls })
  // The review's 3: each path counts how often its name is read (fileKindOf reads it), so the kind's place shows too.
  let reads = 0
  const path = name => ({ toString: () => { reads += 1; return name } })
  waits.file('read', path('x/B1.md'), 5)
  waits.file('stat', path('x/activities.json'), 3)
  waits.file('stat', path('x/activities.json'), 5)
  waits.file('write', path('x/outbox.jsonl'), 9)
  assert.equal(walls, 2, 'only the two new slowest read the clock')
  assert.equal(reads, 2, 'only the two new slowest work out their kind')
  assert.deepEqual(waits.finish().slowFile, { op: 'write', file: 'outbox', ms: 9, at: 2 })
})

test('clean-up 2, B1718 point 12: a clock that throws never fails a call: its marks, a queue\'s wait, a store read\'s stats', async () => {
  const { waitBegin } = await import('../src/callTrace.mjs')
  let isBroken = false
  const clock = { t: SENT }
  const tracer = callTracer({ now: () => clock.t, fine: () => { if (isBroken) throw new Error('no clock'); return clock.t } })
  const step = async ms => {
    clock.t += ms
    await new Promise(done => setImmediate(done))
  }
  const trace = tracer.open({ request: idAt(SENT), arrived: SENT })
  trace.set({ action: 'take' })
  await trace.within(async () => {
    trace.mark('ctx')
    isBroken = true
    const end = waitBegin('queue')
    assert.doesNotThrow(end)
    isBroken = false
    const ended = waitBegin('queue')
    isBroken = true
    assert.doesNotThrow(ended)
    const { items } = await readStore('C:/broken-clock', slowFs(step, { stat: 2 }))
    assert.equal(items.size, 1)
    assert.doesNotThrow(() => trace.mark('action'))
    assert.doesNotThrow(() => trace.mark('decide'))
  })
  isBroken = false
  assert.notEqual(trace.end(), null)
})

test('clean-up 2, B1718 point 16: a file call under FS_SLOW_MS is not paired with the thread probes (it names no cause)', async () => {
  const pool = held()
  const { tracer, step, clock } = rig({ poolProbe: () => pool.promise })
  const trace = tracer.open({ request: idAt(clock.t), arrived: clock.t })
  trace.set({ action: 'next' })
  await trace.within(async () => {
    trace.mark('ctx')
    tracer.probe()
    await timed(() => step(200), { wait: 'store', op: 'read', file: 'x/B12.md' })
    trace.mark('action')
  })
  const line = trace.end()
  assert.deepEqual(line.slowFile, { op: 'read', file: 'item', ms: 200, poolMs: null, why: null })
  pool.done()
})

test('clean-up 2, B1718 point 13 and S1, S2: work after the answer and the savers stay outside the call; no loop run is fired bare', async () => {
  const { readFile } = await import('node:fs/promises')
  const source = async path => readFile(new URL(path, import.meta.url), 'utf8')
  const server = await source('../server.mjs')
  // 13: afterAnswer queues its runs outside the call that answered (the supervisor's heard, the wakes, the pull).
  assert.match(server, /\n {4}afterQueue = outsideCall\(\(\) => afterQueue\.then\(/)
  // S1: the two savers a work call may arm.
  assert.match(await source('../src/stalls.mjs'), /\n {4}outsideCall\(\(\) => void save\(\)\)\n/)
  assert.match(await source('../src/work/requests.mjs'), /\n {8}outsideCall\(\(\) => void save\(\)\)\n/)
  // S2: a loop run that nobody awaits, returns or keeps goes through runLater (or afterAnswer); only these few stand alone, outside every call.
  const ALONE = ['picture', 'cpu-topology'] // a picture's making (its own route, no work call) and the board's start
  // The review's 1: anywhere in a statement (behind an `if` or `&&` too); only one that is awaited, returned, kept or handed on is no launch.
  const bareOf = text => [...text.matchAll(/loops\.(?:run|single)\(\s*(?:'([^']*)'|`([^`]*)`|([^,)]*))/g)]
    .filter(found => !/(?:await |return |= |=> |\(|: )$/.test(text.slice(Math.max(0, found.index - 8), found.index)))
    .map(found => found[1] ?? found[2] ?? found[3])
  assert.deepEqual(bareOf(server), ALONE)
  const shapes = "if (x) loops.run('if', f)\nx && loops.run('and', f)\nif (x) void loops.single('void', f)\nconst kept = loops.run('kept', f)\nawait loops.run('awaited', f)\nafterAnswer(() => loops.run('handed', f))\n"
  assert.deepEqual(bareOf(shapes), ['if', 'and', 'void'])
  // The review's 2: the asset loop and the report check a work call starts run outside it too (B1718 point 13's other two sites).
  assert.match(server, /if \(done\.ok && body\?\.action === 'asset'\) outsideCall\(\(\) => void lookAtAssets\(\)\)\n/)
  assert.match(server, /\n {6}outsideCall\(\(\) => void runCheck\(\{ id, branch, /)
})
