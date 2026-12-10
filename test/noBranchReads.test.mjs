// B1833 remark 2 (chat 1, F143 review) and chat 1's review of B1833: one rule, one place. src/work/noBranch.mjs isNoBranch is the one
// read of "this step has no branch" (null, undefined, '', spaces, '-', none in any case; any other value by its text, so branch 7 is a
// branch); parked.mjs re-exports it. Every reader of a step's Branch calls it (READERS below: ten sources, the server's included), and a
// source read checks that none writes the words out again. Behaviour: the go-live runner, worktrees and check agree; the branch key,
// the resume's held branch and the lane's held step in the state go by it.
// Mutants: a read written out again (no dash, a number as none); one reader not calling isNoBranch.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { answer, typed } from '../fixtures/lines.mjs'
import { branchKey } from '../src/branchKey.mjs'
import { parseConfig } from '../src/config.mjs'
import { lineReads } from '../src/goliveRunner.mjs'
import { loopRecord } from '../src/loops.mjs'
import { buildState } from '../src/state.mjs'
import { ownBranchOf } from '../src/work/check.mjs'
import { isNoBranch } from '../src/work/noBranch.mjs'
import { parseItem } from '../src/work/item.mjs'
import { stamp } from '../src/work/migrate.mjs'
import { holdersOf } from '../src/work/pause.mjs'
import { storeFromText } from '../src/work/read.mjs'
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

// Chat 1's review of B1833, 2: every reader of a step's Branch, the server's put-down push read and the branch key included.
const READERS = ['../src/goliveRunner.mjs', '../src/state.mjs', '../src/work/worktrees.mjs', '../src/work/check.mjs', '../src/branchKey.mjs', '../server.mjs', '../src/work/pause.mjs', '../src/carry/save.mjs', '../src/work/api.mjs', '../src/carry/guards.mjs']
test('B1833: no reader of a step\'s Branch writes the no-branch words out again; each calls isNoBranch', () => {
  for (const file of READERS) {
    const text = readFileSync(fileURLToPath(new URL(file, import.meta.url)), 'utf8')
    assert.match(text, /import \{ [^}]*\bisNoBranch\b[^}]* \} from '[./]+(?:src\/)?(?:work\/)?(?:parked|noBranch)\.mjs'/, `${file} imports isNoBranch`)
    assert.match(text, /isNoBranch\(/, `${file} calls isNoBranch`)
    // A branch compared with 'none' (any case): the read written out again. A commit's 'none' (api.mjs) is no branch read.
    assert.doesNotMatch(text, /branch\w*(?:\.trim\(\))?(?:\.toLowerCase\(\))? [!=]== 'none'/i, `${file} writes the 'none' read out again`)
    assert.doesNotMatch(text, /\[''?, '-', 'none'\]/, `${file} writes the no-branch list out again`)
    assert.doesNotMatch(text, /own !== '-'/, `${file} writes the dash out again`)
  }
})

// Chat 1's review of B1833 (the branch 7 regression): a value that is no text is a branch by its text; only null and undefined are none.
test('B1833: isNoBranch takes a number as its text (7 is a branch); only null and undefined are no branch for a value that is no text', () => {
  assert.equal(isNoBranch(7), false)
  assert.equal(isNoBranch(0), false)
  assert.equal(isNoBranch(null), true)
  assert.equal(isNoBranch(undefined), true)
  assert.equal(branchKey(7), '7')
  assert.equal(ownBranchOf(7, [{ base: 'main' }]), '7')
  assert.equal(ownBranch(7), '7')
})

test('B1833: the branch key and the resume\'s held branch go by the same rule (None, a dash, spaces)', () => {
  for (const none of ['', ' ', '-', ' - ', 'none', 'None', ' NONE ', null, undefined]) assert.equal(branchKey(none), null, JSON.stringify(none))
  assert.equal(branchKey(' B12-The-Strip '), 'b12-the-strip')
  const item = branch => parseItem(['Id: B12', 'Kind: step', 'Title: The strip', 'State: in progress', 'Owner: Worker 2', ...(branch === undefined ? [] : [`Branch: ${branch}`])].join('\n'))
  for (const none of ['-', 'none', 'None', undefined]) assert.equal(holdersOf(new Map([['B12', item(none)]]))[0].branch, null, `holdersOf, ${none}`)
  assert.equal(holdersOf(new Map([['B12', item(' b12-the-strip ')]]))[0].branch, 'b12-the-strip')
})

// Chat 1's review of B1833, 3: the lane's step read in state.mjs, through the whole state. A worker whose turn has ended holds its
// step in progress: the lane's words name its branch, or (no branch) the step. A Branch '-' or None is no branch.
const NOW = new Date(2026, 11, 10, 12, 0).getTime()
const app = name => JSON.stringify({ title: `Studio · ${name}`, sessionId: `local_${name}`, cliSessionId: `cli-${name}`, cwd: 'C:\\game', isArchived: false, createdAt: name.length, lastActivityAt: NOW - 300_000, lastAssistantUuid: 'u-1' })
const between = branch => {
  const work = storeFromText('## Work\n', { now: NOW - 3_600_000 })
  work.items.set('B12', parseItem(['Id: B12', 'Kind: step', 'Title: The strip', 'State: in progress', 'Owner: Digger', `Since: ${stamp(NOW - 600_000)}`, `Branch: ${branch}`].join('\n')))
  const tail = { text: [typed(NOW - 30 * 60_000, 'Lay the strip'), answer(NOW - 20 * 60_000, 'Still laying it.')].join('\n'), isCut: false, modifiedAt: NOW - 20 * 60_000 }
  const raw = { listText: '{"prefix":"Studio · ","main":"Lead"}', appChatTexts: ['Lead', 'Digger'].map(app), tails: { 'cli-Digger': tail }, planLineTexts: {}, work, adviceText: null, folders: null, askTexts: [], pictureLists: {} }
  const state = buildState(raw, { lines: [], outbox: [], runs: [], board: null, seen: null, now: NOW, config: { ...parseConfig('{}', {}), project: 'C:\\game' } })
  return state.chats.find(chat => chat.name === 'Digger')?.between ?? null
}
test('B1833: a lane\'s held step with Branch \'-\' (or None) reads as no branch in the state; a real name stays', () => {
  for (const none of ['-', 'None', 'none']) assert.equal(between(none), 'Its turn has ended; its step B12 is in progress.', `Branch ${none}`)
  assert.equal(between('b12-the-strip'), 'Its turn has ended; its branch b12-the-strip is still open.')
})
