// B1703: the hand-over's safety net when a write fails, played with the real parts: the state, the hand-over pass, the work API and the
// file store, with made-up chats, one look a minute (the Advisor's trials, logs/blocked-outbox-trial/net-trial.mjs, made tests). While a
// write must fail a folder stands in the outbox's place. Each case: the step is back once, at the first look whose writes work; no closed
// envelope is ever handed out; the alarm (handover-unanswered) speaks once the step is back and only then; the loop's failure shows.

import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rename, rm, rmdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { parseConfig } from '../../src/config.mjs'
import { fileStore } from '../../src/store.mjs'
import { buildState } from '../../src/state.mjs'
import { workApi } from '../../src/work/api.mjs'
import { LOST_WHY, NOT_TAKEN_WHY, UNANSWERED_WHY } from '../../src/work/handover.mjs'
import { handOut, handOver, handoverPass } from '../../src/work/handoverBoard.mjs'
import { valueOf } from '../../src/work/item.mjs'
import { stamp } from '../../src/work/migrate.mjs'
import { readStore, writeStore } from '../../src/work/store.mjs'
import { buildView } from '../../src/supervisor/view.mjs'
import { WATCH_RULES } from '../../src/supervisor/rules/watch.mjs'

const MIN = 60_000
const T0 = new Date(2026, 9, 27, 10, 0).getTime()
const KEEP = { messageMs: 10 * MIN, answerMs: 48 * 60 * MIN, pause: null }
const PROJECT = 'C:\\garden'
const item = (head, sections = {}) => ({ head: new Map(Object.entries(head)), sections: new Map(Object.entries(sections)), problem: null })
const task = id => item({ Id: id, Kind: 'step', Title: `Task ${id}`, State: 'refined', Activity: 'Garden', Since: stamp(T0 - 60 * MIN), Refined: 'ready' }, { History: [`- ${stamp(T0 - 60 * MIN)} Partner: made`] })
const app = name => JSON.stringify({ title: `Garden · ${name}`, sessionId: `local_${name}`, cliSessionId: `cli-${name}`, cwd: PROJECT, isArchived: false, createdAt: name.length, lastActivityAt: T0 - 5 * MIN, lastAssistantUuid: 'u' })

async function garden({ workers = ['W1'], tasks = ['B1'] }) {
  const root = await mkdtemp(join(tmpdir(), 'net-'))
  const dir = join(root, 'work')
  const data = join(root, 'data')
  const items = new Map(tasks.map(id => [id, task(id)]))
  await writeStore(dir, { items, activities: [{ name: 'Garden', isFocus: false, steps: tasks, notes: [], loose: [] }] }, undefined, { now: T0 - 60 * MIN })
  const config = { ...parseConfig(JSON.stringify({ handOutBeyondFocus: true, maxWorkers: workers.length }), {}), project: PROJECT }
  const file = join(data, 'outbox.jsonl')
  const g = { now: T0, reports: new Map(), log: [], thrown: [], isBlocked: false, fails: () => false, refuses: () => null, handed: [], n: 0, writes: 0, passes: [], alarms: [] }
  Object.assign(g, { dir, config })
  g.store = await fileStore(data, T0)
  g.block = async () => {
    if (existsSync(file)) await rename(file, `${file}.aside`)
    await mkdir(file)
    g.isBlocked = true
  }
  g.free = async () => {
    await rmdir(file)
    if (existsSync(`${file}.aside`)) await rename(`${file}.aside`, file)
    g.isBlocked = false
  }
  /** The outbox, with the writes that `fails(name, number)` names failing (numbered from 1 within one look). */
  const outbox = () => new Proxy(g.store, {
    get(target, name) {
      const real = target[name]
      if (typeof real !== 'function' || !['close', 'update', 'say', 'sayAll', 'sayKept', 'endHandover'].includes(name)) return real
      return async (...args) => {
        g.writes += 1
        if (typeof g.throwsFor === 'function' && g.throwsFor(name, args)) throw new Error(`the outbox could not be written for ${args[0]}`)
        if (g.dies === true && name === 'sayKept') {
          g.dies = false
          throw new Error('the board ends here')
        }
        const isFailing = !g.isBlocked && g.fails(name, g.writes)
        if (isFailing) await g.block()
        try {
          return await real(...args)
        } finally {
          if (isFailing) await g.free()
        }
      }
    },
  })
  g.report = (name, state, since) => g.reports.set(name, { state, since, background: false, at: g.now, heardAt: g.now, session: `cli-${name}`, mod: '0.40.0' })
  g.build = async () => {
    for (const [name, one] of g.reports) g.reports.set(name, { ...one, at: g.now - 2000, heardAt: g.now - 2000 })
    return buildState({
      listText: '{"prefix":"Garden · ","main":"Lead"}', appChatTexts: ['Lead', ...workers].map(app), tails: {}, planLineTexts: {}, adviceText: null, folders: null, askTexts: [], pictureLists: {},
      work: { ok: true, dir, ...(await readStore(dir)) },
    }, { lines: [], outbox: g.store.outbox(), runs: [], board: { startedAt: T0 - 60 * MIN, offSince: null }, seen: { shown: { Lead: g.now }, other: {} }, reports: g.reports, now: g.now, config })
  }
  const roles = name => (name === 'Lead' ? 'main' : workers.includes(name) ? 'worker' : null)
  // `apiAheadMs`: the work API's clock ahead of the pass's (a slow pass: the give reaches the API later than the pass began).
  const api = body => workApi(body, { dir, now: g.now + (g.apiAheadMs ?? 0), prefix: 'Garden · ', roleOf: roles, as: 'server' })
  const apply = async body => {
    const why = body.takeBack === undefined ? null : g.refuses(body)
    if (why === 'throw') throw new Error('the board ends here')
    return why === null ? api(body) : { ok: false, status: 500, why }
  }
  g.apply = apply
  g.read = async id => (await readStore(dir)).items.get(id)
  g.look = async () => {
    g.writes = 0
    if (!g.isDown && typeof g.store.writeKept === 'function') await g.store.writeKept().catch(() => {})
    try {
      const passed = await handoverPass({ state: await g.build(), dir, outbox: outbox(), apply, config, installed: '0.40.0', now: g.now, newId: () => `m${(g.n += 1)}` })
      g.passes.push(passed)
      if ((passed.failed ?? []).length > 0) throw new Error(passed.failed.join('; '))
    } catch (error) {
      g.thrown.push(`${Math.round((g.now - T0) / MIN)} min`)
      g.why = error.message.slice(0, 90)
    }
  }
  /** What a worker gets at its take now (never while the outbox is blocked: a take that can't be written gives nothing). */
  g.take = async name => {
    const got = await handOut(g.store, name, g.now, KEEP).catch(() => null)
    if (got !== null) g.handed.push(`${Math.round((g.now - T0) / MIN)} min ${name}: ${got.step ?? got.kind}`)
    return got
  }
  g.restart = async () => { g.store = await fileStore(data, g.now) }
  g.unanswered = async () => {
    const state = await g.build()
    const view = buildView({ state, items: (await readStore(dir)).items, outbox: g.store.outbox(), repairs: [], mods: null, settings: {}, now: g.now })
    return WATCH_RULES.find(rule => rule.id === 'handover-unanswered').check(view, { seen: new Map(), observed: [] }).map(one => one.text)
  }
  g.lane = async name => (await g.build()).chats.find(one => one.name === name)?.handover ?? null
  g.close = () => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  /** Looks each minute up to `until`, then says how it stands. */
  g.play = async (until, each = () => {}) => {
    for (; g.now <= T0 + until * MIN; g.now += MIN) {
      await each(Math.round((g.now - T0) / MIN))
      await g.look()
      g.writesAt = { ...(g.writesAt ?? {}), [Math.round((g.now - T0) / MIN)]: g.writes }
      if (g.watch === true) g.alarms.push([Math.round((g.now - T0) / MIN), (await g.unanswered()).length])
      const b1 = await g.read('B1')
      g.states = [...(g.states ?? []), `${valueOf(b1, 'State')}${valueOf(b1, 'Owner') ? ` ${valueOf(b1, 'Owner')}` : ''}`]
    }
  }
  g.said = async () => {
    const b1 = await g.read('B1')
    const runs = []
    ;(g.states ?? []).forEach((state, minute) => { if (runs.at(-1)?.state !== state) runs.push({ state, minute }) })
    return {
      'B1 over time': runs.map(one => `${one.minute} min ${one.state}`).join(' → '),
      'taken back': (b1.sections.get('History') ?? []).filter(line => /taken back/.test(line)).map(line => line.slice(13)),
      'its envelopes': g.store.outbox().filter(one => one.command === 'handover').map(one => `${one.id} ${one.step} ${one.state}${one.netAt === undefined ? '' : `, net at ${Math.round((one.netAt - T0) / MIN)} min`}`),
      'a look failed at': g.thrown.length === 0 ? 'none' : `${g.thrown.join(', ')} (${g.why})`,
      'handed out': g.handed,
      'handover-unanswered': await g.unanswered(),
      'W1': await g.lane('W1').then(one => (one === null ? null : `${one.state}${one.why === null ? '' : `: ${one.why}`}`)),
    }
  }
  return g
}


/** W1 was given B1 at 0; `taken`: it took the envelope and never answered. From then on it's idle and says nothing new. */
async function started(t, how, more = {}) {
  const g = await garden(more)
  t.after(() => g.close())
  g.report('W1', 'idle', T0 - MIN)
  await g.look()
  if (how === 'taken') await g.take('W1')
  g.now += MIN
  g.states = ['queued W1']
  return g
}
const backAt = g => g.states.findIndex(state => state === 'refined')
const historyOf = async (g, id) => (await g.read(id)).sections.get('History') ?? []
const takeBacks = async (g, id = 'B1') => (await historyOf(g, id)).filter(line => /taken back/.test(line))
/** The minutes whose look failed. */
const failedAt = g => g.thrown.map(one => Number.parseInt(one, 10))
/** The minutes at which the alarm spoke. */
const alarmed = g => g.alarms.filter(([, n]) => n > 0).map(([minute]) => minute)
/** Each minute from `from`, W1 tries to take: a closed envelope is never handed out. */
const tries = (g, from) => async minute => { if (minute >= from) await g.take('W1') }
const serverApi = g => body => workApi(body, { dir: g.dir, now: g.now, prefix: 'Garden · ', roleOf: name => (name === 'Lead' ? 'main' : /^W\d$/.test(name) ? 'worker' : null), as: 'server' })

for (const how of ['waiting', 'taken']) {
  const handed = how === 'taken' ? ['0 min W1: B1'] : []

  test(`${how}: nothing fails (the control): back at 10 minutes, once; the alarm from then`, async t => {
    const g = await started(t, how)
    g.watch = true
    await g.play(14)
    assert.equal(backAt(g), 10)
    assert.equal((await takeBacks(g)).length, 1)
    assert.deepEqual(g.thrown, [])
    assert.deepEqual(alarmed(g), [10, 11, 12, 13, 14])
    // The net's close and mark: one write of the outbox (mutant: two writes).
    assert.equal(g.writesAt[10], 1)
  })

  test(`${how}: the outbox blocked from 9 to 12 min: back at 12, the looks at 10 and 11 fail, no closed envelope is handed out, the alarm waits for it (mutants: a failed write stands in memory; the alarm too early)`, async t => {
    const g = await started(t, how)
    g.watch = true
    await g.play(16, async minute => {
      if (minute === 9) await g.block()
      if (minute === 12) await g.free()
      // From the look after its net: before it, a take of the waiting envelope is a hand-over as any.
      if (minute >= 13) await g.take('W1')
    })
    assert.equal(backAt(g), 12)
    assert.equal((await takeBacks(g)).length, 1)
    assert.deepEqual(failedAt(g), [10, 11])
    assert.deepEqual(g.handed, handed)
    assert.deepEqual(alarmed(g), [12, 13, 14, 15, 16])
    const [envelope] = g.store.outbox().filter(one => one.command === 'handover')
    assert.equal(envelope.netAt, T0 + 12 * MIN)
  })

  for (const number of [1, 2]) {
    test(`${how}: only write ${number} of the look at the net fails, once: back by the next look (mutants: netAt ends the retries; two writes)`, async t => {
      const g = await started(t, how)
      let did = false
      g.fails = (name, n) => (!did && g.now >= T0 + 10 * MIN && n === number ? (did = true) : false)
      await g.play(16)
      assert.ok([10, 11].includes(backAt(g)), `back at ${backAt(g)}`)
      assert.equal((await takeBacks(g)).length, 1)
      // Once back it stays back: the worker that did not answer is not given it again a minute later (mutant: the mark after the take-back).
      assert.deepEqual(g.states.slice(backAt(g)).filter(state => state !== 'refined'), [])
    })
  }

  test(`${how}: the take-back can't be written at 10, 11 and 12 min: each look fails naming it, nothing is given, back at 13; the alarm only then (mutants: the answer not read; it gives after a failed take-back; the net's own take-back ends the alarm)`, async t => {
    const g = await started(t, how)
    g.watch = true
    g.refuses = () => (g.now < T0 + 13 * MIN ? 'B1.md could not be written' : null)
    await g.play(16, tries(g, 11))
    assert.equal(backAt(g), 13)
    assert.deepEqual(failedAt(g), [10, 11, 12])
    assert.equal(g.why, 'B1 could not be taken back from W1: B1.md could not be written')
    assert.deepEqual(g.handed, handed)
    assert.deepEqual(alarmed(g), [13, 14, 15, 16])
    assert.equal((await takeBacks(g)).length, 1)
  })

  test(`${how}: the take-back three times refused, then thrown: back at the first look after (mutant: a throw not read)`, async t => {
    const g = await started(t, how)
    g.refuses = () => (g.now < T0 + 13 * MIN ? 'B1.md could not be written' : g.now < T0 + 14 * MIN ? 'throw' : null)
    await g.play(16)
    assert.equal(backAt(g), 14)
    assert.deepEqual(failedAt(g), [10, 11, 12, 13])
    assert.match(g.why, /^B1 could not be taken back from W1: the board ends here/)
  })

  test(`${how}: the take-back throws (the board ends) and a new board starts at 11: back at its first look`, async t => {
    const g = await started(t, how)
    let ended = false
    g.refuses = () => (!ended && (ended = true) ? 'throw' : null)
    await g.play(14, async minute => { if (minute === 11) await g.restart() })
    assert.equal(backAt(g), 11)
    assert.deepEqual(failedAt(g), [10])
  })

  test(`${how}: blocked from 9 to 15 min with a restart at 12: back at 15, never handed out meanwhile`, async t => {
    const g = await started(t, how)
    await g.play(17, async minute => {
      if (minute === 9) await g.block()
      if (minute === 15) await g.free()
      if (minute === 12) {
        await g.free()
        await g.restart()
        await g.block()
      }
      if (minute >= 16) await g.take('W1')
    })
    assert.equal(backAt(g), 15)
    assert.deepEqual(g.handed, handed)
  })

  test(`${how}: a step stuck already (its mark on file, still queued) goes back at the first look of a new board (mutant: netAt ends the retries)`, async t => {
    const g = await started(t, how)
    g.refuses = () => (g.now < T0 + 11 * MIN ? 'B1.md could not be written' : null)
    await g.play(10)
    assert.equal(valueOf(await g.read('B1'), 'State'), 'queued')
    assert.equal(g.store.outbox().find(one => one.command === 'handover').netAt, T0 + 10 * MIN)
    await g.restart()
    assert.equal(g.store.outbox().find(one => one.command === 'handover').netAt, T0 + 10 * MIN, 'on file')
    await g.play(11)
    assert.equal(backAt(g), 11)
    // Taken back by its net's retry, not by the lost-give rule a minute later.
    const lines = await takeBacks(g)
    assert.equal(lines.length, 1)
    assert.ok(lines[0].endsWith(`taken back from W1: ${UNANSWERED_WHY})`), lines[0])
  })
}

test('never on file: the outbox blocked from 0 to 12 min (the review\'s case): back at 12, never handed out', async t => {
  const g = await garden({})
  t.after(() => g.close())
  g.report('W1', 'idle', T0 - MIN)
  await g.block()
  await g.play(16, async minute => {
    if (minute === 12) await g.free()
    if (minute >= 12) await g.take('W1')
  })
  assert.equal(backAt(g), 12)
  assert.deepEqual(g.handed, [])
})

for (const [name, setUp] of [
  ['the envelope is lost: blocked from 0, a restart at 5', async g => {
    await g.block()
    return async minute => {
      if (minute === 5) {
        await g.free()
        await g.restart()
      }
    }
  }],
  ['the board ends right after a give, before its envelope', async g => {
    g.dies = true
    return async minute => { if (minute === 1) await g.restart() }
  }],
]) {
  test(`a lost hand-over (${name}): handing until 10 min from its Since, then back with its own words; no mark, no alarm; the next hand-over is normal and its own envelope counts (mutants: no net without an envelope; a lost envelope marked; a lost envelope alarmed)`, async t => {
    const g = await garden({})
    t.after(() => g.close())
    g.report('W1', 'idle', T0 - MIN)
    const each = await setUp(g)
    g.watch = true
    let lane9 = null
    await g.play(22, async minute => {
      await each(minute)
      if (minute === 9) lane9 = await g.lane('W1')
    })
    assert.equal(lane9?.state, 'handing')
    assert.equal(backAt(g), 10)
    const lines = await takeBacks(g)
    assert.ok(lines[0].endsWith(`taken back from W1: ${LOST_WHY})`), lines[0])
    assert.equal(alarmed(g).includes(10), false, 'no alarm for a lost one')
    assert.equal(g.store.outbox().filter(one => one.command === 'handover' && Number.isFinite(one.netAt) && one.netAt <= T0 + 10 * MIN).length, 0, 'no mark')
    // Given again at the next look, with its own envelope: its net counts from that one.
    assert.equal(g.states[11], 'queued W1')
    assert.equal(g.states[21], 'refined')
    assert.ok(lines[1].endsWith(`taken back from W1: ${UNANSWERED_WHY})`), lines[1])
  })
}

test('a lost hand-over at 9 and 11 minutes with the board off for 5 of them: still handing at 11 by the clock (mutant: the off time counted)', async t => {
  const g = await garden({})
  t.after(() => g.close())
  g.report('W1', 'idle', T0 - MIN)
  g.dies = true
  await g.look()
  await g.restart()
  const gaps = [{ from: T0 + 2 * MIN, to: T0 + 7 * MIN }]
  const lookAt = async minute => {
    g.now = T0 + minute * MIN
    const state = await g.build()
    return handoverPass({ state: { ...state, gaps }, dir: g.dir, outbox: g.store, apply: g.apply, config: g.config, installed: '0.40.0', now: g.now, newId: () => `m${(g.n += 1)}` })
  }
  for (const minute of [9, 11, 14]) await lookAt(minute)
  assert.equal(valueOf(await g.read('B1'), 'State'), 'queued', '9 of running time at 14')
  await lookAt(15)
  assert.equal(valueOf(await g.read('B1'), 'State'), 'refined')
})

test('a turn\'s end whose take-back fails gives nothing and fails no call; the net takes the step back at the latest (mutant: it gives after a failed take-back)', async t => {
  const g = await started(t, 'taken', { tasks: ['B1', 'B2'] })
  const envelope = g.store.outbox().find(one => one.command === 'handover')
  await g.store.update(envelope.id, { state: 'delivered', deliveredAt: g.now, settledAt: g.now, outcome: { cleared: null, set: null, typed: true, restarted: null, background: false, why: null } })
  let did = false
  g.refuses = () => (!did && (did = true) ? 'B1.md could not be written' : null)
  g.now = T0 + 2 * MIN
  g.states = ['queued W1', 'queued W1']
  const state = await g.build()
  const done = await handOver({ lane: state.chats.find(one => one.name === 'W1'), state, dir: g.dir, outbox: g.store, apply: g.apply, config: g.config, installed: '0.40.0', now: g.now, newId: () => `m${(g.n += 1)}`, event: { kind: 'turn-ended', since: g.now - 30_000 } })
  assert.equal(done.failed, 'B1 could not be taken back from W1: B1.md could not be written')
  assert.deepEqual([done.decision.give, done.envelope], [null, null])
  assert.equal(valueOf(await g.read('B2'), 'State'), 'refined', 'B2 not given')
  g.report('W1', 'idle', g.now)
  g.now += MIN
  await g.play(12)
  assert.ok(backAt(g) > 1 && backAt(g) <= 10, `back at ${backAt(g)}`)
})

test('the worker takes its step just before the take-back: no failure and nothing given (mutant: a step the worker just took counts as a failure)', async t => {
  const g = await started(t, 'taken', { tasks: ['B1', 'B2'] })
  g.now = T0 + 10 * MIN
  const board = serverApi(g)
  const apply = async body => {
    if (body.takeBack === undefined) return board(body)
    const took = await workApi({ chat: 'W1', action: 'take', id: 'B1', branch: 'b1-x', minutes: 30 }, { dir: g.dir, now: g.now, prefix: 'Garden · ', roleOf: name => (name === 'W1' ? 'worker' : null) })
    assert.equal(took.ok, true, JSON.stringify(took.why ?? ''))
    return { ok: false, status: 409, why: 'B1 is taken' }
  }
  const passed = await handoverPass({ state: await g.build(), dir: g.dir, outbox: g.store, apply, config: g.config, installed: '0.40.0', now: g.now, newId: () => `m${(g.n += 1)}` })
  assert.deepEqual(passed.failed, [])
  assert.equal(valueOf(await g.read('B1'), 'Owner'), 'W1')
  assert.notEqual(valueOf(await g.read('B1'), 'State'), 'queued')
  assert.equal(valueOf(await g.read('B2'), 'State'), 'refined')
})

test('two workers, W1\'s take-back failing at every look: W2\'s step goes back and its next one is given; only W1\'s failure shows (mutant: one worker\'s failure stops the others)', async t => {
  const g = await garden({ workers: ['W1', 'W2'], tasks: ['B1', 'B2', 'B3'] })
  t.after(() => g.close())
  g.report('W1', 'idle', T0 - 2 * MIN)
  g.report('W2', 'idle', T0 - MIN)
  await g.look()
  const ownerOf = async id => valueOf(await g.read(id), 'Owner')
  const ids = ['B1', 'B2', 'B3']
  const w1 = (await Promise.all(ids.map(async id => [id, await ownerOf(id)]))).find(([, owner]) => owner === 'W1')[0]
  const w2 = (await Promise.all(ids.map(async id => [id, await ownerOf(id)]))).find(([, owner]) => owner === 'W2')[0]
  g.refuses = body => (body.id === w1 ? `${w1}.md could not be written` : null)
  g.now += MIN
  for (; g.now <= T0 + 14 * MIN; g.now += MIN) {
    // W2 shows life after its step went back (a worker that did not answer gets nothing until then).
    if (g.now === T0 + 11 * MIN) g.report('W2', 'idle', g.now - 1000)
    await g.look()
  }
  assert.equal(valueOf(await g.read(w1), 'State'), 'queued')
  assert.equal((await takeBacks(g, w2)).length, 1)
  // Its next hand-over: a new envelope after its step went back.
  assert.ok(g.store.outbox().some(one => one.command === 'handover' && one.to === 'W2' && one.at > T0 + 10 * MIN && typeof one.step === 'string'), 'W2 got its next step')
  assert.equal((await g.lane('W2'))?.state, 'handing')
  assert.ok(g.passes.slice(-4).every(one => one.failed.length === 1 && one.failed[0].startsWith(`${w1} could not be taken back from W1`)))
})

test('two workers, W1\'s envelope can\'t be written at its net: W2\'s step still goes back at 10 (mutant: one worker\'s throw stops the pass)', async t => {
  const g = await garden({ workers: ['W1', 'W2'], tasks: ['B1', 'B2'] })
  t.after(() => g.close())
  g.report('W1', 'idle', T0 - 2 * MIN)
  g.report('W2', 'idle', T0 - MIN)
  await g.look()
  const mine = g.store.outbox().find(one => one.command === 'handover' && one.to.endsWith('W1'))
  g.throwsFor = (name, args) => name === 'endHandover' && args[0] === mine.id
  g.now += MIN
  for (; g.now <= T0 + 12 * MIN; g.now += MIN) await g.look()
  const other = mine.step === 'B1' ? 'B2' : 'B1'
  assert.equal(valueOf(await g.read(other), 'State'), 'refined')
  assert.equal(valueOf(await g.read(mine.step), 'State'), 'queued')
  assert.match(g.passes.at(-1).failed.join(), /the outbox could not be written for /)
})

test('an envelope without a step whose mark can\'t be written gets it at a later look', async t => {
  const g = await garden({ tasks: [] })
  t.after(() => g.close())
  g.report('W1', 'idle', T0 - MIN)
  await g.store.say({ id: 'b1', at: T0, to: 'W1', command: 'handover', kind: 'task', step: null, clear: null, restart: false, set: null, line: 'back to you', state: 'waiting' })
  g.now += MIN
  for (; g.now <= T0 + 13 * MIN; g.now += MIN) {
    const minute = Math.round((g.now - T0) / MIN)
    if (minute === 9) await g.block()
    if (minute === 12) await g.free()
    await g.look()
  }
  assert.equal(g.store.outbox().find(one => one.id === 'b1').netAt, T0 + 12 * MIN)
  assert.deepEqual(failedAt(g), [10, 11])
})

// Chat 1's early core review of B1703 (2026-12-03): findings 1+5, 2 and 6, played.

test('review 1+5: the work API\'s clock 2 minutes ahead of the pass (a slow pass): the give keeps its own envelope, its net at 10 minutes with the mark, and the alarm (mutant: no givenSince on the envelope)', async t => {
  const g = await garden({})
  t.after(() => g.close())
  g.apiAheadMs = 2 * MIN + 10_000
  g.report('W1', 'idle', T0 - MIN)
  await g.look()
  const [own] = g.store.outbox().filter(one => one.command === 'handover')
  assert.equal(own.givenSince, valueOf(await g.read('B1'), 'Since'))
  g.now += MIN
  g.states = ['queued W1']
  g.watch = true
  await g.play(14)
  assert.equal(backAt(g), 10)
  const lines = await takeBacks(g)
  assert.equal(lines.length, 1)
  assert.ok(lines[0].endsWith(`taken back from W1: ${UNANSWERED_WHY})`), lines[0])
  assert.equal(own.netAt, T0 + 10 * MIN)
  assert.deepEqual(alarmed(g), [10, 11, 12, 13, 14])
})

const pauseFile = g => join(g.dir, 'pause.json')
const pauseAt = (g, state) => writeFile(pauseFile(g), `${JSON.stringify({ state, since: g.now, by: 'person' })}\n`)

test('review 2: a pause whose take-back fails, then a resume: the step goes back at the next look with the pause\'s why; no net, no mark, no alarm (mutant: a closed envelope waits for the net)', async t => {
  const g = await started(t, 'waiting')
  g.watch = true
  g.refuses = () => (g.now === T0 + 3 * MIN ? 'B1.md could not be written' : null)
  let lane = null
  await g.play(14, async minute => {
    if (minute === 3) await pauseAt(g, 'pausing')
    if (minute === 4) await pauseAt(g, 'running')
    if (minute === 6) lane = await g.lane('W1')
  })
  assert.deepEqual(failedAt(g), [3])
  assert.equal(backAt(g), 4)
  const lines = await takeBacks(g)
  assert.equal(lines.length, 1)
  assert.doesNotMatch(lines[0], new RegExp(UNANSWERED_WHY))
  const [envelope] = g.store.outbox().filter(one => one.command === 'handover')
  assert.equal('netAt' in envelope, false, 'no mark')
  assert.deepEqual(alarmed(g), [], 'no alarm')
  assert.notEqual(lane?.state, 'unknown')
})

test('review 6: the net\'s take-back fails, then a pause takes the step back: the miss still reaches handover-unanswered (mutant: any take-back after the mark counts as handled)', async t => {
  const g = await started(t, 'waiting')
  g.watch = true
  g.refuses = () => (g.now === T0 + 10 * MIN ? 'B1.md could not be written' : null)
  await g.play(14, async minute => {
    if (minute === 11) await pauseAt(g, 'pausing')
  })
  assert.deepEqual(failedAt(g), [10])
  assert.equal(backAt(g), 11)
  const lines = await takeBacks(g)
  assert.equal(lines.length, 1)
  assert.doesNotMatch(lines[0], new RegExp(UNANSWERED_WHY), 'taken back by the pause')
  assert.deepEqual(alarmed(g), [11, 12, 13, 14])
})

// Chat 1's check of the fixes (2026-12-05): the same-minute re-give and a turn end without a take, with the work API's clock ahead.

test('check: a pause take-back and a re-give in the SAME minute, the new envelope lost at a restart: a lost give, back at 10 with its own words; no mark, no alarm (mutant: the give\'s Since in place of its number)', async t => {
  const g = await garden({})
  t.after(() => g.close())
  g.report('W1', 'idle', T0 - MIN)
  await g.look()
  await g.take('W1')
  // 10:00:20 the person pauses: B1 goes back; 10:00:40 the resume: B1 is given to W1 again and the board ends before its envelope.
  g.now = T0 + 20_000
  await pauseAt(g, 'pausing')
  await g.look()
  assert.equal(valueOf(await g.read('B1'), 'State'), 'refined')
  g.now = T0 + 40_000
  await pauseAt(g, 'running')
  g.dies = true
  await g.look()
  assert.equal(valueOf(await g.read('B1'), 'State'), 'queued')
  await g.restart()
  assert.equal(g.store.outbox().filter(one => one.command === 'handover').length, 1, 'only the first give\'s envelope is on file')
  g.now = T0 + MIN
  g.states = ['queued W1']
  g.watch = true
  await g.play(12)
  assert.equal(backAt(g), 10)
  const lines = await takeBacks(g)
  assert.ok(lines.at(-1).endsWith(`taken back from W1: ${LOST_WHY})`), lines.at(-1))
  assert.equal(g.store.outbox().some(one => one.command === 'handover' && Number.isFinite(one.netAt)), false, 'no mark')
  assert.deepEqual(alarmed(g), [], 'no alarm')
})

test('check (d): a turn end without a take, the work API\'s clock 2 minutes ahead: the step goes back at once as not taken (mutant: the envelope judged by the pass\'s time)', async t => {
  const g = await garden({ tasks: ['B1', 'B2'] })
  t.after(() => g.close())
  g.apiAheadMs = 2 * MIN + 10_000
  g.report('W1', 'idle', T0 - MIN)
  await g.look()
  await g.take('W1')
  const envelope = g.store.outbox().find(one => one.command === 'handover')
  assert.equal(envelope.giveNo, 1)
  await g.store.update(envelope.id, { state: 'delivered', deliveredAt: T0 + MIN, settledAt: T0 + MIN, outcome: { cleared: null, set: null, typed: true, restarted: null, background: false, why: null } })
  g.now = T0 + 3 * MIN
  const state = await g.build()
  const done = await handOver({ lane: state.chats.find(one => one.name === 'W1'), state, dir: g.dir, outbox: g.store, apply: g.apply, config: g.config, installed: '0.40.0', now: g.now, newId: () => `m${(g.n += 1)}`, event: { kind: 'turn-ended', since: g.now - 30_000 } })
  assert.equal(done.decision.takeBack?.why, NOT_TAKEN_WHY)
  assert.equal(valueOf(await g.read('B1'), 'State'), 'refined')
})
