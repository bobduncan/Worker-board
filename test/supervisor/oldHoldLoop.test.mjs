// B1693, chat 1's review of 7f26c664: old-hold's word and its note to Main each remembered only themselves. A word the partner did not
// take in 30 min was dropped and nobody was asked for that 48 h; a partner missing or unloaded at one look gave a word AND a note. Now
// one decision per key: Main's note filed or a word that waits or arrived: nothing more; every word ended without arriving: one note,
// the failed ones closed first; no word: the partner's own hold one word, else one note. A failed write of the word files no note.
// Through the real runner (syncRunner), sendOnce, the delivery's withdrawStale and an outbox on disk (a restart reads it anew); `noted`
// kept in a file as sync.json keeps it. Made-up steps and names; no word names a project.

import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { workWords } from '../../src/say.mjs'
import { fileStore } from '../../src/store.mjs'
import { syncRunner } from '../../src/supervisor/loop.mjs'
import { REPAIR_RULES } from '../../src/supervisor/rules/repair.mjs'
import { deliverWork, sendOnce } from '../../src/work/deliver.mjs'
import { stamp } from '../../src/work/migrate.mjs'
import { share, writeStore } from '../../src/work/store.mjs'

share.ms = 0
const MIN = 60_000
const H = 60 * MIN
const KEEP = { messageMs: 10 * MIN, answerMs: 48 * H }
/** The hold's "held:" line; its first 48 h end at T0, its second at T0 + 48 h. */
const T0 = new Date(2026, 11, 3, 10, 0).getTime()
const HELD = T0 - 48 * H
const KEY = `old-hold B1 ${stamp(HELD)} 1`
const KEY2 = `old-hold B1 ${stamp(HELD)} 2`
const MAIN = { name: 'Main', isMain: true, isLeftover: false, state: 'free', isRunning: true }
const PARTNER = { name: 'Partner', state: 'free', isRunning: true }
const RULES = REPAIR_RULES.filter(rule => rule.id === 'old-hold')

const item = (head, sections = {}) => ({ head: new Map(Object.entries(head)), sections: new Map(Object.entries(sections)) })
const heldStep = (since = HELD, words = 'the person\'s word on the lamps') => item(
  { Id: 'B1', Kind: 'step', Title: 'Light the lamps', State: 'refined', Refined: 'ready', 'Waits for': words },
  { History: [`- ${stamp(since)} Partner: held: waits for ${words}`] },
)

/**
 * A board on a folder of its own. `look(now, env)` is one run of the Supervisor's loop with only old-hold (a new runner each time, as
 * after a restart: what it keeps is the noted file); `refresh` a refresh's delivery (withdrawStale); `restart` the outbox read anew.
 * `env`: `partner` (null: its chat missing; `{ modGone }`: its mod unloaded), `pause`, `limits`, `failWrite` (the outbox write fails).
 */
async function board(t) {
  const dir = await mkdtemp(join(tmpdir(), 'old-hold-'))
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))
  const work = join(dir, 'work')
  const notedFile = join(dir, 'sync.json')
  let outbox = await fileStore(join(dir, 'data'), T0 - H)
  let made = 0
  const newId = () => `m${++made}`
  const self = {
    items: new Map([['B1', heldStep()]]),
    notes: [],
    get outbox() { return outbox },
    words: () => outbox.outbox().filter(one => /^old-hold /.test(one.syncKey ?? '')).map(one => [one.syncKey, one.state]),
    told: () => self.notes.filter(text => / has been held in words /.test(text)),
    write: () => writeStore(work, { items: self.items, activities: [{ name: 'Lamps', steps: ['B1'] }] }, undefined, { now: T0 - H }),
    look: async (now, { partner = PARTNER, pause = null, limits = {}, failWrite = false } = {}) => {
      const target = failWrite ? { outbox: () => outbox.outbox(), close: (...args) => outbox.close(...args), say: async () => { throw new Error('the disk is full') } } : outbox
      const runner = syncRunner({
        state: async () => ({ chats: [MAIN], advisor: partner, hasPartner: true, chatPrefix: '', limits, pause, today: [], gaps: [] }),
        items: async () => self.items, outbox: () => outbox.outbox(), refused: () => [], now: () => now,
        apply: async body => {
          if (body.action === 'note') self.notes.push(...body.text)
          return { ok: true }
        },
        wake: ({ chat, id, text, key }) => sendOnce({
          dir: work, key: `sync ${key}`, words: { ...workWords(chat, id, text), kind: 'sync', syncKey: key }, outbox: target, state: {}, now, maxChars: 2000, newId, keep: KEEP,
        }),
        closeWords: async (ids, why) => {
          for (const id of ids) if (!(await outbox.close(id, 'dropped', why, now))) return false
          return true
        },
        noted: {
          load: async () => JSON.parse(await readFile(notedFile, 'utf8').catch(() => '{"noted":[],"seen":{}}')),
          save: async kept => writeFile(notedFile, JSON.stringify(kept)),
        },
      }, RULES, [])
      await runner.run()
    },
    refresh: async (now, { pause = null } = {}) => {
      await self.write()
      return deliverWork({ state: { reconciled: {}, chats: [], chatPrefix: '', pause }, dir: work, outbox, apply: async () => ({ ok: true }), now, maxChars: 2000, newId, keep: { ...KEEP, pause } })
    },
    take: async now => (await outbox.take('Partner', now, KEEP)).map(one => one.syncKey),
    restart: async now => { outbox = await fileStore(join(dir, 'data'), now) },
  }
  await self.write()
  return self
}

/** A word that waits is ended the three ways: dropped by withdrawStale after 30 min, expired, failed for good. */
const ENDS = {
  dropped: async (b, now) => { await b.refresh(now + 31 * MIN) },
  expired: async (b, now) => { await b.outbox.update('m1', { state: 'expired', closedAt: now + 31 * MIN }) },
  failed: async (b, now) => {
    await b.take(now + MIN)
    await b.outbox.settle('Partner', { failed: ['m1'], why: { m1: 'the prompt box was full' }, session: 'old-session' }, now + 2 * MIN)
  },
}

for (const [end, how] of Object.entries(ENDS)) {
  for (const restart of [false, true]) {
    test(`a word that ended (${end}) becomes one note to Main, and nothing more until 96 h${restart ? ', with restarts' : ''}`, async t => {
      const b = await board(t)
      await b.look(T0)
      assert.deepEqual(b.words(), [[KEY, 'waiting']])
      await how(b, T0)
      if (restart) await b.restart(T0 + 32 * MIN)
      assert.equal(b.words()[0][1], end === 'dropped' ? 'dropped' : end)
      await b.look(T0 + 35 * MIN)
      assert.equal(b.told().length, 1)
      assert.match(b.told()[0], /B1 has been held in words for 48 h .*\(the word to Partner did not arrive\)/)
      // A failed one is closed first, so the outbox never sends it again by itself.
      if (end === 'failed') assert.equal(b.words()[0][1], 'dropped')
      for (const hours of [1, 10, 30, 47.9]) {
        if (restart) await b.restart(T0 + hours * H)
        await b.refresh(T0 + hours * H)
        await b.look(T0 + hours * H)
        await b.look(T0 + hours * H, { partner: null })
      }
      assert.equal(b.told().length, 1, 'one note in the 48 h')
      assert.equal(b.words().length, 1, 'no second word in the 48 h')
      // The next 48 h: its own word.
      await b.look(T0 + 48 * H + MIN)
      assert.deepEqual(b.words().at(-1), [KEY2, 'waiting'])
    })
  }
}

test('a failed word whose chat is replaced after the note never goes', async t => {
  for (const restart of [false, true]) {
    const b = await board(t)
    await b.look(T0)
    await ENDS.failed(b, T0)
    await b.look(T0 + 5 * MIN)
    if (restart) await b.restart(T0 + 6 * MIN)
    await b.outbox.revive(new Map([['Partner', 'new-session']]), T0 + 7 * MIN, KEEP)
    assert.deepEqual(await b.take(T0 + 8 * MIN), [], 'nothing comes back')
    assert.equal(b.words().length, 1)
    assert.equal(b.told().length, 1)
  }
})

test('the reviewer\'s (a) to (d): one word or one note per 48 h, never both, also with a restart after each', async t => {
  for (const restart of [false, true]) {
    // (a) the word arrived; at 60 h the partner's chat is missing for a while; (b) its mod unloaded.
    for (const later of [{ partner: null }, { partner: { ...PARTNER, modGone: { since: T0 + 12 * H } } }]) {
      const b = await board(t)
      await b.look(T0)
      assert.deepEqual(await b.take(T0 + 3 * MIN), [KEY])
      await b.outbox.settle('Partner', { typed: ['m1'] }, T0 + 4 * MIN)
      if (restart) await b.restart(T0 + 5 * MIN)
      for (const minutes of [0, 3, 30, 60]) await b.look(T0 + 12 * H + minutes * MIN, later)
      await b.refresh(T0 + 13 * H)
      await b.look(T0 + 13 * H)
      assert.deepEqual([b.words().length, b.told().length], [1, 0])
    }
    // (c) at 48 h the chat is missing: a note; it is back a few minutes later: no word.
    {
      const b = await board(t)
      await b.look(T0, { partner: null })
      assert.equal(b.told().length, 1)
      if (restart) await b.restart(T0 + MIN)
      for (const minutes of [3, 6, 60]) await b.look(T0 + minutes * MIN)
      assert.deepEqual([b.words().length, b.told().length], [0, 1])
    }
    // (d) the word waits; the mod is unloaded a few minutes later: nothing more while it waits.
    {
      const b = await board(t)
      await b.look(T0)
      if (restart) await b.restart(T0 + MIN)
      for (const minutes of [6, 9, 20]) await b.look(T0 + minutes * MIN, { partner: { ...PARTNER, modGone: { since: T0 + 5 * MIN } } })
      assert.deepEqual([b.words(), b.told().length], [[[KEY, 'waiting']], 0])
    }
  }
})

test('a write of the word that fails files no note; the next look sends the word', async t => {
  const b = await board(t)
  await b.look(T0, { failWrite: true })
  await b.look(T0 + 3 * MIN, { failWrite: true })
  assert.deepEqual([b.words(), b.told()], [[], []])
  await b.restart(T0 + 4 * MIN)
  await b.look(T0 + 6 * MIN)
  assert.deepEqual([b.words(), b.told()], [[[KEY, 'waiting']], []])
})

test('a pause or a full limit while the word waits: nothing then; the word that ended becomes one note after it', async t => {
  for (const env of [{ pause: { state: 'pausing', at: T0 + 5 * MIN } }, { limits: { fiveHour: { level: 'full' } } }]) {
    const b = await board(t)
    await b.look(T0)
    for (const minutes of [10, 40, 90]) {
      await b.refresh(T0 + minutes * MIN, { pause: env.pause ?? null })
      await b.look(T0 + minutes * MIN, env)
    }
    assert.equal(b.told().length, 0, 'nothing while it holds')
    await b.refresh(T0 + 2 * H)
    await b.look(T0 + 2 * H)
    await b.look(T0 + 3 * H)
    const arrived = b.words().filter(one => ['taken', 'delivered'].includes(one[1])).length
    assert.equal(arrived + b.told().length, 1)
  }
})

test('the hold lifted or given new words while its word waits: nothing more for that key', async t => {
  for (const change of ['lifted', 'new words']) {
    const b = await board(t)
    await b.look(T0)
    b.items.set('B1', change === 'lifted'
      ? item({ Id: 'B1', Kind: 'step', Title: 'Light the lamps', State: 'refined', Refined: 'ready' }, { History: [`- ${stamp(HELD)} Partner: held: waits for x`, `- ${stamp(T0 + 5 * MIN)} Partner: no longer waits for: x`] })
      : heldStep(T0 + 5 * MIN, 'the person\'s word (checked 2026-12-03)'))
    for (const minutes of [10, 40, 120]) {
      await b.refresh(T0 + minutes * MIN)
      await b.look(T0 + minutes * MIN)
    }
    assert.deepEqual([b.words().length, b.told().length], [1, 0], change)
  }
})

/** A fixed-seed random number source (mulberry32). */
const seeded = seed => () => {
  seed = (seed + 0x6d2b79f5) | 0
  let x = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x
  return ((x ^ (x >>> 14)) >>> 0) / 4294967296
}

test('random sequences from fixed seeds: per 48 h at most one arrives (a word or a note), and one is there within 2 h', async t => {
  for (const seed of [1, 7, 42, 582, 2026]) {
    const b = await board(t)
    const random = seeded(seed)
    let env = {}
    const checks = []
    for (let at = T0 - H; at <= T0 + 100 * H; at += 15 * MIN) {
      const roll = random()
      if (roll < 0.05) env = { ...env, partner: null }
      else if (roll < 0.08) env = { ...env, partner: { ...PARTNER, modGone: { since: at } } }
      else if (roll < 0.2) env = { ...env, partner: PARTNER }
      if (random() < 0.04) await b.restart(at)
      if (random() < 0.3) await b.refresh(at)
      const roll2 = random()
      if (roll2 < 0.15) await b.take(at).then(keys => keys.length > 0 && b.outbox.settle('Partner', { typed: b.outbox.outbox().filter(one => one.state === 'taken').map(one => one.id) }, at))
      else if (roll2 < 0.2) {
        const taken = b.outbox.outbox().filter(one => one.state === 'taken').map(one => one.id)
        if (taken.length > 0) await b.outbox.settle('Partner', { failed: taken, why: Object.fromEntries(taken.map(id => [id, 'full'])), session: 'old' }, at)
      }
      if (random() < 0.05) await b.outbox.revive(new Map([['Partner', `s${at}`]]), at, KEEP)
      await b.look(at, env)
      for (const [key, due] of [[KEY, T0], [KEY2, T0 + 48 * H]]) {
        if (at < due + 2 * H || checks.includes(key)) continue
        checks.push(key)
        const words = b.outbox.outbox().filter(one => one.syncKey === key)
        const there = words.some(one => one.state === 'waiting' || one.state === 'taken' || one.state === 'delivered') || b.told().some(text => text.includes(`(Partner, since ${stamp(HELD)})`))
        assert.ok(there, `seed ${seed}: something for ${key} by 2 h after it was due`)
      }
    }
    for (const [key, n] of [[KEY, 48], [KEY2, 96]]) {
      const arrived = b.outbox.outbox().filter(one => one.syncKey === key && ['taken', 'delivered'].includes(one.state)).length
      const notes = b.told().filter(text => text.includes(`for ${n} h of`)).length
      assert.ok(arrived + notes <= 1, `seed ${seed}, ${key}: ${arrived} arrived, ${notes} notes`)
      assert.ok(b.outbox.outbox().filter(one => one.syncKey === key).length <= 1, `seed ${seed}: one word at most for ${key}`)
    }
  }
})
