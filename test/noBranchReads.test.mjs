// B1833 remark 2 (chat 1, F143 review): one rule, one place. parked.mjs isNoBranch is the one read of "this step has no branch" ('', spaces,
// '-', none in any case, no Branch line); the go-live runner's stepBranch, the lane's step read (state.mjs), worktrees.mjs ownBranch and
// check.mjs ownBranchOf each call it. A table over the reads, and a source read that none of the four writes the words out again.
// Mutants: a read written out again without '-' (the go-live runner's case before the fix); one read not calling isNoBranch.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { lineReads } from '../src/goliveRunner.mjs'
import { loopRecord } from '../src/loops.mjs'
import { ownBranchOf } from '../src/work/check.mjs'
import { ownBranch } from '../src/work/worktrees.mjs'

const ROWS = [
  ['empty', '', null],
  ['spaces', '  ', null],
  ['a dash', '-', null],
  ['none', 'none', null],
  ['None', 'None', null],
  ['no Branch line', undefined, null],
  ['a real name', ' b12-the-strip ', 'b12-the-strip'],
]

const stepBranchOf = async value => {
  const head = new Map([['Id', 'B12']])
  if (value !== undefined) head.set('Branch', value)
  return lineReads({ readItem: async () => ({ item: { head } }), loops: loopRecord({ now: () => 1 }) }).stepBranch('B12')
}

for (const [name, value, want] of ROWS) {
  test(`B1833: the no-branch read, ${name}: the go-live runner's stepBranch, worktrees ownBranch and check ownBranchOf agree`, async () => {
    assert.equal(await stepBranchOf(value), want, 'goliveRunner stepBranch')
    assert.equal(ownBranch(value), want, 'worktrees ownBranch')
    assert.equal(ownBranchOf(value, []), want, 'check ownBranchOf')
  })
}

test('B1833: check.mjs keeps its own condition: a branch equal to a repository\'s base is no own branch', () => {
  assert.equal(ownBranchOf('main', [{ base: 'main' }]), null)
  assert.equal(ownBranchOf(' main ', [{ base: 'main' }]), null)
  assert.equal(ownBranchOf('b12-the-strip', [{ base: 'main' }]), 'b12-the-strip')
})

test('B1833: none of the four reads writes the no-branch words out again; each calls isNoBranch', () => {
  for (const file of ['../src/goliveRunner.mjs', '../src/state.mjs', '../src/work/worktrees.mjs', '../src/work/check.mjs']) {
    const text = readFileSync(fileURLToPath(new URL(file, import.meta.url)), 'utf8')
    assert.match(text, /import \{ isNoBranch \} from '[./]+(?:work\/)?parked\.mjs'/, `${file} imports isNoBranch`)
    assert.match(text, /isNoBranch\(/, `${file} calls isNoBranch`)
    assert.doesNotMatch(text, /toLowerCase\(\) [!=]== 'none'/, `${file} writes the 'none' read out again`)
  }
})
