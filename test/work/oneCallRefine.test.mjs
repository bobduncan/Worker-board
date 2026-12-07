// B1692: one call (`refine` with `what`, no questions) writes the round and makes it ready in one save, the same file as `refine`
// then `refined`; it refuses, writing nothing, what either call refuses, and more (questions, texts over their limit, the person's
// earlier words). refine, refined and unblock answer in a few lines, never the step's record. Made-up samples only.

import assert from 'node:assert/strict'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { recapVerdictsOf } from '../../src/recaps.mjs'
import { workApi } from '../../src/work/api.mjs'
import { readyHold } from '../../src/work/guards.mjs'
import { valueOf } from '../../src/work/item.mjs'
import { migrateBacklog } from '../../src/work/migrate.mjs'
import { requestKeeper } from '../../src/work/requests.mjs'
import { readStore, writeStore } from '../../src/work/store.mjs'

const NOW = new Date(2026, 11, 7, 18, 0).getTime()
const MIN = 60_000
const BACKLOG = ['# Backlog', '', '## Lamps', '- [ ] B7 Light the garden lamps', '- [ ] B8 Paint the gate', '- [ ] B9 Mend the fence', '- [ ] B10 Lamps by the pond', '- [ ] B11 Fix: lamps by the pond', '- [ ] B12 Fix: lamps by the pond, again', ''].join('\n')
const ROLES = { Keeper: 'main', Partner: 'advisor', Lamplighter: 'worker' }
const ROUND = { action: 'refine', summary: 'Every path has a warm lamp.', size: '1 h' }
const WHAT = ['a lamp at every bench', 'warm yellow light, never white', 'Not in it: new paths']
const ROWS = recapVerdictsOf([{ goal: 'G3', path: 'art-inbox/g3/recap/demo.json', parts: [], rows: [{ key: '1. Lamps', title: 'Lamps', steps: ['B9'] }], rounds: [{ n: 1, at: '2026-12-06 10:00', parts: [{ key: '1. Lamps', verdict: 'sent-back', comment: 'the light is far too white' }] }] }])

async function fresh(more = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'one-call-'))
  await writeStore(dir, migrateBacklog(BACKLOG, { now: NOW }), undefined, { now: NOW })
  const ctx = { dir, now: NOW + MIN, prefix: '', roleOf: chat => ROLES[chat] ?? null, freeChats: new Set(['Lamplighter']), chats: Object.keys(ROLES), ...more }
  const as = (chat, extra = {}) => body => workApi({ chat, ...body }, { ...ctx, ...extra })
  return { dir, ctx, partner: as('Partner'), keeper: as('Keeper'), lamplighter: as('Lamplighter'), person: body => workApi(body, { ...ctx, as: 'person' }), as }
}
const remove = dir => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
const fileOf = (dir, id) => readFile(join(dir, `${id}.md`), 'utf8')
const itemOf = async (dir, id) => (await readStore(dir)).items.get(id)
/** Every file of the store, by name: what a refusal must leave as it was. */
async function filesOf(dir) {
  const out = {}
  for (const name of (await readdir(dir)).sort()) if (name.endsWith('.md') || name.endsWith('.json')) out[name] = await readFile(join(dir, name), 'utf8')
  return out
}
async function byHand(dir, id, change) {
  await writeFile(join(dir, `${id}.md`), change(await fileOf(dir, id)))
}
const ok = done => {
  assert.equal(done.ok, true, done.why)
  return done
}

/** Two stores made alike by `setup`: one gets the one call, the other refine then refined; both files, both answers. */
async function bothWays(setup, round, ready, more = {}) {
  const [one, two] = [await fresh(more), await fresh(more)]
  try {
    await setup(one)
    await setup(two)
    // The two calls: refine with the round's fields, then refined with what and the fields both calls carry.
    const carried = Object.fromEntries(['standard', 'effort', 'model', 'size'].filter(key => round[key] !== undefined).map(key => [key, round[key]]))
    const oneCall = await one.partner({ ...round, ...ready })
    const first = await two.partner(round)
    const second = first.ok ? await two.partner({ action: 'refined', id: round.id, ...carried, ...ready }) : first
    return { oneCall, first, second, files: [await filesOf(one.dir), await filesOf(two.dir)] }
  } finally {
    await remove(one.dir)
    await remove(two.dir)
  }
}

test('one call and two calls write the same files, byte for byte: a new step, its History says both lines and new → refined', async () => {
  const { oneCall, second, files } = await bothWays(async () => {}, { ...ROUND, id: 'B7' }, { what: WHAT })
  ok(oneCall)
  ok(second)
  assert.deepEqual(files[0], files[1])
  const history = files[0]['B7.md'].split('\n').filter(one => /Partner: /.test(one)).map(one => one.replace(/^.*Partner: /, ''))
  assert.deepEqual(history, ['refined, round 1', 'refined is ready', 'new → refined'])
  assert.match(files[0]['B7.md'], /State: refined/)
  assert.match(files[0]['B7.md'], /Refined: ready/)
})

test('the same files for a ready step given a new round, one left open, a held one, another goal, and standard, effort and model', async () => {
  const cases = [
    ['a ready step', async s => ok(await s.partner({ ...ROUND, id: 'B7', what: ['an old lamp'] })), { ...ROUND, id: 'B7' }, { what: WHAT }],
    ['one left open', async s => ok(await s.partner({ ...ROUND, id: 'B7' })), { ...ROUND, id: 'B7', summary: 'Now with the pond.' }, { what: WHAT }],
    ['held', async s => ok(await s.keeper({ action: 'block', id: 'B7', on: 'B8' })), { ...ROUND, id: 'B7' }, { what: WHAT }],
    ['another goal', async () => {}, { ...ROUND, id: 'B7', goal: 'G5' }, { what: WHAT }],
    ['all three given', async () => {}, { ...ROUND, id: 'B7', standard: 'none (made-up)', effort: 'low: small', model: 'opus: careful' }, { what: WHAT }],
    ['all three as what lines', async () => {}, { ...ROUND, id: 'B7' }, { what: [...WHAT, 'Standard: none (made-up)', 'Effort: low: small', 'Model: opus: careful'] }],
    ['all three kept from before', async s => ok(await s.partner({ ...ROUND, id: 'B7', what: ['x'], standard: 'none (old)', effort: 'high: old', model: 'sonnet: old' })), { ...ROUND, id: 'B7' }, { what: WHAT }],
  ]
  for (const [name, setup, round, ready] of cases) {
    const { oneCall, second, files } = await bothWays(setup, round, ready)
    ok(oneCall)
    ok(second)
    assert.deepEqual(files[0], files[1], name)
    assert.match(files[0]['B7.md'], /Refined: ready/, name)
  }
})

test('a third try names the ways tried before: refused both ways without it, the same files with it', async () => {
  const chain = async s => {
    await byHand(s.dir, 'B11', text => text.replace('State: new', 'State: new\nFix of: B10'))
    await byHand(s.dir, 'B12', text => text.replace('State: new', 'State: new\nFix of: B11'))
  }
  const without = await bothWays(chain, { ...ROUND, id: 'B12' }, { what: WHAT })
  assert.equal(without.oneCall.status, 409)
  assert.match(without.oneCall.why, /Tried before/)
  assert.equal(without.second.status, 409)
  const withIt = await bothWays(chain, { ...ROUND, id: 'B12' }, { what: ['Tried before: brighter bulbs, 40, still white', ...WHAT] })
  ok(withIt.oneCall)
  assert.deepEqual(withIt.files[0], withIt.files[1])
})

test('the goal guard raises the effort the same both ways, and the answer says so', async () => {
  const guard = { evaluationOf: goal => (goal === 'G3' ? 'running' : null) }
  const { oneCall, first, second, files } = await bothWays(async () => {}, { ...ROUND, id: 'B7', goal: 'G3', effort: 'low: small' }, { what: WHAT }, guard)
  ok(oneCall)
  assert.deepEqual(files[0], files[1])
  assert.match(files[0]['B7.md'], /Effort: high · the goal guard/)
  assert.match(oneCall.result.text, /Effort raised by the goal guard: high/)
  assert.match(first.result.text, /Effort raised by the goal guard: high/)
  assert.match(second.result.text, /Effort raised by the goal guard: high/, 'refined: given low again, raised again')
})

/** A refusal of the one call: status, its words, and no file of the store changed (no ask made or withdrawn). */
async function refused(setup, body, status, words, more = {}) {
  const s = await fresh(more)
  try {
    await setup(s)
    const before = await filesOf(s.dir)
    const done = await s.partner({ ...ROUND, id: 'B7', what: WHAT, ...body })
    assert.equal(done.ok, false, JSON.stringify(body))
    assert.equal(done.status, status, done.why)
    assert.match(done.why, words)
    assert.deepEqual(await filesOf(s.dir), before, `nothing written: ${JSON.stringify(body)}`)
    return done
  } finally {
    await remove(s.dir)
  }
}
const nothing = async () => {}

test('each refusal of either call refuses the one call, and nothing is written', async () => {
  await refused(async s => byHand(s.dir, 'B7', text => text.replace('State: new', 'State: review')), {}, 409, /in review/)
  await refused(async s => byHand(s.dir, 'B7', text => text.replace('State: new', 'State: in line')), {}, 409, /in line/)
  await refused(nothing, { goal: 'lamps' }, 400, /goal is named by its id/)
  await refused(nothing, { standard: 'none' }, 400, /Say why there is no standard/)
  await refused(nothing, { effort: 'enormous' }, 400, /./)
  await refused(nothing, { model: 'fable: no' }, 400, /./)
  await refused(nothing, { size: '' }, 409, /no Size line/)
  await refused(nothing, { size: 'a while' }, 409, /no Size line/)
  await refused(async s => {
    await byHand(s.dir, 'B11', text => text.replace('State: new', 'State: new\nFix of: B10'))
    await byHand(s.dir, 'B12', text => text.replace('State: new', 'State: new\nFix of: B11'))
  }, { id: 'B12' }, 409, /Tried before/)
})

test('a worker\'s open ask under the step refuses it; the step\'s own old questions do not, and go after the save', async () => {
  // A worker's ask (not the refine's own): it holds the step back, so the one call is refused and the ask stays open.
  await refused(async s => {
    ok(await s.partner({ ...ROUND, id: 'B7', what: ['x'] }))
    await writeFile(join(s.dir, 'Q50.md'), ['Id: Q50', 'Kind: ask', 'Title: Thin or thick?', 'State: open', 'Owner: Lamplighter', 'Of: B7', 'Asks: decide', 'Since: 2026-12-07 18:00', '', '## Text', '  Thin or thick?', ''].join('\n'))
  }, {}, 409, /Q50 \("Thin or thick\?"\) is still open/)
  const s = await fresh()
  try {
    const asked = ok(await s.partner({ ...ROUND, id: 'B7', questions: ['Warm or cold light?'] }))
    assert.deepEqual(asked.result.asks, ['Q1'])
    assert.match(asked.result.text, /^B7: new, round 1 open\nAsked: Q1\./)
    const done = ok(await s.partner({ ...ROUND, id: 'B7', what: WHAT }))
    assert.equal(valueOf(await itemOf(s.dir, 'Q1'), 'State'), 'withdrawn')
    assert.equal(valueOf(await itemOf(s.dir, 'B7'), 'Refined'), 'ready')
    assert.match(done.result.text, /^B7: refined, round 2 ready \(3 lines\)\nWithdrawn: Q1 \(replaced by round 2\)\.$/)
  } finally {
    await remove(s.dir)
  }
})

test('an open decision of an agreed how: its mark goes with the new round, so both ways refuse', async () => {
  const how = async s => {
    ok(await s.partner({ action: 'new', title: 'Lamps by the gate', activity: 'Lamps', goal: 'G3', summary: 'A lamp by the gate.', size: '1 h', what: ['a lamp by the gate'] }))
    await writeFile(join(s.dir, 'Q60.md'), ['Id: Q60', 'Kind: ask', 'Title: Brass or iron?', 'State: open', 'Owner: Partner', 'Of: B13', 'Asks: decide', 'Since: 2026-12-07 18:00', '', '## Text', '  Brass or iron?', ''].join('\n'))
  }
  const { oneCall, second } = await bothWays(how, { ...ROUND, id: 'B13' }, { what: WHAT })
  assert.equal(oneCall.status, 409)
  assert.match(oneCall.why, /Q60/)
  assert.equal(second.status, 409)
  // The one call writes nothing: no new round, Q60 still open (refused() compares every file).
  await refused(how, { id: 'B13' }, 409, /Q60 \("Brass or iron\?"\) is still open/)
})

test('refused too: what with questions, a what of a Standard line only, and the person\'s earlier words (shown)', async () => {
  await refused(nothing, { questions: ['Warm or cold?'] }, 400, /round with questions is not ready/)
  await refused(nothing, { what: ['Standard: none (made-up)'] }, 400, /Say what we build/)
  await refused(nothing, { what: ['Effort: low: small', 'Model: sonnet: fine'] }, 400, /Say what we build/)
  const words = await refused(nothing, { id: 'B9' }, 409, /goes in two calls/, { recapRows: ROWS })
  assert.match(words.why, /the light is far too white/)
})

test('each text one character over its limit is refused with its length; exactly at it passes', async () => {
  const at = n => 'w'.repeat(n)
  const texts = [['summary', 600], ['picture', 200], ['size', 40], ['what', 300]]
  for (const [name, limit] of texts) {
    const over = name === 'what' ? { what: [at(limit + 1)] } : name === 'size' ? { size: `${at(limit - 3)} 1 h` } : { [name]: at(limit + 1) }
    await refused(nothing, over, 400, new RegExp(`${name}(?: entry 1 \\("w+\\.\\.\\."\\))? has ${limit + 1} of at most ${limit}`))
  }
  await refused(nothing, { standard: `none (${at(300)})` }, 400, /standard has 307 of at most 300/)
  // An entry that is no text is refused as such, by its number as sent (never as too long).
  const notText = await refused(nothing, { what: ['Standard: none (made-up)', ...WHAT, 42] }, 400, /^Not text: what entry 5\. Nothing changed\.$/)
  assert.doesNotMatch(notText.why, /Too long|left out/)
  await refused(nothing, { what: ['Effort: low: small', at(301), ...WHAT] }, 400, /what entry 2 \("w+\.\.\."\) has 301 of at most 300/)
  // A field line is the field's: its length counts as the standard's, never as a what entry's.
  const field = await refused(nothing, { what: [`Standard: none (${at(300)})`, ...WHAT] }, 400, /^Too long: standard has 307 of at most 300 characters\. Nothing changed\.$/)
  assert.doesNotMatch(field.why, /what entry/)
  const s = await fresh()
  try {
    ok(await s.partner({ ...ROUND, id: 'B7', summary: at(600), picture: at(200), what: [at(300)], standard: `none (${at(293)})` }))
    ok(await s.partner({ ...ROUND, id: 'B8', size: `1 h ${at(36)}`, what: WHAT }))
    // Each text at its limit is saved whole, never cut.
    const b7 = await fileOf(s.dir, 'B7')
    for (const whole of [`Summary: ${at(600)}\n`, `Picture: ${at(200)}\n`, `- ${at(300)}\n`, `Standard: none (${at(293)})\n`]) assert.ok(b7.includes(whole), whole.slice(0, 20))
    assert.ok((await fileOf(s.dir, 'B8')).includes(`Size: about 1 h ${at(36)}\n`))
  } finally {
    await remove(s.dir)
  }
})

test('a failed write changes nothing and withdraws nothing', async () => {
  const s = await fresh()
  try {
    ok(await s.partner({ ...ROUND, id: 'B7', questions: ['Warm or cold light?'] }))
    const before = await filesOf(s.dir)
    const real = await import('node:fs/promises')
    const failing = { ...real, rename: (from, to) => (String(to).endsWith('B7.md') ? Promise.reject(Object.assign(new Error('EPERM'), { code: 'EPERM' })) : real.rename(from, to)) }
    const done = await s.as('Partner', { fs: failing })({ ...ROUND, id: 'B7', what: WHAT })
    assert.equal(done.ok, false)
    assert.deepEqual(await filesOf(s.dir), before)
    assert.equal(valueOf(await itemOf(s.dir, 'Q1'), 'State'), 'open')
  } finally {
    await remove(s.dir)
  }
})

test('an old question that cannot be withdrawn is named with its way out; the step goes to nobody while it is open', async () => {
  const s = await fresh()
  try {
    ok(await s.partner({ ...ROUND, id: 'B7', questions: ['Warm or cold light?'] }))
    const real = await import('node:fs/promises')
    const failing = { ...real, rename: (from, to) => (String(to).endsWith('Q1.md') ? Promise.reject(Object.assign(new Error('EPERM'), { code: 'EPERM' })) : real.rename(from, to)) }
    const done = ok(await s.as('Partner', { fs: failing })({ ...ROUND, id: 'B7', what: WHAT }))
    assert.equal(valueOf(await itemOf(s.dir, 'B7'), 'Refined'), 'ready')
    assert.equal(valueOf(await itemOf(s.dir, 'Q1'), 'State'), 'open')
    assert.match(done.result.text, /Still open: Q1: the board gives the step to nobody while it is open; withdraw it: work withdraw Q1 why="replaced by round 2"\./)
    // The hand-out's own rule holds it, and the answer's first line says so.
    assert.equal(readyHold(await itemOf(s.dir, 'B7'), { store: await readStore(s.dir) }), 'waits for the answer to Q1')
    assert.match(done.result.text, /^B7: refined, round 2 ready \(3 lines\) · held: waits for the answer to Q1\n/)
    assert.doesNotMatch(done.result.text, /Withdrawn:/)
  } finally {
    await remove(s.dir)
  }
})

test('two old questions that cannot be withdrawn: one withdraw command each', async () => {
  const s = await fresh()
  try {
    ok(await s.partner({ ...ROUND, id: 'B7', questions: ['Warm or cold light?', 'Tall or short posts?'] }))
    const real = await import('node:fs/promises')
    const failing = { ...real, rename: (from, to) => (/Q\d+\.md$/.test(String(to)) ? Promise.reject(Object.assign(new Error('EPERM'), { code: 'EPERM' })) : real.rename(from, to)) }
    const done = ok(await s.as('Partner', { fs: failing })({ ...ROUND, id: 'B7', what: WHAT }))
    assert.match(done.result.text, /Still open: Q1, Q2: the board gives the step to nobody while they are open; withdraw each: work withdraw Q1 why="replaced by round 2"; work withdraw Q2 why="replaced by round 2"\./)
  } finally {
    await remove(s.dir)
  }
})

test('the mod\'s retry through the board\'s real route: one round, the same answer', async () => {
  const s = await fresh()
  try {
    const keeper = requestKeeper({ file: null, clock: () => NOW })
    const call = () => keeper.answer('Partner', 'req-b1692-0001', () => s.partner({ ...ROUND, id: 'B7', what: WHAT }))
    const [a, b] = [await call(), await call()]
    assert.deepEqual(b, a)
    const text = await fileOf(s.dir, 'B7')
    assert.equal(text.match(/refined, round/g).length, 1)
  } finally {
    await remove(s.dir)
  }
})

/** The step with 60 lines of 300 characters in its what, Context and History. */
const BIG = n => `${String(n).padStart(2, '0')} ${'z'.repeat(296)}`
async function bigStep(s) {
  ok(await s.partner({ ...ROUND, id: 'B7', what: Array.from({ length: 60 }, (_, n) => BIG(n)) }))
  await byHand(s.dir, 'B7', text => text
    .replace('(the refine block stands under ## Refined)', `${Array.from({ length: 60 }, (_, n) => `  ${BIG(n + 100)}`).join('\n')}\n(the refine block stands under ## Refined)`)
    .replace('## History\n', `## History\n${Array.from({ length: 60 }, (_, n) => `- 2026-12-07 17:00 Keeper: ${BIG(n + 200)}`).join('\n')}\n`))
}
const noRecord = (text, how) => {
  assert.doesNotMatch(text, /z{50}/, how)
  assert.doesNotMatch(text, /^## /m, how)
  assert.ok(text.length <= 500, `${how}: ${text.length} characters`)
}

test('short answers: none of a big step\'s what, Context or History lines in refine, refined or unblock (Main\'s, a worker\'s)', async () => {
  const s = await fresh()
  try {
    await bigStep(s)
    noRecord(ok(await s.partner({ ...ROUND, id: 'B7', what: Array.from({ length: 60 }, (_, n) => BIG(n)) })).result.text, 'one call')
    noRecord(ok(await s.partner({ ...ROUND, id: 'B7' })).result.text, 'refine')
    noRecord(ok(await s.partner({ action: 'refined', id: 'B7', what: Array.from({ length: 60 }, (_, n) => BIG(n)) })).result.text, 'refined')
    ok(await s.keeper({ action: 'block', id: 'B7', on: 'B8' }))
    const unblocked = ok(await s.keeper({ action: 'unblock', id: 'B7', on: 'B8' })).result.text
    noRecord(unblocked, 'Main\'s unblock')
    assert.equal(unblocked, 'B7: refined, round 3 ready (60 lines)\nNo longer blocked by B8.')
    noRecord(ok(await s.keeper({ action: 'unblock', id: 'B7', on: 'B8' })).result.text, 'an unblock that clears nothing')
    assert.match(ok(await s.keeper({ action: 'unblock', id: 'B7', on: 'B8' })).result.text, /Not blocked by B8: nothing to clear\./)
    ok(await s.keeper({ action: 'block', id: 'B7', on: 'B8' }))
    await byHand(s.dir, 'B7', text => text.replace('State: refined', 'State: in progress\nOwner: Lamplighter'))
    noRecord(ok(await s.lamplighter({ action: 'unblock', id: 'B7', on: 'B8' })).result.text, 'a worker\'s unblock')
    ok(await s.keeper({ action: 'block', id: 'B8', on: 'the gate paint' }).catch(() => ({ ok: true })))
  } finally {
    await remove(s.dir)
  }
})

test('short answers name what holds the step, what was cut, an entry left out and a line read as a field', async () => {
  const s = await fresh()
  try {
    ok(await s.keeper({ action: 'block', id: 'B7', on: 'B8' }))
    const open = ok(await s.partner({ ...ROUND, id: 'B7', summary: 'w'.repeat(601), questions: ['Warm or cold light?', 'Effort: low: small'] }))
    assert.equal(open.result.text, 'B7: new, round 1 open · held: blocked by B8\nA line of questions was read as the effort: low: small.\nAsked: Q1.\nCut off: summary has 601 of at most 600 characters.')
    ok(await s.person({ action: 'answer', id: 'Q1', text: 'warm' }))
    const ready = ok(await s.partner({ action: 'refined', id: 'B7', what: ['w'.repeat(301), 42, 'Model: opus: careful', 'Standard: none (made-up)'] }))
    assert.equal(ready.result.text, [
      'B7: refined, round 1 ready (1 lines) · held: blocked by B8 (new)',
      'A line of what was read as the standard: none (made-up).',
      'A line of what was read as the model: opus: careful.',
      `Cut off: what entry 1 ("${'w'.repeat(30)}...") has 301 of at most 300 characters; what entry 2 is not text and was left out.`,
    ].join('\n'))
    const empty = ok(await s.partner({ ...ROUND, id: 'B7', what: '' }))
    assert.match(empty.result.text, /^B7: refined, round 2 open · held: blocked by B8\n"what" was empty: the round stays open\.$/)
    const cleared = ok(await s.keeper({ action: 'unblock', id: 'B7', on: 'B8' })).result.text
    assert.equal(cleared, 'B7: refined, round 2 open\nNo longer blocked by B8.')
    ok(await s.partner({ action: 'block', id: 'B7', on: 'the gate paint' }))
    assert.equal(ok(await s.partner({ action: 'unblock', id: 'B7' })).result.text, 'B7: refined, round 2 open\nNo longer waits for: the gate paint.')
  } finally {
    await remove(s.dir)
  }
})

test('refine and refined (two calls) still end with the person\'s earlier words', async () => {
  const s = await fresh({ recapRows: ROWS })
  try {
    assert.match(ok(await s.partner({ ...ROUND, id: 'B9' })).result.text, /the light is far too white/)
    assert.match(ok(await s.partner({ action: 'refined', id: 'B9', what: WHAT })).result.text, /the light is far too white/)
  } finally {
    await remove(s.dir)
  }
})

/** A blocking ask under B7 filed by Main (a give-back or put-down keeps such asks under a ready step). */
const BLOCKING = ['Id: Q50', 'Kind: ask', 'Title: Thin or thick?', 'State: open', 'Owner: Keeper', 'Of: B7', 'Asks: do', 'Blocking: yes', 'Since: 2026-12-07 17:00', '', '## Text', '  Thin or thick?', ''].join('\n')

test('held is the hand-out\'s own rule: a blocking ask holds a ready step in Main\'s unblock; the one call refuses it; a dropped blocker is not named', async () => {
  const s = await fresh()
  try {
    ok(await s.partner({ ...ROUND, id: 'B7', what: ['an old lamp'] }))
    ok(await s.keeper({ action: 'block', id: 'B7', on: 'B8' }))
    await writeFile(join(s.dir, 'Q50.md'), BLOCKING)
    assert.equal(ok(await s.keeper({ action: 'unblock', id: 'B7', on: 'B8' })).result.text, 'B7: refined, round 1 ready (1 lines) · held: waits for the answer to Q50\nNo longer blocked by B8.')
    assert.equal(readyHold(await itemOf(s.dir, 'B7'), { store: await readStore(s.dir) }), 'waits for the answer to Q50')
  } finally {
    await remove(s.dir)
  }
  await refused(async t => {
    ok(await t.partner({ ...ROUND, id: 'B7', what: ['an old lamp'] }))
    await writeFile(join(t.dir, 'Q50.md'), BLOCKING)
  }, {}, 409, /Q50 \("Thin or thick\?"\) is still open/)
  // A Blocked by that names a dropped step holds nothing, so the answer names no hold (the field alone would say "blocked by B8").
  const d = await fresh()
  try {
    ok(await d.partner({ ...ROUND, id: 'B7', what: ['an old lamp'] }))
    await byHand(d.dir, 'B8', text => text.replace('State: new', 'State: dropped'))
    await byHand(d.dir, 'B7', text => text.replace('Refined: ready', 'Refined: ready\nBlocked by: B8 and B9'))
    assert.equal(ok(await d.partner({ ...ROUND, id: 'B7', what: WHAT })).result.text, 'B7: refined, round 2 ready (3 lines) · held: blocked by B9 (new)')
    assert.equal(ok(await d.keeper({ action: 'unblock', id: 'B7', on: 'B9' })).result.text, 'B7: refined, round 2 ready (3 lines)\nNo longer blocked by B9.')
  } finally {
    await remove(d.dir)
  }
})
