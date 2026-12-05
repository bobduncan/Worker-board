// B1700: a check that no worker may do, through the real state, the hand-over and the supervisor's loop with every repair and watch rule,
// each 3 minutes, with made-up chats and a made-up store on disk (a copy of the trial that played the same cases).
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { parseConfig } from '../src/config.mjs'
import { memoryStore } from '../src/store.mjs'
import { buildState } from '../src/state.mjs'
import { workApi } from '../src/work/api.mjs'
import { handoverPass } from '../src/work/handoverBoard.mjs'
import { valueOf } from '../src/work/item.mjs'
import { stamp } from '../src/work/migrate.mjs'
import { readStore, writeStore } from '../src/work/store.mjs'
import { syncRunner } from '../src/supervisor/loop.mjs'
import { REPAIR_RULES } from '../src/supervisor/rules/repair.mjs'
import { WATCH_RULES } from '../src/supervisor/rules/watch.mjs'

const SEC = 1000
const MIN = 60 * SEC
const T0 = new Date(2026, 9, 27, 10, 0).getTime()
const PROJECT = 'C:\\garden'
const item = (head, sections = {}) => ({ head: new Map(Object.entries(head)), sections: new Map(Object.entries(sections)), problem: null })
const took = (who, from) => [`- ${stamp(T0 - from * MIN)} server: refined → queued (given by the board to ${who})`, `- ${stamp(T0 - (from - 1) * MIN)} ${who}: queued → taken`, `- ${stamp(T0 - (from - 1) * MIN)} ${who}: taken → in progress`]

/** B1, built by each of `builders` in turn (the first made it, the others each a fix of it), in review; B2 its check. */
function chain(builders) {
  const items = new Map()
  const add = one => items.set(one.head.get('Id'), one)
  const [first, ...rest] = builders
  add(item({ Id: 'B1', Kind: 'step', Title: 'Light the lamps', State: 'review', Owner: first, Activity: 'Garden', Since: stamp(T0 - 30 * MIN) }, {
    Context: [`Reported by ${first} on ${stamp(T0 - 31 * MIN).replace(' ', ' at ')}: the lamps are lit`],
    'What we build': ['- a lamp at every bench'],
    History: [...took(first, 90), `- ${stamp(T0 - 31 * MIN)} ${first}: in progress → review`, `- ${stamp(T0 - 30 * MIN)} server: check passed: the branch is merged`],
  }))
  let of = 'B1'
  rest.forEach((who, index) => {
    const id = `B${10 + index}`
    add(item({ Id: id, Kind: 'step', Title: `Fix ${index}`, State: 'done', Owner: who, Activity: 'Garden', Since: stamp(T0 - 20 * MIN), 'Fix of': of }, { History: [...took(who, 60), `- ${stamp(T0 - 25 * MIN)} ${who}: in progress → review`, `- ${stamp(T0 - 20 * MIN)} server: review → done`] }))
    of = id
  })
  add(item({ Id: 'B2', Kind: 'step', Title: 'Quality Assurance: B1 Light the lamps', State: 'refined', Activity: 'Garden', Since: stamp(T0 - 29 * MIN), Checks: 'B1', 'Not by': first, Refined: 'ready' }, {
    'What we build': ['- Check B1 against its agreed points and its standard'], History: [`- ${stamp(T0 - 29 * MIN)} server: made for the result check of B1`],
  }))
  return items
}

const app = name => JSON.stringify({ title: `Garden · ${name}`, sessionId: `local_${name}`, cliSessionId: `cli-${name}`, cwd: PROJECT, isArchived: false, createdAt: name.length, lastActivityAt: T0 - 5 * MIN, lastAssistantUuid: 'u' })

async function garden({ items, workers, max }) {
  const dir = await mkdtemp(join(tmpdir(), 'nobody-'))
  await writeStore(dir, { items, activities: [{ name: 'Garden', isFocus: false, steps: [...items.keys()], notes: [], loose: [] }] }, undefined, { now: T0 - 60 * MIN })
  const config = { ...parseConfig(JSON.stringify({ handOutBeyondFocus: true, maxWorkers: max, advisor: 'Partner' }), {}), project: PROJECT }
  const g = { dir, config, workers: [...workers], now: T0, reports: new Map(), outbox: memoryStore(), notes: [], findings: [], kept: {}, memory: null, paused: null, noGive: false }
  const roles = name => (name === 'Lead' ? 'main' : name === 'Partner' ? 'advisor' : g.workers.includes(name) ? 'worker' : null)
  g.report = (name, state, since = g.now - MIN) => g.reports.set(name, { state, since, background: false, at: g.now, heardAt: g.now, session: `cli-${name}`, mod: '0.40.0' })
  g.build = async () => {
    for (const [name, one] of g.reports) g.reports.set(name, { ...one, at: g.now - 2 * SEC, heardAt: g.now - 2 * SEC })
    const work = { ok: true, dir, ...(await readStore(dir)) }
    if (g.paused !== null) work.pause = g.paused
    return buildState({
      listText: JSON.stringify({ prefix: 'Garden · ', main: 'Lead', advisor: 'Partner' }), appChatTexts: ['Lead', 'Partner', ...g.workers].map(app), tails: {}, planLineTexts: {}, adviceText: null, folders: null, askTexts: [], pictureLists: {}, work,
    }, { lines: [], outbox: g.outbox.outbox(), runs: [], board: { startedAt: T0 - 60 * MIN, offSince: null }, seen: { shown: { Lead: g.now }, other: {} }, reports: g.reports, now: g.now, config: g.config })
  }
  let n = 0
  g.call = body => workApi(body, { as: 'server', dir, now: g.now, prefix: 'Garden · ', roleOf: roles, hasPartner: true })
  g.runner = () => syncRunner({
    state: () => g.build(), items: async () => (await readStore(dir)).items, outbox: () => g.outbox.outbox(), refused: () => [],
    apply: async body => {
      if (body.action === 'note') g.notes.push({ minute: Math.round((g.now - T0) / MIN), to: body.to, text: [body.text].flat().join('\n') })
      return g.call(body)
    },
    wake: async one => (g.notes.push({ minute: Math.round((g.now - T0) / MIN), to: one.chat, text: `word: ${one.text}` }), { id: 'w' }),
    noted: { load: async () => g.kept, save: async value => { g.kept = JSON.parse(JSON.stringify(value)) } },
    memory: { load: async () => g.memory, save: async value => { g.memory = JSON.parse(JSON.stringify(value)) } },
    now: () => g.now,
  }, REPAIR_RULES, WATCH_RULES)
  g.run = g.runner()
  /** Plays `hours` with a look each 3 minutes (`each` before each look); the checks the hand-over gave, and the board's `nobody` at the last look. */
  g.play = async (hours, each = () => {}) => {
    const gives = new Set()
    for (let minute = 0; minute <= hours * 60; minute += 3) {
      await each(minute)
      const state = await g.build()
      if (!g.noGive) {
        await handoverPass({ state, dir, outbox: g.outbox, apply: g.call, config: g.config, installed: '0.40.0', now: g.now, newId: () => `m${(n += 1)}` })
        for (const one of (await readStore(dir)).items.values()) if (valueOf(one, 'State') === 'queued') gives.add(`${valueOf(one, 'Id')} to ${valueOf(one, 'Owner')}`)
      }
      g.nobody = state.reconciled?.nobody
      g.start = state.reconciled?.start ?? null
      const run = await g.run.run()
      g.findings.push(...(run.findings ?? []).filter(one => one.rule !== undefined))
      g.now += 3 * MIN
    }
    return [...gives]
  }
  g.told = () => g.notes.filter(one => one.to === 'main' && /no worker may do/.test(one.text))
  g.rules = name => g.findings.filter(one => one.rule === name)
  g.close = () => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  return g
}

const ALL = ['W1', 'W2', 'W3', 'W4', 'W5', 'W6']
/** A board restart after 1 h and a pause from 2 h to 5 h, for `play`'s `each`. */
const restartAndPause = g => minute => {
  if (minute === 60) g.run = g.runner()
  if (minute === 120) g.paused = { state: 'pausing', since: stamp(g.now) }
  if (minute === 300) g.paused = { state: 'running', since: stamp(g.now) }
}
const inGarden = async (setup, play) => {
  const g = await setup()
  try { return await play(g) } finally { await g.close() }
}

test('one worker at "Workers at most" 1 built the step: the main chat is told once, after 10 minutes, with the check, the name, the limit and the limit it needs', () => inGarden(
  async () => { const g = await garden({ items: chain(['W1']), workers: ['W1'], max: 1 }); g.report('W1', 'idle'); return g },
  async g => {
    assert.deepEqual(await g.play(24, restartAndPause(g)), [])
    const told = g.told()
    assert.equal(told.length, 1)
    assert.ok(told[0].minute >= 10 && told[0].minute <= 14, `told at ${told[0].minute} min`)
    assert.match(told[0].text, /no worker may do B2, the check of B1: W1 helped build it/)
    assert.match(told[0].text, /\(1\)/)
    assert.match(told[0].text, /set "Workers at most" to 2/)
    assert.deepEqual(g.nobody.map(one => [one.id, one.workers, one.limit, one.needed]), [['B2', ['W1'], 1, 2]])
  }))

test('six workers all built it and all work or sit idle at limit 6: one note, over 24 hours, through a board restart and a pause', async () => {
  for (const state of ['idle', 'busy']) {
    await inGarden(
      async () => { const g = await garden({ items: chain(ALL), workers: ALL, max: 6 }); for (const one of ALL) g.report(one, state); return g },
      async g => {
        await g.play(24, restartAndPause(g))
        assert.equal(g.told().length, 1, `${state}: ${JSON.stringify(g.told())}`)
        assert.match(g.told()[0].text, /W1, W2, W3, W4, W5, W6/)
        assert.match(g.told()[0].text, /to 7/)
      })
  }
})

test('nobody is told while the person pauses, and the 10 minutes start again after it', () => inGarden(
  async () => { const g = await garden({ items: chain(['W1']), workers: ['W1'], max: 1 }); g.report('W1', 'idle'); g.paused = { state: 'pausing', since: stamp(T0 - 5 * MIN) }; return g },
  async g => {
    await g.play(1)
    assert.deepEqual(g.told(), [])
    g.paused = { state: 'running', since: stamp(g.now) }
    await g.play(0.1)
    assert.deepEqual(g.told(), [], 'the first looks after the pause')
    await g.play(0.4)
    assert.equal(g.told().length, 1)
  }))

test('with a limit of 10 and ten builders the note names only the person\'s own check', () => {
  const ten = [...ALL, 'W7', 'W8', 'W9', 'W10']
  return inGarden(
    async () => { const g = await garden({ items: chain(ten), workers: ten, max: 10 }); for (const one of ten) g.report(one, 'busy'); return g },
    async g => {
      await g.play(1)
      assert.equal(g.told().length, 1)
      assert.doesNotMatch(g.told()[0].text, /to 11/)
      assert.match(g.told()[0].text, /check B1 themselves and mark it done/)
    })
})

test('every worker barred but a place free (below the limit): a worker is asked for as before and nobody is told', () => inGarden(
  async () => { const g = await garden({ items: chain(['W1', 'W2']), workers: ['W1', 'W2'], max: 3 }); for (const one of g.workers) g.report(one, 'idle'); return g },
  async g => {
    await g.play(2)
    assert.deepEqual(g.told(), [])
    assert.deepEqual(g.nobody, [])
    assert.deepEqual(g.start, { spawn: 1 })
  }))

test('five of six barred and the sixth busy for 4 hours: nobody is told; when it is free it gets the check', () => inGarden(
  async () => { const g = await garden({ items: chain(ALL.slice(0, 5)), workers: ALL, max: 6 }); for (const one of ALL) g.report(one, one === 'W6' ? 'busy' : 'idle'); return g },
  async g => {
    assert.deepEqual(await g.play(4), [])
    assert.deepEqual(g.told(), [])
    g.report('W6', 'idle', g.now)
    assert.deepEqual(await g.play(0), ['B2 to W6'])
  }))

test('the person raises the limit by one: a worker is asked for, gets the check, and no second note comes', () => inGarden(
  async () => { const g = await garden({ items: chain(['W1', 'W2']), workers: ['W1', 'W2'], max: 2 }); for (const one of g.workers) g.report(one, 'idle'); return g },
  async g => {
    await g.play(2)
    assert.equal(g.told().length, 1)
    g.config = { ...g.config, maxWorkers: 3 }
    await g.play(0)
    assert.deepEqual(g.start, { spawn: 1 })
    g.workers.push('W3')
    g.report('W3', 'idle', g.now)
    assert.deepEqual(await g.play(0), ['B2 to W3'])
    await g.play(2)
    assert.equal(g.told().length, 1)
  }))

test('the limit goes up but not enough (three work, all barred): one more note for the new limit', () => inGarden(
  async () => { const g = await garden({ items: chain(['W1', 'W2', 'W3']), workers: ['W1', 'W2', 'W3'], max: 1 }); for (const one of g.workers) g.report(one, 'busy'); return g },
  async g => {
    await g.play(1)
    assert.equal(g.told().length, 1)
    g.config = { ...g.config, maxWorkers: 2 }
    await g.play(1)
    assert.equal(g.told().length, 2)
    assert.match(g.told()[1].text, /\(2\)/)
  }))

test('three work at limit 2 (it was lowered), all barred, and one leaves: no second note', () => inGarden(
  async () => { const g = await garden({ items: chain(['W1', 'W2', 'W3']), workers: ['W1', 'W2', 'W3'], max: 2 }); for (const one of g.workers) g.report(one, 'busy'); return g },
  async g => {
    await g.play(2)
    assert.equal(g.told().length, 1)
    g.workers = ['W1', 'W2']
    g.reports.delete('W3')
    await g.play(2)
    assert.equal(g.told().length, 1)
  }))

test('a new chat with an old worker\'s name does not get the check (the rule goes by name)', () => inGarden(
  async () => { const g = await garden({ items: chain(['W1', 'W2']), workers: ['W1', 'W2'], max: 2 }); for (const one of g.workers) g.report(one, 'idle'); return g },
  async g => {
    g.reports.set('W2', { ...g.reports.get('W2'), session: 'cli-W2-new' })
    assert.deepEqual(await g.play(1), [])
  }))

test('the control: a worker may do it and is free, but no hand-over runs: ready-while-free names it, nobody-may-check says nothing', () => inGarden(
  async () => { const g = await garden({ items: chain(['W1']), workers: ['W1', 'W2'], max: 2 }); for (const one of g.workers) g.report(one, 'idle'); g.noGive = true; return g },
  async g => {
    await g.play(2)
    assert.ok(g.rules('ready-while-free').length > 0)
    assert.deepEqual([...new Set(g.rules('ready-while-free').map(one => one.subject))], ['W2'], 'W1 is barred: it is free but not named')
    assert.deepEqual(g.told(), [])
    assert.deepEqual(g.nobody, [])
  }))

test('other letters in the names: the builders are stored in capitals, the chats are in the list as written; one note', () => inGarden(
  async () => { const g = await garden({ items: chain(['WORKER 1']), workers: ['Worker 1'], max: 1 }); g.report('Worker 1', 'idle'); return g },
  async g => {
    assert.deepEqual(await g.play(24, restartAndPause(g)), [])
    assert.equal(g.told().length, 1)
    assert.match(g.told()[0].text, /Worker 1 helped build it/)
  }))

test('someone may do it again for one look: the 10 minutes start again, and the note comes 10 minutes after that', () => inGarden(
  async () => { const g = await garden({ items: chain(['W1', 'W2']), workers: ['W1', 'W2'], max: 2 }); for (const one of g.workers) g.report(one, 'busy'); return g },
  async g => {
    await g.play(0.5, minute => {
      // W3 may do the check and works at the 9th minute only: nobody is listed at that look.
      if (minute === 9) { g.workers.push('W3'); g.report('W3', 'busy') }
      if (minute === 12) { g.workers = ['W1', 'W2']; g.reports.delete('W3') }
    })
    const told = g.told()
    assert.equal(told.length, 1)
    assert.ok(told[0].minute >= 12 + 10, `told at ${told[0].minute} min: not before 10 minutes after W3 left`)
    assert.ok(told[0].minute <= 12 + 14)
  }))

test('notes for three different limits on one check in a day are no repeated repair', () => inGarden(
  async () => { const g = await garden({ items: chain(ALL.slice(0, 4)), workers: ALL.slice(0, 4), max: 1 }); for (const one of g.workers) g.report(one, 'busy'); return g },
  async g => {
    for (const limit of [1, 2, 3]) {
      g.config = { ...g.config, maxWorkers: limit }
      await g.play(0.4)
    }
    assert.equal(g.told().length, 3)
    assert.deepEqual(g.rules('repair-repeats'), [])
    assert.deepEqual(g.findings.filter(one => /repaired the same/.test(one.text ?? '')), [])
  }))
