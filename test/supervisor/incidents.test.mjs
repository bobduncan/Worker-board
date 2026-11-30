// The supervisor's Task 3: incidents in the work store (spec 2026-10-24, "Incidents"). A finding of a watch rule, a
// failed rule or the sweep becomes an incident `X<n>`: source, subject, first and last seen, a count, its evidence and
// its state, open → with the advisor → fix B<n> → fixed, or came back. The same key again only counts (Review Focus 2).
// Temporary stores, made-up items; no word names a project.

import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { incidentsOf, recordFindings } from '../../src/supervisor/incidents.mjs'
import { workApi } from '../../src/work/api.mjs'
import { reconcile } from '../../src/work/reconcile.mjs'
import { migrateBacklog, stamp } from '../../src/work/migrate.mjs'
import { readStore, writeStore } from '../../src/work/store.mjs'
import { writeView } from '../../src/work/view.mjs'

const MIN = 60_000
const NOW = new Date(2026, 9, 24, 9, 0).getTime()
const ROLES = { Lead: 'main', Painter: 'worker', Partner: 'advisor', Watcher: 'supervisor', Second: 'helper' }

async function store(t) {
  const dir = await mkdtemp(join(tmpdir(), 'incidents-'))
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))
  const backlog = '# Backlog\n\n## Work\n- [ ] B12 Teach the lanes to wake (for Painter; about 1 h)\n- [ ] B13 Another fix (for Painter; about 1 h)\n'
  await writeStore(dir, migrateBacklog(backlog, { now: NOW }), undefined, { now: NOW })
  let clock = NOW
  const ctx = () => ({ dir, now: clock, prefix: '', roleOf: chat => ROLES[chat] ?? null })
  return {
    dir,
    tick: minutes => { clock += minutes * MIN },
    board: body => workApi(body, { ...ctx(), as: 'server' }),
    chat: (chat, body) => workApi({ chat, ...body }, ctx()),
    person: body => workApi(body, { ...ctx(), as: 'person' }),
    item: async id => (await readStore(dir)).items.get(id),
    incidents: async () => [...(await readStore(dir)).items.values()].filter(one => one.head.get('Kind') === 'incident'),
  }
}
const head = (item, key) => item.head.get(key)
const finding = (more = {}) => ({ rule: 'stale-suspended', key: 'stale-suspended Painter', subject: 'Painter', text: 'Painter unknown for 11 min, B12 waits', evidence: 'state unknown since 08:49', ...more })

test('a new key opens X1 (open, count 1); the same key again only counts: count 2, last seen moves, no new record', async t => {
  const s = await store(t)
  const first = await recordFindings([finding()], { work: s.board, now: NOW })
  assert.deepEqual(first, { opened: ['X1'], returned: [], counted: [], failed: [] })
  const x1 = await s.item('X1')
  assert.deepEqual(['Kind', 'Title', 'State', 'Source', 'Subject', 'Key', 'First seen', 'Last seen', 'Count', 'Evidence'].map(key => head(x1, key)),
    ['incident', 'Painter unknown for 11 min, B12 waits', 'open', 'stale-suspended', 'Painter', 'stale-suspended Painter', '2026-10-24 09:00', '2026-10-24 09:00', '1', 'state unknown since 08:49'])
  assert.match(x1.sections.get('History').at(-1), /server: opened by the rule stale-suspended$/)
  s.tick(3)
  const again = await recordFindings([finding({ text: 'Painter unknown for 14 min, B12 waits', evidence: 'state unknown since 08:49, still' })], { work: s.board, now: NOW + 3 * MIN })
  assert.deepEqual(again, { opened: [], returned: [], counted: ['X1'], failed: [] })
  const counted = await s.item('X1')
  assert.deepEqual(['State', 'Count', 'First seen', 'Last seen', 'Title', 'Evidence'].map(key => head(counted, key)),
    ['open', '2', '2026-10-24 09:00', '2026-10-24 09:03', 'Painter unknown for 14 min, B12 waits', 'state unknown since 08:49, still'])
  assert.equal(counted.sections.get('History').length, 1, 'a count writes no History line')
  assert.equal((await s.incidents()).length, 1)
})

test('incident-fix X1 B12 (signals change 6: the Supervisor) sets its Fix and its state; B12 done makes X1 fixed; the same key then comes back, count + 1', async t => {
  const s = await store(t)
  await recordFindings([finding()], { work: s.board, now: NOW })
  const fix = await s.chat('Watcher', { action: 'incident-fix', id: 'X1', fix: 'B12' })
  assert.equal(fix.ok, true, fix.why)
  const fixing = await s.item('X1')
  assert.deepEqual([head(fixing, 'State'), head(fixing, 'Fix')], ['fix', 'B12'])
  assert.match(fix.result.text, /X1: fix B12/)
  assert.match(fixing.sections.get('History').at(-1), /Watcher: fix B12$/)
  // Not done yet: nothing changes.
  assert.equal((await s.board({ action: 'incidents-fixed' })).result.changed, false)
  // B12 done: signals change 6 (Addendum 3): the reconcile does not mark an incident of a rule fixed on its done step alone;
  // the supervisor's loop does, once its key went unseen for the gone time (`incident-gone`, gone.mjs).
  assert.equal((await s.person({ action: 'tick', id: 'B12' })).ok, true)
  s.tick(5)
  const fixed = await s.board({ action: 'incidents-fixed' })
  assert.deepEqual([fixed.ok, fixed.result.fixed], [true, []])
  assert.equal(head(await s.item('X1'), 'State'), 'fix')
  const gone = await s.board({ action: 'incident-gone', fixed: [{ id: 'X1', notSeenSince: NOW }], minutes: 60 })
  assert.deepEqual([gone.ok, gone.result.fixed], [true, ['X1']])
  const x1 = await s.item('X1')
  assert.equal(head(x1, 'State'), 'fixed')
  assert.match(x1.sections.get('History').at(-1), /server: fixed: B12 is done and not seen since 09:00 \(60 min of running time\)$/)
  // Seen again: it came back.
  s.tick(30)
  const back = await recordFindings([finding()], { work: s.board, now: NOW + 35 * MIN })
  assert.deepEqual(back, { opened: [], returned: ['X1'], counted: [], failed: [] })
  const returned = await s.item('X1')
  assert.deepEqual([head(returned, 'State'), head(returned, 'Count'), head(returned, 'Fix')], ['came back', '2', 'B12'])
  assert.match(returned.sections.get('History').at(-1), /server: came back \(seen 2 times\)$/)
  // Counted again while it stands: no second "came back".
  assert.deepEqual((await recordFindings([finding()], { work: s.board, now: NOW + 38 * MIN })).counted, ['X1'])
})

test('a fix that is dropped puts the incident back to open', async t => {
  const s = await store(t)
  await recordFindings([finding()], { work: s.board, now: NOW })
  await s.chat('Watcher', { action: 'incident-fix', id: 'X1', fix: 'B13' })
  assert.equal((await s.chat('Lead', { action: 'drop', id: 'B13', why: 'not needed' })).ok, true)
  const done = await s.board({ action: 'incidents-fixed' })
  assert.deepEqual(done.result.reopened, ['X1'])
  assert.equal(head(await s.item('X1'), 'State'), 'open')
})

test('who may: incident by the board or the supervisor chat; incident-fix by the Supervisor (signals change 6); anyone else is refused', async t => {
  const s = await store(t)
  for (const chat of ['Lead', 'Painter', 'Partner', 'Second']) {
    assert.equal((await s.chat(chat, { action: 'incident', key: 'k', title: 'x' })).status, 403, chat)
  }
  assert.equal((await s.person({ action: 'incident', key: 'k', title: 'x' })).status, 403)
  // The supervisor chat's own finding: from the sweep, under a key of its own, with the rule that could catch it.
  const swept = await s.chat('Watcher', { action: 'incident', key: 'checkpoint-quiet Painter', title: 'Painter worked three hours without a checkpoint', subject: 'Painter', evidence: 'no checkpoint since 06:00', rule: 'a step in progress with no checkpoint for 2 h' })
  assert.equal(swept.ok, true, swept.why)
  const x1 = await s.item('X1')
  assert.deepEqual(['Source', 'Rule wanted', 'Subject'].map(key => head(x1, key)), ['sweep', 'a step in progress with no checkpoint for 2 h', 'Painter'])
  await recordFindings([finding()], { work: s.board, now: NOW })
  for (const chat of ['Lead', 'Painter', 'Partner', 'Second']) {
    assert.equal((await s.chat(chat, { action: 'incident-fix', id: 'X2', fix: 'B12' })).status, 403, chat)
  }
  assert.equal((await s.board({ action: 'incident-fix', id: 'X2', fix: 'B12' })).status, 403)
  assert.equal((await s.chat('Watcher', { action: 'incident-fix', id: 'X2', fix: 'B99' })).status, 404, 'a fix step the store does not hold')
  assert.equal((await s.chat('Watcher', { action: 'incident-fix', id: 'B12', fix: 'B13' })).status, 409, 'not an incident')
  assert.equal((await s.chat('Painter', { action: 'incidents-fixed' })).status, 403, 'only the board')
  // A finding needs its key and its words.
  assert.equal((await s.board({ action: 'incident', title: 'x' })).status, 400)
  assert.equal((await s.board({ action: 'incident', key: 'k' })).status, 400)
})

test('Review Focus 2: a finding seen every 3 minutes for an hour is one record with count 20 and one History line', async t => {
  const s = await store(t)
  for (let run = 0; run < 20; run += 1) {
    await recordFindings([finding({ text: `Painter unknown for ${11 + 3 * run} min` })], { work: s.board, now: NOW + run * 3 * MIN })
    s.tick(3)
  }
  const all = await s.incidents()
  assert.equal(all.length, 1)
  assert.deepEqual(['Count', 'First seen', 'Last seen', 'State'].map(key => head(all[0], key)), ['20', '2026-10-24 09:00', '2026-10-24 09:57', 'open'])
  assert.equal(all[0].sections.get('History').length, 1)
})

test('recordFindings: one record per key in a run, and what could not be filed is named, not thrown', async t => {
  const s = await store(t)
  const twice = await recordFindings([finding(), finding({ evidence: 'again' }), finding({ key: 'old-mod Painter 0.14.2', rule: 'old-mod', text: 'Painter runs 0.14.2' })], { work: s.board, now: NOW })
  assert.deepEqual([twice.opened, twice.counted], [['X1', 'X2'], []])
  const refused = await recordFindings([finding()], { work: async () => ({ ok: false, status: 409, why: 'X1.md changed in the meantime' }), now: NOW })
  assert.deepEqual(refused, { opened: [], returned: [], counted: [], failed: [{ key: 'stale-suspended Painter', why: 'X1.md changed in the meantime' }] })
  const thrown = await recordFindings([finding()], { work: async () => { throw new Error('EBUSY') }, now: NOW })
  assert.deepEqual(thrown.failed, [{ key: 'stale-suspended Painter', why: 'EBUSY' }])
})

test('the store keeps incidents as items: read without a problem, never flagged by the reconciler, never on the backlog view', async t => {
  const s = await store(t)
  await recordFindings([finding()], { work: s.board, now: NOW })
  const read = await readStore(s.dir)
  assert.deepEqual(read.problems, [])
  const flags = reconcile({ store: read, lanes: [], now: NOW, times: { graceMs: 10 * MIN, askMs: 60 * MIN } }).flags
  assert.deepEqual(flags.filter(one => one.id === 'X1'), [])
  const viewFile = join(s.dir, '..', `view-${Date.now()}.md`)
  t.after(() => rm(viewFile, { force: true }))
  await writeView({ dir: s.dir, ...read }, viewFile, undefined, { now: NOW })
  assert.doesNotMatch(await readFile(viewFile, 'utf8'), /X1|stale-suspended/)
  assert.match((await s.board({ action: 'list' })).result.text, /^X1 · incident · open · - · Painter unknown for 11 min, B12 waits$/m)
})

test('Task 4: the person\'s line is a note of the board\'s, Via supervisor; a chat cannot file one as such', async t => {
  const s = await store(t)
  await recordFindings([finding()], { work: s.board, now: NOW })
  const line = await s.board({ action: 'note', to: 'you', text: ['Supervisor: Painter unknown for 11 min, B12 waits'], of: 'X1', via: 'supervisor' })
  assert.equal(line.ok, true, line.why)
  const note = await s.item(line.result.id)
  assert.deepEqual(['To', 'From', 'Via'].map(key => head(note, key)), ['you', 'server', 'supervisor'])
  assert.deepEqual(note.sections.get('About'), ['X1'])
  const chat = await s.chat('Lead', { action: 'note', to: 'you', text: ['looks like one'], via: 'supervisor' })
  assert.equal(head(await s.item(chat.result.id), 'Via'), undefined)
})

test('the board\'s reconcile marks fixed incidents, only while the supervisor\'s view holds one being fixed (each work call reads the whole store)', async () => {
  const server = await readFile(new URL('../../server.mjs', import.meta.url), 'utf8')
  assert.match(server, /if \(supervisor !== null && supervisor\.view\(clock\(\)\)\.incidents\.some\(one => one\.state === 'fix'\)\) \{\n\s+await loops\.run\('incidents-fixed', async \(\) => \{\n\s+const fixed = await workAction\(\{ action: 'incidents-fixed' \}, 'server'\)/)
})

test('incidentsOf holds a fixed incident for two days, so the page can count the 24 h before; one not fixed stays however old', () => {
  const DAY = 24 * 60 * MIN
  const incident = (id, state, lastSeen) => ({
    head: new Map([['Id', id], ['Kind', 'incident'], ['Title', `Finding ${id}`], ['State', state], ['First seen', stamp(lastSeen)], ['Last seen', stamp(lastSeen)], ['Since', stamp(lastSeen)], ['Count', '1']]),
    sections: new Map(),
  })
  const items = new Map([
    incident('X1', 'fixed', NOW - 30 * 60 * MIN), incident('X2', 'fixed', NOW - 47 * 60 * MIN), incident('X3', 'fixed', NOW - 2 * DAY), incident('X4', 'fixed', NOW - 2 * DAY - MIN), incident('X5', 'fixed', NOW - 5 * DAY),
    incident('X6', 'open', NOW - 5 * DAY),
  ].map(one => [one.head.get('Id'), one]))
  assert.deepEqual(incidentsOf(items, NOW).map(one => one.id).sort(), ['X1', 'X2', 'X3', 'X6'], 'exactly two days is kept, as the lower edge of the 24 h before is')
})

// The review of Part 1 (2026-10-24).

test('the review: the line owed to the person is read from the store: open or came back, and no line about it since', async t => {
  const { incidentsOf, linesOwed } = await import('../../src/supervisor/incidents.mjs')
  const s = await store(t)
  let clock = NOW
  const owed = async () => {
    const read = (await readStore(s.dir)).items
    return linesOwed(read, incidentsOf(read, clock)).map(one => [one.id, one.state])
  }
  await recordFindings([finding()], { work: s.board, now: NOW })
  assert.deepEqual(await owed(), [['X1', 'open']])
  // A note of the board's about another item, or of a chat, is no line about it.
  await s.board({ action: 'note', to: 'you', text: ['Supervisor: something else'], of: 'B12', via: 'supervisor' })
  await s.chat('Lead', { action: 'note', to: 'you', text: ['about X1'], of: 'X1' })
  assert.deepEqual(await owed(), [['X1', 'open']])
  await s.board({ action: 'note', to: 'you', text: ['Supervisor: Painter unknown for 11 min, B12 waits'], of: 'X1', via: 'supervisor' })
  assert.deepEqual(await owed(), [])
  // Being fixed, or fixed: nothing owed; seen again later, it came back and a line is owed again.
  await s.chat('Watcher', { action: 'incident-fix', id: 'X1', fix: 'B12' })
  assert.deepEqual(await owed(), [])
  await s.person({ action: 'tick', id: 'B12' })
  await s.board({ action: 'incidents-fixed' })
  s.tick(10)
  clock += 10 * MIN
  await recordFindings([finding()], { work: s.board, now: clock })
  assert.deepEqual(await owed(), [['X1', 'came back']])
})

test('the review: a chat of role supervisor may end its turns, read its next and pull, file incidents and judge them; nothing else', async t => {
  const s = await store(t)
  const ended = await s.chat('Watcher', { action: 'turn-ended', since: NOW - MIN })
  assert.equal(ended.ok, true, ended.why)
  for (const action of ['next', 'pull', 'list']) assert.equal((await s.chat('Watcher', { action })).ok, true, action)
  // Signals change 6 (B915, Addendum 7): a step that is no incident's fix, a step's drop, and anything else: refused.
  for (const body of [{ action: 'note', to: 'main', text: ['x'] }, { action: 'new', title: 'x', activity: 'Work' }, { action: 'take', minutes: 30, id: 'B12' }, { action: 'block', id: 'B12', on: 'B13' }, { action: 'drop', id: 'B12', why: 'x' }, { action: 'refine', id: 'B12' }]) {
    assert.equal((await s.chat('Watcher', body)).status, 403, body.action)
  }
  // Its judgment's gates are open: incident-fix (no X1 here: 404, not 403).
  assert.equal((await s.chat('Watcher', { action: 'incident-fix', id: 'X1', fix: 'B12' })).status, 404)
})

// Signals change 6 (B915, Addendum 6 and 4b.4): the sweep's fallback key is gone; a finding names its own key and its rule
// line; a key whose first word is a live rule's is refused with one line that says to file the rule's miss instead (X84
// 'stale-checkpoint B726 none', 27 Oct: the rule had missed B726 for 20 h 52 min); a key the sweep filed before counts.
test('the sweep\'s findings: a key and a rule line of their own; a live rule\'s key refused, with how to file its miss; a sweep key counts', async t => {
  const s = await store(t)
  const { SUPERVISOR_RULE_KEYS } = await import('../../src/supervisor/index.mjs')
  const sweep = body => workApi({ chat: 'Watcher', action: 'incident', subject: 'B726', title: 'B726 in progress 20 h 52 min with no checkpoint', evidence: 'last checkpoint 20 h ago', rule: 'stale-checkpoint must count a sleep as running time', ...body }, { dir: s.dir, now: NOW, prefix: '', roleOf: chat => ROLES[chat] ?? null, ruleKeys: SUPERVISOR_RULE_KEYS })
  assert.equal((await sweep({ key: '' })).status, 400, 'no fallback key')
  assert.equal((await sweep({ key: 'checkpoint-quiet B726', rule: '' })).status, 400, 'no rule line')
  const refused = await sweep({ key: 'stale-checkpoint B726 none' })
  assert.equal(refused.status, 409)
  assert.equal(refused.why, '"stale-checkpoint B726 none" is the rule stale-checkpoint\'s key: a code rule files it. If the rule missed it, file its miss under a key of your own, "rule-miss stale-checkpoint B726", with how the rule must change in "rule".')
  for (const key of ['fix-dropped B472', 'rule-failed odd-effort', 'dropped-fix B9', 'handover-unanswered Digger 83c1a7be1feab83b']) assert.equal((await sweep({ key })).status, 409, key)
  assert.equal((await s.incidents()).length, 0, 'nothing filed')
  const miss = await sweep({ key: 'rule-miss stale-checkpoint B726' })
  assert.equal(miss.ok, true, miss.why)
  assert.deepEqual([miss.result.opened, (await sweep({ key: 'rule-miss stale-checkpoint B726' })).result.counted], [true, true], 'an existing sweep key counts as today (B571)')
})

// B584 (X29): the old case still standing after its fix only counts; a case newer than the fix, one with no since, or
// the old case 2 h after the fix comes back.
// Signals change 6 (Addendum 3): a done fix step does not make the incident fixed while its key is still found: it stays in fix.
test('B584: an incident whose fix step is done, seen again for its old case (since before the fix was done), stays in fix and counts, once said', async t => {
  const s = await store(t)
  const began = NOW - 30 * MIN
  await recordFindings([finding({ since: began })], { work: s.board })
  await s.chat('Watcher', { action: 'incident-fix', id: 'X1', fix: 'B12' })
  s.tick(10)
  await s.person({ action: 'tick', id: 'B12' })
  await s.board({ action: 'incidents-fixed' })
  s.tick(3)
  const seen = await recordFindings([finding({ since: began })], { work: s.board })
  assert.deepEqual(seen, { opened: [], returned: [], counted: ['X1'], failed: [] })
  let x1 = await s.item('X1')
  assert.deepEqual([head(x1, 'State'), head(x1, 'Count')], ['fix', '2'])
  assert.match(x1.sections.get('History').at(-1), /server: old case still standing \(began 08:30, before B12 was done at 09:10\)$/)
  s.tick(3)
  await recordFindings([finding({ since: began })], { work: s.board })
  x1 = await s.item('X1')
  assert.deepEqual([head(x1, 'State'), head(x1, 'Count')], ['fix', '3'])
  assert.equal(x1.sections.get('History').filter(entry => /old case still standing/.test(entry)).length, 1, 'said once')
})

test('B584: it comes back for a case that began after the fix, for a finding with no since, and for the old case 2 h after the fix', async t => {
  const fixedOne = async t => {
    const s = await store(t)
    await recordFindings([finding({ since: NOW - 30 * MIN })], { work: s.board })
    await s.chat('Watcher', { action: 'incident-fix', id: 'X1', fix: 'B12' })
    s.tick(10)
    await s.person({ action: 'tick', id: 'B12' })
    await s.board({ action: 'incidents-fixed' })
    return s
  }
  // A new take on an uncleared chat after the fix: a new case.
  let s = await fixedOne(t)
  s.tick(5)
  assert.deepEqual((await recordFindings([finding({ since: NOW + 12 * MIN })], { work: s.board })).returned, ['X1'])
  assert.match((await s.item('X1')).sections.get('History').at(-1), /server: came back \(seen 2 times\)$/)
  // No since: as before.
  s = await fixedOne(t)
  assert.deepEqual((await recordFindings([finding()], { work: s.board })).returned, ['X1'])
  // The old case still there 2 h after the fix: it outlived it.
  s = await fixedOne(t)
  s.tick(120)
  assert.deepEqual((await recordFindings([finding({ since: NOW - 30 * MIN })], { work: s.board })).returned, ['X1'])
  const x1 = await s.item('X1')
  assert.equal(head(x1, 'State'), 'came back')
  assert.match(x1.sections.get('History').at(-1), /server: came back \(seen 2 times; old case outlived its fix\)$/)
})

// B1593 (X268): a stale-checkpoint the Supervisor closed as no fault, seen again two minutes later for the same checkpoint (its since
// before the close), only counts; a newer checkpoint that went quiet again is a new case and comes back.
test('X268: closed at 09:05, the same checkpoint seen at 09:07 counts only; a checkpoint written after the close comes back', async t => {
  const stale = since => finding({ rule: 'stale-checkpoint', key: 'stale-checkpoint B12', subject: 'B12', text: 'B12 in progress for 2 h 21 min (Painter) with no checkpoint for 2 h 9 min', since })
  const s = await store(t)
  await recordFindings([stale(NOW - 130 * MIN)], { work: s.board })
  s.tick(5)
  assert.equal((await s.chat('Watcher', { action: 'drop', id: 'X1', why: 'no fault: it works on what its checkpoint named' })).ok, true)
  s.tick(2)
  assert.deepEqual(await recordFindings([stale(NOW - 130 * MIN)], { work: s.board }), { opened: [], returned: [], counted: ['X1'], failed: [] })
  assert.equal(head(await s.item('X1'), 'State'), 'closed')
  s.tick(10)
  assert.deepEqual((await recordFindings([stale(NOW + 10 * MIN)], { work: s.board })).returned, ['X1'], 'a checkpoint after the close: a new case')
})
