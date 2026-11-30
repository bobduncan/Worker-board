// B1629 (2026-11-30 15:29: the partner refined two steps in review, B1582 and B1567, to change one agreed point; the refine
// took their points away until `refined`, their Standard was "none", and the board closed both with no result check): the old
// points stay until `refined` writes the new ones, `refine` and `refined` refuse a reported step, and a report fixes whether its
// step owes a result check, so no later edit of the points or the Standard takes that check away. Made-up samples only.

import assert from 'node:assert/strict'
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'

import { workApi } from '../../src/work/api.mjs'
import { DEFAULT_FLOW } from '../../src/work/flow.mjs'
import { validateHead, valueOf } from '../../src/work/item.mjs'
import { itemOfStep } from '../../src/work/read.mjs'
import { reconcile } from '../../src/work/reconcile.mjs'
import { agreedPoints, gitCheckPassed, hasTriedBefore, needsResultCheck, owesResultCheck, reportOwes, resultCheckOf, reviewWaitOf } from '../../src/work/resultCheck.mjs'
import { readStore, share } from '../../src/work/store.mjs'
import { findStuck } from '../../src/supervisor/rules/repair.mjs'
import { queueFor } from '../queueFor.mjs'
import { LAMP, NOW, fileCheck, fresh, item, items, openQa, remove, reported, takeQa } from '../qaKit.mjs'

// B917: these tests edit store files by hand and read at once; on the board a hand edit shows within share.ms.
share.ms = 0

const MIN = 60_000
const NONE = 'none (a rule of the board, no look)'
const LAMP_NONE = { ...LAMP, standard: NONE }
const POINTS = ['- a lamp at every bench', '- warm yellow light, never white', '- Not in it: new paths']
const PASSES = { evidence: 'none (no look)', points: ['pass: a lamp at every bench', 'pass: warm yellow light, never white'] }
const FAILS = { evidence: 'none (no look)', points: ['fail: a lamp at every bench', 'pass: warm yellow light, never white'] }
const ROUND_TWO = { action: 'refine', summary: 'Every path has a warm lamp, the gate too.' }
const ASKED = 'Two lamps at the gate? A: two B: one. Advised: A — it is wide'
const history = one => one.sections.get('History') ?? []
const said = async (store, id) => history(await item(store.dir, id)).map(one => one.replace(/^- \S+ \S+ /, ''))
const state = async (store, id) => valueOf(await item(store.dir, id), 'State')
const pointsOf = async (store, id) => (await item(store.dir, id)).sections.get('What we build')
const wait = async (store, id) => reviewWaitOf(await item(store.dir, id), await items(store.dir))?.kind ?? null
const ok = done => {
  assert.equal(done.ok, true, done.why)
  return done
}
async function withStore(work, more) {
  const store = await fresh(more)
  try {
    await work(store)
  } finally {
    await remove(store.dir)
  }
}

/** The board's refresh: the reconciler reads the store anew from its files, and the board makes each move it names. */
async function refresh(store, { hasPartner = true } = {}) {
  const made = []
  for (let pass = 0; pass < 4; pass += 1) {
    const read = await readStore(store.dir)
    const plan = reconcile({ store: read, flow: read.flow, lanes: [], now: NOW + 10 * MIN, times: { graceMs: 10 * MIN, askMs: 60 * MIN, idleMs: 30 * MIN }, prefix: '', hasPartner })
    for (const move of plan.moves) if ((await store.server({ action: 'advance', id: move.id, to: move.to })).ok) made.push(`${move.id} ${move.to}`)
    if (plan.moves.length === 0) break
  }
  return made
}

/** The step's file changed by hand, as an editor would. */
async function byHand(store, id, ...changes) {
  const file = join(store.dir, `${id}.md`)
  let text = await readFile(file, 'utf8')
  for (const change of changes) {
    const next = change(text)
    assert.notEqual(next, text, 'the hand edit changes the file')
    text = next
  }
  await writeFile(file, text)
}
const without = name => text => text.replace(new RegExp(`\\n## ${name}\\n[\\s\\S]*?(?=\\n## |$)`), '')
/** What a refine of a step in review left in its file on 2026-11-30: its points gone, its block in an open round. */
const emptied = text => without('What we build')(text).replace(/\n {2}What we build:\n(?: {2}- .*\n)+/, '\n').replace('Refined: ready', 'Refined: open')
/** A file from before B1629: without the report's record. */
const oldFile = text => text.replace(/^- .* server: owes (?:a|no) result check.*\n/gm, '')
/** Lines added at the end of the file's History (it need not be its last section). */
const withHistory = (time, ...lines) => text => text.replace(/\n## History\n(?:- .*\n)+/, found => `${found}${lines.map(one => `- 2026-10-27 ${time} ${one}\n`).join('')}`)
const noStandard = text => text.replace('\n## Standard\nlamp look · pictures/lamp.png · target 75\n', `\n## Standard\n${NONE}\n`).replace('  Standard: lamp look · pictures/lamp.png · target 75\n', `  Standard: ${NONE}\n`)

/** The kept points as a chat's record shows them in an open round 2. */
const KEPT_SECTION = `## Agreed points from the last round (round 2 is open; the report and its check go by these until refined)\n${POINTS.join('\n')}`

/** Every file of the store as it stands. */
async function files(dir) {
  const names = (await readdir(dir)).filter(one => one.endsWith('.md')).sort()
  return Object.fromEntries(await Promise.all(names.map(async name => [name, await readFile(join(dir, name), 'utf8')])))
}

/** A step of `lamp` given to the Lamplighter and taken: in progress. */
async function atWork(store, lamp = LAMP_NONE) {
  const { result: { id } } = ok(await store.partner(lamp))
  await queueFor(store.dir, id, 'Lamplighter', { now: NOW + MIN })
  ok(await store.lamplighter({ action: 'take', minutes: 30, id, branch: 'b-lamps' }))
  return id
}
/** The builder reports it, with every point ticked (a board that wants a self-check reads them, this one leaves them). */
const TICKED = { points: [...PASSES.points, 'pass: the old paths stay', 'pass: the gate too'], score: '80 of 75' }
const report = (store, id, ms = MIN) => store.later(ms, 'Lamplighter')({ action: 'report', id, result: 'Every path has a warm lamp.', merged: 'c0ffee1', ...TICKED })
const check = (store, id, passed = true) => store.server({ action: 'check', id, passed, lines: passed ? ['work in garden'] : ['the branch is still there'] })
/** A step with no points and the Standard "none": it needs no result check. */
async function plain(store) {
  const id = await atWork(store)
  await byHand(store, id, without('What we build'), text => text.replace(/\n {2}What we build:\n(?: {2}- .*\n)+/, '\n'))
  return id
}

// ---- the real case ----

test('the real case: a refine of a step in review, its check task at work, never closes it', () => withStore(async store => {
  const { id } = await reported(store, { lamp: LAMP_NONE })
  await takeQa(store, valueOf(await openQa(store.dir, id), 'Id'))
  await store.partner({ ...ROUND_TWO, id })
  assert.deepEqual(await refresh(store), [], 'the refresh closes nothing')
  // What that refine left in the file, also when something else leaves it.
  await byHand(store, id, emptied)
  assert.deepEqual(await refresh(store), [], 'the refresh closes nothing with the points gone')
  assert.equal(await state(store, id), 'review')
  assert.equal((await said(store, id)).some(one => /result check passed/.test(one)), false)
  assert.equal(valueOf(await openQa(store.dir, id), 'State'), 'in progress')
}))

test('the real case in a fix chain: neither the fix nor the step it fixes, never refined, closes', () => withStore(async store => {
  const { id } = await reported(store, { lamp: LAMP_NONE })
  const { result: { fix } } = ok(await fileCheck(store, id, FAILS))
  await queueFor(store.dir, fix, 'Lamplighter', { now: NOW + MIN })
  ok(await store.lamplighter({ action: 'take', minutes: 30, id: fix, branch: 'b-fix' }))
  ok(await report(store, fix))
  ok(await check(store, fix))
  await takeQa(store, valueOf(await openQa(store.dir, fix), 'Id'))
  await store.partner({ ...ROUND_TWO, id: fix })
  assert.deepEqual(await refresh(store), [], 'the refresh closes neither')
  await byHand(store, fix, emptied)
  assert.deepEqual(await refresh(store), [], 'the refresh closes neither with the points gone')
  assert.deepEqual([await state(store, fix), await state(store, id)], ['review', 'review'])
  // Its check passes: the fix is done, and closes the step it fixes, as before.
  ok(await store.checker({ action: 'checked', id: fix, evidence: 'none (no look)', points: ['pass: a lamp at every bench', 'pass: Makes pass: a lamp at every bench'] }))
  assert.deepEqual([await state(store, fix), await state(store, id)], ['done', 'done'])
  assert.ok((await said(store, id)).includes(`server: result check passed: its fix ${fix} is done`))
}))

// ---- the kept points ----

test('refine keeps the old points in the file until refined, and never shows them as the new round\'s', () => withStore(async store => {
  const id = await atWork(store)
  const first = ok(await store.lamplighter({ action: 'next' })).result.text
  assert.match(first, /## What we build\n- a lamp at every bench/)
  const answer = ok(await store.partner({ ...ROUND_TWO, id }))
  assert.deepEqual(await pointsOf(store, id), POINTS, 'the file keeps them')
  assert.deepEqual(agreedPoints(await item(store.dir, id)).length, 3)
  // Its holder is judged by them: the window, the refine's answer and what the worker reads (next, take, a block) show them, under
  // their own label, never as this round's "What we build".
  const work = async () => ({ ok: true, items: await items(store.dir) })
  assert.deepEqual(itemOfStep(await work(), id).what, [])
  assert.deepEqual(itemOfStep(await work(), id).kept, { title: 'Agreed points from the last round', note: 'round 2 is open; the report and its check go by these until refined', lines: ['a lamp at every bench', 'warm yellow light, never white', 'Not in it: new paths'] })
  for (const [how, text] of [
    ['refine', answer.result.text],
    ['next', ok(await store.lamplighter({ action: 'next' })).result.text],
    ['take', ok(await store.lamplighter({ action: 'take', minutes: 30, id })).result.text],
    ['block', ok(await store.keeper({ action: 'block', id, on: 'B1' })).result.text],
  ]) {
    assert.ok(text.includes(KEPT_SECTION), `${how}: ${text}`)
    assert.doesNotMatch(text, /## What we build/, how)
  }
  ok(await store.partner({ action: 'refined', id, what: ['a lamp at the gate'], size: '1 h' }))
  assert.deepEqual(await pointsOf(store, id), ['- a lamp at the gate'])
  assert.deepEqual([itemOfStep(await work(), id).what, itemOfStep(await work(), id).kept], [['a lamp at the gate'], null])
  assert.doesNotMatch(ok(await store.lamplighter({ action: 'next' })).result.text, /Agreed points from the last round/)
  assert.match(ok(await store.lamplighter({ action: 'next' })).result.text, /## What we build\n- a lamp at the gate/)
}))

test('nobody holds it yet (new, refined, queued): no kept point is shown; from its take on they are, until it is done', () => withStore(async store => {
  const { result: { id } } = ok(await store.partner(LAMP_NONE))
  const shown = async () => itemOfStep({ ok: true, items: await items(store.dir) }, id)
  assert.equal(await state(store, id), 'refined')
  assert.doesNotMatch(ok(await store.partner({ ...ROUND_TWO, id })).result.text, /a lamp at every bench/)
  assert.deepEqual([(await shown()).what, (await shown()).kept], [[], null])
  await queueFor(store.dir, id, 'Lamplighter', { now: NOW + MIN })
  assert.doesNotMatch(ok(await store.lamplighter({ action: 'next' })).result.text, /a lamp at every bench/)
  assert.equal((await shown()).kept, null)
  await byHand(store, id, text => text.replace('State: queued', 'State: new'))
  assert.equal((await shown()).kept, null)
  await byHand(store, id, text => text.replace('State: new', 'State: queued'))
  assert.ok(ok(await store.lamplighter({ action: 'take', minutes: 30, id, branch: 'b-lamps' })).result.text.includes(KEPT_SECTION))
  assert.deepEqual(await pointsOf(store, id), POINTS)
  for (const held of ['taken', 'waiting on you', 'in line']) {
    await byHand(store, id, text => text.replace(/^State: .*$/m, `State: ${held}`))
    assert.equal((await shown()).kept.lines.length, 3, held)
  }
  await byHand(store, id, text => text.replace(/^State: .*$/m, 'State: in progress'))
  // Reported, it is refined no more: its check goes by them for good.
  ok(await report(store, id))
  assert.deepEqual([(await shown()).kept.note, (await shown()).what], ['round 2 is open; the report and its check go by these', []])
  ok(await store.person({ action: 'tick', id }))
  assert.equal((await shown()).kept.lines.length, 3)
}))

test('a step never refined has no points, and its first round gives it none', () => withStore(async store => {
  ok(await store.partner({ ...ROUND_TWO, id: 'B1' }))
  assert.equal((await item(store.dir, 'B1')).sections.has('What we build'), false)
  assert.deepEqual(itemOfStep({ ok: true, items: await items(store.dir) }, 'B1').what, [])
}))

test('the person\'s answers, their Accept as refined and Autopilot\'s advice keep the old points too', () => withStore(async store => {
  for (const way of ['refine-answer', 'refine-accept', 'autopilot']) {
    const id = await atWork(store, { ...LAMP_NONE, title: `Light the garden lamps (${way})` })
    ok(await store.partner({ ...ROUND_TWO, id, questions: [ASKED] }))
    const done = way === 'autopilot' ? await store.server({ action: 'autopilot', on: true })
      : await store.person({ action: way, id, ...(way === 'refine-answer' ? { answers: [{ index: 0, answer: 'A: two' }], feedback: 'Warm ones.' } : {}) })
    ok(done)
    if (way === 'autopilot') assert.deepEqual(done.result.refines.map(one => one.step), [id])
    assert.deepEqual(await pointsOf(store, id), POINTS, way)
    assert.deepEqual(itemOfStep({ ok: true, items: await items(store.dir) }, id).what, [], way)
    ok(await report(store, id))
    ok(await check(store, id))
    assert.equal(await state(store, id), 'review', way)
  }
}))

test('a fix made open shows its own points; kept points never name the ways tried before', () => {
  const lines = { head: new Map([['Refined', 'open']]), sections: new Map([['What we build', ['- Tried before: a wider brush, 66 of 75']], ['Refined', ['  Refined (round 2, by Partner, 2026-10-27 09:01):', '  Summary: Another way.']]]) }
  assert.equal(hasTriedBefore(lines), false, 'the old round\'s words are not this round\'s')
  const own = { ...lines, sections: new Map([...lines.sections, ['Refined', ['  Refined (2026-10-27 09:01; open):', '  What we build:', '  - Tried before: a wider brush, 66 of 75']]]) }
  assert.equal(hasTriedBefore(own), true)
  assert.equal(hasTriedBefore({ ...lines, head: new Map([['Refined', 'ready']]) }), true, 'a ready step\'s points are its own')
  const work = { ok: true, items: new Map([['B9', { head: new Map([['Id', 'B9'], ['Kind', 'step'], ['State', 'new'], ['Refined', 'open']]), sections: own.sections }]]) }
  assert.equal(itemOfStep(work, 'B9').what.length, 1)
})

// ---- the refusals ----

test('refine and refined refuse a step in review before anything is written, and say what to do instead', () => withStore(async store => {
  const id = await atWork(store)
  ok(await store.partner({ ...ROUND_TWO, id, questions: [ASKED] }))
  ok(await report(store, id))
  ok(await check(store, id))
  const qa = valueOf(await openQa(store.dir, id), 'Id')
  const before = await files(store.dir)
  const refusal = who => `${id} is in review: a reported step is not refined, because its result check reads the points it was built to. Nothing changed. Write the change in a work note of ${id} (work note, to main, of ${id}) and tell ${who}.`
  const round = { ...ROUND_TWO, id, questions: ['One lamp or two? Advised: A — two'] }
  assert.deepEqual(await store.partner(round), { ok: false, status: 409, why: refusal(`the worker that gets its check task (${qa})`) })
  assert.deepEqual(await store.partner({ action: 'refined', id, what: ['a lamp at the gate'], size: '1 h' }), { ok: false, status: 409, why: refusal(`the worker that gets its check task (${qa})`) })
  // Not one file changed: no step, no question made or withdrawn.
  assert.deepEqual(await files(store.dir), before)
  // Answered, `refined` would go through but for the review.
  ok(await store.person({ action: 'refine-answer', id, answers: [{ index: 0, answer: 'A: two' }], feedback: '' }))
  assert.deepEqual(await pointsOf(store, id), POINTS, 'the person\'s answer is taken, and keeps the points')
  assert.deepEqual(await refresh(store), [])
  await takeQa(store, qa)
  const held = await files(store.dir)
  assert.deepEqual(await store.partner({ action: 'refined', id, what: ['a lamp at the gate'], size: '1 h' }), { ok: false, status: 409, why: refusal(`Checker, who holds its check task (${qa})`) })
  assert.deepEqual(await files(store.dir), held)
}))

test('the refusal of a step that waits for its fix names who is at the last open fix, as it gets no check task of its own', () => withStore(async store => {
  const { id } = await reported(store, { lamp: LAMP_NONE })
  const { result: { fix } } = ok(await fileCheck(store, id, FAILS))
  const told = async () => (await store.partner({ ...ROUND_TWO, id })).why.match(/ and tell (.*)\.$/)[1]
  assert.equal(await told(), `the worker that gets the check task of its fix ${fix}`)
  await queueFor(store.dir, fix, 'Lamplighter', { now: NOW + MIN })
  ok(await store.lamplighter({ action: 'take', minutes: 30, id: fix, branch: 'b-fix' }))
  assert.equal(await told(), `Lamplighter, who builds its fix ${fix}`)
  ok(await report(store, fix))
  ok(await check(store, fix))
  const qa = valueOf(await openQa(store.dir, fix), 'Id')
  assert.equal(await told(), `the worker that gets the check task of its fix ${fix} (${qa})`)
  // B1567's own state: its fix in review, with a checker at it.
  await takeQa(store, qa)
  assert.equal(await told(), `Checker, who holds the check task of its fix ${fix} (${qa})`)
}))

test('refine and refined refuse a step in the go-live line too, and no other state', () => withStore(async store => {
  const id = await atWork(store)
  const flow = { ...DEFAULT_FLOW, step: { ...DEFAULT_FLOW.step, states: [...new Set([...DEFAULT_FLOW.step.states, 'in line'])] } }
  await writeFile(join(store.dir, 'flow.json'), JSON.stringify(flow))
  await byHand(store, id, text => text.replace('State: in progress', 'State: in line'))
  const before = await files(store.dir)
  for (const body of [{ ...ROUND_TWO, id }, { action: 'refined', id, what: ['a lamp at the gate'], size: '1 h' }]) {
    const refused = await store.partner(body)
    assert.deepEqual([refused.ok, refused.status], [false, 409], body.action)
    assert.match(refused.why, new RegExp(`^${id} is in line: a reported step is not refined, .*tell the worker that gets its check task\\.$`))
  }
  assert.deepEqual(await files(store.dir), before)
  await byHand(store, id, text => text.replace('State: in line', 'State: in progress'))
  ok(await store.partner({ ...ROUND_TWO, id }))
  ok(await store.partner({ action: 'refined', id, what: ['a lamp at the gate'], size: '1 h' }))
}))

// ---- the record ----

test('a report writes whether its step owes a result check, right before its board check', () => withStore(async store => {
  const id = await atWork(store)
  ok(await report(store, id))
  assert.deepEqual((await said(store, id)).slice(-2), ['server: owes a result check: 2 agreed points', 'server: check pending'])
  const none = await plain(store)
  ok(await report(store, none))
  assert.equal((await said(store, none)).at(-2), 'server: owes no result check: no agreed points and no Standard to check')
  const look = await atWork(store, { ...LAMP, standard: 'lamp look · pictures/lamp.png · target 75' })
  await byHand(store, look, without('What we build'), text => text.replace(/\n {2}What we build:\n(?: {2}- .*\n)+/, '\n'))
  ok(await report(store, look))
  assert.equal((await said(store, look)).at(-2), 'server: owes a result check: its Standard asks for it')
}))

test('no edit after the report takes the owed check away: points emptied, or replaced by none, or the Standard set to none', () => withStore(async store => {
  const edits = {
    'the points emptied': [emptied],
    'only a "Not in it" left': [text => text.replace('- a lamp at every bench\n- warm yellow light, never white\n- Not', '- Not')],
    'the Standard set to none': [emptied, noStandard],
  }
  for (const [what, changes] of Object.entries(edits)) {
    const lamp = { ...LAMP, title: `Light the lamps: ${what}`, standard: changes.length === 2 ? 'lamp look · pictures/lamp.png · target 75' : NONE }
    const id = await atWork(store, lamp)
    ok(await report(store, id))
    ok(await check(store, id))
    await byHand(store, id, ...changes)
    assert.deepEqual(await refresh(store), [], what)
    assert.equal(await wait(store, id), 'check', what)
    // The board's check run again closes nothing either.
    ok(await store.person({ action: 'recheck', id }))
    ok(await check(store, id))
    assert.equal(await state(store, id), 'review', what)
  }
}))

test('an owed check stays off a step that owed none at its report, whatever is written into it later', () => withStore(async store => {
  const id = await plain(store)
  ok(await report(store, id))
  await byHand(store, id, text => text.replace('\n## History\n', '\n## What we build\n- a lamp at the gate\n\n## History\n'))
  assert.equal(owesResultCheck(await item(store.dir, id), await items(store.dir)), false)
  ok(await check(store, id))
  assert.equal(await state(store, id), 'done')
  assert.equal(await openQa(store.dir, id), null)
}))

test('a chat\'s own words with an arrow are no hand-in: the record and a passed check stand', () => withStore(async store => {
  const words = ['delete the branch, then report again (review → review)', 'waits for its check; a failed point → review again', 'after the merge it goes in progress → in line', 'in progress → review']
  // Its board check failed, so it has no check task: only the record says that it owes its check.
  const { id } = await reported(store, { gitPassed: false, lamp: LAMP_NONE })
  assert.equal(await openQa(store.dir, id), null)
  await byHand(store, id, emptied)
  const owes = async () => owesResultCheck(await item(store.dir, id), await items(store.dir))
  for (const next of words) {
    for (const commit of ['none', '8b01e129']) {
      ok(await store.lamplighter({ action: 'step', id, commit, next }))
      assert.ok((await said(store, id)).at(-1).endsWith(next), 'the words stand in its History')
      assert.equal(await owes(), true, next)
    }
  }
  // Words only before the arrow, but more than the new state after it: no line of a move either.
  await byHand(store, id, withHistory('09:02', 'Lamplighter: a failed point → review again', 'Lamplighter: it goes → in line soon'))
  assert.equal(await owes(), true)
  ok(await check(store, id))
  assert.deepEqual(await refresh(store), [])
  assert.deepEqual([await state(store, id), await wait(store, id)], ['review', 'check'])
  await byHand(store, id, withHistory('14:30', 'Checker: result check passed: 2 of 2 points pass', 'Lamplighter: checkpoint none · done: in progress → review', 'Lamplighter: checkpoint 8b01e129 · a point → review', 'Lamplighter: a failed point → review again'))
  assert.equal(resultCheckOf(await item(store.dir, id)), 'passed')
  // Every line `move` writes still counts, with its why or without, and so does a report again.
  for (const line of ['Lamplighter: in progress → review', 'server: in line → review', 'person: done → review (taken back)', 'Lamplighter: reported again']) {
    const step = await item(store.dir, id)
    assert.equal(resultCheckOf({ ...step, sections: new Map([...step.sections, ['History', [...history(step), `- 2026-10-27 14:31 ${line}`]]]) }), null, line)
  }
}))

test('a report between refine and refined counts the points the step was built to', () => withStore(async store => {
  const id = await atWork(store)
  ok(await store.partner({ ...ROUND_TWO, id }))
  ok(await report(store, id))
  assert.equal((await said(store, id)).at(-2), 'server: owes a result check: 2 agreed points')
  ok(await check(store, id))
  assert.equal(await state(store, id), 'review')
  const qa = valueOf(await openQa(store.dir, id), 'Id')
  // Its checker is shown the points it was built to.
  await takeQa(store, qa)
  assert.match(ok(await store.checker({ action: 'next' })).result.text, /Agreed points:\n- a lamp at every bench\n- warm yellow light, never white/)
}))

test('a new report works it out again, but never drops a check that is owed and has not passed', () => withStore(async store => {
  const owed = (await reported(store, { gitPassed: false, lamp: LAMP_NONE })).id
  await byHand(store, owed, emptied)
  ok(await report(store, owed, 5 * MIN))
  assert.equal((await said(store, owed)).at(-2), 'server: owes a result check: the one owed since its last report has not passed')
  // And the report after that one.
  ok(await check(store, owed, false))
  ok(await report(store, owed, 6 * MIN))
  ok(await check(store, owed))
  assert.deepEqual([await state(store, owed), await wait(store, owed)], ['review', 'check'])
  assert.notEqual(await openQa(store.dir, owed), null)

  // A check that failed, its fix dropped: still owed at the next report.
  const failed = (await reported(store, { lamp: { ...LAMP_NONE, title: 'Light the porch' } })).id
  const { result: { fix } } = ok(await fileCheck(store, failed, FAILS))
  ok(await store.person({ action: 'drop', id: fix, why: 'another way' }))
  await byHand(store, failed, emptied)
  ok(await report(store, failed, 5 * MIN))
  ok(await check(store, failed))
  assert.equal(await state(store, failed), 'review')

  // A step that owed none gets points by hand before it is reported again: it owes one now.
  const none = await plain(store)
  ok(await report(store, none))
  ok(await check(store, none, false))
  await byHand(store, none, text => text.replace('\n## History\n', '\n## What we build\n- a lamp at the gate\n\n## History\n'))
  ok(await report(store, none, 5 * MIN))
  assert.equal((await said(store, none)).at(-2), 'server: owes a result check: 1 agreed point')

  // A check that passed is owed no more: a report after it, with no points left, owes none.
  const passed = (await reported(store, { lamp: { ...LAMP_NONE, title: 'Light the gate' } })).id
  ok(await store.person({ action: 'recheck', id: passed }))
  ok(await check(store, passed, false))
  await takeQa(store, valueOf(await openQa(store.dir, passed), 'Id'))
  ok(await store.checker({ action: 'checked', id: passed, ...PASSES }))
  assert.equal(await state(store, passed), 'review')
  await byHand(store, passed, emptied)
  ok(await report(store, passed, 5 * MIN))
  assert.equal((await said(store, passed)).at(-2), 'server: owes no result check: no agreed points and no Standard to check')
}))

test('a check owed as its step went in the go-live line stays owed when the line lands it', () => {
  const step = (state, lines, sections = []) => ({ head: new Map([['Id', 'B9'], ['Kind', 'step'], ['State', state]]), sections: new Map([...sections, ['History', lines.map(one => `- 2026-10-27 09:01 ${one}`)]]) })
  const atWorkLines = ['Lamplighter: taken → in progress']
  const built = step('in progress', atWorkLines, [['What we build', POINTS]])
  assert.equal(reportOwes(built, new Map()), 'owes a result check: 2 agreed points')
  const inLine = [...atWorkLines, 'Lamplighter: in progress → in line', `server: ${reportOwes(built, new Map())}`]
  // Its points are emptied while it waits in the line.
  const waiting = step('in line', inLine)
  assert.equal(owesResultCheck(waiting, new Map()), true)
  const landed = reportOwes(waiting, new Map())
  assert.equal(landed, 'owes a result check: the one owed since its last report has not passed')
  assert.equal(owesResultCheck(step('review', [...inLine, 'server: in line → review', `server: ${landed}`, 'server: check pending']), new Map()), true)
})

test('a step that goes back from the go-live line keeps its points and its record, and still owes its check at its next report', () => withStore(async store => {
  const id = await atWork(store)
  // The line's own moves, as its History has them: in the line with its record, then back to the ready list.
  await byHand(store, id,
    text => text.replace('State: in progress', 'State: refined').replace(/^Owner: .*\n/m, ''),
    withHistory('09:01', 'Lamplighter: in progress → in line', 'server: owes a result check: 2 agreed points', 'server: in line → refined (the gate failed)'))
  assert.deepEqual(await pointsOf(store, id), POINTS)
  assert.equal(owesResultCheck(await item(store.dir, id), await items(store.dir)), true)
  // It is refined again there (no longer handed in), and reported in the open round with its points emptied by hand.
  ok(await store.partner({ ...ROUND_TWO, id }))
  assert.deepEqual(await pointsOf(store, id), POINTS)
  await queueFor(store.dir, id, 'Lamplighter', { now: NOW + MIN })
  ok(await store.lamplighter({ action: 'take', minutes: 30, id, branch: 'b-lamps' }))
  await byHand(store, id, without('What we build'))
  ok(await report(store, id))
  assert.equal((await said(store, id)).at(-2), 'server: owes a result check: the one owed since its last report has not passed')
}))

test('a rollback: an older board reads a file with the record, and finds the check owed by the points, which are still there', () => withStore(async store => {
  const id = await atWork(store)
  ok(await store.partner({ ...ROUND_TWO, id }))
  ok(await report(store, id))
  ok(await check(store, id))
  const step = await item(store.dir, id)
  // The head has no new key (an older board refuses a file with one); its own question, from the text alone, says owed.
  assert.equal(validateHead(step.head), null)
  assert.equal(needsResultCheck(step), true)
  // The record is no check line, report line or result line to it: the board's check still reads as passed, no result check as filed.
  const noRecord = { ...step, sections: new Map([...step.sections, ['History', history(step).filter(one => !/: owes a result check/.test(one))]]) }
  assert.equal(history(noRecord).length, history(step).length - 1)
  assert.deepEqual([gitCheckPassed(step), resultCheckOf(step)], [gitCheckPassed(noRecord), resultCheckOf(noRecord)])
  assert.deepEqual([gitCheckPassed(step), resultCheckOf(step)], [true, null])
  // Reported again by the older board (no record), then read by this one: owed by its points.
  await byHand(store, id, withHistory('09:05', 'Lamplighter: reported again', 'server: check pending', 'server: check passed: work in garden'))
  assert.equal((await said(store, id)).at(-3), 'Lamplighter: reported again')
  assert.equal(owesResultCheck(await item(store.dir, id), await items(store.dir)), true)
  assert.deepEqual(await refresh(store), [])
}))

test('a board restart between the report and its check changes nothing: the record is in the file', () => withStore(async store => {
  const id = await atWork(store)
  ok(await report(store, id))
  await byHand(store, id, emptied)
  // A new board process: its own calls on the same folder, its stuck check run again.
  const again = body => workApi(body, { ...store.ctx, freeChats: new Set(), as: 'server', now: NOW + 9 * MIN })
  assert.deepEqual(ok(await again({ action: 'recheck-stuck' })).result.checks.map(one => one.id), [id])
  ok(await again({ action: 'check', id, passed: true, lines: ['work in garden'] }))
  assert.deepEqual(await refresh(store), [])
  assert.equal(await state(store, id), 'review')
  assert.notEqual(await openQa(store.dir, id), null)
}))

// ---- every reader asks the one rule ----

test('every reader: the review wait, the check task, the recap and what waits on the step go by the record, not by its text now', () => withStore(async store => {
  const id = await atWork(store)
  ok(await report(store, id))
  await byHand(store, id, emptied)
  // The board's check makes the check task, and the step waits for its check.
  const git = ok(await check(store, id))
  assert.equal(typeof git.result.qa, 'string', 'check() makes the task')
  assert.equal(await wait(store, id), 'check', 'reviewWaitOf')
  // A step blocked by it stays blocked (repair.mjs isMergedAndChecked).
  ok(await store.keeper({ action: 'block', id: 'B1', on: id }))
  const stuck = async () => findStuck({ items: await items(store.dir), now: NOW + 5 * MIN }).filter(one => one.check === 'blocked').map(one => one.text)
  assert.deepEqual(await stuck(), [], 'the repair `blocked` frees nothing')
  assert.deepEqual(await refresh(store), [], 'the guard')
  // Its check passes: done, with its recap and its dependant freed, though its text names no points any more.
  await takeQa(store, git.result.qa)
  ok(await store.checker({ action: 'checked', id, ...PASSES }))
  assert.equal(await state(store, id), 'done')
  const recaps = [...(await items(store.dir)).values()].filter(one => valueOf(one, 'Recap') !== null)
  assert.deepEqual(recaps.map(one => one.sections.get('About')[0]), [id], 'recapOnDone')
  assert.equal(valueOf(await item(store.dir, 'B1'), 'Blocked by'), null)
}))

test('a step that owes no check frees what waits on it and gets no recap, whatever is written into it later', () => withStore(async store => {
  const id = await plain(store)
  ok(await report(store, id))
  ok(await store.partner({ action: 'ask', of: id, kind: 'look', text: ['Is the light warm?'], title: 'Is the light warm?', pictures: [] }))
  ok(await check(store, id))
  assert.equal(await state(store, id), 'review', 'a look is open')
  await byHand(store, id, text => text.replace('\n## History\n', '\n## What we build\n- a lamp at the gate\n\n## History\n'))
  ok(await store.keeper({ action: 'block', id: 'B1', on: id }))
  assert.equal(await wait(store, id), null)
  assert.deepEqual(findStuck({ items: await items(store.dir), now: NOW + 5 * MIN }).filter(one => one.check === 'blocked').map(one => one.text), [`B1 waited on ${id}, which is in review`])
  ok(await store.person({ action: 'answer', id: 'Q1', verdict: 'approve' }))
  assert.deepEqual(await refresh(store), [`${id} done`])
  assert.equal([...(await items(store.dir)).values()].some(one => valueOf(one, 'Recap') !== null), false)
}))

// ---- steps reported before the record ----

test('a step in review from before the record: owed by its points, its Standard, or a check task made since its last report', () => withStore(async store => {
  const owes = async id => owesResultCheck(await item(store.dir, id), await items(store.dir))
  const byPoints = (await reported(store, { lamp: LAMP_NONE })).id
  await byHand(store, byPoints, oldFile)
  assert.equal(await owes(byPoints), true, 'its points')

  const byStandard = await atWork(store, { ...LAMP, title: 'Light the porch', standard: 'lamp look · pictures/lamp.png · target 75' })
  await byHand(store, byStandard, without('What we build'))
  ok(await report(store, byStandard))
  await byHand(store, byStandard, oldFile)
  assert.equal(await owes(byStandard), true, 'its Standard')

  // B1582 itself, had it still been in review at the go-live: emptied, with a check task made since its report.
  const byTask = (await reported(store, { lamp: { ...LAMP_NONE, title: 'Light the gate' } })).id
  const qa = valueOf(await openQa(store.dir, byTask), 'Id')
  await byHand(store, byTask, oldFile, emptied)
  assert.equal(await owes(byTask), true, 'its check task')
  ok(await store.keeper({ action: 'drop', id: qa, why: 'given to another' }))
  assert.equal(await owes(byTask), true, 'a dropped check task too')

  const byNothing = await plain(store)
  ok(await report(store, byNothing))
  await byHand(store, byNothing, oldFile)
  assert.equal(await owes(byNothing), false)

  // Reading them moves none and rewrites no file.
  const before = await files(store.dir)
  assert.deepEqual(await refresh(store), [])
  assert.deepEqual(await files(store.dir), before)
  // Reported again, such a step still owes its check, and has the record from then on.
  ok(await store.person({ action: 'recheck', id: byTask }))
  ok(await check(store, byTask, false))
  ok(await report(store, byTask, 5 * MIN))
  assert.equal((await said(store, byTask)).at(-2), 'server: owes a result check: the one owed since its last report has not passed')
}))

test('a step from before the record: a check task made before its last report counts while it is open, and not once it is over', () => withStore(async store => {
  const { id } = await reported(store, { lamp: LAMP_NONE })
  const qa = valueOf(await openQa(store.dir, id), 'Id')
  ok(await report(store, id, 5 * MIN))
  ok(await check(store, id))
  assert.equal(valueOf(await openQa(store.dir, id), 'Id'), qa, 'the same task serves the new report')
  await byHand(store, id, oldFile, emptied)
  const owes = async () => owesResultCheck(await item(store.dir, id), await items(store.dir))
  assert.equal(await owes(), true, 'open')
  assert.deepEqual(await refresh(store), [])
  await takeQa(store, qa)
  assert.equal(await owes(), true, 'at work')
  for (const over of ['dropped', 'done']) {
    await byHand(store, qa, text => text.replace(/^State: .*$/m, `State: ${over}`))
    assert.equal(await owes(), false, over)
  }
}))

// ---- as before ----

test('as before: a check task owes no check of its own, and a step with no points and the Standard none closes by the board\'s check', () => withStore(async store => {
  const { id } = await reported(store, { lamp: LAMP_NONE })
  const qa = valueOf(await openQa(store.dir, id), 'Id')
  assert.equal(owesResultCheck(await item(store.dir, qa), await items(store.dir)), false)
  await takeQa(store, qa)
  ok(await store.checker({ action: 'checked', id, ...PASSES }))
  assert.deepEqual([await state(store, id), await state(store, qa)], ['done', 'done'])
  const none = await plain(store)
  ok(await report(store, none))
  ok(await check(store, none))
  assert.equal(await state(store, none), 'done')
}))

test('as before: a board with no partner closes an owed step by its own check', () => withStore(async store => {
  const id = await atWork(store)
  ok(await report(store, id))
  ok(await check(store, id))
  assert.equal(await state(store, id), 'done')
  assert.equal(await openQa(store.dir, id), null)
}, { hasPartner: false }))

test('as before: a passed check, a fix done and the person\'s tick close a step whose points are gone', () => withStore(async store => {
  // A check that passed while the board's own check was still to pass.
  const passed = (await reported(store, { lamp: LAMP_NONE })).id
  await takeQa(store, valueOf(await openQa(store.dir, passed), 'Id'))
  ok(await store.person({ action: 'recheck', id: passed }))
  ok(await store.checker({ action: 'checked', id: passed, ...PASSES }))
  await byHand(store, passed, emptied)
  ok(await check(store, passed))
  assert.equal(await state(store, passed), 'done')

  // A fix that is done.
  const fixed = (await reported(store, { lamp: { ...LAMP_NONE, title: 'Light the porch' } })).id
  const { result: { fix } } = ok(await fileCheck(store, fixed, FAILS))
  await byHand(store, fixed, emptied)
  ok(await store.person({ action: 'tick', id: fix }))
  assert.deepEqual(await refresh(store), [`${fixed} done`])

  // The person's tick.
  const ticked = (await reported(store, { lamp: { ...LAMP_NONE, title: 'Light the gate' } })).id
  await byHand(store, ticked, emptied)
  ok(await store.person({ action: 'tick', id: ticked }))
  assert.equal(await state(store, ticked), 'done')
}))

test('as before: the person\'s Accept closes a step whose fix was dropped, and their Send back makes a new fix that can be refined', () => withStore(async store => {
  const cards = []
  for (const [title, answer] of [['Light the porch', 'A Accept: done as it is'], ['Light the gate', 'B Send back: two lamps at the gate']]) {
    const { id } = await reported(store, { lamp: { ...LAMP_NONE, title } })
    const { result: { fix } } = ok(await fileCheck(store, id, FAILS))
    ok(await store.person({ action: 'drop', id: fix, why: 'another way' }))
    await byHand(store, id, emptied)
    cards.push({ id, answer })
  }
  const filed = ok(await store.later(60 * MIN)({ action: 'accept-cards' })).result.filed
  assert.equal(filed.length, 2)
  const fixes = []
  for (const card of filed) {
    const of = valueOf(await item(store.dir, card), 'Of')
    const done = ok(await store.person({ action: 'answer', id: card, text: cards.find(one => one.id === of).answer }))
    if (typeof done.result.fix === 'string') fixes.push(done.result.fix)
  }
  assert.deepEqual([await state(store, cards[0].id), await state(store, cards[1].id)], ['done', 'review'])
  assert.equal(fixes.length, 1)
  ok(await store.partner({ ...ROUND_TWO, id: fixes[0] }))
  ok(await store.partner({ action: 'refined', id: fixes[0], what: ['two lamps at the gate'], size: '1 h' }))
  assert.equal(await state(store, fixes[0]), 'refined')
  assert.deepEqual(await refresh(store), [])
}))
