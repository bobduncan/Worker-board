// B1705: a word of the sync check that can't be written is a failed wake, never "woken before"; its note has a key of its own, so the
// finding's later note still reaches the main chat, once. The real sync runner, repair rules, file store, sendWord and the server's own
// wake code (run from server.mjs's source); made-up chats and steps; a look every 3 minutes; no test waits in real time.

import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import * as files from 'node:fs/promises'
import { mkdir, mkdtemp, rename, rm, rmdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { workWords } from '../src/say.mjs'
import { fileStore, memoryStore } from '../src/store.mjs'
import { applySync, syncRunner } from '../src/supervisor/loop.mjs'
import { REPAIR_RULES } from '../src/supervisor/rules/repair.mjs'
import { serverWake } from './serverWake.mjs'
import { deliverWork, pullFor, sendOnce, sendWord } from '../src/work/deliver.mjs'
import { stamp } from '../src/work/migrate.mjs'
import { readDeliveredFile, writeDelivered, writeStore } from '../src/work/store.mjs'

const MIN = 60_000
const START = new Date(2026, 10, 30, 10, 0).getTime()
const KEEP = { messageMs: 600_000, answerMs: 172_800_000, pause: null }
const item = head => ({ head: new Map(Object.entries(head)), sections: new Map() })
const step = (id, state, more = {}) => item({ Id: id, Kind: 'step', Title: `Step ${id}`, State: state, Since: stamp(START - 60 * MIN), ...more })
const LEAD = { name: 'Lead', isMain: true, isLeftover: false, state: 'free', isRunning: true, session: 's-Lead' }

const WORLDS = {
  // A worker paused for the limit whose time has passed, and that never goes on by itself.
  limit: {
    items: () => new Map([['B5', step('B5', 'in progress', { Owner: 'Painter' })]]),
    state: () => ({ chats: [LEAD, { name: 'Painter', isMain: false, isLeftover: false, state: 'suspended', isRunning: true, suspended: { isBack: true, since: START - 90 * MIN, until: START - MIN } }], advisor: null, advisorHelper: null }),
    before: () => [],
  },
  // The partner's helper does not run, while a check waits and the partner is quiet about it.
  helper: {
    items: () => new Map([['B9', step('B9', 'review')]]),
    state: () => ({ chats: [LEAD], advisor: { name: 'Partner', state: 'free', isRunning: true, messages: [] }, advisorHelper: { name: 'Second', state: 'free', isRunning: false, writtenAt: START - 90 * MIN } }),
    before: () => [{ id: 'c1', command: 'result-check', about: 'B9', to: 'Partner', at: START - 12 * MIN, state: 'delivered' }],
  },
}



const refused = () => Promise.reject(Object.assign(new Error('locked'), { code: 'EACCES' }))
/** delivered.json can't be written (the outbox can). */
const locked = { ...files, open: (file, ...rest) => (String(file).includes('delivered.json') ? refused() : files.open(file, ...rest)) }

/**
 * `looks` looks of the sync runner. `lock`: looks at which delivered.json can't be written. `blocked`: looks at which data/outbox.jsonl can't be written (a folder in its place); `throws`: looks at
 * which the state can't be built for the wake; `noNote`: looks at which the note to Main can't be filed; `restarts`; `endsAt`: the chat has
 * gone on from this look; `before`: words in the outbox already.
 */
async function play({ world, lock = [], blocked = [], throws = [], noNote = [], restarts = [], endsAt = null, looks = 15, before = [], keys = [] }) {
  const w = WORLDS[world]
  const root = await mkdtemp(join(tmpdir(), 'sync-wake-'))
  const data = join(root, 'data')
  const dir = join(root, 'work')
  await writeStore(dir, { items: new Map(), activities: [] }, undefined, { now: START })
  if (keys.length > 0) await writeDelivered(dir, { keys, sent: {} })
  let clock = START
  let n = 0
  let look = 0
  let sync = { noted: [], seen: {} }
  let memory = null
  const notes = []
  const rows = []
  let store
  let runner
  const state = () => ({ chatPrefix: '', limits: {}, pause: null, today: [], ...(endsAt !== null && look >= endsAt ? { chats: [LEAD], advisor: null, advisorHelper: null } : w.state()) })
  const start = async () => {
    store = await fileStore(data, clock)
    const wake = serverWake({
      sendWord: given => sendWord(lock.includes(look) ? { ...given, fs: locked } : given), sendOnce, workWords, randomBytes: () => ({ toString: () => `w${(n += 1)}` }), workDir: dir, store,
      readState: async () => {
        if (throws.includes(look)) throw new Error('the state could not be built')
        return state()
      },
      clock: () => clock, config: { maxMessageChars: 2000 }, keep: KEEP,
    })
    runner = syncRunner({
      state: async () => state(), items: async () => w.items(), outbox: () => store.outbox(), refused: () => [], keep: KEEP,
      apply: async body => {
        if (body.action === 'note') {
          if (noNote.includes(look)) return { ok: false, why: 'EBUSY' }
          for (const line of body.text.slice(1)) notes.push([look, line.slice(2)])
        }
        return { ok: true, result: {} }
      },
      wake, clean: async () => ({ ok: true }),
      noted: { load: async () => sync, save: async value => { sync = JSON.parse(JSON.stringify(value)) } },
      memory: { load: async () => memory, save: async value => { memory = value } },
      now: () => clock, settings: {},
    }, REPAIR_RULES, [])
  }
  await start()
  for (const word of [...w.before(), ...before]) await store.say(word)
  const file = join(data, 'outbox.jsonl')
  for (look = 1; look <= looks; look += 1) {
    if (restarts.includes(look)) await start()
    const isBlocked = blocked.includes(look)
    if (isBlocked) {
      if (existsSync(file)) await rename(file, `${file}.kept`)
      await mkdir(file)
    }
    const answer = await runner.run()
    if (isBlocked) {
      await rmdir(file)
      if (existsSync(`${file}.kept`)) await rename(`${file}.kept`, file)
    }
    for (const row of answer.rows) rows.push([look, row.status, row.text])
    clock += 3 * MIN
  }
  const words = store.outbox().filter(one => one.kind === 'sync').map(one => `${one.to} ${(one.at - START) / (3 * MIN) + 1}`)
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  return { words, notes, rows }
}

WORLDS.helperTwo = {
  ...WORLDS.helper,
  items: () => new Map([['B9', step('B9', 'review')], ['B10', step('B10', 'review')]]),
  before: () => [...WORLDS.helper.before(), { id: 'c2', command: 'result-check', about: 'B10', to: 'Partner', at: START - 12 * MIN, state: 'delivered' }],
}

const all = Array.from({ length: 15 }, (_, i) => i + 1)
/** Each note as [look, what it says in short]; a note that is none of these fails the case. */
const short = notes => notes.map(([look, text]) => {
  if (/not woken \(its word could not be written: .*\); the board tries again at its next look$/.test(text)) return [look, 'unsent']
  if (/not woken \(the state could not be built\); the board tries again at its next look$/.test(text)) return [look, 'unsent state']
  if (/: woken before, still stuck$/.test(text)) return [look, 'before']
  if (/did not go on with B5 after the limit came back: start it$/.test(text)) return [look, 'late']
  if (/Partner could not be told \((its word could not be written: |the state could not be built).*\); start it$/.test(text)) return [look, 'hand unsent']
  if (/its work went to Partner; start it$/.test(text)) return [look, 'handed']
  return [look, text]
})

test('a wake: nothing fails: one word, then the later alarm once', async () => {
  const out = await play({ world: 'limit' })
  assert.deepEqual(out.words, ['Painter 1'])
  assert.deepEqual(short(out.notes), [[5, 'late']])
})

for (const [name, blocked, words, notes] of [
  ['one look', [1], ['Painter 2'], [[1, 'unsent'], [6, 'late']]],
  ['four looks', [1, 2, 3, 4], ['Painter 5'], [[1, 'unsent'], [9, 'late']]],
  ['all looks', all, [], [[1, 'unsent']]],
]) {
  test(`a wake whose word can't be written at ${name}: one right note, one word once it can, the later alarm once`, async () => {
    const out = await play({ world: 'limit', blocked })
    assert.deepEqual(out.words, words)
    assert.deepEqual(short(out.notes), notes)
    // Never told as woken while the outbox holds no word.
    assert.ok(!out.rows.some(([look, status, text]) => blocked.includes(look) && (status === 'Woke' || /woken before/.test(text))))
  })
}

test('a wake: a restart between two looks; the note to Main not filed at first; the wake throws once; the chat goes on', async () => {
  const restarted = await play({ world: 'limit', blocked: [1], restarts: [2] })
  assert.deepEqual([restarted.words, short(restarted.notes)], [['Painter 2'], [[1, 'unsent'], [6, 'late']]])
  const noNote = await play({ world: 'limit', blocked: [1, 2], noNote: [1] })
  assert.deepEqual([noNote.words, short(noNote.notes)], [['Painter 3'], [[2, 'unsent'], [7, 'late']]])
  const thrown = await play({ world: 'limit', throws: [1] })
  assert.deepEqual([thrown.words, short(thrown.notes)], [['Painter 2'], [[1, 'unsent state'], [6, 'late']]])
  const wentOn = await play({ world: 'limit', blocked: [1], endsAt: 2 })
  assert.deepEqual([wentOn.words, short(wentOn.notes)], [[], [[1, 'unsent']]])
})

test('a hand: nothing fails: told under the finding\'s own key', async () => {
  const out = await play({ world: 'helper' })
  assert.deepEqual(short(out.notes), [[5, 'handed'], [13, 'handed']])
})

for (const [name, given, words, notes] of [
  ['one look', { blocked: [5] }, ['Second 1', 'Partner 6', 'Second 10', 'Partner 14'], [[5, 'hand unsent'], [6, 'handed'], [14, 'handed']]],
  ['four looks', { blocked: [5, 6, 7, 8] }, null, null],
  ['all looks from the hand on', { blocked: all.slice(4) }, ['Second 1'], [[5, 'hand unsent']]],
  ['another reason', { throws: [5] }, ['Second 1', 'Partner 6', 'Second 10', 'Partner 14'], [[5, 'hand unsent'], [6, 'handed'], [14, 'handed']]],
]) {
  test(`a hand whose word can't be written (${name}): never told as done without its word`, async () => {
    const out = await play({ world: 'helper', ...given })
    const bad = given.blocked ?? given.throws
    assert.ok(!out.rows.some(([look, , text]) => bad.includes(look) && /its work went to/.test(text)), 'a hand that failed reads as done')
    if (words === null) {
      assert.equal(short(out.notes).filter(([, what]) => what === 'hand unsent').length, 1)
      assert.equal(out.words.filter(word => word.startsWith('Partner'))[0], 'Partner 9')
      assert.deepEqual(short(out.notes).slice(0, 2), [[5, 'hand unsent'], [9, 'handed']])
    } else {
      assert.deepEqual(out.words, words)
      assert.deepEqual(short(out.notes), notes)
    }
  })
}

test('the helper\'s wake and the hand both fail: two notes, then the hand\'s word under the finding\'s own key', async () => {
  const out = await play({ world: 'helper', blocked: [1, 6] })
  assert.deepEqual(out.words, ['Second 2', 'Partner 7', 'Second 11', 'Partner 15'])
  assert.deepEqual(short(out.notes), [[1, 'unsent'], [6, 'hand unsent'], [7, 'handed'], [15, 'handed']])
})

test('a hand told as done, then a failure at the next look: no "could not be told" note', async () => {
  const out = await play({ world: 'helperTwo', throws: [6], looks: 8 })
  assert.deepEqual(short(out.notes), [[5, 'handed']])
})

test('a word on file while delivered.json can\'t be written (B406): one word, woke, no unsent note, the alarm once; also over a restart', async () => {
  for (const restarts of [[], [2]]) {
    const out = await play({ world: 'limit', lock: [1], restarts })
    assert.deepEqual(out.words, ['Painter 1'])
    assert.deepEqual(out.rows.filter(([look]) => look === 1).map(([, status]) => status), ['Woke'])
    assert.deepEqual(short(out.notes), [[5, 'late']])
  }
})

test('a record that can\'t be read after the word went is no failed send (the key is held)', async () => {
  const root = await mkdtemp(join(tmpdir(), 'send-read-'))
  const dir = join(root, 'work')
  await writeStore(dir, { items: new Map(), activities: [] }, undefined, { now: START })
  const memory = memoryStore()
  let sent = false
  const outbox = { ...memory, say: async message => { await memory.say(message); sent = true } }
  const fs = { ...files, readFile: (file, ...rest) => (sent && String(file).includes('delivered.json') ? refused() : files.readFile(file, ...rest)) }
  const give = { dir, key: 'sync k', words: workWords('Painter', 'B5', 'go'), outbox, now: START, newId: () => 'm1', keep: KEEP, fs }
  const got = await sendWord(give).catch(error => ({ message: null, failed: error.message }))
  assert.equal(got.failed, null)
  assert.equal(got.message.id, 'm1')
  sent = false
  assert.deepEqual(await sendWord(give), { message: null, failed: null })
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

const LIMIT_KEY = `limit-back Painter ${START - 90 * MIN}`

test('a word that really went before is "woken before"; a key on file with no word: woken before', async () => {
  const wake = serverWake({
    sendWord: async () => ({ message: null, failed: null }), workWords, randomBytes: () => '', workDir: '', store: null,
    readState: async () => ({}), clock: () => START, config: {}, keep: KEEP,
  })
  const done = await applySync([{ check: 'limit-back', key: 'k', text: 'Painter: back', fix: { do: 'wake', chat: 'Painter', id: 'B5', text: 'go' } }], { wake }, new Set())
  assert.equal(done.rows[0].text, 'Painter: back: woken before, still stuck')
  assert.deepEqual(done.keys, ['k'])
  // The key is spent but no word is in the rule's outbox: no word goes, told as before.
  const out = await play({ world: 'limit', keys: [`sync ${LIMIT_KEY}`], looks: 2 })
  assert.deepEqual(out.words, [])
  assert.deepEqual(short(out.notes), [[1, 'before']])
})

test('a finding without a second message goes again at the next look, with its note', async () => {
  const ask = { check: 'partner-ask', key: 'partner-ask Q1 1', text: 'Q1 routed to Partner', fix: { do: 'wake', chat: 'Partner', id: 'Q1', text: 'answer Q1' } }
  let fail = true
  const wake = async () => {
    if (fail) throw new Error('its word could not be written: EBUSY')
    return { id: 'w1' }
  }
  const noted = new Set()
  const first = await applySync([ask], { wake }, noted)
  assert.deepEqual(first.keys, ['partner-ask Q1 1 unsent'])
  assert.deepEqual(first.note, ['Q1 routed to Partner: not woken (its word could not be written: EBUSY); the board tries again at its next look'])
  for (const key of first.keys) noted.add(key)
  fail = false
  const second = await applySync([ask], { wake }, noted)
  assert.deepEqual([second.rows[0].status, second.note], ['Woke', []])
})

test('sendOnce\'s callers: a word that goes, one that went before, one that can\'t be written (null, never a throw)', async () => {
  const root = await mkdtemp(join(tmpdir(), 'send-word-'))
  const dir = join(root, 'work')
  await writeStore(dir, { items: new Map(), activities: [] }, undefined, { now: START })
  const memory = memoryStore()
  let broken = true
  const outbox = { ...memory, say: async message => { if (broken) throw new Error('EBUSY'); return memory.say(message) } }
  const free = { chatPrefix: '', pause: null, chats: [{ name: 'Painter', isLeftover: false, isRunning: true, state: 'free' }] }
  const give = { dir, key: 'main-ask Q1 Main', words: workWords('Painter', 'B5', 'go'), outbox, state: free, now: START, maxChars: 2000, newId: () => 'm1', keep: KEEP }
  // main-ask (server.mjs) and every caller: sendOnce.
  await assert.doesNotReject(sendOnce(give))
  assert.equal(await sendOnce(give), null)
  assert.deepEqual(await sendWord(give), { message: null, failed: 'EBUSY' })
  // pullFor: nothing said when its line can't be written.
  const result = { text: 'work: B5 is yours', id: 'B5', since: 'x', wake: { to: 'Painter', id: 'B5' } }
  const pull = () => pullFor({ dir, result, state: free, outbox, now: START, maxChars: 2000, newId: () => 'm2', keep: KEEP })
  assert.deepEqual(await pull(), { ...result, text: '', wake: null })
  // deliverWork: its line is not counted as sent.
  const plan = { moves: [], deliveries: [{ id: 'B5', chat: 'Painter', since: 'x', line: 'work: B5 is yours; run work next' }], says: [] }
  const deliver = () => deliverWork({ state: { ...free, reconciled: plan }, dir, outbox, apply: async () => null, now: START, maxChars: 2000, newId: () => 'm3', keep: KEEP })
  assert.deepEqual((await deliver()).sent, [])
  assert.deepEqual((await readDeliveredFile(dir)).record.keys, [])
  broken = false
  assert.deepEqual((await sendWord(give)).failed, null)
  assert.equal(await sendOnce(give), null)
  assert.deepEqual(await sendWord(give), { message: null, failed: null })
  assert.equal((await deliver()).sent.length, 1)
  assert.deepEqual((await deliver()).sent, [])
  await rm(join(dir, 'delivered.json'), { force: true })
  assert.deepEqual(await pull(), result)
  assert.deepEqual(await pull(), { ...result, text: '', wake: null })
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})
