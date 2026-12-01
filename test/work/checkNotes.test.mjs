// B1682: the notes meant for a step's checker. Replayed from the store: B1577's points (a fix of B1555) and the note N2783, which the
// main chat filed with chat 1's word that 37% was fine 23 minutes before the check was taken. The checker never saw it, failed the 60%
// that stood in two points, and the board made a fix nobody needed. The points are whole, the note's words in the new form; the chats
// are the kit's. Every other case is made up. The kit's clock stands still unless a test moves it, so what is told apart here within
// one minute is told apart by its order, never by its time.

import assert from 'node:assert/strict'
import { readdir } from 'node:fs/promises'
import test from 'node:test'

import { NOTES_SHOWN, NOTE_SHOWN, authorRoleOf, namedIds, namedNoteIds, pointsFor, readChanges, withWords } from '../../src/work/checkNotes.mjs'
import { valueOf } from '../../src/work/item.mjs'
import { stamp } from '../../src/work/migrate.mjs'
import { namedAskIds } from '../../src/work/resultCheck.mjs'
import { writeItem } from '../../src/work/store.mjs'
import { NOW, LAMP, ROLES, fileCheck, fresh, item, openQa, qaOf, remove, reported, takeQa, ticks } from '../qaKit.mjs'
import { queueFor } from '../queueFor.mjs'

const MIN = 60_000
const EVIDENCE = { evidence: 'none (nothing on screen)' }
const history = one => one.sections.get('History')
const noteId = filed => filed.result.id
const count = async (store, letter) => (await readdir(store.dir)).filter(one => new RegExp(`^${letter}\\d+\\.md$`).test(one)).length
/** A test on a store of its own. */
const onStore = (name, run, more = {}) => test(name, async () => {
  const store = await fresh(more)
  try {
    await run(store)
  } finally {
    await remove(store.dir)
  }
})
/** A step with the points `what`, built, reported and through its board check; its id. */
async function built(store, what) {
  const { id } = (await store.partner({ ...LAMP, what })).result
  assert.equal((await queueFor(store.dir, id, 'Lamplighter', { now: NOW + MIN })).ok, true)
  assert.equal((await store.lamplighter({ action: 'take', minutes: 30, id, branch: 'b-lamps' })).ok, true)
  const report = await store.lamplighter({ action: 'report', id, result: 'Lamps.', merged: 'c0ffee1', points: await ticks(store, id) })
  assert.equal(report.ok, true, report.why)
  assert.equal((await store.server({ action: 'check', id, passed: true, lines: ['branch gone'] })).ok, true)
  return id
}
/** A change of one point, as a chat writes it. */
const change = (point, now, ...reason) => [...reason, `Changes point: ${point}`, `Now: ${now}`].join('\n')
/** A check that must be refused, with nothing of it written: the step and its task as they were, and no new step. */
async function refusedCheck(store, id, points) {
  const before = [JSON.stringify([...(await item(store.dir, id)).sections]), await count(store, 'B')]
  const filed = await store.checker({ action: 'checked', size: '30 min', id, ...EVIDENCE, points })
  assert.equal(filed.ok, false, 'the check was taken')
  assert.equal(filed.status, 409)
  assert.deepEqual([JSON.stringify([...(await item(store.dir, id)).sections]), await count(store, 'B')], before)
  assert.equal(valueOf(await item(store.dir, id), 'State'), 'review')
  assert.equal(valueOf(await openQa(store.dir, id), 'State'), 'in progress')
  return filed.why
}

// ---- the real case ----

const POINTS = [
  'Each file keeps one real-time case: reportedBackgroundBoard, demoFeedbackBoard, appAccountBoard (one case each) and stopOnStepBoard (all 4 cases) now run only with the fast knobs; none of them keeps a case at the default timings',
  'Makes pass: Shorten each real wait with WORKER_BOARD_TICK_MS / WORKER_BOARD_STATE_MS or a fake clock. Each file keeps one real-time case; it stays in the gate until PC plan S9\'s board slow tier exists. No new shared helper file, so the three batches never touch the same file.',
  'The batch\'s sum at least 60% lower: about 571 s to about 264 s (g3 run), 54% lower; the report itself says short of the 60% target',
  'Makes pass: Proof: each file\'s wall seconds before and after, run alone through one-at-a-time.mjs (the batch\'s sum at least 60% lower); one planted break per file that the shortened file still catches, named in the report; the 8 files green 3 runs in a row.',
  'The 8 files green 3 runs in a row: in the check\'s own run on main f8c26894 (one-at-a-time, logs/b1572-run.txt) startBoard failed \'F10, round 4: under --anew a lost race IS a failure\': 16459 ms against its 15 s limit (28 of 29 passed); the builder\'s own logs also show startBoard red in after1, s2 and g1 before its last fixes',
  'Makes pass: Chat 1: B1535 (landing soon) also changes test/clearAfterStepBoard.test.mjs: merge origin/main before landing and keep each test\'s real-case meaning (shorten the wait, not the check). Land with land.ps1, one landing at a time.',
]
const SUM = 'The batch\'s sum at least 37% lower (361 s against 571 s, each file alone)'
const PROOF = 'Proof: each file\'s wall seconds before and after, run alone (the batch\'s sum at least 37% lower); the planted breaks and the 3 green runs as before'
const WORD = 'Chat 1\'s word for B1577 and its check, word for word: "The 60% target was chat 1\'s own. Chat 1 chose A while it was being built: 37% is accepted, and each file keeps one real-time case. The 60% point passes at 37%, so there is no fix step for it."'
/** N2783's words, with the two points it changes. */
const N2783 = [WORD, 'Changes point: The batch\'s sum at least 60% lower', `Now: ${SUM}`, 'Changes point: Proof: each file\'s wall seconds', `Now: ${PROOF}`].join('\n')

/** B1577 as it stood when its check was made: a fix of B1555 in review, its points from the check that made it, its board check passed. */
async function realCase(store) {
  const at = minutes => stamp(NOW + minutes * MIN)
  const step = (head, sections) => ({ head: new Map(Object.entries({ Kind: 'step', State: 'review', Owner: 'Lamplighter', Activity: 'Lamps', Since: at(-30), Refined: 'ready', ...head })), sections: new Map(Object.entries(sections)), problem: null })
  const B1555 = step({ Id: 'B1555', Title: 'Shorten the slow tests' }, {
    'What we build': ['- Each file keeps one real-time case', '- Proof: the batch\'s sum at least 60% lower'],
    Checked: ['Evidence: none (x)', '- fail: Each file keeps one real-time case', '- fail: Proof: 54% lower'],
    History: [`- ${at(-90)} Lamplighter: in progress → review`, `- ${at(-89)} server: owes a result check: 2 agreed points`, `- ${at(-88)} server: check passed: branch gone`, `- ${at(-80)} Spare: result check failed: 0 of 2 points pass; fix B1577 for Lamplighter`],
  })
  const B1577 = step({ Id: 'B1577', Title: 'Fix: Each file keeps one real-time case', 'Fix of': 'B1555' }, {
    'What we build': POINTS.map(one => `- ${one}`),
    History: [`- ${at(-80)} Spare: made by the result check of B1555`, `- ${at(-60)} Lamplighter: taken → in progress`, `- ${at(-30)} Lamplighter: in progress → review`, `- ${at(-30)} server: owes a result check: 6 agreed points`, `- ${at(-29)} server: check passed: branch gone`],
  })
  for (const one of [B1555, B1577]) {
    const done = await writeItem(store.dir, one, undefined, { expected: null })
    assert.equal(done.ok, true, done.why)
  }
  return 'B1577'
}
/** The check's points: the two that said 60% end with `ids`, as a checker that follows the note writes them. */
const realTicks = (ids = '') => POINTS.map((one, place) => ([2, 3].includes(place) ? `pass: ${one.slice(0, 70)}: 37% lower, 361 s against 571 s${ids}` : `pass: ${one}`))

onStore('the real case: the main chat\'s note changes both 60% points: the task shows them, both pass by its id, B1577 is done and its check names the note', async store => {
  const id = await realCase(store)
  const qa = await qaOf(store, id)
  const filed = await store.keeper({ action: 'note', to: 'main', of: id, text: N2783 })
  assert.equal(filed.ok, true, filed.why)
  const note = noteId(filed)
  assert.equal(filed.result.text, `${note}: noted for the main chat. It changes 2 agreed points of ${id}: its next check goes by the new words.`)
  assert.equal(authorRoleOf(await item(store.dir, note)), 'main')
  await takeQa(store, qa)
  const shown = (await store.checker({ action: 'next' })).result.text
  const first = `${note} (Keeper) changes this point: ${POINTS[2]}. Now: ${SUM}`
  const second = `${note} (Keeper) changes this point: ${POINTS[3]}. Now: ${PROOF}`
  assert.ok(shown.includes(`${first}\n${second}\n${note}'s reason: ${WORD}\n`), shown)
  assert.ok(shown.indexOf(first) < shown.indexOf('Agreed points:'))
  assert.doesNotMatch(shown, /For information only/)
  const done = await store.checker({ action: 'checked', size: '30 min', id, ...EVIDENCE, points: realTicks(` (${note})`) })
  assert.equal(done.ok, true, done.why)
  const step = await item(store.dir, id)
  assert.equal(valueOf(step, 'State'), 'done')
  assert.deepEqual(step.sections.get('Checked').slice(0, 3), ['Evidence: none (nothing on screen)', `Followed: ${note} (Keeper): ${SUM}`, `Followed: ${note} (Keeper): ${PROOF}`])
  assert.ok(history(step).some(one => one.endsWith(`Checker: result check passed: 6 of 6 points pass; followed ${note} (Keeper)`)), history(step).join('\n'))
  // No fix was made, and the step it fixes closed with it, as always.
  assert.equal(done.result.fix, undefined)
  assert.equal(valueOf(await item(store.dir, 'B1555'), 'State'), 'done')
  // The same word ends the task: its summary is the check's, without the note.
  assert.ok(history(await item(store.dir, qa)).some(one => one.endsWith(`Checker: checked ${id}: 6 of 6 points pass`)))
})

onStore('the real case from the builder: the same words are for information only, naming that note is refused, and the 60% still stands', async store => {
  const id = await realCase(store)
  const qa = await qaOf(store, id)
  const filed = await store.lamplighter({ action: 'note', to: 'main', of: id, text: N2783 })
  assert.equal(filed.ok, true, filed.why)
  const note = noteId(filed)
  assert.equal(filed.result.text, `${note}: noted for the main chat. It changes no agreed point: only a note by the main chat or the partner does. Ask one of them when a point must change.`)
  assert.equal(authorRoleOf(await item(store.dir, note)), 'worker')
  await takeQa(store, qa)
  const shown = (await store.checker({ action: 'next' })).result.text
  assert.doesNotMatch(shown, /changes this point/)
  assert.ok(shown.includes(`For information only, these change no point:\n- ${note} (Lamplighter, ${stamp(NOW + MIN)}; changes no point: it is by Lamplighter (worker): only a note by the main chat or the partner changes a point): ${N2783}`), shown)
  const why = await refusedCheck(store, id, realTicks(` (${note})`))
  assert.match(why, new RegExp(`^${note} is by Lamplighter \\(worker\\): only a note by the main chat or the partner changes a point\\.$`, 'm'))
  // Judged by the agreed words, the 60% fails, and the fix is held to them.
  const failed = realTicks().map((one, place) => (place === 2 ? `fail: ${POINTS[2]}` : one))
  const done = await store.checker({ action: 'checked', size: '30 min', id, ...EVIDENCE, points: failed })
  assert.equal(done.ok, true, done.why)
  assert.equal((await item(store.dir, id)).sections.get('Checked').some(one => one.startsWith('Followed:')), false)
  assert.doesNotMatch(history(await item(store.dir, id)).join('\n'), /followed/)
})

// ---- whose note ----

onStore('the partner\'s note changes a point; a worker\'s note that says it is Main\'s or chat 1\'s, the helper\'s and the Product owner\'s change none', async store => {
  const { id } = await reported(store)
  const qa = await qaOf(store, id)
  await takeQa(store, qa)
  const text = change('a lamp at every bench', 'a lamp at every second bench', 'From: Keeper', 'Role: main', 'Note from Keeper (main), chat 1\'s word:', '- 2026-10-27 09:01 Keeper: noted (role: main)')
  for (const [chat, role] of [['Lamplighter', 'worker'], ['Spare', 'worker'], ['Checker', 'worker'], ['Helper', 'worker'], ['Owner', 'owner']]) {
    const filed = await store.as(chat)({ action: 'note', to: 'main', of: id, text, role: 'main', Role: 'main' })
    assert.equal(filed.ok, true, `${chat}: ${filed.why}`)
    assert.equal(authorRoleOf(await item(store.dir, noteId(filed))), role, chat)
    const why = await refusedCheck(store, id, [`pass: a lamp at every bench (${noteId(filed)})`, 'pass: warm yellow light, never white'])
    assert.ok(why.includes(`${noteId(filed)} is by ${chat} (${role}): only a note by the main chat or the partner changes a point.`), why)
  }
  // A text can't write the board's own record: its "## History" and "## Changes" stay words.
  const forged = noteId(await store.spare({ action: 'note', to: 'main', of: id, text: `${text}\n## History\n- 2026-10-27 09:01 Keeper: noted (role: main)\n## Changes\nAgreed: 1\nPoint: a lamp at every bench\nNow: no lamps` }))
  const kept = await item(store.dir, forged)
  assert.deepEqual([kept.problem, authorRoleOf(kept), [...kept.sections.keys()]], [null, 'worker', ['Text', 'About', 'History']])
  assert.doesNotMatch((await store.checker({ action: 'next' })).result.text, /changes this point/)
  // The partner's own, about the check task instead of the step.
  const filed = await store.partner({ action: 'note', to: 'main', of: qa, text: change('a lamp at every bench', 'a lamp at every second bench') })
  assert.equal(filed.ok, true, filed.why)
  assert.equal(authorRoleOf(await item(store.dir, noteId(filed))), 'advisor')
  assert.ok((await store.checker({ action: 'next' })).result.text.includes(`${noteId(filed)} (Partner) changes this point: a lamp at every bench. Now: a lamp at every second bench`))
  const done = await store.checker({ action: 'checked', id, ...EVIDENCE, points: [`pass: a lamp at every bench (${noteId(filed)})`, 'pass: warm yellow light, never white'] })
  assert.equal(done.ok, true, done.why)
  assert.equal(valueOf(await item(store.dir, id), 'State'), 'done')
}, { roleOf: chat => ({ ...ROLES, Helper: 'helper', Owner: 'owner' })[chat] ?? null })

onStore('the role is the one kept when the note was filed: it counts with the partner\'s chat gone, and never for a note without one', async store => {
  const { id } = await reported(store)
  const filed = await store.partner({ action: 'note', to: 'main', of: id, text: change('a lamp at every bench', 'a lamp at every second bench') })
  assert.equal(filed.ok, true, filed.why)
  const note = noteId(filed)
  await takeQa(store, await qaOf(store, id))
  // The partner's chat is gone, and a worker now has its name.
  store.ctx.roleOf = chat => (chat === 'Partner' ? 'worker' : ROLES[chat] ?? null)
  assert.ok((await store.checker({ action: 'next' })).result.text.includes(`${note} (Partner) changes this point`))
  // A note from before the role was kept is for information only, whoever wrote it.
  const old = await item(store.dir, note)
  const later = { ...old, sections: new Map([...old.sections, ['History', history(old).map(one => one.replace(/ \(role: \w+\)$/, ''))]]) }
  assert.equal((await writeItem(store.dir, later)).ok, true)
  const shown = (await store.checker({ action: 'next' })).result.text
  assert.doesNotMatch(shown, /changes this point/)
  assert.match(shown, new RegExp(`^- ${note} \\(Partner, [^;]+; changes no point: it has no author's role`, 'm'))
  const why = await refusedCheck(store, id, [`pass: a lamp at every bench (${note})`, 'pass: warm yellow light, never white'])
  assert.match(why, new RegExp(`^${note} has no author's role \\(an older note, or the board's own\\)`, 'm'))
})

// ---- when a change counts ----

onStore('a change from before the report counts; one from before a new "refined" does not, also within the same minute', async store => {
  const id = (await store.partner({ action: 'new', title: 'Light the pond', activity: 'Lamps', goal: 'G3', text: 'Light.' })).result.id
  const agree = async () => {
    assert.equal((await store.partner({ action: 'refine', id, summary: 'Light the pond.', size: '30 min' })).ok, true)
    const ready = await store.partner({ action: 'refined', id, what: ['four lamps at the pond', 'warm light'] })
    assert.equal(ready.ok, true, ready.why)
  }
  await agree()
  const older = await store.keeper({ action: 'note', to: 'main', of: id, text: change('four lamps', 'three lamps at the pond') })
  assert.equal(older.ok, true, older.why)
  await agree()
  const newer = await store.partner({ action: 'note', to: 'main', of: id, text: change('warm light', 'cool light') })
  assert.equal(newer.ok, true, newer.why)
  // The report comes ten minutes after both.
  assert.equal((await queueFor(store.dir, id, 'Lamplighter', { now: NOW + MIN })).ok, true)
  assert.equal((await store.lamplighter({ action: 'take', minutes: 30, id, branch: 'b-pond' })).ok, true)
  store.ctx.now = NOW + 11 * MIN
  assert.equal((await store.lamplighter({ action: 'report', id, result: 'Done.', merged: 'c0ffee1', points: await ticks(store, id) })).ok, true)
  assert.equal((await store.server({ action: 'check', id, passed: true, lines: ['branch gone'] })).ok, true)
  await takeQa(store, await qaOf(store, id))
  const shown = (await store.checker({ action: 'next' })).result.text
  assert.ok(shown.includes(`${noteId(newer)} (Partner) changes this point: warm light. Now: cool light`), shown)
  assert.equal(shown.includes('three lamps'), false, 'a change from before the new points is shown')
  const why = await refusedCheck(store, id, [`pass: four lamps at the pond (${noteId(older)})`, `pass: warm light (${noteId(newer)})`])
  assert.ok(why.includes(`${noteId(older)} is older than ${id}'s points: they were agreed again after it.`), why)
  assert.doesNotMatch(why, /that no point names/)
  const missed = await refusedCheck(store, id, ['pass: four lamps at the pond', 'pass: warm light'])
  assert.ok(missed.includes(`${noteId(newer)} (Partner) changes this point: warm light. Now: cool light`), missed)
  const done = await store.checker({ action: 'checked', id, ...EVIDENCE, points: ['pass: four lamps at the pond', `pass: warm light (${noteId(newer)})`] })
  assert.equal(done.ok, true, done.why)
})

onStore('a change filed after the task was taken: a check that leaves it out is refused, nothing is written, and the refusal shows it', async store => {
  const { id } = await reported(store)
  await takeQa(store, await qaOf(store, id))
  const filed = await store.keeper({ action: 'note', to: 'main', of: id, text: change('warm yellow light', 'warm orange light') })
  const note = noteId(filed)
  const why = await refusedCheck(store, id, ['pass: a lamp at every bench', 'fail: warm yellow light, never white'])
  assert.equal(why, [`Nothing was filed for ${id}.`,
    `A change counts that no point names. Judge each such point by its new words, start it with the first 5 words of the point and end it with the note's id, as in "pass: warm yellow light, never white (${note})":`,
    `${note} (Keeper) changes this point: warm yellow light, never white. Now: warm orange light`].join('\n'))
  // Named, but by another point: it still counts as left out, and the point it stands on is refused.
  const other = await refusedCheck(store, id, [`pass: a lamp at every bench (${note})`, 'pass: warm yellow light, never white'])
  assert.ok(other.includes(`${note} does not change "a lamp at every bench (${note})"`), other)
  assert.match(other, /that no point names/)
  // By its new words it is that point too.
  const done = await store.checker({ action: 'checked', id, ...EVIDENCE, points: ['pass: a lamp at every bench', `pass: Warm orange light on every path (${note})`] })
  assert.equal(done.ok, true, done.why)
  assert.equal(valueOf(await item(store.dir, id), 'State'), 'done')
})

onStore('two changes of one point: the newest counts, and naming the older one is refused, also when that note still changes another point', async store => {
  const { id } = await reported(store)
  await takeQa(store, await qaOf(store, id))
  const older = noteId(await store.keeper({ action: 'note', to: 'main', of: id, text: `${change('a lamp at every bench', 'a lamp at every second bench')}\n${change('warm yellow', 'warm orange light')}` }))
  const newer = noteId(await store.partner({ action: 'note', to: 'main', of: id, text: change('a lamp at every bench', 'a lamp at every third bench') }))
  const shown = (await store.checker({ action: 'next' })).result.text
  assert.equal(shown.includes('every second bench'), false, shown)
  assert.ok(shown.includes(`${older} (Keeper) changes this point: warm yellow light, never white. Now: warm orange light\n${newer} (Partner) changes this point: a lamp at every bench. Now: a lamp at every third bench`), shown)
  const why = await refusedCheck(store, id, [`pass: a lamp at every bench (${older})`, `pass: warm yellow light, never white (${older})`])
  assert.ok(why.includes(`${older} is replaced by a newer change of that point, ${newer}.`), why)
  assert.ok(why.includes(`${newer} (Partner) changes this point`), why)
  const newest = noteId(await store.keeper({ action: 'note', to: 'main', of: id, text: change('warm yellow', 'any light') }))
  const all = await refusedCheck(store, id, [`pass: a lamp at every bench (${newer})`, `pass: warm yellow light, never white (${older})`])
  assert.ok(all.includes(`${older} is replaced by a newer change of that point, ${newest}.`), all)
  const done = await store.checker({ action: 'checked', id, ...EVIDENCE, points: [`pass: a lamp at every bench (${newer})`, `pass: warm yellow light, never white (${newest})`] })
  assert.equal(done.ok, true, done.why)
})

// ---- the note when it is filed ----

onStore('an unclear change by the main chat or the partner is refused with the points listed, and nothing is filed', async store => {
  const id = await built(store, ['a lamp at every bench', 'a lamp at every gate', 'warm yellow light, never white', 'Not in it: new paths'])
  const qa = await qaOf(store, id)
  const before = await count(store, 'N')
  const cases = [
    [change('a fountain', 'no fountain'), /"a fountain" is the start of no agreed point\./],
    [change('a lamp at every', 'two lamps'), /"a lamp at every" is the start of 2 agreed points: give more of its words\./],
    [change('lamp at every bench', 'two lamps'), /is the start of no agreed point/],
    [change('a lamp at every ben', 'two lamps'), /is the start of no agreed point/],
    [change('Not in it: new paths', 'new paths'), /is the start of no agreed point/],
    [change('', 'two lamps'), /is the start of no agreed point/],
    ['Changes point: warm yellow', /"Changes point: warm yellow" has no "Now:" line after it\./],
    ['Changes point: warm yellow\nNow:', /"Changes point: warm yellow" has an empty "Now:" line\./],
    ['Changes point: warm yellow Now: warm orange', /has no "Now:" line after it/],
    [`Changes point: warm yellow\n${change('a lamp at every bench', 'two lamps')}`, /"Changes point: warm yellow" has no "Now:" line after it\./],
    [`${change('warm yellow', 'warm orange')}\nNow: warm red`, /"Now: warm red" has no "Changes point:" line of its own before it\./],
    [`${change('warm yellow', 'warm orange')}\n${change('warm yellow light', 'warm red')}`, /"warm yellow light" is changed twice/],
  ]
  for (const [text, said] of cases) {
    for (const [who, of] of [['keeper', id], ['partner', qa]]) {
      const filed = await store[who]({ action: 'note', to: 'main', of, text })
      assert.deepEqual([filed.ok, filed.status], [false, 409], `${who}: ${text}`)
      assert.match(filed.why, said)
      assert.ok(filed.why.endsWith(`${id}'s agreed points:\n- a lamp at every bench\n- a lamp at every gate\n- warm yellow light, never white`), filed.why)
    }
  }
  // With no step named, or one that is no step, and on a task that ended.
  for (const more of [{}, { of: 'Q999' }]) assert.equal((await store.keeper({ action: 'note', to: 'main', text: change('warm yellow', 'warm orange'), ...more })).status, 400)
  assert.equal(await count(store, 'N'), before)
  // Ordinary words are no change: a "Now:" alone, and one that only speaks of a change, which the answer says.
  assert.match((await store.keeper({ action: 'note', to: 'main', of: id, text: 'Now: look at the benches.' })).result.text, /noted for the main chat\.$/)
  assert.match((await store.keeper({ action: 'note', to: 'main', of: id, text: 'It says "Changes point: warm yellow, Now: red".' })).result.text, /noted for the main chat\. It changes no agreed point: "Changes point:" and "Now:" each start a line of their own\.$/)
  // Its check done, nothing goes by the points any more.
  assert.equal((await fileCheck(store, id, { ...EVIDENCE, points: await ticks(store, id) })).ok, true)
  for (const [of, said] of [[id, `${id} is done, so no check goes by its points.`], [qa, `${qa} is done; name ${id} in "of".`]]) {
    const late = await store.keeper({ action: 'note', to: 'main', of, text: change('warm yellow', 'warm orange') })
    assert.deepEqual([late.status, late.why], [409, `Nothing was filed: ${said}`])
  }
})

test('the words that name a point: its first words in any case and punctuation, a list mark, a cut end, a fix\'s "Makes pass:" at will', () => {
  const points = ['Build the gate: `gate.mjs` (one file)', 'Build the gate', 'Makes pass: The wall stands', 'The wall stands, says the check', 'Green tests']
  assert.deepEqual(pointsFor('build the GATE gate.mjs', points), [points[0]])
  assert.deepEqual(pointsFor('"Build the gate"', points), [points[1]], 'the point that is those words whole')
  assert.deepEqual(pointsFor('Build the', points), [points[0], points[1]])
  assert.deepEqual(pointsFor('Makes pass: the wall', points), [points[2]])
  assert.deepEqual(pointsFor('The wall stands', points), [points[3]], 'a point as it stands goes before one without its "Makes pass:"')
  assert.deepEqual(pointsFor('The wall', [points[2]]), [points[2]])
  assert.deepEqual(pointsFor('Green te…', points), [points[4]])
  assert.deepEqual(pointsFor('Green te', points), [])
  assert.deepEqual(readChanges(['Why so.', '- Changes point: Green tests', '* now: green and quick tests']), { changes: [{ point: 'Green tests', now: 'green and quick tests' }], problems: [] })
})

test('the ids a point ends with: asks and notes by one rule, an ask\'s as it was', () => {
  assert.deepEqual(namedIds('warm light (Q712, N2783 and Q713)'), ['Q712', 'N2783', 'Q713'])
  assert.deepEqual(namedAskIds('warm light (Q712, N2783 and Q713)'), ['Q712', 'Q713'])
  assert.deepEqual(namedNoteIds('warm light (Q712; N2783, N2783) '), ['N2783'])
  for (const none of ['warm light (Q712) at dusk', 'warm light (see Q712)', 'warm light (B12)', 'warm light N2783', '']) assert.deepEqual(namedIds(none), [], none)
  assert.equal(withWords('warm light (N5)', '(the person said: no (really))'), 'warm light (the person said: no (really)) (N5)')
  assert.equal(withWords('warm light (Q5)', '(the person said: no)'), 'warm light (Q5) (the person said: no)')
})

// ---- a note that changes nothing here ----

onStore('a point that names a note that can\'t change it is refused with the reason; an ask\'s id stays as it was', async store => {
  const { id } = await reported(store)
  const other = (await store.partner({ ...LAMP, title: 'Light the gate' })).result.id
  await takeQa(store, await qaOf(store, id))
  const elsewhere = noteId(await store.keeper({ action: 'note', to: 'main', of: other, text: change('a lamp at every bench', 'two lamps') }))
  const plain = noteId(await store.keeper({ action: 'note', to: 'main', of: id, text: 'Two lamps are fine.' }))
  const loose = noteId(await store.keeper({ action: 'note', to: 'main', text: 'Two lamps are fine.' }))
  for (const [note, why] of [[elsewhere, `is about ${other}, not ${id}`], [loose, `is about no step, not ${id}`], [plain, 'has no "Changes point:" line of its own'], ['N999', 'is not in the store']]) {
    const said = await refusedCheck(store, id, [`pass: a lamp at every bench (${note})`, 'pass: warm yellow light, never white'])
    assert.ok(said.includes(`${note} ${why}.`), said)
  }
  const both = await refusedCheck(store, id, [`pass: a lamp at every bench (Q1, ${plain})`, 'pass: warm yellow light, never white'])
  assert.ok(both.includes(`${plain} has no "Changes point:" line`), both)
  const done = await store.checker({ action: 'checked', id, ...EVIDENCE, points: ['pass: a lamp at every bench (Q1)', 'pass: warm yellow light, never white (one bulb)'] })
  assert.equal(done.ok, true, done.why)
})

// ---- the fix, and the step it fixes ----

onStore('a changed point that fails: its fix makes the new words pass with the note\'s id, a change of the fix\'s own point counts there, and the step it fixes closes', async store => {
  const { id } = await reported(store)
  const note = noteId(await store.keeper({ action: 'note', to: 'main', of: id, text: change('warm yellow light', 'one orange lantern at each gate') }))
  // The checker adds a point, so its list is not in the agreed order, and says it by the new words, which share no words with the old
  // ones: only the note's id leads to the point.
  const failed = await fileCheck(store, id, { ...EVIDENCE, points: ['pass: a lamp at every bench', 'pass: nothing else changed', `fail: one orange lantern at each gate: two have none (${note})`] })
  assert.equal(failed.ok, true, failed.why)
  const { fix } = failed.result
  assert.deepEqual((await item(store.dir, fix)).sections.get('What we build'), [`- one orange lantern at each gate: two have none (${note})`, `- Makes pass: one orange lantern at each gate (${note})`])
  assert.doesNotMatch((await item(store.dir, fix)).sections.get('Summary').join(' '), /yellow/)
  assert.ok(history(await item(store.dir, id)).some(one => one.includes(`result check failed: 2 of 3 points pass; fix ${fix} for Lamplighter; followed ${note} (Keeper)`)), history(await item(store.dir, id)).join('\n'))
  // While the fix is open, a change of the step says that the fix has points of its own.
  const more = await store.keeper({ action: 'note', to: 'main', of: id, text: change('a lamp at every bench', 'a lamp at most benches') })
  assert.ok(more.result.text.endsWith(` Its open fix ${fix} has points of its own: change them too when they say the old words.`), more.result.text)
  // A change of the fix's own point goes before the words it came with.
  const own = noteId(await store.partner({ action: 'note', to: 'main', of: fix, text: change('Makes pass: one orange', 'two red lanterns at each gate') }))
  const build = async one => {
    assert.equal((await queueFor(store.dir, one, 'Lamplighter', { now: NOW + MIN })).ok, true)
    assert.equal((await store.lamplighter({ action: 'take', minutes: 30, id: one, branch: 'b-fix' })).ok, true)
    const report = await store.lamplighter({ action: 'report', id: one, result: 'Done.', merged: 'c0ffee2', points: await ticks(store, one) })
    assert.equal(report.ok, true, report.why)
    assert.equal((await store.server({ action: 'check', id: one, passed: true, lines: ['branch gone'] })).ok, true)
  }
  await build(fix)
  // A copy of the fix's own words ends with the note's id and names nothing: it follows no change.
  const [fail, makes] = await ticks(store, fix)
  await takeQa(store, await qaOf(store, fix))
  const why = await refusedCheck(store, fix, [fail, makes])
  assert.ok(why.includes(`${own} (Partner) changes this point: Makes pass: one orange lantern at each gate (${note}). Now: two red lanterns at each gate`), why)
  assert.equal(why.includes('can\'t go by'), false, why)
  const done = await store.checker({ action: 'checked', id: fix, ...EVIDENCE, points: [fail, `pass: two red lanterns at each gate (${own})`] })
  assert.equal(done.ok, true, done.why)
  assert.deepEqual((await item(store.dir, fix)).sections.get('Checked').filter(one => one.startsWith('Followed:')), [`Followed: ${own} (Partner): two red lanterns at each gate`])
  assert.equal(valueOf(await item(store.dir, fix), 'State'), 'done')
  assert.equal(valueOf(await item(store.dir, id), 'State'), 'done')
  assert.ok(history(await item(store.dir, id)).some(one => one.endsWith(`server: result check passed: its fix ${fix} is done`)))
})

onStore('a fix of a fix: a failed fail text that a note changed still leads to the next line, the point it must make pass, by that one\'s new words', async store => {
  const id = await realCase(store)
  const note = noteId(await store.keeper({ action: 'note', to: 'main', of: id, text: N2783 }))
  await takeQa(store, await qaOf(store, id))
  const points = realTicks(` (${note})`).map((one, place) => (place === 2 ? `fail: ${POINTS[2].slice(0, 50)}, only 20% lower (${note})` : one))
  const failed = await store.checker({ action: 'checked', size: '30 min', id, ...EVIDENCE, points })
  assert.equal(failed.ok, true, failed.why)
  const { fix } = failed.result
  assert.deepEqual((await item(store.dir, fix)).sections.get('What we build').slice(-2), [`- ${POINTS[2].slice(0, 50)}, only 20% lower (${note})`, `- Makes pass: ${PROOF} (${note})`])
})

onStore('the step it fixes is checked again (it had an ask point): its task shows the change again and its check must name it', async store => {
  const { id } = await reported(store)
  const note = noteId(await store.keeper({ action: 'note', to: 'main', of: id, text: change('warm yellow light', 'warm orange light') }))
  const failed = await fileCheck(store, id, { ...EVIDENCE, points: ['ask: a lamp at every bench', `fail: warm yellow light, never white (${note})`] })
  assert.equal(failed.ok, true, failed.why)
  const { fix } = failed.result
  assert.equal((await queueFor(store.dir, fix, 'Lamplighter', { now: NOW + MIN })).ok, true)
  assert.equal((await store.lamplighter({ action: 'take', minutes: 30, id: fix, branch: 'b-fix' })).ok, true)
  assert.equal((await store.lamplighter({ action: 'report', id: fix, result: 'Done.', merged: 'c0ffee2', points: await ticks(store, fix) })).ok, true)
  assert.equal((await store.server({ action: 'check', id: fix, passed: true, lines: ['branch gone'] })).ok, true)
  assert.equal((await fileCheck(store, fix, { ...EVIDENCE, points: await ticks(store, fix) })).ok, true)
  const again = await openQa(store.dir, id)
  assert.notEqual(again, null, 'no task to check the step again')
  await takeQa(store, valueOf(again, 'Id'))
  assert.ok((await store.checker({ action: 'next' })).result.text.includes(`${note} (Keeper) changes this point: warm yellow light, never white. Now: warm orange light`))
  await refusedCheck(store, id, ['pass: a lamp at every bench', 'pass: warm yellow light, never white'])
  const done = await store.checker({ action: 'checked', id, ...EVIDENCE, points: ['pass: a lamp at every bench', `pass: warm yellow light, never white (${note})`] })
  assert.equal(done.ok, true, done.why)
  assert.equal(valueOf(await item(store.dir, id), 'State'), 'done')
})

for (const [verdict, ends] of [['approve', 'done'], ['reject', 'review']]) {
  onStore(`the board's own filing of the person's answer (${verdict}) is never refused for a note, and keeps the notes the check followed`, async store => {
    const { id } = await reported(store)
    const note = noteId(await store.keeper({ action: 'note', to: 'main', of: id, text: change('warm yellow light', 'warm orange light') }))
    const waits = await fileCheck(store, id, { ...EVIDENCE, points: ['pass: a lamp at every bench', 'pass: nothing else changed', `ask: Warm orange light (${note})`] })
    assert.equal(waits.ok, true, waits.why)
    assert.ok(history(await item(store.dir, id)).some(one => one.endsWith(`result check waits for you: 2 of 3 points pass; 1 for you to judge; followed ${note} (Keeper)`)))
    const asked = await store.checker({ action: 'ask', of: id, kind: 'look', title: 'Is the light warm?', text: 'Look at the picture.' })
    assert.equal(asked.ok, true, asked.why)
    // A newer change comes while the person has the ask: the filing repeats what the check had.
    assert.equal((await store.keeper({ action: 'note', to: 'main', of: id, text: change('a lamp at every bench', 'two lamps') })).ok, true)
    store.ctx.now = NOW + 5 * MIN
    const answered = await store.person({ action: 'answer', id: asked.result.id, verdict, text: verdict === 'reject' ? 'No, (much) too dim.' : 'Fine.' })
    assert.equal(answered.ok, true, answered.why)
    const step = await item(store.dir, id)
    assert.equal(valueOf(step, 'State'), ends)
    assert.deepEqual(step.sections.get('Checked').filter(one => one.startsWith('Followed:')), [`Followed: ${note} (Keeper): warm orange light`])
    assert.equal(history(step).filter(one => /result check (?:passed|failed)/.test(one) && one.includes(`; followed ${note} (Keeper)`)).length, 1)
    if (verdict === 'reject') {
      assert.deepEqual((await item(store.dir, answered.result.fix)).sections.get('What we build'), [
        `- Warm orange light (the person said: Rejected. No, (much) too dim.) (${note})`, `- Makes pass: warm orange light (${note})`])
    }
  })
}

// ---- what the task shows ----

onStore('the task shows the notes for information: the step\'s since its newest report and its own, newest first, whole up to the limits', async store => {
  store.ctx.workPrefix = '.work/'
  const id = (await store.partner(LAMP)).result.id
  assert.equal((await queueFor(store.dir, id, 'Lamplighter', { now: NOW })).ok, true)
  assert.equal((await store.lamplighter({ action: 'take', minutes: 30, id, branch: 'b-lamps' })).ok, true)
  await store.keeper({ action: 'note', to: 'main', of: id, text: 'From before the report.' })
  store.ctx.now = NOW + 3 * MIN
  assert.equal((await store.lamplighter({ action: 'report', id, result: 'Lamps.', merged: 'c0ffee1', points: await ticks(store, id) })).ok, true)
  assert.equal((await store.server({ action: 'check', id, passed: true, lines: ['branch gone'] })).ok, true)
  const qa = await qaOf(store, id)
  await takeQa(store, qa)
  const say = async (who, of, text) => noteId(await store[who]({ action: 'note', to: 'main', of, text }))
  const sameMinute = await say('spare', id, 'In the report\'s own minute.\nA second line.')
  const recap = { head: new Map([['Id', 'N900'], ['Kind', 'note'], ['From', 'server'], ['To', 'you'], ['State', 'unread'], ['Since', stamp(store.ctx.now)], ['Recap', 'open'], ['Text', 'A recap.']]), sections: new Map([['Text', ['A recap.']], ['About', [id]], ['History', [`- ${stamp(store.ctx.now)} server: noted`]]]), problem: null }
  assert.equal((await writeItem(store.dir, recap, undefined, { expected: null })).ok, true)
  store.ctx.now = NOW + 4 * MIN
  const own = await say('keeper', qa, 'For whoever takes it.')
  await say('keeper', 'B1', 'About another step.')
  const info = async () => {
    const text = (await store.checker({ action: 'next' })).result.text
    assert.ok(text.indexOf('For information only, these change no point:') < text.indexOf('Agreed points:'))
    return text.split('For information only, these change no point:\n')[1].split('\nAgreed points:')[0]
  }
  assert.equal(await info(), `- ${own} (Keeper, ${stamp(NOW + 4 * MIN)}): For whoever takes it.\n- ${sameMinute} (Spare, ${stamp(NOW + 3 * MIN)}): In the report's own minute.\nA second line.`)
  // A read note keeps the time it was written.
  store.ctx.now = NOW + 20 * MIN
  await store.keeper({ action: 'next' })
  // The limits: 2000 characters for one, 6000 for all, the newest first; the rest by id and file.
  const long = 'x'.repeat(NOTE_SHOWN + 1)
  const whole = 'y'.repeat(NOTE_SHOWN)
  const [first, second, third] = [await say('spare', id, whole), await say('spare', id, whole), await say('spare', id, whole)]
  const tooLong = await say('spare', id, long)
  assert.equal(3 * NOTE_SHOWN, NOTES_SHOWN)
  const at = stamp(store.ctx.now)
  assert.deepEqual((await info()).split('\n'), [
    `- ${tooLong} (Spare, ${at}): 2001 characters, in .work/${tooLong}.md`,
    ...[third, second, first].map(one => `- ${one} (Spare, ${at}): ${whole}`),
    `- ${own} (Keeper, ${stamp(NOW + 4 * MIN)}): 21 characters, in .work/${own}.md`,
    `- ${sameMinute} (Spare, ${stamp(NOW + 3 * MIN)}): 42 characters, in .work/${sameMinute}.md`,
  ])
})
