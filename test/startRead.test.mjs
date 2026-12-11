// B1721: a board that can't read its messages at its start never counts them as empty. The store's start (src/store.mjs fileStore):
// a file that is not there is a new board's empty one; a file that is there but can't be read (another program holds it, too many
// open files) is tried for a few seconds, then counts as not read. Meanwhile the store hands out nothing and writes nothing of it,
// a kept word waits, and the gap line waits; the owed read (a reload) makes up for all of it, once. The other files of the start
// (the work calls' answers, the clicks, the chat logs' journal, the ideas) and the loop gate's owed gain, each on its own.
// Made-up folders only; on Windows one case holds the files for real (EBUSY), as the trials did (logs/start-read-trial).

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { clickLedger } from '../src/clicks.mjs'
import { chatLogKeeper } from '../src/chatLogs.mjs'
import { ideasFile } from '../src/ideas.mjs'
import { START_READ_MS, UNREAD, fileStore, foldOutbox, readAtStart, unreadWhy } from '../src/store.mjs'
import { createSupervisor } from '../src/supervisor/index.mjs'
import { LOOP_NOT_YET, loopGate, loopNoWhy, owedStretch, replacesOnGain } from '../src/supervisor/loop.mjs'
import { emptyWakes, wakesSaver } from '../src/wake.mjs'
import { requestKeeper } from '../src/work/requests.mjs'

const HOUR = 3_600_000
const NOW = new Date(2026, 11, 1, 8, 50).getTime()
const KEEP = { messageMs: 1e12, answerMs: 1e12, pause: null }
const isWindows = process.platform === 'win32'

/** Holds the files so that nobody else may open them (share mode none), as another program would, until `free()`. Windows only. */
async function hold(files) {
  const opens = files.map((file, n) => `$f${n}=[IO.File]::Open('${file}','Open','ReadWrite','None')`).join('; ')
  const child = spawn('powershell.exe', ['-NoProfile', '-Command', `${opens}; [Console]::Out.WriteLine('held'); [Console]::In.ReadLine() | Out-Null`], { windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] })
  await new Promise((done, fail) => {
    child.stdout.once('data', done)
    child.once('exit', code => fail(new Error(`the holder ended (${code})`)))
  })
  const over = new Promise(done => child.once('exit', done))
  return { free: async () => { child.stdin.end('\n'); await over } }
}

/** A clock a test moves itself. */
function clockAt(start) {
  let at = start
  return { now: () => at, set: value => { at = value }, after: () => () => {} }
}

/** A folder with a board's files of before: five waiting words (one told under a key), the history, alive.json. */
async function boardBefore() {
  const dir = await mkdtemp(join(tmpdir(), 'start-read-'))
  const first = await fileStore(dir, NOW - 10 * HOUR)
  for (let n = 1; n <= 4; n += 1) await first.say({ id: `w${n}`, at: NOW - HOUR + n, to: 'A', text: `word ${n}`, state: 'waiting' })
  await first.say({ id: 'told', at: NOW - 2 * HOUR, to: 'B', text: 'told once', key: 'landed B7', state: 'waiting' })
  assert.equal((await first.take('B', NOW - HOUR, KEEP)).length, 1, 'the told word went out once, before')
  await first.record([{ at: NOW - 9 * HOUR, chat: 'A', state: 'working' }, { at: NOW - 8 * HOUR, chat: 'A', state: 'free' }])
  await writeFile(join(dir, 'alive.json'), JSON.stringify({ at: NOW - 7 * HOUR }))
  return dir
}

const linesOf = async file => (await readFile(file, 'utf8')).split('\n').filter(line => line.trim() !== '').map(line => JSON.parse(line))
const fast = { ms: 300, pauseMs: 50 }

test('B1721: a start whose outbox and history another program holds owes their read: nothing goes, nothing is written, and the reload makes up for it once', { skip: !isWindows && 'holds files the Windows way' }, async t => {
  const dir = await boardBefore()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const files = ['outbox.jsonl', 'history.jsonl'].map(name => join(dir, name))
  const historyBefore = await readFile(files[1], 'utf8')
  const held = await hold(files)
  let store
  try {
    const clock = clockAt(NOW)
    // Its start never ends on it (a throw would take the page down too).
    store = await fileStore(dir, NOW, { time: clock, startRead: fast }).catch(error => assert.fail(`the start ended: ${error.message}`))
    // Not read, never empty: each file with its error, and since the start.
    assert.deepEqual(store.unread().map(one => [one.file, one.code, one.since]), [['history.jsonl', 'EBUSY', NOW], ['outbox.jsonl', 'EBUSY', NOW]])
    assert.equal(unreadWhy(store.unread()), "this board can't read its messages: history.jsonl, EBUSY; outbox.jsonl, EBUSY; it keeps trying")
    // A take gives nothing, a hand's take too.
    assert.deepEqual(await store.take('A', NOW, KEEP), [])
    assert.deepEqual(await store.takeHands('Hand', NOW, KEEP, () => true), [])
    // A word said meanwhile fails with the reason (its sender sends again); a kept one waits in memory.
    await assert.rejects(store.say({ id: 'new', at: NOW, to: 'A', text: 'said meanwhile', state: 'waiting' }), error => error.code === UNREAD && /can't read its messages: .*outbox\.jsonl, EBUSY/.test(error.message))
    assert.equal(store.outbox().some(one => one.id === 'new'), false, 'the failed word left the outbox')
    await store.sayKept([{ id: 'kept', at: NOW, to: 'A', text: 'kept meanwhile', state: 'waiting' }])
    assert.equal(store.outbox().some(one => one.id === 'kept'), true, 'the kept word waits in memory')
    // No line of the history and no alive time, no gap line yet.
    await assert.rejects(store.record([{ at: NOW, chat: 'A', state: 'working' }]), error => error.code === UNREAD)
    await assert.rejects(store.alive(NOW), error => error.code === UNREAD)
    assert.equal(store.startedGap, null)
    // A reload while the files are still held fails with the reason and changes nothing.
    await assert.rejects(store.reload(), error => error.code === UNREAD)
    assert.equal(store.unread().length, 2)
  } finally {
    await held.free()
  }
  // Nothing was written into the files while they were held.
  assert.equal(await readFile(files[1], 'utf8'), historyBefore)
  // Free: the owed read is the next reload.
  await assert.doesNotReject(store.reload(), 'the owed read works once the files are free')
  assert.deepEqual(store.unread(), [])
  // The gap line, once, from when the board last ran, and the board ran again from its start's own time.
  const history = await linesOf(files[1])
  const gaps = history.filter(line => line.gap === true)
  assert.equal(gaps.length, 1, 'one gap line')
  assert.equal(gaps[0].at, NOW - 7 * HOUR, 'the gap starts when the board last ran')
  assert.equal(history.filter(line => line.ran === true && line.at === NOW).length, 1, 'it ran again from its start')
  assert.equal(store.startedGap.at, NOW - 7 * HOUR)
  await assert.doesNotReject(store.reload())
  assert.equal((await linesOf(files[1])).filter(line => line.gap === true).length, 1, 'a second reload writes no second gap line')
  // Every waiting word goes exactly once, the kept one once it is on file; the told key is known and its word does not go again.
  assert.equal(await store.writeKept(), 1)
  const taken = await store.take('A', NOW, KEEP)
  assert.deepEqual(taken.map(one => one.id).sort(), ['kept', 'w1', 'w2', 'w3', 'w4'])
  assert.deepEqual(await store.take('A', NOW, KEEP), [])
  assert.deepEqual(await store.take('B', NOW, KEEP), [], 'the told word is not handed out again')
  assert.equal(store.outbox().find(one => one.key === 'landed B7')?.state, 'taken', 'its key is known')
  const words = foldOutbox(await readFile(files[0], 'utf8'))
  assert.equal(words.filter(one => one.id === 'kept').length, 1, 'the kept word is on file once')
  assert.equal(words.filter(one => one.key === 'landed B7').length, 1, 'one word under the told key')
})

test('B1721: only a file that is not there is empty; an empty file and a broken line are read as now', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'start-read-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const fresh = await fileStore(join(dir, 'new'), NOW, { startRead: fast })
  assert.deepEqual(fresh.unread(), [], 'a new board: no file is no unread file')
  await fresh.say({ id: 'a', at: NOW, to: 'A', text: 'hello', state: 'waiting' })
  await mkdir(join(dir, 'old'), { recursive: true })
  await writeFile(join(dir, 'old', 'outbox.jsonl'), '')
  await writeFile(join(dir, 'old', 'history.jsonl'), `{"at":${NOW - HOUR},"chat":"A","state":"free"}\n{"at":broken\n`)
  const old = await fileStore(join(dir, 'old'), NOW, { startRead: fast })
  assert.deepEqual(old.unread(), [])
  assert.equal(old.lines().length >= 1, true, 'the good line is read, the broken one skipped')
})

test('B1721: any error but a missing file counts as not read; a short hold is tried again at the start, a long one is owed until it passes', async t => {
  const dir = await boardBefore()
  t.after(() => rm(dir, { recursive: true, force: true }))
  for (const code of ['EBUSY', 'EPERM', 'EACCES', 'EIO', 'EMFILE']) {
    const failing = async () => { throw Object.assign(new Error(code), { code }) }
    const store = await fileStore(dir, NOW, { readText: failing, startRead: { ms: 0, pauseMs: 0 } })
    assert.deepEqual(store.unread().map(one => one.code), [code, code], code)
    assert.deepEqual(await store.take('A', NOW, KEEP), [], code)
  }
  // A hold of a moment, longer than one read's own tries (`again`'s five, about 0.4 s): the start tries again and reads it.
  let tries = 0
  const short = async path => {
    tries += 1
    if (tries <= 12) throw Object.assign(new Error('held'), { code: 'EBUSY' })
    return readFile(path, 'utf8')
  }
  const store = await fileStore(dir, NOW, { readText: short, startRead: { ms: 3000, pauseMs: 20 } })
  assert.deepEqual(store.unread(), [], 'a short hold is read at the start')
  assert.equal((await store.take('A', NOW, KEEP)).length, 4)
  // A start that tries for good never ends: it gives `{ code }` after its time.
  let at = 0
  const read = await readAtStart(join(dir, 'outbox.jsonl'), { readText: async () => { throw Object.assign(new Error('x'), { code: 'EMFILE' }) }, ms: 1000, pauseMs: 10, now: () => at, pause: async () => { at += 100 } })
  assert.deepEqual(read, { code: 'EMFILE' })
  assert.equal(START_READ_MS, 3000)
  // Held for long (a made-up error, then free): every reload tries again; the first that works reads the files.
  let isHeld = true
  const long = async path => {
    if (isHeld) throw Object.assign(new Error('held'), { code: 'EMFILE' })
    return readFile(path, 'utf8')
  }
  const later = await fileStore(dir, NOW, { readText: long, startRead: { ms: 0, pauseMs: 0 } })
  for (let n = 0; n < 3; n += 1) await assert.rejects(later.reload(), error => error.code === UNREAD)
  isHeld = false
  await assert.doesNotReject(later.reload(), 'tried again, it works')
  assert.deepEqual(later.unread(), [])
  // The short case above took the four words: read, they are known as taken, and none goes again.
  assert.deepEqual(later.outbox().filter(one => /^w\d$/.test(one.id)).map(one => one.state), ['taken', 'taken', 'taken', 'taken'])
  assert.deepEqual(await later.take('A', NOW, KEEP), [])
})

test('B1721: the history alone not read: no line of a look, no gap line, until it is', async t => {
  const dir = await boardBefore()
  t.after(() => rm(dir, { recursive: true, force: true }))
  let isHeld = true
  const readText = async path => {
    if (isHeld && path.endsWith('history.jsonl')) throw Object.assign(new Error('held'), { code: 'EBUSY' })
    return readFile(path, 'utf8')
  }
  const store = await fileStore(dir, NOW, { readText, startRead: { ms: 0, pauseMs: 0 } })
  assert.deepEqual(store.unread().map(one => one.file), ['history.jsonl'])
  await assert.rejects(store.record([{ at: NOW, chat: 'A', state: 'working' }]), error => error.code === UNREAD)
  await assert.rejects(store.reload(), error => error.code === UNREAD)
  isHeld = false
  await assert.doesNotReject(store.reload())
  const history = await linesOf(join(dir, 'history.jsonl'))
  assert.equal(history.filter(line => line.gap === true).length, 1)
  assert.equal(history.findLast(line => line.gap === true).at, NOW - 7 * HOUR)
})

test('B1721: the loop gate counts an owed start read as a failed gain: no loop before it works, then one gain', async () => {
  let at = 0
  let owed = true
  let tries = 0
  const gate = loopGate({
    owner: async () => true, now: () => at, holdMs: 1000, isOwed: () => owed,
    onGained: async () => {
      tries += 1
      if (tries < 3) throw Object.assign(new Error('not read'), { code: UNREAD })
      owed = false
    },
  })
  assert.equal(await gate(), false, 'the first check: the read fails, no loops')
  at += 1000
  assert.equal(await gate(), false)
  at += 1000
  assert.equal(await gate(), true, 'the third: read, the loops run')
  at += 1000
  assert.equal(await gate(), true)
  assert.equal(tries, 3, 'no gain once it is read')
})

test('B1721: the work calls\' answers held at the start: no call runs, nothing is saved over them; once free the old answer stands', async () => {
  let held = true
  const written = []
  const answers = JSON.stringify({ answers: [{ key: 'Units\nreq-00000001', at: NOW, answer: { ok: true, result: 'the first answer' } }] })
  const fs = {
    readFile: async () => {
      if (held) throw Object.assign(new Error('held'), { code: 'EBUSY' })
      return answers
    },
    writeFile: async (file, text) => { written.push(text) }, rename: async () => {}, rm: async () => {}, mkdir: async () => {},
  }
  const keeper = requestKeeper({ file: 'requests.json', clock: () => NOW, fs })
  let runs = 0
  const run = async () => { runs += 1; return { ok: true, result: 'run again' } }
  await assert.rejects(keeper.answer('Units', 'req-00000001', run), /work-requests\.json, EBUSY/)
  await assert.rejects(keeper.load(), /EBUSY/)
  assert.equal(runs, 0, 'the call did not run')
  assert.deepEqual(written, [], 'nothing saved over the file')
  held = false
  assert.deepEqual(await keeper.answer('Units', 'req-00000001', run), { ok: true, result: 'the first answer' })
  assert.equal(runs, 0, 'the answered call is not run twice')
})

test('B1721: the clicks record held: a click is never taken as new, and is known once the file is free', async () => {
  let held = true
  const line = `${JSON.stringify({ click: 'click-00000001', via: 'talk', word: 'w1', at: NOW })}\n`
  const ledger = clickLedger({ file: 'clicks.jsonl', read: async () => { if (held) throw Object.assign(new Error('held'), { code: 'EBUSY' }); return line }, mtime: async () => '1:10', append: async () => {} })
  await assert.rejects(ledger.get('click-00000001'), /clicks\.jsonl, EBUSY/)
  await assert.rejects(ledger.put({ click: 'click-00000002', via: 'talk' }), /EBUSY/)
  held = false
  // The same stamp as before: the failed read is not counted as read.
  const record = await ledger.get('click-00000001').catch(error => assert.fail(`the click is read again once free: ${error.message}`))
  assert.equal(record?.word, 'w1')
})

test('B1721: the chat logs\' journal held: no save writes over it, and its open log is known once it is free', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'start-read-logs-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'chat-logs.json')
  const job = { id: 'j1', chat: 'Units', session: 'units-id', step: 'B9', at: NOW, state: 'copy', source: join(dir, 'units-id.jsonl'), jsonl: join(dir, 'j1.jsonl'), txt: join(dir, 'j1.txt'), log: '.claude/chat-logs/Units/j1.txt' }
  const before = JSON.stringify({ jobs: [job], left: [], done: [] })
  await writeFile(file, before)
  const keeper = chatLogKeeper({ file, project: dir, transcripts: dir, clock: () => NOW })
  if (isWindows) {
    const held = await hold([file])
    try {
      await assert.rejects(keeper.load(), /chat-logs\.json, EBUSY/)
      await assert.rejects(keeper.pending(), /EBUSY/)
    } finally {
      await held.free()
    }
  }
  assert.equal(await readFile(file, 'utf8'), before, 'the journal is as it was')
  assert.deepEqual((await keeper.pending()).map(one => one.id), ['j1'])
})

test('B1721: the ideas not read: nothing is written over them; once read the person\'s ideas are there and a write goes', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'start-read-ideas-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'ideas.json')
  const kept = { ideas: [{ id: 'i1', name: 'Shield', kind: 'unit', text: 'A shield', createdAt: NOW, folder: 'art/ideas/shield', references: [], versions: [] }] }
  await writeFile(file, JSON.stringify(kept))
  const ideas = await ideasFile(file, { pictures: 'art', kept: null, unread: 'EBUSY' })
  assert.deepEqual(ideas.all(), [])
  await assert.rejects(ideas.add({ id: 'i2', kind: 'unit', text: 'New', references: [], now: NOW, taken: [], place: async refs => refs }), /ideas could not be read \(EBUSY\)/)
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), kept, 'the file keeps the older ideas')
  ideas.reread(kept)
  assert.equal(ideas.unread(), null)
  assert.deepEqual(ideas.all().map(idea => idea.id), ['i1'])
  await ideas.drop('i1', NOW)
  assert.equal(JSON.parse(await readFile(file, 'utf8')).ideas[0].droppedAt, NOW, 'written once read')
})

test('B1721 round 2: a gain reads the ideas and the wake record again only when owed, or after another process held the loops', () => {
  // A gain while another start file is owed, or after one failed lock check, is this process's own: what it holds stands.
  assert.equal(replacesOnGain({ isOwed: false, afterOther: false }), false, 'a gain of its own reads nothing over what it holds')
  assert.equal(replacesOnGain({ isOwed: false, afterOther: true }), true, "after another's hold, its newer file is read")
  assert.equal(replacesOnGain({ isOwed: true, afterOther: false }), true, 'an owed file is read: nothing of it is held')
})

test("B1721 round 2: the gate tells a gain that follows another process's hold, until one such gain worked", async () => {
  let at = 0
  let answer = false
  const told = []
  let fails = 1
  const gate = loopGate({
    owner: async () => answer, now: () => at, holdMs: 1000,
    onGained: async ({ afterOther }) => {
      told.push(afterOther)
      if (fails > 0) { fails -= 1; throw new Error('a file could not be read') }
    },
  })
  assert.equal(await gate(), false, 'another holds the loops')
  answer = true
  at += 1000
  assert.equal(await gate(), false, 'the gain fails once')
  at += 1000
  assert.equal(await gate(), true)
  assert.deepEqual(told, [true, true], "both tries of the gain after another's hold are told so")
  // A failed lock check of its own, then a gain: not after another's hold.
  answer = null
  at += 1000
  assert.equal(await gate(), false)
  answer = true
  at += 1000
  assert.equal(await gate(), true)
  assert.deepEqual(told, [true, true, false])
})

test('B1721: the wake saver paused writes nothing: a timer set before does not fire, the save under way ends first, and the change still counts as not saved', async () => {
  const writes = []
  let pending = null
  let ending = null
  const saver = wakesSaver({ file: 'wakes.json', record: emptyWakes(), write: async () => { writes.push('start'); await new Promise(done => { ending = done }); writes.push('end') }, setTimer: run => { pending = run; return 1 }, clearTimer: () => { pending = null } })
  saver.changed()
  pending()
  saver.changed()
  assert.notEqual(pending, null, 'a second save is due')
  const paused = saver.pause()
  assert.equal(pending, null, 'its timer is cleared')
  let isPaused = false
  void paused.then(() => { isPaused = true })
  await new Promise(done => setImmediate(done))
  assert.equal(isPaused, false, 'it waits for the save under way')
  ending()
  await paused
  assert.deepEqual(writes, ['start', 'end'], 'no second save started')
  assert.equal(saver.isSaved(), false, 'the change after it is still not saved')
})

test('B1721 round 2: the wake saver says whether the file holds the record: a change waiting or a failed save is not saved', async () => {
  let failing = false
  let pending = null
  const saver = wakesSaver({ file: 'wakes.json', record: emptyWakes(), write: async () => { if (failing) throw new Error('held') }, setTimer: run => { pending = run; return 1 }, clearTimer: () => {} })
  assert.equal(saver.isSaved(), true)
  saver.changed()
  assert.equal(saver.isSaved(), false, 'a change waits for its save')
  await saver.flush()
  assert.equal(saver.isSaved(), true)
  failing = true
  saver.changed()
  await saver.flush()
  assert.equal(saver.isSaved(), false, 'a failed save')
  failing = false
  saver.changed()
  pending()
  await saver.flush()
  assert.equal(saver.isSaved(), true)
})

test("B1862: the gate's no names another board process only while one holds the loops, at each place; every other no is this board's own", async () => {
  // The gate's three kinds of no: another process holds the lock, a lock check that failed, an owed read (the lock is its own).
  let answer = false
  let owed = false
  const gate = loopGate({ owner: async () => { if (answer === 'fails') throw new Error('the lock could not be read'); return answer }, now: () => 0, holdMs: 0, isOwed: () => owed, onGained: async () => { if (owed) throw Object.assign(new Error('not read'), { code: UNREAD }) } })
  const nos = []
  assert.equal(await gate(), false)
  nos.push(['another holds the loops', gate.heldByOther()])
  answer = 'fails'
  assert.equal(await gate(), false)
  nos.push(['a lock check that failed', gate.heldByOther()])
  answer = true
  owed = true
  assert.equal(await gate(), false)
  nos.push(['the owed read', gate.heldByOther()])
  assert.deepEqual(nos.map(([, held]) => held), [true, false, false])
  const PLACES = {
    write: 'Another board process of this project runs the loops: do this on its page, http://127.0.0.1:4310/.',
    wake: 'Another board process of this project wakes the chats: use its page.',
    'chat-logs': 'Another board process of this project keeps the chat logs (port 4310): try again in a moment.',
    start: 'Another board process of this project runs the loops (.claude/sync-loop.json): this one shows the page and reads.',
    check: 'another board process of this project runs its checks: use its page',
  }
  for (const [site, other] of Object.entries(PLACES)) {
    for (const [why, held] of nos) assert.equal(loopNoWhy({ heldByOther: held, site, port: 4310 }), held ? other : LOOP_NOT_YET, `${site}, ${why}`)
  }
  assert.equal(LOOP_NOT_YET, 'This board does not run its loops yet: try again in a moment.')
  // Without a port (no lock file to read) the other's words name none.
  assert.equal(loopNoWhy({ heldByOther: true, site: 'write' }), 'Another board process of this project runs the loops: do this on its page.')
  assert.equal(loopNoWhy({ heldByOther: true, site: 'chat-logs' }), 'Another board process of this project keeps the chat logs: try again in a moment.')
})

test('B1864: recheck ends the gate\'s held answer: the next call asks the owner again', async () => {
  let asks = 0
  const gate = loopGate({ owner: async () => { asks += 1; return true }, now: () => 0, holdMs: 1000 })
  assert.equal(await gate(), true)
  assert.equal(await gate(), true)
  assert.equal(asks, 1, 'held for a second')
  gate.recheck()
  await gate()
  assert.equal(asks, 2)
})

test('B1864: a recheck asked during a gain (a file owed meanwhile) is not lost: that yes is not held, the next call checks again', async () => {
  let asks = 0
  let gate = null
  let oweNow = false
  gate = loopGate({
    owner: async () => { asks += 1; return true },
    now: () => 0,
    holdMs: 1000,
    isOwed: () => oweNow,
    onGained: async () => {
      // server.mjs `owe`: a file owed during the gain's read asks the gate to check again.
      gate.recheck()
    },
  })
  oweNow = true
  assert.equal(await gate(), true)
  oweNow = false
  await gate()
  assert.equal(asks, 2, 'the yes given while a recheck came in is not held')
  await gate()
  assert.equal(asks, 2, 'a yes with no recheck meanwhile is held as ever')
})

test('B1864: one order at every place: the holder\'s words first, then this board\'s owed read, then "not yet"', () => {
  const owed = "this board can't read its messages: wakes.json, EBUSY; it keeps trying"
  for (const site of ['write', 'wake', 'chat-logs', 'start', 'check']) {
    // Another process holds the loops: its words, whatever this board still owes.
    assert.equal(loopNoWhy({ heldByOther: true, owed, site, port: 4310 }), loopNoWhy({ heldByOther: true, site, port: 4310 }), site)
    assert.doesNotMatch(loopNoWhy({ heldByOther: true, owed, site, port: 4310 }), /can't read its messages/, site)
    // A no of its own while it owes a file: the owed words.
    const own = loopNoWhy({ heldByOther: false, owed, site, port: 4310 })
    assert.equal(own, site === 'start' ? `The worker board: ${owed}. It shows the page, and sends and writes nothing until it has read them.` : `${owed}: try again in a moment.`, site)
    // Nothing owed (null or empty): "not yet".
    for (const none of [null, '']) assert.equal(loopNoWhy({ heldByOther: false, owed: none, site }), LOOP_NOT_YET, site)
  }
})

test("B1862: Check now names another board process only while one holds the loop; a no of the board's own is its own", async () => {
  let answer = false
  const gate = loopGate({ owner: async () => { if (answer === 'fails') throw new Error('the lock could not be read'); return answer }, now: () => 0, holdMs: 0 })
  const loops = { failed: () => {}, succeeded: () => {}, run: async () => null }
  const supervisor = createSupervisor({ owns: gate, heldByOther: gate.heldByOther, loops, now: () => NOW, settings: {} })
  assert.equal((await supervisor.checkNow()).sweep.why, 'another board process of this project runs its checks: use its page', 'another holds the loop')
  answer = 'fails'
  assert.equal((await supervisor.checkNow()).sweep.why, LOOP_NOT_YET, 'its own lock check failed')
  // Without the gate's port (as before B1862): the other's words.
  const bare = createSupervisor({ owns: async () => false, loops, now: () => NOW, settings: {} })
  assert.equal((await bare.checkNow()).sweep.why, 'another board process of this project runs its checks: use its page')
})

test("B1721 round 2: the owed stretch keeps its first time and every file, and ends only once Main's line was made", async () => {
  const stretch = owedStretch()
  assert.equal(await stretch.end(async () => assert.fail('no stretch: nothing to tell')), false)
  stretch.note([{ file: 'outbox.jsonl', code: 'EBUSY', since: 100 }])
  // The outbox comes free, a side file is held again later (a virus scanner after the holder): one stretch, from the first time.
  stretch.note([{ file: 'rounds.json', code: 'EBUSY', since: 300 }])
  assert.equal(stretch.since(), 100)
  await assert.rejects(stretch.end(async () => { throw new Error('the state could not be read') }))
  assert.equal(stretch.open(), true, 'a line that could not be made keeps the stretch')
  const told = []
  assert.equal(await stretch.end(async span => { told.push(span) }), true)
  assert.deepEqual(told, [{ since: 100, files: [{ file: 'outbox.jsonl', code: 'EBUSY' }, { file: 'rounds.json', code: 'EBUSY' }] }])
  assert.equal(await stretch.end(async () => assert.fail('said once')), false)
})

test("B1721 round 3: the ideas read again keep this process's own one being made or not on file; the file's take the rest", async t => {
  const dir = await mkdtemp(join(tmpdir(), 'start-read-ideas-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'ideas.json')
  const idea = (id, text, versions = []) => ({ id, name: id, kind: 'unit', text, createdAt: NOW, folder: `art/ideas/${id}`, references: [], versions })
  const making = { n: 1, state: 'making', picture: null }
  const ideas = await ideasFile(file, { pictures: 'art', kept: { ideas: [idea('saved', 'old words'), idea('drawn', 'drawing')] } })
  // A picture being made here, and an idea of this process's own not on file (its save failed).
  ideas.all().find(one => one.id === 'drawn').versions.push(making)
  ideas.all().push(idea('own', 'not saved'))
  // The other board's file: newer words for "saved", the one being drawn here without its version, and one of its own.
  ideas.reread({ ideas: [idea('saved', 'new words'), idea('drawn', 'drawing'), idea('theirs', 'from the other board')] })
  const byId = new Map(ideas.all().map(one => [one.id, one]))
  assert.deepEqual([...byId.keys()].sort(), ['drawn', 'own', 'saved', 'theirs'])
  assert.equal(byId.get('saved').text, 'new words', "the file's newer idea")
  assert.equal(byId.get('drawn').versions[0]?.state, 'making', 'the one being made here stays')
  assert.equal(byId.get('own').text, 'not saved', 'one not on file stays')
})
