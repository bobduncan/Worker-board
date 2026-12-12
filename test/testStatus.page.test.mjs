// B1643: the worker rows on the page with a test status (the person's pick B: "an additional green status like running tests, or
// waiting for test spot"). The pill, its colour, the simple row and the busy numbers show it; the row's card, bar, time and window keep
// the lane's own status. The page is driven through the DOM harness (test/README-page-tests.md): text and classes only. Made-up names.
import assert from 'node:assert/strict'
import test from 'node:test'

import { STATUSES, countsOf } from '../src/chatStatus.mjs'
import { openPage } from './pageHarness.mjs'
import { MIN, NOW, asSent, build } from './partnerState.mjs'

const SEC = 1000
const baseState = asSent(build([], undefined, undefined))
const template = baseState.chats.find(chat => chat.name === 'Digger')
const held = id => ({ id, title: `Dig bed ${id}`, size: 60, eta: { at: NOW + 40 * MIN, saidAt: NOW - 20 * MIN, from: 'own' } })
const worker = (name, more = {}) => ({
  ...structuredClone(template), name, state: 'working', isRunning: true, asleep: false, suspended: null, status: STATUSES.WORKING, why: null, since: NOW - 30 * MIN,
  reportAt: NOW - 2 * SEC, age: 2 * SEC, task: null, eta: null, queue: [], flags: [], held: held(`B${name.length}0`), ...more,
})
const runningTests = (more = {}) => ({ status: STATUSES.RUNNING_TESTS, why: null, since: NOW - 4 * MIN, place: null, isGoLive: false, ...more })
const testWait = (place, more = {}) => ({ status: STATUSES.TEST_WAIT, why: null, since: NOW - 9 * MIN, place, isGoLive: false, ...more })
const stateOf = chats => ({ ...baseState, chats, counts: countsOf(chats) })
const laneNamed = (page, name) => page.all('#lanes [data-lane]').find(one => one.dataset.lane === name)
const pillOf = (page, name) => laneNamed(page, name).querySelector('.pill')
const rowOf = (page, name) => page.all('#simple-workers .simple-worker').find(row => row.querySelector('.simple-name')?.textContent === name)

const CHATS = [
  worker('Runner', { testStatus: runningTests() }),
  worker('First', { status: STATUSES.WORKING, why: 'background', testStatus: testWait(1) }),
  worker('Second', { testStatus: testWait(2) }),
  worker('Goer', { testStatus: runningTests({ since: NOW - 12 * MIN, why: 'for its go-live', isGoLive: true }) }),
  worker('Plain'),
  worker('Idle', { state: 'free', status: STATUSES.FREE, held: null }),
]

test('the pills: "Running tests · 4 min", "Waiting for a test slot · 1st" and "· 2nd", in Working\'s green; the others as today', async () => {
  const page = await openPage({ state: stateOf(CHATS), now: NOW })
  try {
    assert.equal(pillOf(page, 'Runner').textContent, 'Running tests · 4 min')
    assert.equal(pillOf(page, 'First').textContent, 'Waiting for a test slot · 1st')
    assert.equal(pillOf(page, 'Second').textContent, 'Waiting for a test slot · 2nd')
    assert.equal(pillOf(page, 'Goer').textContent, 'Running tests · 12 min')
    assert.equal(pillOf(page, 'Plain').textContent, 'Working')
    assert.ok(pillOf(page, 'Runner').classList.contains('is-tests'))
    assert.ok(pillOf(page, 'Second').classList.contains('is-testwait'))
    assert.equal(pillOf(page, 'Runner').dataset.status, STATUSES.RUNNING_TESTS)
    for (const name of ['Runner', 'First', 'Second', 'Goer']) assert.ok(!pillOf(page, name).classList.contains('is-late'), `${name}: never the attention colour`)
    // the row's own card keeps the lane's own status (its bar, time, window and clicks go by it)
    for (const name of ['Runner', 'First', 'Second', 'Goer', 'Plain']) assert.ok(laneNamed(page, name).classList.contains('is-working'), `${name}: the card is a Working one`)
    // its words beside it: the go-live's, never "background"
    assert.equal(laneNamed(page, 'Goer').querySelector('.status-why')?.textContent, 'for its go-live')
    assert.equal(laneNamed(page, 'First').querySelector('.status-why'), null, 'no "background" beside a test status')
  } finally { await page.close() }
})

test('the page counts the minutes itself', async () => {
  const page = await openPage({ state: stateOf(CHATS), now: NOW })
  try {
    await page.advance(3 * MIN)
    await page.reread()
    assert.equal(pillOf(page, 'Runner').textContent, 'Running tests · 7 min', 'from the run\'s start, by the page\'s clock')
  } finally { await page.close() }
})

test('the head counts each test status only when there is one, and all of them are busy', async () => {
  const page = await openPage({ state: stateOf(CHATS), now: NOW })
  try {
    const head = page.all('#counts .count-pill').map(one => one.textContent.replace(/\s+/g, ' ').trim())
    assert.ok(head.some(text => /^2 ?running tests$/.test(text)), head.join(' | '))
    assert.ok(head.some(text => /^2 ?waiting for a test slot$/.test(text)), head.join(' | '))
    assert.match(page.text('#simple-workers'), /5 of 6 busy/)
    // The proof's mutant 9b: the simple view's chip counts the busy statuses as the head does, not Working alone.
    assert.ok(page.all('.simple-chip').some(one => /5 of 6 workers busy/.test(one.textContent)), page.all('.simple-chip').map(one => one.textContent).join(' | '))
  } finally { await page.close() }
  const none = await openPage({ state: stateOf([worker('Plain'), worker('Idle', { state: 'free', status: STATUSES.FREE, held: null })]), now: NOW })
  try {
    const head = none.all('#counts .count-pill').map(one => one.textContent.toLowerCase())
    assert.ok(!head.some(text => text.includes('running tests') || text.includes('test slot')), head.join(' | '))
    assert.match(none.text('#simple-workers'), /1 of 2 busy/)
    assert.ok(none.all('.simple-chip').some(one => /1 of 2 workers busy/.test(one.textContent)), none.all('.simple-chip').map(one => one.textContent).join(' | '))
  } finally { await none.close() }
})

test('the simple row: the test status in Working\'s green, its time stays; a paused wait on a chat says the test status with its words', async () => {
  const chats = [...CHATS, worker('Waiter', { state: 'suspended', status: STATUSES.PAUSED, why: 'waits for chat 1 (its go to land) since 14:40', suspended: { by: 'parked', kind: 'chat', on: ['chat 1'], since: NOW - 20 * MIN }, testStatus: runningTests({ why: 'for its go-live · waits for chat 1 (its go to land) since 14:40', isGoLive: true }) })]
  const page = await openPage({ state: stateOf(chats), now: NOW })
  try {
    const runner = rowOf(page, 'Runner')
    assert.ok(runner.classList.contains('is-tests'))
    assert.equal(runner.querySelector('.simple-test')?.textContent, 'Running tests · 4 min')
    assert.match(runner.querySelector('.simple-left').textContent, /40 min/, 'its time left stays')
    assert.equal(rowOf(page, 'Plain').querySelector('.simple-test'), null)
    assert.match(rowOf(page, 'Waiter').textContent, /Running tests · 4 min · for its go-live · waits for chat 1/)
    assert.equal(pillOf(page, 'Waiter').textContent, 'Running tests · 4 min')
  } finally { await page.close() }
})
