// B1669: the goals whose guard waits for the partner's chat, kept in a small file (src/guardWaiting.mjs): once per goal, over a
// restart, gone only after a run that worked, and a file that can't be read is never an empty one. guardWaitingBoard.test.mjs has
// the whole way on a running board. Also the guard itself with two runs at once: one evaluation, one word. Made-up names only.

import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { guardGoal, guardTrips } from '../src/focus.mjs'
import { guardWaiting, keepTripped, runWaiting } from '../src/guardWaiting.mjs'

async function folder(t) {
  const dir = await mkdtemp(join(tmpdir(), 'guard-waiting-'))
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))
  return join(dir, 'guard-waiting.json')
}
const onFile = async file => JSON.parse(await readFile(file, 'utf8')).goals
const ids = found => found.list.map(one => one.id)
const disk = () => Object.assign(new Error('the disk is full'), { code: 'ENOSPC' })

test('a goal is kept once, also by calls at once and over a restart; no file is none, and what is no goal is not kept', async t => {
  const file = await folder(t)
  const goals = guardWaiting({ file })
  assert.deepEqual(await goals.waiting(), { list: [], error: null })
  await Promise.all(['G1', 'G2', 'G1', 'G12', 'G1'].map(goals.keep))
  for (const none of [null, undefined, 'B3', 'G', '']) await goals.keep(none)
  assert.deepEqual(await onFile(file), ['G1', 'G2', 'G12'])
  const again = guardWaiting({ file })
  await again.keep('G2')
  assert.deepEqual([ids(await again.waiting()), await onFile(file)], [['G1', 'G2', 'G12'], ['G1', 'G2', 'G12']])
})

test('a goal leaves the file only after a run that answered true, and one goal\'s failure stops no other', async t => {
  const file = await folder(t)
  const goals = guardWaiting({ file })
  for (const id of ['G1', 'G2', 'G3', 'G4']) await goals.keep(id)
  const seen = []
  const answers = { G1: undefined, G2: true, G3: false, G4: true }
  await runWaiting(goals, async id => {
    seen.push([id, (await onFile(file)).includes(id)])
    return answers[id]
  })
  assert.deepEqual(seen, ['G1', 'G2', 'G3', 'G4'].map(id => [id, true]), 'each is still on file while it runs')
  assert.deepEqual(await onFile(file), ['G1', 'G3'])
  await runWaiting(guardWaiting({ file }), async () => true)
  assert.deepEqual(await onFile(file), [])
})

test('a goal kept again while its guard runs (the chat went missing anew) stays for the next look', async t => {
  const file = await folder(t)
  const goals = guardWaiting({ file })
  await goals.keep('G1')
  let runs = 0
  const run = async id => {
    runs += 1
    if (runs === 1) await goals.keep(id)
    return true
  }
  await runWaiting(goals, run)
  assert.deepEqual(await onFile(file), ['G1'])
  await runWaiting(goals, run)
  assert.deepEqual([runs, await onFile(file)], [2, []])
})

test('a file that can\'t be read is never an empty one: it stays as it is, and the goals this board knows still run', async t => {
  for (const broken of ['', '{ "goals": ["G1"', '[]', 'null', '{}', '{ "goals": "G1" }', '{ "goals": ["G1", 3] }']) {
    const file = await folder(t)
    await writeFile(file, broken)
    const goals = guardWaiting({ file })
    await assert.rejects(goals.keep('G2'), /guard-waiting\.json can't be read/, broken)
    const ran = []
    const look = () => runWaiting(goals, async id => {
      ran.push(id)
      return true
    })
    await assert.rejects(look(), /can't be read/, broken)
    await assert.rejects(look(), /can't be read/, broken)
    assert.deepEqual([ran, await readFile(file, 'utf8')], [['G2'], broken], 'run once, the file as it was')
    // Once the file can be read again, its goals run.
    await writeFile(file, '{ "goals": ["G1"] }')
    await look()
    assert.deepEqual([ran, await onFile(file)], [['G2', 'G1'], []])
  }
  // Nor one the disk refuses to read.
  const goals = guardWaiting({ file: 'guard-waiting.json', read: async () => { throw Object.assign(new Error('EBUSY: busy'), { code: 'EBUSY' }) }, write: async () => assert.fail('nothing is written') })
  await assert.rejects(goals.keep('G1'), /EBUSY/)
  const found = await goals.waiting()
  assert.deepEqual([ids(found), found.error.code], [['G1'], 'EBUSY'])
})

test('a goal that could not be written is written at the next look, and one that could not be taken out runs again', async t => {
  const file = await folder(t)
  let isFull = true
  const goals = guardWaiting({ file, write: async text => {
    if (isFull) throw disk()
    await writeFile(file, text)
  } })
  for (const id of ['G1', 'G2']) await assert.rejects(goals.keep(id), /the disk is full/)
  const ran = []
  const run = answer => async id => {
    ran.push(id)
    return answer
  }
  await assert.rejects(runWaiting(goals, run(undefined)), /the disk is full/)
  isFull = false
  await runWaiting(goals, run(undefined))
  assert.deepEqual([ran.splice(0), await onFile(file)], [['G1', 'G2', 'G1', 'G2'], ['G1', 'G2']], 'a restart keeps them from now on')
  isFull = true
  await assert.rejects(runWaiting(goals, run(true)), /the disk is full/)
  assert.deepEqual([ran.splice(0), await onFile(file)], [['G1', 'G2'], ['G1', 'G2']], 'the first failure stops no other')
  isFull = false
  await runWaiting(goals, run(true))
  assert.deepEqual([ran, await onFile(file)], [['G1', 'G2'], []])
})

test('a goal is kept when it trips the guard, and when its map or store can\'t be read; that error is thrown', async t => {
  const file = await folder(t)
  const goals = guardWaiting({ file })
  const goalsFile = `${file}.md`
  const failed = ['10:00', '11:00'].map(at => `    Rechecked (2026-10-19 ${at}, Partner): failed · 1 of 2 points pass · gap: nobody came · evidence none`)
  const goal = (id, lines, state = '~') => [`- [${state}] ${id} Lamps`, '    Done when: ten visitors', '    How agreed: 2026-10-18 11:00', ...lines]
  await writeFile(goalsFile, ['# Goals', 'Last id: G9', '', ...goal('G1', failed), ...goal('G2', failed.slice(1)), ...goal('G3', failed, 'x'), ...goal('G4', [...failed, '    Evaluation asked: 2026-10-19 12:00']), ''].join('\n'))
  const keep = (id, more = {}) => keepTripped(goals, id, () => guardTrips(id, { goalsFile, items: async () => [], ...more }))
  for (const id of ['G1', 'G2', 'G3', 'G4', 'G5']) await keep(id)
  assert.deepEqual(await onFile(file), ['G1'], 'not one that does not trip, is done, has its evaluation or is not in the map')
  await assert.rejects(keep('G2', { items: async () => { throw new Error('the store can\'t be read') } }), /the store can't be read/)
  await assert.rejects(keep('G5', { fs: { readFile: async () => { throw Object.assign(new Error('EBUSY: the map'), { code: 'EBUSY' }) } } }), /EBUSY: the map/)
  assert.deepEqual(await onFile(file), ['G1', 'G2', 'G5'])
})

test('the guard run twice at once for one goal: one evaluation and one word', async t => {
  const goalsFile = `${await folder(t)}.md`
  await writeFile(goalsFile, [
    '# Goals', 'Last id: G1', '', '- [~] G1 Lamps on every path', '    Done when: ten visitors walk every path', '    Goal definition: lamps', '    Goal definition agreed: 2026-10-18 10:00',
    '    Part: Paths · about 1 h', '    How agreed: 2026-10-18 11:00',
    ...['10:00', '11:00'].map(at => `    Rechecked (2026-10-19 ${at}, Partner): failed · 1 of 2 points pass · gap: nobody came · evidence none`), '',
  ].join('\n'))
  const ctx = { canWrite: true, goalsFile, historyDir: `${goalsFile}-history`, now: Date.now(), partner: { name: 'Partner' }, job: 'partner.md', items: async () => [], maxChars: 3000 }
  const done = await Promise.all([guardGoal('G1', ctx), guardGoal('G1', ctx)])
  assert.deepEqual(done.map(one => one.ok), [true, true])
  assert.deepEqual(done.filter(one => one.words !== null).map(one => one.words.command), ['evaluate'])
  assert.equal((await readFile(goalsFile, 'utf8')).match(/Evaluation asked/g).length, 1)
})
