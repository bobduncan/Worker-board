// B1669: the one word to the partner for a step whose checkers twice filed no ask point ("unasked", the repair `unchecked`). Until
// then the board dropped it when it waited 30 minutes (the partner's chat missing, in a long turn, or the person's pause), and no
// other ever went: the rule and the delivery both read the dropped word as sent, so the step stood in review with no check and no
// ask. Now it waits as long as its step waits the same way, and one that ended without arriving goes again, three words at most.
// Over time on a made-up clock, through the repair rule, the delivery and an outbox on disk (a restart reads it anew). Made-up names.

import assert from 'node:assert/strict'
import * as files from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { workWords } from '../../src/say.mjs'
import { fileStore, isLate } from '../../src/store.mjs'
import { oddLines } from '../../src/supervisor/health.mjs'
import { syncRunner } from '../../src/supervisor/loop.mjs'
import { REPAIR_RULES, findStuck } from '../../src/supervisor/rules/repair.mjs'
import { WATCH_RULES, reviewLateOf } from '../../src/supervisor/rules/watch.mjs'
import { buildView } from '../../src/supervisor/view.mjs'
import { deliverWork, sendOnce, sendWord } from '../../src/work/deliver.mjs'
import { serverWake } from '../serverWake.mjs'
import { stamp } from '../../src/work/migrate.mjs'
import { ANSWERED_WHY, UNASKED_WHY, reviewWaitOf } from '../../src/work/resultCheck.mjs'
import { share, writeStore } from '../../src/work/store.mjs'
import { workLineWhy } from '../../src/work/workLines.mjs'

share.ms = 0
const { mkdtemp, readFile, rm } = files

const MIN = 60_000
const HOUR = 60 * MIN
const KEEP = { messageMs: 10 * MIN, answerMs: 48 * HOUR }
const T0 = new Date(2026, 10, 9, 16, 10).getTime()
const PARTNER = { name: 'Partner', state: 'free', isRunning: true }

const item = (head, sections = {}) => ({ head: new Map(Object.entries(head)), sections: new Map(Object.entries(sections)) })
const itemsOf = (...all) => new Map(all.map(one => [one.head.get('Id'), one]))
const at = ms => stamp(ms)

/** A step in review whose check at `checkAt` waits for the person on one ask point, naming `named`. */
const step = (checkAt = T0, { named = '', state = 'review' } = {}) => item(
  { Id: 'B7', Kind: 'step', Title: 'Light the garden lamps', State: state, Owner: 'Digger', Goal: 'G1', Since: at(T0 - HOUR) },
  {
    'What we build': ['- a lamp at every bench'],
    History: [
      `- ${at(T0 - HOUR)} Digger: in progress → review`,
      `- ${at(T0 - HOUR)} server: check passed: work in garden; branch gone; worktree gone; result named`,
      `- ${at(checkAt)} Planter: result check waits for you: 1 of 2 points pass; 1 for you to judge`,
    ],
    Checked: ['Evidence: none', '- pass: a lamp at every bench', `- ask: the light is warm${named}`],
  },
)
const qa = (why, made = T0 - 5 * MIN) => item(
  { Id: 'B8', Kind: 'step', Title: 'Quality Assurance: B7 Light the garden lamps', State: 'done', Checks: 'B7', 'Not by': 'Digger', Since: at(made) },
  { Context: ['  Built by: Digger', `  Why: ${why}`] },
)
const ask = (id, state, since, filed = since) => item({ Id: id, Kind: 'ask', Title: 'Is the light warm?', State: state, Of: 'B7', Asks: 'look', Since: at(since), Filed: String(filed) })

/** The two kinds of unasked wait: no ask filed or named, and an answered ask named again. Each with when its word is due. */
const KINDS = [
  { name: 'its checker filed no ask point', items: () => itemsOf(step(), qa(UNASKED_WHY)), due: T0 + 31 * MIN, since: T0 + 30 * MIN },
  { name: 'its checker left an answered ask', items: () => itemsOf(step(T0, { named: ' (Q5)' }), qa(ANSWERED_WHY), ask('Q5', 'answered', T0 - 20 * MIN)), due: T0 + MIN, since: T0 },
]
const PLAIN = KINDS[0]

/**
 * A board on a folder of its own: `sync` is a run of the board's self-check (the repair rule, its words carried out as the server
 * does), `refresh` a refresh's delivery, `restart` the board started anew (its outbox read from the disk), `take` the partner's take.
 */
async function board(t, items) {
  const dir = await mkdtemp(join(tmpdir(), 'unasked-word-'))
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))
  const work = join(dir, 'work')
  let outbox = await fileStore(join(dir, 'data'), T0)
  let made = 0
  const newId = () => `m${++made}`
  const self = {
    items,
    get outbox() { return outbox },
    /** The words of the wait, as the outbox has them: `[key, state]`. */
    words: () => outbox.outbox().filter(one => /^unasked /.test(one.syncKey ?? '')).map(one => [one.syncKey, one.state]),
    write: async () => writeStore(work, { items: self.items, activities: [{ name: 'Lamps', steps: ['B7', 'B8'] }] }, undefined, { now: T0 }),
    found: (now, { partner = PARTNER, pause = null } = {}) => findStuck({ items: self.items, lanes: [], partner, hasPartner: true, now, outbox: outbox.outbox(), pause }).filter(one => one.check === 'unchecked'),
    /** The server's wake port (server.mjs, the supervisor's `wake`). */
    wake: (key, now, { chat = 'Partner', id = 'B7', text = 'file or name its ask' } = {}) => serverWake({
      sendWord, sendOnce, workWords, randomBytes: () => ({ toString: () => newId() }), workDir: work, store: outbox,
      readState: async () => ({}), clock: () => now, config: { maxMessageChars: 2000 }, keep: KEEP,
    })({ chat, id, text, key }),
    sync: async (now, more) => {
      const sent = []
      for (const one of self.found(now, more)) {
        assert.equal(one.fix.do, 'wake')
        // A word that can't be written is a wake that failed (the server's port throws): nothing went.
        const given = await self.wake(one.key, now, { chat: one.fix.chat, id: one.fix.id, text: one.fix.text }).catch(error => {
          assert.match(error.message, /^its word could not be written: /)
          return null
        })
        if (given !== null) sent.push(one.key)
      }
      return sent
    },
    refresh: async (now, { pause = null, fs } = {}) => {
      if (fs === undefined) await self.write()
      return deliverWork({
        ...(fs === undefined ? {} : { fs }),
        state: { reconciled: {}, chats: [], chatPrefix: '', pause }, dir: work, outbox, apply: async () => ({ ok: true }),
        now, maxChars: 2000, newId, keep: { ...KEEP, pause },
      })
    },
    take: async now => (await outbox.take('Partner', now, KEEP)).map(one => one.syncKey),
    restart: async now => { outbox = await fileStore(join(dir, 'data'), now) },
    delivered: async () => JSON.parse(await readFile(join(work, 'delivered.json'), 'utf8')),
  }
  await self.write()
  return self
}
const keyOf = (kind, n = 1) => `unasked B7 ${stamp(kind.since)}${n === 1 ? '' : ` ${n}`}`
const dropped = (b, id, now, why = 'the sync check decides anew after 30 min') => b.outbox.update(id, { state: 'dropped', why, closedAt: now })

for (const kind of KINDS) {
  for (const [how, more] of [['its chat is missing', { partner: null }], ['its chat works on in one turn', {}], ['the person pauses', { pause: { state: 'pausing', since: stamp(kind.due) } }]]) {
    for (const restarts of [false, true]) {
      test(`${kind.name}: the word is made, then for 31 minutes and more ${how}${restarts ? ', with a restart' : ''}: it arrives once`, async t => {
        const b = await board(t, kind.items())
        assert.equal(reviewWaitOf(b.items.get('B7'), b.items, null, kind.due).kind, 'unasked')
        assert.deepEqual(await b.sync(kind.due), [keyOf(kind)])
        for (const minutes of [5, 29, 31, 45, 180]) {
          const now = kind.due + minutes * MIN
          await b.refresh(now, { pause: more.pause ?? null })
          if (restarts && (minutes === 29 || minutes === 45)) await b.restart(now)
          assert.deepEqual(await b.sync(now, more), [], `no other word after ${minutes} min`)
          assert.deepEqual(b.words(), [[keyOf(kind), 'waiting']], `${minutes} min`)
        }
        const back = kind.due + 190 * MIN
        await b.refresh(back)
        assert.deepEqual(await b.sync(back), [])
        assert.deepEqual(await b.take(back), [keyOf(kind)])
        // It arrived: none goes again, however long the wait lasts.
        for (const later of [5 * MIN, 3 * HOUR, 60 * HOUR]) {
          await b.refresh(back + later)
          assert.deepEqual(await b.sync(back + later), [])
          assert.deepEqual(await b.take(back + later), [])
        }
      })
    }
  }

  for (const restart of ['before', 'after', 'never']) {
    test(`${kind.name}: a word dropped after 30 minutes by the board before this change goes once more (a restart: ${restart})`, async t => {
      const b = await board(t, kind.items())
      await b.sync(kind.due)
      if (restart === 'before') await b.restart(kind.due + 20 * MIN)
      await dropped(b, 'm1', kind.due + 31 * MIN)
      if (restart === 'after') await b.restart(kind.due + 32 * MIN)
      assert.ok((await b.delivered()).keys.includes(`sync ${keyOf(kind)}`), 'the delivery keeps the first key')
      // Not while the chat is missing or the person pauses.
      assert.deepEqual(b.found(kind.due + 40 * MIN, { partner: null }), [])
      assert.deepEqual(b.found(kind.due + 40 * MIN, { pause: { state: 'pausing', since: stamp(kind.due) } }), [])
      assert.deepEqual(await b.sync(kind.due + 50 * MIN), [keyOf(kind, 2)])
      assert.deepEqual(await b.sync(kind.due + 55 * MIN), [])
      assert.deepEqual(await b.take(kind.due + 60 * MIN), [keyOf(kind, 2)])
      assert.deepEqual(await b.sync(kind.due + 5 * HOUR), [])
      assert.deepEqual(b.words(), [[keyOf(kind), 'dropped'], [keyOf(kind, 2), 'taken']])
    })
  }
}

test('a word that waits longer than any other is kept (48 hours) can still be taken', async t => {
  const b = await board(t, PLAIN.items())
  await b.sync(PLAIN.due)
  const late = PLAIN.due + 60 * HOUR
  await b.refresh(late)
  assert.equal(isLate(b.outbox.outbox()[0], late, KEEP), false)
  // Another work line is late by then.
  assert.equal(isLate({ ...b.outbox.outbox()[0], kind: undefined, syncKey: undefined }, late, KEEP), true)
  assert.equal(isLate({ ...b.outbox.outbox()[0], syncKey: 'limit-back B7 1' }, late, KEEP), true)
  assert.deepEqual(await b.sync(late), [])
  assert.deepEqual(await b.take(late), [keyOf(PLAIN)])
})

test('the wait ends meanwhile: its word is dropped, and none goes', async t => {
  const now = PLAIN.due + 10 * MIN
  const ends = [
    ['its ask is filed', items => items.set('Q9', ask('Q9', 'open', now)), /^B7 no longer waits for its ask point$/],
    ['its ask is named', items => { items.set('B7', step(T0, { named: ' (Q9)' })); items.set('Q9', ask('Q9', 'open', T0 - HOUR)) }, /^B7 no longer waits for its ask point$/],
    ['the step is in progress again', items => items.set('B7', step(T0, { state: 'in progress' })), /^B7 no longer waits for its ask point$/],
    ['the step is done', items => items.set('B7', step(T0, { state: 'done' })), /^B7 is done$/],
    ['the step is dropped', items => items.set('B7', step(T0, { state: 'dropped' })), /^B7 is dropped$/],
    ['the step is gone', items => items.delete('B7'), /^B7 is gone$/],
  ]
  for (const [what, end, why] of ends) {
    const b = await board(t, PLAIN.items())
    await b.sync(PLAIN.due)
    const [word] = b.outbox.outbox()
    assert.equal(workLineWhy(word, b.items, { now }), null, 'it stands while the wait does')
    end(b.items)
    assert.match(workLineWhy(word, b.items, { now }) ?? 'stays', why, what)
    if (b.items.has('B7')) {
      const done = await b.refresh(now)
      assert.deepEqual(done.withdrawn.map(one => one.id), ['m1'], what)
      assert.match(b.outbox.outbox()[0].why, why, what)
    } else await dropped(b, 'm1', now)
    assert.deepEqual(await b.sync(now), [], what)
    assert.deepEqual(await b.sync(now + 2 * HOUR), [], what)
    assert.deepEqual(await b.take(now), [], what)
  }
})

test('a new wait gets its own word: the old one is dropped, taken or not, and the new one counts its own three', async t => {
  for (const arrived of [false, true]) {
    const b = await board(t, PLAIN.items())
    await b.sync(PLAIN.due)
    if (arrived) await b.take(PLAIN.due + MIN)
    // A check two hours later leaves the point again: the same kind of wait, with another start.
    const second = T0 + 2 * HOUR
    b.items.set('B7', step(second))
    const now = second + 31 * MIN
    assert.equal(reviewWaitOf(b.items.get('B7'), b.items, null, now).since, second + 30 * MIN)
    await b.refresh(now)
    const next = `unasked B7 ${stamp(second + 30 * MIN)}`
    assert.deepEqual(await b.sync(now), [next])
    assert.deepEqual(b.words(), [[keyOf(PLAIN), arrived ? 'taken' : 'dropped'], [next, 'waiting']])
    assert.deepEqual(await b.sync(now + HOUR), [])
    assert.deepEqual(await b.take(now + HOUR), [next])
  }
})

test('one that arrived (taken, delivered, copied) or is still on its way is never sent again, by the rule nor by the delivery', async t => {
  for (const state of ['waiting', 'taken', 'delivered', 'copied']) {
    const b = await board(t, PLAIN.items())
    await b.sync(PLAIN.due)
    await b.outbox.update('m1', { state })
    for (const restart of [false, true]) {
      if (restart) await b.restart(PLAIN.due + HOUR)
      const now = PLAIN.due + 3 * HOUR
      assert.deepEqual(await b.sync(now), [], state)
      // A run that read the outbox before the first word asks the delivery for any key of the wait.
      for (const n of [1, 2, 3]) assert.equal(await b.wake(keyOf(PLAIN, n), now), null, `${state}, word ${n}`)
    }
    assert.deepEqual(b.words(), [[keyOf(PLAIN), state]])
  }
  // Also when an earlier one ended without arriving.
  const b = await board(t, PLAIN.items())
  await b.sync(PLAIN.due)
  await dropped(b, 'm1', PLAIN.due + 31 * MIN)
  await b.sync(PLAIN.due + 40 * MIN)
  await b.take(PLAIN.due + 41 * MIN)
  assert.equal(await b.wake(keyOf(PLAIN, 3), PLAIN.due + HOUR), null)
})

test('two runs of the self-check at once send one word, the first time and again', async t => {
  const b = await board(t, PLAIN.items())
  const twice = async now => {
    const keys = [...b.found(now), ...b.found(now)].map(one => one.key)
    assert.equal(keys.length, 2)
    return (await Promise.all(keys.map(key => b.wake(key, now)))).filter(one => one !== null).length
  }
  assert.equal(await twice(PLAIN.due), 1)
  await dropped(b, 'm1', PLAIN.due + 31 * MIN)
  assert.equal(await twice(PLAIN.due + 40 * MIN), 1)
})

for (const kind of KINDS) {
  test(`${kind.name}: every word that ends without arriving (dropped, expired, failed for good) goes again, three in all, and the third is the last`, async t => {
    const b = await board(t, kind.items())
    const END = {
      dropped: (id, now) => dropped(b, id, now),
      expired: (id, now) => b.outbox.update(id, { state: 'expired', why: 'its chat is no longer on the board', closedAt: now }),
      failed: async (id, now) => {
        await b.take(now)
        await b.outbox.settle('Partner', { failed: [id], why: { [id]: 'the prompt box was full' } }, now)
      },
    }
    let now = kind.due
    for (const [place, end] of ['expired', 'failed', 'dropped'].entries()) {
      assert.deepEqual(await b.sync(now), [keyOf(kind, place + 1)])
      await END[end](`m${place + 1}`, now + MIN)
      // `failed` stays so until the next word goes: the outbox keeps it for the person to see.
      assert.equal(b.words().at(-1)[1], end)
      if (place === 1) await b.restart(now + 2 * MIN)
      now += 10 * MIN
    }
    for (const later of [0, HOUR, 50 * HOUR]) {
      assert.deepEqual(await b.sync(now + later), [], 'a fourth never goes')
      assert.equal(await b.wake(keyOf(kind, 4), now + later), null)
    }
    assert.equal(b.words().length, 3)
  })
}

test('the third word of one wait in a day makes the incident of repair-repeats, with its step and its wait; the second does not', async t => {
  for (const kind of KINDS) {
    const b = await board(t, kind.items())
    let clock = kind.due
    const runner = syncRunner({
      state: async () => ({ chats: [], advisor: PARTNER, hasPartner: true, chatPrefix: '', limits: {}, pause: null, today: [] }),
      items: async () => b.items, outbox: () => b.outbox.outbox(), refused: () => [], apply: async () => ({ ok: true }),
      wake: one => b.wake(one.key, clock, { chat: one.chat, id: one.id, text: one.text }),
      noted: { load: async () => [], save: async () => {} }, now: () => clock,
    }, REPAIR_RULES, WATCH_RULES)
    for (const n of [1, 2, 3]) {
      const repeats = (await runner.run()).findings.filter(one => one.rule === 'repair-repeats')
      assert.deepEqual(b.words().at(-1), [keyOf(kind, n), 'waiting'])
      assert.deepEqual(repeats.map(one => [one.subject, one.text]), n < 3 ? [] : [['B7', 'The board repaired the same 3 times in a day: unchecked for B7']])
      if (n === 3) assert.ok(repeats[0].evidence.endsWith(`: ${keyOf(kind, 3)}`), repeats[0].evidence)
      await b.take(clock + MIN)
      await b.outbox.settle('Partner', { failed: [`m${n}`], why: { [`m${n}`]: 'the prompt box was full' } }, clock + MIN)
      clock += 3 * MIN
    }
    // After the third failed too it still stands, and no fourth goes.
    const last = (await runner.run()).findings.filter(one => one.rule === 'repair-repeats')
    assert.deepEqual([b.words().map(one => one[1]), last.map(one => one.subject)], [['dropped', 'dropped', 'failed'], ['B7']])
  }
})

test('a failed word that goes again as a new one never comes back by itself: its chat replaced, one word arrives', async t => {
  const b = await board(t, PLAIN.items())
  await b.sync(PLAIN.due)
  await b.take(PLAIN.due + MIN)
  await b.outbox.settle('Partner', { failed: ['m1'], why: { m1: 'the prompt box was full' }, session: 'old-session' }, PLAIN.due + 2 * MIN)
  assert.deepEqual(b.words(), [[keyOf(PLAIN), 'failed']])
  assert.deepEqual(await b.sync(PLAIN.due + 5 * MIN), [keyOf(PLAIN, 2)])
  assert.deepEqual(await b.take(PLAIN.due + 6 * MIN), [keyOf(PLAIN, 2)])
  for (const restart of [false, true]) {
    if (restart) await b.restart(PLAIN.due + 8 * MIN)
    // The outbox sends a chat's failed words again once another session stands under its name.
    await b.outbox.revive(new Map([['Partner', 'new-session']]), PLAIN.due + 9 * MIN, KEEP)
    assert.deepEqual(await b.take(PLAIN.due + 10 * MIN), [])
  }
})

test('a word that went again by itself (its chat replaced) stands for the first: no other goes while it does', async t => {
  const b = await board(t, PLAIN.items())
  await b.sync(PLAIN.due)
  await b.take(PLAIN.due + MIN)
  await b.outbox.settle('Partner', { failed: ['m1'], why: { m1: 'the prompt box was full' }, session: 'old-session' }, PLAIN.due + 2 * MIN)
  await b.outbox.revive(new Map([['Partner', 'new-session']]), PLAIN.due + 3 * MIN, KEEP, { newId: () => 'copy' })
  assert.deepEqual(b.words(), [[keyOf(PLAIN), 'failed'], [keyOf(PLAIN), 'waiting']])
  assert.deepEqual(await b.sync(PLAIN.due + 5 * MIN), [])
  // That one dropped too: the second word of the wait goes.
  await dropped(b, 'copy', PLAIN.due + 6 * MIN)
  assert.deepEqual(await b.sync(PLAIN.due + 10 * MIN), [keyOf(PLAIN, 2)])
})

test('the same for one whose chat was stopped as it took it: the word it went again as stands for it', async t => {
  const b = await board(t, PLAIN.items())
  await b.sync(PLAIN.due)
  await b.take(PLAIN.due + MIN)
  await b.outbox.settle('Partner', { failed: ['m1'], why: { m1: 'a hook dropped it: the session was stopped and nobody has sent input since' }, session: 'stopped-session' }, PLAIN.due + 2 * MIN, { newId: () => 'copy' })
  assert.deepEqual(b.words(), [[keyOf(PLAIN), 'stopped'], [keyOf(PLAIN), 'waiting']])
  assert.deepEqual(await b.sync(PLAIN.due + 5 * MIN), [])
  await dropped(b, 'copy', PLAIN.due + 6 * MIN)
  assert.deepEqual(await b.sync(PLAIN.due + 10 * MIN), [keyOf(PLAIN, 2)])
})

test('a word the outbox could not write is no word: the next run sends the only one', async t => {
  const b = await board(t, PLAIN.items())
  const say = b.outbox.say
  b.outbox.say = async () => { throw new Error('the disk is full') }
  assert.deepEqual(await b.sync(PLAIN.due), [])
  b.outbox.say = say
  assert.deepEqual(await b.sync(PLAIN.due + 5 * MIN), [keyOf(PLAIN)])
  assert.deepEqual(await b.sync(PLAIN.due + 10 * MIN), [])
})

test('another sync word is still dropped after 30 minutes, and its key is still sent once', async t => {
  const b = await board(t, PLAIN.items())
  for (const key of ['limit-back B7 2026-11-09 16:00', 'none-ready G1 partner 2026-11-09 16:00', 'unaskedly B7 2026-11-09 16:40']) {
    const word = { id: 'w', at: PLAIN.due, ...workWords('Digger', 'B7', 'words'), kind: 'sync', syncKey: key, state: 'waiting' }
    assert.equal(workLineWhy(word, b.items, { now: PLAIN.due + 29 * MIN }), null, key)
    assert.equal(workLineWhy(word, b.items, { now: PLAIN.due + 31 * MIN }), 'the sync check decides anew after 30 min', key)
  }
  const key = 'limit-back B7 2026-11-09 16:00'
  assert.notEqual(await b.wake(key, PLAIN.due, { chat: 'Digger' }), null)
  await b.refresh(PLAIN.due + 31 * MIN)
  assert.equal(b.outbox.outbox()[0].state, 'dropped')
  assert.equal(await b.wake(key, PLAIN.due + 40 * MIN, { chat: 'Digger' }), null)
})

test('a word its chat takes while a refresh reads the store stays taken, also when its wait had ended: the wait comes back, and none goes again', async t => {
  const b = await board(t, PLAIN.items())
  await b.sync(PLAIN.due)
  // An open fix ends the wait for a moment; the partner takes the word between the refresh's list of words and its close.
  const now = PLAIN.due + 5 * MIN
  b.items.set('B9', item({ Id: 'B9', Kind: 'step', Title: 'Fix: the lamps', State: 'refined', 'Fix of': 'B7', Since: at(now) }))
  assert.equal(reviewWaitOf(b.items.get('B7'), b.items, null, now).kind, 'fix')
  await b.write()
  let taken = null
  const fs = { ...files, readdir: async (...args) => {
    taken ??= await b.take(now)
    return files.readdir(...args)
  } }
  const done = await b.refresh(now, { fs })
  assert.deepEqual([taken, done.withdrawn, b.words()], [[keyOf(PLAIN)], [], [[keyOf(PLAIN), 'taken']]])
  assert.equal(await b.outbox.settle('Partner', { typed: ['m1'] }, now + MIN), 1)
  b.items.delete('B9')
  assert.deepEqual(await b.sync(now + 10 * MIN), [])
  assert.deepEqual(b.words(), [[keyOf(PLAIN), 'delivered']])
})

test('a third word that waits for an old partner stays, and the new one gets none: three words are the limit', async t => {
  const b = await board(t, PLAIN.items())
  const coach = { partner: { name: 'Coach', state: 'free', isRunning: true } }
  for (const n of [1, 2]) {
    await b.sync(PLAIN.due + n * MIN)
    await dropped(b, `m${n}`, PLAIN.due + n * MIN)
  }
  assert.deepEqual(await b.sync(PLAIN.due + 3 * MIN), [keyOf(PLAIN, 3)])
  for (const hours of [1, 30, 100]) {
    await b.refresh(PLAIN.due + hours * HOUR)
    assert.deepEqual(await b.sync(PLAIN.due + hours * HOUR, coach), [])
  }
  assert.deepEqual(b.outbox.outbox().map(one => [one.to, one.state]), [['Partner', 'dropped'], ['Partner', 'dropped'], ['Partner', 'waiting']])
  // It ends with its wait.
  b.items.set('B7', step(T0, { state: 'done' }))
  await b.refresh(PLAIN.due + 101 * HOUR)
  assert.equal(b.words().at(-1)[1], 'dropped')
})

test('the settings name another partner meanwhile: the word that waits for the old one is closed, and one goes to the new one', async t => {
  const b = await board(t, PLAIN.items())
  const coach = { partner: { name: 'Coach', state: 'free', isRunning: true } }
  await b.sync(PLAIN.due)
  assert.deepEqual(await b.sync(PLAIN.due + HOUR, coach), [keyOf(PLAIN, 2)])
  assert.deepEqual(b.outbox.outbox().map(one => [one.to, one.state]), [['Partner', 'dropped'], ['Coach', 'waiting']])
  assert.deepEqual(await b.sync(PLAIN.due + 2 * HOUR, coach), [])
  // One the old partner took arrived, also when it is taken just before the delivery closes it.
  const taken = await board(t, PLAIN.items())
  await taken.sync(PLAIN.due)
  const close = taken.outbox.close
  taken.outbox.close = async (...args) => {
    await taken.take(PLAIN.due + HOUR)
    return close(...args)
  }
  assert.deepEqual(await taken.sync(PLAIN.due + HOUR, coach), [])
  assert.deepEqual(taken.words(), [[keyOf(PLAIN), 'taken']])
  assert.deepEqual(await taken.sync(PLAIN.due + 2 * HOUR, coach), [])
})

test('as before: such a step is late after 30 minutes, with its word waiting, dropped or none, also while the chat is missing', async t => {
  const b = await board(t, PLAIN.items())
  // The health summary marks it, with no rule that watches it: that starts a sweep of the Supervisor. No rule files an incident for it.
  const look = (now, advisor) => {
    const view = buildView({ state: { chats: [{ name: 'Digger', isMain: false, isLeftover: false, state: 'free', isRunning: true }], advisor, hasPartner: true, today: [], limits: {}, pause: null, chatPrefix: '' }, items: b.items, outbox: b.outbox.outbox(), settings: {}, now })
    const wait = reviewWaitOf(b.items.get('B7'), b.items, null, now)
    const filed = WATCH_RULES.filter(one => ['review-stuck', 'dropped-fix', 'open-fix', 'review-held'].includes(one.id)).flatMap(one => one.check(view, { seen: new Map(), observed: [] }))
    return [reviewLateOf(view, b.items.get('B7'), wait).late, oddLines(view, now).filter(one => one.text.startsWith('B7 review')).map(one => one.owner), filed]
  }
  const early = PLAIN.since + 29 * MIN
  const late = PLAIN.since + 31 * MIN
  const each = what => {
    for (const advisor of [PARTNER, null]) assert.deepEqual([look(early, advisor), look(late, advisor)], [[false, [], []], [true, [null], []]], what)
  }
  each('no word')
  await b.sync(PLAIN.due)
  each('its word waits')
  await dropped(b, 'm1', late)
  each('its word was dropped')
})
