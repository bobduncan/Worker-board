// B1668: one failed write of the outbox never sends a chat the same word twice, and loses none. The real file store in a
// temporary folder: its outbox file is blocked by a folder in its place (every append fails at once), then free again.
// The parts of server.mjs are run from its own source. Made-up names only; no test waits in real time.

import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, mkdtemp, rename, rm, rmdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { clickLedger, oneClick, retryClick } from '../src/clicks.mjs'
import { loopRecord } from '../src/loops.mjs'
import { roundsNow } from '../src/rounds.mjs'
import { answerWords, sayStopWords } from '../src/say.mjs'
import { KEPT_HUNG_MS, KEPT_WRITE_MS, KEPT_WRITES_OPEN, fileStore } from '../src/store.mjs'
import { workApi } from '../src/work/api.mjs'
import { sendOnce } from '../src/work/deliver.mjs'
import { readyList } from '../src/work/handOut.mjs'
import { handOut, handOver } from '../src/work/handoverBoard.mjs'
import { stamp } from '../src/work/migrate.mjs'
import { readDeliveredFile, readStore, writeStore } from '../src/work/store.mjs'
import { COURIER, carryWord, dueEntry, dueOf } from '../src/wakeCarry.mjs'
import { appendLines } from '../src/write.mjs'

const MIN = 60_000
const AT = new Date(2026, 10, 30, 10, 0).getTime()
const KEEP = { messageMs: 10 * MIN, answerMs: 48 * 60 * MIN, pause: null }
const SERVER = readFileSync(new URL('../server.mjs', import.meta.url), 'utf8')
const AsyncFunction = (async () => {}).constructor

/**
 * A store on a folder of its own; `block` makes every write of its outbox fail, `free` ends that, `restart` is a new board on it.
 * `hang(n)`: its next n writes stay under way, each in `hung`: `put` puts its lines in the file, `end` ends it. `pass(ms)` moves its
 * clock, which is made up. `slow(ms)`: each write lands after that long on this clock. `fail(n)`: its next n writes fail.
 */
async function outboxOf(t) {
  const dir = await mkdtemp(join(tmpdir(), 'failed-write-'))
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))
  const file = join(dir, 'outbox.jsonl')
  let n = 0
  let hangs = 0
  let fails = 0
  let slowMs = 0
  const timers = new Set()
  const options = {
    append: (path, text) => {
      one.writes += 1
      if (fails > 0) {
        fails -= 1
        return Promise.reject(new Error('made to fail'))
      }
      if (slowMs > 0) return new Promise((done, fail) => { options.time.after(slowMs, () => { one.landing = appendLines(path, text).then(done, fail) }) })
      if (hangs === 0) return appendLines(path, text)
      hangs -= 1
      return new Promise((done, fail) => { one.hung.push({ text, put: () => appendLines(path, text), end: done, fail: () => fail(new Error('made to fail')) }) })
    },
    reading: read => (one.readOutbox === null ? read() : one.readOutbox(read)),
    time: {
      now: () => one.now,
      after: (ms, run) => {
        const timer = { at: one.now + ms, run }
        timers.add(timer)
        return () => timers.delete(timer)
      },
    },
  }
  const one = {
    dir,
    now: AT,
    writes: 0,
    hung: [],
    hang: (count = 1) => { hangs = count },
    fail: (count = 1) => { fails = count },
    slow: ms => { slowMs = ms },
    landing: null,
    readOutbox: null,
    pass: ms => {
      one.now += ms
      for (const timer of [...timers].filter(each => each.at <= one.now)) {
        timers.delete(timer)
        timer.run()
      }
    },
    timers: () => timers.size,
    store: null,
    newId: () => `w${(n += 1)}`,
    block: async () => {
      if (existsSync(file)) await rename(file, `${file}.aside`)
      await mkdir(file)
    },
    free: async () => {
      await rmdir(file)
      if (existsSync(`${file}.aside`)) await rename(`${file}.aside`, file)
    },
    restart: async () => { one.store = await fileStore(dir, AT, options) },
    /** What the chat gets at its next take, as texts. */
    take: async (to = 'Digger', now = AT + MIN) => (await one.store.take(to, now, KEEP)).map(word => word.text),
  }
  await one.restart()
  one.word = (text, more = {}) => ({ id: one.newId(), at: AT, to: 'Digger', text, state: 'waiting', ...more })
  /** No word waits any more, now nor after a restart. */
  one.nothingLeft = async (to = 'Digger') => {
    assert.deepEqual(await one.take(to), [], 'nothing more now')
    await one.restart()
    assert.deepEqual(await one.take(to), [], 'nothing more after a restart')
  }
  return one
}

/** The part of server.mjs from `from` up to `to`. */
function partOf(from, to) {
  const start = SERVER.indexOf(from)
  const end = SERVER.indexOf(to, start)
  assert.ok(start >= 0 && end > start, `server.mjs holds: ${from}`)
  return SERVER.slice(start, end)
}

test('B1726: keptCount and keptTo say the kept words that are not on file, until they are', async t => {
  const one = await outboxOf(t)
  assert.equal(one.store.keptCount(), 0)
  await one.block()
  await one.store.sayKept([one.word('kept')])
  assert.deepEqual([one.store.keptCount(), one.store.keptTo()], [1, [one.word('kept').to]])
  await one.free()
  assert.equal(await one.store.writeKept(), 1)
  assert.deepEqual([one.store.keptCount(), one.store.keptTo()], [0, []])
})

test('say and sayAll: a failed write leaves none of its words, and the words sent again arrive once', async t => {
  const one = await outboxOf(t)
  await one.store.say(one.word('before'))
  await one.block()
  await assert.rejects(one.store.say(one.word('single')))
  await assert.rejects(one.store.sayAll([one.word('first'), one.word('second')]))
  assert.deepEqual(one.store.outbox().map(word => word.text), ['before'])
  await one.free()
  await one.store.say(one.word('single'))
  await one.store.sayAll([one.word('first'), one.word('second')])
  assert.deepEqual(await one.take(), ['before', 'single', 'first', 'second'])
  await one.nothingLeft()
})

test('sendOnce: a failed write leaves neither the word nor its key; the next send is the only one', async t => {
  const one = await outboxOf(t)
  const dir = join(one.dir, 'work')
  await writeStore(dir, { items: new Map(), activities: [] }, undefined, { now: AT })
  const send = now => sendOnce({ dir, key: 'B5 Digger', words: { to: 'Digger', text: 'work: B5' }, outbox: one.store, state: {}, now, newId: one.newId, keep: KEEP })
  await one.block()
  assert.equal(await send(AT), null)
  assert.deepEqual((await readDeliveredFile(dir)).record.keys, [])
  await one.free()
  assert.notEqual(await send(AT + 1000), null)
  assert.equal(await send(AT + 2000), null)
  assert.deepEqual((await readDeliveredFile(dir)).record.keys, ['B5 Digger'])
  assert.deepEqual(await one.take(), ['work: B5'])
  await one.nothingLeft()
})

test('a click whose word could not be written says not sent, and its Retry sends the only word', async t => {
  const one = await outboxOf(t)
  const ledger = clickLedger()
  const say = async body => {
    const message = one.word(body.text)
    await one.store.say(message)
    return { ok: true, message }
  }
  await one.block()
  const first = await oneClick({ ledger, click: 'click-0001', via: 'brainstorm-answer', key: 'path', route: '/api/brainstorm', now: () => AT, write: async () => ({ ok: true, result: {} }), sayBody: () => ({ text: 'my answer' }), say })
  assert.equal(typeof first.result.notSent, 'string')
  await one.free()
  assert.deepEqual(await one.take(), [], 'the word that was not sent is not on its way')
  const again = await retryClick({ ledger, click: 'click-0001', now: () => AT + MIN, say })
  assert.equal(typeof again.result.said, 'string')
  assert.deepEqual(await one.take(), ['my answer'])
  await one.nothingLeft()
})

test('a round whose word could not be written is due again at the next look, and its record comes after the word', async t => {
  const one = await outboxOf(t)
  const body = partOf('      if (bridgeKey !== null && (state.advisor ?? null) !== null && state.advisor.roundRuns !== true) {', '      // B285: steps are refined before they go into a queue.')
  const written = []
  const look = new AsyncFunction('box', `const { bridgeKey, state, clock, config, store, readState, writeAtomic, roundsNow, roundText, randomBytes, HERE, ROUNDS_FILE } = box
    let roundsKept = box.roundsKept
${body}
    box.roundsKept = roundsKept`)
  const box = {
    bridgeKey: 'key', state: { advisor: { name: 'Digger' } }, clock: () => AT, config: { morningRound: '09:00', weeklyRound: false, morningSkipPercent: 80 },
    store: one.store, readState: { reset: () => {} }, writeAtomic: async () => { written.push(one.store.outbox().length) }, roundsNow, roundText: () => 'the morning round',
    randomBytes: () => one.newId(), HERE: '', ROUNDS_FILE: 'rounds.json', roundsKept: { morning: AT - 24 * 60 * MIN, weekly: AT, nextWeekly: null },
  }
  await one.block()
  await assert.rejects(look(box))
  assert.deepEqual(written, [])
  await one.free()
  await look(box)
  await look(box)
  assert.deepEqual(written, [1])
  assert.deepEqual(await one.take(), ['the morning round'])
  await one.nothingLeft()
})

test('a word that failed goes again once (retryFailed, revive), also when the write of its new word failed first', async t => {
  for (const way of ['retryFailed', 'revive']) {
    const one = await outboxOf(t)
    const word = one.word('resume', { state: 'failed', failedAt: AT, tries: way === 'revive' ? 3 : 1, failedSession: 'old' })
    await one.store.say(word)
    const again = () => way === 'retryFailed'
      ? one.store.retryFailed(AT + 2 * MIN, KEEP, { newId: one.newId })
      : one.store.revive(new Map([['Digger', 'new']]), AT + 2 * MIN, KEEP, { newId: one.newId })
    await one.block()
    await assert.rejects(again(), way)
    assert.deepEqual(one.store.outbox().map(message => [message.id, message.retriedAs]), [[word.id, undefined]], way)
    await one.free()
    assert.deepEqual(await one.take(), [], `${way}: no new word yet`)
    assert.equal((await again()).length, 1, way)
    assert.deepEqual(await again(), [], way)
    assert.deepEqual(await one.take('Digger', AT + 3 * MIN), ['resume'], way)
    await one.restart()
    assert.deepEqual(await again(), [], `${way}: after a restart`)
    assert.deepEqual(await one.take('Digger', AT + 3 * MIN), [], way)
  }
})

test('settle: a stopped chat\'s word goes again once, though the mod reports only once and that write failed', async t => {
  const one = await outboxOf(t)
  await one.store.say(one.word('resume'))
  const [{ id }] = await one.store.take('Digger', AT, KEEP)
  const report = () => one.store.settle('Digger', { failed: [id], why: { [id]: 'the session was stopped' }, session: 'old' }, AT + 1000, { newId: one.newId })
  await one.block()
  await assert.rejects(report())
  assert.deepEqual(one.store.outbox().map(word => word.state), ['stopped', 'waiting'])
  assert.deepEqual(await one.take(), [], 'not before it is on file')
  await one.free()
  assert.equal(await one.store.writeKept(), 1)
  assert.deepEqual(await one.take(), ['resume'])
  assert.equal(await report(), 0)
  await one.restart()
  assert.deepEqual(one.store.outbox().map(word => word.state), ['stopped', 'taken'], 'the word it stands for is stopped on file too')
  assert.equal(await report(), 0, 'reported again after a restart, it makes no second one')
  await one.nothingLeft()
})

test('settle: when its write works, the new word can be taken at once', async t => {
  const one = await outboxOf(t)
  await one.store.say(one.word('resume'))
  const [{ id }] = await one.store.take('Digger', AT, KEEP)
  await one.store.settle('Digger', { failed: [id], why: { [id]: 'the session was stopped' } }, AT + 1000, { newId: one.newId })
  assert.equal(await one.store.writeKept(), 0)
  assert.deepEqual(await one.take(), ['resume'])
  await one.nothingLeft()
})

test('a chat\'s take and a hand\'s claim get a word only once it is on file', async t => {
  for (const fails of [false, true]) {
    for (const way of ['take', 'takeHands']) {
      const one = await outboxOf(t)
      const claim = async () => (way === 'take' ? await one.store.take('Digger', AT, KEEP) : await one.store.takeHands('Lead', AT, KEEP, () => true)).map(word => word.text)
      if (fails) await one.block()
      const saying = one.store.say(one.word('start')).then(() => true, () => false)
      // Both look at the outbox at once, while the word is being written.
      const during = claim()
      assert.equal(one.store.outbox().length, 1, 'it is in the outbox during its write')
      assert.equal(await saying, !fails)
      assert.deepEqual(await during, [], `${way} during a write that ${fails ? 'fails' : 'works'}`)
      if (fails) {
        await one.free()
        assert.deepEqual(await claim(), [])
        await one.store.say(one.word('start'))
      }
      assert.deepEqual(await claim(), ['start'])
      assert.deepEqual(await claim(), [])
      await one.restart()
      assert.deepEqual(await claim(), [])
    }
  }
})

test('a task stop word is told to its worker only once it is on file', async t => {
  const one = await outboxOf(t)
  const line = partOf('      const stopping = store.outbox().findLast(', '\n      const stop =')
  const stoppingNow = new Function('store', 'checked', 'isTaskStopWord', `${line}\n return stopping`)
  const shown = () => stoppingNow(one.store, { chat: 'Digger' }, word => word.command === 'stop')
  const word = one.word('stop', { command: 'stop', about: 'Digger' })
  const saying = one.store.say(word)
  assert.equal(shown(), undefined)
  assert.equal(await one.store.tell(word.id, AT), false)
  await saying
  assert.equal(shown()?.id, word.id)
  assert.equal(await one.store.tell(word.id, AT), true)
})

test('two looks side by side say the stop word once (B812); a failed write of one look leaves it to the next', async t => {
  const one = await outboxOf(t)
  const lane = { name: 'Digger', isMain: false, isLeftover: false, state: 'working', isRunning: true, storeSteps: [{ id: 'B5', state: 'in progress' }] }
  const state = { restart: { main: 'Lead' }, pause: { state: 'running', since: AT - 60 * MIN }, limits: { week: { level: 'full', used: 98, stopAt: 98, resetsAt: AT + 600 * MIN } }, chats: [lane] }
  const looks = () => Promise.allSettled([AT, AT + 3].map(at => sayStopWords(state, one.store, () => one.store.outbox(), at, one.newId)))
  await one.block()
  assert.deepEqual((await looks()).map(done => done.status), ['rejected', 'fulfilled'], 'the second sees the word of the first')
  assert.deepEqual(one.store.outbox(), [])
  await one.free()
  assert.deepEqual((await looks()).map(done => done.value.length), [1, 0])
  assert.equal((await one.take('Digger', AT + MIN)).length, 1)
  assert.deepEqual((await looks()).map(done => done.value.length), [0, 0])
  await one.nothingLeft()
})

/** server.mjs's own sendWakes and toPartner on `store`. */
function sendersOf(one) {
  const wakes = partOf('  const sendWakes = async done =>', '  /** What the API goes by')
  const partner = partOf('  const toPartner = async (words, result, state) => {', '  /**\n   * B775:')
  const make = new Function('box', `const { store, readState, shownChats, isShowOnly, workWords, answerWords, randomBytes, clock } = box
${wakes}
${partner}
  return { sendWakes, toPartner }`)
  const readState = Object.assign(async () => ({}), { reset: () => {} })
  return make({
    store: { ...one.store }, readState, shownChats: () => [{ name: 'Digger' }], isShowOnly: false, workWords: (to, id, text) => ({ to, text }),
    answerWords, randomBytes: () => one.newId(), clock: () => AT,
  })
}

test('an answer\'s word and a word to the partner: three failed writes, then one that works, give one word each', async t => {
  const one = await outboxOf(t)
  const loops = loopRecord({ now: () => AT })
  const look = () => loops.run('kept-words', () => one.store.writeKept())
  const { sendWakes, toPartner } = sendersOf(one)
  await one.block()
  // The first failed write is the sender's own; the next two are looks.
  assert.equal(await sendWakes({ ok: true, result: { wake: { to: 'Digger', id: 'Q5', line: 'Q5 is answered' } } }), true)
  assert.equal((await toPartner({ to: 'Digger', text: 'the person moved on' }, {}, {})).ok, true)
  for (let n = 0; n < 2; n += 1) {
    await look()
    assert.deepEqual(one.store.outbox().map(word => [word.text, word.state]), [['Q5 is answered', 'waiting'], ['the person moved on', 'waiting']])
    assert.deepEqual(await one.take(), [])
    assert.deepEqual(await one.store.takeHands('Lead', AT, KEEP, () => true), [])
  }
  assert.deepEqual(loops.failing().map(loop => loop.name), ['kept-words'], 'the failure shows')
  await one.free()
  await look()
  assert.deepEqual(loops.failing(), [])
  assert.deepEqual(await one.take(), ['Q5 is answered', 'the person moved on'])
  await look()
  await one.nothingLeft()
})

test('the board\'s look writes the kept words, before anything in it can fail', () => {
  const look = partOf("const look = () => isClosing ? Promise.resolve() : loops.single('look'", 'await tick(store, state, clock())')
  assert.ok(look.indexOf('await store.reload?.()') < look.indexOf("await loops.run('kept-words', () => store.writeKept())"), 'only where the loops run')
  assert.ok(look.indexOf("await loops.run('kept-words', () => store.writeKept())") < look.indexOf('const state = await readState()'))
})

test('every sender that never sends again keeps its word', () => {
  const settle = partOf('const settle = (message, state) => settleByBoard(', 'newId:')
  assert.match(settle, /say: sent => store\.sayKept\(\[sent\]\)/)
  for (const [from, to] of [
    ['const focusNow = async body => {', 'const partnerMode = async'], ['const partnerMode = async', 'const partnerModeNow = async'],
    ['const recommendYesNow = async', 'const rethinking = new Set()'], ['const toPartner = async', 'const obsoleteStart = async'],
    ['const wakeAgainNow = async', 'const sendWakes = async'], ['const sendWakesWith = async', '/** What the API goes by'],
    ['const carrying = refused ?? carryingNow(now)', 'const wakesChats ='],
  ]) {
    const part = partOf(from, to)
    assert.match(part, /store\.sayKept\(/, from)
    assert.doesNotMatch(part, /store\.say(All)?\(/, from)
  }
  // The board's own calls of the page's say that go once: both resumes, Autopilot's refine and the leave's remove word (B1619).
  assert.match(SERVER, /say: sayNow = async \(body, \{ isOnce = false, clickOf = null \} = \{\}\) => \{/)
  assert.match(SERVER, /await \(isOnce \? store\.sayKept\(\[message\]\) : store\.say\(message\)\)/)
  assert.equal(SERVER.split('{ isOnce: true })').length - 1, 4)
  assert.match(SERVER, /const answer = await say\(parsed\)\n/, 'the page cannot ask for it')
})

test('a kept word closed before it is written is never handed out, also after a restart', async t => {
  for (const isFileFree of [false, true]) {
    const one = await outboxOf(t)
    const word = one.word('a question')
    await one.block()
    await one.store.sayKept([word])
    // Closed while every write still fails, or once writes work again but before the next look.
    if (isFileFree) {
      await one.free()
      assert.equal(await one.store.close(word.id, 'dropped', 'its step moved on', AT + 1000), true)
    } else {
      await assert.rejects(one.store.close(word.id, 'dropped', 'its step moved on', AT + 1000))
      await one.free()
    }
    assert.equal(await one.store.writeKept(), 1)
    assert.deepEqual(await one.take(), [])
    await one.restart()
    assert.deepEqual(one.store.outbox().map(message => [message.state, message.why]), [['dropped', 'its step moved on']])
    assert.deepEqual(await one.take(), [])
  }
})

test('a kept word closed during its write is written once more, as it is then', async t => {
  const one = await outboxOf(t)
  const word = one.word('a question')
  await one.block()
  await one.store.sayKept([word])
  await one.free()
  const writing = one.store.writeKept()
  // One turn of the microtasks: the write has begun with the word as it was.
  await Promise.resolve()
  Object.assign(word, { state: 'dropped', why: 'its step moved on' })
  assert.equal(await writing, 0, 'it stays kept')
  assert.equal(await one.store.writeKept(), 1)
  await one.restart()
  assert.deepEqual(one.store.outbox().map(message => message.state), ['dropped'])
})

test('a kept word outlives a reload of the files; a restart before it is written loses it, as today', async t => {
  const one = await outboxOf(t)
  await one.store.say(one.word('on file'))
  await one.block()
  await one.store.sayKept([one.word('kept')])
  await one.free()
  await one.store.reload()
  assert.deepEqual(one.store.outbox().map(word => word.text), ['on file', 'kept'])
  assert.deepEqual(await one.take(), ['on file'])
  const other = await fileStore(one.dir, AT)
  assert.deepEqual(other.outbox().map(word => word.text), ['on file'])
  assert.equal(await one.store.writeKept(), 1)
  await one.store.reload()
  assert.deepEqual(one.store.outbox().map(word => word.text), ['on file', 'kept'], 'once, from the file')
  assert.deepEqual(await one.take(), ['kept'])
  await one.nothingLeft()
})

const item = (head, history, more) => ({ head: new Map(Object.entries(head)), sections: new Map(Object.entries({ ...more, History: history })), problem: null })

test('a hand-over with its set word: the task is given once, and both words arrive once though their write failed', async t => {
  const one = await outboxOf(t)
  const dir = join(one.dir, 'work')
  const id = 'B13'
  await writeStore(dir, {
    items: new Map([[id, item({ Id: id, Kind: 'step', Title: 'Rake', State: 'refined', Activity: 'Garden', Since: stamp(AT - 60 * MIN), Refined: 'ready', }, [`- ${stamp(AT - 60 * MIN)} Partner: made`], { Model: ['opus: the core'], Effort: ['high: the core'] })]]),
    activities: [{ name: 'Garden', isFocus: false, steps: [id], notes: [], loose: [] }],
  }, undefined, { now: AT - 60 * MIN })
  const roles = { Lead: 'main', Digger: 'worker' }
  const apply = now => body => workApi(body, { dir, now, prefix: '', roleOf: chat => roles[chat] ?? null, chats: Object.keys(roles), overlapsOfStore: true, as: 'server' })
  const lane = { name: 'Digger', isMain: false, isLeftover: false, isRunning: true, state: 'free', mod: '0.27.0', model: 'claude-sonnet-5-5', effort: 'medium', appSession: 'local_digger', report: { state: 'idle', since: AT - MIN, background: false, at: AT } }
  const decide = async now => handOver({
    lane, state: { chats: [lane], chatPrefix: '', readyList: { ready: readyList((await readStore(dir)).items, { now, beyondFocus: true }).ready }, limits: {}, gaps: [], restart: { main: 'Lead' } },
    dir, outbox: one.store, apply: apply(now), config: { handover: 'sequence', models: { sonnet: 'claude-sonnet-5-5', opus: 'claude-opus-5-5' } }, now, newId: one.newId, event: { kind: 'pass' },
  })
  await one.block()
  const first = await decide(AT).catch(error => ({ error }))
  assert.equal((await readStore(dir)).items.get(id).head.get('State'), 'queued')
  assert.equal(first.error, undefined)
  assert.equal(await handOut(one.store, 'Digger', AT, KEEP), null)
  assert.deepEqual(await one.take('Lead'), [], 'no set word before it is on file')
  await one.free()
  await decide(AT + 10_000)
  await one.store.writeKept()
  await decide(AT + 20_000)
  const set = await one.store.take('Lead', AT + 20_000, KEEP)
  assert.deepEqual(set.map(word => [word.command, word.about]), [['worker-effort', 'Digger']])
  await one.store.settle('Lead', { typed: [set[0].id] }, AT + 25_000)
  await one.store.update(set[0].id, { state: 'delivered', deliveredAt: AT + 25_000 })
  assert.equal((await handOut(one.store, 'Digger', AT + 30_000, KEEP))?.step, id)
  assert.equal(await handOut(one.store, 'Digger', AT + 30_000, KEEP), null)
  assert.equal(one.store.outbox().length, 2)
  await one.nothingLeft('Lead')
  assert.equal(await handOut(one.store, 'Digger', AT + 30_000, KEEP), null)
})

/** Every promise that can go on without a write or the clock has gone on. */
const settled = () => new Promise(done => { setImmediate(done) })

test('a kept write that never ends: nobody waits for it past 5 s, and after 60 s every kept word gets written', async t => {
  const one = await outboxOf(t)
  const loops = loopRecord({ now: () => AT })
  const look = () => loops.run('kept-words', () => one.store.writeKept())
  const isStuck = () => assert.deepEqual(loops.failing().map(loop => [loop.name, loop.error]), [['kept-words', 'still writing since 10:00']])
  one.hang()
  const first = one.store.sayKept([one.word('first')])
  await settled()
  // A look beside it, two seconds later: it starts no write of its own.
  one.pass(2000)
  const looking = look()
  await settled()
  one.pass(KEPT_WRITE_MS - 2000)
  await Promise.all([first, looking])
  isStuck()
  // Another sender waits for the write after it, 5 s at most; a look that comes now does not wait at all.
  const second = one.store.sayKept([one.word('second')])
  await look()
  isStuck()
  one.pass(KEPT_WRITE_MS)
  await second
  assert.equal(one.writes, 1, 'no write beside one that does not hang yet')
  assert.deepEqual(await one.take(), [])
  one.pass(KEPT_HUNG_MS - 2 * KEPT_WRITE_MS)
  // The write for the second starts now, with both words; a look joins it.
  await settled()
  await look()
  assert.deepEqual([one.writes, one.hung.length, loops.failing()], [2, 1, []])
  assert.deepEqual(await one.take(), ['first', 'second'])
  await one.store.sayKept([one.word('third')])
  assert.deepEqual(await one.take(), ['third'])
  assert.equal(one.timers(), 0)
  await one.nothingLeft()
})

test('a look whose own kept write never ends goes on at the limit, and so do the next ones, until one writes the words', async t => {
  const one = await outboxOf(t)
  await one.block()
  await one.store.sayKept([one.word('kept')])
  await one.free()
  one.hang()
  const failed = assert.rejects(one.store.writeKept(), /^Error: still writing since 10:00$/)
  await settled()
  one.pass(KEPT_WRITE_MS)
  await failed
  const { writes } = one
  one.pass(KEPT_HUNG_MS - KEPT_WRITE_MS - 1)
  await assert.rejects(one.store.writeKept(), /^Error: still writing since 10:00$/)
  assert.equal(one.writes, writes)
  one.pass(1)
  assert.equal(await one.store.writeKept(), 1)
  assert.equal(one.writes, writes + 1)
  assert.deepEqual(await one.take(), ['kept'])
  await one.nothingLeft()
})

test('a sender waits its own limit at most, also for the write after the one that runs', async t => {
  const one = await outboxOf(t)
  one.hang(2)
  const first = one.store.sayKept([one.word('first')])
  one.pass(3000)
  let isBack = false
  const second = one.store.sayKept([one.word('second')]).then(() => { isBack = true })
  await one.hung[0].put()
  one.hung[0].end()
  await first
  await settled()
  one.pass(KEPT_WRITE_MS - 1)
  await settled()
  assert.deepEqual([one.hung.length, isBack], [2, false], 'it waits for the second write')
  one.pass(1)
  await second
  assert.deepEqual(await one.take(), ['first'])
})

test('kept writes that work but are slow (6 s, 20 s): takeable after the first, one write, nothing said twice', async t => {
  for (const ms of [6000, 20_000]) {
    const one = await outboxOf(t)
    const loops = loopRecord({ now: () => AT })
    const look = () => loops.run('kept-words', () => one.store.writeKept())
    one.slow(ms)
    const said = one.store.sayKept([one.word('slow')])
    one.pass(KEPT_WRITE_MS)
    await said
    const looking = look()
    await settled()
    assert.deepEqual([one.writes, loops.failing().map(loop => loop.error)], [1, ['still writing since 10:00']], 'the look does not wait, nor start another')
    await looking
    assert.equal(await one.store.take('Digger', one.now, KEEP).then(words => words.length), 0)
    one.pass(ms - KEPT_WRITE_MS)
    await one.landing
    await settled()
    assert.deepEqual([one.writes, one.timers()], [1, 0], `${ms} ms`)
    // Ten more minutes of looks: not one more write.
    for (let n = 0; n < 10; n += 1) {
      one.pass(MIN)
      await look()
      await settled()
    }
    assert.deepEqual([one.writes, one.timers(), loops.failing()], [1, 0, []], `${ms} ms`)
    one.slow(0)
    assert.deepEqual(await one.take(), ['slow'])
    await one.nothingLeft()
  }
})

test('sendWakes with several wakes: a hung write holds it for one wait, and that one write has every word', async t => {
  const one = await outboxOf(t)
  const { sendWakes } = sendersOf(one)
  const texts = ['Q5', 'Q6', 'Q7'].map(id => `${id} is answered`)
  one.hang()
  let isBack = false
  const sending = sendWakes({ ok: true, result: { wakes: texts.map(line => ({ to: 'Digger', id: line.slice(0, 2), line })) } }).then(() => { isBack = true })
  await settled()
  one.pass(KEPT_WRITE_MS)
  await settled()
  assert.equal(isBack, true, 'back after one wait')
  await sending
  assert.equal(one.writes, 1)
  assert.deepEqual(one.hung[0].text.trim().split('\n').map(line => JSON.parse(line).text), texts)
  assert.deepEqual(one.store.outbox().map(word => word.text), texts)
  await one.hung[0].put()
  one.hung[0].end()
  await settled()
  assert.deepEqual(await one.take(), texts)
  await one.nothingLeft()
})

test('the calls that wait while a kept write runs share the next one', async t => {
  const one = await outboxOf(t)
  one.hang()
  const says = ['a', 'b', 'c', 'd'].map(text => one.store.sayKept([one.word(text)]))
  await settled()
  assert.equal(one.writes, 1)
  await one.hung[0].put()
  one.hung[0].end()
  await Promise.all(says)
  assert.equal(one.writes, 2)
  assert.deepEqual(await one.take(), ['a', 'b', 'c', 'd'])
  assert.equal(one.timers(), 0)
  await one.nothingLeft()
})

test('a hung kept write that ends after all never leaves its older words last on file', async t => {
  for (const how of ['end', 'fail']) {
    const one = await outboxOf(t)
    one.hang()
    const said = one.store.sayKept([one.word('late')])
    one.pass(KEPT_HUNG_MS)
    await said
    assert.equal(await one.store.writeKept(), 1)
    const [{ id }] = await one.store.take('Digger', AT, KEEP)
    await one.store.settle('Digger', { typed: [id] }, AT + 1000)
    // Its lines land now: the word as it was, waiting.
    await one.hung[0].put()
    one.hung[0][how]()
    await settled()
    // The write it started (a look that comes meanwhile joins it).
    await one.store.writeKept()
    assert.deepEqual(one.store.outbox().map(word => word.state), ['delivered'], how)
    await one.restart()
    assert.deepEqual(one.store.outbox().map(word => word.state), ['delivered'], how)
    await one.nothingLeft()
  }
})

test('a hung kept write that ends while a newer one runs: the newer one does not count for its words', async t => {
  const one = await outboxOf(t)
  const word = one.word('late')
  one.hang()
  const said = one.store.sayKept([word])
  one.pass(KEPT_HUNG_MS)
  await said
  assert.equal(await one.store.close(word.id, 'dropped', 'its step moved on', AT), true)
  one.hang()
  const newer = one.store.writeKept()
  // The newer lines land first, then the older ones; the older write ends first.
  await one.hung[1].put()
  await one.hung[0].put()
  one.hung[0].end()
  await settled()
  one.hung[1].end()
  assert.equal(await newer, 0)
  await settled()
  await one.store.writeKept()
  await one.restart()
  assert.deepEqual(one.store.outbox().map(each => each.state), ['dropped'])
  assert.deepEqual(await one.take(), [])
})

test('no more kept writes than KEPT_WRITES_OPEN hang at a time; once one ends, the words are written', async t => {
  const one = await outboxOf(t)
  one.hang(KEPT_WRITES_OPEN)
  for (let n = 0; n < KEPT_WRITES_OPEN; n += 1) {
    const said = one.store.sayKept([one.word(`word ${n}`)])
    await settled()
    one.pass(KEPT_HUNG_MS)
    await said
  }
  assert.equal(one.writes, KEPT_WRITES_OPEN)
  await assert.rejects(one.store.writeKept(), /still writing since 10:00/)
  await one.store.sayKept([one.word('one more')])
  assert.equal(one.writes, KEPT_WRITES_OPEN, 'no other is started')
  one.hung[0].fail()
  await settled()
  await one.store.writeKept()
  assert.deepEqual(await one.take(), ['word 0', 'word 1', 'one more'])
  await one.nothingLeft()
})

test('settle: a look beside its write does not write the new word too', async t => {
  const one = await outboxOf(t)
  await one.store.say(one.word('resume'))
  const [{ id }] = await one.store.take('Digger', AT, KEEP)
  one.hang()
  const settling = one.store.settle('Digger', { failed: [id], why: { [id]: 'the session was stopped' } }, AT + 1000, { newId: one.newId })
  const before = one.writes
  assert.equal(await one.store.writeKept(), 0)
  assert.equal(one.writes, before)
  await one.hung[0].put()
  one.hung[0].end()
  assert.equal(await settling, 1)
  const [copy] = await one.store.take('Digger', AT + MIN, KEEP)
  await one.store.settle('Digger', { typed: [copy.id] }, AT + MIN)
  await one.restart()
  assert.deepEqual(one.store.outbox().map(word => word.state), ['stopped', 'delivered'])
  await one.nothingLeft()
})

test('settle: a new word that is closed during its write is written once more, as it is then', async t => {
  const one = await outboxOf(t)
  await one.store.say(one.word('resume'))
  const [{ id }] = await one.store.take('Digger', AT, KEEP)
  one.hang()
  const settling = one.store.settle('Digger', { failed: [id], why: { [id]: 'the session was stopped' } }, AT + 1000, { newId: one.newId })
  const copy = one.store.outbox().at(-1)
  // The close's own line lands before the new word's.
  await one.store.close(copy.id, 'dropped', 'its step moved on', AT + 1000)
  await one.hung[0].put()
  one.hung[0].end()
  await settling
  assert.equal(await one.store.writeKept(), 1)
  await one.restart()
  assert.deepEqual(one.store.outbox().map(word => word.state), ['stopped', 'dropped'])
})

test('a reload keeps the word that a kept new word stands for: a second report makes no other', async t => {
  const one = await outboxOf(t)
  await one.store.say(one.word('resume'))
  const [{ id }] = await one.store.take('Digger', AT, KEEP)
  const report = () => one.store.settle('Digger', { failed: [id], why: { [id]: 'the session was stopped' } }, AT + 1000, { newId: one.newId })
  await one.block()
  await assert.rejects(report())
  await one.free()
  await one.store.reload()
  assert.deepEqual(one.store.outbox().map(word => word.state).sort(), ['stopped', 'waiting'])
  assert.equal(await report(), 0)
  assert.equal(await one.store.writeKept(), 1)
  assert.equal(await report(), 0)
  assert.deepEqual(await one.take(), ['resume'])
  await one.nothingLeft()
})

test('a reload during the write of a failed word\'s new one: it goes again once', async t => {
  const one = await outboxOf(t)
  await one.store.say(one.word('resume', { state: 'failed', failedAt: AT, tries: 1 }))
  const again = () => one.store.retryFailed(AT + 2 * MIN, KEEP, { newId: one.newId })
  one.hang()
  const going = again()
  await one.store.reload()
  assert.deepEqual(await again(), [])
  await one.hung[0].put()
  one.hung[0].end()
  assert.equal((await going).length, 1)
  assert.deepEqual(await again(), [])
  assert.deepEqual(await one.take('Digger', AT + 3 * MIN), ['resume'])
  await one.restart()
  assert.deepEqual(await one.take('Digger', AT + 3 * MIN), [])
})

/** A word whose kept write hung, that a newer write put on file, and that its chat took and typed. Its old write is `hung[0]`. */
async function deliveredBesideHung(one) {
  one.hang()
  const said = one.store.sayKept([one.word('late')])
  one.pass(KEPT_HUNG_MS)
  await said
  assert.equal(await one.store.writeKept(), 1)
  const [{ id }] = await one.store.take('Digger', AT, KEEP)
  await one.store.settle('Digger', { typed: [id] }, AT + 1000)
}

/** The word of `deliveredBesideHung` stays delivered, here and on file. */
async function staysDelivered(one) {
  await settled()
  await one.store.writeKept()
  assert.deepEqual(one.store.outbox().map(word => word.state), ['delivered'])
  assert.deepEqual(await one.take(), [])
  await one.restart()
  assert.deepEqual(one.store.outbox().map(word => word.state), ['delivered'])
  await one.nothingLeft()
}

test('a reload after a hung write\'s old line landed, before that write ends: the word does not go twice', async t => {
  const one = await outboxOf(t)
  await deliveredBesideHung(one)
  await one.hung[0].put()
  await one.store.reload()
  assert.deepEqual(one.store.outbox().map(word => word.state), ['delivered'])
  assert.deepEqual(await one.take(), [])
  one.hung[0].end()
  await staysDelivered(one)
})

test('a hung write that ends while a reload reads the outbox: the word does not go twice', async t => {
  // Before the reload frees the word again (its new write hangs), and after (that write ended within the read).
  for (const isWrittenWithin of [false, true]) {
    const one = await outboxOf(t)
    await deliveredBesideHung(one)
    await one.hung[0].put()
    let onRead = null
    one.readOutbox = async read => {
      const text = await read()
      await onRead()
      return text
    }
    onRead = async () => {
      if (!isWrittenWithin) one.hang()
      one.hung[0].end()
      await settled()
      if (isWrittenWithin) await one.store.writeKept()
    }
    await one.store.reload()
    one.readOutbox = null
    assert.deepEqual(one.store.outbox().map(word => word.state), ['delivered'], `within: ${isWrittenWithin}`)
    if (!isWrittenWithin) {
      await one.hung[1].put()
      one.hung[1].end()
    }
    await staysDelivered(one)
  }
})

test('a hung write that ends while a reload reads the outbox, its word still waiting: a close after the reload is the last on file', async t => {
  const one = await outboxOf(t)
  const word = one.word('late')
  one.hang()
  const said = one.store.sayKept([word])
  one.pass(KEPT_HUNG_MS)
  await said
  assert.equal(await one.store.writeKept(), 1)
  await one.hung[0].put()
  one.readOutbox = async read => {
    const text = await read()
    // The word's new write is under way as the reload goes on.
    one.hang()
    one.hung[0].end()
    await settled()
    return text
  }
  await one.store.reload()
  one.readOutbox = null
  assert.equal(await one.store.close(word.id, 'dropped', 'its step moved on', AT), true)
  await one.hung[1].put()
  one.hung[1].end()
  await settled()
  await one.store.writeKept()
  await one.restart()
  assert.deepEqual(one.store.outbox().map(each => each.state), ['dropped'])
  assert.deepEqual(await one.take(), [])
})

test('a kept word that is written while a reload reads the outbox stays', async t => {
  const one = await outboxOf(t)
  one.fail()
  await one.store.sayKept([one.word('kept')])
  one.readOutbox = async read => {
    const text = await read()
    assert.equal(await one.store.writeKept(), 1)
    return text
  }
  await one.store.reload()
  one.readOutbox = null
  assert.deepEqual(one.store.outbox().map(word => word.text), ['kept'])
  assert.deepEqual(await one.take(), ['kept'])
  await one.nothingLeft()
})

test('a reload still shows what another process wrote of a hung write\'s word', async t => {
  const one = await outboxOf(t)
  one.hang()
  const said = one.store.sayKept([one.word('late')])
  one.pass(KEPT_HUNG_MS)
  await said
  assert.equal(await one.store.writeKept(), 1)
  const other = await fileStore(one.dir, AT)
  assert.equal((await other.take('Digger', AT, KEEP)).length, 1)
  await one.store.reload()
  assert.deepEqual(one.store.outbox().map(word => word.state), ['taken'])
})

for (const how of ['its write fails', 'every write fails', 'its write is under way']) {
  test(`the wake courier gets a carry word only once it is on file, then once; before that its attempt is untouched: ${how}`, async t => {
    const from = 'wakesDue: counted('
    const body = partOf(from, '    }),\n    // F17: the courier sent these').slice(from.length)
    const one = await outboxOf(t)
    const word = carryWord({ id: 'carry', at: AT, need: { chat: 'Digger', spell: AT, appSession: 'local_digger', text: 'words wait' }, carrier: null })
    const attempt = { verdict: null, sentAt: null }
    const untouched = { ...attempt }
    const isUnderWay = how === 'its write is under way'
    let said = null
    const box = {
      isShowOnly: false, bridgeKey: 'key', clock: () => AT, wakes: {}, wakesChanged: () => {}, readState: async () => ({}), isHolding: () => false, isClosing: false,
      handsNow: () => ({ quiet: true }), ownsLoops: async () => true,
      // The same call makes the word, as on the board.
      carryPass: async () => {
        said ??= one.store.sayKept([word])
        if (!isUnderWay) await said
      },
      loops: { failed: (_, error) => { throw error } }, applyCarryCloses: async () => false, boardLanes: () => [{ name: 'Digger', isRunning: false }], dueOf,
      carriedAttemptOf: () => attempt, spellOf: () => AT, isWakeOnItsWay: () => false, get store() { return one.store }, COURIER,
      wakeSent: () => { attempt.sentAt = AT }, dueEntry,
    }
    const wakesDue = new Function('box', `let lastCourierAt = null
const { ${Object.keys(box).filter(name => name !== 'store').join(', ')} } = box
const store = new Proxy({}, { get: (_, name) => box.store[name] })
return ${body}    }`)(box)
    const due = async () => (await wakesDue()).result.wakes.map(wake => wake.id)
    // Only the word's own first write fails or stays under way, so the courier's mark could be written; or every write fails.
    if (isUnderWay) one.hang()
    else if (how === 'its write fails') one.fail()
    else await one.block()
    assert.deepEqual(await due(), [], 'not on file')
    assert.deepEqual([word.state, attempt], ['waiting', untouched])
    if (how === 'every write fails') await one.free()
    assert.deepEqual(await due(), [], 'still not on file, though a write would work')
    assert.deepEqual([word.state, attempt], ['waiting', untouched])
    if (isUnderWay) {
      await one.hung[0].put()
      one.hung[0].end()
      await said
    } else assert.equal(await one.store.writeKept(), 1)
    assert.deepEqual(await due(), ['carry'])
    assert.equal(attempt.sentAt, AT)
    assert.deepEqual(await due(), [])
    await one.restart()
    assert.equal(one.store.outbox()[0].state, 'taken')
    assert.deepEqual(await due(), [], 'after a restart')
  })
}
