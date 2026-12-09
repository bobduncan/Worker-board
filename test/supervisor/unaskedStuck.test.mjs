// B1722: the watch rule `unasked-stuck` and the repair `unasked-note`. A step in review waits for its ask point (its checkers twice filed
// none, or named an answered one); the board's words to the partner (B1669) either never arrive (three ended) or one arrives and nothing
// follows. Before, no rule noticed: the step stood in review for good. Over time on a made-up clock, with the real delivery, outbox
// (on disk: a restart reads it anew), repair and watch rules, the loop's `noted` and the health summary; a look every 3 minutes. Made-up names.

import assert from 'node:assert/strict'
import test from 'node:test'

import { goneOf } from '../../src/supervisor/gone.mjs'
import { oddLines } from '../../src/supervisor/health.mjs'
import { stamp } from '../../src/work/migrate.mjs'
import { UNASKED_WHY } from '../../src/work/resultCheck.mjs'
import { HOUR, KEEP, KINDS, MIN, T0, ask, at, itemsOf, qa, step, world } from './unaskedFixtures.mjs'

const PLAIN = KINDS[0]
const keyOf = kind => `unasked-stuck B7 ${stamp(kind.since)}`
const HOW = { false: /see whether the partner has already taken it up/, true: /judges this point, and nothing the board allows without a new question ends this wait: the main chat tells chat 1/ }

/**
 * Looks every 3 minutes from minute `from` to `to` after `base`; `pauses` and `gaps` (the board off) as `{ from, to }` in ms, `on[minute]`
 * runs before that look. Answers the minute each incident key was first found, and how many looks found it.
 */
async function watch(w, base, from, to, { pauses = [], gaps = [], on = {} } = {}) {
  const first = new Map()
  const looks = new Map()
  for (let m = from; m <= to; m += 3) {
    const now = base + m * MIN
    if (on[m] !== undefined) await on[m](now)
    if (gaps.some(gap => now > gap.from && now < gap.to)) continue
    const pause = pauses.find(one => now >= one.from && now < one.to)
    const ended = pauses.filter(one => one.to <= now).at(-1)
    for (const one of await w.look(now, {
      pause: pause !== undefined ? { state: 'pausing', since: pause.from } : ended === undefined ? null : { state: 'running', since: ended.to, pausedSince: ended.from },
      gaps: gaps.filter(gap => gap.to <= now),
    })) {
      if (!first.has(one.key)) first.set(one.key, m)
      looks.set(one.key, (looks.get(one.key) ?? 0) + 1)
    }
  }
  return { first, looks, keys: [...first.keys()], at: key => first.get(key) }
}

/** The word of the first look is made, taken at 1 minute and typed at `typedAt` minutes after `kind.due`. */
async function typedAt(w, kind, minutes = 2) {
  await w.look(kind.due)
  await w.take(kind.due + MIN)
  await w.typed('m1', kind.due + minutes * MIN)
}
const oddOwners = (w, now) => oddLines(w.view(now), now).filter(one => one.text.startsWith('B7 review')).map(one => one.owner)

for (const kind of KINDS) {
  const key = keyOf(kind)

  test(`${kind.name}: no word yet (its chat is missing), or its word waits: no incident, no note; the health line stays unowned`, async t => {
    for (const partner of [null, undefined]) {
      const w = await world(t, kind.items())
      if (partner === null) w.partner = null
      const found = await watch(w, kind.due, 0, 12 * 60)
      assert.deepEqual([found.keys, w.notes, w.words().map(one => one[1])], [[], [], partner === null ? [] : ['waiting']])
      assert.deepEqual(oddOwners(w, kind.due + 45 * MIN), [null], 'a late line with no rule starts a sweep, as before')
    }
  })

  test(`${kind.name}: typed at 2 minutes: one incident at 63 minutes and one note to the main chat, for the 12 hours that follow`, async t => {
    const w = await world(t, kind.items())
    await typedAt(w, kind)
    assert.deepEqual(oddOwners(w, kind.due + 45 * MIN), ['unasked-stuck'], 'a word arrived: the rule can act, so the health line is its')
    const found = await watch(w, kind.due, 3, 12 * 60)
    assert.deepEqual(found.keys, [key])
    assert.equal(found.at(key), 63, 'the first look more than an hour after the word was typed')
    assert.equal(found.looks.get(key), (12 * 60 - 63) / 3 + 1, 'it stands at every look after')
    assert.equal(w.notes.length, 1)
    assert.equal(w.notes[0].at, kind.due + 63 * MIN)
    assert.match(w.notes[0].text, new RegExp(`^- B7: .*; the partner got its word 61 running minutes ago, and the step still waits\\. `))
    assert.match(w.notes[0].text, HOW[kind.answered])
    assert.match(w.notes[0].text, /no fix step, B7 is the main chat's to act on; never close the incident while B7 still waits/)
  })

  test(`${kind.name}: all three words ended without arriving: the incident at once, one note; two ended are not enough`, async t => {
    for (const slow of [false, true]) {
      const w = await world(t, kind.items())
      const END = { 1: 'dropped', 2: 'expired', 3: 'failed' }
      let now = kind.due
      for (const n of [1, 2, 3]) {
        const found = await w.look(now)
        assert.equal(found.length, 0, `${n - 1} ended: nothing yet`)
        assert.equal(w.words().at(-1)[0], n === 1 ? `unasked B7 ${stamp(kind.since)}` : `unasked B7 ${stamp(kind.since)} ${n}`)
        if (END[n] === 'dropped') await w.drop(`m${n}`, now + MIN)
        else if (END[n] === 'expired') await w.outbox.update(`m${n}`, { state: 'expired', why: 'its chat is no longer on the board', closedAt: now + MIN })
        else {
          await w.take(now + MIN)
          await w.outbox.settle('Partner', { failed: [`m${n}`], why: { [`m${n}`]: 'the prompt box was full' } }, now + MIN)
        }
        now += slow ? 20 * HOUR : MIN
      }
      assert.equal(w.notes.length, 0)
      const found = await watch(w, now, 0, 48 * 60)
      assert.deepEqual(found.keys, [key])
      assert.equal(found.at(key), 0, 'at the first look after the third ended')
      assert.equal(w.notes.length, 1)
      assert.match(w.notes[0].text, /none of the three words to the partner arrived/)
      assert.match(w.notes[0].text, HOW[kind.answered])
      assert.match(w.notes[0].text, /the words got lost: file a fix step; never close the incident while B7 still waits/)
      // The note closed the failed word first (as old-hold does), so the outbox cannot send it again when its chat is replaced.
      assert.deepEqual(w.words().map(one => one[1]), ['dropped', 'expired', 'dropped'])
    }
  })

  test(`${kind.name}: a lost wait whose last word failed closes it before the note: a new session of the partner's chat brings no copy`, async t => {
    const w = await world(t, kind.items())
    let now = kind.due
    for (const n of [1, 2, 3]) {
      await w.look(now)
      if (n < 3) await w.drop(`m${n}`, now + MIN)
      else {
        await w.take(now + MIN)
        await w.outbox.settle('Partner', { failed: ['m3'], why: { m3: 'the prompt box was full' } }, now + MIN)
      }
      now += MIN
    }
    const found = await watch(w, now, 0, 6)
    assert.deepEqual(found.keys, [key])
    assert.equal(w.notes.length, 1)
    assert.deepEqual(w.words().map(one => one[1]), ['dropped', 'dropped', 'dropped'])
    const sent = await w.outbox.revive(new Map([['Partner', 'session-2']]), now + HOUR, KEEP)
    assert.deepEqual(sent, [], 'no word comes back after the note')
    assert.equal(w.words().length, 3)
    assert.equal(w.notes.length, 1)
  })

  test(`${kind.name}: a word only taken counts from its take, for 4 hours: nothing at 3 hours, the incident at 4`, async t => {
    const w = await world(t, kind.items())
    await w.look(kind.due)
    await w.take(kind.due + MIN)
    const found = await watch(w, kind.due, 3, 12 * 60)
    assert.deepEqual(found.keys, [key])
    assert.equal(found.at(key), 243, 'the first look more than 4 hours after the take')
    assert.equal(w.notes.length, 1)
  })

  test(`${kind.name}: a word that is typed counts the hour from its typing, also when it was taken long before`, async t => {
    const w = await world(t, kind.items())
    await w.look(kind.due)
    await w.take(kind.due + MIN)
    const found = await watch(w, kind.due, 3, 5 * 60, { on: { 189: now => w.typed('m1', now - MIN) } })
    assert.equal(found.at(key), 249, 'typed at 188 minutes: an hour later')
  })

  test(`${kind.name}: a word that is copied counts as one that arrived, with the hour`, async t => {
    const w = await world(t, kind.items())
    await w.look(kind.due)
    await w.outbox.update('m1', { state: 'copied' })
    const found = await watch(w, kind.due, 3, 4 * 60)
    assert.deepEqual(found.keys, [key])
    assert.ok(found.at(key) <= 66, `${found.at(key)}`)
  })

  test(`${kind.name}: a word that went again as a copy stands for the first: no incident while it waits; counted from the copy's typing`, async t => {
    const w = await world(t, kind.items())
    await w.look(kind.due)
    await w.take(kind.due + MIN)
    await w.outbox.settle('Partner', { failed: ['m1'], why: { m1: 'the prompt box was full' }, session: 'old-session' }, kind.due + 2 * MIN)
    await w.outbox.revive(new Map([['Partner', 'new-session']]), kind.due + 3 * MIN, { messageMs: 10 * MIN, answerMs: 48 * HOUR }, { newId: () => 'copy' })
    assert.deepEqual(w.words().map(one => one[1]), ['failed', 'waiting'])
    const found = await watch(w, kind.due, 3, 6 * 60, { on: { 120: now => w.take(now).then(() => w.typed('copy', now)) } })
    assert.equal(found.at(key), 183, 'an hour after the copy was typed at 120 minutes, not after the first word')
    assert.equal(w.notes.length, 1)
  })

  test(`${kind.name}: a failed word with its copy and later words: three words in all, not three that ended (a copy is no lost word)`, async t => {
    const w = await world(t, kind.items())
    await w.look(kind.due)
    await w.take(kind.due + MIN)
    await w.outbox.settle('Partner', { failed: ['m1'], why: { m1: 'the prompt box was full' }, session: 'old-session' }, kind.due + 2 * MIN)
    await w.outbox.revive(new Map([['Partner', 'new-session']]), kind.due + 3 * MIN, { messageMs: 10 * MIN, answerMs: 48 * HOUR }, { newId: () => 'copy' })
    await w.drop('copy', kind.due + 4 * MIN)
    assert.equal((await w.look(kind.due + 6 * MIN)).length, 0)
    await w.drop('m2', kind.due + 7 * MIN)
    assert.deepEqual(w.words().map(one => one[1]), ['failed', 'dropped', 'dropped'], 'the words: m1 (failed, its copy stands for it), the copy, the second')
    assert.equal((await w.look(kind.due + 9 * MIN)).length, 0, 'two tries in all: the third word goes')
    assert.equal(w.words().length, 4)
    await w.drop('m3', kind.due + 10 * MIN)
    const found = await w.look(kind.due + 12 * MIN)
    assert.deepEqual(found.map(one => one.key), [key])
  })

  test(`${kind.name}: the settings name another partner meanwhile: the word that arrived stands, one incident`, async t => {
    const w = await world(t, kind.items())
    await typedAt(w, kind)
    const found = await watch(w, kind.due, 3, 4 * 60, { on: { 30: () => { w.partner = { name: 'Coach', state: 'free', isRunning: true } } } })
    assert.deepEqual(found.keys, [key])
    assert.equal(found.at(key), 63)
    assert.deepEqual(w.words().map(one => one[1]), ['delivered'])
    assert.equal(w.notes.length, 1)
  })

  const base = kind.due
  const hour = (pauses, gaps = [], to = 12 * 60) => async t => {
    const w = await world(t, kind.items())
    await typedAt(w, kind)
    const found = await watch(w, base, 3, to, { pauses: pauses.map(([from, end]) => ({ from: base + from * MIN, to: base + end * MIN })), gaps: gaps.map(([from, end]) => ({ from: base + from * MIN, to: base + end * MIN })) })
    return { w, found }
  }
  test(`${kind.name}: pauses and the board off do not count, and nothing is filed while the person pauses`, async t => {
    for (const [what, pauses, gaps, minute] of [
      ['a pause from 30 to 150: the hour begins again when it ends', [[30, 150]], [], 213],
      ['a pause that spans the hour (50 to 150)', [[50, 150]], [], 213],
      ['a pause after the hour (90 to 150): it was found at 63 already', [[90, 150]], [], 63],
      ['two pauses (30 to 60 and 100 to 160): not stuck at either (28 and 40 running minutes), so the hour begins again at 160', [[30, 60], [100, 160]], [], 222],
      ['two pauses within the hour (10 to 70 and 75 to 80): 13 running minutes only, the hour begins again at 80, no early incident and note', [[10, 70], [75, 80]], [], 141],
      ['the board off from 30 to 630 minutes', [], [[30, 630]], 663],
    ]) {
      const { w, found } = await hour(pauses, gaps, 24 * 60)(t)
      assert.deepEqual([what, found.keys], [what, [keyOf(kind)]])
      assert.equal(found.at(keyOf(kind)), minute, what)
      assert.equal(w.notes.length, 1, what)
      if (pauses.length > 0 && minute > 63) assert.ok(w.notes[0].at >= base + pauses[0][1] * MIN, 'no note while the person pauses')
    }
    const { found } = await hour([[90, 150]])(t)
    // Not at the pause itself (90 to 147); it was stuck when the pause began, so it stands on at once after it, under the same key.
    assert.equal(found.looks.get(keyOf(kind)), (12 * 60 - 63) / 3 + 1 - 20)
  })

  test(`${kind.name}: a restart at any point: the same minute, one incident, one note`, async t => {
    for (const minute of [9, 30, 63, 66, 120]) {
      const w = await world(t, kind.items())
      await typedAt(w, kind)
      const found = await watch(w, kind.due, 3, 4 * 60, { on: { [minute]: async now => { await w.restart(now); w.newRunner() } } })
      assert.deepEqual([minute, found.keys], [minute, [key]])
      assert.equal(found.at(key), 63, `a restart at ${minute}`)
      assert.equal(w.notes.length, 1, `a restart at ${minute}`)
    }
  })

  test(`${kind.name}: a note that was not filed goes at the next look, once, also over a restart`, async t => {
    for (const restart of [false, true]) {
      const w = await world(t, kind.items())
      await typedAt(w, kind)
      w.noteFails = 2
      const found = await watch(w, kind.due, 3, 4 * 60, restart ? { on: { 66: async now => { await w.restart(now); w.newRunner() } } } : {})
      assert.deepEqual(found.keys, [key])
      assert.equal(found.at(key), 63)
      assert.deepEqual(w.notes.map(one => one.at), [kind.due + 69 * MIN], `${restart}: two failed writes, the third look files it`)
    }
  })

  test(`${kind.name}: the wait ends before the hour: nothing; after the incident: it closes by itself, the note stays the only one`, async t => {
    const ends = [
      ['the step is done', items => items.set('B7', step(T0, { state: 'done' }))],
      ['its ask is filed', items => items.set('Q9', ask('Q9', 'open', kind.due + 40 * MIN))],
      ['the step is in progress again', items => items.set('B7', step(T0, { state: 'in progress' }))],
    ]
    for (const [what, end] of ends) {
      const early = await world(t, kind.items())
      await typedAt(early, kind)
      const none = await watch(early, kind.due, 3, 6 * 60, { on: { 45: () => end(early.items) } })
      assert.deepEqual([what, none.keys, early.notes], [what, [], []])
      const late = await world(t, kind.items())
      await typedAt(late, kind)
      const some = await watch(late, kind.due, 3, 6 * 60, { on: { 90: () => end(late.items) } })
      assert.deepEqual([what, some.keys], [what, [key]])
      assert.equal(some.looks.get(key), (90 - 63) / 3, `${what}: found at 63 to 87, then gone`)
      assert.equal(late.notes.length, 1, what)
    }
  })
}

test('a wait that ends and another that begins is another wait: a new incident and a new note', async t => {
  const w = await world(t, PLAIN.items())
  await typedAt(w, PLAIN)
  const second = T0 + 2 * HOUR
  const found = await watch(w, PLAIN.due, 3, 8 * 60, {
    on: {
      // The check of two hours later leaves the point again: the same kind of wait, another start; its word is made and typed.
      150: async now => { w.items.set('B7', step(second)); await w.look(now); await w.take(now + MIN); await w.typed('m2', now + 2 * MIN) },
    },
  })
  const next = `unasked-stuck B7 ${at(second + 30 * MIN)}`
  assert.deepEqual(found.keys, [keyOf(PLAIN), next])
  assert.equal(found.at(keyOf(PLAIN)), 63)
  assert.equal(found.at(next), 213, 'an hour after the second word was typed at 152 minutes')
  assert.equal(w.notes.length, 2)
  assert.notEqual(w.notes[0].at, w.notes[1].at)
})

test('two steps wait at once: each its own incident and note, at its own minute', async t => {
  const w = await world(t, itemsOf(step(), qa(UNASKED_WHY), step(T0, { id: 'B9' }), qa(UNASKED_WHY, T0 - 5 * MIN, { id: 'B10', checks: 'B9' })))
  await w.look(PLAIN.due)
  assert.deepEqual(w.words().map(one => one[0]), [`unasked B7 ${stamp(PLAIN.since)}`, `unasked B9 ${stamp(PLAIN.since)}`])
  await w.take(PLAIN.due + MIN)
  await w.typed('m1', PLAIN.due + 2 * MIN)
  await w.typed('m2', PLAIN.due + 20 * MIN)
  const found = await watch(w, PLAIN.due, 3, 4 * 60)
  assert.deepEqual([found.at(keyOf(PLAIN)), found.at(`unasked-stuck B9 ${stamp(PLAIN.since)}`)], [63, 81])
  assert.deepEqual(w.notes.map(one => one.text.slice(2, 4)), ['B7', 'B9'])
})

test('who owns the health line: the rule when a word arrived or all three are spent; else nobody, as before', async t => {
  const now = PLAIN.due + 45 * MIN
  const w = await world(t, PLAIN.items())
  assert.deepEqual(oddOwners(w, now), [null], 'no word yet')
  await w.look(PLAIN.due)
  assert.deepEqual(oddOwners(w, now), [null], 'its word waits')
  await w.drop('m1', PLAIN.due + MIN)
  assert.deepEqual(oddOwners(w, now), [null], 'one dropped')
  await w.look(PLAIN.due + 2 * MIN)
  assert.deepEqual(oddOwners(w, now), [null], 'its second waits')
  await w.drop('m2', PLAIN.due + 3 * MIN)
  await w.look(PLAIN.due + 4 * MIN)
  await w.drop('m3', PLAIN.due + 5 * MIN)
  assert.deepEqual(oddOwners(w, now), ['unasked-stuck'], 'all three ended')
  const taken = await world(t, PLAIN.items())
  await taken.look(PLAIN.due)
  await taken.take(PLAIN.due + MIN)
  assert.deepEqual(oddOwners(taken, now), ['unasked-stuck'], 'taken, not typed yet')
})

test('the incident and the note are one text, and the two kinds of wait say different things', async t => {
  const said = []
  for (const kind of KINDS) {
    const w = await world(t, kind.items())
    await typedAt(w, kind)
    const [incident] = await w.look(kind.due + 90 * MIN)
    assert.match(incident.evidence, /; its word was typed at \d\d:\d\d\. /)
    assert.ok(incident.evidence.endsWith(w.notes[0].text.slice(w.notes[0].text.indexOf('. ') + 2)), 'the same who-acts words')
    said.push(incident.evidence.replace(/B7's wait began at [\d: -]+; its word was typed at \d\d:\d\d\. /, ''))
  }
  assert.notEqual(said[0], said[1])
})

test('a pause that ends: the incident never goes gone and comes back inside one wait (the gone clock of an hour, gone.mjs)', async t => {
  for (const [what, pause, standsOn] of [['stuck when the pause began (90 to 150)', [90, 150], true], ['not yet stuck (30 to 150): the hour begins again', [30, 150], false]]) {
    const w = await world(t, PLAIN.items())
    await typedAt(w, PLAIN)
    let lastSeen = null
    let runs = {}
    const base = PLAIN.due
    const pauses = [{ from: base + pause[0] * MIN, to: base + pause[1] * MIN }]
    const gone = []
    for (let m = 3; m <= 6 * 60; m += 3) {
      const now = base + m * MIN
      const inPause = now >= pauses[0].from && now < pauses[0].to
      const found = await w.look(now, {
        pause: inPause ? { state: 'pausing', since: pauses[0].from } : now >= pauses[0].to ? { state: 'running', since: pauses[0].to, pausedSince: pauses[0].from } : null,
      })
      runs = w.answer.runs
      if (found.length > 0) lastSeen = now
      if (lastSeen !== null && goneOf({ incident: { lastSeen }, runs: runs['unasked-stuck'], now, gaps: [] }).gone) gone.push(m)
      if (m === 210 && standsOn) assert.equal(found.length, 1, what)
      // The first look after the pause: its words read the hour it had, not the 0 minutes since the pause ended.
      if (m === 150 && standsOn) assert.match(found[0].text, /its word 60 running minutes ago/, what)
    }
    // Stuck before the pause: never gone. Not yet stuck: no incident before the pause, so nothing to go gone, and one from 213.
    assert.deepEqual([what, gone], [what, []])
    assert.equal(w.notes.length, 1, what)
  }
})
