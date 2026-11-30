// B1595: the landing tests' world (test/landWorld.mjs) waits for a made-up board by keeping the board's first answer. On
// 2026-11-30 a go-live's landScriptFull had three cases "did not start" well inside the 2-minute wait: the wait loop got an
// answer, threw it away, and the assert asked once more; on a busy PC that second ask missed. No real landing runs here.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

import { firstAnswer, ROOT } from './landWorld.mjs'

test('the wait keeps the first answer: a board that answers once and then misses one ask still counts as started', async () => {
  const answers = [null, null, { commit: 'abc1234', since: 1 }, null, null]
  let asked = 0
  const got = await firstAnswer(async () => answers[asked++], { ms: 5_000, pauseMs: 1 })
  assert.deepEqual(got, { commit: 'abc1234', since: 1 })
  assert.equal(asked, 3, 'nothing is asked after the first answer')
})

test('the wait gives null when the board ended or the time ran out, without asking on', async () => {
  let asked = 0
  assert.equal(await firstAnswer(async () => { asked += 1; return null }, { alive: () => asked < 2, ms: 5_000, pauseMs: 1 }), null)
  assert.equal(asked, 2)
  assert.equal(await firstAnswer(async () => null, { ms: 0, pauseMs: 1 }), null)
})

test('world.board asserts on the wait\'s answer, never on a second ask of the board', () => {
  const text = readFileSync(`${ROOT}/test/landWorld.mjs`, 'utf8')
  const board = text.slice(text.indexOf('world.board = async'), text.indexOf('world.boards = async'))
  assert.match(board, /const state = await firstAnswer\(/)
  assert.match(board, /assert\.notEqual\(state, null,/)
  assert.doesNotMatch(board, /assert\.[a-zA-Z]+\(await boardState/, 'a second ask after the wait can miss on a busy PC')
})
