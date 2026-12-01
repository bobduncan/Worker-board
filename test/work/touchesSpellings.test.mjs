// B1665: one file in two spellings. "worker-board src/x.mjs" (a repository, then its path) and "worker-board/src/x.mjs" (one path)
// name the same file; the overlap rule took them for two, so two workers could change one file at once. The real case is B1634 beside
// B1659 with their Touches of 2026-11-30, 21:00 (both name src/work/api.mjs and server.mjs); "my-repo" stands for a made-up repository.

import assert from 'node:assert/strict'
import test from 'node:test'

import { GIVE_GUARD, GUARD_WHY, overlapIn, touchesOf } from '../../src/work/guards.mjs'
import { readyList } from '../../src/work/handOut.mjs'
import { putDownLine } from '../../src/work/holderTimers.mjs'
import { parseItem } from '../../src/work/item.mjs'
import { stamp } from '../../src/work/migrate.mjs'

const NOW = new Date(2026, 10, 30, 21, 0).getTime()
const step = (id, state, touches, more = {}) => parseItem([`Id: ${id}`, 'Kind: step', `Title: Step ${id}`, `State: ${state}`, 'Since: 2026-11-30 20:00',
  ...(state === 'refined' ? ['Refined: ready'] : []), ...Object.entries(more).map(([key, value]) => `${key}: ${value}`), '', '## Context', `  Touches: ${touches}`, '',
  '## History', '- 2026-11-30 20:00 Main: made', ''].join('\n'))
const mapOf = items => new Map(items.map(item => [item.head.get('Id'), item]))
/** Whether a step on `a` waits for one in progress on `b`, and the other way round: the rule is the same both ways. */
const both = (a, b) => {
  const one = overlapIn(mapOf([step('B1', 'refined', a), step('B2', 'in progress', b)]), step('B1', 'refined', a)) !== null
  const two = overlapIn(mapOf([step('B2', 'refined', b), step('B1', 'in progress', a)]), step('B2', 'refined', b)) !== null
  assert.equal(one, two, `not the same both ways: "${a}" / "${b}"`)
  return one
}

const B1634 = 'worker-board src/config.mjs, src/state.mjs, server.mjs, src/work/guards.mjs, src/work/api.mjs, src/supervisor/view.mjs, src/supervisor/rules/repair.mjs.'
const B1659 = 'worker-board/src/work/api.mjs, worker-board/src/work/workLines.mjs, worker-board/src/work/deliver.mjs, worker-board/src/goliveRunner.mjs, worker-board/server.mjs'

test('B1665: the real case: B1634 and B1659 of 2026-11-30, 21:00 overlap, both ways round, on server.mjs and api.mjs', () => {
  assert.equal(both(B1634, B1659), true)
  const found = overlapIn(mapOf([step('B1634', 'in progress', B1634), step('B1659', 'refined', B1659)]), step('B1659', 'refined', B1659))
  assert.equal(found.id, 'B1634')
  // The words name each path as touchesOf reads it, never a second reading.
  assert.deepEqual([found.mine, found.theirs], ['worker-board/server.mjs', 'worker-board server.mjs'])
})

test('B1665: the same file, a folder and a repository alone overlap in both spellings, both ways round, in every repository', () => {
  for (const repo of ['worker-board', 'lava-tactics', 'my-repo']) {
    const pairs = [
      [`${repo} src/x.mjs`, `${repo}/src/x.mjs`],
      [`${repo}: src/x.mjs`, `${repo}/src/x.mjs`],
      [`${repo} src`, `${repo}/src/x.mjs`],
      [`${repo}/src`, `${repo} src/x.mjs`],
      [`${repo}/src/`, `${repo}/src/x.mjs`],
      [repo, `${repo} src/x.mjs`],
      [repo, `${repo}/src/x.mjs`],
      [`${repo}/`, `${repo} src/x.mjs`],
      [repo, repo],
      [`${repo} src/a.mjs, ${repo}/src/b.mjs`, `${repo} src/b.mjs`],
      [`${repo} src/a.mjs, ${repo}/src/b.mjs`, `${repo}/src/b.mjs`],
      ['src/x.mjs', `${repo} src/x.mjs`],
      ['src/x.mjs', `${repo}/src/x.mjs`],
    ]
    for (const [a, b] of pairs) assert.equal(both(a, b), true, `"${a}" / "${b}"`)
  }
})

test('B1665: no overlap between two repositories, two files, a repository alone and a path without one, two pictures folders, or a number', () => {
  const pairs = [
    ['worker-board src/x.mjs', 'lava-tactics/src/x.mjs'],
    ['worker-board/src/x.mjs', 'lava-tactics/src/x.mjs'],
    ['worker-board/src/x.mjs', 'lava-tactics src/x.mjs'],
    ['worker-board src/x.mjs', 'worker-board/src/xy.mjs'],
    ['worker-board/src/x.mjs', 'worker-board src/xy.mjs'],
    ['src/x.mjs', 'src/xy.mjs'],
    ['worker-board', 'src/x.mjs'],
    ['my-repo', 'docs/a.md'],
    ['worker-board', 'lava-tactics src/x.mjs'],
    ['worker-board', 'lava-tactics/src/x.mjs'],
    ['art-inbox/B1588', 'art-inbox/B1589'],
    ['art-inbox B1588', 'art-inbox/B1589'],
    ['About 2.5 h', 'About 2.5 h'],
    ['worker-board src/x.mjs (about 2.5 h), About 2.5 h', 'About 2.5 h'],
  ]
  for (const [a, b] of pairs) assert.equal(both(a, b), false, `"${a}" / "${b}"`)
  assert.deepEqual(touchesOf(step('B1', 'refined', 'About 2.5 h')), [])
})

test('B1665: a hyphened folder that is no repository still overlaps as before', () => {
  assert.equal(both('my-game my-folder/x.ts', 'my-folder/x.ts'), true)
  assert.equal(both('my-folder/x.ts', 'my-folder/x.ts'), true)
})

test('B1665: the hand-out holds B1659 while B1634 is under way, given, in line or put down, in either spelling; once B1634 is done it goes', () => {
  const putDown = { 'Put down': putDownLine('Worker 1', NOW - 60_000), Checkpoint: `abc1234 · go on · ${stamp(NOW - 120_000)}`, 'Blocked by': 'B1440' }
  for (const [mine, theirs] of [[B1659, B1634], [B1634, B1659]]) {
    for (const [state, more] of [['in progress', {}], ['taken', {}], ['waiting on you', {}], ['queued', {}], ['in line', {}], ['refined', putDown]]) {
      const items = mapOf([step('B1659', 'refined', mine), step('B1634', state, theirs, more), step('B1440', 'done', 'other/thing.mjs')])
      const { ready, held } = readyList(items, { now: NOW })
      assert.equal(ready.some(one => one.id === 'B1659'), false, `${state}: handed out`)
      assert.equal(held.find(one => one.id === 'B1659')?.overlap, 'B1634', state)
    }
    const done = mapOf([step('B1659', 'refined', mine), step('B1634', 'done', theirs)])
    assert.equal(readyList(done, { now: NOW }).ready.some(one => one.id === 'B1659'), true, 'not handed out once B1634 is done')
  }
  // The give's refusal names B1634 and both paths, each as its own line wrote it.
  const items = mapOf([step('B1659', 'refined', B1659), step('B1634', 'in progress', B1634)])
  const why = GUARD_WHY[GIVE_GUARD](items.get('B1659'), { store: { items } })
  assert.match(why, /^B1634 is in progress and works in worker-board server\.mjs, which overlaps worker-board\/server\.mjs of this step$/)
})
