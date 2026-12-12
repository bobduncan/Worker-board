// 0.38.1: the app loads the mod anew inside a running process (2026-11-30, the go-live of 0.38.0). The engine then throws the old
// copy's module state away and keeps `$.state`. The kit gives every test a module of its own, so each case here is two copies
// after each other: a first test plays the copy before, and leaves what the host and the disk hold (`left`); the next test
// starts a new copy on exactly that. Nothing of the kept record is made up here but where a case says so.
import { describe, expect, mock, test as kitTest } from 'claude-code/testing'
import type { Engine, MockClock } from 'claude-code/testing'
import type { FsEntry, On } from 'claude-code'

import { GAVE_WAY_WHY, TAKEN_ALREADY_WHY } from './board'
import { BODIES } from './bodies'
import { chatText, parseChat } from './chats'
import { backgroundIn, beginOf, callsOpen, endedTasks, isCallOpen, parseKept, seqAhead } from './kept'

const ROOT = 'D:\\Work\\project'
const CHATS = 'D:/Work/project/.claude/chats'
const BOARD = 'D:/Work/project/.claude/board.json'
const WORK = 'mcp__workers__work'
const MIN = 60_000
const START = { cwd: ROOT, surface: 'desktop', isInteractive: true } as const
const ENDED = { answer: 'ok', durationMs: 1, isAborted: false, reason: 'answer' } as const
const FORM = { tool: 'AskUserQuestion', tool_use_id: 'toolu_form', questions: [{ question: 'Which port?', header: 'Port', multiSelect: false, options: [{ label: '4320', description: 'free' }, { label: '4330', description: 'taken' }] }] }
/** A call of the chat's own that takes long, and its answer when the app moves it to the background by itself. */
const LONG = 'toolu_long'
const MOVED = { stdout: '', stderr: '', interrupted: false, backgroundTaskId: 'blong1', timedOutAfterMs: 2 * MIN }
const NOTE = (id: string): unknown => ({ text: `<task-notification>\n<task-id>${id}</task-id>\n<status>completed</status>\n</task-notification>`, origin: { kind: 'task-notification' } })

type Cell = { value?: unknown; version: number }
/** What outlives a copy of the mod: the host's `$.state` and the environment (the process), the mod's store and the files (the disk), the time. */
type Left = { host: Record<string, Cell>; env: Record<string, string>; stored: Record<string, unknown>; files: Record<string, string>; now: number }
/**
 * `run`: that long awake, with a ping at least every 110 s; `sleepPc`: the PC sleeps that long (no ping), then wakes. B1645: `jump`,
 * the PC has slept that long and every clock read says so, but no ping has come yet.
 */
type Clock = MockClock & { run: (ms: number) => Promise<void>; sleepPc: (ms: number) => Promise<void>; jump: (ms: number) => void }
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
  /** What the board was told of a hand-over or a word of its. */
  told: Record<string, unknown>[]
  waiting: { id: string; text: string }[]
  handover: unknown
  /** The ids of its subagents, each with its status behind a colon when it is not running; a list that fails. */
  agents: string[]
  agentsFail: boolean
  /** What a Workflow call answers. */
  workflow: unknown
  /** What a TaskStop answers. */
  stop: unknown
  /** Holds the engine's list of subagents; every wait of the mod's own (a stalled app: the clock's bounds do not come). */
  agentsHold: Promise<void> | null
  sleepHold: Promise<void> | null
  /** Holds one reading of the clock, after `nowSkip` others went through. */
  nowHold: Promise<void> | null
  /** B1653: holds the app's compaction beneath the mod. */
  compactHold?: Promise<void> | null
  nowSkip: number
  rows: unknown[] | null
  /** Holds a read of the rows (it answers with them as they stood when it began); how many each read asked for; one of all of them fails. */
  rowsHold: Promise<void> | null
  /** B1737: every read of the rows answers late: after the first move of the test's clock that began after it (5 s at least). */
  rowsLate?: boolean
  reads: number[]
  wholeFails: boolean
  /** Holds the chat's own call LONG and a Monitor's. */
  callHold: Promise<void> | null
  /** The chat's own calls that went on to the app, by their id. */
  began: string[]
  /** Holds the board's answer about the pause, which a call's hook waits for. */
  pauseHold: Promise<void> | null
  /** Every record the mod wrote, in order. */
  wrote: Record<string, unknown>[]
  /** Holds every reading of the record; a host that refuses its whole state; one that lets no mod set the environment. */
  stateHold: Promise<void> | null
  stateFails: boolean
  /** B1645 (fix 4): only the reading of the record is refused (what the panes draw is written and read as ever). */
  keptFails?: boolean
  /** A hook's reads of the host are pinned to the moment of its first one, until its own next write (also one that misses). */
  pinned: Cell | null
  /** Holds every card write. */
  writeHold: Promise<void> | null
  /** The record's turn at each report that went out. */
  turnAtReport: unknown[]
  envRefuses: boolean
  /** B1645 (fix 5): the process will not say its environment (only `env.get` refuses). */
  envGetRefuses?: boolean
  /** B1645 (chat 1's review, 1): holds the app's end of a turn beneath the mod (its `next(e)`). */
  turnEndHold?: Promise<void> | null
  /** B1645 (chat 1's decision 2, A): holds the board's answer to one work action. */
  workHold?: { action: string; hold: Promise<void> } | null
  formHold: Promise<void> | null
  /** The app's queue: a prompt the mod types does not enter, a /clear of the mod's does not run. */
  submitHold: Promise<void> | null
  clearHold: Promise<void> | null
  onClear: (() => void) | null
  onTyped: (() => void) | null
  contexts: string[][]
  /** B1696: every stat and read of a file, in order ("stat <path>", "read <path>"). */
  fsLog: string[]
  /** B1696: a file's size and time as its stat gives them, where not its text's length and 1. */
  stats: Record<string, { size?: number; mtimeMs?: number }>
  /** B1696: holds every stat; a stat that fails; the reads of a path that fail, so many times. */
  statHold: Promise<void> | null
  statFails: boolean
  /** B1696: holds every read of a run's record. */
  recordReadHold: Promise<void> | null
  readFails: Record<string, number>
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

// A test's mod lives on in the kit for as long as one of its calls is open, and its record then lands in a later test: every copy 1
// has the same number. So (B1648):
// 1. a test ends what it started (`endWorlds`), by the calls themselves and never by a time;
// 2. a world takes no record of another test's process (`stand`, `state.set`): the running test fails, also one that would pass, and
//    names that test; with no test running any more the whole run fails (`refuse`).
// What failing would look like: a test of a later part, another one each time, finds no turn, no call or "it may run" after a load.
/** The running test: the worlds it made, with their way to let go of all they hold, and the records refused in it; `isOver`: none runs. */
let running = { name: '', isOver: true, worlds: [] as { end: () => void; clock: Clock }[], refused: [] as string[] }
/** The test each process of the mod ran in, by its mark. */
const testOf = new Map<string, string>()
/** How often the clock of a test moves on by a second at its end, for a call that waits on it. Only so that a test that leaves something open fails and does not hang. */
const END_MOVES = 60
type Open = Map<Promise<unknown>, { what: string; since: number }>

/** A record of another test's process: never only a line in the output. */
function refuse(run: unknown): void {
  const why = `The mod of another test wrote its record here, so that test leaves something running: "${testOf.get(String(run)) ?? 'a test that is not known'}" (process ${String(run)}).`
  if (!running.isOver) running.refused.push(why)
  // No test is left to fail: a rejection that nothing handles fails the whole run.
  else void Promise.reject(new Error(`${why} No test was running any more.`))
}

/** `$`, with every call of the test's that has not answered yet in `open`, by what it is and since when. */
function tracked($: Engine, open: Open): Engine {
  type Call = (...args: unknown[]) => unknown
  const noun = (of: Record<string, unknown>, name: string): unknown => new Proxy({}, {
    get: (_none, method) => {
      const call = of[method as string]
      if (typeof call !== 'function') return call
      return (...args: unknown[]): unknown => {
        const answer = (call as Call).apply(of, args)
        if (typeof (answer as Promise<unknown> | null)?.then !== 'function') return answer
        const settled: Promise<unknown> = Promise.resolve(answer).then(() => open.delete(settled), () => open.delete(settled))
        const call0 = args[0] as { tool?: unknown; tool_use_id?: unknown } | undefined
        open.set(settled, { what: [`${name}.${String(method)}`, call0?.tool, call0?.tool_use_id].filter(one => typeof one === 'string').join(' '), since: Date.now() })
        return answer
      }
    },
  })
  return new Proxy({} as Engine, {
    get: (_none, name) => {
      const of = ($ as unknown as Record<string, unknown>)[name as string]
      return typeof of === 'object' && of !== null ? noun(of as Record<string, unknown>, String(name)) : of
    },
  })
}

/** The test is done: its worlds let go of all they hold, and each call it made is waited for until it has answered. */
async function endWorlds(open: Open): Promise<void> {
  for (const world of running.worlds) world.end()
  for (let moves = 0; open.size > 0; moves += 1) {
    if (moves === END_MOVES) throw new Error(`this test leaves ${String(open.size)} calls open, so its mod would run on into later tests: ${[...open.values()].map(one => `${one.what} (open for ${String(Date.now() - one.since)} ms)`).join(', ')}`)
    for (const { clock } of running.worlds) await clock.advance(1_000)
    await rest()
  }
}

/** The kit's test, that ends what it started and fails on a record of another test's. It gets 30 s unless it says otherwise: the kit's own 5 s could end it before it says what is open. */
const test = ((name: string, ...rest: unknown[]): void => {
  const body = rest.pop() as ($: Engine, on: On) => unknown
  const run = async ($: Engine, on: On): Promise<void> => {
    const open: Open = new Map()
    running = { name, isOver: false, worlds: [], refused: [] }
    const failures: unknown[] = []
    await Promise.resolve().then(() => body(tracked($, open), on)).catch((why: unknown) => failures.push(why))
    await endWorlds(open).catch((why: unknown) => failures.push(why))
    // From here on this test cannot fail any more: what is refused now fails the run.
    running.isOver = true
    const { refused } = running
    if (refused.length > 0) throw new Error([...refused, ...failures.map(why => `Then: ${String((why as Error).message)}`)].join('\n'))
    if (failures.length > 0) throw failures[0]
  }
  ;(kitTest as unknown as (...args: unknown[]) => void)(name, ...(rest.length > 0 ? rest : [{ timeoutMs: 30_000 }]), run)
}) as unknown as typeof kitTest

function stand(on: On, from: Left, over: Partial<World> = {}): { w: World; clock: Clock } {
  let end = (): void => {}
  const ended = new Promise<void>(resolve => { end = resolve })
  /** What is held, until the test lets go of it or is over. */
  const held = (hold: Promise<void>): Promise<void> => Promise.race([hold, ended])
  /** The processes whose record this world takes: the one it was given, and each that marks itself here. */
  const processes = new Set<unknown>([(from.host.kept?.value as { typedRun?: unknown } | undefined)?.typedRun])
  // The time a test jumped over (no ping runs in it), on top of the kit's clock.
  let jumped = 0
  type Hook = (...args: unknown[]) => Promise<{ value?: unknown }>
  const onto = ((event: string, hook: Hook) => (on as unknown as (event: string, hook: Hook) => unknown)(
    event, event === 'clock.now' ? async (...args) => {
      if (w.nowHold !== null && w.nowSkip-- === 0) await held(w.nowHold)
      return { value: Number((await hook(...args)).value) + jumped }
    }
      : event === 'clock.sleep' ? async (...args) => {
        if (w.sleepHold !== null) await held(w.sleepHold)
        return hook(...args)
      } : hook)) as unknown as On
  const kit = mock.clock(onto, { now: from.now })
  /** B1737: the late reads (`rowsLate`) waiting; each answers after the first move of the clock that began after it. */
  const lateReads: (() => void)[] = []
  const advance = async (ms: number): Promise<void> => {
    const waiting = lateReads.splice(0)
    await kit.advance(ms)
    for (const answer of waiting) answer()
  }
  const clock: Clock = {
    ...kit, now: () => kit.now() + jumped, advance,
    run: async ms => {
      for (let passed = 0; passed < ms;) {
        const step = Math.min(110_000, ms - passed)
        const ping = Math.min(5_000, step)
        jumped += step - ping
        await advance(ping)
        passed += step
      }
      await rest()
    },
    sleepPc: async ms => {
      jumped += ms
      await advance(5_000)
      await rest()
    },
    jump: ms => {
      jumped += ms
    },
  }
  const w: World = {
    ...copyOf(from), id: 'units', reports: [], worked: [], answers: {}, typed: [], order: [], told: [], waiting: [], handover: null,
    agents: [], agentsFail: false, stop: { result: 'stopped' }, workflow: { result: { status: 'async_launched', taskId: 'w2wzispue', taskType: 'local_workflow' } }, agentsHold: null, sleepHold: null, nowHold: null, nowSkip: 0, rows: null, rowsHold: null, reads: [], wholeFails: false, callHold: null, began: [], pauseHold: null, wrote: [], stateHold: null, stateFails: false, pinned: null, writeHold: null, turnAtReport: [], envRefuses: false, formHold: null, submitHold: null, clearHold: null, onClear: null, onTyped: null, contexts: [], fsLog: [], stats: {}, statHold: null, statFails: false, recordReadHold: null, readFails: {}, ...over,
  }
  on('session.root', () => ({ value: ROOT }))
  on('session.id', () => ({ value: w.id }))
  on('session.surfaces', () => ({ value: [] }) as never)
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  on('session.end', (_$, e) => ({ sessionId: e.sessionId }))
  on('session.send', () => ({ isDelivered: true as const }))
  on('session.usage', () => ({ value: { startedAt: 0, context: { tokens: 1000, window: 1_000_000, percent: 1 }, rateLimits: [] } }))
  on('session.messages', async (_$, e) => {
    const newest = (e as { last?: number }).last ?? 4096
    w.reads.push(newest)
    const rows = w.rows === null || (w.wholeFails && newest === 4096) ? null : copyOf(w.rows.slice(-newest))
    if (w.rowsHold !== null) await held(w.rowsHold)
    // A late read: its look waits for it 1 s on the clock, and every move of the clock is 5 s at least (a ping), so it answers after that.
    if (w.rowsLate === true) await held(new Promise<void>(resolve => { lateReads.push(resolve) }))
    return (rows === null ? { deny: 'no messages here' } : { value: rows }) as never
  })
  on('turn.start', (_$, e) => ({ turnId: e.turnId }))
  on('turn.complete', async (_$, e) => {
    if (w.turnEndHold !== undefined && w.turnEndHold !== null) await held(w.turnEndHold)
    return { text: e.answer }
  })
  on('command.register', (_$, e) => ({ value: { command: e.name } }))
  on('tool.register', (_$, e) => ({ value: { tool: `mcp__workers__${e.name}` } }))
  on('agent.list', async () => {
    if (w.agentsHold !== null) await held(w.agentsHold)
    if (w.agentsFail) return { deny: 'no list here' } as never
    return { value: w.agents.map(one => one.split(':')).map(([id, status = 'running']) => ({ id, description: '', type: 'general-purpose', status })) } as never
  })
  on('ui.toast', () => ({ value: undefined }))
  on('session.compact', async () => {
    w.order.push('/compact')
    // B1653: a compaction the test holds (never let go: the copy is loaded anew meanwhile).
    if (w.compactHold !== undefined && w.compactHold !== null) await held(w.compactHold)
    return { messages: [{ role: 'user' as const, text: 'A summary.', toolUses: [] }], tokensBefore: 1000, tokensAfter: 10 }
  })
  on('command.run', { command: 'clear' }, () => {
    w.order.push('/clear')
    w.onClear?.()
    return { text: '' }
  })
  on('state.get', async (_$, e) => {
    if (w.stateHold !== null && e.key === 'kept') await held(w.stateHold)
    if (w.stateFails || (w.keptFails === true && e.key === 'kept')) return { deny: 'the host holds no state' } as never
    return { value: copyOf((e.key === 'kept' ? w.pinned : null) ?? w.host[e.key] ?? { version: 0 }) } as never
  })
  on('state.set', (_$, e) => {
    if (w.stateFails) return { deny: 'the host holds no state' } as never
    const run = e.key === 'kept' ? (e.value as { typedRun?: unknown }).typedRun : undefined
    if (e.key === 'kept' && !processes.has(run)) {
      refuse(run)
      return { deny: 'a record of another test' } as never
    }
    const stands = w.host[e.key]?.version ?? 0
    if (e.key === 'kept') w.pinned = null
    if (e.ifVersion !== undefined && e.ifVersion !== stands) return { value: { isSet: false, version: stands } } as never
    const version = stands + 1
    w.host[e.key] = { value: copyOf(e.value), version }
    if (e.key === 'kept') w.wrote.push(copyOf(e.value) as Record<string, unknown>)
    return { value: { isSet: true, version } } as never
  })
  on('env.get', (_$, e) => (w.envGetRefuses === true ? { deny: 'not now' } as never : { value: w.env[e.name] }))
  on('env.set', (_$, e) => {
    processes.add(e.value)
    testOf.set(String(e.value), running.name)
    if (w.envRefuses) return { value: { deny: 'not here' } }
    w.env[e.name] = String(e.value)
    return { value: {} }
  })
  on('store.get', (_$, e) => ({ value: w.stored[e.key] }))
  on('store.set', async (_$, e) => {
    w.stored[e.key] = copyOf(e.value)
    // The mod keeps its clear in the store right before it queues the /clear: held here, the /clear stands in the app's queue.
    if (w.clearHold !== null && e.key.startsWith('clear-pending:')) await held(w.clearHold)
    return { value: undefined }
  })
  on('store.delete', (_$, e) => {
    delete w.stored[e.key]
    return { value: undefined }
  })
  on('fs.exists', (_$, e) => ({ value: Object.keys(w.files).some(known => known === slashed(e.path) || known.startsWith(`${slashed(e.path)}/`)) }))
  on('fs.read', async (_$, e) => {
    const path = slashed(e.path)
    w.fsLog.push(`read ${path}`)
    if (w.recordReadHold !== null && path.includes('/workflows/')) await held(w.recordReadHold)
    const text = w.files[path]
    // The host's read refuses a file over 4 MiB.
    if ((w.stats[path]?.size ?? 0) > 4 * 1024 * 1024) return { deny: 'too large' }
    if ((w.readFails[path] ?? 0) > 0) {
      w.readFails[path] -= 1
      return { deny: 'EBUSY' }
    }
    return text === undefined ? { deny: 'ENOENT' } : { value: text }
  })
  on('fs.stat', async (_$, e) => {
    const path = slashed(e.path)
    w.fsLog.push(`stat ${path}`)
    if (w.statHold !== null) await held(w.statHold)
    const text = w.files[path]
    if (w.statFails || text === undefined) return { deny: 'ENOENT' }
    return { value: { name: path.split('/').at(-1) ?? '', kind: 'file', size: w.stats[path]?.size ?? text.length, mtimeMs: w.stats[path]?.mtimeMs ?? 1, isLink: false } }
  })
  on('fs.write', async (_$, e) => {
    if (w.writeHold !== null) await held(w.writeHold)
    w.files[slashed(e.path)] = String(e.text)
    return { value: undefined }
  })
  on('fs.list', (_$, e) => {
    const path = slashed(e.path)
    const names = Object.keys(w.files).filter(known => known.startsWith(`${path}/`)).map(known => known.slice(path.length + 1))
    const entries: FsEntry[] = names.filter(name => !name.includes('/')).map(name => ({ name, kind: 'file', size: (w.files[`${path}/${name}`] ?? '').length, mtimeMs: 1, isLink: false }))
    return path === slashed(ROOT) ? { value: [] } : names.length === 0 ? { deny: 'no such folder' } : { value: entries }
  })
  on('http.fetch', async (_$, e) => {
    const sent = e.init?.body
    const ok = (body: unknown): never => ({ value: { status: 200, ok: true, headers: {}, text: JSON.stringify(body) } }) as never
    const body = JSON.parse(typeof sent === 'string' ? sent : '{}') as Record<string, unknown>
    if (body.report !== undefined) {
      w.reports.push(body.report as World['reports'][number])
      w.turnAtReport.push((w.host.kept?.value as { turn?: unknown } | undefined)?.turn ?? null)
    }
    if (e.url.endsWith('/api/bridge/whoami')) return ok({ name: 'Units', role: 'worker', card: null })
    if (e.url.endsWith('/api/bridge/report')) return ok({ ok: true })
    if (e.url.endsWith('/api/bridge/take')) return ok({ messages: w.waiting.splice(0), ...(w.handover === null ? {} : { handover: w.handover }) })
    if (e.url.endsWith('/api/bridge/work')) {
      const action = String(body.action)
      if (w.workHold !== undefined && w.workHold !== null && w.workHold.action === action) await held(w.workHold.hold)
      if (action === 'pause-state') {
        if (w.pauseHold !== null) await held(w.pauseHold)
      } else {
        w.worked.push(body)
        w.order.push(action)
      }
      return ok(w.answers[action] ?? { text: '' })
    }
    if (e.url.endsWith('/api/bridge/typed')) w.told.push(body)
    if (e.url.endsWith('/api/bridge/typed')) w.order.push(`told ${JSON.stringify({ typed: body.typed, why: (body.outcome as { why?: unknown } | undefined)?.why })}`)
    return ok({})
  })
  on('prompt.submit', async (_$, e) => {
    if (e.origin.kind === 'plugin') {
      w.typed.push(e.text)
      w.order.push('prompt')
      w.onTyped?.()
      if (w.submitHold !== null) await held(w.submitHold)
    }
    w.contexts.push([...(e.context ?? [])])
    return { text: e.text }
  })
  on('tool.call', { tool: 'Bash' }, async (_$, e) => {
    w.began.push(e.tool_use_id)
    if (e.tool_use_id !== LONG) return { result: { stdout: '', stderr: '', interrupted: false, backgroundTaskId: 'bgate1' } } as never
    if (w.callHold !== null) await held(w.callHold)
    return { result: MOVED } as never
  })
  on('tool.call', { tool: 'Monitor' }, async () => {
    if (w.callHold !== null) await held(w.callHold)
    return { result: { taskId: 'mgate1', timeoutMs: 10 * MIN } } as never
  })
  on('tool.call', { tool: 'Workflow' }, async () => {
    if (w.callHold !== null) await held(w.callHold)
    return w.workflow as never
  })
  on('tool.call', { tool: 'TaskStop' }, () => w.stop as never)
  on('tool.call', { tool: 'Read' }, () => ({ result: 'text' }) as never)
  on('tool.call', { tool: 'Write' }, async () => {
    if (w.formHold !== null) await held(w.formHold)
    return { result: 'written' } as never
  })
  on('tool.call', { tool: 'AskUserQuestion' }, async () => {
    if (w.formHold !== null) await held(w.formHold)
    return { result: { answers: { 'Which port?': '4320' } } } as never
  })
  // B1737: a call that opens an app popup (popup.ts), held open the same way.
  on('tool.call', { tool: 'mcp__ccd_directory__change_directory' }, async () => {
    if (w.formHold !== null) await held(w.formHold)
    return { result: 'moved' } as never
  })
  running.worlds.push({ end, clock })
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
/** Copies after each other, each on exactly what the one before left (`between` changes that on purpose); the first one starts by itself. */
function chain(name: string, plays: { play: Play; between?: (from: Left) => Left; over?: () => Partial<World> }[]): void {
  let kept: Left | null = null
  plays.forEach(({ play, between, over }, at) => {
    // A busy PC takes several times as long: the kit's own 5 s would fail a right one.
    test(at === plays.length - 1 ? name : `${name} (copy ${String(at + 1)})`, { timeoutMs: 30_000 }, async ($, on) => {
      if (at > 0 && kept === null) throw new Error('the copy before left nothing')
      const from = kept ?? fresh()
      kept = null
      const stood = stand(on, between === undefined ? from : between(copyOf(from)), over?.())
      if (at === 0) await started($)
      await play($, stood)
      await rest()
      kept = left(stood.w, stood.clock)
    })
  })
}
/** Two copies after each other. */
function copies(name: string, first: Play, then: Play, o: { between?: (from: Left) => Left; before?: Partial<World>; after?: Partial<World> } = {}): void {
  chain(name, [{ play: first, over: () => o.before ?? {} }, { play: then, between: o.between, over: () => o.after ?? {} }])
}
/** The record as it stands. */
const recordOf = (w: World): Record<string, unknown> => (w.host.kept?.value ?? {}) as Record<string, unknown>
/**
 * The copy before ran on for that long (B1640: its pings kept its record's time fresh, kept.ts `KeptCopy.at`). A copy that keeps no
 * record ran meanwhile (a rollback, or the PC slept): `stale`.
 */
const later = (ms: number) => (from: Left): Left => {
  const cell = from.host.kept
  const value = cell?.value as Record<string, unknown> | undefined
  const fresh = value !== undefined && typeof value.at === 'number' ? { kept: { ...(cell as Cell), value: { ...value, at: value.at + ms } } } : {}
  return { ...from, host: { ...from.host, ...fresh }, now: from.now + ms }
}
/** B1640: that long passes and no copy writes the record (an older copy that keeps none runs, or nothing does). */
const stale = (ms: number) => (from: Left): Left => ({ ...from, now: from.now + ms })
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
    await clock.run(5 * MIN)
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

  chain('a task taken over whose end is never heard leaves after six hours', [
    { play: waits },
    { play: async $ => { await started($) } },
    { between: later(358 * MIN), play: async ($, { w, clock }) => {
      await started($)
      await clock.run(MIN)
      expect([...new Set(said(w))]).toEqual(['idle+background'])
      await clock.run(2 * MIN)
      expect(last(w)).toBe('idle')
    } },
  ])

  chain('... counted from the first load: a second one never begins it anew', [
    { play: waits },
    { play: async $ => { await started($) } },
    {
      between: later(30 * MIN),
      play: async ($, { w }) => {
        await started($)
        expect(recordOf(w).background).toEqual([{ id: 'bgate1', ends: 1_000_000 + 360 * MIN, isLimit: true }])
      },
    },
  ])

  // Point 1 of the review: a note that comes into a running turn is in no row the mod can read. So a task taken over counts only as
  // long as a guess once the turn is seen to go on over the load; one whose turn just ended, or that waits idle, keeps its six hours.
  copies('a load in the middle of a turn that goes on: a task taken over counts 45 minutes, a Monitor its own deadline', async $ => {
    await $.turn.start({ text: 'go', turnId: 't1' })
    await bash($)
    await $.tool.call({ tool: 'Monitor', description: 'the gate', timeout_ms: 10 * MIN, command: 'tail -f x' } as never)
  }, async ($, { w }) => {
    await started($)
    expect(recordOf(w).background).toEqual([{ id: 'bgate1', ends: 1_000_000 + 360 * MIN, isLimit: true }, { id: 'mgate1', ends: 1_000_000 + 10 * MIN, isLimit: false }])
    await $.tool.call({ tool: 'Read', file_path: 'x' } as never)
    await rest()
    expect(recordOf(w).background).toEqual([{ id: 'bgate1', ends: 1_000_000 + 45 * MIN, isLimit: true }, { id: 'mgate1', ends: 1_000_000 + 10 * MIN, isLimit: false }])
  })
  copies('... a turn that ended with the load keeps the six hours', async $ => {
    await $.turn.start({ text: 'go', turnId: 't1' })
    await bash($)
  }, async ($, { w }) => {
    await started($)
    await $.turn.complete({ ...ENDED, turnId: 't1' })
    await rest()
    expect(recordOf(w).background).toEqual([{ id: 'bgate1', ends: 1_000_000 + 360 * MIN, isLimit: true }])
  })

  copies('a PC that sleeps moves our limits forward, never a Monitor\'s own deadline', async ($, at) => {
    await $.turn.start({ text: 'go', turnId: 't1' })
    await $.tool.call({ tool: 'Monitor', description: 'the gate', timeout_ms: 10 * MIN, command: 'tail -f x' } as never)
    await rest()
    await bash($)
    await $.turn.complete({ ...ENDED, turnId: 't1' })
    await rest()
    expect(last(at.w)).toBe('idle+background')
  }, async ($, { w, clock }) => {
    await started($)
    await clock.run(5 * MIN)
    await clock.sleepPc(8 * 60 * MIN)
    expect(last(w)).toBe('idle+background')
    const [task, ...more] = recordOf(w).background as { id: string; ends: number }[]
    expect(more).toEqual([])
    expect(task?.id).toBe('bgate1')
    expect(task?.ends ?? 0).toBeGreaterThan(1_000_000 + (360 + 479) * MIN)
    expect(task?.ends ?? 0).toBeLessThan(1_000_000 + (360 + 482) * MIN)
  })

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
    await clock.run(10 * MIN)
    expect(last(w)).toBe('idle')
    expect((w.host.kept?.value as { typedRun?: string }).typedRun).toBe(w.env.WORKERS_MOD_PROCESS)
  }, { between: from => ({ ...later(MIN)(from), env: {} }) })

  copies('where the environment may not be set, the record alone counts', waits, async ($, { w }) => {
    await started($)
    expect([...new Set(said(w))]).toEqual(['idle+background'])
    expect(w.reports[0]?.run).toBe(1_000_000)
    expect(w.env).toEqual({})
    // B1645: nothing counted the copies: born 0 is written (never left out: no born at all is a copy's before 0.45.0).
    expect(recordOf(w).born).toBe(0)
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
    expect(record().background).toEqual([{ id: 'bgate1', ends: null, isLimit: false }])
    const newer = { ...record(), copy: 99, background: [] }
    w.host.kept = { value: newer, version: 7 }
    await $.prompt.submit(NOTE('bgate1') as never)
    await pass(clock, 5_000)
    expect(w.host.kept).toEqual({ value: newer, version: 7 })
  })

  // Point 7: a hook of the old copy reads the host as it stood when the hook began ("every get of one dispatch reads one moment").
  test('a hook of the old copy with a pinned read never writes over the newer record; one that got there is put right at the next ping', async ($, on) => {
    const { w, clock } = stand(on, fresh())
    await started($)
    await waits($, { w, clock })
    const own = copyOf(w.host.kept as Cell)
    const newer = { value: { ...(own.value as object), copy: 2, background: [] }, version: own.version + 1 }
    w.host.kept = copyOf(newer)
    w.pinned = own
    await $.prompt.submit(NOTE('bgate1') as never)
    await rest()
    expect(w.host.kept).toEqual(newer)
    expect(w.pinned).toBe(null)
  })
  copies('... a record of the old copy\'s that stands there all the same is put right at the next ping', waits, async ($, { w, clock }) => {
    const old = copyOf(w.host.kept as Cell)
    await started($)
    expect(recordOf(w).copy).toBe(2)
    w.host.kept = { value: old.value, version: (w.host.kept?.version ?? 0) + 1 }
    await pass(clock, 5_000)
    expect(recordOf(w).copy).toBe(2)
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
    // Two calls side by side, each in a row of its own: the newest is done, the one before it is not.
    w.rows = [
      { role: 'user', text: 'go', toolUses: [] },
      { role: 'assistant', text: '', toolUses: [{ tool: 'Bash', tool_use_id: 'a', input: {} }] },
      { role: 'assistant', text: '', toolUses: [{ tool: 'Read', tool_use_id: 'b', input: {}, result: 'x' }] },
      { role: 'user', text: '', toolUses: [], toolResults: [{ tool_use_id: 'b' }] },
    ]
    await started($)
    await clock.run(40 * MIN)
    expect([...new Set(said(w))]).toEqual(['busy'])
    // The call has just ended and the model writes: one quiet look is not enough, two are, three minutes apart.
    w.rows = w.rows.map(row => ((row as { toolUses: { tool_use_id?: string }[] }).toolUses[0]?.tool_use_id === 'a' ? { role: 'assistant', text: '', toolUses: [{ tool: 'Bash', tool_use_id: 'a', input: {}, result: 'x' }] } : row))
    await clock.run(4 * MIN)
    expect(last(w)).toBe('busy')
    await clock.run(6 * MIN)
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

  copies('a call that ends is a sign too: the quiet time counts from its end', async $ => {
    await $.turn.start({ text: 'go', turnId: 't1' })
  }, async ($, { w, clock }) => {
    w.rows = []
    await started($)
    let ends = (): void => {}
    w.formHold = new Promise<void>(resolve => { ends = resolve })
    const call = $.tool.call({ tool: 'Write', file_path: 'x', content: 'y' } as never)
    await clock.run(14 * MIN)
    ends()
    await call
    await rest()
    expect(last(w)).toBe('busy')
    await clock.run(10 * MIN)
    expect(last(w)).toBe('busy')
    await clock.run(10 * MIN)
    expect(last(w)).toBe('idle')
  })

  copies('a turn whose rows cannot be read is given up after six hours, a PC that slept not counted', async $ => {
    await $.turn.start({ text: 'go', turnId: 't1' })
  }, async ($, { w, clock }) => {
    await started($)
    await clock.run(5 * MIN)
    await clock.sleepPc(8 * 60 * MIN)
    await clock.run(340 * MIN)
    expect(last(w)).toBe('busy')
    await clock.run(20 * MIN)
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
    await clock.run(40 * MIN)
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

describe('0.38.1: a load while a turn is starting (the review: the record said busy with no turn)', () => {
  test('the turn is in the record before its report goes out', async ($, on) => {
    const { w } = stand(on, fresh())
    await started($)
    await $.turn.start({ text: 'go', turnId: 't1' })
    await rest()
    expect(said(w)).toEqual(['busy'])
    expect((w.turnAtReport[0] as { since?: unknown } | null)?.since).toBe(1_000_000)
  })

  copies('a load between the busy report and the card\'s write: the turn goes on, and its end is told', async ($, { w }) => {
    w.writeHold = new Promise<void>(() => {})
    void $.turn.start({ text: 'go', turnId: 't1' })
    await rest()
    expect(said(w)).toEqual(['busy'])
  }, async ($, { w }) => {
    await started($)
    expect([...new Set(said(w))]).toEqual(['busy'])
    await $.turn.complete({ ...ENDED, turnId: 't1' })
    await rest()
    expect(turnEnds(w).map(one => one.since)).toEqual([1_000_000])
  })

  const idle: Play = async ($, { w }) => {
    await $.turn.start({ text: 'go', turnId: 't1' })
    await $.turn.complete({ ...ENDED, turnId: 't1' })
    await rest()
    expect(last(w)).toBe('idle')
  }
  copies('a turn that no copy heard start: the first call of the model\'s says busy, and its end is told', idle, async ($, { w, clock }) => {
    await started($)
    expect(last(w)).toBe('idle')
    await pass(clock, 60_000)
    await $.tool.call({ tool: 'Read', file_path: 'x' } as never)
    await rest()
    expect(last(w)).toBe('busy')
    await $.turn.complete({ ...ENDED, durationMs: 60_000, turnId: 't2' })
    await rest()
    expect(last(w)).toBe('idle')
    expect(turnEnds(w).length).toBe(1)
  })
  copies('... one with no call at all: its end is told from its own event, by the time of that end', idle, async ($, { w, clock }) => {
    await started($)
    await pass(clock, 4 * MIN)
    await $.turn.complete({ ...ENDED, durationMs: 60_000, turnId: 't2' })
    await rest()
    expect(turnEnds(w).map(one => one.since)).toEqual([1_000_000 + 3 * MIN])
    // A second end tells nothing: the doubt ended with the first.
    await $.turn.complete({ ...ENDED, durationMs: 60_000, turnId: 't3' })
    await rest()
    expect(turnEnds(w).length).toBe(1)
  })

  // What ends the doubt: the chat's own turn starting or ending, a /clear, or ten minutes with no call of the model's and, by then,
  // nothing open any more.
  const doneRows = [{ role: 'user', text: 'go' }, { role: 'assistant', text: 'Done.', toolUses: [] }]
  for (const [what, between] of [['a record', undefined], ['a copy before 0.38.1', older]] as const) {
    copies(`the doubt ends after ten minutes where nothing is open (${what}): a stray call then says nothing of a turn`, idle, async ($, { w, clock }) => {
      await started($)
      await clock.run(9 * MIN)
      expect(recordOf(w).isTurnDoubted).toBe(true)
      await clock.run(2 * MIN)
      expect(recordOf(w).isTurnDoubted).toBe(false)
      await $.tool.call({ tool: 'Read', file_path: 'x' } as never)
      await rest()
      expect(last(w)).toBe('idle')
      expect(said(w)).not.toContain('busy')
    }, { between, after: { rows: doneRows } })
  }

  copies('a stray call within them (no turn runs) reads busy for ten minutes at most', idle, async ($, { w, clock }) => {
    w.rows = [{ role: 'assistant', text: 'Done.', toolUses: [] }]
    await started($)
    await pass(clock, 60_000)
    await $.tool.call({ tool: 'Read', file_path: 'x' } as never)
    await rest()
    expect(last(w)).toBe('busy')
    await clock.run(4 * MIN)
    expect(last(w)).toBe('busy')
    await clock.run(6 * MIN)
    expect(last(w)).toBe('idle')
    // Given up, and ten minutes later the doubt is over: another one says nothing.
    await clock.run(11 * MIN)
    await $.tool.call({ tool: 'Read', file_path: 'x' } as never)
    await rest()
    expect(last(w)).toBe('idle')
  })
  copies('... while a turn taken over from the record keeps its fifteen minutes', async $ => {
    await $.turn.start({ text: 'go', turnId: 't1' })
  }, async ($, { w, clock }) => {
    w.rows = [{ role: 'assistant', text: 'Done.', toolUses: [] }]
    await started($)
    await clock.run(14 * MIN)
    expect(last(w)).toBe('busy')
    await clock.run(8 * MIN)
    expect(last(w)).toBe('idle')
  })
  copies('a /clear ends the doubt', idle, async ($, { w }) => {
    await started($)
    await $.session.end({ reason: 'clear', sessionId: 'units', resume: { id: 'units' } } as never)
    await $.tool.call({ tool: 'Read', file_path: 'x' } as never)
    await rest()
    expect(said(w)).not.toContain('busy')
  })

  // The check of the repairs: a load in the middle of a turn that took none over. What is still open then keeps the doubt, so the
  // turn's next call says busy and its end is told, with the question it closes with.
  const askedRows = [{ role: 'user', text: 'go' }, { role: 'assistant', text: 'One thing first.', toolUses: [{ tool: 'AskUserQuestion', input: {} }] }]
  const answeredRows = [{ role: 'user', text: 'go' }, { role: 'assistant', text: 'One thing first.', toolUses: [{ tool: 'AskUserQuestion', input: {}, result: {} }] }]
  const inTurn: Play = async $ => {
    await $.turn.start({ text: 'go', turnId: 't1' })
  }
  const spoilt = damaged(() => 'x')
  const unmarked = (from: Left): Left => ({ ...from, env: {} })
  const open: [string, (from: Left) => Left, Partial<World>][] = [
    ['a question is open (a copy before 0.38.1)', older, { rows: askedRows }],
    ['a question is open (a damaged record)', spoilt, { rows: askedRows }],
    ['a question is open (no mark)', unmarked, { rows: askedRows }],
    ['the rows cannot be read', older, { rows: null }],
    ['a subagent runs', spoilt, { rows: doneRows, agents: ['a1'] }],
  ]
  for (const [what, between, after] of open) {
    copies(`past the ten minutes the turn is still doubted while ${what}: the next call says busy, its end is told`, inTurn, async ($, { w, clock }) => {
      await started($)
      await clock.run(25 * MIN)
      expect(said(w)).not.toContain('busy')
      // It has just ended, and the model thinks: one look finds nothing open, which is not enough (no call is open then either).
      w.rows = answeredRows
      w.agents = []
      await clock.run(3.5 * MIN)
      await $.tool.call({ tool: 'Read', file_path: 'x' } as never)
      await rest()
      expect(last(w)).toBe('busy')
      await $.turn.complete({ ...ENDED, answer: 'Done.\n\n> **For you**\n> 1. **Answer:** A or B?', durationMs: 30 * MIN, turnId: 't1' })
      await rest()
      expect(last(w)).toBe('idle')
      expect(turnEnds(w).map(one => String(one.forYouText).includes('A or B?'))).toEqual([true])
    }, { between, after })
  }
  // B1737: six hours for rows that can't be read; a question open in the rows keeps it for good (the part "B1737" below).
  copies('... and six hours from the load at most, with rows that can\'t be read', inTurn, async ($, { w, clock }) => {
    await started($)
    await clock.run(359 * MIN)
    expect(recordOf(w).isTurnDoubted).toBe(true)
    await clock.run(9 * MIN)
    expect(recordOf(w).isTurnDoubted).toBe(false)
  }, { between: older, after: { rows: null } })

  copies('a record that says busy with no turn is not sure: idle WITH background for ten minutes, and a call says busy', idle, async ($, { w, clock }) => {
    await started($)
    await clock.run(9 * MIN)
    expect([...new Set(said(w))]).toEqual(['idle+background'])
    await $.tool.call({ tool: 'Read', file_path: 'x' } as never)
    await rest()
    expect(last(w)).toBe('busy')
    await $.turn.complete({ ...ENDED, turnId: 't2' })
    await clock.run(2 * MIN)
    expect(last(w)).toBe('idle')
  }, { between: damaged(record => ({ ...record, report: { state: 'busy', since: 1_000_000, background: false } })) })
})

describe('0.38.1: no clear and no compaction goes out while a turn is doubted (it would run right after that turn)', () => {
  const WHY = 'a turn may still run: the mod was loaded anew'
  const ENVELOPE = { id: 'a1b2c3d4', kind: 'task', step: 'B13', clear: { step: 'B12', reportedAt: 1 }, restart: false, set: null, line: 'work: B13 is yours; run work next' }
  const asking = (result?: unknown): unknown[] => [{ role: 'user', text: 'go' }, { role: 'assistant', text: '', toolUses: [{ tool: 'AskUserQuestion', input: {}, ...(result === undefined ? {} : { result }) }] }]
  const cleared = (w: World): string[] => w.order.filter(one => ['save-log', '/clear', '/compact'].includes(one))
  const inTurn: Play = async $ => {
    await $.turn.start({ text: 'go', turnId: 't1' })
  }
  /** A load that took no turn over, 25 minutes ago, with a question still open in it. */
  const asked = async ($: Engine, { w, clock }: At): Promise<void> => {
    w.rows = asking()
    await started($)
    await clock.run(25 * MIN)
    expect({ said: last(w), isDoubted: recordOf(w).isTurnDoubted }).toEqual({ said: 'idle', isDoubted: true })
  }
  /** The list of chats as that copy finds it. */
  const listed = (more: string) => (from: Left): Left => older({ ...from, files: { ...from.files, [`${CHATS}/list.json`]: `{ "prefix": "Game - ", "main": "Main", ${more} }\n` } })

  copies('a hand-over: its clear is refused with that reason and stays owed, its line goes without; once the doubt has ended the next one\'s clear runs', inTurn, async ($, at) => {
    const { w, clock } = at
    await asked($, at)
    w.handover = ENVELOPE
    await pass(clock, 5_000)
    w.handover = null
    expect(cleared(w)).toEqual([])
    expect(w.typed).toEqual([ENVELOPE.line])
    // What the board gets back: at once that it was refused and why, then the outcome, with which it names the clear again later.
    const told = w.told.filter(one => one.handover === ENVELOPE.id)
    expect((told[0]?.stages as { stage?: string; why?: string }[]).map(one => [one.stage, one.why])).toEqual([['clear-refused', WHY]])
    expect(told.flatMap(one => (one.outcome === undefined ? [] : [one.outcome]))).toMatchObject([{ cleared: false, clearWhy: WHY, typed: true, background: false }])
    expect(JSON.parse(w.files[`${CHATS}/units.json`] ?? '{}')).toMatchObject({ clearNote: { why: WHY } })
    // The question is answered, and nothing more comes: the doubt ends.
    w.rows = asking({})
    await clock.run(8 * MIN)
    expect(recordOf(w).isTurnDoubted).toBe(false)
    w.handover = { ...ENVELOPE, id: 'b2c3d4e5' }
    await pass(clock, 5_000)
    expect(cleared(w)).toEqual(['save-log', '/clear'])
  }, { between: older, after: { answers: { 'save-log': { log: '.claude/chat-logs/x.txt', file: 'D:\\x.txt' } } } })

  // B1886 (B1650 remark 2, mutant P4h): a /clear is a new conversation, so the doubt ends with it, before any next turn starts. Without
  // leaveTaken in session.end the next hand-over's clear is refused as long as the doubt stands.
  copies('a /clear ends the doubt at once: the next hand-over\'s clear runs, with no turn started in between', inTurn, async ($, at) => {
    const { w, clock } = at
    await asked($, at)
    await $.session.end({ reason: 'clear', sessionId: 'units', resume: { id: 'units' } } as never)
    w.rows = [] // the new conversation holds no question
    await started($)
    expect(recordOf(w).isTurnDoubted).not.toBe(true)
    w.handover = ENVELOPE
    await pass(clock, 5_000)
    w.handover = null
    expect(cleared(w)).toEqual(['save-log', '/clear'])
  }, { between: older, after: { answers: { 'save-log': { log: '.claude/chat-logs/x.txt', file: 'D:\\x.txt' } } } })

  copies('the supervisor\'s chat: no /clear while it is doubted; its turn\'s end ends the doubt, and it is cleared as before', inTurn, async ($, at) => {
    await asked($, at)
    expect(cleared(at.w)).toEqual([])
    await $.turn.complete({ ...ENDED, durationMs: 26 * MIN, turnId: 't1' })
    await rest()
    expect(cleared(at.w)).toEqual(['/clear'])
  }, { between: listed('"supervisor": "Units"'), after: { answers: { 'turn-ended': { role: 'supervisor', text: '' } } } })

  copies('a chat compacted at rest: no /compact while it is doubted; its turn\'s end ends the doubt, and it is compacted as before', inTurn, async ($, at) => {
    await asked($, at)
    expect(cleared(at.w)).toEqual([])
    await $.turn.complete({ ...ENDED, durationMs: 26 * MIN, turnId: 't1' })
    await rest()
    expect(cleared(at.w)).toEqual(['/compact'])
  }, { between: listed('"compactAbove": 500'), after: { answers: { 'turn-ended': { role: 'advisor', text: '' } } } })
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
      await clock.run(9 * MIN)
      expect([...new Set(said(w))]).toEqual(['idle+background'])
      await pass(clock, 2 * MIN)
      expect(last(w)).toBe('idle')
    }, { between })
  }

  // The review: the second copy wrote a whole record with nothing in it, and the third read it as "idle, nothing runs".
  for (const [what, between] of [['a copy before 0.38.1', older], ['a damaged record', damaged(() => 'x')]] as const) {
    chain(`a second load while not sure (${what}): still not sure, until the first end time, and a call still says busy`, [
      { play: waits },
      { between, play: async ($, { w }) => {
        await started($)
        expect([...new Set(said(w))]).toEqual(['idle+background'])
        expect({ until: recordOf(w).unsureUntil, isDoubted: recordOf(w).isTurnDoubted }).toEqual({ until: 1_000_000 + 10 * MIN, isDoubted: true })
      } },
      { between: later(3 * MIN), play: async ($, { w, clock }) => {
        await started($)
        await clock.run(6 * MIN)
        expect([...new Set(said(w))]).toEqual(['idle+background'])
        expect(recordOf(w).unsureUntil).toBe(1_000_000 + 10 * MIN)
        await $.tool.call({ tool: 'Read', file_path: 'x' } as never)
        await rest()
        expect(last(w)).toBe('busy')
        await $.turn.complete({ ...ENDED, turnId: 't9' })
        await rest()
        expect(last(w)).toBe('idle+background')
        await clock.run(2 * MIN)
        expect(last(w)).toBe('idle')
      } },
    ])
  }
  copies('a damaged end time or doubt is not sure', waits, async ($, { w, clock }) => {
    await started($)
    await pass(clock, 5_000)
    expect([...new Set(said(w))]).toEqual(['idle+background'])
    expect(recordOf(w).unsureUntil).toBe(1_000_000 + 10 * MIN)
  }, { between: damaged(record => ({ ...record, unsureUntil: 'soon' })) })

  // ---- point 2: a host that answers late or refuses
  let answers = (): void => {}
  const silent = (): Partial<World> => ({ stateHold: new Promise<void>(resolve => { answers = resolve }) })
  /** The start of a copy whose host does not answer yet. */
  const silentStart: Play = async ($, { clock }) => {
    const start = $.session.start(START)
    await clock.advance(1_000)
    await start
    await rest()
  }
  /** The host answers everything it was asked, and whatever it is asked from now on. */
  const answer = async (w: World): Promise<void> => {
    w.stateHold = null
    answers()
    await rest()
  }
  chain('a host that answers after three seconds: until then idle with background and no record written, then everything goes on', [
    { play: waits },
    { between: later(MIN), over: silent, play: async ($, at) => {
      const { w, clock } = at
      const before = copyOf(w.host.kept)
      await silentStart($, at)
      await pass(clock, 5_000)
      expect([...new Set(said(w))]).toEqual(['idle+background'])
      expect(w.reports.at(-1)?.run).toBe(1_060_000)
      expect(w.host.kept).toEqual(before)
      expect(w.env.WORKERS_MOD_PROCESS).toBe((before?.value as { typedRun?: string }).typedRun)
      await answer(w)
      expect(w.reports.at(-1)?.run).toBe(1_000_000)
      expect(recordOf(w).copy).toBe(2)
      expect((recordOf(w).background as { id: string }[]).map(one => one.id)).toEqual(['bgate1'])
      expect(recordOf(w).unsureUntil).toBe(null)
      await clock.run(50 * MIN)
      expect(last(w)).toBe('idle+background')
      await $.prompt.submit(NOTE('bgate1') as never)
      await pass(clock, 5_000)
      expect(last(w)).toBe('idle')
    } },
  ])
  copies('a host that refuses is asked again at every ping, and its first answer decides', waits, async ($, { w, clock }) => {
    const before = copyOf(w.host.kept)
    w.stateFails = true
    await started($)
    await pass(clock, 60_000)
    expect([...new Set(said(w))]).toEqual(['idle+background'])
    expect(w.host.kept).toEqual(before)
    expect(w.reports.at(-1)?.run).toBe(1_060_000)
    w.stateFails = false
    await pass(clock, 5_000)
    expect(w.reports.at(-1)?.run).toBe(1_000_000)
    expect((recordOf(w).background as { id: string }[]).map(one => one.id)).toEqual(['bgate1'])
    expect(last(w)).toBe('idle+background')
  }, { between: later(MIN) })
  copies('a late answer that says it is a new process: nothing runs, from then on', waits, async ($, { w, clock }) => {
    w.stateFails = true
    await started($)
    await pass(clock, 5_000)
    expect([...new Set(said(w))]).toEqual(['idle+background'])
    w.stateFails = false
    await pass(clock, 5_000)
    expect(last(w)).toBe('idle')
    expect(recordOf(w).copy).toBe(1)
  }, { between: from => later(MIN)(gone(from)) })
  copies('a late answer that is not sure: the ten minutes count from it', waits, async ($, { w, clock }) => {
    w.stateFails = true
    await started($)
    await clock.run(15 * MIN)
    expect([...new Set(said(w))]).toEqual(['idle+background'])
    w.stateFails = false
    await pass(clock, 5_000)
    const until = Number(recordOf(w).unsureUntil)
    expect(until).toBeGreaterThan(1_000_000 + 24 * MIN)
    await clock.run(9 * MIN)
    expect(last(w)).toBe('idle+background')
    await clock.run(2 * MIN)
    expect(last(w)).toBe('idle')
  }, { between: damaged(() => 'x') })
  copies('a host that never answers: 45 minutes, then what this copy knows itself; never a record', waits, async ($, { w, clock }) => {
    const before = copyOf(w.host.kept)
    w.stateFails = true
    await started($)
    await clock.run(44 * MIN)
    expect([...new Set(said(w))]).toEqual(['idle+background'])
    await clock.run(2 * MIN)
    expect(last(w)).toBe('idle')
    expect(w.host.kept).toEqual(before)
  })

  // What this copy saw before the answer is newer than the record: none of it is undone by the late answer.
  const busy: Play = async $ => {
    await $.turn.start({ text: 'go', turnId: 't1' })
    await bash($)
  }
  chain('a late answer after this copy\'s own turn: no turn of the record\'s is running, its task goes on', [
    { play: busy },
    { over: silent, play: async ($, at) => {
      await silentStart($, at)
      await $.turn.start({ text: 'next', turnId: 't2' })
      await rest()
      expect(last(at.w)).toBe('busy')
      await $.turn.complete({ ...ENDED, turnId: 't2' })
      await rest()
      await answer(at.w)
      expect(last(at.w)).toBe('idle+background')
      expect(recordOf(at.w).turn).toBe(null)
      expect((recordOf(at.w).background as { id: string }[]).map(one => one.id)).toEqual(['bgate1'])
      await $.turn.complete({ ...ENDED, turnId: 't1' })
      await rest()
      expect(turnEnds(at.w).length).toBe(1)
    } },
  ])
  chain('a late answer while this copy\'s own turn runs: busy stands, with that turn\'s start', [
    { play: busy },
    { over: silent, play: async ($, at) => {
      await silentStart($, at)
      await at.clock.advance(1_000)
      await $.turn.start({ text: 'next', turnId: 't2' })
      await rest()
      await answer(at.w)
      expect(last(at.w)).toBe('busy')
      expect((recordOf(at.w).turn as { since?: number } | null)?.since).toBe(1_002_000)
      await $.turn.complete({ ...ENDED, turnId: 't2' })
      await rest()
      expect(turnEnds(at.w).map(one => one.since)).toEqual([1_002_000])
    } },
  ])
  chain('a late answer after the end of the turn the load came with: told once, from its own event, and not running again', [
    { play: busy },
    { over: silent, play: async ($, at) => {
      await silentStart($, at)
      await $.turn.complete({ ...ENDED, durationMs: 500, turnId: 't1' })
      await rest()
      expect(turnEnds(at.w).length).toBe(1)
      await answer(at.w)
      expect(last(at.w)).toBe('idle+background')
      expect(recordOf(at.w).turn).toBe(null)
      expect(turnEnds(at.w).length).toBe(1)
    } },
  ])
  chain('a late answer after a call of the turn it names: that very turn, with its own start and its report', [
    { play: async ($, at) => {
      await busy($, at)
      await $.tool.call({ tool: WORK, action: 'report', id: 'B12', result: 'it is in' } as never)
    } },
    { over: silent, play: async ($, at) => {
      await silentStart($, at)
      await pass(at.clock, 5_000)
      await $.tool.call({ tool: 'Read', file_path: 'x' } as never)
      await rest()
      expect(last(at.w)).toBe('busy')
      await answer(at.w)
      expect(recordOf(at.w).turn).toMatchObject({ since: 1_000_000, reported: true, step: 'B12' })
      expect(recordOf(at.w).forms).toBe(0)
    } },
  ])
  chain('... and a question of it that was open has closed by that call', [
    { play: async ($, { w }) => {
      w.formHold = new Promise<void>(() => {})
      await $.turn.start({ text: 'go', turnId: 't1' })
      void $.tool.call(FORM as never).catch(() => undefined)
      await rest()
      expect(last(w)).toBe('asking')
    } },
    { over: silent, play: async ($, at) => {
      await silentStart($, at)
      await $.tool.call({ tool: 'Read', file_path: 'x' } as never)
      await rest()
      await answer(at.w)
      expect(last(at.w)).toBe('busy')
      expect(recordOf(at.w)).toMatchObject({ forms: 0, turn: { since: 1_000_000 } })
    } },
  ])
  chain('a late answer after the note of a task\'s end: the task stays ended', [
    { play: waits },
    { over: silent, play: async ($, at) => {
      await silentStart($, at)
      await $.prompt.submit(NOTE('bgate1') as never)
      await rest()
      await answer(at.w)
      expect(last(at.w)).toBe('idle')
      expect(recordOf(at.w).background).toEqual([])
    } },
  ])
  chain('a late answer after a prompt: the last turn\'s context is over, the words for the next prompt are not', [
    { over: () => ({ answers: { 'turn-ended': { asked: ['Q31'], text: '' } } }), play: async ($, { w }) => {
      await $.turn.start({ text: 'go', turnId: 't1' })
      await $.turn.complete({ ...ENDED, turnId: 't1' })
      await rest()
      expect(recordOf(w).last).toMatchObject({ answer: 'ok' })
    } },
    { over: silent, play: async ($, at) => {
      await silentStart($, at)
      await $.prompt.submit({ text: 'and now', origin: { kind: 'composer' } } as never)
      await answer(at.w)
      expect(recordOf(at.w).last).toBe(null)
      await $.prompt.submit({ text: 'and then', origin: { kind: 'composer' } } as never)
      expect(at.w.contexts.at(-1)?.join(' ')).toContain('Q31')
    } },
  ])
  chain('a late answer after a /clear brings nothing of the old conversation back, and leaves nothing not sure', [
    { play: busy },
    { over: silent, play: async ($, at) => {
      await silentStart($, at)
      await $.session.end({ reason: 'clear', sessionId: 'units', resume: { id: 'units' } } as never)
      at.w.id = 'units2'
      await answer(at.w)
      await pass(at.clock, 5_000)
      expect(recordOf(at.w)).toMatchObject({ background: [], turn: null, forms: 0, unsureUntil: null, run: 1_000_000 })
      expect(last(at.w)).toBe('idle')
    } },
  ])
  chain('... a late answer that is not sure says nothing of the conversation after a /clear', [
    { play: waits },
    { between: older, over: () => ({ ...silent(), rows: [{ role: 'assistant', text: '', toolUses: [{ tool: 'Bash', tool_use_id: 'b', input: {}, result: { backgroundTaskId: 'bgate1' } }] }] }), play: async ($, at) => {
      await silentStart($, at)
      await $.session.end({ reason: 'clear', sessionId: 'units', resume: { id: 'units' } } as never)
      at.w.id = 'units2'
      await answer(at.w)
      await pass(at.clock, 5_000)
      expect(recordOf(at.w)).toMatchObject({ background: [], unsureUntil: null })
    } },
  ])
  chain('a word typed before the late answer is this process\'s: it is told typed when its turn starts, after another one', [
    { play: async () => {} },
    { over: () => ({ ...silent(), submitHold: new Promise<void>(() => {}) }), play: async ($, at) => {
      await silentStart($, at)
      at.w.waiting = [{ id: 'w1', text: 'read the plan first, please' }]
      await pass(at.clock, 5_000)
      expect(at.w.typed.length).toBe(1)
      await answer(at.w)
      await $.turn.start({ text: 'something the person typed', turnId: 't1' })
      await $.turn.complete({ ...ENDED, turnId: 't1' })
      await $.turn.start({ text: 'read the plan first, please', turnId: 't2' })
      await rest()
      expect(at.w.order.filter(one => one.startsWith('told')).map(one => (JSON.parse(one.slice(5)) as { typed: string[] }).typed)).toEqual([['w1']])
    } },
  ])
  chain('... and a word the copy before typed is not judged by a turn before the answer', [
    { over: () => ({ submitHold: new Promise<void>(() => {}) }), play: async (_$, { w, clock }) => {
      w.waiting = [{ id: 'w1', text: 'read the plan first, please' }]
      await pass(clock, 5_000)
    } },
    { over: silent, play: async ($, at) => {
      await silentStart($, at)
      await $.turn.start({ text: 'something the person typed', turnId: 't1' })
      await $.turn.complete({ ...ENDED, turnId: 't1' })
      await rest()
      await answer(at.w)
      await $.turn.start({ text: 'read the plan first, please', turnId: 't2' })
      await rest()
      expect(at.w.order.filter(one => one.startsWith('told')).map(one => (JSON.parse(one.slice(5)) as { typed: string[] }).typed)).toEqual([['w1']])
    } },
  ])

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

  // This fix's own go-live: 0.38.0 keeps no record, but wrote what its panes draw.
  const rows = [
    { role: 'assistant', text: '', toolUses: [{ tool: 'Bash', tool_use_id: 'a', input: { run_in_background: true }, result: { backgroundTaskId: 'bdone1' } }] },
    { role: 'user', text: '<task-notification>\n<task-id>bdone1</task-id>\n<status>failed</status>\n</task-notification>', toolUses: [] },
    { role: 'assistant', text: '', toolUses: [{ tool: 'Bash', tool_use_id: 'b', input: { run_in_background: true }, text: 'Command running in background with ID: bgate1. Output is being written to: x' }] },
  ]
  copies('a copy before 0.38.1 (this go-live): a task the conversation started and never saw end counts until its note', waits, async ($, { w, clock }) => {
    await started($)
    expect(recordOf(w).background).toEqual([{ id: 'bgate1', ends: 1_000_000 + 45 * MIN, isLimit: true }])
    await clock.run(30 * MIN)
    expect([...new Set(said(w))]).toEqual(['idle+background'])
    await $.prompt.submit(NOTE('bgate1') as never)
    await pass(clock, 5_000)
    expect(last(w)).toBe('idle')
  }, { between: older, after: { rows } })

  // A note that came into a running turn is in no row the mod can read (the app keeps it as an attachment): the task then counts
  // as long as one that runs.
  copies('... and 45 minutes at most: its end note may have come into a turn, and is then in no row the mod can read', waits, async ($, { w, clock }) => {
    await started($)
    await clock.run(44 * MIN)
    expect(last(w)).toBe('idle+background')
    await clock.run(2 * MIN)
    expect(last(w)).toBe('idle')
  }, { between: older, after: { rows } })

  const monitor = (timeoutMs: number, persistent = false): unknown[] => [
    { role: 'assistant', text: '', toolUses: [{ tool: 'Monitor', tool_use_id: 'm', input: {}, result: { taskId: 'mgate1', timeoutMs, persistent } }] },
  ]
  for (const [what, rowsOf, minutes] of [['its own deadline', monitor(20 * MIN), 20], ['30 minutes at most', monitor(90 * MIN), 30], ['a persistent one 30 minutes', monitor(0, true), 30]] as const) {
    copies(`... a Monitor counts ${what}`, waits, async ($, { w, clock }) => {
      await started($)
      expect(recordOf(w).background).toEqual([{ id: 'mgate1', ends: 1_000_000 + minutes * MIN, isLimit: false }])
      await clock.run((minutes - 1) * MIN)
      expect(last(w)).toBe('idle+background')
      await clock.run(2 * MIN)
      expect(last(w)).toBe('idle')
    }, { between: older, after: { rows: rowsOf } })
  }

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

describe('B1647: a call that runs at the load and then starts background work (no copy that goes on hears it end)', () => {
  type Part = Record<string, unknown>
  const go = { role: 'user', text: 'go', toolUses: [] }
  const done = { role: 'assistant', text: 'Done.', toolUses: [] }
  /** A call's own row, with what it answered (nothing: it runs). */
  const call = (id: string, answer: Part = {}, tool = 'Bash'): Part => ({ role: 'assistant', text: '', toolUses: [{ tool, tool_use_id: id, input: { command: 'npm test' }, ...answer }] })
  const moved = call(LONG, { result: MOVED })
  const note = (id: string): Part => ({ role: 'user', text: (NOTE(id) as { text: string }).text, toolUses: [] })
  const many = (count: number): Part[] => Array.from({ length: count }, (_one, at) => ({ role: 'assistant', text: `more ${String(at)}`, toolUses: [] }))
  const tasks = (w: World): { id: string; ends: number | null }[] => recordOf(w).background as { id: string; ends: number | null }[]
  const taskIds = (w: World): string[] => tasks(w).map(one => one.id)
  const open = (w: World): { id: string; ends: number | null }[] => (recordOf(w).calls as { open: { id: string; ends: number | null }[] }).open
  const isLeft = (w: World): unknown => ({ calls: open(w), tasks: taskIds(w), said: last(w) })
  const NOTHING = { calls: [], tasks: [], said: 'idle' }

  /** A turn whose call still runs when the copy is gone; `first`: what the turn does before it. */
  const runs = (tool = 'Bash', first: Play = async () => {}): Play => async ($, at) => {
    await $.turn.start({ text: 'go', turnId: 't1' })
    await first($, at)
    at.w.callHold = new Promise<void>(() => {})
    void $.tool.call({ tool, tool_use_id: LONG, command: 'npm test' } as never).catch(() => undefined)
    await rest()
    expect(last(at.w)).toBe('busy')
  }
  const endTurn = async ($: Engine): Promise<void> => {
    await $.turn.complete({ ...ENDED, turnId: 't1' })
    await rest()
  }
  /** The next copy starts while the call runs. */
  const startsIn: Play = async ($, { w }) => {
    w.rows = [go, call(LONG)]
    await started($)
  }

  const taken: [string, Play | undefined, string[]][] = [['no task taken over', undefined, []], ['a task taken over', async $ => { await bash($) }, ['bgate1']]]
  for (const [what, first, before] of taken) {
    copies(`the app moves the command to the background after the load, and the turn ends (${what}): idle with background from the first report on`, runs('Bash', first), async ($, at) => {
      const { w, clock } = at
      await startsIn($, at)
      w.rows = [go, moved, done]
      await endTurn($)
      expect(said(w).filter(one => one.startsWith('idle'))[0]).toBe('idle+background')
      expect(taskIds(w)).toEqual([...before, 'blong1'])
      expect(tasks(w).at(-1)).toEqual({ id: 'blong1', ends: 1_000_000 + 45 * MIN, isLimit: true } as never)
      expect(open(w)).toEqual([])
      for (const id of before) await $.prompt.submit(NOTE(id) as never)
      await clock.run(20 * MIN)
      expect(said(w)).not.toContain('idle')
      await $.prompt.submit(NOTE('blong1') as never)
      await pass(clock, 5_000)
      expect(last(w)).toBe('idle')
    })
  }

  for (const [what, between] of [['a copy before 0.38.1', older], ['a damaged record', damaged(() => 'x')]] as const) {
    copies(`... after an unsure start too (${what}): the call with no result in its one read`, runs(), async ($, at) => {
      const { w, clock } = at
      await startsIn($, at)
      expect(open(w)).toEqual([{ id: LONG, ends: 1_000_000 + 360 * MIN }])
      w.rows = [go, moved, done]
      await endTurn($)
      expect(taskIds(w)).toEqual(['blong1'])
      await clock.run(44 * MIN)
      expect([...new Set(said(w))]).toEqual(['idle+background'])
      await clock.run(2 * MIN)
      expect(last(w)).toBe('idle')
    }, { between })
  }
  copies('... where a call in the rows that had not begun yet is this copy\'s own from its start on', async $ => {
    await $.turn.start({ text: 'go', turnId: 't1' })
  }, async ($, at) => {
    const { w } = at
    await startsIn($, at)
    expect(open(w)).toEqual([{ id: LONG, ends: 1_000_000 + 360 * MIN }])
    w.callHold = new Promise<void>(() => {})
    void $.tool.call({ tool: 'Bash', tool_use_id: LONG, command: 'npm test' } as never).catch(() => undefined)
    await rest()
    expect(open(w)).toEqual([{ id: LONG, ends: null }])
  }, { between: older })

  chain('... and one this copy heard begin before a late host answer is its own too', [
    { play: async $ => { await $.turn.start({ text: 'go', turnId: 't1' }) } },
    { between: older, over: () => silent(), play: async ($, at) => {
      const { w } = at
      w.rows = [go, call(LONG)]
      await silentStart($, at)
      w.callHold = new Promise<void>(() => {})
      void $.tool.call({ tool: 'Bash', tool_use_id: LONG, command: 'npm test' } as never).catch(() => undefined)
      await rest()
      await answer(w)
      expect(open(w)).toEqual([{ id: LONG, ends: null }])
    } },
  ])

  // ---- which calls ran at the load: the record says so
  test('the record names such a call while it runs, and its task from its end on: no record between has neither', async ($, on) => {
    on('tool.call', { tool: 'PowerShell' }, () => ({ result: MOVED }) as never)
    const { w } = stand(on, fresh())
    await started($)
    for (const [tool, id] of [['Bash', 'blong1'], ['PowerShell', 'blong1'], ['Monitor', 'mgate1']] as const) {
      await $.turn.start({ text: 'go', turnId: tool })
      await rest()
      w.wrote = []
      await $.tool.call({ tool, tool_use_id: LONG, command: 'npm test' } as never)
      await rest()
      const seen = w.wrote.map(one => ({ open: (one.calls as { open: { id: string }[] }).open.map(of => of.id), tasks: (one.background as { id: string }[]).map(of => of.id) }))
      expect(seen[0]).toEqual({ open: [LONG], tasks: [] })
      expect(seen.at(-1)).toEqual({ open: [], tasks: [id] })
      expect(seen.every(one => one.open.length + one.tasks.length > 0)).toBe(true)
      await $.turn.complete({ ...ENDED, turnId: tool })
      await $.prompt.submit(NOTE(id) as never)
      await rest()
    }
    // A tool that starts no background work is in no record.
    await $.turn.start({ text: 'go', turnId: 'read' })
    await rest()
    w.wrote = []
    await $.tool.call({ tool: 'Read', tool_use_id: 'toolu_read', file_path: 'x' } as never)
    await rest()
    expect(w.wrote).toEqual([])
  })

  copies('a call whose hook still waits for the board\'s pause answer is in the record already', async ($, { w }) => {
    await $.turn.start({ text: 'go', turnId: 't1' })
    w.pauseHold = new Promise<void>(() => {})
    void $.tool.call({ tool: 'Bash', tool_use_id: LONG, command: 'npm test' } as never).catch(() => undefined)
    await rest()
    expect({ began: w.began, calls: open(w) }).toEqual({ began: [], calls: [{ id: LONG, ends: null }] })
  }, async ($, at) => {
    const { w, clock } = at
    await startsIn($, at)
    w.rows = [go, moved, done]
    await endTurn($)
    await pass(clock, 5_000)
    expect(taskIds(w)).toEqual(['blong1'])
    expect(said(w)).not.toContain('idle')
  })
  test('a call that is refused leaves the record', async ($, on) => {
    const { w } = stand(on, fresh(), { answers: { 'pause-state': { state: 'pausing', since: 1, forChat: { mustStop: true, holds: [] }, resumeList: [] } } })
    await started($)
    await $.turn.start({ text: 'go', turnId: 't1' })
    await rest()
    w.wrote = []
    const out = await $.tool.call({ tool: 'Bash', tool_use_id: LONG, command: 'npm test' } as never) as { deny?: string }
    await rest()
    expect({ isDenied: String(out.deny).includes('did not run'), began: w.began, calls: open(w) }).toEqual({ isDenied: true, began: [], calls: [] })
    expect(w.wrote.some(one => (one.calls as { open: unknown[] }).open.length === 1)).toBe(true)
  })

  let answers = (): void => {}
  const silent = (): Partial<World> => ({ stateHold: new Promise<void>(resolve => { answers = resolve }) })
  const silentStart: Play = async ($, { clock }) => {
    const start = $.session.start(START)
    await clock.advance(1_000)
    await start
    await rest()
  }
  const answer = async (w: World): Promise<void> => {
    w.stateHold = null
    answers()
    await rest()
  }
  chain('a late host answer names a call that began in this copy: it is this copy\'s own', [
    { play: async $ => { await $.turn.start({ text: 'go', turnId: 't1' }) } },
    { between: older, play: async ($, at) => {
      await startsIn($, at)
      expect(open(at.w)).toEqual([{ id: LONG, ends: 1_000_000 + 360 * MIN }])
    } },
    { over: silent, play: async ($, at) => {
      const { w } = at
      await silentStart($, at)
      w.callHold = new Promise<void>(() => {})
      void $.tool.call({ tool: 'Bash', tool_use_id: LONG, command: 'npm test' } as never).catch(() => undefined)
      await rest()
      await answer(w)
      expect(open(w)).toEqual([{ id: LONG, ends: null }])
    } },
  ])
  // Finding 2 of the core review: the ten minutes of a call that then began in that copy stood in the record for a later load.
  chain('the ten minutes go with their calls: a later load\'s call has its own', [
    { play: async $ => { await $.turn.start({ text: 'go', turnId: 't1' }) } },
    { between: older, play: async ($, at) => {
      const { w, clock } = at
      w.rows = [go, call('toolu_write', {}, 'Write'), call(LONG)]
      await started($)
      await pass(clock, 5_000)
      expect((recordOf(w).calls as { until: number | null }).until).toBe(1_005_000 + 10 * MIN)
      w.callHold = new Promise<void>(() => {})
      void $.tool.call({ tool: 'Bash', tool_use_id: LONG, command: 'npm test' } as never).catch(() => undefined)
      await rest()
      expect(recordOf(w).calls).toEqual({ open: [{ id: LONG, ends: null }], until: null, ended: [] })
    } },
    { between: later(60 * MIN), play: async ($, { w, clock }) => {
      await started($)
      await endTurn($)
      await clock.run(9 * MIN)
      expect(last(w)).toBe('idle+background')
      expect(said(w)).not.toContain('idle')
      await clock.run(2 * MIN)
      expect(last(w)).toBe('idle')
    } },
  ])
  copies('... also where the record still names that time beside this copy\'s own call alone', runs(), async ($, { w, clock }) => {
    await started($)
    await endTurn($)
    await clock.run(9 * MIN)
    expect(last(w)).toBe('idle+background')
    expect(said(w)).not.toContain('idle')
  }, { between: damaged(record => ({ ...record, calls: { ...(record.calls as object), until: 5 } })) })

  // Finding 3: calls side by side are normal.
  const TWO = 'toolu_two'
  const two = (answered: Part = {}): Part => call(TWO, answered, 'Monitor')
  const twoDone = two({ result: { taskId: 'mtwo22', timeoutMs: 20 * MIN } })
  const runsTwo: Play = async ($, at) => {
    await runs()($, at)
    void $.tool.call({ tool: 'Monitor', tool_use_id: TWO, command: 'npm test' } as never).catch(() => undefined)
    await rest()
    expect(open(at.w).map(one => one.id)).toEqual([LONG, TWO])
  }
  copies('two calls run at the load: the result of one is read while the other runs, and each counts by itself', runsTwo, async ($, at) => {
    const { w, clock } = at
    w.rows = [go, call(LONG), two()]
    await started($)
    w.rows = [go, moved, two()]
    await pass(clock, 5_000)
    expect({ tasks: taskIds(w), calls: open(w).map(one => one.id) }).toEqual({ tasks: ['blong1'], calls: [TWO] })
    await $.prompt.submit(NOTE('blong1') as never)
    await pass(clock, 5_000)
    expect(taskIds(w)).toEqual([])
    w.rows = [go, moved, twoDone, done]
    await endTurn($)
    await pass(clock, 5_000)
    expect({ tasks: taskIds(w), calls: open(w), said: last(w) }).toEqual({ tasks: ['mtwo22'], calls: [], said: 'idle+background' })
  })
  copies('... only one of them over 60 rows back: both are found', runsTwo, async ($, { w, clock }) => {
    w.rows = [go, call(LONG), two()]
    await started($)
    w.rows = [go, moved, ...many(70), twoDone, done]
    await endTurn($)
    await pass(clock, 5_000)
    expect({ tasks: taskIds(w).sort(), calls: open(w), until: recordOf(w).unsureUntil }).toEqual({ tasks: ['blong1', 'mtwo22'], calls: [], until: null })
  })
  chain('a late host answer, after the turn\'s end: never plain idle, and the task counts (over 60 rows later)', [
    { play: runs() },
    { over: silent, play: async ($, at) => {
      const { w, clock } = at
      w.rows = [go, moved, ...many(70), done]
      await silentStart($, at)
      await endTurn($)
      await answer(w)
      await pass(clock, 5_000)
      expect(taskIds(w)).toEqual(['blong1'])
      await clock.run(30 * MIN)
      expect(said(w)).not.toContain('idle')
    } },
  ])
  chain('... and one whose end this copy heard before that answer does not', [
    { play: runs() },
    { over: silent, play: async ($, at) => {
      const { w, clock } = at
      w.rows = [go, moved, done]
      await silentStart($, at)
      await $.prompt.submit(NOTE('blong1') as never)
      await endTurn($)
      await answer(w)
      await pass(clock, 5_000)
      expect(isLeft(w)).toEqual(NOTHING)
    } },
  ])
  // Two gaps the check of B1647 found (no change of the mod for them).
  chain('a task whose end was heard is not counted, also when another call begins after that, both before a late host answer', [
    { play: runs() },
    { over: silent, play: async ($, at) => {
      const { w, clock } = at
      w.rows = [go, moved, done]
      await silentStart($, at)
      await $.prompt.submit(NOTE('blong1') as never)
      await $.tool.call({ tool: 'Bash', tool_use_id: 'toolu_other', command: 'ls' } as never).catch(() => undefined)
      await endTurn($)
      await answer(w)
      await pass(clock, 5_000)
      expect(taskIds(w)).toEqual(['bgate1'])
    } },
  ])
  chain('a late unsure start finds this copy\'s own task in the rows: it keeps counting, without the 45 minutes of a guess', [
    { play: async $ => { await $.turn.start({ text: 'go', turnId: 't1' }) } },
    { between: older, over: silent, play: async ($, at) => {
      const { w, clock } = at
      await silentStart($, at)
      await bash($)
      await endTurn($)
      w.rows = [go, call('toolu_own', { result: { backgroundTaskId: 'bgate1' } }), done]
      await answer(w)
      expect(tasks(w)).toEqual([{ id: 'bgate1', ends: null, isLimit: false } as never])
      await clock.run(46 * MIN)
      expect({ tasks: taskIds(w), said: last(w) }).toEqual({ tasks: ['bgate1'], said: 'idle+background' })
    } },
  ])

  copies('over 60 rows after the call: found at the turn\'s end by one read of the whole conversation, none while the turn runs', runs(), async ($, at) => {
    const { w, clock } = at
    await startsIn($, at)
    w.rows = [go, moved, ...many(70)]
    w.reads = []
    await pass(clock, 20_000)
    expect([...new Set(w.reads)]).toEqual([60])
    w.reads = []
    await endTurn($)
    expect(w.reads).toEqual([60, 4096])
    expect(taskIds(w)).toEqual(['blong1'])
    await pass(clock, 20_000)
    expect(w.reads).toEqual([60, 4096])
    expect(said(w)).not.toContain('idle')
  })
  copies('read at a ping of the turn itself, so a compaction before its end loses nothing', runs(), async ($, at) => {
    const { w, clock } = at
    await startsIn($, at)
    w.rows = [go, moved]
    await pass(clock, 5_000)
    expect(taskIds(w)).toEqual(['blong1'])
    expect([...new Set(said(w))]).toEqual(['busy'])
    w.rows = [{ role: 'user', text: 'A summary.', toolUses: [] }, done]
    await endTurn($)
    expect(last(w)).toBe('idle+background')
  })
  copies('a call the whole conversation does not name any more: ten minutes of "it may run", read once', runs(), async ($, at) => {
    const { w, clock } = at
    await startsIn($, at)
    w.rows = [{ role: 'user', text: 'A summary.', toolUses: [] }, done]
    await endTurn($)
    expect(open(w)).toEqual([])
    expect(recordOf(w).unsureUntil).toBe(1_000_000 + 10 * MIN)
    w.reads = []
    await clock.run(9 * MIN)
    expect(w.reads.filter(one => one === 4096)).toEqual([])
    expect(said(w)).not.toContain('idle')
    await clock.run(2 * MIN)
    expect(last(w)).toBe('idle')
  })
  copies('... a whole read that fails keeps the call, and is tried again', runs(), async ($, at) => {
    const { w, clock } = at
    await startsIn($, at)
    w.rows = [go, moved, ...many(70), done]
    w.wholeFails = true
    await endTurn($)
    expect({ calls: open(w).length, said: last(w), until: recordOf(w).unsureUntil }).toEqual({ calls: 1, said: 'idle+background', until: null })
    w.wholeFails = false
    await pass(clock, 5_000)
    expect({ calls: open(w), tasks: taskIds(w) }).toEqual({ calls: [], tasks: ['blong1'] })
  })
  chain('a second load before the result is read: the call goes on, six hours from the first load, and its task counts', [
    { play: runs() },
    { play: async ($, at) => {
      await startsIn($, at)
      expect(open(at.w)).toEqual([{ id: LONG, ends: 1_000_000 + 360 * MIN }])
    } },
    { between: later(30 * MIN), play: async ($, at) => {
      const { w } = at
      await startsIn($, at)
      expect(open(w)).toEqual([{ id: LONG, ends: 1_000_000 + 360 * MIN }])
      w.rows = [go, moved, done]
      await endTurn($)
      expect(said(w)).not.toContain('idle')
      expect(tasks(w)).toEqual([{ id: 'blong1', ends: 1_000_000 + 75 * MIN, isLimit: true }] as never)
    } },
  ])
  chain('... one whose end the copy between them heard does not count', [
    { play: runs() },
    { play: async $ => {
      await started($)
      await $.prompt.submit(NOTE('blong1') as never)
    } },
    { play: async ($, { w, clock }) => {
      w.rows = [go, moved, done]
      await started($)
      await endTurn($)
      await pass(clock, 5_000)
      expect(isLeft(w)).toEqual(NOTHING)
    } },
  ])
  chain('... and the time for a result that cannot be read does not begin anew', [
    { play: runs() },
    { play: async $ => {
      await started($)
      await endTurn($)
    } },
    { between: later(6 * MIN), play: async ($, { w, clock }) => {
      await started($)
      await clock.run(3 * MIN)
      expect([...new Set(said(w))]).toEqual(['idle+background'])
      await clock.run(2 * MIN)
      expect(last(w)).toBe('idle')
    } },
  ])
  copies('a failed read of the rows: idle with background, and read again at every ping', runs(), async ($, { w, clock }) => {
    await started($)
    await endTurn($)
    await pass(clock, 5_000)
    expect(last(w)).toBe('idle+background')
    expect(taskIds(w)).toEqual([])
    w.reads = []
    w.rows = [go, moved, done]
    await pass(clock, 5_000)
    expect(taskIds(w)).toEqual(['blong1'])
    await clock.run(30 * MIN)
    expect(said(w)).not.toContain('idle')
    expect(w.reads.length).toBe(1)
  })
  copies('... for ten minutes at most, a PC\'s sleep not counted; a result read after that still counts', runs(), async ($, { w, clock }) => {
    await started($)
    await endTurn($)
    await clock.run(4 * MIN)
    await clock.sleepPc(60 * MIN)
    await clock.run(5 * MIN)
    expect(said(w)).not.toContain('idle')
    await clock.run(2 * MIN)
    expect(last(w)).toBe('idle')
    w.rows = [go, moved, done]
    await pass(clock, 5_000)
    expect(last(w)).toBe('idle+background')
  })
  copies('... and a read that does not come in time: the turn\'s end is told after a second, with background', runs(), async ($, at) => {
    const { w, clock } = at
    await startsIn($, at)
    let answered = (): void => {}
    w.rows = [go, moved, done]
    w.rowsHold = new Promise<void>(resolve => { answered = resolve })
    const end = $.turn.complete({ ...ENDED, turnId: 't1' })
    await rest()
    expect(said(w)).not.toContain('idle+background')
    await clock.advance(1_000)
    await end
    await rest()
    expect(last(w)).toBe('idle+background')
    expect(turnEnds(w).length).toBe(1)
    // No ping waits for one either: the chat still reports, and what the first read said counts once it comes.
    const before = w.reports.length
    for (let pings = 0; pings < 3; pings += 1) await pass(clock, 5_000)
    expect(w.reports.length).toBeGreaterThan(before + 1)
    w.rows = null
    answered()
    await rest()
    w.rowsHold = null
    await pass(clock, 5_000)
    expect(taskIds(w)).toEqual(['blong1'])
    expect(said(w)).not.toContain('idle')
  })
  copies('... one that never answers holds nothing open: ten minutes, and the record is still written at every ping', runs(), async ($, at) => {
    const { w, clock } = at
    await startsIn($, at)
    w.rowsHold = new Promise<void>(() => {})
    const end = $.turn.complete({ ...ENDED, turnId: 't1' })
    await rest()
    await clock.advance(1_000)
    await end
    await clock.run(9 * MIN)
    expect(last(w)).toBe('idle+background')
    delete w.host.kept
    await clock.run(2 * MIN)
    expect(last(w)).toBe('idle')
    expect(open(w).length).toBe(1)
    await clock.run(360 * MIN)
    expect(open(w)).toEqual([])
  })
  copies('... and a turn that starts while a ping reads stays busy', runs(), async ($, at) => {
    const { w, clock } = at
    await started($)
    await endTurn($)
    let answered = (): void => {}
    w.rowsHold = new Promise<void>(resolve => { answered = resolve })
    await pass(clock, 5_000)
    expect(last(w)).toBe('idle+background')
    await $.turn.start({ text: 'again', turnId: 't2' })
    await rest()
    w.rowsHold = null
    answered()
    await pass(clock, 10_000)
    expect(last(w)).toBe('busy')
  })
  copies('a record without these calls (0.39.0) is still taken over, as before', waits, async ($, { w }) => {
    await started($)
    expect([...new Set(said(w))]).toEqual(['idle+background'])
    expect(w.reports[0]?.run).toBe(1_000_000)
    expect(taskIds(w)).toEqual(['bgate1'])
    expect(recordOf(w).calls).toEqual({ open: [], until: null, ended: [] })
  }, { between: from => damaged(({ calls: _calls, ...record }) => record)(later(MIN)(from)) })

  // ---- what never counts
  copies('a task of an earlier call with no end in the rows does not count', runs(), async ($, at) => {
    const { w, clock } = at
    await startsIn($, at)
    w.rows = [go, call('toolu_old', { result: { backgroundTaskId: 'bold1' } }), moved, done]
    await endTurn($)
    await pass(clock, 5_000)
    expect(taskIds(w)).toEqual(['blong1'])
  })
  for (const [what, between] of [['a new process', gone], ['a record of another process', (from: Left): Left => ({ ...from, env: {} })]] as const) {
    copies(`nor one of a call of an earlier process (${what})`, runs(), async ($, { w, clock }) => {
      w.rows = [go, moved, done]
      await started($)
      await pass(clock, 5_000)
      expect({ calls: open(w), tasks: taskIds(w) }).toEqual({ calls: [], tasks: [] })
      await clock.run(11 * MIN)
      expect(isLeft(w)).toEqual(NOTHING)
    }, { between })
  }
  const clears = async ($: Engine, w: World): Promise<void> => {
    await $.session.end({ reason: 'clear', sessionId: 'units', resume: { id: 'units' } } as never)
    w.id = 'units2'
    await rest()
  }
  copies('nor one from before a /clear: in the copy before', async ($, at) => {
    await runs()($, at)
    // The app runs a /clear only when no turn runs (one in a turn would leave "busy with no turn", which is not sure: 0.38.1). The
    // call's own hook has not ended here all the same.
    await endTurn($)
    expect(open(at.w)).toEqual([{ id: LONG, ends: null }])
    await clears($, at.w)
    expect(open(at.w)).toEqual([])
  }, async ($, { w, clock }) => {
    w.rows = [go, moved, done]
    await started($)
    await pass(clock, 5_000)
    expect(isLeft(w)).toEqual(NOTHING)
    expect(said(w)).not.toContain('idle+background')
  }, { after: { id: 'units2' } })
  copies('... in this copy, before its result is read', runs(), async ($, { w, clock }) => {
    await started($)
    await clears($, w)
    w.rows = [go, moved, done]
    await pass(clock, 5_000)
    expect({ calls: open(w), tasks: taskIds(w) }).toEqual({ calls: [], tasks: [] })
  })
  copies('... while it is read', runs(), async ($, at) => {
    const { w, clock } = at
    await startsIn($, at)
    let answered = (): void => {}
    w.rows = [go, moved, done]
    w.rowsHold = new Promise<void>(resolve => { answered = resolve })
    await pass(clock, 5_000)
    expect(w.reads.length).toBeGreaterThan(0)
    await clears($, w)
    w.rowsHold = null
    answered()
    await pass(clock, 5_000)
    expect({ calls: open(w), tasks: taskIds(w) }).toEqual({ calls: [], tasks: [] })
  })
  for (const [what, between] of [['the record', undefined], ['an unsure start', older]] as const) {
    chain(`... before a late host answer (${what})`, [
      { play: runs() },
      { between, over: silent, play: async ($, at) => {
        const { w, clock } = at
        w.rows = [go, call(LONG)]
        await silentStart($, at)
        await clears($, w)
        await answer(w)
        w.rows = [go, moved, done]
        await pass(clock, 5_000)
        // What the next report says: after a /clear the chat tells the board nothing until it knows its name again, which an unsure
        // start has from no record.
        expect(recordOf(w)).toMatchObject({ calls: { open: [], until: null, ended: [] }, background: [], unsureUntil: null, report: { state: 'idle', background: false } })
      } },
    ])
  }
  const ends: [string, Play, Part[]][] = [
    ['its end heard before the result is read', async $ => { await $.prompt.submit(NOTE('blong1') as never) }, [go, moved, done]],
    ['its end in the rows alone', async () => {}, [go, moved, note('blong1'), done]],
    ['stopped (TaskStop) before the result is read', async $ => { await $.tool.call({ tool: 'TaskStop', tool_use_id: 'toolu_stop', task_id: 'blong1' } as never) }, [go, moved, done]],
  ]
  for (const [what, end, rows] of ends) {
    copies(`nor one that ended: ${what}`, runs(), async ($, at) => {
      const { w, clock } = at
      await startsIn($, at)
      await end($, at)
      // A ping between: it finds the call with no result yet, and the end heard still stands.
      await pass(clock, 5_000)
      w.rows = rows
      await endTurn($)
      await pass(clock, 5_000)
      expect(isLeft(w)).toEqual(NOTHING)
      expect(said(w)).not.toContain('idle+background')
    })
  }
  const nothing: [string, Part][] = [
    ['it failed', { result: 'Error: exit 1', text: 'Error: exit 1', isError: true }],
    ['it was refused, with nothing stored', { isError: true }],
    ['it stayed in the foreground', { result: { stdout: 'ok', stderr: '', interrupted: false }, text: 'ok' }],
  ]
  for (const [what, result] of nothing) {
    copies(`a call that started nothing (${what}): read before the turn's end is told, so plain idle from the first report on`, runs(), async ($, at) => {
      const { w, clock } = at
      await startsIn($, at)
      w.rows = [go, call(LONG, result), done]
      await endTurn($)
      await pass(clock, 5_000)
      expect([...new Set(said(w))]).toEqual(['busy', 'idle'])
      expect(open(w)).toEqual([])
    })
  }
  copies('a subagent\'s call is in no record, and its task does not count', async ($, { w }) => {
    await $.turn.start({ text: 'go', turnId: 't1' })
    w.callHold = new Promise<void>(() => {})
    void $.tool.call({ tool: 'Bash', tool_use_id: LONG, command: 'npm test', agentId: 'a1' } as never).catch(() => undefined)
    await rest()
  }, async ($, { w, clock }) => {
    w.rows = [go, moved, done]
    await started($)
    await endTurn($)
    await pass(clock, 5_000)
    expect(isLeft(w)).toEqual(NOTHING)
  })

  // ---- the limits
  copies('its task counts 45 minutes from the read, moved by a PC that sleeps', runs(), async ($, at) => {
    const { w, clock } = at
    await startsIn($, at)
    w.rows = [go, moved, done]
    await endTurn($)
    await clock.run(20 * MIN)
    await clock.sleepPc(120 * MIN)
    await clock.run(24 * MIN)
    expect(said(w)).not.toContain('idle')
    await clock.run(2 * MIN)
    expect(last(w)).toBe('idle')
  })
  copies('a Monitor counts to its own deadline, also over a PC\'s sleep', runs('Monitor'), async ($, { w, clock }) => {
    w.rows = [go, call(LONG, {}, 'Monitor')]
    await started($)
    w.rows = [go, call(LONG, { result: { taskId: 'mgate1', timeoutMs: 20 * MIN } }, 'Monitor'), done]
    await endTurn($)
    expect(tasks(w)).toEqual([{ id: 'mgate1', ends: 1_000_000 + 20 * MIN, isLimit: false }] as never)
    await clock.run(5 * MIN)
    expect(last(w)).toBe('idle+background')
    await clock.sleepPc(16 * MIN)
    expect(last(w)).toBe('idle')
  })
  // The 45 minutes of a task taken over count from the load, once its turn goes on; a task found later was started later.
  copies('a call that waited 50 minutes for a popup: its task counts from the read, also once the turn goes on', runs(), async ($, at) => {
    const { w, clock } = at
    await startsIn($, at)
    await clock.run(50 * MIN)
    w.rows = [go, moved]
    await pass(clock, 5_000)
    const until = Number(tasks(w)[0]?.ends)
    expect(until).toBeGreaterThan(1_000_000 + 94 * MIN)
    await $.tool.call({ tool: 'Read', file_path: 'x' } as never)
    await rest()
    w.rows = [go, moved, done]
    await endTurn($)
    expect(last(w)).toBe('idle+background')
    expect(tasks(w)[0]?.ends).toBe(until)
  })
  copies('it is looked for until a prompt comes after it with no result', runs(), async ($, at) => {
    const { w, clock } = at
    await startsIn($, at)
    await pass(clock, 5_000)
    expect(open(w).length).toBe(1)
    w.rows = [go, call(LONG), { role: 'user', text: 'never mind', toolUses: [] }]
    await pass(clock, 5_000)
    expect(open(w)).toEqual([])
  })
  copies('... or for six hours from the load, a PC\'s sleep not counted', runs(), async ($, { w, clock }) => {
    w.rows = [go, call(LONG)]
    await started($)
    await clock.run(MIN)
    await clock.sleepPc(60 * MIN)
    await clock.run(357 * MIN)
    expect(open(w).length).toBe(1)
    await clock.run(4 * MIN)
    expect(open(w)).toEqual([])
    w.rows = [go, moved, done]
    await pass(clock, 5_000)
    expect(taskIds(w)).toEqual([])
  })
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

  let answers = (): void => {}
  /** A copy whose host does not answer yet; `answer` lets it. */
  const silent = (): Partial<World> => ({ answers: SAVED, stateHold: new Promise<void>(resolve => { answers = resolve }) })
  const answer = async (w: World): Promise<void> => {
    w.stateHold = null
    answers()
    await rest()
  }
  const holds: Play = async ($, { w, clock }) => {
    await $.tool.call({ tool: WORK, action: 'take', id: 'B12' } as never)
    await $.turn.start({ text: 'go', turnId: 't1' })
    w.handover = ENVELOPE
    await pass(clock, 5_000)
    expect((recordOf(w).held as { envelope?: { id?: string } } | null)?.envelope?.id).toBe('a1b2c3d4')
  }
  const toldWhy = (w: World): unknown[] => w.order.filter(one => one.startsWith('told')).map(one => (JSON.parse(one.slice(5)) as { why?: unknown }).why)
  chain('a late answer: a newer envelope came to this copy meanwhile, so the line of the one before gives way untyped', [
    { play: holds },
    { over: silent, play: async ($, { w, clock }) => {
      const start = $.session.start(START)
      await clock.advance(1_000)
      await start
      w.handover = { ...ENVELOPE, id: 'e5f6a7b8', step: 'B14', clear: null, line: 'work: B14 is yours; run work next' }
      await pass(clock, 5_000)
      w.handover = null
      expect(w.typed).toEqual(['work: B14 is yours; run work next'])
      await answer(w)
      await $.turn.complete({ ...ENDED, turnId: 't1' })
      await pass(clock, 5_000)
      expect(w.typed).toEqual(['work: B14 is yours; run work next'])
      expect(toldWhy(w)).toContain(GAVE_WAY_WHY)
      expect(recordOf(w).held).toBe(null)
    } },
  ])
  chain('... a step this copy took meanwhile counts after every take of the copy before', [
    { play: holds },
    { over: silent, play: async ($, { w, clock }) => {
      const start = $.session.start(START)
      await clock.advance(1_000)
      await start
      await $.tool.call({ tool: WORK, action: 'take', id: 'B13' } as never)
      await answer(w)
      expect(recordOf(w).takes).toEqual({ count: 2, steps: [['B12', 1], ['B13', 2]], envelopes: [['a1b2c3d4', 1]] })
      await $.turn.complete({ ...ENDED, turnId: 't1' })
      await rest()
      expect(w.order.filter(one => one === '/clear' || one === 'prompt')).toEqual([])
      expect(toldWhy(w)).toEqual([TAKEN_ALREADY_WHY])
    } },
  ])
  chain('the mod\'s own /clear is let go while the host has not answered', [
    { over: () => ({ answers: SAVED }), play: queued },
    { over: silent, play: async ($, { w, clock }) => {
      const start = $.session.start(START)
      await clock.advance(1_000)
      await start
      const out = await $.command.run(MOD_CLEAR) as { text?: string }
      expect(out.text).toContain('Not cleared')
      expect(w.order).not.toContain('/clear')
    } },
  ])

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

describe('B1648: the report says whether a helper runs', () => {
  type Part = Record<string, unknown>
  /** A report as it went out, without its numbers and its word. */
  const bodyOf = (report: unknown): unknown => {
    // B1640: whether the background is only a load's guess (`unsure`) is the next describe's; these say what of it is a helper.
    const { since: _since, run: _run, seq: _seq, word: _word, turn: _turn, unsure: _unsure, ...body } = report as Part
    return body
  }
  const body = (w: World): unknown => bodyOf(w.reports.at(-1))
  /** Every body that went out since `from` reports, each once while it stays the same. */
  const bodies = (w: World, from = 0): unknown[] => w.reports.slice(from).map(bodyOf).filter((one, at, all) => at === 0 || JSON.stringify(one) !== JSON.stringify(all[at - 1]))
  const since = (w: World): number | undefined => w.reports.at(-1)?.since
  const recordTasks = (w: World): Part[] => recordOf(w).background as Part[]
  const dropped = (w: World): unknown => recordOf(w).dropped
  /** The real results and notes of 2026-11-23 (Worker 4's chat), with words of their own. */
  const launched = (id: string): Part => ({ result: { status: 'async_launched', taskId: id, taskType: 'local_workflow', workflowName: 'judges', runId: 'wf_1', summary: 'Judges', transcriptDir: 'D:\\t', scriptPath: 'D:\\s.js' } })
  const workflowNote = (id: string): Part => ({
    text: `<task-notification>\n<task-id>${id}</task-id>\n<tool-use-id>toolu_flow</tool-use-id>\n<output-file>D:\\tasks\\${id}.output</output-file>\n<status>completed</status>\n<summary>Dynamic workflow "Judges" completed</summary>\n<result>["a: 66 of 100"]</result>\n<usage><agent_count>9</agent_count></usage>\n</task-notification>`,
    origin: { kind: 'task-notification' },
  })
  const [FLOW, OTHER_FLOW] = ['w2wzispue', 'w67fppi8o']
  const flow = ($: Engine, id = FLOW, at: World | null = null): Promise<unknown> => {
    if (at !== null) at.workflow = launched(id)
    return $.tool.call({ tool: 'Workflow', tool_use_id: 'toolu_flow', name: 'judges' } as never)
  }
  const ask = (): Partial<World> => ({ rows: [{ role: 'user', text: 'go', toolUses: [] }, { role: 'assistant', text: 'Done.', toolUses: [] }] })
  /** A turn of the chat's own that does `what` and ends. */
  const turn = async ($: Engine, id: string, what: () => Promise<unknown> = async () => null): Promise<void> => {
    await $.turn.start({ text: 'go', turnId: id })
    await what()
    await rest()
    await $.turn.complete({ ...ENDED, turnId: id })
    await rest()
  }
  const stop = ($: Engine, id: string): Promise<unknown> => $.tool.call({ tool: 'TaskStop', task_id: id } as never)
  const clear = async ($: Engine, w: World): Promise<void> => {
    await $.session.end({ reason: 'clear', sessionId: w.id, resume: { id: w.id } } as never)
    w.id = 'units2'
    await rest()
  }

  /** The same with what the mod does once a typed /clear has run: the card moves, so its pings report again with no turn needed. */
  const typedClear = async ($: Engine, w: World): Promise<void> => {
    await clear($, w)
    await $.command.run({ command: 'clear', args: '', origin: { kind: 'composer' } } as never)
    await rest()
  }

  // ---- first: a note that comes into a running turn is heard
  test('a note that comes into a running turn is heard: what ended is no background work at the turn\'s end', async ($, on) => {
    const { w } = stand(on, fresh())
    await started($)
    await $.turn.start({ text: 'go', turnId: 't1' })
    await bash($)
    await rest()
    expect(recordOf(w).background).toEqual([{ id: 'bgate1', ends: null, isLimit: false }])
    await $.prompt.submit({ ...(NOTE('bgate1') as object), turnId: 't1' } as never)
    await $.turn.complete({ ...ENDED, turnId: 't1' })
    await rest()
    expect(said(w).filter(one => one.startsWith('idle')).at(-1)).toBe('idle')
    expect(recordOf(w).background).toEqual([])
  })
  for (const [id, runs] of [[FLOW, 20_000], [OTHER_FLOW, 7_000]] as const) {
    test(`the real workflow ${id} of 2026-11-23 ended in the turn that started it, its note in that turn: nothing runs at the turn's end`, async ($, on) => {
      const { w, clock } = stand(on, fresh())
      await started($)
      await $.turn.start({ text: 'go', turnId: 't1' })
      await flow($, id, w)
      await rest()
      expect(recordTasks(w)).toEqual([{ id, ends: null, isLimit: false, isHelper: true }])
      await clock.advance(runs)
      await $.prompt.submit({ ...workflowNote(id), turnId: 't1' } as never)
      await rest()
      expect(recordTasks(w)).toEqual([])
      await $.turn.complete({ ...ENDED, turnId: 't1' })
      await pass(clock, 5_000)
      expect(bodies(w)).toEqual([BODIES.busy, BODIES.nothing])
    })
  }

  // ---- what each report says
  test('a command alone: "false" at once and with every ping, the whole body as it goes out', async ($, on) => {
    const { w, clock } = stand(on, fresh())
    await started($)
    const from = w.reports.length
    await turn($, 't1', () => bash($))
    const { seq } = w.reports.at(-1) ?? { seq: 0 }
    expect(w.reports.at(-1)).toEqual({ ...BODIES.command, since: 1_000_000, run: 1_000_000, seq, word: null, turn: 1_000_000 } as never)
    const pings = w.reports.length
    await pass(clock, 20_000)
    expect(w.reports.length - pings).toBeGreaterThan(3)
    expect(bodies(w, from)).toEqual([BODIES.busy, BODIES.command])
  })

  test('a helper alone and beside a command: "true"; one that starts or ends while the command runs is told at the next ping, idle since as long', async ($, on) => {
    const { w, clock } = stand(on, fresh())
    await started($)
    w.agents = ['a1']
    await turn($, 't1')
    expect(body(w)).toEqual(BODIES.helper)
    await clock.advance(60_000)
    await turn($, 't2', () => bash($))
    expect(body(w)).toEqual(BODIES.helper)
    const idleSince = since(w)
    expect(idleSince).toBe(1_060_000)
    w.agents = []
    const told = w.reports.length
    await pass(clock, 5_000)
    expect({ body: body(w), since: since(w) }).toEqual({ body: BODIES.command, since: idleSince })
    // Told at once, before the take of the same ping says it too.
    expect(w.reports.length - told).toBe(2)
    w.agents = ['a2']
    await pass(clock, 5_000)
    expect({ body: body(w), since: since(w) }).toEqual({ body: BODIES.helper, since: idleSince })
    w.agents = []
    await pass(clock, 5_000)
    await $.prompt.submit(NOTE('bgate1') as never)
    await pass(clock, 5_000)
    expect(body(w)).toEqual(BODIES.nothing)
    expect(since(w)).toBeGreaterThan(idleSince ?? 0)
  })

  test('a helper counts while it is pending, running or waiting, and no longer when it is idle or has ended', async ($, on) => {
    const { w, clock } = stand(on, fresh())
    await started($)
    await turn($, 't1', () => bash($))
    for (const [status, says] of [['pending', BODIES.helper], ['idle', BODIES.command], ['running', BODIES.helper], ['completed', BODIES.command], ['waiting', BODIES.helper], ['failed', BODIES.command], ['pending', BODIES.helper], ['killed', BODIES.command]] as const) {
      w.agents = [`a1:${status}`]
      await pass(clock, 5_000)
      expect({ status, body: body(w) }).toEqual({ status, body: says })
    }
  })

  test('busy and asking never say it, also while a helper and a command run', async ($, on) => {
    const { w, clock } = stand(on, fresh())
    await started($)
    w.agents = ['a1']
    await turn($, 't1', () => bash($))
    expect(body(w)).toEqual(BODIES.helper)
    const from = w.reports.length
    await $.turn.start({ text: 'go', turnId: 't2' })
    await pass(clock, 5_000)
    expect(bodies(w, from)).toEqual([BODIES.busy])
    let close = (): void => {}
    w.formHold = new Promise<void>(resolve => { close = resolve })
    const form = $.tool.call(FORM as never)
    await rest()
    await pass(clock, 5_000)
    expect(body(w)).toEqual(BODIES.asking)
    // The turn ends while the form is open: still asking; its answer brings idle, with the helper.
    await $.turn.complete({ ...ENDED, turnId: 't2' })
    await pass(clock, 5_000)
    expect(bodies(w, from)).toEqual([BODIES.busy, BODIES.asking])
    w.formHold = null
    close()
    await form
    await rest()
    expect(bodies(w, from)).toEqual([BODIES.busy, BODIES.asking, BODIES.helper])
  })

  // ---- a list that fails, or does not answer in time
  test('a list that fails: the idle report goes without it, and the next ping adds it', async ($, on) => {
    const { w, clock } = stand(on, fresh(), { agentsFail: true })
    await started($)
    const from = w.reports.length
    await turn($, 't1', () => bash($))
    const idleSince = since(w)
    await pass(clock, 5_000)
    expect(bodies(w, from)).toEqual([BODIES.busy, BODIES.notKnown])
    w.agentsFail = false
    await pass(clock, 5_000)
    expect({ bodies: bodies(w, from), since: since(w) }).toEqual({ bodies: [BODIES.busy, BODIES.notKnown, BODIES.command], since: idleSince })
    // It fails again: what it said before is not known any more.
    w.agentsFail = true
    await pass(clock, 5_000)
    expect({ body: body(w), since: since(w) }).toEqual({ body: BODIES.notKnown, since: idleSince })
  })

  for (const [what, work, later] of [['beside a command', true, BODIES.command], ['with nothing else known, a helper may run', false, BODIES.nothing]] as const) {
    test(`a list that never answers (${what}): the idle report goes after a second, without it, and the next ping adds it`, async ($, on) => {
      const { w, clock } = stand(on, fresh())
      await started($)
      const from = w.reports.length
      await $.turn.start({ text: 'go', turnId: 't1' })
      if (work) await bash($)
      await rest()
      w.agentsHold = new Promise<void>(() => {})
      const end = $.turn.complete({ ...ENDED, turnId: 't1' })
      await rest()
      expect(bodies(w, from)).toEqual([BODIES.busy])
      await clock.advance(1_000)
      await end
      await rest()
      expect(bodies(w, from)).toEqual([BODIES.busy, BODIES.notKnown])
      w.agentsHold = null
      await pass(clock, 5_000)
      expect(bodies(w, from)).toEqual([BODIES.busy, BODIES.notKnown, later])
    })
  }

  test('a turn that begins while a slow list is read at a turn\'s end stays busy', async ($, on) => {
    const { w, clock } = stand(on, fresh())
    await started($)
    await $.turn.start({ text: 'go', turnId: 't1' })
    await bash($)
    await rest()
    const from = w.reports.length
    w.agentsHold = new Promise<void>(() => {})
    const end = $.turn.complete({ ...ENDED, turnId: 't1' })
    await rest()
    const next = $.turn.start({ text: 'and', turnId: 't2' })
    await rest()
    await clock.advance(1_000)
    await Promise.all([end, next])
    await rest()
    expect(bodies(w, from)).not.toContainEqual(BODIES.notKnown)
    w.agentsHold = null
    await $.turn.complete({ ...ENDED, turnId: 't2' })
    await pass(clock, 5_000)
    expect(body(w)).toEqual(BODIES.command)
  })

  test('a turn that begins while a slow list is read at a ping stays busy', async ($, on) => {
    const { w, clock } = stand(on, fresh())
    await started($)
    await turn($, 't1', () => bash($))
    await pass(clock, 5_000)
    expect(body(w)).toEqual(BODIES.command)
    // The clock stops at the ping itself, so its wait of a second still runs when the turn begins.
    const from = w.reports.length
    w.agentsHold = new Promise<void>(() => {})
    await clock.advance(5_000)
    await rest()
    expect(bodies(w, from)).not.toContainEqual(BODIES.notKnown)
    const at = w.reports.length
    await $.turn.start({ text: 'more', turnId: 't2' })
    await rest()
    await clock.advance(1_000)
    await rest()
    expect(bodies(w, at)).toEqual([BODIES.busy])
  })

  test('a turn that has begun but has no number yet when the list comes at the turn\'s end stays busy', async ($, on) => {
    const { w } = stand(on, fresh())
    await started($)
    await $.turn.start({ text: 'go', turnId: 't1' })
    await bash($)
    await rest()
    const from = w.reports.length
    let lists = (): void => {}
    w.agentsHold = new Promise<void>(resolve => { lists = resolve })
    const end = $.turn.complete({ ...ENDED, turnId: 't1' })
    await rest()
    // The start reads the clock twice: before the turn stands, and before it gets its number.
    let goesOn = (): void => {}
    w.nowHold = new Promise<void>(resolve => { goesOn = resolve })
    w.nowSkip = 1
    const next = $.turn.start({ text: 'and', turnId: 't2' })
    await rest()
    expect(w.nowSkip).toBeLessThan(0)
    lists()
    await rest()
    expect(w.reports.slice(from).map(one => one.state)).not.toContain('idle')
    w.nowHold = null
    goesOn()
    await Promise.all([end, next])
    await rest()
    expect(w.reports.slice(from).map(one => one.state)).not.toContain('idle')
  })

  test('a list that is late at a ping moves nothing: "nothing runs" stays, so does what runs, idle since as long; it is left out until the next', async ($, on) => {
    const { w, clock } = stand(on, fresh())
    await started($)
    const ping = async (): Promise<unknown> => {
      const { since: before } = w.reports.at(-1) ?? {}
      w.agentsHold = new Promise<void>(() => {})
      await clock.advance(5_000)
      await clock.advance(1_000)
      await rest()
      const late = body(w)
      expect(since(w)).toBe(before)
      w.agentsHold = null
      await pass(clock, 5_000)
      expect(since(w)).toBe(before)
      return [late, body(w)]
    }
    await turn($, 't1')
    await clock.advance(60_000)
    const from = w.reports.length
    expect(await ping()).toEqual([BODIES.nothing, BODIES.nothing])
    expect(bodies(w, from)).toEqual([BODIES.nothing])
    w.agents = ['a1']
    await turn($, 't2')
    expect(await ping()).toEqual([BODIES.notKnown, BODIES.helper])
    w.agents = []
    await turn($, 't3', () => bash($))
    expect(await ping()).toEqual([BODIES.notKnown, BODIES.command])
  })

  test('a turn that starts a helper and ends while a ping still waits for the list (a stalled app): that ping does not say that nothing runs', async ($, on) => {
    const { w, clock } = stand(on, fresh())
    await started($)
    await turn($, 't1')
    await clock.advance(5_000)
    await rest()
    expect(body(w)).toEqual(BODIES.nothing)
    // The ping asks; neither the list nor the wait's own second comes.
    let wakes = (): void => {}
    w.agentsHold = new Promise<void>(() => {})
    w.sleepHold = new Promise<void>(resolve => { wakes = resolve })
    await clock.advance(5_000)
    await rest()
    w.agentsHold = null
    w.agents = ['a1']
    const from = w.reports.length
    await turn($, 't2')
    expect(bodies(w, from)).toEqual([BODIES.busy, BODIES.helper])
    // Now the ping's wait ends, with no list.
    w.sleepHold = null
    wakes()
    await rest()
    await clock.advance(1_000)
    await rest()
    expect(bodies(w, from)).toEqual([BODIES.busy, BODIES.helper, BODIES.notKnown])
    await pass(clock, 5_000)
    expect(body(w)).toEqual(BODIES.helper)
  })

  // ---- a workflow (made up, but for the first)
  test('the real workflow wmjd0xbci of 2026-11-10 ran on for 22 minutes in an idle chat, also over two turns: a helper until its note, a prompt of its own', async ($, on) => {
    const { w, clock } = stand(on, fresh())
    await started($)
    const from = w.reports.length
    // 22:13:37 its start, 22:13:40 its turn's end; a turn ended at 22:21:40, the next ran from 22:35:11 to 22:35:33; 22:35:36 its note.
    await turn($, 't1', () => flow($, 'wmjd0xbci', w))
    await clock.run(8 * MIN)
    await turn($, 't2')
    await clock.run(13 * MIN + 31_000)
    await turn($, 't3')
    await pass(clock, 3_000)
    expect(bodies(w, from)).toEqual([BODIES.busy, BODIES.helper, BODIES.busy, BODIES.helper, BODIES.busy, BODIES.helper])
    await $.prompt.submit(workflowNote('wmjd0xbci') as never)
    await turn($, 't4')
    expect(bodies(w, from).slice(-2)).toEqual([BODIES.busy, BODIES.nothing])
  })

  test('a workflow beside a command: "true" until its end (a note or a TaskStop), then "false", idle since as long', async ($, on) => {
    const { w, clock } = stand(on, fresh())
    await started($)
    await turn($, 't1', async () => {
      await bash($)
      await flow($)
    })
    const idleSince = since(w)
    expect(body(w)).toEqual(BODIES.helper)
    await $.prompt.submit(workflowNote(FLOW) as never)
    await pass(clock, 5_000)
    expect({ body: body(w), since: since(w) }).toEqual({ body: BODIES.command, since: idleSince })
    await turn($, 't2', () => flow($, OTHER_FLOW, w))
    expect(body(w)).toEqual(BODIES.helper)
    await turn($, 't3', () => stop($, OTHER_FLOW))
    expect(body(w)).toEqual(BODIES.command)
    await turn($, 't4', () => stop($, 'bgate1'))
    expect(body(w)).toEqual(BODIES.nothing)
  })

  test('a workflow that did not start, or a subagent\'s, is none', async ($, on) => {
    const { w } = stand(on, fresh())
    await started($)
    for (const answer of [{ result: { ...(launched(FLOW).result as Part), error: 'SyntaxError: x' } }, { deny: 'not now' }, { result: 'Error', isError: true }]) {
      w.workflow = answer
      await turn($, 't1', () => $.tool.call({ tool: 'Workflow', tool_use_id: 'toolu_flow', name: 'judges' } as never).catch(() => null))
      expect({ answer, body: body(w) }).toEqual({ answer, body: BODIES.nothing })
    }
    w.workflow = launched(FLOW)
    await turn($, 't2', () => $.tool.call({ tool: 'Workflow', tool_use_id: 'toolu_flow', name: 'judges', agentId: 'a1' } as never).catch(() => null))
    expect(body(w)).toEqual(BODIES.nothing)
  })

  // ---- a TaskStop that was refused, or failed
  const PAUSE = { 'pause-state': { state: 'pausing', since: 1, forChat: { mustStop: true, holds: [] }, resumeList: [] } }
  const REFUSED = '<tool_use_error>The person pauses all chats: stop or wait for your background agents, then end your turn and start nothing new.\n(This TaskStop call did not run, so that you read this first: run it again only to commit your work.)</tool_use_error>'
  const notRunning = (status: string): Part => ({ result: `Error: Task ${FLOW} is not running (status: ${status})`, text: `<tool_use_error>Task ${FLOW} is not running (status: ${status})</tool_use_error>`, isError: true })
  test('a TaskStop that is refused or fails ends no workflow; the app\'s word that it is over does', async ($, on) => {
    const { w } = stand(on, fresh())
    await started($)
    await turn($, 't1', async () => {
      await bash($)
      await flow($)
    })
    for (const answer of [{ deny: 'not allowed' }, { result: 'Error: timed out', text: '<tool_use_error>timed out</tool_use_error>', isError: true }, notRunning('paused')]) {
      w.stop = answer
      await turn($, 't2', () => stop($, FLOW).catch(() => null))
      expect({ answer, body: body(w) }).toEqual({ answer, body: BODIES.helper })
    }
    w.stop = notRunning('completed')
    await turn($, 't3', () => stop($, FLOW).catch(() => null))
    expect(body(w)).toEqual(BODIES.command)
  })
  copies('a TaskStop that this mod refuses in a pause ends no workflow, also when its row is read after a load', async ($, { w }) => {
    await turn($, 't1', async () => {
      await bash($)
      await flow($)
    })
    w.answers = PAUSE
    await $.turn.start({ text: 'go', turnId: 't2' })
    const out = await stop($, FLOW) as { deny?: string }
    expect(String(out.deny)).toContain('This TaskStop call did not run')
    await $.turn.complete({ ...ENDED, turnId: 't2' })
    await rest()
    expect(body(w)).toEqual(BODIES.helper)
  }, async ($, { w, clock }) => {
    await started($)
    await pass(clock, 5_000)
    expect(w.reads.length).toBeGreaterThan(0)
    await ownTurn($)
    expect({ body: body(w), tasks: recordTasks(w).map(one => one.id) }).toEqual({ body: BODIES.helper, tasks: ['bgate1', FLOW] })
  }, { after: { rows: [
    { role: 'user', text: 'go', toolUses: [] },
    { role: 'assistant', text: '', toolUses: [{ tool: 'TaskStop', tool_use_id: 'toolu_stop', input: { task_id: FLOW }, result: REFUSED.replace('<tool_use_error>', 'Error: ').replace('</tool_use_error>', ''), text: REFUSED, isError: true }] },
    { role: 'assistant', text: 'Paused.', toolUses: [] },
  ] } })

  // ---- over a /clear: the app lets a workflow run on
  test('over a /clear a workflow that runs stays a helper (its command goes), alone and beside a new command, until its note in the new conversation', async ($, on) => {
    const { w, clock } = stand(on, fresh())
    await started($)
    await turn($, 't1', async () => {
      await bash($)
      await flow($)
    })
    await clock.advance(60_000)
    const from = w.reports.length
    await typedClear($, w)
    expect(recordTasks(w)).toEqual([{ id: FLOW, ends: 1_060_000 + 360 * MIN, isLimit: true, isHelper: true }])
    await pass(clock, 10_000)
    expect(bodies(w, from)).toEqual([BODIES.helper])
    await turn($, 'fresh', () => bash($))
    expect(body(w)).toEqual(BODIES.helper)
    await $.prompt.submit(workflowNote(FLOW) as never)
    await pass(clock, 5_000)
    expect(body(w)).toEqual(BODIES.command)
  })
  test('... but for six hours at most: then it is dropped, and "false" is not said beside a command', async ($, on) => {
    const { w, clock } = stand(on, fresh())
    await started($)
    await turn($, 't1', () => flow($))
    await clear($, w)
    await turn($, 'fresh', () => bash($))
    await clock.run(359 * MIN)
    expect({ body: body(w), dropped: dropped(w) }).toEqual({ body: BODIES.helper, dropped: [] })
    await clock.run(2 * MIN)
    expect({ body: body(w), dropped: dropped(w) }).toEqual({ body: BODIES.notKnown, dropped: [FLOW] })
  })
  chain('... one with an end time of ours from a load keeps it, also in the record for the next copy', [
    { play: async $ => turn($, 't1', () => flow($)) },
    { play: async ($, { w, clock }) => {
      await started($)
      await clock.run(30 * MIN)
      await clear($, w)
      expect(recordTasks(w)).toEqual([{ id: FLOW, ends: 1_000_000 + 360 * MIN, isLimit: true, isHelper: true }])
    } },
    { over: () => ({ ...ask(), id: 'units2' }), play: async ($, { w }) => {
      await started($)
      await turn($, 'fresh', () => bash($))
      expect(body(w)).toEqual(BODIES.helper)
    } },
  ])

  // ---- over a load
  const command: Play = async $ => turn($, 't1', () => bash($))
  const workflow: Play = async $ => turn($, 't1', () => flow($))
  const both: Play = async $ => turn($, 't1', async () => {
    await bash($)
    await flow($)
  })
  const ownTurn = ($: Engine, id = 'next'): Promise<void> => turn($, id)

  copies('over a load, a command only: left out while a turn may still run, then said, idle since as long', async ($, at) => {
    await command($, at)
    expect(body(at.w)).toEqual(BODIES.command)
    expect(recordOf(at.w).report).toEqual({ state: 'idle', since: 1_000_000, background: true })
  }, async ($, { w, clock }) => {
    await started($)
    expect({ body: bodyOf(w.reports[0]), since: w.reports[0]?.since }).toEqual({ body: BODIES.notKnown, since: 1_000_000 })
    await clock.run(6 * MIN)
    expect(recordOf(w).isTurnDoubted).toBe(true)
    expect(bodies(w)).toEqual([BODIES.notKnown])
    await clock.run(8 * MIN)
    expect(recordOf(w).isTurnDoubted).toBe(false)
    expect({ bodies: bodies(w), since: since(w) }).toEqual({ bodies: [BODIES.notKnown, BODIES.command], since: 1_000_000 })
  }, { between: later(MIN), after: ask() })

  copies('over a load, a helper that still runs is asked anew: never taken from the record', async ($, at) => {
    at.w.agents = ['a1']
    await command($, at)
    expect(body(at.w)).toEqual(BODIES.helper)
  }, async ($, { w }) => {
    await started($)
    expect(bodies(w)).toEqual([BODIES.notKnown])
    await ownTurn($)
    expect(body(w)).toEqual(BODIES.helper)
  }, { after: { agents: ['a1'] } })

  copies('over a load, a helper that ended between the copies is no longer said', async ($, at) => {
    at.w.agents = ['a1']
    await command($, at)
    expect(body(at.w)).toEqual(BODIES.helper)
  }, async ($, { w, clock }) => {
    await started($)
    await pass(clock, 5_000)
    expect(bodies(w)).toEqual([BODIES.notKnown])
    await ownTurn($)
    expect(bodies(w)).toEqual([BODIES.notKnown, BODIES.busy, BODIES.command])
  })

  copies('over a load, a workflow goes on as a helper, until its note', workflow, async ($, { w, clock }) => {
    await started($)
    expect(recordTasks(w)).toEqual([{ id: FLOW, ends: 1_000_000 + 360 * MIN, isLimit: true, isHelper: true }])
    await pass(clock, 5_000)
    expect(bodies(w)).toEqual([BODIES.notKnown])
    await ownTurn($)
    expect(body(w)).toEqual(BODIES.helper)
    await turn($, 't3', () => bash($))
    expect(body(w)).toEqual(BODIES.helper)
    await $.prompt.submit(workflowNote(FLOW) as never)
    await pass(clock, 5_000)
    expect(body(w)).toEqual(BODIES.command)
  })

  copies('over a load, a list that is late: the first report goes after a second without it, idle since as long', command, async ($, { w, clock }) => {
    const start = $.session.start(START)
    await rest()
    expect(w.reports).toEqual([])
    await clock.advance(1_000)
    await start
    await rest()
    expect({ body: bodyOf(w.reports[0]), since: w.reports[0]?.since }).toEqual({ body: BODIES.notKnown, since: 1_000_000 })
    w.agentsHold = null
    await ownTurn($)
    expect(body(w)).toEqual(BODIES.command)
  }, { between: later(MIN), after: { agentsHold: new Promise<void>(() => {}) } })

  copies('over a load, a record from the version before (no marks, no dropped helpers) still counts: its tasks are commands', command, async ($, { w, clock }) => {
    await started($)
    expect(recordTasks(w)).toEqual([{ id: 'bgate1', ends: 1_000_000 + 360 * MIN, isLimit: true }])
    expect({ body: bodyOf(w.reports[0]), run: w.reports[0]?.run }).toEqual({ body: BODIES.notKnown, run: 1_000_000 })
    await turn($, 't2', () => $.tool.call({ tool: 'Bash', tool_use_id: LONG, command: 'npm test' } as never))
    expect(body(w)).toEqual(BODIES.command)
    await clock.run(361 * MIN)
    // Dropped, as any command: the one that runs on is still no helper.
    expect(recordTasks(w).map(one => one.id)).toEqual(['blong1'])
    expect({ dropped: dropped(w), body: body(w) }).toEqual({ dropped: [], body: BODIES.command })
  }, { between: damaged(record => {
    const { dropped: _dropped, ...before } = record
    return { ...before, report: { ...(record.report as Part), agents: true } }
  }), after: ask() })

  copies('over a load, not sure what runs (a damaged record): left out for ten minutes, then said', command, async ($, { w, clock }) => {
    await started($)
    // A turn of its own ends the doubt of one that may run, not what may run in the background.
    await turn($, 't2', () => bash($))
    expect(recordOf(w).isTurnDoubted).toBe(false)
    await clock.run(9 * MIN)
    expect([...new Set(w.reports.filter(one => one.state === 'idle').map(one => JSON.stringify(bodyOf(one))))]).toEqual([JSON.stringify(BODIES.notKnown)])
    await clock.run(2 * MIN)
    expect(body(w)).toEqual(BODIES.command)
  }, { between: damaged(() => 'x'), after: ask() })

  let answers = (): void => {}
  const silent = (): Partial<World> => ({ ...ask(), stateHold: new Promise<void>(resolve => { answers = resolve }) })
  const silentStart: Play = async ($, { clock }) => {
    const start = $.session.start(START)
    await clock.advance(1_000)
    await start
    await rest()
  }
  const answer = async (w: World): Promise<void> => {
    w.stateHold = null
    answers()
    await rest()
  }

  chain('a host that does not answer: its record may name a workflow, so it is left out, also past the 45 minutes; its answer brings it', [
    { play: workflow },
    { over: silent, play: async ($, at) => {
      const { w, clock } = at
      await silentStart($, at)
      await turn($, 't2', () => bash($))
      await clock.run(50 * MIN)
      expect([...new Set(w.reports.filter(one => one.state === 'idle').map(one => JSON.stringify(bodyOf(one))))]).toEqual([JSON.stringify(BODIES.notKnown)])
      const from = w.reports.length
      await answer(w)
      // Its own turn is newer than the record, so nothing is doubted: the first report after the answer says it.
      expect(bodies(w, from)).toEqual([BODIES.helper])
    } },
  ])

  copies('a workflow that starts after the load by a call that ran at it counts as a helper; before its result is read it is left out', async ($, { w }) => {
    await $.turn.start({ text: 'go', turnId: 't1' })
    await bash($)
    w.callHold = new Promise<void>(() => {})
    void flow($).catch(() => undefined)
    await rest()
    expect((recordOf(w).calls as { open: Part[] }).open).toEqual([{ id: 'toolu_flow', ends: null }])
  }, async ($, { w, clock }) => {
    await started($)
    const from = w.reports.length
    await $.turn.complete({ ...ENDED, turnId: 't1' })
    await rest()
    expect(bodies(w, from)).toEqual([BODIES.notKnown])
    // Also after the ten minutes in which the call alone counts as background work.
    await clock.run(12 * MIN)
    expect(bodies(w, from)).toEqual([BODIES.notKnown])
    const go = { role: 'user', text: 'go', toolUses: [] }
    w.rows = [go, { role: 'assistant', text: '', toolUses: [{ tool: 'Workflow', tool_use_id: 'toolu_flow', input: {}, ...launched(FLOW) }] }]
    await pass(clock, 5_000)
    expect(recordTasks(w).at(-1)).toMatchObject({ id: FLOW, isHelper: true })
    expect(body(w)).toEqual(BODIES.helper)
  })

  // ---- a limit drops a workflow whose end nobody heard
  const DROPS = [
    { what: 'six hours', first: workflow, then: async ($: Engine, { clock }: At): Promise<void> => {
      await started($)
      await turn($, 't2', () => bash($))
      await clock.run(359 * MIN)
    } },
    { what: '45 minutes', first: async ($: Engine): Promise<void> => {
      await $.turn.start({ text: 'go', turnId: 't1' })
      await flow($)
    }, then: async ($: Engine, { clock }: At): Promise<void> => {
      await started($)
      await $.tool.call({ tool: 'Read', tool_use_id: 'toolu_read', file_path: 'x' } as never)
      await bash($)
      await $.turn.complete({ ...ENDED, turnId: 't1' })
      await clock.run(44 * MIN)
    } },
  ]
  /** A workflow beside a command, dropped: in the copy before, then in the next. */
  const drop = (at: (typeof DROPS)[number]): { play: Play; over?: () => Partial<World> }[] => [
    { play: at.first },
    { over: ask, play: async ($, here) => {
      const { w, clock } = here
      await at.then($, here)
      expect({ body: body(w), dropped: dropped(w) }).toEqual({ body: BODIES.helper, dropped: [] })
      const idleSince = since(w)
      await clock.run(2 * MIN)
      expect(recordTasks(w).map(one => one.id)).toEqual(['bgate1'])
      expect({ body: body(w), since: since(w), dropped: dropped(w) }).toEqual({ body: BODIES.notKnown, since: idleSince, dropped: [FLOW] })
      // A helper that does run beside it says no more, and neither does a turn of the chat's own.
      w.agents = ['a1']
      await pass(clock, 5_000)
      w.agents = []
      await ownTurn($)
      expect({ body: body(w), dropped: dropped(w) }).toEqual({ body: BODIES.notKnown, dropped: [FLOW] })
    } },
  ]
  for (const at of DROPS) {
    for (const [how, end] of [
      ['the note of its end', async ($: Engine) => { await $.prompt.submit(workflowNote(FLOW) as never) }],
      ['a TaskStop', async ($: Engine) => turn($, 'stop', () => stop($, FLOW))],
    ] as const) {
      chain(`a workflow dropped after ${at.what}: left out, also after a second load, until ${how}`, [...drop(at), { over: ask, play: async ($, { w, clock }) => {
        await started($)
        await ownTurn($)
        expect({ body: body(w), dropped: dropped(w) }).toEqual({ body: BODIES.notKnown, dropped: [FLOW] })
        await end($)
        await pass(clock, 5_000)
        expect({ body: body(w), dropped: dropped(w) }).toEqual({ body: BODIES.command, dropped: [] })
      } }])
    }
  }
  chain('... until its note in that very copy', [...drop(DROPS[0] as (typeof DROPS)[number]).slice(0, 1), { over: ask, play: async ($, here) => {
    const { w, clock } = here
    await DROPS[0]?.then($, here)
    await clock.run(2 * MIN)
    expect(body(w)).toEqual(BODIES.notKnown)
    await $.prompt.submit(workflowNote(FLOW) as never)
    await pass(clock, 5_000)
    expect({ body: body(w), dropped: dropped(w) }).toEqual({ body: BODIES.command, dropped: [] })
  } }])
  const dropNow = drop(DROPS[1] as (typeof DROPS)[number])
  chain('... until a /clear', [...dropNow, { over: ask, play: async ($, { w, clock }) => {
    await started($)
    await clear($, w)
    expect(dropped(w)).toEqual([])
    await turn($, 'fresh', () => bash($))
    await pass(clock, 5_000)
    expect(body(w)).toEqual(BODIES.command)
  } }])
  chain('... a /clear before a late answer too', [...dropNow, { over: silent, play: async ($, at) => {
    await silentStart($, at)
    await clear($, at.w)
    await answer(at.w)
    await turn($, 'fresh', () => bash($))
    expect({ body: body(at.w), dropped: dropped(at.w) }).toEqual({ body: BODIES.command, dropped: [] })
  } }])
  for (const [when, before, ends] of [['never', [], false], ['before that /clear', [true], true], ['after that /clear', [false], true]] as const) {
    chain(`over a /clear before a late host answer, the workflow of the record stays a helper (its command goes); its end heard: ${when}`, [
      { play: both },
      { over: silent, play: async ($, at) => {
        const { w, clock } = at
        await silentStart($, at)
        if (before[0] === true) await $.prompt.submit(workflowNote(FLOW) as never)
        await clear($, w)
        if (before[0] === false) await $.prompt.submit(workflowNote(FLOW) as never)
        await answer(w)
        expect(recordTasks(w)).toMatchObject(ends ? [] : [{ id: FLOW, isLimit: true, isHelper: true }])
        expect(recordTasks(w).length).toBe(ends ? 0 : 1)
        await turn($, 'fresh', () => bash($))
        expect(body(w)).toEqual(ends ? BODIES.command : BODIES.helper)
        if (ends) return
        await $.prompt.submit(workflowNote(FLOW) as never)
        await pass(clock, 5_000)
        expect(body(w)).toEqual(BODIES.command)
      } },
    ])
  }
  chain('a dropped workflow stays left out after a refused TaskStop, until the app\'s word that it is over', [...drop(DROPS[1] as (typeof DROPS)[number]), { over: ask, play: async ($, { w }) => {
    await started($)
    w.stop = { deny: 'not allowed' }
    await turn($, 'stop', () => stop($, FLOW).catch(() => null))
    expect({ body: body(w), dropped: dropped(w) }).toEqual({ body: BODIES.notKnown, dropped: [FLOW] })
    w.stop = notRunning('completed')
    await turn($, 'again', () => stop($, FLOW).catch(() => null))
    expect({ body: body(w), dropped: dropped(w) }).toEqual({ body: BODIES.command, dropped: [] })
  } }])
  chain('... until a new process', [...dropNow, { between: gone, play: async ($, { w }) => {
    await started($)
    await turn($, 'fresh', () => bash($))
    expect({ body: body(w), dropped: dropped(w) }).toEqual({ body: BODIES.command, dropped: [] })
  } }])
  chain('... until its note that came before a late answer brought the record', [...dropNow, { over: silent, play: async ($, at) => {
    const { w } = at
    await silentStart($, at)
    await $.prompt.submit(workflowNote(FLOW) as never)
    await answer(w)
    expect(dropped(w)).toEqual([])
    await ownTurn($)
    expect(body(w)).toEqual(BODIES.command)
  } }])
  chain('... until its note that came between two copies, read from the rows, also with no task left', [
    ...dropNow,
    { over: ask, play: async ($, { w, clock }) => {
      await started($)
      await ownTurn($)
      await $.prompt.submit(NOTE('bgate1') as never)
      await pass(clock, 5_000)
      expect({ tasks: recordTasks(w), dropped: dropped(w), body: body(w) }).toEqual({ tasks: [], dropped: [FLOW], body: BODIES.nothing })
    } },
    { over: ask, play: async ($, { w, clock }) => {
      await started($)
      await turn($, 't5', () => bash($))
      expect({ body: body(w), dropped: dropped(w) }).toEqual({ body: BODIES.notKnown, dropped: [FLOW] })
      await pass(clock, 5_000)
    } },
    { over: () => ({ rows: [{ role: 'user', text: workflowNote(FLOW).text, toolUses: [] }] }), play: async ($, { w, clock }) => {
      await started($)
      await pass(clock, 5_000)
      expect(dropped(w)).toEqual([])
      await ownTurn($)
      expect(body(w)).toEqual(BODIES.command)
    } },
  ])
  chain('... the same when the record names no task at all', [
    ...dropNow,
    { over: ask, play: async ($, { w, clock }) => {
      await started($)
      await ownTurn($)
      await $.prompt.submit(NOTE('bgate1') as never)
      await pass(clock, 5_000)
      expect({ tasks: recordTasks(w), dropped: dropped(w) }).toEqual({ tasks: [], dropped: [FLOW] })
    } },
    { over: () => ({ rows: [{ role: 'user', text: workflowNote(FLOW).text, toolUses: [] }] }), play: async ($, { w, clock }) => {
      await started($)
      await pass(clock, 5_000)
      expect(dropped(w)).toEqual([])
      await turn($, 't5', () => bash($))
      expect(body(w)).toEqual(BODIES.command)
    } },
  ])
  copies('a workflow dropped with nothing else running: the chat is idle with nothing, as before', workflow, async ($, { w, clock }) => {
    await started($)
    await ownTurn($)
    expect(body(w)).toEqual(BODIES.helper)
    await clock.run(361 * MIN)
    expect({ body: body(w), dropped: dropped(w) }).toEqual({ body: BODIES.nothing, dropped: [FLOW] })
  }, { after: ask() })
  copies('a dropped workflow is not counted again from a call whose result is read only then', async $ => {
    await $.turn.start({ text: 'go', turnId: 't1' })
    await flow($)
  }, async ($, { w, clock }) => {
    await started($)
    await $.tool.call({ tool: 'Read', tool_use_id: 'toolu_read', file_path: 'x' } as never)
    await $.turn.complete({ ...ENDED, turnId: 't1' })
    await clock.run(46 * MIN)
    expect(dropped(w)).toEqual([FLOW])
    w.rows = [{ role: 'user', text: 'go', toolUses: [] }, { role: 'assistant', text: '', toolUses: [{ tool: 'Workflow', tool_use_id: 'toolu_flow', input: {}, ...launched(FLOW) }] }]
    await pass(clock, 5_000)
    expect({ calls: (recordOf(w).calls as { open: unknown[] }).open, tasks: recordTasks(w), dropped: dropped(w), body: body(w) }).toEqual({ calls: [], tasks: [], dropped: [FLOW], body: BODIES.nothing })
  }, { between: damaged(record => ({ ...record, calls: { open: [{ id: 'toolu_flow', ends: null }], until: null, ended: [] } })) })
  copies('a dropped command and a Monitor past its deadline count as ended: "false" beside another command', async $ => turn($, 't1', async () => {
    await bash($)
    await $.tool.call({ tool: 'Monitor', description: 'the gate', timeout_ms: 10 * MIN, command: 'tail -f x' } as never)
  }), async ($, { w, clock }) => {
    await started($)
    await turn($, 't2', () => $.tool.call({ tool: 'Bash', tool_use_id: LONG, command: 'npm test' } as never))
    await clock.run(11 * MIN)
    expect({ tasks: recordTasks(w).map(one => one.id), dropped: dropped(w), body: body(w) }).toEqual({ tasks: ['bgate1', 'blong1'], dropped: [], body: BODIES.command })
    await clock.run(350 * MIN)
    expect({ tasks: recordTasks(w).map(one => one.id), dropped: dropped(w), body: body(w) }).toEqual({ tasks: ['blong1'], dropped: [], body: BODIES.command })
  }, { after: ask() })

  // ---- B1696: the app's own record of a run ends a workflow stopped or paused in the app (its note never reaches the mod)
  describe('B1696: the app\'s record of a run', () => {
    // The real pair of 2026-11-29 and 30: waqj2uyqu stopped, then resumed as wb3h0eo4a (run wf_78bf54e0-669).
    const [OLD, NEW, ELSE] = ['waqj2uyqu', 'wb3h0eo4a', 'w67fppi8o']
    const RUN = 'wf_78bf54e0-669'
    const PROJECT = 'D:\\Users\\me\\.claude\\projects\\D--Work-project'
    const launchedRun = (id: string, run = RUN, session = 'units'): Part => ({ result: { status: 'async_launched', taskId: id, taskType: 'local_workflow', workflowName: 'judges', runId: run, summary: 'Judges', transcriptDir: `${PROJECT}\\${session}\\subagents\\workflows\\${run}`, scriptPath: 'D:\\s.js' } })
    const flowRun = ($: Engine, w: World, id: string, run = RUN, session = 'units'): Promise<unknown> => {
      w.workflow = launchedRun(id, run, session)
      return $.tool.call({ tool: 'Workflow', tool_use_id: 'toolu_flow', name: 'judges' } as never)
    }
    const pathOf = (session: string, run = RUN): string => `${slashed(PROJECT)}/${session}/workflows/${run}.json`
    /** A record in the app's shape (its long texts cut short): the result and the script come before the status. */
    const record = (taskId: string, status: string, more: Part = {}): string => JSON.stringify({
      runId: RUN, timestamp: '2026-11-30T09:12:44.120Z', taskId, script: 'export const meta = { name: \'judges\' } // ...', scriptPath: 'D:\\s.js', args: null,
      result: status === 'completed' ? ['a: 66 of 100'] : null, agentCount: 9, logs: [], durationMs: 61_234, summary: 'Judges', workflowName: 'judges', title: 'Judges',
      status, startTime: 1_764_493_904_000, phases: [], ...more,
    })
    /** The app writes the file (anew): its time moves. */
    const put = (w: World, session: string, text: string, run = RUN): void => {
      const path = pathOf(session, run)
      w.files[path] = text
      w.stats[path] = { ...w.stats[path], mtimeMs: (w.stats[path]?.mtimeMs ?? 1) + 1 }
    }
    const looked = (w: World): string[] => w.fsLog.filter(one => one.includes('/workflows/'))
    const ids = (w: World): unknown[] => recordTasks(w).map(one => one.id)
    const holdOf = (): { hold: Promise<void>; free: () => void } => {
      let free = (): void => {}
      const hold = new Promise<void>(resolve => { free = resolve })
      return { hold, free }
    }

    for (const beside of [false, true]) {
      test(`killed (stopped or paused in the app), no note${beside ? ', beside a command' : ''}: a helper until a minute after its record is read, then ${beside ? '"false"' : 'nothing'}`, async ($, on) => {
        const { w, clock } = stand(on, fresh())
        await started($)
        await turn($, 't1', async () => {
          if (beside) await bash($)
          await flowRun($, w, OLD)
        })
        await pass(clock, 20_000)
        expect(body(w)).toEqual(BODIES.helper)
        put(w, 'units', record(OLD, 'killed'))
        await pass(clock, 55_000)
        expect(body(w)).toEqual(BODIES.helper)
        await pass(clock, 10_000)
        expect({ body: body(w), tasks: ids(w), dropped: dropped(w) }).toEqual({ body: beside ? BODIES.command : BODIES.nothing, tasks: beside ? ['bgate1'] : [], dropped: [] })
      })
    }
    for (const status of ['completed', 'failed']) {
      test(`${status}, its note not heard: a helper until 10 minutes after its record is read, then nothing`, async ($, on) => {
        const { w, clock } = stand(on, fresh())
        await started($)
        await turn($, 't1', () => flowRun($, w, OLD))
        put(w, 'units', record(OLD, status))
        // Read at the next ping (within 5 s).
        await pass(clock, 5_000)
        await clock.run(9 * MIN + 45_000)
        expect(body(w)).toEqual(BODIES.helper)
        await pass(clock, 20_000)
        expect({ body: body(w), tasks: ids(w) }).toEqual({ body: BODIES.nothing, tasks: [] })
      })
    }
    test('a note that comes before the wait is over ends it at once; the record changes nothing more', async ($, on) => {
      const { w, clock } = stand(on, fresh())
      await started($)
      await turn($, 't1', async () => {
        await bash($)
        await flowRun($, w, OLD)
      })
      put(w, 'units', record(OLD, 'completed'))
      await pass(clock, 10_000)
      await $.prompt.submit(workflowNote(OLD) as never)
      await pass(clock, 5_000)
      expect(body(w)).toEqual(BODIES.command)
      put(w, 'units', record(OLD, 'failed'))
      await clock.run(11 * MIN)
      expect({ body: body(w), tasks: ids(w) }).toEqual({ body: BODIES.command, tasks: ['bgate1'] })
    })
    for (const [status, wait] of [['killed', MIN], ['completed', 10 * MIN]] as const) {
      test(`the PC's sleep does not count in the wait (${status})`, async ($, on) => {
        const { w, clock } = stand(on, fresh())
        await started($)
        await turn($, 't1', () => flowRun($, w, OLD))
        put(w, 'units', record(OLD, status))
        await pass(clock, 5_000)
        await clock.sleepPc(3 * wait)
        expect(body(w)).toEqual(BODIES.helper)
        await clock.run(wait - 15_000)
        expect(body(w)).toEqual(BODIES.helper)
        await pass(clock, 25_000)
        expect(body(w)).toEqual(BODIES.nothing)
      })
    }
    test('a reading stands: the file written again does not start the wait anew', async ($, on) => {
      const { w, clock } = stand(on, fresh())
      await started($)
      await turn($, 't1', () => flowRun($, w, OLD))
      put(w, 'units', record(OLD, 'killed'))
      await pass(clock, 30_000)
      put(w, 'units', record(OLD, 'killed'))
      await pass(clock, 35_000)
      expect(body(w)).toEqual(BODIES.nothing)
    })

    // ---- what changes nothing
    const NOTHING: [string, (w: World) => void][] = [
      ['no file', () => {}],
      ['no folder of the run (another session\'s file)', w => put(w, 'units9', record(OLD, 'killed'))],
      ['a file cut off in its write', w => put(w, 'units', record(OLD, 'killed').slice(0, -1))],
      ['an empty file', w => put(w, 'units', '')],
      ['no object', w => put(w, 'units', '[{"taskId":"waqj2uyqu","status":"killed"}]')],
      ['another task\'s record (a resume wrote over it)', w => put(w, 'units', record(NEW, 'killed'))],
      ['status running', w => put(w, 'units', record(OLD, 'running'))],
      ['status paused', w => put(w, 'units', record(OLD, 'paused'))],
      ['an end status only inside its result and its script', w => put(w, 'units', record(OLD, 'running', { result: [{ status: 'killed' }], script: '"status":"completed"' }))],
      ['a record over 4 MiB (the read refuses it)', w => {
        put(w, 'units', record(OLD, 'killed'))
        w.stats[pathOf('units')] = { ...w.stats[pathOf('units')], size: 5 * 1024 * 1024 }
      }],
    ]
    for (const [what, make] of NOTHING) {
      test(`changes nothing: ${what}`, async ($, on) => {
        const { w, clock } = stand(on, fresh())
        await started($)
        await turn($, 't1', () => flowRun($, w, OLD))
        make(w)
        // Read at the next ping (within 5 s): past both waits then.
        await pass(clock, 5_000)
        await clock.run(11 * MIN)
        expect({ body: body(w), tasks: ids(w) }).toEqual({ body: BODIES.helper, tasks: [OLD] })
        expect(looked(w).length).toBeGreaterThan(0)
        await turn($, 't2', () => stop($, OLD))
        expect(body(w)).toEqual(BODIES.nothing)
      })
    }

    // ---- a dropped workflow, a /clear
    test('a dropped workflow is looked at too: its record ends the drop, so "false" is said again beside a command', async ($, on) => {
      const { w, clock } = stand(on, fresh())
      await started($)
      await turn($, 't1', () => flowRun($, w, OLD))
      await clear($, w)
      await turn($, 'fresh', () => bash($))
      await clock.run(361 * MIN)
      expect({ body: body(w), dropped: dropped(w) }).toEqual({ body: BODIES.notKnown, dropped: [OLD] })
      // Written after the /clear: in the new session's folder.
      put(w, 'units2', record(OLD, 'killed'))
      await pass(clock, 65_000)
      expect({ body: body(w), dropped: dropped(w) }).toEqual({ body: BODIES.command, dropped: [] })
    })
    test('over a /clear: a record in the start\'s folder counts too', async ($, on) => {
      const { w, clock } = stand(on, fresh())
      await started($)
      await turn($, 't1', () => flowRun($, w, OLD))
      await clear($, w)
      await turn($, 'fresh', () => bash($))
      expect(body(w)).toEqual(BODIES.helper)
      put(w, 'units', record(OLD, 'killed'))
      await pass(clock, 65_000)
      expect(body(w)).toEqual(BODIES.command)
    })

    // ---- a resume
    test('a resume ends the older task at once (the real pair); a refused resume and another run end nothing', async ($, on) => {
      const { w, clock } = stand(on, fresh())
      await started($)
      await turn($, 't1', () => flowRun($, w, OLD))
      for (const refused of [{ result: { ...(launchedRun(NEW).result as Part), error: `${RUN} is still running (task ${OLD}). Stop it first` } }, { result: `Error: ${RUN} is paused but its run has not exited yet`, isError: true }]) {
        w.workflow = refused
        await turn($, 't2', () => $.tool.call({ tool: 'Workflow', tool_use_id: 'toolu_flow', name: 'judges' } as never).catch(() => null))
        expect(ids(w)).toEqual([OLD])
      }
      await turn($, 't3', () => flowRun($, w, ELSE, 'wf_aaaa1111-222'))
      expect(ids(w)).toEqual([OLD, ELSE])
      await turn($, 't4', () => flowRun($, w, NEW))
      expect(ids(w)).toEqual([ELSE, NEW])
      // The resume's own record ends it; the other run goes on.
      put(w, 'units', record(NEW, 'killed'))
      await pass(clock, 65_000)
      expect({ body: body(w), tasks: ids(w) }).toEqual({ body: BODIES.helper, tasks: [ELSE] })
      await turn($, 't5', () => stop($, ELSE))
    })
    test('a resume ends a dropped older task too', async ($, on) => {
      const { w, clock } = stand(on, fresh())
      await started($)
      await turn($, 't1', () => flowRun($, w, OLD))
      await clear($, w)
      await turn($, 'fresh', () => bash($))
      await clock.run(361 * MIN)
      expect(dropped(w)).toEqual([OLD])
      await turn($, 't2', () => flowRun($, w, NEW, RUN, 'units2'))
      expect({ dropped: dropped(w), tasks: ids(w), body: body(w) }).toEqual({ dropped: [], tasks: ['bgate1', NEW], body: BODIES.helper })
      await turn($, 't3', () => stop($, NEW))
      expect(body(w)).toEqual(BODIES.command)
    })
    test('two workflows, only one ended: the other stays a helper', async ($, on) => {
      const { w, clock } = stand(on, fresh())
      await started($)
      await turn($, 't1', async () => {
        await flowRun($, w, OLD)
        await flowRun($, w, ELSE, 'wf_aaaa1111-222')
      })
      put(w, 'units', record(OLD, 'killed'))
      await pass(clock, 65_000)
      expect({ body: body(w), tasks: ids(w) }).toEqual({ body: BODIES.helper, tasks: [ELSE] })
      await turn($, 't2', () => stop($, ELSE))
    })

    // ---- the look: never in a turn, one at a time, bounded, read again when it failed
    test('no run (a cloud run, only words, another folder) or no workflow: no file is touched', async ($, on) => {
      const { w, clock } = stand(on, fresh())
      await started($)
      await turn($, 't1', async () => {
        await bash($)
        await flow($)
      })
      await pass(clock, 30_000)
      expect(looked(w)).toEqual([])
      await turn($, 't2', () => stop($, FLOW))
      await pass(clock, 30_000)
      expect(looked(w)).toEqual([])
    })
    test('nothing is read during a turn', async ($, on) => {
      const { w, clock } = stand(on, fresh())
      await started($)
      await $.turn.start({ text: 'go', turnId: 't1' })
      await flowRun($, w, OLD)
      put(w, 'units', record(OLD, 'killed'))
      await pass(clock, 2 * MIN)
      expect(looked(w)).toEqual([])
      await $.turn.complete({ ...ENDED, turnId: 't1' })
      await pass(clock, 70_000)
      expect(body(w)).toEqual(BODIES.nothing)
    })
    test('a stat that never answers: the reports go on, no second look starts, and its late answer still counts', async ($, on) => {
      const { w, clock } = stand(on, fresh())
      await started($)
      await turn($, 't1', () => flowRun($, w, OLD))
      put(w, 'units', record(OLD, 'killed'))
      const { hold, free } = holdOf()
      w.statHold = hold
      // The ping whose look waits still reports, within KEPT_READ_MS of the look's start.
      for (let at = 0; at < 100 && looked(w).length === 0; at++) await clock.advance(100)
      expect(looked(w)).toEqual([`stat ${pathOf('units')}`])
      const atLook = w.reports.length
      await clock.advance(1_500)
      await rest()
      expect(w.reports.length).toBeGreaterThan(atLook)
      const from = w.reports.length
      await pass(clock, 30_000)
      expect(w.reports.length - from).toBeGreaterThan(3)
      expect(looked(w)).toEqual([`stat ${pathOf('units')}`])
      expect(body(w)).toEqual(BODIES.helper)
      w.statHold = null
      free()
      await rest()
      await pass(clock, 65_000)
      expect(body(w)).toEqual(BODIES.nothing)
    })
    test('a turn that begins while the look waits stays busy after its answer', async ($, on) => {
      const { w, clock } = stand(on, fresh())
      await started($)
      await turn($, 't1', () => flowRun($, w, OLD))
      const { hold, free } = holdOf()
      w.statHold = hold
      w.sleepHold = hold
      await clock.advance(5_000)
      await rest()
      await $.turn.start({ text: 'go', turnId: 't2' })
      await rest()
      w.statHold = null
      w.sleepHold = null
      free()
      await rest()
      expect(w.reports.at(-1)?.state).toBe('busy')
      await $.turn.complete({ ...ENDED, turnId: 't2' })
      await rest()
    })
    test('a read that fails is tried again at the next ping, and then counts; an unchanged file is not read again', async ($, on) => {
      const { w, clock } = stand(on, fresh())
      await started($)
      await turn($, 't1', () => flowRun($, w, OLD))
      put(w, 'units', record(OLD, 'running'))
      w.readFails[pathOf('units')] = 1
      await pass(clock, 30_000)
      expect(looked(w).filter(one => one.startsWith('read'))).toEqual([`read ${pathOf('units')}`, `read ${pathOf('units')}`])
      put(w, 'units', record(OLD, 'killed'))
      w.readFails[pathOf('units')] = 1
      await pass(clock, 75_000)
      expect(body(w)).toEqual(BODIES.nothing)
    })

    // ---- over a load of the mod
    const flowTurn: Play = async ($, { w }) => turn($, 't1', () => flowRun($, w, OLD))
    copies('over a load: the run of a listed workflow is kept, and its record ends it', flowTurn, async ($, { w, clock }) => {
      await started($)
      await ownTurn($)
      put(w, 'units', record(OLD, 'killed'))
      await pass(clock, 70_000)
      expect({ body: body(w), tasks: ids(w) }).toEqual({ body: BODIES.nothing, tasks: [] })
    })
    chain('over a load: the run of a dropped workflow is kept too', [
      { play: async ($, { w, clock }) => {
        await turn($, 't1', () => flowRun($, w, OLD))
        await clear($, w)
        await turn($, 'fresh', () => bash($))
        await clock.run(361 * MIN)
        expect(dropped(w)).toEqual([OLD])
        expect(recordOf(w).runs).toEqual([{ task: OLD, run: { id: RUN, project: PROJECT, session: 'units' } }])
      } },
      { over: () => ({ id: 'units2' }), play: async ($, { w, clock }) => {
        await started($)
        await ownTurn($)
        expect(body(w)).toEqual(BODIES.notKnown)
        put(w, 'units2', record(OLD, 'killed'))
        await pass(clock, 70_000)
        expect({ body: body(w), dropped: dropped(w) }).toEqual({ body: BODIES.command, dropped: [] })
      } },
    ])
    copies('a record from B1648\'s version keeps no runs: its workflow stays as it was', flowTurn, async ($, { w, clock }) => {
      await started($)
      await ownTurn($)
      put(w, 'units', record(OLD, 'killed'))
      await pass(clock, 2 * MIN)
      expect({ body: body(w), tasks: ids(w), looked: looked(w) }).toEqual({ body: BODIES.helper, tasks: [OLD], looked: [] })
    }, { between: damaged(({ runs: _runs, ...rest }) => rest) })
    copies('a damaged run is left out, its task and the record stay', flowTurn, async ($, { w, clock }) => {
      await started($)
      await ownTurn($)
      put(w, 'units', record(OLD, 'killed'))
      await pass(clock, 2 * MIN)
      expect({ body: body(w), tasks: ids(w), looked: looked(w) }).toEqual({ body: BODIES.helper, tasks: [OLD], looked: [] })
    }, { between: damaged(r => ({ ...r, runs: [{ task: OLD, run: { id: '../x', project: PROJECT, session: 'units' } }] })) })
    const rowsOf = (...tasks: [string, string][]): Partial<World> => ({ rows: [
      { role: 'user', text: 'go', toolUses: [] },
      ...tasks.map(([id, run]) => ({ role: 'assistant', text: '', toolUses: [{ tool: 'Workflow', tool_use_id: `toolu_${id}`, input: {}, ...launchedRun(id, run) }] })),
      { role: 'assistant', text: 'Started.', toolUses: [] },
    ] })
    copies('a workflow found in the rows gets its run from its result, and its record ends it', flowTurn, async ($, { w, clock }) => {
      await started($)
      await pass(clock, 5_000)
      expect(ids(w)).toEqual([OLD])
      put(w, 'units', record(OLD, 'killed'))
      await clock.run(11 * MIN)
      expect({ body: body(w), tasks: ids(w) }).toEqual({ body: BODIES.nothing, tasks: [] })
    }, { between: damaged(() => 'broken'), after: rowsOf([OLD, RUN]) })
    copies('in the rows, a resume ends the older task', flowTurn, async ($, { w, clock }) => {
      await started($)
      await pass(clock, 5_000)
      expect(ids(w)).toEqual([NEW])
    }, { between: damaged(() => 'broken'), after: rowsOf([OLD, RUN], [NEW, RUN]) })
    // Chat 1's review, 1: the update from 0.45.0. Its record keeps no runs and both tasks of a pair paused and resumed under it; only
    // the rows' resume rule ends the older one at the first read of the rows (else 6 hours).
    copies('the update from 0.45.0: a pair resumed under it, the older one ends by the rows', flowTurn, async ($, { w, clock }) => {
      await started($)
      expect(ids(w)).toEqual([OLD, NEW])
      await pass(clock, 5_000)
      expect(ids(w)).toEqual([NEW])
      await turn($, 't9', () => stop($, NEW))
      expect(ids(w)).toEqual([])
    }, {
      between: damaged(({ runs: _runs, ...rest }) => ({ ...rest, background: [{ id: OLD, ends: null, isLimit: false, isHelper: true }, { id: NEW, ends: null, isLimit: false, isHelper: true }] })),
      after: rowsOf([OLD, RUN], [NEW, RUN]),
    })
    // Chat 1's review, 6: a resume this copy hears before the host's late answer ends the older task the record brings.
    chain('a resume heard before a late answer of the host ends the older task of the record', [
      { play: async ($, { w }) => turn($, 't1', () => flowRun($, w, OLD)) },
      { over: silent, play: async ($, at) => {
        const { w } = at
        await silentStart($, at)
        await turn($, 't2', () => flowRun($, w, NEW))
        await answer(w)
        await ownTurn($)
        expect({ tasks: ids(w), body: body(w) }).toEqual({ tasks: [NEW], body: BODIES.helper })
        await turn($, 't9', () => stop($, NEW))
      } },
    ])

    // ---- chat 1's review, 2: the cases still missing
    test('a task that ends while the look waits: its late answer ends nothing more', async ($, on) => {
      const { w, clock } = stand(on, fresh())
      await started($)
      await turn($, 't1', async () => {
        await bash($)
        await flowRun($, w, OLD)
      })
      put(w, 'units', record(OLD, 'killed'))
      const { hold, free } = holdOf()
      w.statHold = hold
      await pass(clock, 10_000)
      await $.prompt.submit(workflowNote(OLD) as never)
      await pass(clock, 5_000)
      expect(body(w)).toEqual(BODIES.command)
      w.statHold = null
      free()
      await rest()
      await pass(clock, 2 * MIN)
      expect({ body: body(w), tasks: ids(w) }).toEqual({ body: BODIES.command, tasks: ['bgate1'] })
    })
    copies('a load after the old copy read an end: the wait starts again in the new copy', async ($, { w, clock }) => {
      await turn($, 't1', () => flowRun($, w, OLD))
      put(w, 'units', record(OLD, 'killed'))
      await pass(clock, 45_000)
      expect(body(w)).toEqual(BODIES.helper)
    }, async ($, { w, clock }) => {
      await started($)
      await ownTurn($)
      await pass(clock, 45_000)
      expect(body(w)).toEqual(BODIES.helper)
      await pass(clock, 25_000)
      expect(body(w)).toEqual(BODIES.nothing)
    })
    test('a file cut off in its write, then whole: it counts once whole', async ($, on) => {
      const { w, clock } = stand(on, fresh())
      await started($)
      await turn($, 't1', () => flowRun($, w, OLD))
      const whole = record(OLD, 'killed')
      put(w, 'units', whole.slice(0, Math.floor(whole.length / 2)))
      await pass(clock, 70_000)
      expect(body(w)).toEqual(BODIES.helper)
      put(w, 'units', whole)
      await pass(clock, 70_000)
      expect(body(w)).toEqual(BODIES.nothing)
    })
    test('a read that never answers: the reports go on, no second look starts, and its late answer still counts', async ($, on) => {
      const { w, clock } = stand(on, fresh())
      await started($)
      await turn($, 't1', () => flowRun($, w, OLD))
      put(w, 'units', record(OLD, 'killed'))
      const { hold, free } = holdOf()
      w.recordReadHold = hold
      const from = w.reports.length
      await pass(clock, 30_000)
      expect(w.reports.length - from).toBeGreaterThan(3)
      expect(looked(w)).toEqual([`stat ${pathOf('units')}`, `read ${pathOf('units')}`])
      w.recordReadHold = null
      free()
      await rest()
      await pass(clock, 65_000)
      expect(body(w)).toEqual(BODIES.nothing)
    })
    test('a stat that fails changes nothing, and is tried again at the next ping', async ($, on) => {
      const { w, clock } = stand(on, fresh())
      await started($)
      await turn($, 't1', () => flowRun($, w, OLD))
      put(w, 'units', record(OLD, 'killed'))
      w.statFails = true
      await pass(clock, 2 * MIN)
      expect({ body: body(w), reads: looked(w).filter(one => one.startsWith('read')) }).toEqual({ body: BODIES.helper, reads: [] })
      w.statFails = false
      await pass(clock, 70_000)
      expect(body(w)).toEqual(BODIES.nothing)
    })
    // Chat 1's review, 5: a look in flight over a sleep reads the end after it; the sleep is not added to that reading again.
    test('a look in flight over a sleep: the wait counts from its answer, not later', async ($, on) => {
      const { w, clock } = stand(on, fresh())
      await started($)
      await turn($, 't1', () => flowRun($, w, OLD))
      put(w, 'units', record(OLD, 'killed'))
      const { hold, free } = holdOf()
      w.statHold = hold
      await pass(clock, 5_000)
      clock.jump(30 * MIN)
      w.statHold = null
      free()
      await rest()
      await pass(clock, 70_000)
      expect(body(w)).toEqual(BODIES.nothing)
    })
  })
})

describe('0.38.1: the record and the conversation\'s rows, read by themselves', () => {
  const RECORD = {
    copy: 2, born: 4, at: 50, run: 5, seq: 1000, tickets: 1, typedRun: 'r', isMarked: true, report: { state: 'idle', since: 5, background: true }, word: 'w1', wordTurn: 4,
    background: [{ id: 'bgate1', ends: null, isLimit: false }, { id: 'mgate1', ends: 99, isLimit: true }, { id: 'wflow1', ends: 98, isLimit: true, isHelper: true }], dropped: ['wflow2'], runs: [{ task: 'wflow2', run: { id: 'wf_78bf54e0-669', project: 'D:\\p', session: 'units' } }], unsureUntil: 70, isTurnDoubted: false, turn: { since: 3, isTold: false, asked: true, reported: true, step: 'B12', more: false, entered: ['w1'] },
    forms: 1, asks: [{ id: 'Q7', text: 'Which port?' }], popups: ['Q9'], last: { answer: 'a', asked: false, ended: null, step: null },
    start: ['s'], blockAsks: ['Q1'], blockLeft: [], typed: ['w1'], held: null, waiting: null,
    takes: { count: 1, steps: [['B13', 1]], envelopes: [] }, isClearLate: true,
    calls: { open: [{ id: 'toolu_a', ends: null }, { id: 'toolu_b', ends: 88 }], until: 77, ended: ['bgone1'] }, me: { name: 'Units', role: 'worker' }, dir: 'D:/x', role: 'worker',
  }

  test('a whole record is read as it was written; what says whether the chat works must be whole', () => {
    expect(parseKept(copyOf(RECORD))).toEqual(RECORD as never)
    expect(parseKept({ ...RECORD, unsureUntil: null })?.unsureUntil).toBe(null)
    for (const part of ['copy', 'run', 'seq', 'tickets', 'typedRun', 'report', 'background', 'unsureUntil', 'isTurnDoubted', 'turn', 'forms']) {
      expect(parseKept({ ...RECORD, [part]: undefined }), part).toBe(null)
      expect(parseKept({ ...RECORD, [part]: 'x'.repeat(part === 'typedRun' ? 0 : 1) }), part).toBe(null)
    }
    expect(parseKept({ ...RECORD, background: [{ id: 'bgate1', ends: 'soon', isLimit: false }] })).toBe(null)
    expect(parseKept({ ...RECORD, background: [{ id: 'bgate1', ends: null }] })).toBe(null)
    expect(parseKept({ ...RECORD, report: { ...RECORD.report, state: 'asleep' } })).toBe(null)
    // B1647: a record of 0.39.0 has no calls and is whole; one with a damaged part of them is not.
    expect(parseKept({ ...RECORD, calls: undefined })?.calls).toEqual({ open: [], until: null, ended: [] })
    expect(parseKept({ ...RECORD, calls: { ...RECORD.calls, ended: 'x' } })?.calls.ended).toEqual([])
    for (const calls of [null, 'x', [], {}, { open: [{ id: 5, ends: null }], until: null }, { open: [{ id: '', ends: null }], until: null }, { open: [{ id: 'toolu_a' }], until: null }, { open: [], until: 'soon' }, { open: [] }]) {
      expect(parseKept({ ...RECORD, calls }), JSON.stringify(calls)).toBe(null)
    }
    // B1648: a record of 0.40.0 has no dropped helpers and no mark on a task, and is whole; a damaged part of either is not believed.
    expect(parseKept({ ...RECORD, dropped: undefined })?.dropped).toEqual([])
    for (const dropped of ['x', {}, [5], [''], ['no id']]) expect(parseKept({ ...RECORD, dropped }), JSON.stringify(dropped)).toBe(null)
    for (const isHelper of [false, 'x', 1, null]) expect(parseKept({ ...RECORD, background: [{ id: 'wflow1', ends: null, isLimit: false, isHelper }] })).toBe(null)
    // Whether a helper runs is asked anew, never read.
    expect('agents' in (parseKept({ ...RECORD, report: { ...RECORD.report, agents: false } })?.report ?? { agents: 1 })).toBe(false)
    // B1645: a record of 0.44.0 names no born, and a damaged one is not known: both are 0, and the record is whole.
    expect(parseKept({ ...RECORD, born: undefined })?.born).toBe(0)
    expect(parseKept({ ...RECORD, born: 'x' })?.born).toBe(0)
    // B1696: a record of 0.45.0 keeps no runs and is whole; a damaged run is left out, its task and the record stay.
    expect(parseKept({ ...RECORD, runs: undefined })?.runs).toEqual([])
    for (const runs of ['x', {}, null]) expect(parseKept({ ...RECORD, runs })?.runs, JSON.stringify(runs)).toEqual([])
    const good = RECORD.runs[0]
    const bad = [{ task: 'no id', run: good?.run }, { task: 'wflow2' }, { task: 'wflow2', run: { ...good?.run, id: '../x' } }, { task: 'wflow2', run: { ...good?.run, project: '' } }, { task: 'wflow2', run: { ...good?.run, session: 'a/b' } }, 5]
    expect(parseKept({ ...RECORD, runs: [...bad, good] })).toEqual(RECORD as never)
    expect(parseKept(null)).toBe(null)
    expect(parseKept([])).toBe(null)
  })

  test('how a copy begins: both the host and the process must say the same', () => {
    const at = (raw: unknown, mark: string | null, isWritten = true): unknown => beginOf({ raw, isWritten, mark }, 60)
    expect(at(RECORD, 'r')).toEqual({ how: 'goOn', kept: RECORD })
    expect(at(RECORD, null)).toEqual({ how: 'unsure', isHere: false })
    expect(at(RECORD, 'other')).toEqual({ how: 'unsure', isHere: false })
    expect((at({ ...RECORD, isMarked: false }, null) as { how: string }).how).toBe('goOn')
    expect(at(undefined, null, false)).toEqual({ how: 'new' })
    expect(at(undefined, null)).toEqual({ how: 'unsure', isHere: true })
    expect(at({ ...RECORD, background: 7 }, 'r')).toEqual({ how: 'unsure', isHere: true })
    // B1645 (fix 4): what was written may be this copy's own panes alone: no earlier copy here. A damaged record is an earlier one's.
    expect(beginOf({ raw: undefined, isWritten: true, mark: null, isOwn: true }, 60)).toEqual({ how: 'unsure', isHere: false })
    expect(beginOf({ raw: undefined, isWritten: true, mark: null, isOwn: false }, 60)).toEqual({ how: 'unsure', isHere: true })
    // B1640 (remark 1): a record of this process that no copy kept fresh is not sure (an earlier copy here): written over 3 minutes
    // ago, or after now. Up to 3 minutes it goes on; one without its time (a copy before 0.47.0) goes on as before (chat 1's review);
    // another process's stays as it was.
    expect(beginOf({ raw: RECORD, isWritten: true, mark: 'r' }, 50 + 3 * MIN)).toEqual({ how: 'goOn', kept: RECORD })
    expect(beginOf({ raw: RECORD, isWritten: true, mark: 'r' }, 51 + 3 * MIN)).toEqual({ how: 'unsure', isHere: true })
    expect(beginOf({ raw: RECORD, isWritten: true, mark: 'r' }, 49)).toEqual({ how: 'unsure', isHere: true })
    expect(beginOf({ raw: { ...RECORD, at: undefined }, isWritten: true, mark: 'r' }, 60 + 60 * MIN)).toEqual({ how: 'goOn', kept: { ...RECORD, at: null } })
    expect(beginOf({ raw: { ...RECORD, at: 'soon' }, isWritten: true, mark: 'r' }, 60)).toEqual({ how: 'goOn', kept: { ...RECORD, at: null } })
    expect(beginOf({ raw: RECORD, isWritten: true, mark: 'other' }, 51 + 3 * MIN)).toEqual({ how: 'unsure', isHere: false })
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
      // B1648: this mod's own refusal in a pause (a real row), and a call with no answer yet, ended nothing.
      { role: 'assistant', text: '', toolUses: [{ tool: 'TaskStop', input: { task_id: 'mon333' }, isError: true, text: '<tool_use_error>The person pauses all chats: end your turn.\n(This TaskStop call did not run, so that you read this first.)</tool_use_error>' }] },
      call('TaskStop', { task_id: 'mon333' }),
      { role: 'user', text: '<task-notification><task-id>one111</task-id><status>completed</status></task-notification>' },
      // An answer that only speaks of a note ends nothing.
      { role: 'assistant', text: '<task-notification><task-id>mon333</task-id><status>completed</status></task-notification>', toolUses: [] },
    ] as never)).toEqual({ open: [{ id: 'mon333', mostMs: 5 }], ended: ['two222', 'one111'] })
    // A command has no time of its own; a Monitor its own, 30 minutes at most, also one with none.
    expect(backgroundIn([
      call('Bash', {}, { backgroundTaskId: 'one111' }), call('Monitor', {}, { taskId: 'mon222', timeoutMs: 90 * MIN }), call('Monitor', {}, { taskId: 'mon333', timeoutMs: 0, persistent: true }),
    ] as never).open).toEqual([{ id: 'one111', mostMs: null }, { id: 'mon222', mostMs: 30 * MIN }, { id: 'mon333', mostMs: 30 * MIN }])
    // B1648: a workflow is a helper (by its id, else by its answer's words), with no time of its own.
    const flow = { status: 'async_launched', taskId: 'w2wzispue', taskType: 'local_workflow' }
    expect(backgroundIn([
      call('Workflow', {}, flow), { role: 'assistant', toolUses: [{ tool: 'Workflow', input: {}, text: 'Workflow launched in background. Task ID: w67fppi8o\nSummary: Judges' }] },
      call('Workflow', {}, { ...flow, taskId: 'wbad1', error: 'SyntaxError' }), { role: 'assistant', toolUses: [{ tool: 'Workflow', input: {}, text: 'No run has the task_id wbad2', isError: true }] },
    ] as never).open).toEqual([{ id: 'w2wzispue', mostMs: null, isHelper: true }, { id: 'w67fppi8o', mostMs: null, isHelper: true }])
    expect(backgroundIn([call('Workflow', {}, flow), call('TaskStop', { task_id: 'w2wzispue' }, 'stopped')] as never)).toEqual({ open: [], ended: ['w2wzispue'] })
    // B1696 (chat 1's review, 1): the real pair of 2026-11-29 and 30: waqj2uyqu, then its resume wb3h0eo4a with the same run.
    const DIR = 'C:\\Users\\me\\.claude\\projects\\C--Web-p\\4f57b1d6-eab9-4111-985f-6d23532e1251\\subagents\\workflows\\wf_78bf54e0-669'
    const launch = (taskId: string): unknown => ({ status: 'async_launched', taskId, taskType: 'local_workflow', workflowName: 'judges', runId: 'wf_78bf54e0-669', summary: 'Judges', transcriptDir: DIR, scriptPath: 'C:\\s.js' })
    const run = { id: 'wf_78bf54e0-669', project: 'C:\\Users\\me\\.claude\\projects\\C--Web-p', session: '4f57b1d6-eab9-4111-985f-6d23532e1251' }
    expect(backgroundIn([call('Workflow', {}, launch('waqj2uyqu')), call('Workflow', {}, launch('wb3h0eo4a'))] as never))
      .toEqual({ open: [{ id: 'wb3h0eo4a', mostMs: null, isHelper: true, run }], ended: ['waqj2uyqu'] })
  })

  test('the rows name the call of each task, and the calls that may start one and still run', () => {
    const use = (tool: string, id: string, more: object = {}): unknown => ({ role: 'assistant', toolUses: [{ tool, tool_use_id: id, input: {}, ...more }] })
    expect(backgroundIn([use('Bash', 'toolu_a', { result: MOVED })] as never).open).toEqual([{ id: 'blong1', mostMs: null, call: 'toolu_a' }])
    expect(callsOpen([
      use('Bash', 'toolu_old'), { role: 'user', text: 'go' }, use('Bash', 'toolu_a'), use('PowerShell', 'toolu_b'), use('Monitor', 'toolu_c'), use('Workflow', 'toolu_w'), use('Read', 'toolu_d'),
      use('Bash', 'toolu_e', { text: '' }), use('Bash', 'toolu_f', { isError: true }), use('Bash', 'toolu_g', { result: {} }),
    ] as never).sort()).toEqual(['toolu_a', 'toolu_b', 'toolu_c', 'toolu_w'])
    expect(callsOpen([])).toEqual([])
  })

  test('a call with no result since the last prompt still runs, also beside one that is done', () => {
    const open = { role: 'assistant', toolUses: [{ tool: 'Bash', input: {} }] }
    const done = { role: 'assistant', toolUses: [{ tool: 'Read', input: {}, result: 'x' }] }
    const result = { role: 'user', text: '', toolResults: [{ tool_use_id: 'b' }] }
    expect(isCallOpen([open])).toBe(true)
    expect(isCallOpen([open, { role: 'user', text: '' }])).toBe(true)
    expect(isCallOpen([{ role: 'user', text: 'go' }, open, done, result, { role: 'assistant', text: 'Meanwhile:', toolUses: [] }])).toBe(true)
    // A result may carry a text of its own: it is no prompt. A prompt is: what stood open before it does not run any more.
    expect(isCallOpen([open, { ...result, text: 'a reminder' }, done])).toBe(true)
    expect(isCallOpen([open, { role: 'user', text: 'never mind' }, done])).toBe(false)
    expect(isCallOpen([{ role: 'assistant', toolUses: [{ tool: 'Bash', input: {}, result: {} }] }])).toBe(false)
    expect(isCallOpen([{ role: 'assistant', toolUses: [{ tool: 'Bash', input: {}, text: '' }] }])).toBe(false)
    expect(isCallOpen([])).toBe(false)
  })
})

describe('B1653: a load of the mod during a compaction', () => {
  const compactingOf = (one: unknown): unknown => (one as { compacting?: unknown }).compacting
  copies('the new copy holds nothing and tells the board of no compaction: what waits for the chat is typed in at its next ping', async ($, { w }) => {
    w.compactHold = new Promise<void>(() => {})
    void $.session.compact({ trigger: 'manual', messages: [{ role: 'user' as const, text: 'the transcript', toolUses: [] }] } as never).catch(() => null)
    await rest()
    expect(typeof compactingOf(w.reports.at(-1))).toBe('number')
  }, async ($, { w, clock }) => {
    await started($)
    w.waiting = [{ id: 'w1', text: 'after the load' }]
    await pass(clock, 5_000)
    expect(w.reports.map(compactingOf).every(one => one === undefined)).toBe(true)
    expect(w.typed).toEqual(['after the load'])
  })
})

describe('B1737: a popup or a question form still open after a load: no time limit ends it while the rows show it open', () => {
  // Each case for an app popup and for the question form. Two older gaps are not in it (a load in a popup's first minute, and a
  // popup answered while a call beside it runs on): logs/popup-limit-trial/README.md.
  const HOUR = 60 * MIN
  const FOLDER = { tool: 'mcp__ccd_directory__change_directory', tool_use_id: 'toolu_folder', path: 'D:/Work/project' }
  /** What the chat said, without repeats. */
  const moves = (w: World): string[] => said(w).filter((one, at, all) => one !== all[at - 1])
  const closed = (w: World): string[] => w.worked.filter(one => one.action === 'withdraw' || one.action === 'answered-in-chat').map(one => `${String(one.action)} ${String(one.id)}`)
  /** All a look could do wrong: what it said, what it closed, cleared or typed, and each turn's end it told. */
  const all = (w: World): unknown => ({ moves: moves(w), closed: closed(w), cleared: w.order.filter(one => one === '/clear' || one === '/compact').length, typed: w.typed.length, ends: turnEnds(w).length })
  const UNTOUCHED = { moves: ['asking'], closed: [], cleared: 0, typed: 0, ends: 0 }
  const kept = (w: World): unknown => ({ turn: recordOf(w).turn !== null, isTurnDoubted: recordOf(w).isTurnDoubted, forms: recordOf(w).forms })
  const KEPT = { turn: true, isTurnDoubted: false, forms: 1 }
  type Use = { result?: unknown; text?: string; isError?: true }
  const rowsOf = (tool: string, id: string, more: Use = {}): unknown[] => [{ role: 'user', text: 'go', toolUses: [] }, { role: 'assistant', text: '', toolUses: [{ tool, tool_use_id: id, input: {}, ...more }] }]
  /** The record as 0.40.0 writes it. */
  const asOf040 = damaged(record => {
    const { dropped: _dropped, ...rest } = record
    return rest
  })
  type Kind = { what: string; before: Play; rows: (more?: Use) => unknown[]; closes: string }
  const KINDS: Kind[] = [
    {
      what: 'popup', closes: 'withdraw Q969', rows: more => rowsOf(FOLDER.tool, FOLDER.tool_use_id, more),
      before: async ($, { w, clock }) => {
        w.formHold = new Promise<void>(() => {})
        await $.turn.start({ text: 'go', turnId: 't1' })
        void $.tool.call(FOLDER as never).catch(() => undefined)
        await pass(clock, 2 * MIN)
        expect(last(w)).toBe('asking')
      },
    },
    {
      what: 'form', closes: 'answered-in-chat Q969', rows: more => rowsOf('AskUserQuestion', 'toolu_form', more),
      before: async ($, { w }) => {
        w.formHold = new Promise<void>(() => {})
        await $.turn.start({ text: 'go', turnId: 't1' })
        void $.tool.call(FORM as never).catch(() => undefined)
        await rest()
        expect(last(w)).toBe('asking')
      },
    },
  ]
  const ASKED = { before: { answers: { ask: { id: 'Q969', text: 'Q969' } } } }
  const read = ($: Engine): Promise<unknown> => $.tool.call({ tool: 'Read', file_path: 'x' } as never)
  /** A /clear that the person types, with all the mod does after it (its card moves, so its pings report again). */
  const cleared = async ($: Engine, w: World): Promise<void> => {
    w.rows = []
    await $.session.end({ reason: 'clear', sessionId: w.id, resume: { id: w.id } } as never)
    w.id = 'units2'
    await rest()
    await $.command.run({ command: 'clear', args: '', origin: { kind: 'composer' } } as never)
    await rest()
  }

  /**
   * Chat 1's review, 2: the rows can't be read from a look that found the call open until the look just before TAKEN_MOST_MS from it;
   * then they show it open again, and the first look past that time reads them. `openRows` are put back at once after that look.
   */
  const pastTheLimitOpen = async (w: World, clock: Clock, openRows: unknown[]): Promise<void> => {
    // A look reads the rows within 10 minutes (every 3 and a ping); a mod that reads no more fails here, not by a time limit.
    const looked = async (): Promise<void> => {
      const before = w.reads.length
      for (let waited = 0; w.reads.length === before && waited < 10 * MIN; waited += 5_000) await pass(clock, 5_000)
      expect(w.reads.length).toBeGreaterThan(before)
    }
    await looked()
    const seen = clock.now()
    w.rows = null
    // Looks come every 3 minutes (and a ping): one in the last ones before the limit reads nothing, and none comes after it until then.
    await clock.run(350 * MIN)
    while (clock.now() - seen < TAKEN_MOST - 5_000) await pass(clock, 5_000)
    w.rows = openRows
    await looked()
    expect(clock.now() - seen).toBeGreaterThanOrEqual(TAKEN_MOST)
    await clock.run(30 * MIN)
  }
  const TAKEN_MOST = 6 * HOUR

  for (const kind of KINDS) {
    const open: Play = async ($, { w }) => {
      w.rows = kind.rows()
      await started($)
    }
    const at = (name: string, then: Play, o: Parameters<typeof copies>[3] = {}): void => {
      copies(`${kind.what}: ${name}`, kind.before, async ($, here) => {
        await open($, here)
        await then($, here)
      }, { ...ASKED, ...o })
    }

    // 1. It stays open.
    at('5 h 50, record 0.40.0', async (_$, { w, clock }) => {
      await clock.run(350 * MIN)
      expect([all(w), kept(w)]).toEqual([UNTOUCHED, KEPT])
    }, { between: asOf040 })
    at('6 h 10, record 0.40.0', async (_$, { w, clock }) => {
      await clock.run(370 * MIN)
      expect([all(w), kept(w)]).toEqual([UNTOUCHED, KEPT])
    }, { between: asOf040 })
    at('30 h', async (_$, { w, clock }) => {
      await clock.run(30 * HOUR)
      expect([all(w), kept(w)]).toEqual([UNTOUCHED, KEPT])
    })
    chain(`${kind.what}: two loads, 8 h and then 8 h`, [
      { play: kind.before, over: () => ({ answers: ASKED.before.answers }) },
      { play: async ($, here) => {
        await open($, here)
        await here.clock.run(8 * HOUR)
        expect([all(here.w), kept(here.w)]).toEqual([UNTOUCHED, KEPT])
      } },
      { play: async ($, here) => {
        await open($, here)
        await here.clock.run(8 * HOUR)
        expect([all(here.w), kept(here.w)]).toEqual([UNTOUCHED, KEPT])
      } },
    ])

    // 2. It ends after 7 hours, each way. `busy` and `idle` once, the ask closed once, the turn's end told at most once.
    at('end: answered, the model calls at once', async ($, { w, clock }) => {
      await clock.run(7 * HOUR)
      w.rows = kind.rows({ result: {}, text: 'ok' })
      await read($)
      await rest()
      expect(moves(w)).toEqual(['asking', 'busy'])
      await $.turn.complete({ ...ENDED, turnId: 't1' })
      await rest()
      expect(all(w)).toEqual({ ...UNTOUCHED, moves: ['asking', 'busy', 'idle'], closed: [kind.closes], ends: 1 })
    })
    at('end: answered, the model writes for 4 minutes (a look finds no open call), then calls', async ($, { w, clock }) => {
      await clock.run(7 * HOUR)
      w.rows = kind.rows({ result: {}, text: 'ok' })
      await clock.run(4 * MIN)
      expect(moves(w)).toEqual(['asking'])
      await read($)
      await rest()
      expect(moves(w)).toEqual(['asking', 'busy'])
    })
    at('end: refused, and the turn stops', async ($, { w, clock }) => {
      await clock.run(7 * HOUR)
      w.rows = kind.rows({ isError: true, text: 'refused' })
      await $.turn.complete({ ...ENDED, answer: '', isAborted: true, reason: 'aborted', turnId: 't1' })
      await rest()
      expect({ ...(all(w) as object), ends: 0 }).toEqual({ ...UNTOUCHED, moves: ['asking', 'idle'], closed: [kind.closes] })
    })
    at('end: a new prompt, and no copy heard the old turn end', async ($, { w, clock }) => {
      await clock.run(7 * HOUR)
      w.rows = [...kind.rows(), { role: 'user', text: 'never mind', toolUses: [] }]
      await $.turn.start({ text: 'never mind', turnId: 't2' })
      await rest()
      expect({ moves: moves(w), closed: closed(w) }).toEqual({ moves: ['asking', 'busy'], closed: [kind.closes] })
    })
    at('end: nobody hears it, the rows show the result: idle once, after two looks', async (_$, { w, clock }) => {
      await clock.run(7 * HOUR)
      w.rows = [...kind.rows({ isError: true, text: 'refused' }), { role: 'assistant', text: 'Then I stop here.', toolUses: [] }]
      await clock.run(2.5 * MIN)
      expect(moves(w)).toEqual(['asking'])
      await clock.run(8 * MIN)
      expect(moves(w)).toEqual(['asking', 'idle'])
    })
    at('end: a /clear right after the turn was stopped', async ($, { w, clock }) => {
      await clock.run(7 * HOUR)
      await $.turn.complete({ ...ENDED, answer: '', isAborted: true, reason: 'aborted', turnId: 't1' })
      await cleared($, w)
      await pass(clock, 30_000)
      expect({ moves: moves(w), closed: closed(w) }).toEqual({ moves: ['asking', 'idle'], closed: [kind.closes] })
    })
    for (const hours of [1, 7]) {
      at(`end: a /clear alone after ${String(hours)} h (no copy heard the turn end)`, async ($, { w, clock }) => {
        await clock.run(hours * HOUR)
        await cleared($, w)
        await pass(clock, 30_000)
        expect(moves(w)).toEqual(['asking', 'idle'])
        await $.turn.start({ text: 'go', turnId: 't2' })
        await $.turn.complete({ ...ENDED, turnId: 't2' })
        await rest()
        expect({ moves: moves(w), closed: closed(w) }).toEqual({ moves: ['asking', 'idle', 'busy', 'idle'], closed: [kind.closes] })
      })
    }
    at('end: the process ends', async ($, { w, clock }) => {
      await clock.run(7 * HOUR)
      await $.session.end({ reason: 'exit', sessionId: 'units' } as never)
      await rest()
      expect(moves(w)).toEqual(['asking', 'ended'])
    })

    // 3. Rows that can't be read.
    at('rows never readable: idle after 6 h, as today', async (_$, { w, clock }) => {
      w.rows = null
      await clock.run(350 * MIN)
      expect(moves(w)).toEqual(['asking'])
      await clock.run(20 * MIN)
      expect(moves(w)).toEqual(['asking', 'idle'])
    })
    at('one read fails after 7 h', async (_$, { w, clock }) => {
      await clock.run(7 * HOUR)
      w.rows = null
      await clock.run(3.5 * MIN)
      w.rows = kind.rows()
      await clock.run(10 * MIN)
      expect([all(w), kept(w)]).toEqual([UNTOUCHED, KEPT])
    })
    at('rows not readable any more after 7 h: idle 6 h later, not at once', async (_$, { w, clock }) => {
      await clock.run(7 * HOUR)
      w.rows = null
      await clock.run(350 * MIN)
      expect(moves(w)).toEqual(['asking'])
      await clock.run(20 * MIN)
      expect(moves(w)).toEqual(['asking', 'idle'])
    })
    at('a read that never answers, from 7 h on: idle 6 h later', async (_$, { w, clock }) => {
      await clock.run(7 * HOUR)
      w.rowsHold = new Promise<void>(() => {})
      await clock.run(350 * MIN)
      expect(moves(w)).toEqual(['asking'])
      await clock.run(20 * MIN)
      expect(moves(w)).toEqual(['asking', 'idle'])
    })

    // 4. A PC that slept.
    at('the PC sleeps 9 h after 7 h, and the first read after it fails', async (_$, { w, clock }) => {
      await clock.run(7 * HOUR)
      w.rows = null
      await clock.sleepPc(9 * HOUR)
      await clock.run(4 * MIN)
      w.rows = kind.rows()
      await clock.run(10 * MIN)
      expect([all(w), kept(w)]).toEqual([UNTOUCHED, KEPT])
    })

    // 5. Chat 1's review: the rows come before the limit; a read that is only slow still counts.
    at('rows unreadable until just before 6 h after a look saw the call open, then the first look past them reads it open: kept', async (_$, { w, clock }) => {
      await clock.run(7 * HOUR)
      await pastTheLimitOpen(w, clock, kind.rows())
      expect([all(w), kept(w)]).toEqual([UNTOUCHED, KEPT])
    })
    at('every read answers late (after its look stopped waiting) from 7 h on, the call still open: asking 8 h later', async (_$, { w, clock }) => {
      await clock.run(7 * HOUR)
      w.rowsLate = true
      await clock.run(8 * HOUR)
      expect([all(w), kept(w)]).toEqual([UNTOUCHED, KEPT])
      // The read of the last look answers before the test ends, so nothing of the mod runs on after it.
      await pass(clock, 5_000)
    })
    at('end: nobody hears it, every read answers late (after its look stopped waiting): idle a few looks later, not 6 h later', async (_$, { w, clock }) => {
      await clock.run(7 * HOUR)
      w.rowsLate = true
      w.rows = [...kind.rows({ isError: true, text: 'refused' }), { role: 'assistant', text: 'Then I stop here.', toolUses: [] }]
      await clock.run(20 * MIN)
      expect(moves(w)).toEqual(['asking', 'idle'])
      await pass(clock, 5_000)
    })
  }

  // 6. Other states with an open call.
  copies('other: a turn with a long command, no question: busy for 30 h', async $ => {
    await $.turn.start({ text: 'go', turnId: 't1' })
  }, async ($, { w, clock }) => {
    w.rows = rowsOf('Bash', 'a')
    await started($)
    await clock.run(30 * HOUR)
    expect(moves(w)).toEqual(['busy'])
  })
  copies('other: an unsure start with a question open in the rows: still doubted after 30 h, so no clear', async $ => {
    await $.turn.start({ text: 'go', turnId: 't1' })
  }, async ($, { w, clock }) => {
    w.rows = rowsOf('AskUserQuestion', 'b')
    await started($)
    await clock.run(30 * HOUR)
    expect({ moves: moves(w), isTurnDoubted: recordOf(w).isTurnDoubted }).toEqual({ moves: ['idle+background', 'idle'], isTurnDoubted: true })
  }, { between: older })
  copies('other: an unsure start, rows unreadable until just before 6 h after a look saw a question open, then read open past them: still doubted', async $ => {
    await $.turn.start({ text: 'go', turnId: 't1' })
  }, async ($, { w, clock }) => {
    w.rows = rowsOf('AskUserQuestion', 'b')
    await started($)
    await clock.run(30 * MIN)
    await pastTheLimitOpen(w, clock, rowsOf('AskUserQuestion', 'b'))
    expect(recordOf(w).isTurnDoubted).toBe(true)
  }, { between: older })
})

// B1645: the small remarks of the check of 0.38.1 (batch 2). Each case names its fix; what failing would look like stands beside the
// change in register.tsx.
describe('B1645: small remarks about a load of the mod', () => {
  let answers = (): void => {}
  const silent = (): Partial<World> => ({ stateHold: new Promise<void>(resolve => { answers = resolve }) })
  const silentStart: Play = async ($, { clock }) => {
    const start = $.session.start(START)
    await clock.advance(1_000)
    await start
    await rest()
  }
  const answer = async (w: World): Promise<void> => {
    w.stateHold = null
    answers()
    await rest()
  }
  const noteRow = (id: string): unknown => ({ role: 'user', text: (NOTE(id) as { text: string }).text, toolUses: [] })
  const unsure = (from: Left): Left => ({ ...later(MIN)(from), env: {} })

  // ---- fix 1: the end of a task that came between the two copies
  copies('fix 1: a turn that begins before the first ping and adds over 60 rows: the end of the task is found all the same', waits, async ($, { w, clock }) => {
    w.rows = [noteRow('bgate1')]
    await started($)
    await $.turn.start({ text: 'go on', turnId: 't2' })
    await pass(clock, 5_000)
    w.rows = [...w.rows, ...Array.from({ length: 70 }, () => ({ role: 'assistant', text: 'x', toolUses: [] }))]
    await $.turn.complete({ ...ENDED, turnId: 't2' })
    await rest()
    expect(last(w)).toBe('idle')
    expect(recordOf(w).background).toEqual([])
  })
  copies('fix 1: a first read of the rows that fails is tried again at the next ping', waits, async ($, { w, clock }) => {
    await started($)
    await pass(clock, 5_000)
    expect(last(w)).toBe('idle+background')
    w.rows = [noteRow('bgate1')]
    await pass(clock, 5_000)
    expect(last(w)).toBe('idle')
  })

  // ---- fix 2: a PC that sleeps
  chain('fix 2: the host answers after a sleep: the ten minutes of not sure count from its answer, not eight hours later', [
    { play: waits },
    { between: unsure, over: silent, play: async ($, at) => {
      await silentStart($, at)
      expect(last(at.w)).toBe('idle+background')
      at.clock.jump(8 * 60 * MIN)
      await answer(at.w)
      await at.clock.run(9 * MIN)
      expect(last(at.w)).toBe('idle+background')
      await at.clock.run(2 * MIN)
      expect(last(at.w)).toBe('idle')
    } },
  ])
  // The record's task has an end of ours, an hour from the load: a task with no end would get one from the answer's own clock read,
  // and so would show no move of its own (the mutant run of 2026-12-06 found that).
  let limitAt = 0
  const limited = (from: Left): Left => {
    limitAt = from.now + 60 * MIN
    const kept = from.host.kept as Cell & { value: Record<string, unknown> }
    return { ...from, host: { ...from.host, kept: { ...kept, value: { ...kept.value, background: [{ id: 'bgate1', ends: limitAt, isLimit: true }] } } } }
  }
  chain('fix 2: ... and the limits of the record move by that sleep, as they would after the answer', [
    { play: waits },
    { between: limited, over: silent, play: async ($, at) => {
      await silentStart($, at)
      at.clock.jump(8 * 60 * MIN)
      await answer(at.w)
      await pass(at.clock, 5_000)
      const [task] = recordOf(at.w).background as { id: string; ends: number }[]
      expect(task?.id).toBe('bgate1')
      expect(task?.ends ?? 0).toBeGreaterThan(limitAt + 479 * MIN)
      expect(task?.ends ?? 0).toBeLessThan(limitAt + 481 * MIN)
    } },
  ])
  copies('fix 2: the pause read after a sleep, a call, then the ping: a turn taken over is still looked at after 15 quiet minutes', async ($, { w }) => {
    await $.turn.start({ text: 'go', turnId: 't1' })
    await rest()
    expect(last(w)).toBe('busy')
  }, async ($, { w, clock }) => {
    w.rows = [{ role: 'user', text: 'go', toolUses: [] }]
    await started($)
    await pass(clock, 5_000)
    clock.jump(8 * 60 * MIN)
    await $.prompt.submit({ text: 'and now', origin: { kind: 'composer' } } as never)
    await $.tool.call({ tool: 'Read', file_path: 'x' } as never)
    await rest()
    expect(last(w)).toBe('busy')
    await clock.run(25 * MIN)
    expect(last(w)).toBe('idle')
  })

  // ---- fix 3: the copy's number
  copies('fix 3: another copy wrote first, with the number this one would take: this one takes the next', waits, async ($, { w, clock }) => {
    const cell = w.host.kept as Cell
    const record = cell.value as Record<string, unknown>
    w.pinned = copyOf(cell)
    w.host.kept = { value: { ...record, copy: 2, born: 1 }, version: cell.version + 1 }
    await started($)
    await pass(clock, 5_000)
    expect(recordOf(w).copy).toBe(3)
    expect(w.wrote.map(one => one.copy)).toEqual([3])
  }, { between: later(MIN) })
  chain('fix 3: an older copy that decides after a newer one has written takes no number above it, and writes nothing', [
    { play: waits },
    { between: later(MIN), over: silent, play: async ($, at) => {
      await silentStart($, at)
      const cell = at.w.host.kept as Cell
      const newer = { ...(cell.value as Record<string, unknown>), copy: 2, born: 3 }
      at.w.host.kept = { value: newer, version: cell.version + 1 }
      await answer(at.w)
      await pass(at.clock, 10_000)
      expect(at.w.wrote).toEqual([])
      expect(recordOf(at.w)).toEqual(newer)
    } },
  ])

  // ---- fix 4: a new process whose panes wrote before the host's late answer
  chain('fix 4: a new process whose panes write before the host\'s late answer reads no old task from the rows', [
    { play: waits },
    { between: from => later(MIN)(gone(from)), over: () => ({ keptFails: true, rows: [{ role: 'assistant', text: '', toolUses: [{ tool: 'Bash', tool_use_id: 'b', input: {}, result: { backgroundTaskId: 'bold1' } }] }] }), play: async ($, at) => {
      await started($)
      await pass(at.clock, 10_000)
      expect(at.w.host.chats?.version ?? 0).toBeGreaterThan(0)
      expect(at.w.wrote).toEqual([])
      at.w.keptFails = false
      await pass(at.clock, 5_000)
      expect(at.w.wrote.length).toBeGreaterThan(0)
      expect(at.w.reads).not.toContain(400)
      expect(recordOf(at.w).background).toEqual([])
      await at.clock.run(11 * MIN)
      expect(last(at.w)).toBe('idle')
    } },
  ])

  // ---- fix 5: a process that will not say its mark
  copies('fix 5: the mark is refused for good: after a minute this copy decides, not sure, and keeps a record', waits, async ($, { w, clock }) => {
    await started($)
    await clock.run(30_000)
    expect(w.wrote).toEqual([])
    await clock.run(40_000)
    expect(recordOf(w).copy).toBe(2)
    expect(recordOf(w).background).toEqual([])
    expect(last(w)).toBe('idle+background')
    await clock.run(11 * MIN)
    expect(last(w)).toBe('idle')
  }, { between: later(MIN), after: { envGetRefuses: true } })
  copies('fix 5: the mark is refused for a while only: the record is taken over', waits, async ($, { w, clock }) => {
    await started($)
    await clock.run(20_000)
    expect(w.wrote).toEqual([])
    w.envGetRefuses = false
    await pass(clock, 5_000)
    expect(w.reports.at(-1)?.run).toBe(1_000_000)
    expect((recordOf(w).background as { id: string }[]).map(one => one.id)).toEqual(['bgate1'])
  }, { between: later(MIN), after: { envGetRefuses: true } })

  // ---- fix 6: the end of the record's turn, heard before the host's answer
  const asks: Play = async ($, { w }) => {
    await $.turn.start({ text: 'go', turnId: 't1' })
    await $.session.send({ to: 'Game - Main', text: 'Question from Game - Units: A or B?', origin: { kind: 'model' } } as never)
    await $.tool.call({ tool: WORK, action: 'report', id: 'B12', result: 'it is in' } as never)
    await rest()
    expect(recordOf(w).turn).toMatchObject({ asked: true, step: 'B12' })
  }
  chain('fix 6: a late answer after the end of the record\'s turn: its message and its step stay in its context', [
    { play: asks },
    { over: silent, play: async ($, at) => {
      await silentStart($, at)
      await $.turn.complete({ ...ENDED, turnId: 't1' })
      await rest()
      await answer(at.w)
      expect(recordOf(at.w).last).toMatchObject({ answer: 'ok', asked: true, step: 'B12' })
    } },
  ])
  chain('fix 6: ... but not after a new turn of this copy\'s own', [
    { play: asks },
    { over: silent, play: async ($, at) => {
      await silentStart($, at)
      await $.turn.complete({ ...ENDED, turnId: 't1' })
      await $.turn.start({ text: 'next', turnId: 't2' })
      await $.turn.complete({ ...ENDED, turnId: 't2' })
      await rest()
      await answer(at.w)
      expect(recordOf(at.w).last).toMatchObject({ answer: 'ok', asked: false, step: null })
    } },
  ])
  chain('fix 6: ... nor after a /clear', [
    { play: asks },
    { over: silent, play: async ($, at) => {
      await silentStart($, at)
      await $.turn.complete({ ...ENDED, turnId: 't1' })
      await rest()
      await $.session.end({ reason: 'clear', sessionId: 'units', resume: { id: 'units' } } as never)
      at.w.id = 'units2'
      await answer(at.w)
      const context = recordOf(at.w).last as { asked?: boolean; step?: string | null } | null
      expect(context?.asked ?? false).toBe(false)
      expect(context?.step ?? null).toBe(null)
    } },
  ])

  // ---- remark 8: a PC that sleeps moves the times of not sure and of the doubt
  copies('remark 8: a sleep moves the end of not sure', waits, async ($, { w, clock }) => {
    await started($)
    const until = Number(recordOf(w).unsureUntil)
    await clock.run(5 * MIN)
    await clock.sleepPc(8 * 60 * MIN)
    const moved = Number(recordOf(w).unsureUntil)
    expect(moved).toBeGreaterThan(until + 479 * MIN)
    expect(moved).toBeLessThan(until + 481 * MIN)
    expect(last(w)).toBe('idle+background')
    await clock.run(4 * MIN)
    expect(last(w)).toBe('idle+background')
    await clock.run(2 * MIN)
    expect(last(w)).toBe('idle')
  }, { between: unsure })
  copies('remark 8: a sleep moves the next look at a doubted turn', waits, async ($, { w, clock }) => {
    w.rows = []
    await started($)
    expect(recordOf(w).isTurnDoubted).toBe(true)
    await clock.run(5 * MIN)
    await clock.sleepPc(8 * 60 * MIN)
    await clock.run(4 * MIN)
    expect(recordOf(w).isTurnDoubted).toBe(true)
    await clock.run(4 * MIN)
    expect(recordOf(w).isTurnDoubted).toBe(false)
  }, { between: unsure })

  // ---- chat 1's early core review of B1645 (2026-12-06)
  chain('review 2: each real copy writes its place among the copies, above the one before, over three loads', [
    { play: async ($, at) => {
      await waits($, at)
      expect(recordOf(at.w).born).toBe(1)
    } },
    { play: async ($, { w, clock }) => {
      await started($)
      await pass(clock, 5_000)
      expect(recordOf(w)).toMatchObject({ copy: 2, born: 2 })
    } },
    { play: async ($, { w, clock }) => {
      await started($)
      await pass(clock, 5_000)
      expect(recordOf(w)).toMatchObject({ copy: 3, born: 3 })
      expect((recordOf(w).background as { id: string }[]).map(one => one.id)).toEqual(['bgate1'])
    } },
  ])
  copies('review 3: at the load of this release, a late write of the copy before (no born, the number above) is out-numbered', waits, async ($, { w, clock }) => {
    await started($)
    await pass(clock, 5_000)
    const { born: _born, ...before } = recordOf(w)
    expect(before.copy).toBe(2)
    w.host.kept = { value: { ...before, copy: 3 }, version: (w.host.kept as Cell).version + 1 }
    await pass(clock, 5_000)
    expect(recordOf(w)).toMatchObject({ copy: 4, born: 2 })
  }, { between: later(MIN) })

  const HANDED = { id: 'a1b2c3d4', kind: 'task', step: 'B13', clear: { step: 'B12', reportedAt: 1 }, restart: false, set: null, line: 'work: B13 is yours; run work next' }
  chain('review 1: the host answers while the record\'s turn ends, and the board\'s answer carries a clear: no clear runs into the answer still to come', [
    { play: asks },
    { over: () => ({ ...silent(), answers: { 'turn-ended': { role: 'worker', text: '', handover: { state: 'handing', envelope: HANDED } }, 'save-log': { log: '.claude/chat-logs/x.txt', file: 'D:\\x.txt' } } }), play: async ($, at) => {
      await silentStart($, at)
      let ends = (): void => {}
      at.w.turnEndHold = new Promise<void>(resolve => { ends = resolve })
      const ended = $.turn.complete({ ...ENDED, turnId: 't1' })
      await rest()
      await answer(at.w)
      ends()
      await ended
      await rest()
      expect(at.w.order.filter(one => one === 'save-log' || one === '/clear')).toEqual([])
      expect(JSON.stringify(at.w.told)).toContain('another chat')
    } },
  ])
  // The same end with no hand-over in the board's answer: the turn's own end keeps that turn's message and step for what it leaves
  // after it (the record's last turn), not only for the clear (the mutant run of 2026-12-06 found that the test above alone misses it).
  chain('review 1: ... and with no hand-over in the board\'s answer, the record keeps that turn\'s message and step', [
    { play: asks },
    { over: () => ({ ...silent(), answers: { 'turn-ended': { role: 'worker', text: '' }, 'save-log': { log: '.claude/chat-logs/x.txt', file: 'D:\\x.txt' } } }), play: async ($, at) => {
      await silentStart($, at)
      let ends = (): void => {}
      at.w.turnEndHold = new Promise<void>(resolve => { ends = resolve })
      const ended = $.turn.complete({ ...ENDED, turnId: 't1' })
      await rest()
      await answer(at.w)
      ends()
      await ended
      await rest()
      expect(recordOf(at.w).last).toMatchObject({ asked: true, step: 'B12' })
    } },
  ])
  chain('review 7: the end of the record\'s turn while the host\'s answer waits for its clock keeps that turn\'s message and step', [
    { play: asks },
    { over: silent, play: async ($, at) => {
      await silentStart($, at)
      let tick = (): void => {}
      at.w.nowHold = new Promise<void>(resolve => { tick = resolve })
      at.w.nowSkip = 0
      at.w.stateHold = null
      answers()
      await rest()
      await $.turn.complete({ ...ENDED, turnId: 't1' })
      await rest()
      tick()
      await rest()
      expect(recordOf(at.w).last).toMatchObject({ asked: true, step: 'B12' })
    } },
  ])
  copies('review 9: one read for the ends at a time: none beside one that has not answered yet', waits, async ($, { w, clock }) => {
    w.rows = [noteRow('bgate1')]
    let lets = (): void => {}
    w.rowsHold = new Promise<void>(resolve => { lets = resolve })
    await started($)
    await pass(clock, 5_000)
    await pass(clock, 5_000)
    expect(w.reads.filter(newest => newest === 60)).toEqual([60])
    expect(last(w)).toBe('idle+background')
    lets()
    w.rowsHold = null
    await pass(clock, 5_000)
    expect(last(w)).toBe('idle')
  })
  chain('review 13: a damaged record, the panes written first, the host late: an earlier copy was here, so the rows are read', [
    { play: waits },
    // The panes' cells of the copy before are dropped, so a written one is surely this copy's own.
    { between: from => {
      const broken = damaged(() => 'x')(from)
      const { chats: _chats, view: _view, ...host } = broken.host
      return { ...broken, host }
    }, over: () => ({ keptFails: true, rows: [{ role: 'assistant', text: '', toolUses: [{ tool: 'Bash', tool_use_id: 'b', input: {}, result: { backgroundTaskId: 'bold1' } }] }] }), play: async ($, at) => {
      expect(at.w.host.chats).toBe(undefined)
      await started($)
      await pass(at.clock, 10_000)
      expect(at.w.host.chats?.version ?? 0).toBeGreaterThan(0)
      at.w.keptFails = false
      await pass(at.clock, 5_000)
      expect(at.w.reads).toContain(400)
    } },
  ])

  // ---- chat 1's decision (2), 2026-12-06
  chain('decision 2 A: the board answers the record\'s turn end late, the host answers meanwhile: the late clear sees the message to another chat', [
    { play: asks },
    { over: () => ({ ...silent(), answers: { 'turn-ended': { role: 'worker', text: '', handover: { state: 'handing', envelope: HANDED } }, 'save-log': { log: '.claude/chat-logs/x.txt', file: 'D:\\x.txt' } } }), play: async ($, at) => {
      await silentStart($, at)
      let board = (): void => {}
      at.w.workHold = { action: 'turn-ended', hold: new Promise<void>(resolve => { board = resolve }) }
      const ended = $.turn.complete({ ...ENDED, turnId: 't1' })
      await rest()
      await at.clock.advance(2_000)
      await rest()
      await answer(at.w)
      board()
      at.w.workHold = null
      await rest()
      await pass(at.clock, 5_000)
      await ended
      expect(at.w.worked.filter(one => one.action === 'turn-ended').length).toBe(1)
      expect(at.w.order.filter(one => one === 'save-log' || one === '/clear')).toEqual([])
      expect(JSON.stringify(at.w.told)).toContain('another chat')
    } },
  ])
  chain('decision 2 B: a new process after an old one of three copies counts on above it and writes its record', [
    { play: waits },
    { play: async ($, { clock }) => {
      await started($)
      await pass(clock, 5_000)
    } },
    { play: async ($, { w, clock }) => {
      await started($)
      await pass(clock, 5_000)
      expect(recordOf(w).born).toBe(3)
    } },
    { between: from => ({ ...later(MIN)(from), env: {} }), play: async ($, { w, clock }) => {
      const wrote = w.wrote.length
      await started($)
      await pass(clock, 5_000)
      expect(w.wrote.length).toBeGreaterThan(wrote)
      expect(recordOf(w)).toMatchObject({ born: 4, typedRun: w.env.WORKERS_MOD_PROCESS })
      expect(w.env.WORKERS_MOD_COPIES).toBe('4')
    } },
  ])
  copies('decision 2 D: a record above this copy\'s number that says born 0 is a counted copy\'s that could not count: nothing is written over it', waits, async ($, { w, clock }) => {
    await started($)
    await pass(clock, 5_000)
    const before = recordOf(w)
    expect(before).toMatchObject({ copy: 2, born: 2 })
    const above = { ...before, copy: 3, born: 0 }
    w.host.kept = { value: above, version: (w.host.kept as Cell).version + 1 }
    const wrote = w.wrote.length
    await pass(clock, 5_000)
    expect(w.wrote.length).toBe(wrote)
    expect(recordOf(w)).toEqual(above)
  }, { between: later(MIN) })
})

describe('B1640 (remark 1): a record no copy kept fresh is not sure (0.38.1, a rollback to 0.38.0, then a newer copy, in one process)', () => {
  const ENVELOPE = { id: 'a1b2c3d4', kind: 'task', step: 'B13', clear: { step: 'B12', reportedAt: 1 }, restart: false, set: null, line: 'work: B13 is yours; run work next' }
  const SAVED = { 'save-log': { log: '.claude/chat-logs/x.txt', file: 'D:\\x.txt' } }
  const unsureOf = (w: World): unknown => (w.reports.at(-1) as { unsure?: unknown } | undefined)?.unsure
  const kept = (w: World): string[] => (recordOf(w).background as { id: string }[]).map(one => one.id)
  /** A turn that holds a line for its end, and the background command of an earlier turn. */
  const holds: Play = async ($, { w, clock }) => {
    await waits($, { w, clock })
    await $.turn.start({ text: 'go on', turnId: 't2' })
    w.handover = ENVELOPE
    await pass(clock, 5_000)
    expect((recordOf(w).held as { envelope?: { id?: string } } | null)?.envelope?.id).toBe('a1b2c3d4')
  }

  // The older copy keeps no record: 4 minutes of it leave the newer one's record as it was, its time 4 minutes back.
  copies('newer, older, newer: the last copy takes nothing over, says that background may run, and types no held line', holds, async ($, { w, clock }) => {
    await started($)
    expect(last(w)).toBe('idle+background')
    expect(unsureOf(w)).toBe(true)
    expect(kept(w)).toEqual([])
    expect(recordOf(w).held).toBe(null)
    expect(recordOf(w).turn).toBe(null)
    await pass(clock, 10_000)
    expect(w.typed).toEqual([])
    expect(w.order.filter(one => one === '/clear' || one === 'prompt')).toEqual([])
  }, { between: stale(4 * MIN), after: { answers: SAVED } })

  copies('within 3 minutes the record goes on: its background, its held line, no guess', holds, async ($, { w }) => {
    await started($)
    expect(kept(w)).toEqual(['bgate1'])
    expect((recordOf(w).held as { envelope?: { id?: string } } | null)?.envelope?.id).toBe('a1b2c3d4')
  }, { between: stale(2 * MIN), after: { answers: SAVED } })

  copies('a record that says it was written after now is not sure either', waits, async ($, { w }) => {
    await started($)
    expect([kept(w), unsureOf(w)]).toEqual([[], true])
  }, { between: damaged(record => ({ ...record, at: Number(record.at) + MIN })) })

  // Chat 1's review (BIG): at the update to 0.47.0 every chat's record is a 0.46.0 one, with no time: it goes on as before, its background
  // command, its held line and its turn, however long ago it was written. Sent to a new start, a worker on a long run would read Stopped.
  copies('the update from 0.46.0: a record with no time goes on unchanged: its background command, its held line, its turn', holds, async ($, { w, clock }) => {
    await started($)
    expect([kept(w), unsureOf(w)]).toEqual([['bgate1'], undefined])
    expect((recordOf(w).held as { envelope?: { id?: string } } | null)?.envelope?.id).toBe('a1b2c3d4')
    expect((recordOf(w).turn as { since?: unknown } | null)).not.toBe(null)
    await $.turn.complete({ ...ENDED, turnId: 't2' })
    await rest()
    expect(w.order.filter(one => one === 'save-log' || one === '/clear')).toEqual(['save-log', '/clear'])
    expect(recordOf(w).held).toBe(null)
    await pass(clock, 5_000)
    expect(typeof recordOf(w).at).toBe('number')
  }, { between: (from: Left) => damaged(({ at: _at, ...record }) => record)(stale(30 * MIN)(from)), after: { answers: SAVED } })

  // The ping keeps it fresh: a copy that ran on for 10 minutes leaves a record the next one goes on from.
  copies('a copy that runs on keeps its record fresh, written again at most once a minute with nothing else changed', async ($, at) => {
    await waits($, at)
    const { w, clock } = at
    await clock.run(10 * MIN)
    expect(clock.now() - Number(recordOf(w).at)).toBeLessThanOrEqual(MIN + 5_000)
    const wrote = w.wrote.length
    await pass(clock, 30_000)
    expect(w.wrote.length).toBeLessThanOrEqual(wrote + 1)
    const now = w.wrote.length
    await pass(clock, 20_000)
    await pass(clock, 20_000)
    expect(w.wrote.length - now).toBeLessThanOrEqual(1)
  }, async ($, { w }) => {
    await started($)
    expect([kept(w), unsureOf(w)]).toEqual([['bgate1'], undefined])
  })
})

describe('B1640 (remark 2): the report says when its background is only the guess of a load', () => {
  const unsureOf = (w: World): unknown => (w.reports.at(-1) as { unsure?: unknown } | undefined)?.unsure
  copies('after an unsure start: background with unsure; a command of its own: known work, no unsure; once that ends: nothing', async () => {}, async ($, { w, clock }) => {
    await started($)
    expect([last(w), unsureOf(w)]).toEqual(['idle+background', true])
    // A command of this copy's own while the guess still stands: known work.
    await $.turn.start({ text: 'go', turnId: 't1' })
    await bash($)
    await $.turn.complete({ ...ENDED, turnId: 't1' })
    await rest()
    expect([last(w), unsureOf(w)]).toEqual(['idle+background', undefined])
    await $.prompt.submit(NOTE('bgate1') as never)
    await $.turn.start({ text: '', turnId: 't2' })
    await $.turn.complete({ ...ENDED, turnId: 't2' })
    await rest()
    // The guess goes on alone until its 10 minutes are over.
    expect([last(w), unsureOf(w)]).toEqual(['idle+background', true])
    await clock.run(11 * MIN)
    expect([last(w), unsureOf(w)]).toEqual(['idle', undefined])
  }, { between: older })

  copies('a record taken over: its background is known work, never unsure', waits, async ($, { w }) => {
    await started($)
    expect([last(w), unsureOf(w)]).toEqual(['idle+background', undefined])
  })
})
