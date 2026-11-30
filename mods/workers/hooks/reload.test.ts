// 0.38.1: the app loads the mod anew inside a running process (2026-11-30, the go-live of 0.38.0). The engine then throws the old
// copy's module state away and keeps `$.state`. The kit gives every test a module of its own, so each case here is two copies
// after each other: a first test plays the copy before, and leaves what the host and the disk hold (`left`); the next test
// starts a new copy on exactly that. Nothing of the kept record is made up here but where a case says so.
import { describe, expect, mock, test } from 'claude-code/testing'
import type { Engine, MockClock } from 'claude-code/testing'
import type { FsEntry, On } from 'claude-code'

import { TAKEN_ALREADY_WHY } from './board'
import { chatText, parseChat } from './chats'
import { backgroundIn, beginOf, endedTasks, isCallOpen, parseKept, seqAhead } from './kept'

const ROOT = 'D:\\Work\\project'
const CHATS = 'D:/Work/project/.claude/chats'
const BOARD = 'D:/Work/project/.claude/board.json'
const WORK = 'mcp__workers__work'
const MIN = 60_000
const START = { cwd: ROOT, surface: 'desktop', isInteractive: true } as const
const ENDED = { answer: 'ok', durationMs: 1, isAborted: false, reason: 'answer' } as const
const FORM = { tool: 'AskUserQuestion', tool_use_id: 'toolu_form', questions: [{ question: 'Which port?', header: 'Port', multiSelect: false, options: [{ label: '4320', description: 'free' }, { label: '4330', description: 'taken' }] }] }
const NOTE = (id: string): unknown => ({ text: `<task-notification>\n<task-id>${id}</task-id>\n<status>completed</status>\n</task-notification>`, origin: { kind: 'task-notification' } })

type Cell = { value?: unknown; version: number }
/** What outlives a copy of the mod: the host's `$.state` and the environment (the process), the mod's store and the files (the disk), the time. */
type Left = { host: Record<string, Cell>; env: Record<string, string>; stored: Record<string, unknown>; files: Record<string, string>; now: number }
type Clock = MockClock & { jump: (ms: number) => Promise<void> }
/** What the hooks beneath the mod answer from, and what the mod did. */
type World = Left & {
  id: string
  reports: { state: string; background: boolean; run: number; seq: number; since: number; word: string | null }[]
  worked: Record<string, unknown>[]
  /** The board's answer to a work call, by its action. */
  answers: Record<string, unknown>
  typed: string[]
  /** What went out, in order: each work action, each /clear, each prompt typed in. */
  order: string[]
  waiting: { id: string; text: string }[]
  handover: unknown
  agents: string[]
  /** Holds the engine's list of subagents; every wait of the mod's own (a stalled app: the clock's bounds do not come). */
  agentsHold: Promise<void> | null
  sleepHold: Promise<void> | null
  rows: unknown[] | null
  /** Holds every reading of the record; a host that refuses its whole state; one that lets no mod set the environment. */
  stateHold: Promise<void> | null
  stateFails: boolean
  envRefuses: boolean
  formHold: Promise<void> | null
  /** The app's queue: a prompt the mod types does not enter, a /clear of the mod's does not run. */
  submitHold: Promise<void> | null
  clearHold: Promise<void> | null
  onClear: (() => void) | null
  onTyped: (() => void) | null
  contexts: string[][]
}

const slashed = (path: string): string => path.replaceAll('\\', '/')
const copyOf = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T
/** What a copy leaves: the process goes on (`left`), or ends (`gone`: the disk alone). */
const left = (w: World, clock: Clock): Left => copyOf({ host: w.host, env: w.env, stored: w.stored, files: w.files, now: clock.now() })
const gone = (from: Left): Left => ({ ...copyOf(from), host: {}, env: {} })

function fresh(): Left {
  return {
    host: {}, env: {}, stored: {}, now: 1_000_000,
    files: {
      [`${CHATS}/list.json`]: '{ "prefix": "Game - ", "main": "Main" }\n',
      [BOARD]: JSON.stringify({ url: 'http://127.0.0.1:4311', key: 'ab'.repeat(32), startedAt: 1 }),
      [`${CHATS}/units.json`]: chatText({ name: 'Units', role: 'worker', state: 'waiting', task: null, at: 0 }),
    },
  }
}

function stand(on: On, from: Left, over: Partial<World> = {}): { w: World; clock: Clock } {
  // The time a test jumped over (no ping runs in it), on top of the kit's clock.
  let jumped = 0
  type Hook = (...args: unknown[]) => Promise<{ value?: unknown }>
  const onto = ((event: string, hook: Hook) => (on as unknown as (event: string, hook: Hook) => unknown)(
    event, event === 'clock.now' ? async (...args) => ({ value: Number((await hook(...args)).value) + jumped })
      : event === 'clock.sleep' ? async (...args) => {
        if (w.sleepHold !== null) await w.sleepHold
        return hook(...args)
      } : hook)) as unknown as On
  const kit = mock.clock(onto, { now: from.now })
  const clock: Clock = {
    ...kit, now: () => kit.now() + jumped,
    jump: async ms => {
      jumped += ms
      await kit.advance(5_000)
      await rest()
    },
  }
  const w: World = {
    ...copyOf(from), id: 'units', reports: [], worked: [], answers: {}, typed: [], order: [], waiting: [], handover: null,
    agents: [], agentsHold: null, sleepHold: null, rows: null, stateHold: null, stateFails: false, envRefuses: false, formHold: null, submitHold: null, clearHold: null, onClear: null, onTyped: null, contexts: [], ...over,
  }
  on('session.root', () => ({ value: ROOT }))
  on('session.id', () => ({ value: w.id }))
  on('session.surfaces', () => ({ value: [] }) as never)
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  on('session.end', (_$, e) => ({ sessionId: e.sessionId }))
  on('session.send', () => ({ isDelivered: true as const }))
  on('session.usage', () => ({ value: { startedAt: 0, context: { tokens: 1000, window: 1_000_000, percent: 1 }, rateLimits: [] } }))
  on('session.messages', () => (w.rows === null ? { deny: 'no messages here' } : { value: w.rows }) as never)
  on('turn.start', (_$, e) => ({ turnId: e.turnId }))
  on('turn.complete', (_$, e) => ({ text: e.answer }))
  on('command.register', (_$, e) => ({ value: { command: e.name } }))
  on('tool.register', (_$, e) => ({ value: { tool: `mcp__workers__${e.name}` } }))
  on('agent.list', async () => {
    if (w.agentsHold !== null) await w.agentsHold
    return { value: w.agents.map(id => ({ id, description: '', type: 'general-purpose', status: 'running' })) } as never
  })
  on('ui.toast', () => ({ value: undefined }))
  on('command.run', { command: 'clear' }, () => {
    w.order.push('/clear')
    w.onClear?.()
    return { text: '' }
  })
  on('state.get', async (_$, e) => {
    if (w.stateHold !== null && e.key === 'kept') await w.stateHold
    if (w.stateFails) return { deny: 'the host holds no state' } as never
    return { value: copyOf(w.host[e.key] ?? { version: 0 }) } as never
  })
  on('state.set', (_$, e) => {
    if (w.stateFails) return { deny: 'the host holds no state' } as never
    const version = (w.host[e.key]?.version ?? 0) + 1
    w.host[e.key] = { value: copyOf(e.value), version }
    return { value: { isSet: true, version } } as never
  })
  on('env.get', (_$, e) => ({ value: w.env[e.name] }))
  on('env.set', (_$, e) => {
    if (w.envRefuses) return { value: { deny: 'not here' } }
    w.env[e.name] = String(e.value)
    return { value: {} }
  })
  on('store.get', (_$, e) => ({ value: w.stored[e.key] }))
  on('store.set', async (_$, e) => {
    w.stored[e.key] = copyOf(e.value)
    // The mod keeps its clear in the store right before it queues the /clear: held here, the /clear stands in the app's queue.
    if (w.clearHold !== null && e.key.startsWith('clear-pending:')) await w.clearHold
    return { value: undefined }
  })
  on('store.delete', (_$, e) => {
    delete w.stored[e.key]
    return { value: undefined }
  })
  on('fs.exists', (_$, e) => ({ value: Object.keys(w.files).some(known => known === slashed(e.path) || known.startsWith(`${slashed(e.path)}/`)) }))
  on('fs.read', (_$, e) => {
    const text = w.files[slashed(e.path)]
    return text === undefined ? { deny: 'ENOENT' } : { value: text }
  })
  on('fs.write', (_$, e) => {
    w.files[slashed(e.path)] = String(e.text)
    return { value: undefined }
  })
  on('fs.list', (_$, e) => {
    const path = slashed(e.path)
    const names = Object.keys(w.files).filter(known => known.startsWith(`${path}/`)).map(known => known.slice(path.length + 1))
    const entries: FsEntry[] = names.filter(name => !name.includes('/')).map(name => ({ name, kind: 'file', size: (w.files[`${path}/${name}`] ?? '').length, mtimeMs: 1, isLink: false }))
    return path === slashed(ROOT) ? { value: [] } : names.length === 0 ? { deny: 'no such folder' } : { value: entries }
  })
  on('http.fetch', (_$, e) => {
    const sent = e.init?.body
    const ok = (body: unknown): never => ({ value: { status: 200, ok: true, headers: {}, text: JSON.stringify(body) } }) as never
    const body = JSON.parse(typeof sent === 'string' ? sent : '{}') as Record<string, unknown>
    if (body.report !== undefined) w.reports.push(body.report as World['reports'][number])
    if (e.url.endsWith('/api/bridge/whoami')) return ok({ name: 'Units', role: 'worker', card: null })
    if (e.url.endsWith('/api/bridge/report')) return ok({ ok: true })
    if (e.url.endsWith('/api/bridge/take')) return ok({ messages: w.waiting.splice(0), ...(w.handover === null ? {} : { handover: w.handover }) })
    if (e.url.endsWith('/api/bridge/work')) {
      const action = String(body.action)
      if (action !== 'pause-state') {
        w.worked.push(body)
        w.order.push(action)
      }
      return ok(w.answers[action] ?? { text: '' })
    }
    if (e.url.endsWith('/api/bridge/typed')) w.order.push(`told ${JSON.stringify({ typed: body.typed, why: (body.outcome as { why?: unknown } | undefined)?.why })}`)
    return ok({})
  })
  on('prompt.submit', async (_$, e) => {
    if (e.origin.kind === 'plugin') {
      w.typed.push(e.text)
      w.order.push('prompt')
      w.onTyped?.()
      if (w.submitHold !== null) await w.submitHold
    }
    w.contexts.push([...(e.context ?? [])])
    return { text: e.text }
  })
  on('tool.call', { tool: 'Bash' }, () => ({ result: { stdout: '', stderr: '', interrupted: false, backgroundTaskId: 'bgate1' } }) as never)
  on('tool.call', { tool: 'Monitor' }, () => ({ result: { taskId: 'mgate1', timeoutMs: 10 * MIN } }) as never)
  on('tool.call', { tool: 'Read' }, () => ({ result: 'text' }) as never)
  on('tool.call', { tool: 'Write' }, async () => {
    if (w.formHold !== null) await w.formHold
    return { result: 'written' } as never
  })
  on('tool.call', { tool: 'AskUserQuestion' }, async () => {
    if (w.formHold !== null) await w.formHold
    return { result: { answers: { 'Which port?': '4320' } } } as never
  })
  return { w, clock }
}

/** Lets what the mod left running come to its end (the kit's host calls take a real moment; the clock stands still). */
async function rest(): Promise<void> {
  for (let i = 0; i < 3; i++) await new Promise<void>(resolve => { (globalThis as unknown as { setTimeout: (done: () => void, ms: number) => void }).setTimeout(resolve, 8) })
}
const said = (w: World): string[] => w.reports.map(one => (one.background ? `${one.state}+background` : one.state))
const last = (w: World): string | undefined => said(w).at(-1)
const turnEnds = (w: World): Record<string, unknown>[] => w.worked.filter(one => one.action === 'turn-ended')
const bash = ($: Engine): Promise<unknown> => $.tool.call({ tool: 'Bash', command: 'npm test', run_in_background: true } as never)

/** A copy that starts in the project as Units. */
async function started($: Engine): Promise<void> {
  await $.session.start(START)
  await rest()
}

type At = { w: World; clock: Clock }
type Play = ($: Engine, at: At) => Promise<void>
/** Two copies after each other: the second on exactly what the first left (`between` changes that on purpose). */
function copies(name: string, first: Play, then: Play, o: { between?: (from: Left) => Left; before?: Partial<World>; after?: Partial<World> } = {}): void {
  let kept: Left | null = null
  test(`${name} (the copy before)`, async ($, on) => {
    const at = stand(on, fresh(), o.before)
    await started($)
    await first($, at)
    await rest()
    kept = left(at.w, at.clock)
  })
  test(name, async ($, on) => {
    if (kept === null) throw new Error('the copy before left nothing')
    await then($, stand(on, o.between === undefined ? kept : o.between(copyOf(kept)), o.after))
  })
}
const later = (ms: number) => (from: Left): Left => ({ ...from, now: from.now + ms })
/** The record as the host would give it back, changed by a test. */
const damaged = (change: (record: Record<string, unknown>) => unknown) => (from: Left): Left => {
  const cell = from.host.kept as Cell
  return { ...from, host: { ...from.host, kept: { ...cell, value: change(cell.value as Record<string, unknown>) } } }
}
/** What a copy before 0.38.1 leaves: what its panes draw, and no record. */
const older = (from: Left): Left => {
  const { kept: _kept, ...host } = from.host
  return { ...from, host, env: {} }
}
/** A turn that starts a background command and ends. */
const waits: Play = async ($, { w }) => {
  await $.turn.start({ text: 'go', turnId: 't1' })
  await bash($)
  await $.turn.complete({ ...ENDED, turnId: 't1' })
  await rest()
  expect(last(w)).toBe('idle+background')
}
/** Pings for that long, with what they left running. */
async function pass(clock: Clock, ms: number): Promise<void> {
  await clock.advance(ms)
  await rest()
}

describe('0.38.1: a load in the same process keeps the background work that runs (2026-11-30: three waiting workers read "Stopped")', () => {
  copies('the next copy still reports background, at once and at every ping, until the note of its end', waits, async ($, { w, clock }) => {
    await started($)
    const atOnce = last(w)
    await pass(clock, 20_000)
    expect([...new Set(said(w))]).toEqual(['idle+background'])
    expect(atOnce).toBe('idle+background')
    await $.prompt.submit(NOTE('bgate1') as never)
    await $.turn.start({ text: '', turnId: 't2' })
    await $.turn.complete({ ...ENDED, turnId: 't2' })
    await rest()
    expect(last(w)).toBe('idle')
  })

  copies('its reports go on under the same run, numbered above every one of the copy before, with the word its last turn ran on', async ($, at) => {
    at.w.waiting = [{ id: 'w1', text: 'read the plan' }]
    await pass(at.clock, 5_000)
    await $.turn.start({ text: 'read the plan', turnId: 't1' })
    await $.turn.complete({ ...ENDED, turnId: 't1' })
    await pass(at.clock, 60_000)
    const { run, seq, word } = at.w.reports.at(-1) ?? { run: 0, seq: 0, word: null }
    expect(word).toBe('w1')
    at.w.files['run.json'] = JSON.stringify({ run, seq })
  }, async ($, { w }) => {
    await started($)
    const before = JSON.parse(w.files['run.json'] ?? '{}') as { run: number; seq: number }
    expect(w.reports[0]?.run).toBe(before.run)
    expect(w.reports[0]?.seq ?? 0).toBeGreaterThan(before.seq)
    expect(w.reports[0]?.word).toBe('w1')
  })

  copies('a Monitor leaves at its own deadline, also when that passes after the load', async ($, { w }) => {
    await $.turn.start({ text: 'go', turnId: 't1' })
    await $.tool.call({ tool: 'Monitor', description: 'the gate', timeout_ms: 10 * MIN, command: 'tail -f x' } as never)
    await rest()
    await $.turn.complete({ ...ENDED, turnId: 't1' })
    await rest()
    expect(last(w)).toBe('idle+background')
  }, async ($, { w, clock }) => {
    await started($)
    expect(last(w)).toBe('idle+background')
    await clock.jump(5 * MIN)
    expect(last(w)).toBe('idle')
  }, { between: later(6 * MIN) })

  copies('a Monitor whose deadline passed meanwhile is no background work any more', async ($, { w }) => {
    await $.turn.start({ text: 'go', turnId: 't1' })
    await $.tool.call({ tool: 'Monitor', description: 'the gate', timeout_ms: 10 * MIN, command: 'tail -f x' } as never)
    await rest()
    await $.turn.complete({ ...ENDED, turnId: 't1' })
    await rest()
    expect(last(w)).toBe('idle+background')
  }, async ($, { w, clock }) => {
    await started($)
    await pass(clock, 5_000)
    expect([...new Set(said(w))]).toEqual(['idle'])
  }, { between: later(11 * MIN) })

  copies('a note that came between the two copies is found in the conversation; nothing taken over stays for ever', waits, async ($, { w, clock }) => {
    await started($)
    expect(last(w)).toBe('idle+background')
    w.rows = [{ role: 'user', text: (NOTE('bgate1') as { text: string }).text, toolUses: [] }]
    await pass(clock, 5_000)
    expect(last(w)).toBe('idle')
  })

  copies('a task taken over whose end is never heard leaves after six hours', waits, async ($, { w, clock }) => {
    await started($)
    await clock.jump(359 * MIN)
    expect(last(w)).toBe('idle+background')
    await clock.jump(MIN)
    expect(last(w)).toBe('idle')
  })

  copies('... counted from the first load: a second one never begins it anew', waits, async ($, { w, clock }) => {
    await started($)
    await clock.jump(MIN)
    expect((w.host.kept?.value as { background?: unknown } | undefined)?.background).toEqual([{ id: 'bgate1', ends: 1_060_000 + 360 * MIN }])
  }, { between: from => damaged(record => ({ ...record, background: [{ id: 'bgate1', ends: 1_060_000 + 360 * MIN }] }))(later(2 * MIN)(from)) })

  copies('a new process takes nothing over: idle with nothing running, under a run of its own', waits, async ($, { w, clock }) => {
    await started($)
    await pass(clock, 5_000)
    expect([...new Set(said(w))]).toEqual(['idle'])
    expect(w.reports[0]?.run).toBe(1_060_000)
    expect(w.reports[0]?.seq).toBe(1)
  }, { between: from => later(MIN)(gone(from)) })

  // No page says that $.state is gone when the same conversation goes on in a new process. The mark in the environment is.
  copies('a record the host would give a new process too is not taken over: the process has no mark, or another one\'s', waits, async ($, { w, clock }) => {
    await started($)
    await pass(clock, 5_000)
    // Not sure (the two disagree): nothing taken over, a run of its own, and ten minutes of "it may run".
    expect([...new Set(said(w))]).toEqual(['idle+background'])
    expect(w.reports[0]?.run).toBe(1_060_000)
    await clock.jump(10 * MIN)
    expect(last(w)).toBe('idle')
    expect((w.host.kept?.value as { typedRun?: string }).typedRun).toBe(w.env.WORKERS_MOD_PROCESS)
  }, { between: from => ({ ...later(MIN)(from), env: {} }) })

  copies('where the environment may not be set, the record alone counts', waits, async ($, { w }) => {
    await started($)
    expect([...new Set(said(w))]).toEqual(['idle+background'])
    expect(w.reports[0]?.run).toBe(1_000_000)
    expect(w.env).toEqual({})
  }, { between: later(MIN), before: { envRefuses: true }, after: { envRefuses: true } })

  // Right: 0.30.0's rule (F). The old conversation's shell runs on and its note may come into the new one, but it is no work of the
  // new conversation, whose worker is free; so the load brings nothing of it back.
  copies('after a /clear (a new session in the same process) the old conversation\'s shells are not brought back', async ($, at) => {
    await waits($, at)
    await $.session.end({ reason: 'clear', sessionId: 'units', resume: { id: 'units' } } as never)
    at.w.id = 'units2'
  }, async ($, { w, clock }) => {
    await started($)
    await pass(clock, 5_000)
    expect([...new Set(said(w))]).toEqual(['idle'])
  }, { after: { id: 'units2' } })

  test('a record the host lost (a /clear may drop it) is there again at the next ping; a newer copy\'s record is never written over', async ($, on) => {
    const { w, clock } = stand(on, fresh())
    await started($)
    await waits($, { w, clock })
    const record = (): Record<string, unknown> => (w.host.kept?.value ?? {}) as Record<string, unknown>
    delete w.host.kept
    await pass(clock, 5_000)
    expect(record().background).toEqual([{ id: 'bgate1', ends: null }])
    const newer = { ...record(), copy: 99, background: [] }
    w.host.kept = { value: newer, version: 7 }
    await $.prompt.submit(NOTE('bgate1') as never)
    await pass(clock, 5_000)
    expect(w.host.kept).toEqual({ value: newer, version: 7 })
  })
})

describe('0.38.1: a load in the middle of a turn, or with a question open', () => {
  // The real case: the app loads the mod at the end of the turn, before turn.complete, which the new copy hears: 3 of 3 turns that
  // ended with the load of 2026-11-30 were never told to the board (the Advisor 15:31:25, Worker 1 15:31:54, Worker 3 15:32:11).
  copies('the turn goes on as busy, and its end is told once with its own start, its report and its message', async ($, { w, clock }) => {
    await clock.advance(1000)
    await $.turn.start({ text: 'go', turnId: 't1' })
    await bash($)
    await $.tool.call({ tool: WORK, action: 'report', id: 'B12', result: 'it is in' } as never)
    await rest()
    expect(last(w)).toBe('busy')
  }, async ($, { w, clock }) => {
    await started($)
    await pass(clock, 5_000)
    expect([...new Set(said(w))]).toEqual(['busy'])
    expect(parseChat(w.files[`${CHATS}/units.json`] ?? '')?.state).toBe('working')
    await $.turn.complete({ ...ENDED, answer: 'Done.\n\n> **For you**\n> 1. **Answer:** A or B?', turnId: 't1' })
    await rest()
    expect(last(w)).toBe('idle+background')
    expect(turnEnds(w).map(one => one.since)).toEqual([1_001_000])
    expect(String(turnEnds(w)[0]?.forYouText)).toContain('A or B?')
    // The report of its step counts: a worker without the board's sequence is looked at for its clear, as without the load.
    expect(parseChat(w.files[`${CHATS}/units.json`] ?? '')?.state).toBe('waiting')
    await $.turn.complete({ ...ENDED, turnId: 't1' })
    await rest()
    expect(turnEnds(w).length).toBe(1)
  })

  copies('also when the turn\'s end comes before the session\'s start of the new copy', async ($, { clock }) => {
    await clock.advance(1000)
    await $.turn.start({ text: 'go', turnId: 't1' })
    await bash($)
  }, async ($, { w }) => {
    await $.turn.complete({ ...ENDED, turnId: 't1' })
    await rest()
    // A report says how it stands when it goes out: the first one is the turn's, or its end's already.
    expect(last(w)).toBe('idle+background')
    expect(turnEnds(w).map(one => one.since)).toEqual([1_001_000])
    await started($)
    expect(last(w)).toBe('idle+background')
    expect(said(w)).not.toContain('idle')
  })

  copies('a report of its step in the turn still clears the chat at its end, where the mod decides that itself', async ($, at) => {
    at.w.files[`${CHATS}/list.json`] = '{ "prefix": "Game - ", "main": "Main", "afterStep": "clear" }\n'
    await $.turn.start({ text: 'go', turnId: 't1' })
    await $.tool.call({ tool: WORK, action: 'report', id: 'B12', result: 'it is in' } as never)
  }, async ($, { w }) => {
    await started($)
    await $.turn.complete({ ...ENDED, turnId: 't1' })
    await rest()
    expect(w.order.filter(one => one === 'save-log' || one === '/clear')).toEqual(['save-log', '/clear'])
    expect(w.worked.find(one => one.action === 'save-log')?.stepId).toBe('B12')
  }, { after: { answers: { 'turn-ended': { role: 'worker', text: '' }, 'save-log': { log: '.claude/chat-logs/x.txt', file: 'D:\\x.txt' } } } })

  copies('a turn whose end no copy heard: the next turn\'s start ends it, and is a start like any', async ($, { w }) => {
    await $.turn.start({ text: 'go', turnId: 't1' })
    await rest()
    expect(last(w)).toBe('busy')
  }, async ($, { w, clock }) => {
    await started($)
    await pass(clock, MIN)
    await $.turn.start({ text: 'again', turnId: 't2' })
    await $.turn.complete({ ...ENDED, turnId: 't2' })
    await rest()
    expect(last(w)).toBe('idle')
    expect(turnEnds(w).map(one => one.since)).toEqual([1_060_000])
  })

  copies('no sign of it for 15 minutes: a call with no result keeps it busy, else it is given up, and a call heard later brings it back', async $ => {
    await $.turn.start({ text: 'go', turnId: 't1' })
  }, async ($, { w, clock }) => {
    w.rows = [{ role: 'assistant', text: '', toolUses: [{ tool: 'Bash', tool_use_id: 'a', input: {} }] }]
    await started($)
    await clock.jump(16 * MIN)
    expect([...new Set(said(w))]).toEqual(['busy'])
    w.rows = [...w.rows, { role: 'user', text: '', toolUses: [] }, { role: 'assistant', text: 'Done.', toolUses: [] }]
    await clock.jump(16 * MIN)
    expect(last(w)).toBe('idle')
    expect(parseChat(w.files[`${CHATS}/units.json`] ?? '')?.state).toBe('waiting')
    await $.tool.call({ tool: 'Read', file_path: 'x' } as never)
    await rest()
    expect(last(w)).toBe('busy')
    await $.turn.complete({ ...ENDED, turnId: 't1' })
    await rest()
    expect(last(w)).toBe('idle')
    expect(turnEnds(w).map(one => one.since)).toEqual([1_000_000])
  })

  copies('a turn whose rows cannot be read is given up after six hours', async $ => {
    await $.turn.start({ text: 'go', turnId: 't1' })
  }, async ($, { w, clock }) => {
    await started($)
    await clock.jump(340 * MIN)
    expect(last(w)).toBe('busy')
    await clock.jump(20 * MIN)
    expect(last(w)).toBe('idle')
  })

  copies('an open question stays asking until the chat\'s loop goes on; its ask is closed at the turn\'s end', async ($, { w }) => {
    w.formHold = new Promise<void>(() => {})
    await $.turn.start({ text: 'go', turnId: 't1' })
    void $.tool.call(FORM as never).catch(() => undefined)
    await rest()
    expect(last(w)).toBe('asking')
  }, async ($, { w, clock }) => {
    await started($)
    expect([...new Set(said(w))]).toEqual(['asking'])
    w.rows = [{ role: 'assistant', text: '', toolUses: [{ tool: 'AskUserQuestion', tool_use_id: 'toolu_form', input: {} }] }]
    await clock.jump(40 * MIN)
    expect([...new Set(said(w))]).toEqual(['asking'])
    await $.tool.call({ tool: 'Read', file_path: 'x' } as never)
    await rest()
    expect(last(w)).toBe('busy')
    await $.turn.complete({ ...ENDED, turnId: 't1' })
    await rest()
    expect(last(w)).toBe('idle')
    expect(w.worked.filter(one => one.action === 'answered-in-chat').map(one => one.id)).toEqual(['Q7'])
  }, { before: { answers: { ask: { id: 'Q7', text: 'Q7' } } } })

  copies('a popup that stood at the load is withdrawn when its turn ends', async ($, { w, clock }) => {
    w.formHold = new Promise<void>(() => {})
    await $.turn.start({ text: 'go', turnId: 't1' })
    void $.tool.call({ tool: 'Write', tool_use_id: 'toolu_w', file_path: 'x', content: 'y' } as never).catch(() => undefined)
    await pass(clock, 2 * MIN)
    expect(last(w)).toBe('asking')
  }, async ($, { w }) => {
    await started($)
    expect([...new Set(said(w))]).toEqual(['asking'])
    await $.turn.complete({ ...ENDED, turnId: 't1' })
    await rest()
    expect(last(w)).toBe('idle')
    expect(w.worked.filter(one => one.action === 'withdraw').map(one => one.id)).toEqual(['Q9'])
  }, { before: { answers: { ask: { id: 'Q9', text: 'Q9' } } } })
})

describe('0.38.1: not sure what the copy before left: it may run, for ten minutes and no more', () => {
  const broken: [string, (from: Left) => Left][] = [
    ['a record of another kind', damaged(() => 'x')],
    ['a damaged background list', damaged(record => ({ ...record, background: [{ id: 5 }] }))],
    ['a damaged turn', damaged(record => ({ ...record, turn: 'yes' }))],
    ['a record with no run', damaged(({ run: _run, ...record }) => record)],
  ]
  for (const [what, between] of broken) {
    copies(`${what}: idle WITH background, never plain idle, then plain idle`, async $ => {
      await $.turn.start({ text: 'go', turnId: 't1' })
      await $.turn.complete({ ...ENDED, turnId: 't1' })
    }, async ($, { w, clock }) => {
      await started($)
      await clock.jump(9 * MIN)
      expect([...new Set(said(w))]).toEqual(['idle+background'])
      await pass(clock, 2 * MIN)
      expect(last(w)).toBe('idle')
    }, { between })
  }

  copies('a host that does not answer holds the start a second at most, and nothing is taken over', waits, async ($, { w, clock }) => {
    const start = $.session.start(START)
    await clock.advance(1_000)
    await start
    await pass(clock, 5_000)
    expect([...new Set(said(w))]).toEqual(['idle+background'])
    await clock.jump(10 * MIN)
    expect(last(w)).toBe('idle')
  }, { after: { stateHold: new Promise<void>(() => {}) } })

  let release = (): void => {}
  copies('a stalled app: a hook waits its deadline at most, and the turn that then begins stands, also when the look ends after it', async $ => {
    await $.turn.start({ text: 'go', turnId: 't1' })
    await $.turn.complete({ ...ENDED, turnId: 't1' })
  }, async ($, { w, clock }) => {
    const start = $.turn.start({ text: 'again', turnId: 't2' })
    await rest()
    expect(said(w)).toEqual([])
    await clock.advance(5_000)
    await start
    release()
    await started($)
    await pass(clock, 5_000)
    expect([...new Set(said(w))]).toEqual(['busy'])
    expect(w.reports.at(-1)?.run).toBe(1_000_000)
  }, { after: { stateHold: new Promise<void>(resolve => { release = resolve }), sleepHold: new Promise<void>(() => {}) } })

  copies('subagents the engine does not name in time may run, until it does', async ($, { w }) => {
    await $.turn.start({ text: 'go', turnId: 't1' })
    await $.turn.complete({ ...ENDED, turnId: 't1' })
    await rest()
    expect(last(w)).toBe('idle')
  }, async ($, { w, clock }) => {
    const start = $.session.start(START)
    await rest()
    await clock.advance(1_000)
    await start
    await rest()
    expect(said(w)[0]).toBe('idle+background')
    w.agentsHold = null
    await pass(clock, 5_000)
    expect(last(w)).toBe('idle')
  }, { after: { agentsHold: new Promise<void>(() => {}) } })

  copies('a host that refuses: the same, and the chat works on', waits, async ($, { w, clock }) => {
    await started($)
    await pass(clock, 5_000)
    expect([...new Set(said(w))]).toEqual(['idle+background'])
    await $.turn.start({ text: 'go', turnId: 't2' })
    await rest()
    expect(last(w)).toBe('busy')
    await clock.jump(10 * MIN)
    await $.turn.complete({ ...ENDED, turnId: 't2' })
    await rest()
    expect(last(w)).toBe('idle')
  }, { after: { stateFails: true } })

  // This fix's own go-live: 0.38.0 keeps no record, but wrote what its panes draw.
  const rows = [
    { role: 'assistant', text: '', toolUses: [{ tool: 'Bash', tool_use_id: 'a', input: { run_in_background: true }, result: { backgroundTaskId: 'bdone1' } }] },
    { role: 'user', text: '<task-notification>\n<task-id>bdone1</task-id>\n<status>failed</status>\n</task-notification>', toolUses: [] },
    { role: 'assistant', text: '', toolUses: [{ tool: 'Bash', tool_use_id: 'b', input: { run_in_background: true }, text: 'Command running in background with ID: bgate1. Output is being written to: x' }] },
  ]
  copies('a copy before 0.38.1 (this go-live): a task the conversation started and never saw end counts until its note', waits, async ($, { w, clock }) => {
    await started($)
    await clock.jump(30 * MIN)
    expect([...new Set(said(w))]).toEqual(['idle+background'])
    await $.prompt.submit(NOTE('bgate1') as never)
    await pass(clock, 5_000)
    expect(last(w)).toBe('idle')
  }, { between: older, after: { rows } })

  copies('... and two hours at most (its start may be an ended process\'s)', waits, async ($, { w, clock }) => {
    await started($)
    await clock.jump(119 * MIN)
    expect(last(w)).toBe('idle+background')
    await clock.jump(MIN)
    expect(last(w)).toBe('idle')
  }, { between: older, after: { rows } })

  copies('... a turn that ended with the load is told from its own event; a command\'s turn (no answer) is not', async $ => {
    await $.turn.start({ text: 'go', turnId: 't1' })
  }, async ($, { w }) => {
    await started($)
    await $.turn.complete({ ...ENDED, answer: '', turnId: 't0' })
    await rest()
    expect(turnEnds(w)).toEqual([])
    expect(last(w)).toBe('idle+background')
  }, { between: older })
  copies('... a turn that ended with the load of an older copy is told from its own event', async $ => {
    await $.turn.start({ text: 'go', turnId: 't1' })
  }, async ($, { w }) => {
    await started($)
    await $.turn.complete({ ...ENDED, durationMs: 90_000, turnId: 't1' })
    await rest()
    expect(turnEnds(w).map(one => one.since)).toEqual([910_000])
  }, { between: older })
  copies('... a tool call of the model\'s says that a turn runs after all', async $ => {
    await $.turn.start({ text: 'go', turnId: 't1' })
  }, async ($, { w }) => {
    await started($)
    expect([...new Set(said(w))]).toEqual(['idle+background'])
    await $.tool.call({ tool: 'Read', file_path: 'x' } as never)
    await rest()
    expect(last(w)).toBe('busy')
  }, { between: older })
})

describe('0.38.1: what else a load would lose goes on, and nothing is typed twice', () => {
  const ENVELOPE = { id: 'a1b2c3d4', kind: 'task', step: 'B13', clear: { step: 'B12', reportedAt: 1 }, restart: false, set: null, line: 'work: B13 is yours; run work next' }
  const SAVED = { 'save-log': { log: '.claude/chat-logs/x.txt', file: 'D:\\x.txt' } }

  /** The mod's /clear as the app runs it from its queue. */
  const MOD_CLEAR = { command: 'clear', args: '', origin: { kind: 'plugin', name: 'workers' } } as never
  /** The envelope's clear is decided and its /clear stands in the app's queue. */
  const queued: Play = async (_$, { w, clock }) => {
    w.handover = ENVELOPE
    w.clearHold = new Promise<void>(() => {})
    await pass(clock, 5_000)
    w.handover = null
    expect(w.order).toContain('save-log')
    expect(w.order).not.toContain('/clear')
  }
  /** ... and has run: the line waits for the next ping. */
  const cleared: Play = async ($, at) => {
    await queued($, at)
    at.w.onClear = () => { at.w.id = 'units2' }
    await $.command.run(MOD_CLEAR)
    await rest()
    expect(at.w.order).toContain('/clear')
    expect(at.w.typed).toEqual([])
  }

  copies('a word of the board\'s typed before is not typed again', async (_$, { w, clock }) => {
    w.waiting = [{ id: 'w1', text: 'read the plan' }]
    await pass(clock, 5_000)
    expect(w.typed).toEqual(['read the plan'])
  }, async ($, { w, clock }) => {
    await started($)
    w.waiting = [{ id: 'w1', text: 'read the plan' }, { id: 'w2', text: 'go on' }]
    await pass(clock, 5_000)
    expect(w.typed).toEqual(['go on'])
  })

  copies('two words still in the app\'s queue are both told typed when their turns start', async (_$, { w, clock }) => {
    w.waiting = [{ id: 'w1', text: 'read the plan first, please' }, { id: 'w2', text: 'then build the second part' }]
    await pass(clock, 5_000)
    expect(w.typed.length).toBe(2)
  }, async ($, { w }) => {
    await started($)
    await $.turn.start({ text: 'read the plan first, please', turnId: 't1' })
    await $.turn.complete({ ...ENDED, turnId: 't1' })
    await $.turn.start({ text: 'then build the second part', turnId: 't2' })
    await rest()
    expect(w.order.filter(one => one.startsWith('told')).map(one => (JSON.parse(one.slice(5)) as { typed: string[] }).typed)).toEqual([['w1'], ['w2']])
  }, { before: { submitHold: new Promise<void>(() => {}) } })

  copies('the asks filed of the last answer stand beside the next prompt', async ($, { w }) => {
    await $.turn.start({ text: 'go', turnId: 't1' })
    await $.turn.complete({ ...ENDED, turnId: 't1' })
    await rest()
    expect(turnEnds(w).length).toBe(1)
  }, async ($, { w }) => {
    await started($)
    await $.prompt.submit({ text: 'and now', origin: { kind: 'composer' } } as never)
    expect(w.contexts.at(-1)?.join(' ')).toContain('Q31')
    await $.prompt.submit({ text: 'and then', origin: { kind: 'composer' } } as never)
    expect(w.contexts.at(-1)?.join(' ') ?? '').not.toContain('Q31')
  }, { before: { answers: { 'turn-ended': { asked: ['Q31'], text: '' } } } })

  copies('a chat that waits for another chat\'s answer is not cleared by an envelope after the load: its line goes without', async ($, { w }) => {
    await $.turn.start({ text: 'go', turnId: 't1' })
    await $.session.send({ to: 'local_main', text: 'may I?', origin: { kind: 'model' } } as never)
    await $.tool.call({ tool: WORK, action: 'report', id: 'B12', result: 'it is in' } as never)
    await $.turn.complete({ ...ENDED, turnId: 't1' })
    await rest()
    expect(turnEnds(w).length).toBe(1)
  }, async ($, { w, clock }) => {
    await started($)
    w.handover = ENVELOPE
    await pass(clock, 5_000)
    expect(w.order.filter(one => one === '/clear' || one === 'prompt')).toEqual(['prompt'])
  }, { before: { answers: { 'turn-ended': { role: 'worker', text: '', handover: { state: 'handing', envelope: null } } } }, after: { answers: SAVED } })

  copies('a line that waits for the turn\'s end goes after the load too: its clear first; and a third copy does not type it again', async ($, { w, clock }) => {
    await $.turn.start({ text: 'go', turnId: 't1' })
    w.handover = ENVELOPE
    await pass(clock, 5_000)
    expect(w.order.filter(one => one === '/clear' || one === 'prompt')).toEqual([])
    expect((w.host.kept?.value as { held?: { envelope?: { id?: string } } }).held?.envelope?.id).toBe('a1b2c3d4')
  }, async ($, { w }) => {
    await started($)
    await $.turn.complete({ ...ENDED, turnId: 't1' })
    await rest()
    expect(w.order.filter(one => one === 'save-log' || one === '/clear')).toEqual(['save-log', '/clear'])
    expect((w.host.kept?.value as { held?: unknown }).held).toBe(null)
  }, { after: { answers: SAVED } })

  copies('a line whose step was taken meanwhile is still not typed', async ($, { w, clock }) => {
    await $.turn.start({ text: 'go', turnId: 't1' })
    w.handover = ENVELOPE
    await pass(clock, 5_000)
    w.handover = null
    await $.tool.call({ tool: WORK, action: 'take', id: 'B13' } as never)
  }, async ($, { w }) => {
    await started($)
    await $.turn.complete({ ...ENDED, turnId: 't1' })
    await rest()
    expect(w.order.filter(one => one === 'save-log' || one === '/clear' || one === 'prompt')).toEqual([])
    // The board is told why in the words it settles as delivered.
    expect(w.order.filter(one => one.startsWith('told'))).toEqual([`told ${JSON.stringify({ why: TAKEN_ALREADY_WHY })}`])
  }, { after: { answers: SAVED } })

  copies('the line after a clear that ran goes into the fresh conversation with its start\'s words, once', cleared, async ($, { w, clock }) => {
    await started($)
    await pass(clock, 5_000)
    expect(w.typed.length).toBe(1)
    expect(w.typed[0]).toContain('work: B13 is yours; run work next')
    expect(w.typed[0]).toContain('D:\\x.txt')
    expect((w.host.kept?.value as { waiting?: unknown }).waiting).toBe(null)
  }, { before: { answers: SAVED }, after: { id: 'units2' } })

  copies('a line is out of the record before it is typed: a load right then loses it, never types it twice', async ($, at) => {
    await cleared($, at)
    const { w, clock } = at
    expect((w.host.kept?.value as { waiting?: { isCleared?: boolean } }).waiting?.isCleared).toBe(true)
    const atSubmit: unknown[] = []
    w.onTyped = () => { atSubmit.push((w.host.kept?.value as { waiting?: unknown }).waiting) }
    await pass(clock, 5_000)
    expect(atSubmit).toEqual([null])
  }, async ($, { w, clock }) => {
    await started($)
    await pass(clock, 5_000)
    expect(w.typed).toEqual([])
  }, { before: { answers: SAVED }, after: { id: 'units2' } })

  copies('a /clear that a prompt came in before is let go after the load too', async ($, at) => {
    await queued($, at)
    await $.prompt.submit({ text: 'wait, one more thing', origin: { kind: 'composer' } } as never)
  }, async ($, { w }) => {
    await started($)
    const out = await $.command.run(MOD_CLEAR) as { text?: string }
    expect(out.text).toContain('Not cleared')
    expect(w.order).not.toContain('/clear')
  }, { before: { answers: SAVED } })

  copies('... and one that nothing came in before still runs, under a ticket of its own', async ($, at) => {
    await queued($, at)
    expect((at.w.host.kept?.value as { tickets?: number }).tickets).toBe(1)
  }, async ($, { w }) => {
    await started($)
    await $.command.run(MOD_CLEAR)
    expect(w.order).toContain('/clear')
    expect((w.host.kept?.value as { tickets?: number }).tickets).toBe(1)
  }, { before: { answers: SAVED } })
})

describe('0.38.1: the record and the conversation\'s rows, read by themselves', () => {
  const RECORD = {
    copy: 2, run: 5, seq: 1000, tickets: 1, typedRun: 'r', isMarked: true, report: { state: 'idle', since: 5, background: true }, word: 'w1', wordTurn: 4,
    background: [{ id: 'bgate1', ends: null }, { id: 'mgate1', ends: 99 }], turn: { since: 3, isTold: false, asked: true, reported: true, step: 'B12', more: false, entered: ['w1'] },
    forms: 1, asks: [{ id: 'Q7', text: 'Which port?' }], popups: ['Q9'], last: { answer: 'a', asked: false, ended: null, step: null },
    start: ['s'], blockAsks: ['Q1'], blockLeft: [], typed: ['w1'], held: null, waiting: null,
    takes: { count: 1, steps: [['B13', 1]], envelopes: [] }, isClearLate: true, me: { name: 'Units', role: 'worker' }, dir: 'D:/x', role: 'worker',
  }

  test('a whole record is read as it was written; what says whether the chat works must be whole', () => {
    expect(parseKept(copyOf(RECORD))).toEqual(RECORD as never)
    for (const part of ['copy', 'run', 'seq', 'tickets', 'typedRun', 'report', 'background', 'turn', 'forms']) {
      expect(parseKept({ ...RECORD, [part]: undefined }), part).toBe(null)
      expect(parseKept({ ...RECORD, [part]: 'x'.repeat(part === 'typedRun' ? 0 : 1) }), part).toBe(null)
    }
    expect(parseKept({ ...RECORD, background: [{ id: 'bgate1', ends: 'soon' }] })).toBe(null)
    expect(parseKept({ ...RECORD, report: { ...RECORD.report, state: 'asleep' } })).toBe(null)
    expect(parseKept(null)).toBe(null)
    expect(parseKept([])).toBe(null)
  })

  test('how a copy begins: both the host and the process must say the same', () => {
    const at = (raw: unknown, mark: string | null, isWritten = true): unknown => beginOf({ raw, isWritten, mark })
    expect(at(RECORD, 'r')).toEqual({ how: 'goOn', kept: RECORD })
    expect(at(RECORD, null)).toEqual({ how: 'unsure', isHere: false })
    expect(at(RECORD, 'other')).toEqual({ how: 'unsure', isHere: false })
    expect((at({ ...RECORD, isMarked: false }, null) as { how: string }).how).toBe('goOn')
    expect(at(undefined, null, false)).toEqual({ how: 'new' })
    expect(at(undefined, null)).toEqual({ how: 'unsure', isHere: true })
    expect(at({ ...RECORD, background: 7 }, 'r')).toEqual({ how: 'unsure', isHere: true })
    expect(beginOf(null)).toEqual({ how: 'unsure', isHere: false })
  })

  test('a damaged part that says nothing of that falls back alone', () => {
    const read = parseKept({ ...RECORD, asks: 'x', popups: [4], last: 7, start: null, typed: [1, 'w2'], held: { envelope: {} }, takes: 3, me: { name: 'Units', role: 'boss' }, role: 'boss', isClearLate: 1 })
    expect({ asks: read?.asks, popups: read?.popups, last: read?.last, start: read?.start, typed: read?.typed, held: read?.held, takes: read?.takes, me: read?.me, role: read?.role, isClearLate: read?.isClearLate })
      .toEqual({ asks: [], popups: [], last: null, start: [], typed: ['w2'], held: null, takes: { count: 0, steps: [], envelopes: [] }, me: null, role: null, isClearLate: false })
  })

  test('the number kept is always above the ones sent, and moves on every half block only', () => {
    let kept = 0
    const moves: number[] = []
    for (let sent = 0; sent <= 2000; sent++) {
      const next = seqAhead(sent, kept)
      if (next !== kept) moves.push(sent)
      kept = next
      expect(kept).toBeGreaterThan(sent)
    }
    expect(moves).toEqual([0, 501, 1002, 1503])
  })

  test('a note names every task that ended, a running one or one with no status is none', () => {
    const note = (id: string, status: string): string => `<task-notification>\n<task-id>${id}</task-id>\n${status === '' ? '' : `<status>${status}</status>\n`}</task-notification>`
    expect(endedTasks(note('aaa1', 'completed'))).toEqual(['aaa1'])
    expect(endedTasks([note('aaa1', 'killed'), note('bbb2', ''), note('ccc3', 'running'), note('ddd4', 'failed')].join('\n'))).toEqual(['aaa1', 'ddd4'])
    expect(endedTasks('no note')).toEqual([])
  })

  test('the rows name the tasks started and not ended, by the mod\'s own rules', () => {
    const call = (tool: string, input: unknown, result?: unknown): unknown => ({ role: 'assistant', text: '', toolUses: [{ tool, input, result }] })
    expect(backgroundIn([
      call('Bash', { run_in_background: true }, { backgroundTaskId: 'one111' }),
      call('PowerShell', {}, { backgroundTaskId: 'two222', timedOutAfterMs: 120000 }),
      call('Monitor', {}, { taskId: 'mon333', timeoutMs: 5 }),
      call('Bash', {}, { stdout: 'running in background with ID: not444' }),
      call('Read', {}, { backgroundTaskId: 'not555' }),
      call('TaskStop', { task_id: 'two222' }, 'stopped'),
      { role: 'user', text: '<task-notification><task-id>one111</task-id><status>completed</status></task-notification>' },
      // An answer that only speaks of a note ends nothing.
      { role: 'assistant', text: '<task-notification><task-id>mon333</task-id><status>completed</status></task-notification>', toolUses: [] },
    ] as never)).toEqual({ open: ['mon333'], ended: ['two222', 'one111'] })
  })

  test('a call of the newest answer with no result still runs', () => {
    const open = { role: 'assistant', toolUses: [{ tool: 'Bash', input: {} }] }
    expect(isCallOpen([open])).toBe(true)
    expect(isCallOpen([open, { role: 'user', text: '' }])).toBe(true)
    expect(isCallOpen([open, { role: 'assistant', text: 'Done.', toolUses: [] }])).toBe(false)
    expect(isCallOpen([{ role: 'assistant', toolUses: [{ tool: 'Bash', input: {}, result: {} }] }])).toBe(false)
    expect(isCallOpen([{ role: 'assistant', toolUses: [{ tool: 'Bash', input: {}, text: '' }] }])).toBe(false)
    expect(isCallOpen([])).toBe(false)
  })
})
