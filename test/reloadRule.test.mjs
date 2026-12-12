// B1717 (F130): a reload never puts back an older state of a word or a history line than this process knows. Real file stores in
// folders of their own, with fixed steps (gates), never chance. The trials these come from: logs/reload-race-trial (the Advisor's,
// 2026-12-01) and Worker 4's race (logs/b1710-race.mjs).
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { heldWordsOf, pendingInstructionsOf } from '../src/carry/guards.mjs'
import { gapsOf, lastByChat, today } from '../src/history.mjs'
import { foldOutbox } from '../src/outboxFold.mjs'
import { mergedOutbox } from '../src/stability.mjs'
import { FAILED_LINES_KEPT, KEPT_WRITE_MS, fileStore, historyOf } from '../src/store.mjs'
import { isStoppedWhy } from '../src/stopped.mjs'
import { loopGate, loopOwner } from '../src/supervisor/loop.mjs'
import { appendLines } from '../src/write.mjs'

const KEEP = { messageMs: 1e12, answerMs: 1e12, pause: null }
const ID = { newId: () => 'copy' }
const STOPPED = ['The session was stopped'].find(isStoppedWhy)
const word = (id, more = {}) => ({ id, at: 1000, to: 'A', text: 'x', state: 'waiting', ...more })
const gate = () => {
  let open
  const wait = new Promise(done => { open = done })
  return { wait, open }
}
const turns = async (n = 5) => {
  for (let k = 0; k < n; k += 1) await new Promise(done => setTimeout(done, 4))
}
const busy = () => Object.assign(new Error('EBUSY: the file is held'), { code: 'EBUSY' })

async function folder(t) {
  const dir = await mkdtemp(join(tmpdir(), 'reload-rule-'))
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }))
  return dir
}

/**
 * A store whose writes and reads a test steps: `io.write` holds each outbox write until it opens, `io.before` holds a reload's read
 * of the outbox before it starts, `io.after` after it read (`io.hasRead` opens then); `io.history` holds each history write;
 * `io.fail` makes outbox writes throw; `io.readFails` names the files a reload can't read.
 */
async function stepped(dir, start = 1000) {
  const io = { write: null, before: null, after: null, hasRead: gate(), history: null, fail: false, readFails: new Set() }
  const store = await fileStore(dir, start, {
    append: async (file, text) => {
      if (io.write !== null) await io.write.wait
      if (io.fail) throw new Error('not written')
      await appendLines(file, text)
    },
    appendHistory: async (file, text) => {
      if (io.history !== null) await io.history.wait
      if (io.historyFails) throw new Error('not written')
      await appendLines(file, text)
    },
    reading: async run => {
      if (io.before !== null) await io.before.wait
      const text = await run()
      const after = io.after
      io.hasRead.open()
      if (after !== null) await after.wait
      return text
    },
    readText: async file => {
      if (io.readFails.has(file.endsWith('outbox.jsonl') ? 'outbox' : 'history')) throw busy()
      return readFile(file, 'utf8')
    },
  })
  return { store, io }
}

const taken = async store => { await store.take('A', 1500, KEEP) }
const byHand = async store => { await store.takeHands('H', 1500, KEEP, () => true) }
const nothing = async () => {}
/** Every kind of change of a word: what makes it possible first, then the change. */
const KINDS = {
  say: [nothing, store => store.say(word('b'))],
  sayAll: [nothing, store => store.sayAll([word('b'), word('c')])],
  sayKept: [nothing, store => store.sayKept([word('b')])],
  take: [nothing, store => store.take('A', 2000, KEEP)],
  takeHands: [nothing, store => store.takeHands('H', 2000, KEEP, () => true)],
  back: [byHand, store => store.back(['a'], 'H')],
  'back in doubt': [byHand, store => store.back(['a'], 'H', 2000, ['a'])],
  deliveredLate: [async store => { await byHand(store); await store.back(['a'], 'H') }, store => store.deliveredLate(['a'], 'H', 2000)],
  handChats: [byHand, store => store.handChats([['a', 'Worker 9']])],
  close: [nothing, store => store.close('a', 'dropped', 'no longer needed', 2000)],
  tell: [nothing, store => store.tell('a', 2000)],
  deliverUnconfirmed: [taken, store => store.deliverUnconfirmed([{ id: 'a', deliveredAt: 2000, why: 'a turn ran' }])],
  closeTaken: [taken, store => store.closeTaken([{ id: 'a', state: 'expired', why: 'gone' }], 2000)],
  update: [nothing, store => store.update('a', { state: 'held' })],
  'settle typed': [taken, store => store.settle('A', { typed: ['a'] }, 2000, ID)],
  'settle failed': [taken, store => store.settle('A', { failed: ['a'], why: { a: 'busy' } }, 2000, ID)],
  'settle stopped': [taken, store => store.settle('A', { failed: ['a'], why: { a: STOPPED }, session: 's1' }, 2000, ID)],
  retryFailed: [async store => { await taken(store); await store.settle('A', { failed: ['a'], why: { a: 'busy' } }, 1600, ID) }, store => store.retryFailed(1e9, KEEP, { ...ID, tries: 3 })],
  revive: [async store => { await taken(store); await store.settle('A', { failed: ['a'], why: { a: 'busy' }, session: 's1' }, 1600, ID) }, store => store.revive(new Map([['A', 's2']]), 2000, KEEP, ID)],
}
/** The six ways a change meets a reload (the control: none). */
const WAYS = {
  none: async (_io, change) => { await change() },
  'written after the reload': async (io, change, reload) => {
    io.write = gate()
    const changing = change()
    await turns()
    await reload()
    io.write.open()
    io.write = null
    await changing
  },
  'written during the reload, after its read': async (io, change, reload) => {
    io.write = gate()
    const changing = change()
    await turns()
    io.after = gate()
    const reloading = reload()
    await io.hasRead.wait
    io.write.open()
    io.write = null
    await changing
    io.after.open()
    io.after = null
    await reloading
  },
  'made and written after the read': async (io, change, reload) => {
    io.after = gate()
    const reloading = reload()
    await io.hasRead.wait
    await change()
    io.after.open()
    io.after = null
    await reloading
  },
  'made during the reload, written after it': async (io, change, reload) => {
    io.after = gate()
    const reloading = reload()
    await io.hasRead.wait
    io.write = gate()
    const changing = change()
    await turns()
    io.after.open()
    io.after = null
    await reloading
    io.write.open()
    io.write = null
    await changing
  },
  'made and written before the read': async (io, change, reload) => {
    io.before = gate()
    const reloading = reload()
    await turns()
    await change()
    io.before.open()
    io.before = null
    await reloading
  },
  'two reloads: the first reads first, ends last': async (io, change, reload) => {
    io.after = gate()
    const held = io.after
    const first = reload()
    await io.hasRead.wait
    io.after = null
    await change()
    await reload()
    held.open()
    await first
  },
}
// takenAt is left out: a word that's given back has none in memory, but the log keeps it (before B1717 too).
const sorted = one => Object.fromEntries(Object.entries(one).filter(([key]) => key !== 'takenAt').sort(([a], [b]) => (a < b ? -1 : 1)))
const shown = store => JSON.stringify([...store.outbox()].sort((a, b) => (a.id < b.id ? -1 : 1)).map(sorted))

/** One kind of change in one way: the memory, after one more reload, after a fresh start, and the next take. */
async function play(t, kind, way) {
  const result = {}
  for (const takeAtOnce of [true, false]) {
    const dir = await folder(t)
    const { store, io } = await stepped(dir)
    await store.say(word('a'))
    const [prepare, change] = KINDS[kind]
    await prepare(store)
    await WAYS[way](io, () => change(store), () => store.reload())
    if (takeAtOnce) result.next = (await store.take('A', 4000, KEEP)).map(one => one.id).join('+') || 'none'
    else {
      result.here = shown(store)
      await store.reload()
      result.again = shown(store)
      result.fresh = shown(await fileStore(dir, 3000))
    }
  }
  return result
}

for (const kind of Object.keys(KINDS)) {
  test(`${kind} beside a reload, in each way: the memory is as without a reload, also after one more reload, a fresh start and for the next take`, async t => {
    const control = await play(t, kind, 'none')
    for (const way of Object.keys(WAYS).filter(one => one !== 'none')) {
      const got = await play(t, kind, way)
      for (const part of ['here', 'again', 'fresh', 'next']) assert.equal(got[part], control[part], `${kind}, ${way}: ${part}`)
    }
  })
}

test("Worker 4's race with fixed steps: a take whose line lands after a reload read the file hands the word out once", async t => {
  const dir = await folder(t)
  const { store, io } = await stepped(dir)
  await store.say(word('a'))
  io.write = gate()
  const taking = store.take('A', 2000, KEEP)
  await turns()
  io.after = gate()
  const reloading = store.reload()
  await io.hasRead.wait
  io.write.open()
  io.write = null
  assert.deepEqual((await taking).map(one => one.id), ['a'])
  io.after.open()
  io.after = null
  await reloading
  assert.equal(store.outbox()[0].state, 'taken', 'here')
  assert.deepEqual(await store.take('A', 3000, KEEP), [], 'the next take')
  assert.deepEqual(await (await fileStore(dir, 4000)).take('A', 4000, KEEP), [], 'after a fresh start')
})

/** Two changes of one word whose lines land the other way round: the first write is held until the second landed. */
const FLIPPED = {
  'back, then its chat takes': [store => store.back(['a'], 'H'), store => store.take('A', 2000, KEEP), 'taken'],
  'back, then another hand takes': [store => store.back(['a'], 'H'), store => store.takeHands('I', 2000, KEEP, () => true), 'taken'],
  'back, then the sweep closes': [store => store.back(['a'], 'H'), store => store.close('a', 'dropped', 'w', 2000), 'dropped'],
  'back, then its late answer': [store => store.back(['a'], 'H'), store => store.deliveredLate(['a'], 'H', 2000), 'delivered'],
}
for (const [name, [first, second, state]] of Object.entries(FLIPPED)) {
  test(`the file's order: ${name}, the lines landing the other way round: the file, a reload and a fresh start keep the newer state`, async t => {
    const dir = await folder(t)
    let held = null
    let landed = 0
    const store = await fileStore(dir, 1000, {
      append: async (file, text) => {
        // The second write lands first, then the first one.
        if (held === null && landed === 0 && text.includes('"waiting"') && !text.includes('"text"')) {
          held = gate()
          await held.wait
        }
        await appendLines(file, text)
        landed += 1
      },
    })
    await store.say(word('a'))
    await store.takeHands('H', 1500, KEEP, () => true)
    landed = 0
    const one = first(store)
    await turns(1)
    await second(store)
    held.open()
    await one
    const lines = (await readFile(join(dir, 'outbox.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line))
    assert.equal(lines.at(-1).state, 'waiting', 'the give-back landed last')
    assert.equal(store.outbox()[0].state, state, 'here')
    assert.equal(foldOutbox(await readFile(join(dir, 'outbox.jsonl'), 'utf8'))[0].state, state, 'the file')
    await store.reload()
    assert.equal(store.outbox()[0].state, state, 'after a reload')
    const fresh = await fileStore(dir, 3000)
    assert.equal(fresh.outbox()[0].state, state, 'after a fresh start')
    assert.deepEqual(await fresh.take('A', 4000, KEEP), [], 'never out again')
  })
}

test("the file's order: a hung write that lands late, after a newer change of its word, never puts the older state back", async t => {
  const dir = await folder(t)
  let hold = null
  const store = await fileStore(dir, 1000, {
    append: async (file, text) => {
      if (hold !== null && text.includes('"held"')) await hold.wait
      await appendLines(file, text)
    },
  })
  await store.say(word('a'))
  hold = gate()
  const hung = store.update('a', { state: 'held' })
  await turns(1)
  await store.update('a', { state: 'waiting', let: 1 })
  await store.reload()
  assert.equal(store.outbox()[0].state, 'waiting', 'while it hangs')
  hold.open()
  await hung
  await store.reload()
  assert.equal(store.outbox()[0].state, 'waiting', 'after it landed')
  assert.equal((await fileStore(dir, 3000)).outbox()[0].state, 'waiting', 'after a fresh start')
})

test('old lines without `w` keep the file\'s order between new ones; an older board\'s copy of a `w` with another text still counts', () => {
  const text = [
    { id: 'a', at: 1000, to: 'A', text: 'x', state: 'waiting' },
    { id: 'a', state: 'taken', w: 'p-2' },
    { id: 'a', note: 1 },
    { id: 'a', state: 'waiting', w: 'p-1' },
    { id: 'a', state: 'dropped', note: 2, w: 'p-1' },
    { id: 'a', state: 'taken', w: 'p-2' },
  ].map(line => JSON.stringify(line)).join('\n')
  // p's lines in their own order on p's places: p-1, p-1 (another text: an older board's copy), p-2, p-2 (the same line: once).
  const [one] = foldOutbox(text)
  assert.equal(one.state, 'taken')
  assert.equal(one.note, 2)
  assert.equal(Object.hasOwn(one, 'w'), false, '`w` is the line\'s, never the word\'s')
  // A line without `w` after a stamped one keeps its place: it counts after it.
  assert.equal(foldOutbox([{ id: 'c', at: 1, text: 'z', state: 'waiting' }, { id: 'c', state: 'taken', w: 'p-1' }, { id: 'c', state: 'waiting' }].map(line => JSON.stringify(line)).join('\n'))[0].state, 'waiting')
  // The same line twice (a write tried again after it landed) counts once: another's newer line stays the last.
  assert.equal(foldOutbox([{ id: 'd', at: 1, text: 'z', state: 'waiting' }, { id: 'd', state: 'taken', w: 'p-1' }, { id: 'd', state: 'waiting', w: 'q-1' }, { id: 'd', state: 'taken', w: 'p-1' }].map(line => JSON.stringify(line)).join('\n'))[0].state, 'waiting')
  // And a history line: the same `w` and text twice is one line; another text with that `w` (an older board's copy) counts.
  const history = [{ at: 1, chat: 'A', state: 'free', w: 'p-1' }, { at: 1, chat: 'A', state: 'free', w: 'p-1' }, { at: 2, chat: 'A', state: 'working', w: 'p-1' }]
  assert.deepEqual(historyOf(history.map(line => JSON.stringify(line)).join('\n')).lines.map(line => line.at), [1, 2])
  // Without `w` at all: the file's order, as before B1717.
  assert.equal(foldOutbox([{ id: 'b', at: 1, text: 'y', state: 'waiting' }, { id: 'b', state: 'taken' }, { id: 'b', state: 'waiting' }].map(line => JSON.stringify(line)).join('\n'))[0].state, 'waiting')
})

/** Two board processes on one folder: what A shows after its next reload (the Advisor's two.mjs). */
const TWO = {
  'A notes something on a word, B takes it: A must not hand it out': { make: async (A, B) => { await A.update('a', { waitNote: 1 }); await B.take('A', 2000, KEEP) }, state: ['taken'], next: 0 },
  'B takes a word, A notes something on it (later in the file)': { make: async (A, B) => { await B.take('A', 2000, KEEP); await A.update('a', { waitNote: 1 }) }, state: ['taken'], next: 0 },
  'A notes two things, B takes it': { make: async (A, B) => { await A.update('a', { waitNote: 1 }); await A.update('a', { waitNote: 2 }); await B.take('A', 2000, KEEP) }, state: ['taken'], next: 0 },
  'B takes it and its chat says it was typed': { make: async (_A, B) => { await B.take('A', 2000, KEEP); await B.settle('A', { typed: ['a'] }, 2100) }, state: ['delivered'], next: 0 },
  'B says a new word': { make: async (_A, B) => { await B.say(word('b')) }, state: ['waiting'], next: 2 },
  'A closes a word and the write fails, B takes another': { make: async (A, B, io) => { io.fail = true; await A.close('a', 'dropped', 'no', 2000).catch(() => {}); io.fail = false; await B.say(word('b')); await B.take('A', 2000, KEEP, one => one.id === 'b') }, state: ['dropped'], next: 0 },
  'A closes a word and the write fails, B takes that word': { make: async (A, B, io) => { io.fail = true; await A.close('a', 'dropped', 'no', 2000).catch(() => {}); io.fail = false; await B.take('A', 2000, KEEP) }, state: ['taken', 'dropped'], next: 0 },
  "A's take can't be written (undone), B takes it": { make: async (A, B, io) => { io.fail = true; await A.take('A', 2000, KEEP).catch(() => {}); io.fail = false; await B.take('A', 2000, KEEP) }, state: ['taken'], next: 0 },
  "A's note hangs for ever, B takes the word": { make: async (A, B, io) => { io.write = gate(); A.update('a', { waitNote: 1 }); await turns(1); io.write = null; await B.take('A', 2000, KEEP) }, state: ['taken'], next: 0 },
  "A's take hangs for ever, B says another word": { make: async (A, B, io) => { io.write = gate(); A.take('A', 2000, KEEP); await turns(1); io.write = null; await B.say(word('b')) }, state: ['taken'], next: 1 },
}
for (const [name, { make, state, next }] of Object.entries(TWO)) {
  test(`two processes: ${name}`, async t => {
    const dir = await folder(t)
    const { store: A, io } = await stepped(dir)
    await A.say(word('a'))
    const B = await fileStore(dir, 1500)
    await make(A, B, io)
    await A.reload()
    assert.ok(state.includes(A.outbox().find(one => one.id === 'a')?.state), `a is ${A.outbox().find(one => one.id === 'a')?.state}`)
    // Stable: one more reload says the same.
    await A.reload()
    assert.ok(state.includes(A.outbox().find(one => one.id === 'a')?.state), 'after one more reload')
    assert.equal((await A.take('A', 4000, KEEP)).length, next, "A's next take")
  })
}

test("another process's newer line is taken over for every other word, and for a word this process changes, by the next reload", async t => {
  const dir = await folder(t)
  const { store: A, io } = await stepped(dir)
  await A.sayAll([word('a'), word('b')])
  const B = await fileStore(dir, 1500)
  io.write = gate()
  const noting = A.update('a', { waitNote: 1 })
  await turns()
  await B.take('A', 2000, KEEP)
  await A.reload()
  assert.equal(A.outbox().find(one => one.id === 'b').state, 'taken', 'another word: at once')
  assert.equal(A.outbox().find(one => one.id === 'a').waitNote, 1, 'its own note stays')
  io.write.open()
  io.write = null
  await noting
  await A.reload()
  assert.equal(A.outbox().find(one => one.id === 'a').state, 'taken', 'the same word: by the next reload')
})

test("a change this process made before another's newer line of its word counts before it, also while its write hangs or after it failed", async t => {
  for (const how of ['hangs', 'fails']) {
    const dir = await folder(t)
    const B = await fileStore(dir, 900)
    await B.say(word('a'))
    const { store: A, io } = await stepped(dir)
    if (how === 'hangs') io.write = gate()
    else io.fail = true
    const holding = A.update('a', { state: 'held' }).catch(() => {})
    await turns()
    io.fail = false
    await B.close('a', 'dropped', 'no longer needed', 2000)
    await A.reload()
    assert.equal(A.outbox()[0].state, 'dropped', `${how}: the other's newer close wins`)
    io.write?.open()
    io.write = null
    await holding
  }
})

test('two reloads at once: the one that read first and ends last never puts back what the other read (outbox and history)', async t => {
  const dir = await folder(t)
  const A = await fileStore(dir, 1000, {
    reading: async run => {
      const text = await run()
      const wait = after
      read.open()
      if (wait !== null) await wait.wait
      return text
    },
    readingHistory: async run => {
      const text = await run()
      if (afterHistory !== null) await afterHistory.wait
      return text
    },
  })
  let after = null
  let afterHistory = null
  const read = gate()
  await A.say(word('a'))
  const B = await fileStore(dir, 1500)
  after = gate()
  afterHistory = gate()
  const held = [after, afterHistory]
  const first = A.reload()
  afterHistory.open()
  await read.wait
  after = null
  afterHistory = null
  await B.take('A', 2000, KEEP)
  await B.record([{ at: 2000, chat: 'B', state: 'working' }])
  await A.reload()
  held[0].open()
  await first
  assert.equal(A.outbox()[0].state, 'taken')
  assert.deepEqual(await A.take('A', 3000, KEEP), [])
  assert.equal(A.lines().filter(line => line.chat === 'B').length, 1, 'the history line B wrote stays')
})

test('a failed read changes nothing, for each file and for both; the other file is still taken over, and the reload says which', async t => {
  for (const fails of [['outbox'], ['history'], ['outbox', 'history']]) {
    const dir = await folder(t)
    const { store: A, io } = await stepped(dir)
    await A.say(word('a'))
    await A.record([{ at: 1100, chat: 'A', state: 'free' }])
    const B = await fileStore(dir, 1500)
    await B.say(word('b'))
    await B.record([{ at: 1600, chat: 'B', state: 'free' }])
    io.readFails = new Set(fails)
    await assert.rejects(A.reload(), new RegExp(`could not be read, so what was known stays: ${fails.map(one => `${one}.jsonl`).sort().join(', ')}`))
    assert.equal(A.outbox().length, fails.includes('outbox') ? 1 : 2, `${fails}: the outbox`)
    assert.equal(A.lines().filter(line => typeof line.chat === 'string').length, fails.includes('history') ? 1 : 2, `${fails}: the history`)
    assert.equal(A.outbox()[0].id, 'a', `${fails}: no word forgotten`)
    io.readFails = new Set()
    await A.reload()
    assert.equal(A.outbox().length, 2, `${fails}: the next good reload`)
  }
})

test('only a file that is not there reads as empty', async t => {
  const dir = await folder(t)
  const { store } = await stepped(dir)
  await rm(join(dir, 'history.jsonl'), { force: true })
  await store.reload()
  assert.deepEqual(store.lines(), [])
})

test('a real held file (Windows, another program holds both files): every word and line stays, and the reload says so', { skip: process.platform !== 'win32' }, async t => {
  const dir = await folder(t)
  const store = await fileStore(dir, 1000)
  for (let n = 1; n <= 3; n += 1) {
    await store.say(word(`w${n}`))
    await store.record([{ at: 1000 + n, chat: 'A', state: 'free' }])
  }
  const lineCount = store.lines().length
  const hold = file => new Promise(done => {
    const script = `$f=[IO.File]::Open('${file}','Open','ReadWrite','None'); [Console]::Out.WriteLine('held'); Start-Sleep -Milliseconds 8000; $f.Close()`
    const child = spawn('powershell.exe', ['-NoProfile', '-Command', script], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] })
    // An object: a promise given to `done` would be waited for.
    child.stdout.once('data', () => done({ over: new Promise(end => child.once('exit', end)) }))
  })
  const held = await Promise.all([hold(join(dir, 'outbox.jsonl')), hold(join(dir, 'history.jsonl'))])
  await assert.rejects(store.reload(), /could not be read, so what was known stays: history.jsonl, outbox.jsonl/)
  assert.equal(store.outbox().length, 3)
  assert.equal(store.lines().length, lineCount)
  await Promise.all(held.map(one => one.over))
  await store.reload()
  assert.equal(store.outbox().length, 3)
})

test('after a gain the reload is owed: while it fails the gate says no and tries again at each check; then yes (the lock stays its)', async () => {
  let now = 1_000_000
  let text = null
  let claimText = null
  let other = true
  let reloadFails = 2
  const tries = []
  const failures = []
  const owner = loopOwner({
    read: async () => {
      if (text === null) throw Object.assign(new Error('none'), { code: 'ENOENT' })
      return text
    },
    write: async one => { text = one },
    claim: { create: async one => { if (claimText !== null) throw Object.assign(new Error('there'), { code: 'EEXIST' }); claimText = one }, read: async () => claimText, remove: async () => { claimText = null } },
    alive: pid => pid === process.pid || other,
    pid: process.pid,
    port: 4310,
    now: () => now,
  })
  // Another process holds the lock first.
  text = JSON.stringify({ pid: process.pid + 1, port: 4311, at: now })
  claimText = JSON.stringify({ pid: process.pid + 1, at: now })
  const ask = loopGate({
    owner,
    now: () => now,
    onGained: async () => {
      tries.push(now)
      if (reloadFails > 0) {
        reloadFails -= 1
        throw new Error('could not be read, so what was known stays: outbox.jsonl')
      }
    },
    onFailed: error => failures.push(error.message),
  })
  assert.equal(await ask(), false, 'the other holds it')
  other = false
  const answers = []
  for (let n = 0; n < 6; n += 1) {
    now += 1500
    answers.push(await ask())
  }
  // The first check takes the lock over from the one that ended (its claim goes), the next gains it: the reload fails twice.
  assert.deepEqual(answers, [false, false, false, true, true, true])
  assert.equal(tries.length, 3, 'tried at each check until it worked, then no more')
  assert.equal(failures.length, 2)
  assert.equal(JSON.parse(text).pid, process.pid, 'the lock stayed its meanwhile')
})

test('a take and a word that passed the gate before one failed write of the lock: the gain\'s reload keeps them (the real loopOwner and loopGate)', async t => {
  const dir = await folder(t)
  const { store, io } = await stepped(dir)
  await store.say(word('a'))
  let now = 1_000_000
  let text = null
  let claimText = null
  let refuse = 0
  const ask = loopGate({
    owner: loopOwner({
      read: async () => {
        if (text === null) throw Object.assign(new Error('none'), { code: 'ENOENT' })
        return text
      },
      write: async one => {
        if (refuse > 0) {
          refuse -= 1
          throw busy()
        }
        text = one
      },
      claim: { create: async one => { if (claimText !== null) throw Object.assign(new Error('there'), { code: 'EEXIST' }); claimText = one }, read: async () => claimText, remove: async () => { claimText = null } },
      alive: () => true,
      pid: process.pid,
      port: 4310,
      now: () => now,
    }),
    now: () => now,
    onGained: () => store.reload(),
    onFailed: () => {},
  })
  assert.equal(await ask(), true)
  // Both pass the gate; their writes are under way.
  io.write = gate()
  const taking = store.take('A', 2000, KEEP)
  const saying = store.say(word('b'))
  await turns()
  // One failed write of the lock: no, then yes, which reloads.
  refuse = 1
  now += 1500
  assert.equal(await ask(), false)
  now += 1500
  assert.equal(await ask(), true)
  io.write.open()
  io.write = null
  await Promise.all([taking, saying])
  assert.equal(store.outbox().find(one => one.id === 'a').state, 'taken', 'the take stands')
  assert.equal(store.outbox().find(one => one.id === 'b')?.state, 'waiting', 'the word stands')
  assert.deepEqual((await store.take('A', 3000, KEEP)).map(one => one.id), ['b'], 'a goes once, b once')
  assert.deepEqual(await store.take('A', 3100, KEEP), [])
})

test('a failed take is undone on the word as it is now, after a reload put a new object in its place', async t => {
  const dir = await folder(t)
  const { store: A, io } = await stepped(dir)
  await A.say(word('a'))
  const B = await fileStore(dir, 1500)
  await B.update('a', { waitNote: 1 })
  io.write = gate()
  const taking = A.take('A', 2000, KEEP)
  await turns()
  await A.reload()
  assert.equal(A.outbox()[0].waitNote, 1, 'the reload put a new object in its place')
  io.fail = true
  io.write.open()
  io.write = null
  await assert.rejects(taking)
  io.fail = false
  assert.equal(A.outbox()[0].state, 'waiting', 'undone')
  assert.deepEqual((await A.take('A', 3000, KEEP)).map(one => one.id), ['a'], 'and it goes')
})

test('a failed take is not undone when another process ended the word meanwhile', async t => {
  const dir = await folder(t)
  const { store: A, io } = await stepped(dir)
  await A.say(word('a'))
  const B = await fileStore(dir, 1500)
  io.write = gate()
  const taking = A.take('A', 2000, KEEP)
  await turns()
  await B.take('A', 2100, KEEP)
  await B.settle('A', { typed: ['a'] }, 2200)
  await A.reload()
  io.fail = true
  io.write.open()
  io.write = null
  await assert.rejects(taking)
  io.fail = false
  assert.equal(A.outbox()[0].state, 'delivered')
  assert.deepEqual(await A.take('A', 3000, KEEP), [])
})

test('a failed take by a hand is undone on the word as it is now, and only while it is still that hand\'s take', async t => {
  const dir = await folder(t)
  const { store: A, io } = await stepped(dir)
  await A.say(word('a'))
  const B = await fileStore(dir, 1500)
  await B.update('a', { waitNote: 1 })
  io.write = gate()
  const taking = A.takeHands('H', 2000, KEEP, () => true)
  await turns()
  await A.reload()
  io.fail = true
  io.write.open()
  io.write = null
  await assert.rejects(taking)
  io.fail = false
  assert.equal(A.outbox()[0].state, 'waiting')
})

test('a failed copy (retryFailed) leaves no `retriedAs` on the word as it is now, after a reload put a new object in its place', async t => {
  const dir = await folder(t)
  const { store: A, io } = await stepped(dir)
  await A.say(word('a'))
  await A.take('A', 1500, KEEP)
  await A.settle('A', { failed: ['a'], why: { a: 'busy' } }, 1600, ID)
  const B = await fileStore(dir, 1700)
  await B.update('a', { waitNote: 1 })
  io.write = gate()
  const copying = A.retryFailed(1e9, KEEP, { ...ID, tries: 3 })
  await turns()
  await A.reload()
  io.fail = true
  io.write.open()
  io.write = null
  await assert.rejects(copying)
  io.fail = false
  assert.equal(A.outbox().find(one => one.id === 'a').retriedAs, undefined)
  assert.deepEqual(await A.retryFailed(1e9, KEEP, { ...ID, tries: 3 }), ['copy'], 'tried again once')
})

test('the history: a line recorded before, during and after a reload\'s read, and two with the same text: none missing, none twice, in order', async t => {
  const dir = await folder(t)
  const read = gate()
  let hold = null
  const store = await fileStore(dir, 1000, {
    appendHistory: async (file, text) => {
      if (holdWrite !== null) await holdWrite.wait
      await appendLines(file, text)
    },
    readingHistory: async run => {
      const text = await run()
      read.open()
      if (hold !== null) await hold.wait
      return text
    },
  })
  let holdWrite = null
  const line = n => ({ at: 1000 + n, chat: 'A', state: n % 2 ? 'working' : 'free' })
  await store.record([line(1)])
  // Being written when the read begins.
  holdWrite = gate()
  const during = store.record([line(2)])
  await turns()
  hold = gate()
  const reloading = store.reload()
  await read.wait
  // Recorded after the read, twice the same text.
  const writing = holdWrite
  holdWrite = null
  writing.open()
  await during
  await store.record([line(3)])
  await store.record([line(3)])
  hold.open()
  hold = null
  await reloading
  const ats = store.lines().filter(one => typeof one.chat === 'string').map(one => one.at)
  assert.deepEqual(ats, [1001, 1002, 1003, 1003], 'here')
  await store.reload()
  assert.deepEqual(store.lines().filter(one => typeof one.chat === 'string').map(one => one.at), [1001, 1002, 1003, 1003], 'after one more reload')
  assert.deepEqual((await fileStore(dir, 9e9)).lines().filter(one => typeof one.chat === 'string').map(one => one.at), [1001, 1002, 1003, 1003], 'a fresh start')
  assert.equal(lastByChat(store.lines()).get('A').at, 1003)
  assert.equal(store.lines().some(one => Object.hasOwn(one, 'w')), false, '`w` is the file\'s, never the line\'s')
})

test('the history, two reloads at once: the one that read first and ends last never puts back what the other read', async t => {
  const dir = await folder(t)
  const read = gate()
  let hold = null
  const A = await fileStore(dir, 1000, {
    readingHistory: async run => {
      const text = await run()
      const wait = hold
      read.open()
      if (wait !== null) await wait.wait
      return text
    },
  })
  await A.record([{ at: 1001, chat: 'A', state: 'free' }])
  const B = await fileStore(dir, 1500)
  hold = gate()
  const held = hold
  const first = A.reload()
  await read.wait
  hold = null
  await B.record([{ at: 2000, chat: 'B', state: 'working' }])
  await A.reload()
  assert.equal(A.lines().filter(line => line.chat === 'B').length, 1, 'the newer read')
  held.open()
  await first
  assert.equal(A.lines().filter(line => line.chat === 'B').length, 1, 'the older read ended last and changed nothing')
})

test('the history: a line that landed while a reload waited to read is in its text and stays once', async t => {
  const dir = await folder(t)
  let before = null
  const store = await fileStore(dir, 1000, {
    readingHistory: async run => {
      if (before !== null) await before.wait
      return run()
    },
  })
  before = gate()
  const reloading = store.reload()
  await turns()
  await store.record([{ at: 1001, chat: 'A', state: 'free' }])
  assert.equal(store.pendingLines().history, 1, 'kept while a reload runs')
  before.open()
  before = null
  await reloading
  assert.deepEqual(store.lines().filter(line => line.chat === 'A').map(line => line.at), [1001])
})

test('the history: a line whose write is under way through a whole reload stays, once', async t => {
  const dir = await folder(t)
  const { store, io } = await stepped(dir)
  await store.record([{ at: 1001, chat: 'A', state: 'free' }])
  io.history = gate()
  const recording = store.record([{ at: 1002, chat: 'A', state: 'working' }])
  await turns()
  await store.reload()
  assert.deepEqual(store.lines().filter(one => one.chat === 'A').map(one => one.at), [1001, 1002])
  io.history.open()
  io.history = null
  await recording
  await store.reload()
  assert.deepEqual(store.lines().filter(one => one.chat === 'A').map(one => one.at), [1001, 1002])
})

test('the review of B1717, 1: a history line whose write failed never stands after newer ones at a reload: lastByChat, today and gapsOf read as a fresh read of the file', async t => {
  for (const failed of [{ at: 10_000, chat: 'Worker 1', state: 'working' }, { at: 10_000, gap: true }]) {
    const dir = await folder(t)
    const { store, io } = await stepped(dir)
    await store.record([{ at: 5_000, chat: 'Worker 1', state: 'free' }])
    io.historyFails = true
    await assert.rejects(store.record([failed]))
    io.historyFails = false
    await store.record([{ at: 20_000, chat: 'Worker 1', state: 'free' }])
    await store.reload()
    const fresh = historyOf(await readFile(join(dir, 'history.jsonl'), 'utf8')).lines
    const kind = failed.gap === true ? 'a gap line' : 'a chat line'
    assert.deepEqual([...lastByChat(store.lines())], [...lastByChat(fresh)], `${kind}: lastByChat`)
    assert.deepEqual(today(store.lines(), { from: 0, to: 30_000, names: ['Worker 1'] }), today(fresh, { from: 0, to: 30_000, names: ['Worker 1'] }), `${kind}: today`)
    assert.deepEqual(gapsOf(store.lines(), 30_000), gapsOf(fresh, 30_000), `${kind}: gapsOf`)
    assert.equal(store.lines().some(line => line.at === 10_000), false, `${kind}: as a restart reads it`)
  }
})

test("the review of B1717, 2: a failed own close after this process's own landed note keeps its own newest state (closed); a restart reads the file (taken)", async t => {
  const dir = await folder(t)
  const O = await fileStore(dir, 900)
  await O.say(word('x'))
  // A reads x as O said it; then O's take lands, then A's note on x, and A's close fails (not undone).
  const { store: A, io } = await stepped(dir)
  await O.take('A', 1500, KEEP)
  assert.equal(await A.tell('x', 1600), true)
  io.fail = true
  await assert.rejects(A.close('x', 'dropped', 'no longer needed', 1700))
  io.fail = false
  await A.reload()
  assert.equal(A.outbox()[0].state, 'dropped', 'the memory: never older than its own close')
  assert.equal(A.outbox()[0].toldAt, 1600, 'its own note counts')
  assert.equal((await fileStore(dir, 3000)).outbox()[0].state, 'taken', 'a restart reads the file')
})

/** O said x and A read it; O wrote a line of its own on x that A does not know; then `landed` and `held` are A's own changes. */
async function ownPair(t, landed, held, { fails = false } = {}) {
  const dir = await folder(t)
  const O = await fileStore(dir, 900)
  await O.say(word('x'))
  const { store: A, io } = await stepped(dir)
  await O.update('x', { otherNote: 1 })
  await landed(A)
  if (fails) io.fail = true
  else io.write = gate()
  const holding = held(A).then(() => true, () => false)
  await turns()
  io.fail = false
  await A.reload()
  return { dir, A, io, holding }
}

test("the review of B1717, R1: an own line still being written never loses to the same process's earlier line of the same field; once it lands the memory is the file's fold", async t => {
  const pairs = {
    'two notes': [A => A.update('x', { waitNote: 1 }), A => A.update('x', { waitNote: 2 }), word => word.waitNote, 2],
    // B1885 (B1797's remark 3, chat 1's T2): two own lines landed after the other writer's unknown line, the third held: the own bound is
    // the LAST own line before it (store.mjs mergeOutbox `findLastIndex`); the first would put 3 before 2, and 2 would win.
    'three notes': [async A => { await A.update('x', { waitNote: 1 }); await A.update('x', { waitNote: 2 }) }, A => A.update('x', { waitNote: 3 }), word => word.waitNote, 3],
    "the courier's taken, then delivered": [A => A.update('x', { state: 'taken', takenBy: 'courier' }), A => A.update('x', { state: 'delivered' }), word => word.state, 'delivered'],
  }
  for (const [name, [landed, held, field, newest]] of Object.entries(pairs)) {
    const { dir, A, io, holding } = await ownPair(t, landed, held)
    assert.equal(field(A.outbox()[0]), newest, `${name}: while it is written`)
    io.write.open()
    io.write = null
    assert.equal(await holding, true)
    assert.equal(field(foldOutbox(await readFile(join(dir, 'outbox.jsonl'), 'utf8'))[0]), newest, `${name}: the file`)
    await A.reload()
    assert.equal(field(A.outbox()[0]), newest, `${name}: after it landed`)
  }
})

test("the review of B1717, R2: a landed take, then a failed give-back or settle: a reload keeps this process's newest state", async t => {
  const cases = {
    "a hand's take, then a failed back()": [A => A.takeHands('H', 1500, KEEP, () => true), A => A.back(['x'], 'H'), 'waiting'],
    'a take, then a failed settle': [A => A.take('A', 1500, KEEP), A => A.settle('A', { failed: ['x'], why: { x: 'busy' } }, 1600, ID), 'failed'],
  }
  for (const [name, [landed, held, state]] of Object.entries(cases)) {
    const { A, holding } = await ownPair(t, landed, held, { fails: true })
    assert.equal(await holding, false, `${name}: its write failed`)
    assert.equal(A.outbox()[0].state, state, name)
  }
})

test("the review of B1717, R3: a failed endHandover undoes nothing once another board's drop of that envelope stands in its place", async t => {
  const dir = await folder(t)
  const { store: A, io } = await stepped(dir)
  await A.say(word('e', { command: 'handover' }))
  const B = await fileStore(dir, 1500)
  io.write = gate()
  const ending = A.endHandover('e', { why: 'did not answer its hand-over' }, 2000)
  await turns()
  assert.equal(await B.endHandover('e', { why: 'did not answer its hand-over' }, 2500), true)
  await A.reload()
  io.fail = true
  io.write.open()
  io.write = null
  await assert.rejects(ending)
  io.fail = false
  assert.deepEqual([A.outbox()[0].state, A.outbox()[0].closedAt], ['dropped', 2500], 'the other board\'s drop stays')
  await A.reload()
  assert.deepEqual([A.outbox()[0].state, A.outbox()[0].closedAt], ['dropped', 2500], 'a reload changes nothing')
})

// B1885 (B1797's remark 2, chat 1's T1): the close and netAt are undone each by its own time.
test("B1885: a failed endHandover with why and netAt, after another board's close without netAt was merged in: the other's close stays, this call's netAt goes", async t => {
  const dir = await folder(t)
  const { store: A, io } = await stepped(dir)
  await A.say(word('e', { command: 'handover' }))
  const B = await fileStore(dir, 1500)
  io.write = gate()
  const ending = A.endHandover('e', { why: 'did not answer its hand-over', netAt: 2000 }, 2000)
  await turns()
  assert.equal(A.outbox()[0].netAt, 2000, 'set in memory first')
  assert.equal(await B.endHandover('e', { why: 'did not answer its hand-over' }, 2500), true)
  await A.reload()
  io.fail = true
  io.write.open()
  io.write = null
  await assert.rejects(ending)
  io.fail = false
  assert.deepEqual([A.outbox()[0].state, A.outbox()[0].closedAt], ['dropped', 2500], 'the other board\'s close stays')
  assert.equal(A.outbox()[0].netAt, undefined, 'this call\'s netAt is undone')
  await A.reload()
  assert.deepEqual([A.outbox()[0].state, A.outbox()[0].closedAt, A.outbox()[0].netAt], ['dropped', 2500, undefined], 'as the file says')
})

// B1885 (chat 1's review, 4): a failed endHandover whose netAt replaced an earlier one puts the earlier value back.
test('B1885: a failed endHandover that replaced an earlier netAt puts the earlier netAt back; the file keeps it too', async t => {
  const dir = await folder(t)
  const { store: A, io } = await stepped(dir)
  await A.say(word('e', { command: 'handover' }))
  assert.equal(await A.endHandover('e', { netAt: 1000 }, 1000), true)
  io.fail = true
  await assert.rejects(A.endHandover('e', { netAt: 2000 }, 2000))
  io.fail = false
  assert.equal(A.outbox()[0].netAt, 1000, 'the earlier netAt is back in memory')
  await A.reload()
  assert.equal(A.outbox()[0].netAt, 1000, 'as the file says')
})

test('the review of B1717, 3: a failed endHandover is undone on the word as it is now, after a reload put a new object in its place', async t => {
  const dir = await folder(t)
  const { store: A, io } = await stepped(dir)
  await A.say(word('e', { command: 'handover' }))
  const B = await fileStore(dir, 1500)
  await B.update('e', { waitNote: 1 })
  io.write = gate()
  const ending = A.endHandover('e', { why: 'did not answer its hand-over' }, 2000)
  await turns()
  await A.reload()
  assert.equal(A.outbox()[0].waitNote, 1, 'the reload put a new object in its place')
  assert.equal(A.outbox()[0].state, 'dropped', 'its own line counts while it is written')
  io.fail = true
  io.write.open()
  io.write = null
  await assert.rejects(ending)
  io.fail = false
  assert.equal(A.outbox()[0].state, 'waiting', 'undone on the word in memory')
  assert.equal(A.outbox()[0].why, undefined)
  await A.reload()
  assert.equal(A.outbox()[0].state, 'waiting', 'as the file says')
})

test('own lines go once written and no reload reads; while one reads they stay; failed ones are kept, at most FAILED_LINES_KEPT', async t => {
  const dir = await folder(t)
  const { store, io } = await stepped(dir)
  await store.say(word('a'))
  await store.record([{ at: 1001, chat: 'A', state: 'free' }])
  assert.deepEqual(store.pendingLines(), { outbox: 0, history: 0 }, 'written, no reload: gone')
  io.after = gate()
  const reloading = store.reload()
  await io.hasRead.wait
  await store.update('a', { waitNote: 1 })
  assert.equal(store.pendingLines().outbox, 1, 'written while a reload reads: kept')
  io.after.open()
  io.after = null
  await reloading
  assert.equal(store.pendingLines().outbox, 0, 'then gone')
  const many = Array.from({ length: FAILED_LINES_KEPT + 2 }, (_, n) => word(`m${n}`))
  await store.sayAll(many)
  io.fail = true
  for (const one of many) await store.close(one.id, 'dropped', 'no', 2000).catch(() => {})
  io.fail = false
  assert.equal(store.pendingLines().outbox, FAILED_LINES_KEPT, 'at most FAILED_LINES_KEPT failed lines')
  await store.reload()
  assert.deepEqual(many.map(one => store.outbox().find(found => found.id === one.id).state).filter(state => state === 'waiting').length, 2, 'the oldest two went, as a fresh start would lose them')
  assert.equal(store.outbox().find(one => one.id === `m${FAILED_LINES_KEPT + 1}`).state, 'dropped', 'the newest stays')
})

test("the save's held words and pending instructions read the outbox by the board's fold: a hand's give-back, a toldAt line, a close", () => {
  const lines = [
    { id: 'a', at: 1000, to: 'Worker 1', text: 'go on', state: 'waiting', step: 'B1' },
    { id: 'a', state: 'taken', takenBy: 'H', w: 'p-1' },
    { id: 'a', state: 'waiting', takenBy: null, backFrom: 'H', w: 'p-2' },
    { id: 'b', at: 1001, to: 'Worker 2', text: 'stop', state: 'waiting', command: 'task-stop' },
    { id: 'b', toldAt: 1500, w: 'p-3' },
    { id: 'c', at: 1002, to: 'Worker 3', text: 'gone', state: 'waiting' },
    { id: 'c', state: 'dropped', why: 'no', w: 'p-5' },
    { id: 'c', state: 'waiting', w: 'p-4' },
    { id: 'd', at: 1003, to: 'Worker 4', text: 'typed', state: 'waiting', instruction: 'I9' },
    { id: 'd', state: 'taken', w: 'p-6' },
  ].map(line => JSON.stringify(line)).join('\r\n')
  assert.deepEqual(heldWordsOf(lines).map(one => [one.id, one.chat]), [['a', 'Worker 1'], ['b', 'Worker 2']])
  assert.deepEqual(pendingInstructionsOf(lines, new Map(), 2000, 10_000), [{ id: 'I9', chat: 'Worker 4' }])
  assert.equal(mergedOutbox(lines.split('\r\n').map(line => JSON.parse(line))).find(one => one.id === 'c').state, 'dropped', 'the stability records too')
})

test('every line the store writes says who wrote it; the words in memory never carry it', async t => {
  const dir = await folder(t)
  const { store } = await stepped(dir)
  await store.say(word('a'))
  await store.take('A', 2000, KEEP)
  await store.record([{ at: 1001, chat: 'A', state: 'free' }])
  const outbox = (await readFile(join(dir, 'outbox.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line))
  assert.ok(outbox.every(line => /^[0-9a-f]+-\d+$/.test(line.w)), 'outbox')
  const history = (await readFile(join(dir, 'history.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line))
  assert.ok(history.every(line => typeof line.w === 'string'), 'history')
  assert.equal(Object.hasOwn(store.outbox()[0], 'w'), false)
  await writeFile(join(dir, 'outbox.jsonl'), `${JSON.stringify(word('x'))}\n`, { flag: 'a' })
  await store.reload()
  assert.equal(store.outbox().some(one => Object.hasOwn(one, 'w')), false)
})

// B1720 (chat 1's review of B1703, remark 4): endHandover appends a partial line ("closed") while a kept write of the same envelope, not
// on file yet, is still held. Both appends run in libuv's pool, so either can land first. Each says who wrote it and when (`w`, B1717), so
// the fold puts them in the order they were made, whichever landed first: the envelope is closed after a restart in both orders.
for (const [landing, order] of Object.entries({ 'the closing line lands first, the kept full line after': [1, 0], 'the kept full line lands first, the closing line after': [0, 1] })) {
  test(`B1720: an envelope closed while its kept write is held: ${landing}, a restart reads it closed and a take hands out nothing`, async t => {
    const dir = await folder(t)
    const held = []
    const timers = []
    const A = await fileStore(dir, 1000, {
      append: async (file, text) => {
        const one = gate()
        held.push(one)
        await one.wait
        await appendLines(file, text)
      },
      time: { now: () => 1000, after: (ms, run) => { const timer = { ms, run }; timers.push(timer); return () => { timer.run = () => {} } } },
    })
    // The envelope is given while the outbox is slow: kept, its full line (waiting) is written and not yet on file.
    const keeping = A.sayKept([word('e', { command: 'handover' })])
    await turns()
    assert.equal(held.length, 1, 'the kept write is held')
    for (const timer of timers.filter(one => one.ms === KEPT_WRITE_MS)) timer.run()
    await keeping
    assert.equal(A.isWritten({ id: 'e' }), false, 'not on file yet')
    // The net: the pass closes it. Its closing line is the second write, held too.
    const ending = A.endHandover('e', { why: 'did not answer its hand-over', netAt: 1900 }, 2000)
    await turns()
    assert.equal(held.length, 2, 'the closing line is held beside the kept write')
    // Each write is let go and waited for until its line is on file (never by a fixed time): the order they land in is the test's.
    const lines = async () => (await readFile(join(dir, 'outbox.jsonl'), 'utf8').catch(() => '')).split('\n').filter(Boolean).length
    for (const [n, at] of order.entries()) {
      held[at].open()
      for (let tries = 0; await lines() < n + 1; tries += 1) {
        assert.ok(tries < 500, 'the line landed')
        await new Promise(done => setTimeout(done, 10))
      }
    }
    assert.equal(await ending, true)
    // A restart: a new store reads the file, as the board's start does.
    const B = await fileStore(dir, 3000)
    const [envelope] = B.outbox()
    assert.deepEqual([envelope.state, envelope.why, envelope.netAt], ['dropped', 'did not answer its hand-over', 1900])
    assert.deepEqual(await B.take('A', 3000, KEEP), [], 'a take hands out nothing')
    assert.deepEqual(foldOutbox(await readFile(join(dir, 'outbox.jsonl'), 'utf8')).map(one => one.state), ['dropped'], 'the file folds the same')
  })
}
