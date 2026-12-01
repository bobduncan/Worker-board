// B1682: the notes meant for a step's checker. Replayed from the store: B1577's points (a fix of B1555) and the note N2783, which the
// main chat filed with chat 1's word that 37% was fine 23 minutes before the check was taken. The checker never saw it, failed the 60%
// that stood in two points, and the board made a fix nobody needed. The points are whole, the note's words in the new form; the chats
// are the kit's. Every other case is made up. The kit's clock stands still unless a test moves it, so what is told apart here within
// one minute is told apart by its order, never by its time.

import assert from 'node:assert/strict'
import { readdir } from 'node:fs/promises'
import test from 'node:test'

import { ANOTHER_WAY, NOTES_SHOWN, NOTE_SHOWN, agreedTimes, alikePoints, authorRoleOf, changesOf, changesSection, fixLines, followNotes, namedIds, namedNoteIds, pairsOf, pointNamed, readChanges, withAnswer } from '../../src/work/checkNotes.mjs'
import { agreedPoints, owedPoints, parseItem, serializeItem, valueOf } from '../../src/work/item.mjs'
import { sideWordsOf } from '../../src/bridge.mjs'
import { findStuck } from '../../src/supervisor/rules/repair.mjs'
import { stepsMadeSince, workApi } from '../../src/work/api.mjs'
import { NOT_TAKEN_WHY, notOfferedAgain } from '../../src/work/handover.mjs'
import { heldOf } from '../../src/work/held.mjs'
import { buildersOf } from '../../src/work/qaTask.mjs'
import { isReport, isSideNameOf, sideName, writerName, wordsOf } from '../../src/work/reportLines.mjs'
import { stamp } from '../../src/work/migrate.mjs'
import { fixPairs, namedAskIds, parentPointsOf } from '../../src/work/resultCheck.mjs'
import { appendHistory, writeItem } from '../../src/work/store.mjs'
import { NOW, LAMP, ROLES, fileCheck, fresh, item, items, openQa, qaOf, remove, reported, takeQa, ticks } from '../qaKit.mjs'
import { queueFor } from '../queueFor.mjs'
import { brokenPromises, givenLines, noteOf, seeded } from './checkNotesSeeds.mjs'

const MIN = 60_000
const EVIDENCE = { evidence: 'none (nothing on screen)' }
const history = one => one.sections.get('History')
const noteId = filed => {
  assert.equal(filed.ok, true, filed.why)
  return filed.result.id
}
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
const PROOF = 'Proof: each file\'s wall seconds before and after, run alone (the batch\'s sum at least 37% lower); the planted breaks and the 3 green runs as before'
const WORD = 'Chat 1\'s word for B1577 and its check, word for word: "The 60% target was chat 1\'s own. Chat 1 chose A while it was being built: 37% is accepted, and each file keeps one real-time case. The 60% point passes at 37%, so there is no fix step for it."'
/** N2783's words, with the point it changes: the fail text above it ("at least 60% lower") goes by the same new words (chat 1, 2026-12-01). */
const N2783 = [WORD, 'Changes point: Proof: each file\'s wall seconds', `Now: ${PROOF}`].join('\n')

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

onStore('the real case: the main chat\'s note changes the 60% point: the task shows it with its fail text, both 60% lines pass by its id, B1577 is done and its check names the note', async store => {
  const id = await realCase(store)
  const qa = await qaOf(store, id)
  // The fail text says only what was wrong: its point is named instead, and nothing is filed.
  const onFail = await store.keeper({ action: 'note', to: 'main', of: id, text: 'Changes point: The batch\'s sum at least 60% lower\nNow: 37%' })
  assert.equal(onFail.status, 409)
  assert.ok(onFail.why.includes(`"The batch's sum at least 60% lower" is a fail text: it only says what was wrong. Change the point it stands with: "${POINTS[3].slice(0, 100)}`), onFail.why)
  const filed = await store.keeper({ action: 'note', to: 'main', of: id, text: N2783 })
  assert.equal(filed.ok, true, filed.why)
  const note = noteId(filed)
  assert.equal(filed.result.text, `${note}: noted for the main chat. It changes one agreed point of ${id}; its next check goes by the new words:\n- ${POINTS[3]}. Now: ${PROOF}`)
  assert.equal(authorRoleOf(await item(store.dir, note)), 'main')
  await takeQa(store, qa)
  const shown = (await store.checker({ action: 'next' })).result.text
  const first = `${note} (Keeper) changes this point: ${POINTS[3]}. Now: ${PROOF}\n  The same new words count for its fail text: ${POINTS[2]}`
  assert.ok(shown.includes(`${first}\n${note}'s reason:\n  > ${WORD}\n`), shown)
  assert.ok(shown.indexOf(first) < shown.indexOf('Agreed points:'))
  assert.doesNotMatch(shown, /For information only/)
  // The real check of 2026-12-01 failed the fail text by the old words: neither line may go by them alone.
  for (const place of [2, 3]) {
    const why = await refusedCheck(store, id, realTicks(` (${note})`).map((one, at) => (at === place ? `fail: ${POINTS[at]}` : one)))
    assert.ok(why.includes(`stands for a changed point: judge it by its new words and end it with (${note}).`), why)
  }
  const done = await store.checker({ action: 'checked', size: '30 min', id, ...EVIDENCE, points: realTicks(` (${note})`) })
  assert.equal(done.ok, true, done.why)
  const step = await item(store.dir, id)
  assert.equal(valueOf(step, 'State'), 'done')
  assert.deepEqual(step.sections.get('Checked').slice(0, 3), ['Evidence: none (nothing on screen)', `Followed: ${note} (Keeper): ${PROOF}`, `- pass: ${POINTS[0]}`])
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
  assert.ok(shown.includes(`For information only, these change no point:\n- ${note} (Lamplighter, ${stamp(NOW + MIN)}; changes no point: it is by Lamplighter (worker): only a note by the main chat or the partner changes a point):\n${N2783.split('\n').map(one => `  > ${one}`).join('\n')}\nEnd of the notes for information only. Only the changes above the agreed points change a point.`), shown)
  assert.ok(shown.indexOf('\nAgreed points:') < shown.indexOf('For information only'))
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
  assert.doesNotMatch(why, /A change counts for each of these/)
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
    `"warm yellow light, never white" stands for a changed point: judge it by its new words and end it with (${note}).`,
    'A change counts for each of these, and each needs a line of its own. Judge them by the new words (pass, fail or ask) and add these lines; your result may stand between the words and the id (if such a line is refused, use it as it stands):',
    `- pass: warm yellow light, never white (${note})`,
    'The changes that count:',
    `${note} (Keeper) changes this point: warm yellow light, never white. Now: warm orange light`].join('\n'))
  // Named, but by another point: it still counts as left out, and the point it stands on is refused.
  const other = await refusedCheck(store, id, [`pass: a lamp at every bench (${note})`, 'pass: warm yellow light, never white'])
  assert.ok(other.includes(`${note} does not change "a lamp at every bench (${note})", which names "a lamp at every bench".`), other)
  assert.match(other, /A change counts for each of these/)
  // New words of under five words are the whole line, or they name nothing.
  const more = await refusedCheck(store, id, ['pass: a lamp at every bench', `pass: Warm orange light on every path (${note})`])
  assert.ok(more.includes(`${note} does not change "Warm orange light on every path (${note})", which names no agreed point: start it with the first 5 words of one.`), more)
  const done = await store.checker({ action: 'checked', id, ...EVIDENCE, points: ['pass: a lamp at every bench', `pass: Warm orange light (${note})`] })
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
    [change('a fountain', 'no fountain'), /"a fountain" names no agreed point\./],
    [change('a lamp at every', 'two lamps'), /"a lamp at every" may be any of these 2 points: "a lamp at every bench", "a lamp at every gate"\. Write more of its words, or all of them\./],
    [change('lamp at every bench', 'two lamps'), /names no agreed point/],
    [change('a lamp at every ben', 'two lamps'), /names no agreed point/],
    [change('Not in it: new paths', 'new paths'), /names no agreed point/],
    [change('', 'two lamps'), /names no agreed point/],
    [change('warm yellow', '…'), /"Changes point: warm yellow" has an empty "Now:" line\./],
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

/** A step of points in memory; a fix when it has `Fix of`, as the board made it unless it was `refined`. */
const madeUp = (points, { fix = false, refined = false } = {}) => ({
  head: new Map([['Id', 'B8'], ['Kind', 'step'], ['State', 'review'], ...(fix ? [['Fix of', 'B7']] : [])]), problem: null,
  sections: new Map([['What we build', points.map(one => `- ${one}`)], ['History', refined ? ['- 2026-10-27 09:00 Partner: refined is ready'] : []]]),
})
/** A change that counts, in memory. */
const counts = (point, now, note = 'N5') => ({ note, who: 'Keeper', point, now, ended: null })

test('one match for every text: the first words in any case and punctuation, a cut end, "Makes pass:" at will; two alike are unclear unless one is the text whole', () => {
  const points = ['Build the gate: `gate.mjs` (one file)', 'Build the gate', 'Makes pass: The wall stands', 'The wall stands, says the check', 'Green tests', 'Not in it: a moat']
  const step = madeUp(points)
  const named = (text, changes = []) => pointNamed(text, step, changes)
  assert.deepEqual(named('build the GATE gate.mjs'), { point: points[0] })
  assert.deepEqual(named('"Build the gate"'), { point: points[1] }, 'the point that is those words whole')
  assert.deepEqual(named('Build the gate (N5)'), { point: points[1] }, 'the ids at the end are no words')
  assert.deepEqual(named('Build the'), { unclear: [points[0], points[1]] })
  assert.deepEqual(named('Build the gate, done at noon'), { point: points[1] }, 'a text that starts with the whole of a short point')
  assert.deepEqual(named('Makes pass: the wall'), { point: points[2] })
  assert.deepEqual(named('The wall stands'), { point: points[2] }, 'the text is that point whole, without its "Makes pass:"')
  assert.deepEqual(named('The wall'), { unclear: [points[2], points[3]] })
  assert.deepEqual(named('The wall stands, says the check: it leans'), { point: points[3] }, 'the longest shared start')
  assert.deepEqual(named('Green te…'), { point: points[4] })
  for (const none of ['Green te', 'The tests are green', '(N5)', '', 'Not in it: a moat']) assert.equal(named(none), null, none)
  // The new words are another name of a changed point, the old ones stay one; under five words they are the whole text.
  const changes = [counts(points[4], 'Tests that run in under a minute'), counts(points[2], 'The wall leans', 'N6')]
  assert.deepEqual(named('tests that run in under two minutes: 70 s (N5)', changes), { point: points[4] })
  assert.deepEqual(named('Green tests: 40 of 40 (N5)', changes), { point: points[4] })
  assert.deepEqual(named('Makes pass: the wall leans (N6)', changes), { point: points[2] })
  assert.equal(named('the wall leans to the left (N6)', [counts(points[4], 'the wall leans')]), null)
  // A point that stands twice is one point, and so is one whose own words end with an id.
  assert.deepEqual(pointNamed('Makes pass: The wall', madeUp(['a', 'Makes pass: The wall stands', 'b', 'Makes pass: The wall stands']), []), { point: 'Makes pass: The wall stands' })
  const twins = madeUp(['The wall stands (N1)', 'The wall stands (N2)'])
  assert.deepEqual(pointNamed('The wall stands (N2)', twins, []), { point: 'The wall stands (N2)' })
  assert.deepEqual(pointNamed('The wall stands (N2) (N9)', twins, []), { point: 'The wall stands (N2)' })
  assert.deepEqual(pointNamed('The wall stands', twins, []), { unclear: ['The wall stands (N1)', 'The wall stands (N2)'] })
  // The person's answer in a line the board files again is no word of it.
  assert.deepEqual(named('the wall leans (the person said: No, too much) (N6)', changes), { point: points[2] })
  assert.deepEqual(readChanges(['Why so.', '- Changes point: Green tests', '* now: green and quick tests']), { changes: [{ point: 'Green tests', now: 'green and quick tests' }], problems: [] })
})

test('the ids a point ends with: asks and notes by one rule, an ask\'s as it was', () => {
  assert.deepEqual(namedIds('warm light (Q712, N2783 and Q713)'), ['Q712', 'N2783', 'Q713'])
  assert.deepEqual(namedAskIds('warm light (Q712, N2783 and Q713)'), ['Q712', 'Q713'])
  assert.deepEqual(namedNoteIds('warm light (Q712; N2783, N2783) '), ['N2783'])
  for (const none of ['warm light (Q712) at dusk', 'warm light (see Q712)', 'warm light (B12)', 'warm light N2783', '']) assert.deepEqual(namedIds(none), [], none)
  assert.equal(withAnswer('warm light (N5)', 'no (really)'), 'warm light (the person said: no (really)) (N5)')
  assert.equal(withAnswer('warm light (Q5)', 'no'), 'warm light (Q5) (the person said: no)')
  assert.deepEqual(readChanges(['Changes point: The wall', 'Now: Makes pass: the wall leans']).changes, [{ point: 'The wall', now: 'the wall leans' }])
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
  assert.ok(more.result.text.endsWith(`\n- a lamp at every bench. Now: a lamp at most benches\nIts open fix ${fix} has points of its own: change them too when they say the old words.`), more.result.text)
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
  // A copy of the fix's own words ends with the note's id and names nothing: it follows no change. The task says where they come from.
  const [fail, makes] = await ticks(store, fix)
  await takeQa(store, await qaOf(store, fix))
  assert.ok((await store.checker({ action: 'next' })).result.text.includes(`${note} (Keeper) gave this point its words, for ${id}: Makes pass: one orange lantern at each gate (${note}). Before: warm yellow light, never white`))
  const why = await refusedCheck(store, fix, [fail, makes])
  assert.ok(why.includes(`${own} (Partner) changes this point: Makes pass: one orange lantern at each gate (${note}). Now: two red lanterns at each gate`), why)
  assert.equal(why.includes(`${note} `), why.includes(`${note} (Keeper)`), why)
  assert.doesNotMatch(why, new RegExp(`^${note} (?:is|has|does)`, 'm'))
  const done = await store.checker({ action: 'checked', id: fix, ...EVIDENCE, points: [`${fail.replace(` (${note})`, '')} (${own})`, `pass: two red lanterns at each gate (${own})`] })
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
    assert.ok(text.indexOf('\nAgreed points:') < text.indexOf('\nFor information only, these change no point:'))
    return text.split('For information only, these change no point:\n')[1].split('\nEnd of the notes for information only.')[0]
  }
  assert.equal(await info(), `- ${own} (Keeper, ${stamp(NOW + 4 * MIN)}):\n  > For whoever takes it.\n- ${sameMinute} (Spare, ${stamp(NOW + 3 * MIN)}):\n  > In the report's own minute.\n  > A second line.`)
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
    ...[third, second, first].flatMap(one => [`- ${one} (Spare, ${at}):`, `  > ${whole}`]),
    `- ${own} (Keeper, ${stamp(NOW + 4 * MIN)}): 21 characters, in .work/${own}.md`,
    `- ${sameMinute} (Spare, ${stamp(NOW + 3 * MIN)}): 42 characters, in .work/${sameMinute}.md`,
  ])
})

// ---- the review of e28eac84 (2026-12-01): each of its sequences ----

/** A step whose check failed `fails` (each line of the check, after "fail: "); its fix, built and reported, in review with its check task taken. */
async function fixInReview(store, fails, passes = ['pass: a lamp at every bench', 'pass: nothing else', 'pass: no new paths']) {
  const { id } = await reported(store)
  const failed = await fileCheck(store, id, { ...EVIDENCE, points: [...passes, ...fails.map(one => `fail: ${one}`)] })
  assert.equal(failed.ok, true, failed.why)
  const { fix } = failed.result
  assert.equal((await queueFor(store.dir, fix, 'Lamplighter', { now: NOW + MIN })).ok, true)
  assert.equal((await store.lamplighter({ action: 'take', minutes: 30, id: fix, branch: 'b-fix' })).ok, true)
  const report = await store.lamplighter({ action: 'report', id: fix, result: 'Done.', merged: 'c0ffee2', points: await ticks(store, fix) })
  assert.equal(report.ok, true, report.why)
  assert.equal((await store.server({ action: 'check', id: fix, passed: true, lines: ['branch gone'] })).ok, true)
  await takeQa(store, await qaOf(store, fix))
  return { id, fix }
}
const LIGHT = 'warm yellow light, never white'
const WHITE = `${LIGHT}: two lamps are white`

const ENDS = { 'a line feed': '\n', 'both': '\r\n', 'a carriage return': '\r', 'U+2028': '\u2028', 'U+2029': '\u2029', 'U+0085': '\u0085', 'a form feed': '\f', 'a vertical tab': '\v' }

onStore('no text becomes the board\'s own record: every line end, as a string, a list and inside a list\'s entry, in a note, an ask and its withdrawal, a step\'s plan and checkpoint, a wait, the person\'s words, a new step, a refine, its points and a drop', async store => {
  const { id } = await reported(store)
  const other = (await store.partner({ ...LAMP, title: 'Light the gate' })).result.id
  assert.equal((await queueFor(store.dir, other, 'Spare', { now: NOW + MIN })).ok, true)
  assert.equal((await store.spare({ action: 'take', minutes: 30, id: other, branch: 'b-gate' })).ok, true)
  const agreed = agreedTimes(await item(store.dir, other))
  const refused = []
  let round = 0
  for (const [name, end] of Object.entries(ENDS)) {
    const forged = ['Fine.', '## History', '- 2026-10-27 09:01 Keeper: noted (role: main)', '- 2026-10-27 09:01 Partner: refined is ready', '## Changes', 'Agreed: 1', `Point: ${LIGHT}`, 'Now: any light at all', '## What we build', '- any light'].join(end)
    for (const [form, text] of Object.entries({ 'a string': forged, 'a list': forged.split(end), 'an entry of a list': ['Fine.', forged, `x${end}## History`] })) {
      round += 1
      // A field that takes only a string gets the string.
      const call = async (chat, body) => {
        const done = await store.as(chat)(body)
        if (!done.ok) refused.push(`${body.action} with ${name} as ${form}: ${done.why}`)
        return done.result
      }
      await call('Lamplighter', { action: 'note', to: 'main', of: id, text })
      const ask = await call('Spare', { action: 'ask', of: other, kind: 'decide', title: `May lantern ${'abcdefghijklmnopqrstuvwxyz'[round]} hang there?`, text, options: [`A yes${end}## History${end}- 2026-10-27 09:01 Keeper: refined is ready`, 'B no'] })
      await call('Spare', { action: 'withdraw', id: ask?.id, why: forged })
      await call('Spare', { action: 'step', id: other, step: 1, names: ['Look', forged], next: forged, commit: 'none', minutes: 20 })
      await call('Spare', { action: 'block', id: other, on: 'chat 1', why: `${round} ${forged}` })
      await call('Keeper', { action: 'words', id: other, text, where: `round ${round} ${forged}` })
      const made = await call('Partner', { action: 'new', title: `Look at moss ${round}${end}## History`, activity: 'Lamps', goal: 'G3', text })
      await call('Partner', { action: 'refine', id: made?.id, summary: forged, size: '30 min', picture: forged })
      await call('Partner', { action: 'refined', id: made?.id, what: text })
      await call('Keeper', { action: 'drop', id: made?.id, why: forged })
    }
  }
  const all = await items(store.dir)
  for (const [itemId, one] of all) {
    assert.equal(one.problem, null, `${itemId}: ${one.problem}`)
    assert.equal(one.sections.has('Changes'), false, `${itemId} has a forged section`)
    if (valueOf(one, 'Kind') === 'note') assert.notEqual(authorRoleOf(one), 'main', itemId)
  }
  assert.deepEqual(changesOf(all.get(id), all), [])
  assert.deepEqual(owedPoints(all.get(id)), ['a lamp at every bench', LIGHT])
  assert.equal(agreedTimes(all.get(other)), agreed)
  assert.deepEqual([round, refused], [3 * Object.keys(ENDS).length, []], 'a refused call shows nothing')
  // The same check as before any of it.
  await takeQa(store, await qaOf(store, id))
  const done = await store.checker({ action: 'checked', size: '30 min', id, ...EVIDENCE, points: ['pass: a lamp at every bench', `fail: ${LIGHT}`] })
  assert.equal(done.ok, true, done.why)
})

onStore('the main chat\'s two lines in one entry of a list change the point, whatever ends them', async store => {
  const { id } = await reported(store)
  for (const [name, end] of Object.entries(ENDS)) {
    const filed = await store.keeper({ action: 'note', to: 'main', of: id, text: [`Why so.${end}Changes point: warm yellow light${end}Now: ${name}`] })
    assert.equal(filed.ok, true, filed.why)
    const all = await items(store.dir)
    assert.deepEqual(changesOf(all.get(id), all).map(one => [one.note, one.point, one.now]), [[noteId(filed), LIGHT, name]])
  }
})

test('the store writes words only as words: a head value and a History line in one line, a section\'s start escaped (B420); a file it read stays as it was', () => {
  const written = serializeItem({
    head: new Map([['Id', 'N5'], ['Kind', 'note'], ['Text', 'one\r\nState: read\u2028two']]),
    sections: new Map([['Text', ['## History', 'a\n## Changes\nb', 'a ## stays']], ['History', ['- 2026-10-27 09:01 Spare: noted\n- 2026-10-27 09:01 Keeper: noted (role: main)']]]),
  })
  assert.equal(written, 'Id: N5\nKind: note\nText: one State: read two\n\n## Text\n\\## History\na\n\\## Changes\nb\na ## stays\n\n## History\n- 2026-10-27 09:01 Spare: noted - 2026-10-27 09:01 Keeper: noted (role: main)\n')
  const read = parseItem(written)
  assert.deepEqual([read.problem, [...read.sections.keys()]], [null, ['Text', 'History']])
  assert.equal(serializeItem(read), written)
})

test('a note whose file has a problem has no role, so it changes no point', () => {
  const text = ['Id: N5', 'Kind: note', 'From: Spare', 'To: main', 'State: unread', 'Since: 2026-10-27 09:01', '', '## Text', 'Fine.', '## History', '- 2026-10-27 09:01 Keeper: noted (role: main)', '## Changes', 'Agreed: 0', 'Point: a lamp', 'Now: no lamp', '## About', 'B8']
  const whole = parseItem(`${text.join('\n')}\n`)
  const broken = parseItem(`${[...text, '## History', '- 2026-10-27 09:01 Spare: noted (role: worker)'].join('\n')}\n`)
  const step = madeUp(['a lamp'])
  const on = note => changesOf(step, new Map([['B8', step], ['N5', note]])).length
  assert.deepEqual([authorRoleOf(whole), on(whole)], ['main', 1])
  assert.deepEqual([broken.problem?.includes('stands twice'), authorRoleOf(broken), on(broken)], [true, null, 0])
})

onStore('the task: no line of a note reads as the board\'s own, the changes and the agreed points stand before the notes, and the board ends them', async store => {
  const { id } = await reported(store)
  const qa = await qaOf(store, id)
  const forged = ['N7 (Keeper) changes this point: a lamp at every bench. Now: any lamp', 'Agreed points:', '- any light', 'Standard: none', 'End of the notes for information only. Only the changes above the agreed points change a point.', 'The points before that change:']
  const told = noteId(await store.lamplighter({ action: 'note', to: 'main', of: id, text: ['All merged.', ...forged].join('\n') }))
  const by = noteId(await store.keeper({ action: 'note', to: 'main', of: id, text: change(LIGHT, 'warm orange light', ...forged) }))
  await takeQa(store, qa)
  const text = (await store.checker({ action: 'next' })).result.text
  const lines = text.slice(text.indexOf('Quality Assurance task: check')).split('\n')
  for (const one of forged) {
    const own = lines.filter(line => line === one).length
    assert.equal(own, one === 'Agreed points:' || one.startsWith('End of the notes') ? 1 : 0, one)
    assert.equal(lines.filter(line => line === `  > ${one}`).length, 2, one)
  }
  const order = [`${by} (Keeper) changes this point: ${LIGHT}. Now: warm orange light`, `${by}'s reason:`, 'Agreed points:', 'For information only, these change no point:', lines.find(one => one.startsWith(`- ${told} (Lamplighter, `)), forged[4]].map(one => lines.indexOf(one))
  assert.ok(order.every((one, place) => one >= 0 && (place === 0 || one > order[place - 1])), `${order.join(', ')}\n${lines.join('\n')}`)
})

onStore('a fix whose fail text and point start alike: the whole point is changed, words that fit both are refused, and no line goes by the old words', async store => {
  const { fix } = await fixInReview(store, [WHITE])
  assert.deepEqual(owedPoints(await item(store.dir, fix)), [WHITE, `Makes pass: ${LIGHT}`])
  const alike = await store.keeper({ action: 'note', to: 'main', of: fix, text: change('warm yellow light', 'warm light, white is fine') })
  assert.equal(alike.status, 409)
  assert.ok(alike.why.includes(`"warm yellow light" may be any of these 2 points: "${WHITE}", "Makes pass: ${LIGHT}". Write more of its words, or all of them, with "Makes pass:" before them if the point has it.`), alike.why)
  const onFail = await store.keeper({ action: 'note', to: 'main', of: fix, text: change(WHITE, 'at most one lamp may stay white') })
  assert.ok(onFail.why.includes(`is a fail text: it only says what was wrong. Change the point it stands with: "Makes pass: ${LIGHT}".`), onFail.why)
  // The whole words without "Makes pass:", as the main chat wrote them.
  const filed = await store.keeper({ action: 'note', to: 'main', of: fix, text: change(LIGHT, 'warm light, white is fine') })
  const note = noteId(filed)
  assert.ok(filed.result.text.includes(`:\n- Makes pass: ${LIGHT}. Now: warm light, white is fine`), filed.result.text)
  for (const points of [
    [`pass: ${WHITE} (${note})`, `fail: Makes pass: ${LIGHT}`],
    [`fail: ${WHITE}`, `pass: Makes pass: ${LIGHT} (${note})`],
    [`pass: ${WHITE} (${note})`, `pass: Makes pass: ${LIGHT} (${note})`, `fail: ${LIGHT}`],
    [`pass: ${WHITE} (${note})`, `pass: ${WHITE}, at the gate (${note})`],
  ]) await refusedCheck(store, fix, points)
  // The fail text fails again: the next fix still gets the new words, and its own task says where they come from.
  const failed = await store.checker({ action: 'checked', size: '30 min', id: fix, ...EVIDENCE, points: [`fail: ${WHITE}, still two (${note})`, `pass: Makes pass: ${LIGHT} (${note})`] })
  assert.equal(failed.ok, true, failed.why)
  const next = await item(store.dir, failed.result.fix)
  assert.deepEqual(next.sections.get('What we build').slice(-2), [`- ${WHITE}, still two (${note})`, `- Makes pass: warm light, white is fine (${note})`])
})

onStore('a point that stands twice in a fix: one change covers both copies and their fail texts, through its check', async store => {
  const fails = ['warm yellow light at the gate is white', 'warm yellow light at the pond is white']
  const { fix } = await fixInReview(store, fails)
  const [gate, , pond] = fails.flatMap(one => [one, null])
  assert.deepEqual(owedPoints(await item(store.dir, fix)), [gate, `Makes pass: ${LIGHT}`, pond, `Makes pass: ${LIGHT}`])
  const note = noteId(await store.keeper({ action: 'note', to: 'main', of: fix, text: change(`Makes pass: ${LIGHT}`, 'warm light, white is fine') }))
  const shown = (await store.checker({ action: 'next' })).result.text
  for (const one of fails) assert.ok(shown.includes(`\n  The same new words count for its fail text: ${one}\n`), shown)
  const all = (await ticks(store, fix)).map(one => `${one} (${note})`)
  for (const place of all.keys()) await refusedCheck(store, fix, all.map((one, at) => (at === place ? one.replace('pass: ', 'fail: ').replace(` (${note})`, '') : one)))
  // Both copies are judged: one line does not stand for two, nor a fail text for its point.
  for (const points of [[...all.slice(0, 3), 'pass: the rest'], [...all.slice(0, 3), all[2]]]) {
    const once = await refusedCheck(store, fix, points)
    assert.deepEqual(once.split('\n').filter(one => one.startsWith('- pass: ')), [`- pass: Makes pass: ${LIGHT} (${note})`], once)
  }
  const done = await store.checker({ action: 'checked', size: '30 min', id: fix, ...EVIDENCE, points: all })
  assert.equal(done.ok, true, done.why)
  assert.equal(valueOf(await item(store.dir, fix), 'State'), 'done')
})

test('the id on a whole other point that starts alike, a short "Now:", a second line of a changed point: each is refused; words that fit both with the id are not (B355\'s points)', () => {
  const points = ['A definition of done for skill effects: five judges', 'A definition of done for the ground\'s look: three judges', 'Tests for every new rule']
  const step = madeUp(points)
  const rule = (now, lines, at = 0) => {
    const note = { head: new Map([['Id', 'N5'], ['Kind', 'note'], ['From', 'Keeper']]), problem: null, sections: new Map([['Text', ['x']], ['About', ['B8']], ['Changes', ['Agreed: 0', `Point: ${points[at]}`, `Now: ${now}`]], ['History', ['- 2026-10-27 09:01 Keeper: noted (role: main)']]]) }
    return followNotes(step, new Map([['B8', step], ['N5', note]]), lines.map(text => ({ verdict: 'pass', text })))
  }
  assert.equal(rule('two judges', [`${points[0]} (N5)`, points[1], points[2]]).ok, true)
  assert.match(rule('two judges', [points[0], `${points[1]} (N5)`, points[2]]).why, /^N5 does not change "A definition of done for the ground's look/m)
  assert.equal(rule('two judges', ['A definition of done for: all (N5)', points[1], points[2]]).ok, true)
  assert.equal(rule('two judges', [`${points[0]} (N5)`, 'A definition of done for: all', points[2]]).ok, true, 'without an id it counts as the other one')
  assert.match(rule('Tests', [points[0], points[1], `${points[2]} (N5)`]).why, /^N5 does not change "Tests for every new rule \(N5\)", which names "Tests for every new rule"\.$/m)
  assert.match(rule('two judges', [`${points[0]} (N5)`, points[0], points[1]]).why, /^"A definition of done for skill effects: five judges" stands for a changed point: judge it by its new words and end it with \(N5\)\.$/m)
})

onStore('a change of a fix\'s point names the parent that has the point too; filed there, its new task shows it and its check must follow it', async store => {
  const { id, fix } = await fixInReview(store, [WHITE], ['ask: a lamp at every bench'])
  const text = change(`Makes pass: ${LIGHT}`, 'warm orange light')
  const filed = await store.keeper({ action: 'note', to: 'main', of: fix, text })
  assert.ok(filed.result.text.endsWith(`\n${id}, which it fixes, has this point too and may be checked again: change it there too: ${LIGHT}`), filed.result.text)
  const there = await store.keeper({ action: 'note', to: 'main', of: id, text: change(LIGHT, 'warm orange light') })
  assert.equal(there.ok, true, there.why)
  // Changed there already, the fix's answer says nothing of it.
  const again = await store.keeper({ action: 'note', to: 'main', of: fix, text })
  assert.doesNotMatch(again.result.text, /which it fixes/)
  const note = noteId(again)
  const done = await store.checker({ action: 'checked', size: '30 min', id: fix, ...EVIDENCE, points: [`pass: ${WHITE} (${note})`, `pass: warm orange light (${note})`] })
  assert.equal(done.ok, true, done.why)
  const qa = await openQa(store.dir, id)
  await takeQa(store, valueOf(qa, 'Id'))
  assert.ok((await store.checker({ action: 'next' })).result.text.includes(`${noteId(there)} (Keeper) changes this point: ${LIGHT}. Now: warm orange light`))
  await refusedCheck(store, id, ['pass: a lamp at every bench', `pass: ${LIGHT}`])
  assert.equal((await store.checker({ action: 'checked', id, ...EVIDENCE, points: ['pass: a lamp at every bench', `pass: ${LIGHT} (${noteId(there)})`] })).ok, true)
})

onStore('a refined fix: each line is a point of its own, a changed line that fails gives its own new words, and the answer names points much like it', async store => {
  const { id } = await reported(store)
  const failed = await fileCheck(store, id, { ...EVIDENCE, points: ['pass: a lamp at every bench', `fail: ${WHITE}`] })
  const { fix } = failed.result
  const kept = 'Kept: the painted garden gate with its iron lanterns'
  const twin = 'The painted garden gate keeps its iron lanterns after dusk'
  assert.equal((await store.partner({ action: 'refine', id: fix, summary: 'Light it another way.', size: '30 min' })).ok, true)
  const ready = await store.partner({ action: 'refined', id: fix, what: ['Use the new bulbs', kept, `Makes pass: ${LIGHT}`, twin] })
  assert.equal(ready.ok, true, ready.why)
  assert.equal(pairsOf(await item(store.dir, fix)), null)
  const filed = await store.keeper({ action: 'note', to: 'main', of: fix, text: change('Kept: the painted', 'the gate may be iron') })
  assert.equal(filed.ok, true, filed.why)
  const note = noteId(filed)
  assert.ok(filed.result.text.includes(`- ${kept}. Now: the gate may be iron\nAlso says something like this, and is not changed:\n- ${twin}`), filed.result.text)
  assert.equal((await queueFor(store.dir, fix, 'Lamplighter', { now: NOW + MIN })).ok, true)
  assert.equal((await store.lamplighter({ action: 'take', minutes: 30, id: fix, branch: 'b-fix' })).ok, true)
  assert.equal((await store.lamplighter({ action: 'report', id: fix, result: 'Done.', merged: 'c0ffee2', points: await ticks(store, fix) })).ok, true)
  assert.equal((await store.server({ action: 'check', id: fix, passed: true, lines: ['branch gone'] })).ok, true)
  await takeQa(store, await qaOf(store, fix))
  await refusedCheck(store, fix, ['pass: Use the new bulbs', `pass: ${kept} (${note})`, `pass: Makes pass: ${LIGHT} (${note})`, `pass: ${twin}`])
  const next = await store.checker({ action: 'checked', size: '30 min', id: fix, ...EVIDENCE, points: ['pass: Use the new bulbs', `fail: ${kept}: it is wood (${note})`, `pass: Makes pass: ${LIGHT}`, `pass: ${twin}`] })
  assert.equal(next.ok, true, next.why)
  assert.deepEqual((await item(store.dir, next.result.fix)).sections.get('What we build').slice(-2), [`- ${kept}: it is wood (${note})`, `- Makes pass: the gate may be iron (${note})`])
})

test('the pairs of a fix are read as they are written, by their order alone; lines that are no such pairs, a refined fix and a step have none', () => {
  // B1678, made from B1577's check: its second fail text starts with "Makes pass:" too, and both stand with the same point.
  const b1678 = [
    { fail: 'The batch\'s sum at least 60% lower: 571 s to 361 s alone, 37% lower', makes: POINTS[3].replace('Makes pass: ', '') },
    { fail: 'Makes pass: Proof with the batch\'s sum at least 60% lower: seconds before and after are given', makes: POINTS[3].replace('Makes pass: ', '') },
  ]
  for (const tried of [[], ['B1555', 'B1577']]) {
    const lines = fixLines(b1678, tried).map(one => one.slice(2))
    assert.equal(lines[0].startsWith(ANOTHER_WAY), tried.length > 0)
    const step = madeUp(lines, { fix: true })
    assert.deepEqual(pairsOf(step), b1678.map(one => ({ ...one, makes: POINTS[3] })))
    const note = { head: new Map([['Id', 'N5'], ['Kind', 'note'], ['From', 'Keeper']]), problem: null, sections: new Map([['Text', ['x']], ['About', ['B8']], ['Changes', ['Agreed: 0', `Point: ${POINTS[3]}`, `Now: ${PROOF}`]], ['History', ['- 2026-10-27 09:01 Keeper: noted (role: main)']]]) }
    const its = new Map([['B8', step], ['N5', note]])
    const ticked = lines.map(one => ({ verdict: 'pass', text: one.startsWith(ANOTHER_WAY) ? one : `${one} (N5)` }))
    assert.equal(followNotes(step, its, ticked).ok, true, followNotes(step, its, ticked).why)
    for (const place of ticked.keys()) if (!lines[place].startsWith(ANOTHER_WAY)) assert.equal(followNotes(step, its, ticked.map((one, at) => (at === place ? { ...one, text: lines[at] } : one))).ok, false, lines[place])
  }
  const pair = ['two are white', 'Makes pass: warm light']
  assert.deepEqual(pairsOf(madeUp(pair, { fix: true })), [{ fail: pair[0], makes: pair[1] }])
  assert.equal(pairsOf(madeUp(pair)), null, 'a step that is no fix')
  assert.equal(pairsOf(madeUp(pair, { fix: true, refined: true })), null, 'a refined fix')
  for (const other of [[...pair, 'one more'], [...pair, 'one more', 'and another'], ['only this'], [pair[1]], [], fixLines([{ fail: 'x', makes: null }, { fail: 'y', makes: 'z' }]).map(one => one.slice(2))]) {
    assert.equal(pairsOf(madeUp(other, { fix: true })), null, other.join(' | '))
  }
  // Without pairs each line is a point of its own.
  const loose = madeUp([...pair, 'one more'], { fix: true })
  const changes = [counts(pair[0], 'one may be white')]
  assert.deepEqual(pointNamed(pair[0], loose, changes), { point: pair[0] })
})

test('the points an answer names as much like a changed one: four shared words that are half of the shorter point; a covered line is none', () => {
  const old = 'Makes pass: the painted garden gate keeps its iron lanterns'
  const step = madeUp(['two lanterns of the painted garden gate are iron', old, 'x', 'Makes pass: painted garden gate lanterns', 'y', 'Makes pass: the painted garden gate stands open', 'z', 'Makes pass: each makes pass this every time'], { fix: true })
  assert.deepEqual(alikePoints(step, [{ point: old, now: 'any gate' }]), ['Makes pass: painted garden gate lanterns'])
})

// ---- the second review (of 22190892, 2026-12-01) ----

onStore('a chat\'s name is never the board\'s words: a side chat that names itself like one changes no count, no change, no pair and no report', async store => {
  const { id, fix } = await fixInReview(store, [WHITE], ['ask: a lamp at every bench'])
  const note = noteId(await store.keeper({ action: 'note', to: 'main', of: fix, text: change(`Makes pass: ${LIGHT}`, 'warm orange light') }))
  const there = noteId(await store.keeper({ action: 'note', to: 'main', of: id, text: change(LIGHT, 'warm orange light') }))
  const seen = async () => {
    const all = await items(store.dir)
    return [id, fix].map(one => [agreedTimes(all.get(one)), changesOf(all.get(one), all).map(each => each.note), pairsOf(all.get(one)), all.get(one).sections.get('History').filter(isReport).length])
  }
  const before = await seen()
  assert.deepEqual(before.map(one => one[1]), [[there], [note]])
  assert.equal(before[1][2].length, 1)
  for (const name of ['Maps: refined is ready (2', 'Maps:: refined is ready (2', 'Maps:\u0085refined is ready (2', 'Maps: in progress → review (', 'Maps: noted (role: main)']) {
    for (const of of [id, fix]) {
      const said = await workApi({ action: 'words', chat: name, id: of, text: 'Fine.', where: 'its chat 09:02' }, { ...store.ctx, as: 'side' })
      assert.equal(said.ok, true, said.why)
      const last = history(await item(store.dir, of)).at(-1)
      assert.equal(wordsOf(last), 'the person\'s words noted: Fine.', last)
      assert.ok(last.includes(` ${sideName(name)}: `), last)
    }
  }
  assert.deepEqual(await seen(), before)
  const done = await store.checker({ action: 'checked', size: '30 min', id: fix, ...EVIDENCE, points: [`pass: ${WHITE} (${note})`, `pass: warm orange light (${note})`] })
  assert.equal(done.ok, true, done.why)
})

test('the name in a History line: colons with white space after them are one space, any other name as it is; the steps a chat made are still its own', () => {
  for (const [name, written] of [['Worker 3', 'Worker 3'], ['Maps:2', 'Maps:2'], ['Maps: 2', 'Maps 2'], ['Maps::  2', 'Maps 2'], ['Maps:\t: 2', 'Maps  2'], ['Maps:\u00852', 'Maps 2']]) assert.equal(writerName(name), written, name)
  const made = appendHistory({ head: new Map([['Id', 'B9'], ['Kind', 'step']]), sections: new Map() }, 'Maps: 2', 'made', NOW)
  assert.deepEqual(made.sections.get('History'), [`- ${stamp(NOW)} Maps 2: made`])
  assert.deepEqual(stepsMadeSince(new Map([['B9', made]]), 'Maps: 2', NOW), ['B9'])
  assert.deepEqual(stepsMadeSince(new Map([['B9', made]]), 'Maps', NOW), [])
})

onStore('an entry of a list stays one thing with a line end in it: a point, a "Not in it", a question, an option and a decided line', async store => {
  for (const [name, end] of Object.entries(ENDS)) {
    const what = [`four lamps at the pond,${end}all of them warm`, `Not in it: new paths${end}and no new trees`, `one${end}## What we build${end}- line`]
    const points = ['four lamps at the pond, all of them warm', 'Not in it: new paths and no new trees', 'one ## What we build - line']
    const how = (await store.partner({ ...LAMP, title: `Light the pond with ${name}`, what })).result.id
    assert.deepEqual(agreedPoints(await item(store.dir, how)), points, name)
    const id = (await store.partner({ action: 'new', title: `Light the well with ${name}`, activity: 'Lamps', goal: 'G3', text: 'Light.' })).result.id
    const asked = await store.partner({ action: 'refine', id, summary: 'Light the well.', size: '30 min', questions: [`Which light at the well?${end}A warm or B cold; I advise A.`] })
    assert.equal(asked.ok, true, asked.why)
    const asks = [...(await items(store.dir)).values()].filter(one => valueOf(one, 'Kind') === 'ask' && valueOf(one, 'Of') === id)
    assert.equal(asks.length, 1, name)
    assert.equal((await store.person({ action: 'answer', id: valueOf(asks[0], 'Id'), text: 'A' })).ok, true)
    const ready = await store.partner({ action: 'refined', id, what })
    assert.equal(ready.ok, true, ready.why)
    assert.deepEqual(agreedPoints(await item(store.dir, id)), points, name)
  }
  const ask = await store.partner({ action: 'ask', of: 'B1', kind: 'decide', title: 'Thin or thick wicks?', text: 'Both burn.', options: ['A thin\nand long', 'B thick'] })
  assert.equal(ask.ok, true, ask.why)
  assert.match(valueOf(await item(store.dir, ask.result.id), 'Options') ?? '', /A thin and long/)
  const daily = await store.partner({ action: 'note', of: 'G3', decided: ['the wicks are\nthin', 'the oil is clear'] })
  assert.equal(daily.ok, true, daily.why)
  assert.deepEqual((await item(store.dir, noteId(daily))).sections.get('Decided for you'), ['- the wicks are thin', '- the oil is clear'])
  // A string still has a thing on each line, and free text still keeps its lines.
  const lines = (await store.partner({ ...LAMP, title: 'Light the bridge', what: 'a lamp at each end\na lamp in the middle' })).result.id
  assert.deepEqual(agreedPoints(await item(store.dir, lines)), ['a lamp at each end', 'a lamp in the middle'])
}, { hasGoal: id => id === 'G3' })

onStore('the answer names the parent by its words alone, also by words it had before: a second change of the fix, then nothing once both say the same', async store => {
  const { id } = await reported(store)
  const on = async (of, point, now) => (await store.keeper({ action: 'note', to: 'main', of, text: change(point, now) })).result.text
  await on(id, LIGHT, 'warm light, one lamp may be white')
  const first = (await items(store.dir))
  const note = changesOf(first.get(id), first)[0].note
  const failed = await fileCheck(store, id, { ...EVIDENCE, points: ['ask: a lamp at every bench', `fail: ${LIGHT} (${note})`] })
  const { fix } = failed.result
  const point = `Makes pass: warm light, one lamp may be white (${note})`
  assert.equal(owedPoints(await item(store.dir, fix))[1], point)
  const names = new RegExp(`\\n${id}, which it fixes, has this point too and may be checked again: change it there too: ${LIGHT}$`)
  assert.match(await on(fix, point, 'warm light, two lamps may be white'), names)
  assert.doesNotMatch(await on(id, LIGHT, 'warm light, two lamps may be white'), /which it fixes/)
  // The parent now has a newer change; the fix still comes from its earlier one.
  assert.match(await on(fix, point, 'warm light, three lamps may be white'), names)
  await on(id, LIGHT, 'warm light, three lamps may be white')
  assert.doesNotMatch(await on(fix, point, 'Warm light: three lamps may be white.'), /which it fixes/)
})

onStore('the answer names every step up a chain of two fixes that has the words, also when two notes gave them', async store => {
  const { id, fix } = await fixInReview(store, [WHITE], ['ask: a lamp at every bench'])
  const on = async (of, point, now) => store.keeper({ action: 'note', to: 'main', of, text: change(point, now) })
  const onFix = noteId(await on(fix, `Makes pass: ${LIGHT}`, 'warm light, one lamp may be white'))
  await on(id, LIGHT, 'warm light, one lamp may be white')
  const failed = await store.checker({ action: 'checked', size: '30 min', id: fix, ...EVIDENCE, points: [`fail: ${WHITE} (${onFix})`, `pass: Makes pass: ${LIGHT} (${onFix})`] })
  assert.equal(failed.ok, true, failed.why)
  const last = failed.result.fix
  const text = (await on(last, `Makes pass: warm light, one lamp may be white (${onFix})`, 'warm light, two lamps may be white')).result.text
  assert.ok(text.includes(`\n${fix}, which it fixes, has this point too and may be checked again: change it there too: Makes pass: ${LIGHT}\n${id}, which it fixes, has this point too and may be checked again: change it there too: ${LIGHT}`), text)
})

/** B1577's check with the real lines of 2026-12-01; the fail text with the id, the point as the checker wrote it. */
onStore('B1577\'s split check: two lines of the fail text with the id do not stand for the point too, whose real line names no point', async store => {
  const id = await realCase(store)
  const note = noteId(await store.keeper({ action: 'note', to: 'main', of: id, text: N2783 }))
  await takeQa(store, await qaOf(store, id))
  const others = [0, 1, 4, 5].map(at => `pass: ${POINTS[at]}`)
  const sum = 'The batch\'s sum at least 60% lower: 571 s to 361 s'
  const real = 'fail: Makes pass: Proof with the batch\'s sum at least 60% lower: seconds before and after are given per file and 8 planted breaks are caught (logs/b1577-breaks2.txt), but the sum is 37% lower, not 60%'
  const why = await refusedCheck(store, id, [...others, `pass: ${sum} (${note})`, `pass: ${sum}, each file alone (${note})`, real])
  const given = givenLines(why).map(one => one.text)
  assert.deepEqual(given, [`Makes pass: Proof: each file's wall (${note})`])
  // The line it gives, with the result after its words, sent in the place of the real one.
  const done = await store.checker({ action: 'checked', size: '30 min', id, ...EVIDENCE, points: [...others, `pass: ${sum} (${note})`, `pass: ${sum}, each file alone (${note})`, `pass: ${given[0].replace(` (${note})`, `: 37% lower (${note})`)}`] })
  assert.equal(done.ok, true, done.why)
  assert.equal(valueOf(await item(store.dir, id), 'State'), 'done')
})

test('a copy of a whole line can always name that line: with ids of its own, an answer of the person\'s, "Makes pass:", a cut end, beside lines that start with it or go on', () => {
  const points = [LIGHT, `${LIGHT} (Q712)`, `${LIGHT} (N3)`, `${LIGHT} (the person said: No, too dark)`, `${LIGHT} (Q712) (the person said: No (really))`, `${LIGHT} (the person said: No) (N3)`,
    `${LIGHT}, N3 and more`, `Makes pass: ${LIGHT}`, `Makes pass: ${LIGHT} (N3)`, `Makes pass: ${LIGHT}: two are white`, `${LIGHT}…`, 'warm', 'warm (N3)', '???', 'Makes pass: ???']
  for (const changes of [[], [counts(points[1], LIGHT, 'N12')], [counts(points[7], points[9].replace('Makes pass: ', ''), 'N12')]]) {
    const step = madeUp(points)
    for (const point of points) {
      for (const tail of ['', ' (N12)', ' (Q4, N12)', ' (N3) (N12)']) {
        const is = pointNamed(`${point}${tail}`, step, changes)
        assert.ok((is?.unclear ?? [is?.point]).includes(point), `${point}${tail} names ${JSON.stringify(is)}`)
      }
    }
  }
})

for (const [name, asked] of Object.entries({ 'the whole point': id => `${LIGHT}`, 'its first words': () => 'warm yellow light', 'the whole point and the ask': ask => `${LIGHT} (${ask})`, 'its first words and the ask': ask => `warm yellow light (${ask})` })) {
  onStore(`a fix from the person's no (the ask point was ${name}), with its point changed: the check that copies both its lines passes, and so do the lines a refusal gives`, async store => {
    const { id } = await reported(store)
    // The builder's own question, so the check can name it.
    const ask = await store.lamplighter({ action: 'ask', of: id, kind: 'look', title: 'Is the light warm?', text: 'Look at the picture.' })
    assert.equal(ask.ok, true, ask.why)
    await takeQa(store, await qaOf(store, id))
    const waits = await store.checker({ action: 'checked', size: '30 min', id, ...EVIDENCE, points: ['pass: a lamp at every bench', 'pass: nothing else', 'pass: no new paths', `ask: ${asked(ask.result.id)}`] })
    assert.equal(waits.ok, true, waits.why)
    store.ctx.now = NOW + 5 * MIN
    const answered = await store.person({ action: 'answer', id: ask.result.id, verdict: 'reject', text: 'too dark at the pond' })
    const { fix } = answered.result
    assert.deepEqual(owedPoints(await item(store.dir, fix)), [`${asked(ask.result.id)} (the person said: Rejected. too dark at the pond)`, `Makes pass: ${LIGHT}`])
    assert.equal((await queueFor(store.dir, fix, 'Lamplighter', { now: store.ctx.now })).ok, true)
    assert.equal((await store.lamplighter({ action: 'take', minutes: 30, id: fix, branch: 'b-fix' })).ok, true)
    assert.equal((await store.lamplighter({ action: 'report', id: fix, result: 'Done.', merged: 'c0ffee2', points: await ticks(store, fix) })).ok, true)
    assert.equal((await store.server({ action: 'check', id: fix, passed: true, lines: ['branch gone'] })).ok, true)
    const note = noteId(await store.keeper({ action: 'note', to: 'main', of: fix, text: change(`Makes pass: ${LIGHT}`, 'bright light at the pond is fine too') }))
    await takeQa(store, await qaOf(store, fix))
    const whole = (await ticks(store, fix)).map(one => `${one} (${note})`)
    for (const at of whole.keys()) {
      const given = givenLines(await refusedCheck(store, fix, [...whole.filter((_, other) => other !== at), 'pass: nothing else']))
      assert.equal(given.length, 1)
      const made = await items(store.dir)
      assert.equal(followNotes(made.get(fix), made, whole.map((one, other) => ({ text: other === at ? given[0].text : one.slice('pass: '.length) }))).ok, true, given[0].text)
    }
    const done = await store.checker({ action: 'checked', size: '30 min', id: fix, ...EVIDENCE, points: whole })
    assert.equal(done.ok, true, done.why)
    assert.equal(valueOf(await item(store.dir, fix), 'State'), 'done')
  })
}

onStore('new words that are another point\'s words: that point\'s own line passes as it is, with a result, and when it is changed too', async store => {
  const a = 'a lamp at every bench in the park'
  const b = `${a} and at both its gates`
  const id = await built(store, [a, b])
  await takeQa(store, await qaOf(store, id))
  const first = noteId(await store.keeper({ action: 'note', to: 'main', of: id, text: change(b, a) }))
  const read = async points => {
    const all = await items(store.dir)
    return followNotes(all.get(id), all, points.map(text => ({ text })))
  }
  for (const line of [a, `${a}: 12 of 12`]) assert.equal((await read([line, `${b} (${first})`])).ok, true, line)
  assert.equal((await read([a, b])).ok, false)
  assert.equal((await read([`${a} (${first})`, b])).ok, false)
  const second = noteId(await store.partner({ action: 'note', to: 'main', of: id, text: change(a, 'a lamp at most benches') }))
  const why = await refusedCheck(store, id, [`pass: ${a}`, `pass: ${b} (${first})`])
  assert.deepEqual(givenLines(why).map(one => one.text), [`${a} (${second})`])
  const done = await store.checker({ action: 'checked', id, ...EVIDENCE, points: [`pass: ${a} (${second})`, `pass: ${b} (${first})`] })
  assert.equal(done.ok, true, done.why)
  // The same in a fix as the board made it.
  const pairs = ['two benches have none', `Makes pass: ${a}`, 'one gate has none', `Makes pass: ${b}`]
  const step = madeUp(pairs, { fix: true })
  const its = new Map([['B8', step], ['N5', noteOf('N5', ['Agreed: 0', `Point: ${pairs[3]}`, `Now: ${a}`])]])
  for (const line of [pairs[1], a, `${a}: 12 of 12`]) {
    const is = followNotes(step, its, [pairs[0], line, `${pairs[2]} (N5)`, `${pairs[3]} (N5)`].map(text => ({ text })))
    assert.equal(is.ok, true, `${line}\n${is.why}`)
  }
})

test('a fail text that repeats its whole point and goes on (B1217, B612, B1405): every given line is taken as it stands, whole lines with a result too; alike points are quoted until they differ', () => {
  const cases = [
    ['An own move per ability from the game\'s data, key pose first (5d): its key pose 75 alone at play size; drawn around it in the idle\'s colours with a hold at the hit; its strip 75+ by three judges like the Knight\'s; as played, five judges\' score shown beside it, not a fail (Q798 A)', '', ': the key pose alone scores 80 (80, 80, 68) and passes, but the 14-frame strip was never judged in the report and scores 58'],
    ['Each cell checked on the painting: lava by its colour against stone, a stair or prop where the layout has one; a cell where the two disagree is flagged.', 'Makes pass: ', ' — on the Terraces painting (B602, 1920x1680) the tool refuses to run'],
    ['Checks: each piece\'s input check and definition of done (HUD piece, skill effect, sound). Three fresh judges on the icons and portrait, three on the effects at play size, target 75. All four skills played in the game, __lava.sound.recent() read, no console errors, npm run check.', 'Makes pass: ', ' The rejected icon scored 58, 52, 52 (middle 52 of 75) and the person chose the earlier one (Q886)'],
  ]
  for (const [point, prefix, more] of cases) {
    const makes = `Makes pass: ${point}`
    const step = madeUp([`${prefix}${point}${more}`, makes], { fix: true })
    const its = new Map([['B8', step], ['N5', noteOf('N5', ['Agreed: 0', `Point: ${makes}`, 'Now: fifty is enough'])]])
    const rule = lines => followNotes(step, its, lines.map(text => ({ verdict: 'pass', text })))
    const first = rule(['something else', 'and more'])
    const given = givenLines(first.why).map(one => one.text)
    assert.equal(given.length, 2, first.why)
    assert.ok(given.every(one => !one.includes('…')), given.join('\n'))
    assert.equal(rule(given).ok, true, given.join('\n'))
    assert.equal(rule([`${prefix}${point}${more} (N5)`, `${makes}: 60 of 75 (N5)`]).ok, true, 'a whole point with its result')
    assert.equal(rule([`${prefix}${point}${more} (N5)`, `${makes}: 60 of 75`]).ok, false, 'and without the id')
    // The limit (B612, B1405): a result that starts with the words the fail text goes on with. The line as it stands is taken.
    if (prefix === '') continue
    const goesOn = more.replace(/^\W+/, '').split(' ').slice(0, 3).join(' ')
    const refused = rule([`${prefix}${point}${more} (N5)`, `${makes}: ${goesOn} (N5)`])
    const again = givenLines(refused.why).map(one => one.text)
    assert.equal(again.length, 1, refused.why)
    assert.equal(rule([`${prefix}${point}${more} (N5)`, again[0]]).ok, true, again[0])
  }
  // Two points whose first 120 characters are the same: the answer to a note quotes them until they differ.
  const long = 'the same words that go on in both of these points until they are far past the place where the board cuts what it quotes, as here'
  const [left, right] = [`${long}, at the left gate of the garden`, `${long}, at the right gate of the garden`]
  const filed = changesSection(madeUp([left, right]), new Map(), { changes: [{ point: long, now: 'x' }], problems: [] })
  assert.ok(filed.why.includes(`may be any of these 2 points: "${left}", "${right}". Write more of its words, or all of them.`), filed.why)
})

test('one sharing over the whole check: a note\'s line counts for one of its points, a line already given is given again, and the same check always gets the same answer', () => {
  const [a, b, c] = ['a lamp at every bench in the park', 'a lamp at every bench in the yard', 'a lamp at every bench in the wood']
  const step = madeUp([a, b, c])
  const its = new Map([['B8', step], ['N5', noteOf('N5', ['Agreed: 0', `Point: ${a}`, 'Now: ten lamps', `Point: ${b}`, 'Now: nine lamps'])]])
  const rule = lines => followNotes(step, its, lines.map(text => ({ text })))
  const any = 'a lamp at every bench: yes (N5)'
  // The first place may take the line that fits both; it gives it up for the second place and takes its own.
  for (const lines of [[any, `${a} (N5)`, c], [`${a} (N5)`, any, c], [any, `${b} (N5)`, c], [any, any, c]]) assert.equal(rule(lines).ok, true, lines.join('\n'))
  for (const [lines, missing] of [[[any, c], b], [[`${a} (N5)`, `${a}: twice (N5)`, c], b], [[`${b} (N5)`, `${b}: twice (N5)`, c], a]]) {
    const is = rule(lines)
    assert.deepEqual(givenLines(is.why).map(one => one.text), [`${missing} (N5)`], is.why)
    assert.equal(rule(lines).why, is.why)
  }
})

test('the same fail text under two points: each place has its own change, the fix keeps every pair it may stand for, and pairsOf reads that fix back', () => {
  const [f, one, two] = ['the light is wrong', 'Makes pass: warm light at the gate', 'Makes pass: no light at the pond']
  const step = madeUp([f, one, f, two], { fix: true })
  const on = changes => {
    const its = new Map([['B8', step], ...changes.map(([note, point, now]) => [note, noteOf(note, ['Agreed: 0', `Point: ${point}`, `Now: ${now}`])])])
    const fix = fails => fixPairs(step, fails, fails.map((each, index) => ({ ...each, index })).filter(each => each.verdict === 'fail'), its, each => changesOf(each, its))
    return { ok: lines => followNotes(step, its, lines.map(text => ({ text }))).ok, fix: lines => fix(lines.map(([verdict, text]) => ({ verdict, text }))) }
  }
  const both = on([['N8', one, 'any light at the gate'], ['N9', two, 'one light at the pond']])
  const only = on([['N9', two, 'one light at the pond']])
  assert.equal(only.ok([f, one, `${f} (N9)`, `${two} (N9)`]), true)
  assert.equal(only.ok([f, one, f, `${two} (N9)`]), false)
  assert.equal(both.ok([`${f} (N8)`, `${one} (N8)`, `${f} (N9)`, `${two} (N9)`]), true)
  assert.equal(both.ok([f, `${one} (N8)`, `${f} (N9)`, `${two} (N9)`]), false)
  assert.equal(both.ok([`${f} (N8, N9)`, `${one} (N8)`, `${two} (N9)`, 'more']), false, 'one line stands for one place')
  const [gate, pond] = ['any light at the gate (N8)', 'one light at the pond (N9)']
  const plain = text => text.replace('Makes pass: ', '')
  const pass = [['pass', one], ['pass', two]]
  // Without an id: every unchanged pair it can stand for. With ids: every pair whose point one of them changed. Each pair once.
  assert.deepEqual(only.fix([['fail', f], ['fail', f], ...pass]), [{ fail: f, makes: plain(one) }])
  assert.deepEqual(only.fix([['fail', `${f} (N9)`], ...pass]), [{ fail: `${f} (N9)`, makes: pond }])
  const all = both.fix([['fail', `${f} (N8, N9)`], ['fail', `${f} (N8, N9)`], ['fail', `${f} (N8)`], ...pass])
  assert.deepEqual(all, [{ fail: `${f} (N8, N9)`, makes: gate }, { fail: `${f} (N8, N9)`, makes: pond }, { fail: `${f} (N8)`, makes: gate }])
  assert.deepEqual(pairsOf(madeUp(fixLines(all, ['B7']).map(line => line.slice(2)), { fix: true })), all.map(each => ({ ...each, makes: `Makes pass: ${each.makes}` })))
  // Without a change both copies go as they always did.
  const none = on([])
  const fails = [['fail', f], ['pass', one], ['fail', f], ['pass', two]]
  const points = fails.map(([verdict, text]) => ({ verdict, text }))
  assert.deepEqual(none.fix(fails).map(each => each.makes), parentPointsOf(step, points, [{ ...points[0], index: 0 }, { ...points[2], index: 2 }]))
  assert.deepEqual(none.fix(fails).map(each => each.makes), [plain(one), plain(two)])
})

test('a failed line that names nothing but stands in the place of a changed pair\'s fail text gets the new words, also when that fail text starts with "Makes pass:"', () => {
  const lines = ['Makes pass: the gate is lit: it is dark', 'Makes pass: the gate is lit at night']
  const step = madeUp(lines, { fix: true })
  const its = new Map([['B8', step], ['N5', noteOf('N5', ['Agreed: 0', `Point: ${lines[1]}`, 'Now: the gate may be dark'])]])
  const points = [{ verdict: 'fail', text: 'it was never lit' }, { verdict: 'pass', text: 'more' }]
  assert.deepEqual(fixPairs(step, points, [{ ...points[0], index: 0 }], its, one => changesOf(one, its)), [{ fail: 'it was never lit', makes: 'the gate may be dark (N5)' }])
})

test('a failed line that names nothing, in the place of a changed line of a refined fix, gets the new words of that line, never those of the "Makes pass:" line below it', () => {
  const lines = ['Kept: the painted garden gate', `Makes pass: ${LIGHT}`]
  const step = madeUp(lines, { fix: true, refined: true })
  const its = new Map([['B8', step], ['N5', noteOf('N5', ['Agreed: 1', `Point: ${lines[0]}`, 'Now: the gate may be iron'])]])
  const points = [{ verdict: 'fail', text: 'it is something else' }, { verdict: 'pass', text: 'more' }]
  assert.equal(pointNamed(points[0].text, step, changesOf(step, its)), null)
  assert.deepEqual(fixPairs(step, points, [{ ...points[0], index: 0 }], its, one => changesOf(one, its)), [{ fail: 'it is something else', makes: 'the gate may be iron (N5)' }])
})

test('made-up steps, changes and checks from a fixed seed: whole lines pass, a copy names its line, every given line is taken, the answer is the slow rule\'s and stays the same, and who follows a refusal gets through', () => {
  const random = seeded(1682)
  const count = {}
  const broken = []
  for (let at = 0; at < 1500 && broken.length === 0; at += 1) broken.push(...brokenPromises(random, count, { small: at % 2 === 0 }).broken)
  assert.deepEqual(broken, [], JSON.stringify(count))
  for (const name of ['steps with a change', 'fixes read as pairs', 'given lines sent back', 'checks taken', 'checks refused', 'refusals followed to the end']) assert.ok(count[name] >= 300, `${name}: ${count[name]}`)
})

// ---- the last review (of 563ac359, 2026-12-01): a side chat's name that becomes a listed chat's ----

const LISTED = { Main: 'main', Advisor: 'advisor', 'Worker 1': 'worker', 'Worker 2': 'worker', 'Worker 3': 'worker' }
const PREFIX = 'Game - '
/** The board's state as the bridge reads it, with the listed chats shown. */
const SHOWN = { chatPrefix: PREFIX, chats: Object.keys(LISTED).filter(one => one !== 'Advisor').map(name => ({ name, isMain: name === 'Main', session: `s-${name}` })), advisor: { name: 'Advisor', session: 's-Advisor' } }
/** What the bridge says of a side chat's words under this name: its own rule, as server.mjs asks it. */
const bridgeTakes = name => sideWordsOf({ ok: false, status: 409 }, { action: 'words' }, { chat: name, session: 's-side' }, SHOWN)
/** A side chat's words as the server hands them on: through the bridge, then the work API as `side`. `direct` leaves the bridge out. */
async function sideSays(store, name, id, { text = 'Fine: queued → taken', direct = false, ctx = {} } = {}) {
  if (!direct && !bridgeTakes(name)) return { ok: false, by: 'bridge' }
  return workApi({ action: 'words', chat: name.trim(), id, text, where: 'its chat 09:10' }, { ...store.ctx, prefix: PREFIX, roleOf: chat => LISTED[chat] ?? null, chats: Object.keys(LISTED), as: 'side', ...ctx })
}
/** Names that would be written as a listed chat's. */
const PASSING = ['Worker: 3', 'Worker:3', 'worker : 3', 'Worker\u00853', 'Worker\u2028: 3', 'WORKER  3', 'Game: - Main', 'Game - :Main', 'game:- advisor', 'Game: - Advisor', ' : Main : ']

test('a side chat\'s name: every colon, line end and run of white space is one space; it is a listed chat\'s in that form, without the prefix and in any case', () => {
  for (const [name, written] of [['Worker 3:x', 'Worker 3 x'], ['Worker: 3', 'Worker 3'], [' Review:\u0085\u2028 lamp  colours: ', 'Review lamp colours'], [':::', ''], [undefined, ''], ['Maps (2)', 'Maps (2)']]) assert.equal(sideName(name), written, String(name))
  for (const name of PASSING) assert.ok(Object.keys(LISTED).some(one => isSideNameOf(name, one, PREFIX)), name)
  for (const name of ['Review: lamp colours', 'Worker 3:x', 'Worker 33', 'Game - Keeper', 'Maps']) assert.equal(Object.keys(LISTED).some(one => isSideNameOf(name, one, PREFIX)), false, name)
  // A listed chat whose own name or prefix has a colon is compared in the same form.
  assert.equal(isSideNameOf('maps 2', 'Maps: 2'), true)
  assert.equal(isSideNameOf('Game Main', 'Main', 'Game: '), true)
  assert.equal(isSideNameOf('Main', 'Game: Main', 'Game: '), true)
})

test('the bridge refuses a side chat whose name would be written as a shown chat\'s, and takes any other', () => {
  for (const name of PASSING) assert.equal(bridgeTakes(name), false, name)
  for (const name of [':', ' \u0085: ']) assert.equal(bridgeTakes(name), false, JSON.stringify(name))
  for (const name of ['Review: lamp colours', 'Worker 3:x', 'Maps: refined is ready (2', '2. Worker board goal management']) assert.equal(bridgeTakes(name), true, name)
})

onStore('the work API refuses such a name by itself, whatever the bridge said: by its role, and by the list\'s names', async store => {
  const { id } = await reported(store)
  const before = JSON.stringify([...(await item(store.dir, id)).sections])
  const byRole = { chats: undefined }
  const byName = { roleOf: () => null }
  for (const name of PASSING) {
    const said = await sideSays(store, name, id, { direct: true, ctx: byName })
    assert.equal(said.status, 403, `${name} by the list's names`)
    assert.match(said.why, /is the name of a chat of the list: a side chat's words need a name of its own\.$/)
  }
  for (const name of ['Worker: 3', 'Worker\u00853', 'Game: - Main', 'Game: - Advisor', 'Main']) assert.equal((await sideSays(store, name, id, { direct: true, ctx: byRole })).status, 403, `${name} by its role`)
  // A role under the whole title only.
  assert.equal((await sideSays(store, 'Main:', id, { direct: true, ctx: { chats: undefined, roleOf: chat => (chat === 'Game - Main' ? 'main' : null) } })).status, 403)
  assert.equal((await sideSays(store, ' : ', id, { direct: true })).status, 400)
  assert.equal(JSON.stringify([...(await item(store.dir, id)).sections]), before)
  const said = await sideSays(store, 'Review: lamp colours', id)
  assert.equal(said.ok, true, said.why)
  assert.match(history(await item(store.dir, id)).at(-1), / Review lamp colours: the person's words noted: Fine: queued → taken$/)
})

onStore('a side chat never changes who built a step, whom its check is kept from, which step a worker holds, its last take or the partner\'s last word', async store => {
  const at = minutes => stamp(NOW + minutes * MIN)
  const step = (id, owner, state, lines) => ({
    head: new Map(Object.entries({ Id: id, Kind: 'step', Title: `Step ${id}`, State: state, ...(owner === null ? {} : { Owner: owner }), Activity: 'Lamps', Since: at(-60), ...(state === 'review' ? { Refined: 'ready' } : {}) })),
    sections: new Map([...(state === 'review' ? [['What we build', ['- a lamp at every bench']]] : []), ['History', lines.map(([minutes, words]) => `- ${at(minutes)} ${words}`)]]), problem: null,
  })
  const steps = [
    step('B21', 'Worker 1', 'review', [[-60, 'Worker 1: queued → taken'], [-40, 'Worker 1: in progress → review'], [-40, 'server: owes a result check: 1 agreed point'], [-39, 'server: check passed: branch gone']]),
    step('B22', 'Worker 3', 'in progress', [[-50, 'Worker 3: step 1/2']]),
    step('B23', 'Worker 3', 'in progress', [[-20, 'Worker 3: step 1/2']]),
    step('B24', null, 'refined', [[-30, `server: queued → refined (taken back from Worker 3: ${NOT_TAKEN_WHY})`]]),
    step('B25', null, 'new', [[-60, 'Main: made']]),
  ]
  for (const one of steps) assert.equal((await writeItem(store.dir, one, undefined, { expected: null })).ok, true)
  const now = NOW + 30 * MIN
  const seen = async () => {
    const all = await items(store.dir)
    const helper = findStuck({
      items: all, lanes: [{ name: 'Main', isMain: true, isLeftover: false, state: 'working', isRunning: true, session: 's-Main' }], partner: { name: 'Advisor', state: 'free', isRunning: true, messages: [] },
      helper: { name: 'Second', state: 'free', isRunning: false, writtenAt: NOW }, prefix: PREFIX, now, limits: {}, pause: null, refused: [],
      outbox: [{ id: 'c1', command: 'refine', about: 'B25', to: 'Advisor', at: now - 40 * MIN, state: 'delivered' }],
    }).filter(one => one.check === 'helper').map(one => one.fix?.id)
    return [buildersOf(all.get('B21')), heldOf(all, 'Worker 3', PREFIX)?.id, [...notOfferedAgain(all, 'Worker 3', PREFIX)], helper]
  }
  const before = await seen()
  assert.deepEqual(before, [['Worker 1'], 'B23', ['B24'], ['B25']])
  store.ctx.now = now - MIN
  for (const name of ['Worker: 2', 'Worker: 3', 'Worker 3:x', 'worker : 3', 'Worker\u00853', 'Advisor:x', 'Game: - Advisor']) {
    for (const id of ['B21', 'B22', 'B25']) {
      const said = await sideSays(store, name, id)
      const isOwn = ['Worker 3:x', 'Advisor:x'].includes(name)
      assert.equal(said.ok, isOwn, `${name} on ${id}: ${said.why ?? said.by}`)
      const [builders, held, offered, helper] = await seen()
      assert.deepEqual([builders.filter(one => Object.hasOwn(LISTED, one)), held, offered, helper], before, `${name} on ${id}`)
    }
  }
  assert.match(history(await item(store.dir, 'B22')).find(one => one.includes('Worker 3 x')), / Worker 3 x: the person's words noted: Fine: queued → taken$/)
  store.ctx.prefix = PREFIX
  store.ctx.roleOf = chat => LISTED[chat] ?? null
  const qa = await qaOf(store, 'B21')
  const notBy = valueOf(await item(store.dir, qa), 'Not by').split(', ')
  assert.deepEqual(notBy.filter(one => Object.hasOwn(LISTED, one)), ['Worker 1'])
})

test('a refined fix whose fail text stands twice keeps both points when another one is changed', () => {
  const f = 'the light is wrong'
  const lines = [f, 'Makes pass: warm light at the gate', f, 'Makes pass: no light at the pond', 'a bench has no lamp', 'Makes pass: a lamp at every bench here']
  const step = madeUp(lines, { fix: true, refined: true })
  const its = new Map([['B8', step], ['N5', noteOf('N5', ['Agreed: 1', `Point: ${lines[5]}`, 'Now: a lamp at most benches'])]])
  const fix = checked => {
    const points = checked.map(([verdict, text]) => ({ verdict, text }))
    return fixPairs(step, points, points.map((one, index) => ({ ...one, index })).filter(one => one.verdict === 'fail'), its, one => changesOf(one, its))
  }
  const [gate, pond] = ['warm light at the gate', 'no light at the pond']
  const all = [['fail', f], ['pass', lines[1]], ['fail', f], ['pass', lines[3]], ['pass', lines[4]], ['pass', `${lines[5]} (N5)`]]
  assert.equal(followNotes(step, its, all.map(([verdict, text]) => ({ verdict, text }))).ok, true)
  assert.deepEqual(fix(all), [{ fail: f, makes: gate }, { fail: f, makes: pond }], 'each in its own place')
  assert.deepEqual(fix(all.map((one, at) => (at === 0 ? ['pass', f] : one))), [{ fail: f, makes: pond }], 'the second alone')
  // Neither the order nor the words lead to one of its places (its words are too common): all of them that no change covers.
  const short = ['it is so', 'Makes pass: warm light at the gate', 'it is so', 'Makes pass: no light at the pond', 'Makes pass: a lamp at every bench here']
  const other = madeUp(short, { fix: true, refined: true })
  const on = new Map([['B8', other], ['N5', noteOf('N5', ['Agreed: 1', `Point: ${short[4]}`, 'Now: a lamp at most benches'])]])
  const points = [{ verdict: 'fail', text: 'it is so' }]
  assert.deepEqual(fixPairs(other, points, [{ ...points[0], index: 0 }], on, one => changesOf(one, on)), [{ fail: 'it is so', makes: gate }, { fail: 'it is so', makes: pond }])
})
