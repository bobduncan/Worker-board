// B1634: a board has a partner when its settings name one (`advisor`), whether or not that chat is in the app's list now. Until
// then one refresh with the partner's chat missing (archived for a restart, renamed, its app file unreadable) read as "a board with
// no partner", and every step in review whose own check had passed closed without the result check it owed. A board whose settings
// name none ("advisor": "") still closes a step by its own check. Through the state build and the board's refresh; made-up names.

import assert from 'node:assert/strict'
import test from 'node:test'

import { answer } from '../fixtures/lines.mjs'
import { namesPartner, parseConfig } from '../src/config.mjs'
import { memoryStore } from '../src/store.mjs'
import { REPAIR_RULES } from '../src/supervisor/rules/repair.mjs'
import { buildView } from '../src/supervisor/view.mjs'
import { workApi } from '../src/work/api.mjs'
import { deliverWork } from '../src/work/deliver.mjs'
import { valueOf } from '../src/work/item.mjs'
import { stamp } from '../src/work/migrate.mjs'
import { UNASKED_WHY, UNCHECKED_MS, reviewWaitOf } from '../src/work/resultCheck.mjs'
import { storeKeeper } from '../src/work/read.mjs'
import { share } from '../src/work/store.mjs'
import { NOW, fileCheck, fresh, item, items, openQa, remove, reported } from './qaKit.mjs'
import { buildState } from './withStore.mjs'

share.ms = 0

const MIN = 60_000
const LATER = NOW + 10 * MIN
const PROJECT = 'C:\\garden'
const settings = advisor => ({ ...parseConfig(JSON.stringify(advisor === undefined ? {} : { advisor }), {}), project: PROJECT })
const NAMED = settings('Partner')
const NONE = settings('')
const FAILS = { evidence: 'pictures/lamp.png', score: '60 of 75', points: ['fail: a lamp at every bench', 'pass: warm yellow light, never white'] }
const ALL = ['Keeper', 'Lamplighter', 'Checker', 'Partner']

const app = (name, more = {}) => JSON.stringify({
  title: `Garden - ${name}`, sessionId: `local_${name}`, cliSessionId: `cli-${name}`, cwd: PROJECT, isArchived: false,
  createdAt: name.length, lastActivityAt: LATER - 5 * MIN, lastAssistantUuid: 'u-1', ...more,
})
/** The app's files of one refresh: the partner's chat there, or missing in one of the ways it went missing. */
const APPS = {
  here: ALL.map(name => app(name)),
  archived: ALL.map(name => app(name, name === 'Partner' ? { isArchived: true } : {})),
  renamed: ALL.map(name => app(name, name === 'Partner' ? { title: 'Garden - Old partner' } : {})),
  unreadable: ALL.map(name => (name === 'Partner' ? app(name).slice(0, 20) : app(name))),
}
const MISSING = ['archived', 'renamed', 'unreadable']

async function stateOf(store, { apps = APPS.here, config = NAMED, now = LATER } = {}) {
  const state = buildState({
    listText: '{"prefix":"Garden - ","main":"Keeper"}', appChatTexts: apps,
    tails: Object.fromEntries(ALL.map(name => [`cli-${name}`, { text: answer(LATER - 20 * MIN, 'Done for now.'), isCut: false, modifiedAt: LATER - 20 * MIN }])),
    planLineTexts: {}, adviceText: null, folders: null, askTexts: [], pictureLists: {}, work: await storeKeeper({ dir: store.dir })(),
  }, { lines: [], outbox: [], runs: [], board: null, seen: null, now, config })
  assert.notEqual(state.reconciled, null, 'the store is read and reconciled')
  return state
}

/** What the server tells its work API on a board with these settings, whatever the list shows (the running board's test reads its own). */
const BY_SETTINGS = namesPartner(NAMED)
/** What it told it until B1634 while the partner's chat was missing: whether the chat is in the list. */
const BY_LIST = false

const asServer = (store, body, hasPartner) => workApi(body, { ...store.ctx, now: LATER, as: 'server', hasPartner })

/**
 * The board makes the moves a state's plan names, through the work API as the server. `hasPartner` is what the API is told: each
 * test says it, so none gets the new rule unasked. The ids moved.
 */
async function deliver(store, state, hasPartner) {
  let n = 0
  const done = await deliverWork({
    state, dir: store.dir, outbox: memoryStore(), now: LATER, maxChars: 2000, newId: () => `m${++n}`, keep: { messageMs: 600_000, answerMs: 48 * 60 * MIN },
    apply: body => asServer(store, body, hasPartner),
  })
  return done.moved
}

/** One refresh of the board: its state is built, and the moves its plan names are made. */
async function refresh(store, { hasPartner, ...more }) {
  const state = await stateOf(store, more)
  return { state, moved: await deliver(store, state, hasPartner), plans: state.reconciled.moves.map(one => `${one.id} ${one.to}`) }
}
const unchecked = (state, all, { now = LATER, outbox = [] } = {}) => REPAIR_RULES.find(rule => rule.id === 'unchecked')
  .check(buildView({ state, items: all, outbox, now, limits: {}, pause: null }), { seen: new Map(), observed: [] })
const stepState = async (store, id) => valueOf(await item(store.dir, id), 'State')

/** The store's items as they would stand with the step's check task never made. */
async function withoutTask(store, id) {
  const all = new Map(await items(store.dir))
  all.delete(valueOf(await openQa(store.dir, id), 'Id'))
  return all
}

async function withStore(work, config = NAMED) {
  const store = await fresh({ hasPartner: namesPartner(config) })
  try {
    await work(store)
  } finally {
    await remove(store.dir)
  }
}

test('the rule: the settings name a partner unless their name is empty; left out it is "Advisor"', () => {
  assert.deepEqual([undefined, 'Coach', '', '   '].map(settings).map(one => [one.advisor, namesPartner(one)]),
    [['Advisor', true], ['Coach', true], ['', false], ['', false]])
  // Settings with no such key are as left out; only an empty name is none.
  assert.deepEqual([namesPartner({}), namesPartner({ advisor: ' ' })], [true, false])
})

for (const way of MISSING) {
  test(`the real case: the partner's chat ${way} at one refresh, back at the next: a step that owes its result check stays in review`, () => withStore(async store => {
    const { id } = await reported(store)
    // The work API is told what it was told until B1634, so only the plan keeps the step in review here.
    const gone = await refresh(store, { apps: APPS[way], hasPartner: BY_LIST })
    assert.equal(gone.state.advisor, null, 'the chat is missing')
    assert.deepEqual([gone.plans, gone.moved, await stepState(store, id)], [[], [], 'review'])
    const back = await refresh(store, { hasPartner: BY_SETTINGS })
    assert.equal(back.state.advisor.name, 'Partner')
    assert.deepEqual([back.plans, back.moved, await stepState(store, id)], [[], [], 'review'])
  }))
}

test('the same for a step whose last result check failed and whose fix is not done', () => withStore(async store => {
  const { id } = await reported(store)
  const filed = await fileCheck(store, id, FAILS)
  assert.equal(filed.ok, true, filed.why)
  assert.equal(typeof filed.result.fix, 'string')
  for (const way of [...MISSING, 'here']) {
    const { plans } = await refresh(store, { apps: APPS[way], hasPartner: BY_LIST })
    assert.deepEqual([plans.filter(one => one.startsWith(`${id} `)), await stepState(store, id)], [[], 'review'], way)
  }
}))

const failedCheck = async store => {
  const { id } = await reported(store)
  const filed = await fileCheck(store, id, FAILS)
  assert.equal(filed.ok, true, filed.why)
  return id
}
for (const [what, make] of [['owes its first check', async store => (await reported(store)).id], ['failed its check, with its fix open', failedCheck]]) {
  test(`the work API's own move to done, for a step that ${what}: refused while the chat is missing, by a call and by a stale plan`, () => withStore(async store => {
    const id = await make(store)
    const state = await stateOf(store, { apps: APPS.archived })
    const stale = { ...state, reconciled: { ...state.reconciled, moves: [{ id, to: 'done' }] } }
    const refused = await asServer(store, { action: 'advance', id, to: 'done' }, BY_SETTINGS)
    assert.deepEqual([refused.ok, await stepState(store, id)], [false, 'review'])
    assert.deepEqual([(await deliver(store, stale, BY_SETTINGS)).includes(id), await stepState(store, id)], [false, 'review'])
    // Told what it was told until B1634, the same plan closes it: the refusal is the rule's own.
    assert.deepEqual([(await deliver(store, stale, BY_LIST)).includes(id), await stepState(store, id)], [true, 'done'])
  }))
}

test('the board\'s own check run again on a step whose check failed, with its fix open: it stays in review while the chat is missing', () => withStore(async store => {
  const id = await failedCheck(store)
  const check = async hasPartner => {
    const again = await store.person({ action: 'recheck', id })
    assert.equal(again.ok, true, again.why)
    const done = await asServer(store, { action: 'check', id, passed: true, lines: ['work in garden', 'branch gone', 'result named'] }, hasPartner)
    assert.equal(done.ok, true, done.why)
    return [done.result.qa, await stepState(store, id)]
  }
  assert.deepEqual(await check(BY_SETTINGS), [undefined, 'review'])
  assert.deepEqual(await check(BY_LIST), [undefined, 'done'], 'what it was told until B1634 closes it')
}))

test('a missed check task is made by the repair while the chat is missing too', () => withStore(async store => {
  const { id } = await reported(store)
  const all = await withoutTask(store, id)
  for (const way of [...MISSING, 'here']) {
    assert.deepEqual(unchecked(await stateOf(store, { apps: APPS[way] }), all).map(one => one.fix), [{ do: 'qa', id }], way)
  }
}))

test('the one word to the partner ("unasked") is not made while its chat is missing, and goes once when it is back', () => withStore(async store => {
  // A task made because its checker filed no ask point, whose check again waits for the person with none filed or named.
  const { id } = await reported(store)
  const all = new Map(await items(store.dir))
  const step = all.get(id)
  step.sections.set('History', [...step.sections.get('History'), `- ${stamp(LATER)} Checker: result check waits for you: 1 of 2 points pass; 1 for you to judge`])
  step.sections.set('Checked', ['Evidence: none', '- pass: a lamp at every bench', '- ask: warm yellow light, never white'])
  const qa = all.get(valueOf(await openQa(store.dir, id), 'Id'))
  qa.head.set('State', 'done')
  qa.sections.set('Context', [`  Why: ${UNASKED_WHY}`])
  qa.sections.set('History', [...(qa.sections.get('History') ?? []), `- ${stamp(LATER)} Checker: review → done`])
  const now = LATER + UNCHECKED_MS + MIN
  assert.equal(reviewWaitOf(step, all, null, now).kind, 'unasked')
  for (const way of MISSING) assert.deepEqual(unchecked(await stateOf(store, { apps: APPS[way], now }), all, { now }), [], way)
  const here = await stateOf(store, { now })
  const [word, ...more] = unchecked(here, all, { now })
  assert.deepEqual([more, word.fix.do, word.fix.chat, word.fix.id], [[], 'wake', 'Partner', id])
  assert.deepEqual(unchecked(here, all, { now, outbox: [{ syncKey: word.key, about: id, at: now, state: 'taken' }] }), [])
}))

test('a board whose settings name no partner closes a step by its own check, with no check task', () => withStore(async store => {
  const { id, git } = await reported(store)
  assert.deepEqual([git.result.qa, await openQa(store.dir, id), await stepState(store, id)], [undefined, null, 'done'])
}, NONE))

test('a board whose settings name no partner: its refresh closes a step in review, and the repair makes no task, also with a chat titled "Advisor"', () => withStore(async store => {
  // Reported while the settings still named one.
  const { id } = await reported(store)
  const all = await withoutTask(store, id)
  const apps = [...APPS.here, app('Advisor')]
  assert.deepEqual(unchecked(await stateOf(store, { apps, config: NONE }), all), [])
  const { state, plans, moved } = await refresh(store, { apps, config: NONE, hasPartner: namesPartner(NONE) })
  assert.equal(state.advisor, null)
  assert.ok(plans.includes(`${id} done`) && moved.includes(id), plans.join(', '))
  assert.equal(await stepState(store, id), 'done')
}))

test('settings that name no partner: no chat is one, not even one titled with the prefix alone', () => withStore(async store => {
  for (const title of ['Garden - ', 'Garden -  ']) {
    const state = await stateOf(store, { apps: [...APPS.here, app('Bare', { title })], config: NONE })
    assert.deepEqual([state.advisor, state.hasPartner], [null, false])
  }
}, NONE))
