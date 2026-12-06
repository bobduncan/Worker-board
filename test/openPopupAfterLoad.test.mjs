// B1737: a worker whose popup stays open after its mod was loaded anew reports "asking" for as long as the popup is open (the mod's
// reload.test.ts, "B1737"). Through the real state, the hand-over and the supervisor's loop with every repair and watch rule, each
// 3 minutes, with made-up chats and a made-up store on disk: "asking" for 30 hours does nothing to the step or its ask. Its control
// shows the harm the mod's old 6-hour limit did: the same worker reporting "idle" gets the go-on line and loses its step.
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
const HOUR = 60 * MIN
const T0 = new Date(2026, 9, 27, 10, 0).getTime()
const PROJECT = 'C:\\garden'
const item = (head, sections = {}) => ({ head: new Map(Object.entries(head)), sections: new Map(Object.entries(sections)), problem: null })
const took = (who, from) => [`- ${stamp(T0 - from * MIN)} server: refined → queued (given by the board to ${who})`, `- ${stamp(T0 - (from - 1) * MIN)} ${who}: queued → taken`, `- ${stamp(T0 - (from - 1) * MIN)} ${who}: taken → in progress`]

/** B1 in progress at W1 with a checkpoint, and the popup's ask as the mod files it (not blocking); B2 ready for anyone. */
function store() {
  const items = new Map()
  const add = one => items.set(one.head.get('Id'), one)
  add(item({ Id: 'B1', Kind: 'step', Title: 'Light the lamps', State: 'in progress', Owner: 'W1', Activity: 'Garden', Since: stamp(T0 - 30 * MIN), Branch: 'lamps', Refined: 'ready', Checkpoint: `${'a'.repeat(40)} · go on with the benches · ${stamp(T0 - 20 * MIN)}:00` }, {
    'What we build': ['- a lamp at every bench'], History: took('W1', 31),
  }))
  add(item({ Id: 'Q1', Kind: 'ask', Title: 'A popup in its chat may wait for you', State: 'open', Owner: 'W1', Activity: 'Garden', Since: stamp(T0), Asks: 'do', Blocking: 'no', Of: 'B1', Via: 'form', Route: 'person' }, {
    Text: ['A popup in its chat may wait for you'], History: [`- ${stamp(T0)} W1: asked (do, with the app's question form)`],
  }))
  add(item({ Id: 'B2', Kind: 'step', Title: 'Rake the leaves', State: 'refined', Activity: 'Garden', Since: stamp(T0 - 60 * MIN), Refined: 'ready' }, {
    'What we build': ['- no leaf on the lawn'], History: [`- ${stamp(T0 - 60 * MIN)} Partner: refined is ready`],
  }))
  return items
}

const app = name => JSON.stringify({ title: `Garden · ${name}`, sessionId: `local_${name}`, cliSessionId: `cli-${name}`, cwd: PROJECT, isArchived: false, createdAt: name.length, lastActivityAt: T0 - 5 * MIN, lastAssistantUuid: 'u' })

/** Plays W1 reporting `state` for `hours`, a look every 3 minutes; what the board did. */
async function play(state, hours) {
  const dir = await mkdtemp(join(tmpdir(), 'popup-'))
  try {
    const items = store()
    await writeStore(dir, { items, activities: [{ name: 'Garden', isFocus: false, steps: [...items.keys()], notes: [], loose: [] }] }, undefined, { now: T0 - 60 * MIN })
    const config = { ...parseConfig(JSON.stringify({ handOutBeyondFocus: true, maxWorkers: 1, advisor: 'Partner' }), {}), project: PROJECT }
    let now = T0
    const reports = new Map([['W1', { state, since: T0, background: false, turn: T0 - 30 * MIN, busyAt: T0 - 30 * MIN, session: 'cli-W1', mod: '0.41.0' }]])
    const outbox = memoryStore()
    const notes = []
    const findings = []
    const kept = { noted: {}, memory: null }
    const roles = name => (name === 'Lead' ? 'main' : name === 'Partner' ? 'advisor' : name === 'W1' ? 'worker' : null)
    const call = body => workApi(body, { dir, now, prefix: 'Garden · ', roleOf: roles, hasPartner: true, as: 'server' })
    const build = async () => {
      for (const [name, one] of reports) reports.set(name, { ...one, at: now - 2 * SEC, heardAt: now - 2 * SEC })
      return buildState({
        listText: JSON.stringify({ prefix: 'Garden · ', main: 'Lead', advisor: 'Partner' }), appChatTexts: ['Lead', 'Partner', 'W1'].map(app), tails: {}, planLineTexts: {}, adviceText: null, folders: null, askTexts: [], pictureLists: {}, work: { ok: true, dir, ...(await readStore(dir)) },
      }, { lines: [], outbox: outbox.outbox(), runs: [], board: { startedAt: T0 - 60 * MIN, offSince: null }, seen: { shown: { Lead: now }, other: {} }, reports, now, config })
    }
    const sync = syncRunner({
      state: build, items: async () => (await readStore(dir)).items, outbox: () => outbox.outbox(), refused: () => [],
      apply: async body => {
        if (body.action === 'note') notes.push(body)
        return call(body)
      },
      wake: async one => (notes.push(one), { id: 'w' }),
      noted: { load: async () => kept.noted, save: async value => { kept.noted = JSON.parse(JSON.stringify(value)) } },
      memory: { load: async () => kept.memory, save: async value => { kept.memory = JSON.parse(JSON.stringify(value)) } },
      now: () => now,
    }, REPAIR_RULES, WATCH_RULES)
    let n = 0
    for (const end = T0 + hours * HOUR; now <= end; now += 3 * MIN) {
      await handoverPass({ state: await build(), dir, outbox, apply: call, config, installed: '0.41.0', now, newId: () => `m${(n += 1)}` })
      const run = await sync.run()
      for (const one of run.findings ?? []) if (one.rule !== undefined) findings.push(one.rule)
    }
    const after = (await readStore(dir)).items
    return {
      words: outbox.outbox().filter(one => one.to === 'W1').map(one => one.kind ?? one.command),
      b1: `${valueOf(after.get('B1'), 'State')}, ${valueOf(after.get('B1'), 'Owner') ?? 'nobody'}`,
      q1: valueOf(after.get('Q1'), 'State'),
      notes: notes.length,
      findings,
    }
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
}

test('B1737: a worker that reports "asking" for 30 hours keeps its step and its ask: no word, no note, no finding', { timeout: 120_000 }, async () => {
  assert.deepEqual(await play('asking', 30), { words: [], b1: 'in progress, W1', q1: 'open', notes: 0, findings: [] })
})

test('B1737, control: the same worker reporting "idle" gets the go-on line and loses its step', { timeout: 60_000 }, async () => {
  const got = await play('idle', 2)
  assert.ok(got.words.includes('resume'), `no go-on line: ${JSON.stringify(got.words)}`)
  assert.equal(got.b1, 'refined, nobody')
})
