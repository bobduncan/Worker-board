// B1727 (entries 27 and 31 of logs/b1642-other-patterns.md): a chat's words inside the board's own History lines never count. Part 31: a
// checker's score that names an older fix ("70 of 75; fix B2 for the rest") never closes a step while its new fix is open, and never names
// the wrong fix as dropped. Part 27 (boardWordsMoves.test.mjs): a give-back, a put-down, a give or a take is read only as the board's
// whole move. Real calls on made-up stores; made-up samples only.

import assert from 'node:assert/strict'
import test from 'node:test'

import { parseItem, valueOf } from '../../src/work/item.mjs'
import { stamp } from '../../src/work/migrate.mjs'
import { appendHistory, writeItem } from '../../src/work/store.mjs'
import { acceptCardDue, fixesThrough, openFixesOf, resultCheckOf, reviewWaitOf } from '../../src/work/resultCheck.mjs'
import { WATCH_RULES } from '../../src/supervisor/rules/watch.mjs'
import { buildView } from '../../src/supervisor/view.mjs'
import { NOW, fileCheck, fresh, item, items, remove, reported } from '../qaKit.mjs'
import { queueFor } from '../queueFor.mjs'

const MIN = 60_000
const FAIL = { evidence: 'none (test)', points: ['pass: a lamp at every bench', 'fail: warm yellow light, never white'] }

/** Writes the step `id` as `state` straight into its file, with the move in its History, `ms` after the store's start. */
async function setState(store, id, state, ms = 2 * MIN) {
  const old = await item(store.dir, id)
  const head = new Map([...old.head, ['State', state], ['Since', stamp(NOW + ms)]])
  const moved = appendHistory({ ...old, head, sections: new Map(old.sections) }, 'server', `${valueOf(old, 'State')} → ${state}`, NOW + ms)
  const done = await writeItem(store.dir, moved)
  assert.equal(done.ok, true, done.why)
}

/** Writes a copy of the step `id` as a new step `newId` in `state` (a fix made beside the round's own). */
async function copyAs(store, id, newId, state) {
  const old = await item(store.dir, id)
  const done = await writeItem(store.dir, { ...old, head: new Map([...old.head, ['Id', newId], ['State', state]]), sections: new Map(old.sections) }, undefined, { expected: null })
  assert.equal(done.ok, true, done.why)
}

/**
 * A step in review with two rounds of its result check: the first failed and made fix F1, which is done; the second failed with the
 * checker's `score` (its words made by `scoreOf(F1)`) and made fix F2, which is open. `{ id, f1, f2, line }`.
 */
async function twoRounds(store, scoreOf) {
  const { id } = await reported(store)
  const first = await fileCheck(store, id, { ...FAIL, score: '60 of 75' })
  assert.equal(first.ok, true, first.why)
  const f1 = openFixesOf(id, await items(store.dir))[0]
  assert.ok(f1, 'the first check made a fix')
  await setState(store, f1, 'done')
  const score = scoreOf(f1)
  const second = await fileCheck(store, id, { ...FAIL, score })
  assert.equal(second.ok, true, second.why)
  const f2 = openFixesOf(id, await items(store.dir))[0]
  assert.ok(f2 !== undefined && f2 !== f1, 'the second check made a new fix')
  const line = ((await item(store.dir, id)).sections.get('History') ?? []).findLast(one => one.includes('result check failed'))
  assert.ok(line.includes(`score ${score}; fix ${f2} for `), line)
  return { id, f1, f2, line }
}

const SCORES = {
  once: f1 => `70 of 75; fix ${f1} for the rest`,
  twice: f1 => `x; fix ${f1} for a; fix ${f1} for b`,
  'exactly 60 characters': f1 => `70 of 75; fix ${f1} for the rest ${'x'.repeat(60)}`.slice(0, 60),
}

for (const [name, scoreOf] of Object.entries(SCORES)) {
  test(`31: a score that names the older, finished fix (${name}): the step stays in review while its new fix is open, and closes once that one is done`, async () => {
    const store = await fresh()
    try {
      const { id, f1, f2 } = await twoRounds(store, scoreOf)
      if (name === 'exactly 60 characters') assert.equal(scoreOf(f1).length, 60)
      let all = await items(store.dir)
      assert.equal(resultCheckOf(all.get(id)), 'failed')
      assert.equal(fixesThrough(all.get(id), all), false, 'its new fix is open: not through')
      const wait = reviewWaitOf(all.get(id), all, null, NOW + 10 * MIN)
      assert.deepEqual([wait.kind, wait.fix], ['fix', f2])
      // The board's own move to done (the reconciler's advance) is refused by the flow's guard.
      const closing = await store.later(10 * MIN)({ action: 'advance', id, to: 'done' })
      assert.equal(closing.ok, false, 'the board may not close it while its new fix is open')
      assert.equal(valueOf(await item(store.dir, id), 'State'), 'review')
      // Once its own fix is done, it is through: the board may close it.
      await setState(store, f2, 'done', 20 * MIN)
      all = await items(store.dir)
      assert.equal(fixesThrough(all.get(id), all), true, 'its own fix is done')
      const done = reviewWaitOf(all.get(id), all, null, NOW + 21 * MIN)
      assert.deepEqual([done.kind, done.fix], ['check', f2], 'the round\'s fix is its own, not the one the score names')
      const closed = await store.later(21 * MIN)({ action: 'advance', id, to: 'done' })
      assert.equal(closed.ok, true, closed.why)
      assert.equal(valueOf(await item(store.dir, id), 'State'), 'done')
      assert.equal(valueOf(all.get(f1), 'State'), 'done')
    } finally {
      await remove(store.dir)
    }
  })
}

test('31: the new fix is the one the line names, also when a done fix of an earlier round is named in the score; fixesThrough is false while ANY fix of the step is open', async () => {
  const store = await fresh()
  try {
    const { id, f1, f2 } = await twoRounds(store, SCORES.once)
    // A third fix made beside the round's own (a next try with `work new`, Fix of the step), and the round's own done: still open work.
    await setState(store, f2, 'done', 20 * MIN)
    let all = await items(store.dir)
    assert.equal(fixesThrough(all.get(id), all), true)
    await copyAs(store, f2, 'B900', 'refined')
    all = await items(store.dir)
    assert.deepEqual(openFixesOf(id, all), ['B900'])
    assert.equal(fixesThrough(all.get(id), all), false, 'an open fix of the step holds it, whatever the line names')
    assert.equal((await store.later(21 * MIN)({ action: 'advance', id, to: 'done' })).ok, false)
    assert.equal(valueOf(all.get(f1), 'State'), 'done')
  } finally {
    await remove(store.dir)
  }
})

test('31: the new fix dropped: the step waits on the person\'s Accept for THAT fix, never "through" by the older one', async () => {
  const store = await fresh()
  try {
    const { id, f2 } = await twoRounds(store, SCORES.once)
    await setState(store, f2, 'dropped', 5 * MIN)
    const all = await items(store.dir)
    assert.equal(fixesThrough(all.get(id), all), false, 'the older fix done does not make it through')
    const wait = reviewWaitOf(all.get(id), all, null, NOW + 60 * MIN)
    assert.deepEqual([wait.kind, wait.fix, wait.text], ['dropped', f2, `its fix ${f2} was dropped`])
    assert.equal((await store.later(60 * MIN)({ action: 'advance', id, to: 'done' })).ok, false)
  } finally {
    await remove(store.dir)
  }
})

test('31: a fix of a fix: a score of the fix\'s own check that names its older, finished fix does not close the fix, nor the step above it', async () => {
  const store = await fresh()
  try {
    const { id } = await reported(store)
    assert.equal((await fileCheck(store, id, { ...FAIL, score: '50 of 75' })).ok, true)
    const fix = openFixesOf(id, await items(store.dir))[0]
    // The fix is built and reported by its worker, and its board check passes: it waits for its own result check.
    assert.equal((await queueFor(store.dir, fix, 'Lamplighter', { now: NOW + 60_000 })).ok, true)
    assert.equal((await store.lamplighter({ action: 'take', minutes: 30, id: fix, branch: 'b-fix' })).ok, true)
    const owed = (await item(store.dir, fix)).sections.get('What we build') ?? []
    const ticks = owed.map(one => one.replace(/^-\s*/, '')).filter(one => !/^Not in it/i.test(one)).map(one => `pass: ${one}`)
    const reportedFix = await store.lamplighter({ action: 'report', id: fix, result: 'Warm light now.', merged: 'c0ffee2', points: ticks.length > 0 ? ticks : ['pass: done'] })
    assert.equal(reportedFix.ok, true, reportedFix.why)
    assert.equal((await store.server({ action: 'check', id: fix, passed: true, lines: ['work in garden', 'branch gone', 'result named'] })).ok, true)
    const fixPoints = owedPointsOf(await item(store.dir, fix))
    const failOne = { evidence: 'none (test)', points: fixPoints.map((one, at) => `${at === 0 ? 'fail' : 'pass'}: ${one}`) }
    const first = await fileCheck(store, fix, { ...failOne, score: '55 of 75' })
    assert.equal(first.ok, true, first.why)
    const g1 = openFixesOf(fix, await items(store.dir))[0]
    await setState(store, g1, 'done')
    const second = await fileCheck(store, fix, { ...failOne, score: `70 of 75; fix ${g1} for the rest` })
    assert.equal(second.ok, true, second.why)
    const all = await items(store.dir)
    const g2 = openFixesOf(fix, all)[0]
    assert.ok(g2 !== undefined && g2 !== g1)
    assert.equal(fixesThrough(all.get(fix), all), false)
    assert.equal(valueOf(all.get(fix), 'State'), 'review')
    assert.equal(valueOf(all.get(id), 'State'), 'review')
    assert.equal(fixesThrough(all.get(id), all), false)
  } finally {
    await remove(store.dir)
  }
})

/** The points a fix's check ticks: its fail texts and Makes pass lines (resultCheck.mjs `owedPoints`). */
function owedPointsOf(fix) {
  return (fix.sections.get('What we build') ?? []).map(one => one.replace(/^-\s*/, '').trim()).filter(one => one !== '' && !/^Not in it/i.test(one))
}

// ---- The second read (reviewWaitOf): the score names another step, or an older dropped fix; the step's own fix was dropped.

const lane = (name, more = {}) => ({ name, isMain: false, isLeftover: false, state: 'free', isRunning: true, session: `s-${name}`, ...more })
const droppedFixRule = WATCH_RULES.find(one => one.id === 'dropped-fix')

for (const [name, other] of Object.entries({ 'another step in progress': 'other', 'an older fix that was dropped': 'older' })) {
  test(`31, the second read: the score names ${name}, the step's own fix was dropped: its text, its wait's start, the rule dropped-fix and the Accept card go by its own fix`, async () => {
    const store = await fresh()
    try {
      const { id } = await reported(store)
      let named
      if (other === 'older') {
        assert.equal((await fileCheck(store, id, { ...FAIL, score: '60 of 75' })).ok, true)
        named = openFixesOf(id, await items(store.dir))[0]
        await setState(store, named, 'dropped', 2 * MIN)
        // Its worker reports it again, and the board's check passes: it waits for its result check anew.
        const again = await store.lamplighter({ action: 'report', id, result: 'Every path has a warm lamp now.', merged: 'c0ffee3', points: ['pass: a lamp at every bench', 'pass: warm yellow light, never white'] })
        assert.equal(again.ok, true, again.why)
        assert.equal((await store.server({ action: 'check', id, passed: true, lines: ['work in garden', 'branch gone', 'result named'] })).ok, true)
      } else {
        // B900, a step of another activity, in progress since an hour before.
        const made = await store.partner({ action: 'new', title: 'Paint the fence', activity: 'Lamps', goal: 'G3', text: 'Paint it.', summary: 'A painted fence.', size: '1 h', what: ['the fence is green', 'Not in it: the gate'] })
        named = made.result.id
        assert.equal((await queueFor(store.dir, named, 'Spare', { now: NOW + 60_000 })).ok, true)
        assert.equal((await store.spare({ action: 'take', minutes: 30, id: named, branch: 'b-fence' })).ok, true)
      }
      const filed = await fileCheck(store, id, { ...FAIL, score: `70 of 75; fix ${named} for the rest` })
      assert.equal(filed.ok, true, filed.why)
      const own = openFixesOf(id, await items(store.dir))[0]
      assert.ok(own !== undefined && own !== named)
      await setState(store, own, 'dropped', 7 * MIN)
      const all = await items(store.dir)
      const at = NOW + 90 * MIN
      const wait = reviewWaitOf(all.get(id), all, null, at)
      assert.deepEqual([wait.kind, wait.fix, wait.text], ['dropped', own, `its fix ${own} was dropped`])
      assert.equal(wait.since, NOW + 7 * MIN, 'the wait counts from its own fix\'s drop')
      // The rule dropped-fix: late by its own fix's drop (30 min), with its words.
      const board = buildView({ state: { chats: [lane('Lead', { isMain: true, state: 'working' })], today: [], limits: {}, pause: null, chatPrefix: '', readyList: null, wakeFailed: [], nobodyRuns: null }, items: all, outbox: [], repairs: [], mods: null, settings: {}, now: at })
      const found = droppedFixRule.check(board, { seen: new Map(), observed: [] })
      assert.equal(found.length, 1)
      assert.match(found[0].text, new RegExp(`^${id} in review, but its fix ${own} was dropped: nothing will close it$`))
      const early = buildView({ state: { chats: [lane('Lead', { isMain: true, state: 'working' })], today: [], limits: {}, pause: null, chatPrefix: '', readyList: null, wakeFailed: [], nobodyRuns: null }, items: all, outbox: [], repairs: [], mods: null, settings: {}, now: NOW + 7 * MIN + 20 * MIN })
      assert.deepEqual(droppedFixRule.check(early, { seen: new Map(), observed: [] }), [], 'not late 20 min after its own fix\'s drop')
      // The Accept card: due after its grace from its own fix's drop, and its words name its own fix.
      assert.equal(acceptCardDue(all.get(id), all, at), true)
      const cards = await store.later(90 * MIN)({ action: 'accept-cards' })
      assert.equal(cards.ok, true, cards.why)
      const asks = [...(await items(store.dir)).values()].filter(one => valueOf(one, 'Kind') === 'ask' && valueOf(one, 'Of') === id)
      assert.equal(asks.length, 1)
      const words = (asks[0].sections.get('Context') ?? []).join('\n') + (asks[0].sections.get('Text') ?? []).join('\n') + [...asks[0].sections.values()].flat().join('\n')
      assert.ok(words.includes(`its fix ${own} was dropped`), words)
      assert.ok(!words.includes(`its fix ${named} was dropped`))
    } finally {
      await remove(store.dir)
    }
  })
}

// ---- The early core review of B1727, findings 2 and 3.

/** Finishes the fix `fix` the way the board has it: given to the builder, taken, reported, its board check passed and its result check passed. */
async function finishFix(store, fix) {
  assert.equal((await queueFor(store.dir, fix, 'Lamplighter', { now: NOW + 60_000 })).ok, true)
  const taken = await store.lamplighter({ action: 'take', minutes: 30, id: fix, branch: `b-${fix}` })
  assert.equal(taken.ok, true, taken.why)
  const points = owedPointsOf(await item(store.dir, fix)).map(one => `pass: ${one}`)
  const reportedFix = await store.lamplighter({ action: 'report', id: fix, result: 'Warm light now.', merged: 'c0ffee4', points })
  assert.equal(reportedFix.ok, true, reportedFix.why)
  assert.equal((await store.server({ action: 'check', id: fix, passed: true, lines: ['work in garden', 'branch gone', 'result named'] })).ok, true)
  const passed = await fileCheck(store, fix, { evidence: 'none (test)', points })
  assert.equal(passed.ok, true, passed.why)
  assert.equal(valueOf(await item(store.dir, fix), 'State'), 'done')
}

const closedByFix = async (store, id) => ((await item(store.dir, id)).sections.get('History') ?? []).filter(one => /: result check passed: its fix B\d+ is done$/.test(one))

test('31, finding 2: closeFixed through real calls: a fix finished while the step\'s own fix is open leaves the step in review; its own fix finished closes it', async () => {
  const store = await fresh()
  try {
    // The score names the older, finished fix F1; F2 is the round's own fix, open; B900 another fix of the step, made beside it.
    const { id, f2 } = await twoRounds(store, SCORES.once)
    await copyAs(store, f2, 'B900', 'refined')
    await finishFix(store, 'B900')
    assert.equal(valueOf(await item(store.dir, id), 'State'), 'review', 'B900 done, F2 open: the step stays in review')
    assert.deepEqual(await closedByFix(store, id), [])
    await finishFix(store, f2)
    assert.equal(valueOf(await item(store.dir, id), 'State'), 'done', 'its own fix done: closeFixed closes it')
    assert.equal((await closedByFix(store, id)).length, 1)
    assert.match((await closedByFix(store, id))[0], new RegExp(`: result check passed: its fix ${f2} is done$`))
  } finally {
    await remove(store.dir)
  }
})

/** A step in review whose check failed with `line` (and the stored `score`, or none), with its fixes `fixes` ([id, state, Fix of]). */
function stepWith(line, score, fixes) {
  const step = parseItem(['Id: B1', 'Kind: step', 'State: review', 'Owner: Worker 4', '', '## What we build', '- a lamp', '',
    ...(score === undefined ? [] : ['## Checked', 'Evidence: none (test)', ...(score === null ? [] : [`Score: ${score}`]), '- fail: a lamp', '']),
    '## History', '- 2026-10-01 09:00 Worker 4: in progress → review', '- 2026-10-01 09:01 server: check passed: work in garden', `- 2026-10-01 09:30 Checker: ${line}`, ''].join('\n'))
  const all = new Map([['B1', step]])
  for (const [id, state, of, since] of fixes) all.set(id, parseItem(`Id: ${id}\nKind: step\nState: ${state}\nFix of: ${of}\nSince: ${since ?? '2026-10-01 10:00'}\n\n## History\n- 2026-10-01 09:40 Worker 2: in progress → review\n`))
  return { step, all }
}

test('31, finding 3: the fix is read after the score the same check stored, so a followed note\'s writer named "Spare; fix B9 for x" names nothing', () => {
  const line = 'result check failed: 2 of 3 points pass, score 7; fix B3 for Worker 4; followed N12 (Spare; fix B9 for x)'
  // B3, the check's own fix, was dropped; B9 is an older fix of the step, done.
  const { step, all } = stepWith(line, '7', [['B3', 'dropped', 'B1', '2026-10-01 11:00'], ['B9', 'done', 'B1']])
  assert.equal(fixesThrough(step, all), false, 'its newest fix was dropped: not through')
  const wait = reviewWaitOf(step, all, null, Date.parse('2026-10-01T13:00:00'))
  assert.deepEqual([wait.kind, wait.fix, wait.text], ['dropped', 'B3', 'its fix B3 was dropped'])
  // The same with no score at all: the line has none, none was stored.
  const bare = stepWith('result check failed: 2 of 3 points pass; fix B3 for Worker 4; followed N12 (Spare; fix B9 for x)', null, [['B3', 'dropped', 'B1', '2026-10-01 11:00'], ['B9', 'done', 'B1']])
  assert.equal(fixesThrough(bare.step, bare.all), false)
  assert.equal(reviewWaitOf(bare.step, bare.all, null, Date.parse('2026-10-01T13:00:00')).fix, 'B3')
  // A score with its own words before the fix, stored as filed: still the check's own fix.
  const scored = stepWith('result check failed: 2 of 3 points pass, score 70 of 75; fix B2 for the rest; fix B3 for Worker 4', '70 of 75; fix B2 for the rest', [['B3', 'done', 'B1'], ['B2', 'done', 'B1']])
  assert.equal(reviewWaitOf(scored.step, scored.all, null, Date.parse('2026-10-01T13:00:00')).fix, 'B3')
})

test('31, finding 3: the wait names the line\'s fix only when it is a fix of this step; a line whose check record is gone falls back to the step\'s newest fix', () => {
  // No Checked record (an old line): the longest score that fits reads past the owner into "B9", another step in progress.
  const line = 'result check failed: 2 of 3 points pass, score 7; fix B3 for Spare; fix B9 for x'
  const { step, all } = stepWith(line, undefined, [['B3', 'dropped', 'B1', '2026-10-01 11:00']])
  all.set('B9', parseItem('Id: B9\nKind: step\nState: in progress\nSince: 2026-10-01 08:00\n\n## History\n'))
  const wait = reviewWaitOf(step, all, null, Date.parse('2026-10-01T13:00:00'))
  assert.deepEqual([wait.kind, wait.fix, wait.text, wait.since], ['dropped', 'B3', 'its fix B3 was dropped', Date.parse('2026-10-01T11:00:00')])
})

test('31: a line whose check record is gone is read by the longest score that fits, as at first: the fix after the score\'s own "; fix B2 for"', () => {
  const line = 'result check failed: 2 of 3 points pass, score 70 of 75; fix B2 for the rest; fix B3 for Worker 4'
  const { step, all } = stepWith(line, undefined, [['B2', 'done', 'B1'], ['B3', 'dropped', 'B1', '2026-10-01 11:00']])
  assert.equal(fixesThrough(step, all), false)
  const wait = reviewWaitOf(step, all, null, Date.parse('2026-10-01T13:00:00'))
  assert.deepEqual([wait.kind, wait.fix, wait.text], ['dropped', 'B3', 'its fix B3 was dropped'])
})
