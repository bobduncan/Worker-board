// B1670, remark 1 and 2: the words for "no partner to take this", in every place that says them. The settings name a partner whose chat
// is only missing from the app's list (`hasPartner` true, B1634) or they name none; the words follow the settings, never the chat's
// card. Made-up data only.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

import { focusMove, startEvaluation } from '../src/focus.mjs'
import { GOAL_DONE_WAITS, PARTNER_GONE, PARTNER_NONE, partnerWhy } from '../src/partnerWhy.mjs'
import { planMove } from '../src/planMoves.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const source = async path => readFile(join(ROOT, path), 'utf8')

test('the two texts, chosen by what the settings say; unknown keeps today\'s words', () => {
  assert.equal(PARTNER_GONE, 'Your partner\'s chat is not in the app\'s list now.')
  assert.equal(PARTNER_NONE, 'No partner chat is on the board: the setting advisor names none.')
  assert.equal(partnerWhy(true), PARTNER_GONE)
  assert.equal(partnerWhy(false), PARTNER_NONE)
  for (const unknown of [undefined, null, 'yes', 1]) assert.equal(partnerWhy(unknown), PARTNER_NONE, String(unknown))
})

test('the page keeps a copy of the choice, and it says the same as the module', async () => {
  const page = await source('public/board.js')
  const at = page.indexOf('function noPartnerWhy(state) {')
  assert.ok(at > 0, 'the page has noPartnerWhy')
  const made = {}
  vm.runInNewContext(`${page.slice(at, page.indexOf('\n}\n', at) + 2)}\nthis.noPartnerWhy = noPartnerWhy`, made)
  for (const state of [{ hasPartner: true }, { hasPartner: false }, {}, null, undefined, { hasPartner: 'true' }]) assert.equal(made.noPartnerWhy(state), partnerWhy(state?.hasPartner), JSON.stringify(state))
})

test('remark 2: a refused tick says what a board without a partner does', () => {
  assert.match(GOAL_DONE_WAITS, /^Not marked done: your partner re-checks a goal first, and its chat is not in the app's list now\. Mark it done again once the chat is back\./)
  assert.match(GOAL_DONE_WAITS, /"advisor": ""/)
  assert.match(GOAL_DONE_WAITS, /restart the board/)
})

test('the Focus moves, the evaluation and the Vision moves refuse in the words of the settings', async () => {
  const map = { canWrite: true, partner: null }
  for (const [hasPartner, words] of [[true, PARTNER_GONE], [false, PARTNER_NONE], [undefined, PARTNER_NONE]]) {
    const ctx = { ...map, hasPartner }
    const focus = await focusMove({ command: 'focus', id: 'G1' }, ctx)
    assert.deepEqual([focus.ok, focus.status, focus.why], [false, 409, words], `focus ${hasPartner}`)
    const begun = await startEvaluation('G1', ctx)
    assert.deepEqual([begun.ok, begun.status, begun.why], [false, 409, words], `evaluation ${hasPartner}`)
    const plan = planMove({ command: 'plan-change', id: 'P1', text: 'x' }, ctx)
    assert.deepEqual([plan.ok, plan.status, plan.why], [false, 409, words], `plan ${hasPartner}`)
  }
  const tick = await focusMove({ command: 'goal-done', id: 'G1' }, { ...map, hasPartner: true })
  assert.deepEqual([tick.ok, tick.status, tick.why], [false, 409, GOAL_DONE_WAITS])
})

test('every other place takes the words from partnerWhy, with no copy of the old ones', async () => {
  const OLD = 'the setting advisor names none'
  const owners = { 'src/partnerWhy.mjs': 1, 'public/board.js': 1 }
  for (const path of ['server.mjs', 'src/focus.mjs', 'src/planMoves.mjs', 'public/board.js', 'src/partnerWhy.mjs']) {
    const text = await source(path)
    assert.equal(text.split(OLD).length - 1, owners[path] ?? 0, `${path}: the old words`)
  }
  const server = await source('server.mjs')
  assert.equal(server.split('partnerWhy(state.hasPartner)').length - 1, 3, 'rethink, the obsolete check and undo')
  assert.match(server, /return \{ ok: false, status: 409, why: partnerWhy\(state\.hasPartner\) \}\n    const pictures/)
  assert.equal((await source('src/focus.mjs')).split('partnerWhy(ctx.hasPartner)').length - 1, 2)
  assert.equal((await source('src/planMoves.mjs')).split('partnerWhy(ctx.hasPartner)').length - 1, 1)
  const page = await source('public/board.js')
  assert.match(page, /changeGoalSay\(noPartnerWhy\(board\), true\)/)
  assert.match(page, /whyNot: noPartnerWhy\(state\) \}/)
  assert.match(page, /\(state\.advisor \?\? null\) === null \? noPartnerWhy\(state\) : 'This board only shows\.'/)
  // The three callers hand the settings' answer on to the moves that refuse.
  assert.equal(server.split('hasPartner: state.hasPartner').length - 1, 3, 'planDecide, focusMove and startEvaluation get hasPartner')
})
