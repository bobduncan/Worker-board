// B883, the fix of X117: B851 sat in review after its fix B875 was dropped on the partner's accept at 74 of 75. Only the
// person's done closes a step below its bar, nobody told them, and the rule dropped-fix raised it again (X117 twice; X54 and
// X116 before). Now such a step gets the person's card under Needs your attention: what it gives, its score beside its bar,
// its evidence and the drop's why, with Accept (done) and Send back (its next try, a fix the partner refines from their note).
// While the card is open the step waits as planned. Made-up items in a temporary folder; no word names a project.

import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { recapWaitsOf } from '../src/recaps.mjs'
import { openChecksOf } from '../src/recapCard.mjs'
import { isUnderWay, reworkOf } from '../src/recapRound.mjs'
import { healthSummary } from '../src/supervisor/health.mjs'
import { findStuck } from '../src/supervisor/rules/repair.mjs'
import { WATCH_RULES } from '../src/supervisor/rules/watch.mjs'
import { buildView } from '../src/supervisor/view.mjs'
import { workApi } from '../src/work/api.mjs'
import { storeNeeds } from '../src/work/lists.mjs'
import { stamp } from '../src/work/migrate.mjs'
import { ACCEPT_GRACE_MS, STALE_WHY, acceptCardDue, acceptReading, checkWhy, fixesThrough, reviewWaitOf, staleChangesOf } from '../src/work/resultCheck.mjs'
import { readStore, share } from '../src/work/store.mjs'

// B917: these tests edit store files by hand and read at once; on the board a hand edit shows within share.ms.
share.ms = 0

const MIN = 60_000
/** 13:30 on a made-up day: the fix B875 was dropped at 12:48, 42 minutes ago. */
const NOW = new Date(2026, 9, 31, 13, 30).getTime()
const at = minutes => stamp(NOW - minutes * MIN)

const STEP = [
  'Id: B851', 'Kind: step', 'Title: Break up the cliff walls\' stripes', 'State: review', 'Owner: Painter', 'Activity: Garden', 'Goal: G29', `Since: ${at(49)}`, 'Branch: b851-walls', '',
  '## Context', '  The walls show even stripes.',
  `  Reported by Painter on 2026-10-31 at 12:41: Context: The walls showed stripes. Change: The walls are now uneven cracked rock on every map. Details: merged abc1234.`, '',
  '## Standard', 'ground look · pictures/walls.png · target 75', '',
  '## What we build', '- uneven rock walls', '- judged beside the painting, target 75', '',
  '## Checked', 'Evidence: pictures/B851/evidence.png', 'Score: 72 of 75', '- pass: uneven rock walls', '- fail: judged beside the painting, target 75', '',
  '## History',
  `- ${at(49)} Painter: in progress → review`,
  `- ${at(49)} server: check passed: work in garden; result named`,
  `- ${at(44)} Checker: result check failed: 1 of 2 points pass, score 72 of 75; fix B875 for Painter`, '',
].join('\n')
const FIX = [
  'Id: B875', 'Kind: step', 'Title: Fix: judged beside the painting', 'State: dropped', 'Owner: Painter', 'Activity: Garden', 'Goal: G29', `Since: ${at(42)}`, 'Fix of: B851', '',
  '## Context', '  Fix of B851: the result check by Checker failed on one point.', '  Dropped by Lead on 2026-10-31 at 12:48: the partner accepts B851 at 74', '',
  '## History', `- ${at(44)} Checker: made by the result check of B851`, `- ${at(42)} Lead: in progress → dropped`, '',
].join('\n')

async function storeWith(files) {
  const dir = await mkdtemp(join(tmpdir(), 'accept-card-'))
  await mkdir(dir, { recursive: true })
  for (const [id, text] of Object.entries(files)) await writeFile(join(dir, `${id}.md`), text)
  await writeFile(join(dir, 'activities.json'), `${JSON.stringify({ preamble: [], activities: [{ name: 'Garden', steps: Object.keys(files).filter(id => id.startsWith('B')) }] }, null, 1)}\n`)
  return dir
}
const ROLES = { Lead: 'main', Painter: 'worker', Partner: 'advisor' }
const ctx = (dir, now, as) => ({ dir, now, prefix: '', roleOf: chat => ROLES[chat] ?? null, chats: Object.keys(ROLES), as, pictureProblem: async path => (path.startsWith('pictures/') ? null : 'outside'), recaps: [] })
const server = (dir, now = NOW) => workApi({ action: 'accept-cards' }, ctx(dir, now, 'server'))
const person = (dir, body, now = NOW + MIN) => workApi(body, ctx(dir, now, 'person'))

const LEAD = { name: 'Lead', isMain: true, isLeftover: false, state: 'working', isRunning: true }
const PAINTER = { name: 'Painter', isLeftover: false, state: 'free', isRunning: true }
const view = (items, now) => buildView({ state: { chats: [LEAD, PAINTER], today: [], limits: {}, pause: null, chatPrefix: '', recapWaits: [] }, items, outbox: [], settings: {}, now })
const dropWatch = (items, now) => WATCH_RULES.find(one => one.id === 'dropped-fix').check(view(items, now), { seen: new Map(), observed: [] })
const repairs = (items, now) => findStuck({ items, lanes: [LEAD], partner: { name: 'Partner', state: 'working', isRunning: true }, now }).filter(one => one.check === 'fix-dropped')
const cardsOf = items => [...items.values()].filter(one => one.head.get('Kind') === 'ask' && one.head.get('Via') === 'accept')

test('X117: a step in review whose fix was dropped gets the person\'s card, with what it gives, its score and its evidence', async () => {
  const dir = await storeWith({ B851: STEP, B875: FIX })
  try {
    const before = await readStore(dir)
    assert.equal(reviewWaitOf(before.items.get('B851'), before.items, null, NOW).kind, 'dropped')
    // Today's code raises it after 30 minutes: X117.
    assert.equal(dropWatch(before.items, NOW).length, 1)
    // Within the grace a new fix, check or block may follow: no card yet.
    assert.equal(acceptCardDue(before.items.get('B851'), before.items, NOW - 42 * MIN + ACCEPT_GRACE_MS - MIN), false)
    const done = await server(dir)
    assert.equal(done.ok, true, done.why)
    assert.equal(done.result.filed.length, 1)
    const after = await readStore(dir)
    const [card] = cardsOf(after.items)
    assert.equal(card.head.get('Of'), 'B851')
    assert.equal(card.head.get('Owner'), undefined)
    assert.equal(card.head.get('Title'), 'Accept B851 at 72 of 75, or send it back?')
    assert.equal(card.head.get('Pictures'), 'pictures/B851/evidence.png')
    const words = card.sections.get('Text').join('\n')
    assert.match(words, /its fix B875 was dropped by Lead \(the partner accepts B851 at 74\), and only you close a result below its bar/)
    assert.match(words, /What it gives: The walls are now uneven cracked rock on every map\./)
    assert.match(words, /Its check: 72 of 75, 1 of 2 points pass\./)
    // It stands under Needs your attention, with Accept and Send back, from no chat.
    const [need] = storeNeeds({ ok: true, items: after.items, activities: [] }, { now: NOW })
    assert.deepEqual([need.workId, need.from, need.options.map(one => one.label)], [card.head.get('Id'), null, ['A Accept: done as it is', 'B Send back: the partner makes another try from your note']])
    // The step waits for it: no incident, no repair, nothing odd in the health summary, however long the person takes.
    const wait = reviewWaitOf(after.items.get('B851'), after.items, null, NOW)
    assert.deepEqual([wait.kind, wait.text], ['accept', `waits for your Accept in ${card.head.get('Id')}`])
    for (const minutes of [0, 31, 600]) {
      assert.deepEqual(dropWatch(after.items, NOW + minutes * MIN), [])
      assert.deepEqual(repairs(after.items, NOW + minutes * MIN), [])
    }
    const line = healthSummary(view(after.items, NOW + 600 * MIN)).split('\n').find(one => /^- (?:! )?B851 /.test(one))
    assert.match(line, /^- B851 review .*\(waits for your Accept in Q\d+\)/)
    // A card filed without its picture (by the first version of this pass) gets it on the next pass.
    const file = join(dir, `${card.head.get('Id')}.md`)
    await writeFile(file, (await readFile(file, 'utf8')).replace(/^Pictures: .*\r?\n/m, ''))
    await server(dir, NOW + MIN)
    assert.equal((await readStore(dir)).items.get(card.head.get('Id')).head.get('Pictures'), 'pictures/B851/evidence.png')
    // One card: the pass files none again.
    assert.deepEqual((await server(dir, NOW + 5 * MIN)).result.filed, [])
    // The step's History says it was asked.
    assert.match(after.items.get('B851').sections.get('History').at(-1), /asked you to accept it or send it back: Q\d+$/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('B1299: a step reported again shows its newer report\'s change on the card (one reading of a report, item.mjs reportsOf)', async () => {
  const again = '  Reported again by Painter on 2026-10-31 at 12:45: Context: The walls showed stripes. Change: The walls are now rough sandstone with cracks. (merged def5678)'
  const step = STEP.replace(/(  Reported by Painter on [^\n]*\n)/, `$1${again}\n`)
  assert.notEqual(step, STEP)
  const dir = await storeWith({ B851: step, B875: FIX })
  try {
    const done = await server(dir)
    assert.equal(done.ok, true, done.why)
    const words = cardsOf((await readStore(dir)).items)[0].sections.get('Text').join('\n')
    assert.match(words, /What it gives: The walls are now rough sandstone with cracks\.\n/)
    assert.doesNotMatch(words, /uneven cracked rock|merged def5678/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('Accept marks the step done as the person; Send back needs a note and makes the next try for the partner', async () => {
  const dir = await storeWith({ B851: STEP, B875: FIX })
  try {
    await server(dir)
    const id = cardsOf((await readStore(dir)).items)[0].head.get('Id')
    // Left alone the card never closes the step.
    assert.equal((await readStore(dir)).items.get('B851').head.get('State'), 'review')
    const accepted = await person(dir, { action: 'answer', id, text: 'A Accept: done as it is\nthe stripes are gone' })
    assert.equal(accepted.ok, true, accepted.why)
    assert.equal(accepted.result.accepted, 'B851')
    const done = (await readStore(dir)).items.get('B851')
    assert.equal(done.head.get('State'), 'done')
    assert.match(done.sections.get('History').join('\n'), new RegExp(`person: accepted by you in ${id} at 72 of 75: A Accept`))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
  const back = await storeWith({ B851: STEP, B875: FIX })
  try {
    await server(back)
    const id = cardsOf((await readStore(back)).items)[0].head.get('Id')
    const bare = await person(back, { action: 'answer', id, text: 'B Send back: the partner makes another try from your note' })
    assert.deepEqual([bare.ok, bare.status], [false, 400])
    const sent = await person(back, { action: 'answer', id, text: 'B Send back: the partner makes another try from your note\nthe top edge needs big jagged teeth' })
    assert.equal(sent.ok, true, sent.why)
    const items = (await readStore(back)).items
    const fix = items.get(sent.result.fix)
    // Its next try: a fix of the step, open, so the board's refine word takes the person's words to the partner.
    assert.deepEqual([fix.head.get('Fix of'), fix.head.get('State'), fix.head.get('Refined'), fix.head.get('Title')], ['B851', 'new', 'open', 'Fix: the top edge needs big jagged teeth'])
    assert.match(fix.sections.get('Context')[0], new RegExp(`you sent it back in ${id} at 72 of 75`))
    assert.equal(items.get('B851').head.get('State'), 'review')
    const wait = reviewWaitOf(items.get('B851'), items, null, NOW + 2 * MIN)
    assert.deepEqual([wait.kind, wait.fix, wait.unrefined === null], ['fix', sent.result.fix, false])
    // The person's words stand on the step.
    assert.match(items.get('B851').sections.get('Your words')?.join('\n') ?? '', /big jagged teeth/)
    // No new card for it.
    assert.deepEqual((await server(back, NOW + 60 * MIN)).result.filed, [])
    // B1784 (chat 1): once that fix is built and done, the step waits for its check again by that fix, not by the dropped fix its
    // check named (resultCheck.mjs `roundFixOf`, its Send back line): no card again.
    await builtAndDone(back, sent.result.fix)
    const after = (await readStore(back)).items
    const again = reviewWaitOf(after.get('B851'), after, null, NOW + 90 * MIN)
    assert.deepEqual([again.kind, again.fix, again.text], ['check', sent.result.fix, 'waits for its check again'])
  } finally {
    await rm(back, { recursive: true, force: true })
  }
  // The same for the partner's Send back on the person's behalf ("made by your partner's Send back in Q<n>").
  const partner = await storeWith({ B851: STEP, B875: FIX })
  try {
    await server(partner)
    const id = cardsOf((await readStore(partner)).items)[0].head.get('Id')
    const file = join(partner, `${id}.md`)
    await writeFile(file, (await readFile(file, 'utf8')).replace(/^(Via: accept)$/m, '$1\nRoute: partner'))
    const sent = await workApi({ chat: 'Partner', action: 'partner-answer', id, text: ['B Send back', 'the top edge needs big jagged teeth'], why: 'the person\'s earlier choice' }, ctx(partner, NOW + MIN, undefined))
    assert.equal(sent.ok, true, sent.why)
    const made = (await readStore(partner)).items.get(sent.result.fix)
    assert.match(made.sections.get('History').join('\n'), /made by your partner's Send back in Q\d+/)
    await builtAndDone(partner, sent.result.fix)
    const after = (await readStore(partner)).items
    const again = reviewWaitOf(after.get('B851'), after, null, NOW + 90 * MIN)
    assert.deepEqual([again.kind, again.fix], ['check', sent.result.fix])
  } finally {
    await rm(partner, { recursive: true, force: true })
  }
})

/** A fix made open by a Send back, then built, reported and done (its file edited as the flow would leave it). */
async function builtAndDone(dir, id) {
  const file = join(dir, `${id}.md`)
  const text = await readFile(file, 'utf8')
  await writeFile(file, text.replace(/^State: .*$/m, 'State: done').replace(/(## History\r?\n(?:- .*\r?\n)*)/, `$1- ${at(-60)} Painter: in progress → review\n- ${at(-80)} server: review → done\n`))
}

test('a card whose step went on is withdrawn; a step that is blocked or has an open fix gets none', async () => {
  const dir = await storeWith({ B851: STEP, B875: FIX })
  try {
    await server(dir)
    const id = cardsOf((await readStore(dir)).items)[0].head.get('Id')
    // The partner made a new fix meanwhile: the card is withdrawn, the step waits for its fix.
    await writeFile(join(dir, 'B890.md'), ['Id: B890', 'Kind: step', 'Title: Fix: teeth', 'State: refined', 'Owner: Painter', 'Activity: Garden', `Since: ${at(-2)}`, 'Fix of: B851', 'Refined: ready', ''].join('\n'))
    const passed = await server(dir, NOW + 3 * MIN)
    assert.deepEqual(passed.result.withdrawn, [id])
    const items = (await readStore(dir)).items
    assert.equal(items.get(id).head.get('State'), 'withdrawn')
    assert.equal(reviewWaitOf(items.get('B851'), items, null, NOW + 3 * MIN).kind, 'fix')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
  const blocked = await storeWith({ B851: STEP.replace('Branch: b851-walls', 'Branch: b851-walls\nBlocked by: B900'), B875: FIX, B900: ['Id: B900', 'Kind: step', 'Title: First', 'State: queued', 'Activity: Garden', `Since: ${at(60)}`, ''].join('\n') })
  try {
    assert.deepEqual((await server(blocked)).result.filed, [])
  } finally {
    await rm(blocked, { recursive: true, force: true })
  }
})

// B1784 (B1653, 2026-12-05: its check failed at 19:05 with fix B1783; at 19:07 Main changed the three failed points, chat 1's word;
// at 19:08 it dropped B1783, nothing left to build; no check task came, and the person's card was due at 19:18): a stale check whose
// fix ended without a build waits for its check again, by the points as they stand now. Made-up items, as above.
const FAILED = 'judged beside the painting, target 75'
/** A note of the main chat (Lead) that changes B851's failed point, filed `minutes` before NOW; `role` the author's role kept. */
const changeNote = (id, minutes, { role = 'main', now = 'judged beside the painting, target 72 (the lead\'s word)' } = {}) => [
  `Id: ${id}`, 'Kind: note', 'From: Lead', 'To: main', 'State: read', `Since: ${at(minutes)}`, `Text: Changes point: ${FAILED}`, '',
  '## Text', 'The lead\'s word.', `Changes point: ${FAILED}`, `Now: ${now}`, '',
  '## About', 'B851', '',
  '## Changes', 'Agreed: 0', `Point: ${FAILED}`, `Now: ${now}`, '',
  '## History', `- ${at(minutes)} Lead: noted (role: ${role})`, '',
].join('\n')
/** B851's last check followed `notes` (its "Followed:" lines, as `checked` writes them once followNotes let it through). */
const followedStep = notes => STEP.replace('Score: 72 of 75\n', `Score: 72 of 75\n${notes.map(one => `Followed: ${one} (Lead): judged beside the painting, target 72 (the lead's word)`).join('\n')}\n`)
const PARTNER = { name: 'Partner', state: 'working', isRunning: true }
const tasksMade = (items, now, recaps = []) => findStuck({ items, lanes: [LEAD], partner: PARTNER, now, recaps }).filter(one => one.check === 'unchecked' && one.fix?.do === 'qa')
const qaOf = (items, id) => [...items.values()].filter(one => one.head.get('Checks') === id)

test('B1784, B1653\'s case: its points changed after its failed check and its fix was dropped: it waits for its check again, no card', async () => {
  // The note at 12:47, between the check (12:46) and the drop (12:48), as N3051-N3053 stood between 19:05 and 19:08.
  const dir = await storeWith({ B851: STEP, B875: FIX, N900: changeNote('N900', 43) })
  try {
    const before = await readStore(dir)
    const step = before.items.get('B851')
    assert.deepEqual(staleChangesOf(step, before.items).map(one => one.note), ['N900'])
    const wait = reviewWaitOf(step, before.items, null, NOW)
    assert.deepEqual([wait.kind, wait.fix, wait.dropped, wait.stale, wait.since, wait.text],
      ['check', null, 'B875', ['N900'], NOW - 42 * MIN, 'its points changed since its check (N900): waits for its check again'])
    // No card, however long it waits; no word that its fix was dropped, no fix-dropped repair.
    for (const minutes of [0, 10, 600]) assert.equal(acceptCardDue(step, before.items, NOW + minutes * MIN), false)
    assert.deepEqual((await server(dir)).result.filed, [])
    assert.deepEqual(dropWatch(before.items, NOW + 600 * MIN), [])
    assert.deepEqual(repairs(before.items, NOW + 600 * MIN), [])
    // The repair unchecked makes one task, whose Why says why and how to judge it.
    assert.deepEqual(tasksMade(before.items, NOW).map(one => one.fix), [{ do: 'qa', id: 'B851' }])
    assert.equal(checkWhy(step, before.items), `its points changed since its check (N900) and its fix B875 was dropped: ${STALE_WHY}`)
    const made = await workApi({ action: 'qa-task', id: 'B851' }, ctx(dir, NOW, 'server'))
    assert.equal(made.ok, true, made.why)
    const after = await readStore(dir)
    const [task] = qaOf(after.items, 'B851')
    assert.match(task.sections.get('Context').join('\n'), new RegExp(`Why: its points changed since its check \\(N900\\) and its fix B875 was dropped: ${STALE_WHY}`))
    // One task: the repair makes none while it is open.
    assert.deepEqual(tasksMade(after.items, NOW + 5 * MIN), [])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('B1784: notes filed after the drop: the open card is withdrawn, then the step gets its check task', async () => {
  const dir = await storeWith({ B851: STEP, B875: FIX })
  try {
    await server(dir)
    const card = cardsOf((await readStore(dir)).items)[0].head.get('Id')
    await writeFile(join(dir, 'N900.md'), changeNote('N900', -2))
    const passed = await server(dir, NOW + 3 * MIN)
    assert.deepEqual([passed.result.filed, passed.result.withdrawn], [[], [card]])
    const items = (await readStore(dir)).items
    const wait = reviewWaitOf(items.get('B851'), items, null, NOW + 3 * MIN)
    assert.deepEqual([wait.kind, wait.stale, wait.since], ['check', ['N900'], NOW + 2 * MIN])
    assert.deepEqual(tasksMade(items, NOW + 3 * MIN).map(one => one.fix), [{ do: 'qa', id: 'B851' }])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('B1784: a dropped fix without a stale check keeps the card: no note, a worker\'s note, or a check that followed the notes', async () => {
  const cases = {
    // B851's own case (X117): dropped on the partner's accept below the bar, no change: a check again would fail the same way.
    'no note': { B851: STEP, B875: FIX },
    // Only a note by the main chat or the partner changes a point (B1682).
    'a worker\'s note': { B851: STEP, B875: FIX, N900: changeNote('N900', 43, { role: 'worker' }) },
    // Chat 1's second failure: the check after the note followed it and failed by the new words, its fix dropped, no newer note.
    'a check that followed the note': { B851: followedStep(['N900']), B875: FIX, N900: changeNote('N900', 50) },
  }
  for (const [name, files] of Object.entries(cases)) {
    const dir = await storeWith(files)
    try {
      const { items } = await readStore(dir)
      assert.deepEqual(staleChangesOf(items.get('B851'), items), [], name)
      assert.equal(reviewWaitOf(items.get('B851'), items, null, NOW).kind, 'dropped', name)
      assert.deepEqual(tasksMade(items, NOW), [], name)
      assert.equal((await server(dir)).result.filed.length, 1, name)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }
  // A newer note after a check that followed an older one: stale again, by the newer one alone.
  const dir = await storeWith({ B851: followedStep(['N900']), B875: FIX, N900: changeNote('N900', 50), N901: changeNote('N901', 43, { now: 'judged beside the painting, target 70' }) })
  try {
    const { items } = await readStore(dir)
    assert.deepEqual(reviewWaitOf(items.get('B851'), items, null, NOW).stale, ['N901'])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('B1784: a fix done without a report on a stale check does not close its step; one built and reported does', async () => {
  const ticked = FIX.replace('State: dropped', 'State: done').replace(`- ${at(42)} Lead: in progress → dropped`, `- ${at(42)} person: refined → done (ticked by you)`)
  const built = FIX.replace('State: dropped', 'State: done').replace(`- ${at(42)} Lead: in progress → dropped`,
    [`- ${at(30)} Painter: in progress → review`, `- ${at(20)} Checker: result check passed: 1 of 1 points pass`, `- ${at(20)} server: review → done`].join('\n'))
  for (const [fix, stale, through] of [[ticked, true, false], [built, true, true], [ticked, false, true]]) {
    const dir = await storeWith({ B851: STEP, B875: fix, ...(stale ? { N900: changeNote('N900', 43) } : {}) })
    try {
      const { items } = await readStore(dir)
      const step = items.get('B851')
      const name = `${fix === ticked ? 'ticked' : 'built'}, ${stale ? 'stale' : 'not stale'}`
      assert.equal(fixesThrough(step, items), through, name)
      const wait = reviewWaitOf(step, items, null, NOW)
      assert.deepEqual([wait.kind, wait.fix, wait.stale], ['check', 'B875', through ? undefined : ['N900']], name)
      if (!through) {
        assert.equal(wait.text, 'its points changed since its check (N900): waits for its check again')
        assert.equal(checkWhy(step, items), `its points changed since its check (N900) and its fix B875 was done without a report: ${STALE_WHY}`)
        assert.deepEqual(tasksMade(items, NOW).map(one => one.fix), [{ do: 'qa', id: 'B851' }], name)
      }
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }
})

test('B1784: the plans still come first: another open fix (B1081), a block by an open step (B630), a recap verdict (B878)', async () => {
  const open = ['Id: B890', 'Kind: step', 'Title: Fix: teeth', 'State: refined', 'Owner: Painter', 'Activity: Garden', `Since: ${at(10)}`, 'Fix of: B851', 'Refined: ready', ''].join('\n')
  const blocker = ['Id: B900', 'Kind: step', 'Title: First', 'State: queued', 'Activity: Garden', `Since: ${at(60)}`, ''].join('\n')
  const recap = [{ step: 'B851', goal: 'G29', path: 'recaps/G29.md', key: 'walls', title: 'Walls', verdict: null, at: Number.NaN }]
  const cases = [
    ['an open fix', { B851: STEP, B875: FIX, B890: open }, [], 'fix'],
    ['a block', { B851: STEP.replace('Branch: b851-walls', 'Branch: b851-walls\nBlocked by: B900'), B875: FIX, B900: blocker }, [], 'blocked'],
    ['a recap verdict', { B851: STEP, B875: FIX }, recap, 'recap'],
  ]
  for (const [name, files, recaps, kind] of cases) {
    const dir = await storeWith({ ...files, N900: changeNote('N900', 43) })
    try {
      const { items } = await readStore(dir)
      assert.equal(reviewWaitOf(items.get('B851'), items, null, NOW, recaps).kind, kind, name)
      assert.deepEqual(tasksMade(items, NOW, recaps), [], name)
      if (name === 'an open fix') assert.equal((await workApi({ action: 'qa-task', id: 'B851' }, ctx(dir, NOW, 'server'))).ok, false, name)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }
})

test('B1784 (chat 1\'s review, 1 and 3): with the recap waits built as the board builds them, a recap verdict still comes first', async () => {
  // state.mjs: recapWaitsOf(recaps, (recap, part) => reworkOf(part.steps, items, ...)). A stale check from a dropped fix is no work under
  // way, so the part is not marked rework, its verdict waits, and neither repair makes or keeps a task.
  const recaps = [{ goal: 'G29', path: 'recaps/G29.md', rounds: [], parts: [{ key: 'walls', title: 'Walls', steps: ['B851'] }] }]
  const dir = await storeWith({ B851: STEP, B875: FIX, N900: changeNote('N900', 43) })
  try {
    const { items } = await readStore(dir)
    const waits = recapWaitsOf(recaps, (recap, part) => reworkOf(part.steps, items, { now: NOW, statusOf: () => null }))
    assert.deepEqual(waits.map(one => [one.step, one.verdict, one.rework]), [['B851', null, null]])
    assert.equal(isUnderWay(items.get('B851'), items, { now: NOW }), false)
    const wait = reviewWaitOf(items.get('B851'), items, null, NOW, waits)
    assert.deepEqual([wait.kind, wait.text], ['recap', 'waits for your verdict in the recap of G29'])
    assert.deepEqual(tasksMade(items, NOW, waits), [])
    // Chat 1's decision (2), R1 (b): a task made before the part came to wait for the verdict keeps the part "Being reworked" and stays,
    // as on main: the waits rebuilt as state.mjs builds them, with openChecks = openChecksOf of the store with the task.
    const task = ['Id: B950', 'Kind: step', 'Title: B851 Quality Assurance: walls', 'State: refined', 'Activity: Garden', `Since: ${at(5)}`, 'Checks: B851', 'Refined: ready', ''].join('\n')
    await writeFile(join(dir, 'B950.md'), task)
    const withTask = (await readStore(dir)).items
    const openChecks = openChecksOf(withTask)
    const reworked = recapWaitsOf(recaps, (recap, part) => reworkOf(part.steps, withTask, { openChecks, now: NOW, statusOf: () => null }))
    assert.equal(reworked[0].rework?.step, 'B851')
    assert.equal(reviewWaitOf(withTask.get('B851'), withTask, null, NOW, reworked).kind, 'check')
    const stuck = findStuck({ items: withTask, lanes: [LEAD], partner: PARTNER, now: NOW, recaps: reworked }).filter(one => one.check === 'unchecked')
    assert.deepEqual(stuck, [])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('B1784 (chat 1\'s review, 4): B1653\'s real shape: three notes change three failed points of a long check, its fix dropped', async () => {
  const points = Array.from({ length: 21 }, (_, at) => `point ${at + 1} of the compaction status, word ${at + 1}`)
  const failed = [points[3], points[9], points[17]]
  const step = [
    'Id: B851', 'Kind: step', 'Title: Show compacting on the board', 'State: review', 'Owner: Painter', 'Activity: Garden', 'Goal: G15', `Since: ${at(80)}`, '',
    '## Context', '  Reported by Painter: Context: none. Change: compacting shows.', '',
    '## What we build', ...points.map(one => `- ${one}`), '',
    '## Checked', 'Evidence: none (nothing on screen)', ...points.map(one => `- ${failed.includes(one) ? 'fail' : 'pass'}: ${one}`), '',
    '## History', `- ${at(80)} Painter: in progress → review`, `- ${at(80)} server: check passed: work in garden; result named`,
    `- ${at(44)} Checker: result check failed: 18 of 21 points pass; fix B875 for Painter`, '',
  ].join('\n')
  const note = (id, point) => changeNote(id, 43, { now: `${point}, read in the engine's code` }).replaceAll(FAILED, point).replace('## About\nB851', '## About\nB851')
  const dir = await storeWith({ B851: step, B875: FIX, N3051: note('N3051', failed[0]), N3052: note('N3052', failed[1]), N3053: note('N3053', failed[2]) })
  try {
    const { items } = await readStore(dir)
    const it = items.get('B851')
    assert.deepEqual(staleChangesOf(it, items).map(one => one.note), ['N3051', 'N3052', 'N3053'])
    const wait = reviewWaitOf(it, items, null, NOW)
    assert.deepEqual([wait.kind, wait.dropped, wait.stale, wait.text], ['check', 'B875', ['N3051', 'N3052', 'N3053'], 'its points changed since its check (N3051, N3052, N3053): waits for its check again'])
    assert.equal(checkWhy(it, items), `its points changed since its check (N3051, N3052, N3053) and its fix B875 was dropped: ${STALE_WHY}`)
    assert.equal(acceptCardDue(it, items, NOW + 60 * MIN), false)
    assert.deepEqual(tasksMade(items, NOW).map(one => one.fix), [{ do: 'qa', id: 'B851' }])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('B1784 (chat 1\'s review, 2): the newest round\'s fix decides: an earlier round\'s done fix does not hide a later dropped one', async () => {
  // Round 1: fix B860, built and done. Round 2: the check failed again with fix B875, which was dropped.
  const older = ['Id: B860', 'Kind: step', 'Title: Fix: round one', 'State: done', 'Owner: Painter', 'Activity: Garden', `Since: ${at(60)}`, 'Fix of: B851', '',
    '## History', `- ${at(70)} Checker: made by the result check of B851`, `- ${at(65)} Painter: in progress → review`, `- ${at(60)} server: review → done`, ''].join('\n')
  for (const [name, files, kind] of [['stale', { N900: changeNote('N900', 43) }, 'check'], ['not stale', {}, 'dropped']]) {
    const dir = await storeWith({ B851: STEP, B860: older, B875: FIX, ...files })
    try {
      const { items } = await readStore(dir)
      const wait = reviewWaitOf(items.get('B851'), items, null, NOW)
      assert.deepEqual([wait.kind, wait.fix, wait.since], [kind, kind === 'check' ? null : 'B875', NOW - 42 * MIN], name)
      if (kind === 'check') assert.equal(checkWhy(items.get('B851'), items), `its points changed since its check (N900) and its fix B875 was dropped: ${STALE_WHY}`)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }
  // R2: the check named B875, which is done (not through: the check left a point for the person); a later fix B880 nobody's check
  // named (a next try with work new) was dropped. The check's own done fix decides: it waits for its check again, stale or not.
  const askPoint = STEP.replace('- fail: judged beside the painting, target 75', '- fail: judged beside the painting, target 75\n- ask: the walls read as rock at play size')
  const built = FIX.replace('State: dropped', 'State: done').replace(`- ${at(42)} Lead: in progress → dropped`, `- ${at(30)} Painter: in progress → review\n- ${at(20)} server: review → done`)
  const later = ['Id: B880', 'Kind: step', 'Title: Fix: another try', 'State: dropped', 'Owner: Painter', 'Activity: Garden', `Since: ${at(15)}`, 'Fix of: B851', '',
    '## History', `- ${at(18)} Lead: made`, `- ${at(15)} Lead: refined → dropped`, ''].join('\n')
  for (const [name, files] of [['stale', { N900: changeNote('N900', 43) }], ['not stale', {}]]) {
    const dir = await storeWith({ B851: askPoint, B875: built, B880: later, ...files })
    try {
      const { items } = await readStore(dir)
      const wait = reviewWaitOf(items.get('B851'), items, null, NOW)
      assert.deepEqual([wait.kind, wait.fix, wait.text], ['check', 'B875', 'waits for its check again'], `R2, ${name}`)
      assert.equal(checkWhy(items.get('B851'), items), 'its fix B875 is done: file its check again', `R2, ${name}`)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }
})

test('how an answer to a card reads: A or Accept or a plain yes accepts; anything else sends it back', () => {
  assert.equal(acceptReading(['A Accept: done as it is']), 'accept')
  assert.equal(acceptReading('Accept'), 'accept')
  assert.equal(acceptReading('yes'), 'accept')
  assert.equal(acceptReading('yes, but the edge'), 'back')
  assert.equal(acceptReading(['B Send back: ...', 'teeth']), 'back')
  assert.equal(acceptReading('the edge still reads flat'), 'back')
})

test('clean-up 2 (B1784 R3): a stale drop deeper in a part step\'s chain stays under way, so the part is not offered for a verdict too early', async () => {
  // B800 is the part's step; its check failed with fix B851, which is in review with the stale drop of the case above (B875 dropped, N900).
  const part = STEP.replace('Id: B851', 'Id: B800').replace('Branch: b851-walls', 'Branch: b800-walls').replace('pictures/B851/', 'pictures/B800/')
    .replace('fix B875 for Painter', 'fix B851 for Painter')
  const fix = STEP.replace('Branch: b851-walls', 'Branch: b851-walls\nFix of: B800')
  const recaps = [{ goal: 'G29', path: 'recaps/G29.md', rounds: [], parts: [{ key: 'walls', title: 'Walls', steps: ['B800'] }] }]
  const dir = await storeWith({ B800: part, B851: fix, B875: FIX, N900: changeNote('N900', 43) })
  try {
    const { items } = await readStore(dir)
    assert.equal(reviewWaitOf(items.get('B800'), items, null, NOW).kind, 'fix')
    // B851's own wait is the stale check; alone it is no work under way (its own part's verdict would come first) ...
    assert.equal(isUnderWay(items.get('B851'), items, { now: NOW }), false)
    // ... but as a fix in B800's chain it is: the check the repair files on its next tick is due before B800's verdict.
    const waits = recapWaitsOf(recaps, (recap, one) => reworkOf(one.steps, items, { now: NOW, statusOf: () => null }))
    assert.deepEqual(waits.map(one => [one.step, one.rework?.step ?? null]), [['B800', 'B851']])
    // The part's own step in the same stale state still waits for the verdict (the case above, unchanged).
    const own = recapWaitsOf([{ ...recaps[0], parts: [{ key: 'walls', title: 'Walls', steps: ['B851'] }] }], (recap, one) => reworkOf(one.steps, items, { now: NOW, statusOf: () => null }))
    assert.deepEqual(own.map(one => [one.step, one.rework]), [['B851', null]])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('clean-up 2 review, 4 (B1784 R3): a fix in the chain that is itself a step of another waiting part waits for that verdict, so the first part is not "Being reworked"', async () => {
  const part = STEP.replace('Id: B851', 'Id: B800').replace('Branch: b851-walls', 'Branch: b800-walls').replace('pictures/B851/', 'pictures/B800/')
    .replace('fix B875 for Painter', 'fix B851 for Painter')
  const fix = STEP.replace('Branch: b851-walls', 'Branch: b851-walls\nFix of: B800')
  // P1 = [B800] waits on its fix B851; P2 = [B851] is B851's own part, which waits for the person's verdict.
  const recaps = [{ goal: 'G29', path: 'recaps/G29.md', rounds: [], parts: [{ key: 'walls', title: 'Walls', steps: ['B800'] }, { key: 'teeth', title: 'Teeth', steps: ['B851'] }] }]
  const dir = await storeWith({ B800: part, B851: fix, B875: FIX, N900: changeNote('N900', 43) })
  try {
    const { items } = await readStore(dir)
    // As state.mjs builds the waits: the callback hands reworkOf the steps of every part that waits (recapWaitsOf's third argument).
    const waits = recapWaitsOf(recaps, (recap, one, waiting) => reworkOf(one.steps, items, { now: NOW, statusOf: () => null, waiting }))
    assert.deepEqual(waits.map(one => [one.step, one.rework?.step ?? null]), [['B800', null], ['B851', null]])
    // B851's wait is its recap verdict, so the repair files no check, and nothing in P1 is due: both parts are offered.
    assert.equal(reviewWaitOf(items.get('B851'), items, null, NOW, waits).kind, 'recap')
    assert.deepEqual(tasksMade(items, NOW, waits), [])
    // The board builds them so: state.mjs hands recapWaitsOf's third argument on to reworkOf.
    const state = await readFile(new URL('../src/state.mjs', import.meta.url), 'utf8')
    assert.match(state, /recapWaitsOf\(raw\.recaps, \(recap, part, waiting\) => reworkOf\(part\.steps, .*, waiting \}\)\)$/m)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
