// B1725 (chat 1's case), end to end on a running board with a made-up Claude app account file: at 97% of the 5-hour limit the hand-out
// stops and each working worker is told once. The app switches to another account whose lookup names no 5-hour limit: a minute after
// that answer the board hands out again (B738 to Worker 4) and nobody is told again. Back on the first account, the stop counts again
// at once, and nobody is told twice. The board's chats live in no account folder the board can name, so the away hold (B1273) never
// starts: this case is the limits' own. A copy of the board on a made-up project in a temporary folder only; made-up account ids.

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, it as test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { answer, typed } from '../fixtures/lines.mjs'
import { migrateBacklog, stamp } from '../src/work/migrate.mjs'
import { writeStore } from '../src/work/store.mjs'
import { markPass, waitForPass } from './waitFor.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const COPIED = ['server.mjs', 'run-game.mjs', 'start-board.mjs', 'package.json', 'src', 'public', 'roles', 'examples', 'fixtures']
const NOW = Date.now()
const MIN = 60_000
const DONE = 'It is in.\n\n---\n\n```diff\n  Prompt: a step\n  Who:    Game - Worker 4\n+ Done:   yes\n```'
const WORKING =['Worker 2', 'Worker 3', 'Worker 5']
// F167 (chat 1, 2026-12-12: the file took 293 s, the gate's whole critical path): this copy's account settle (src/limits.mjs SETTLE_MS, a
// minute on a real board; hands.mjs USAGE_SETTLE_MS is the same) and the lookup's again-time (hands.mjs USAGE_AGAIN_MS, 2 minutes), by
// their env seams. Every wait and bound below is written in them, in the same order as the real minutes. The board's state is built every
// second and the app's account read every 0.5 s (server.mjs WORKER_BOARD_STATE_MS, WORKER_BOARD_ACCOUNT_SETTLE_MS, which keeps the return
// settle at its minute): a switch is seen within about a second, well inside SETTLE.
const SETTLE = 6_000
const AGAIN = 15_000
const SEAMS = { WORKER_BOARD_LIMIT_SETTLE_MS: String(SETTLE), WORKER_BOARD_USAGE_AGAIN_MS: String(AGAIN), WORKER_BOARD_STATE_MS: '1000', WORKER_BOARD_ACCOUNT_SETTLE_MS: '60000' }
/** The late answer's age: longer than SETTLE (as the real case's 70 s against the minute). */
const LATE = SETTLE + 4_000

const freePort = () => new Promise(done => {
  const server = createServer().listen(0, '127.0.0.1', () => {
    const { port } = server.address()
    server.close(() => done(port))
  })
})

// B1902: the board says where it listens. A port freePort() gave may be taken by another file's board before this one binds it
// (the more load, the longer the gap): the board then takes the next free one (src/ports.mjs), and calls to the configured port
// reach that other board (403) or nobody (ECONNREFUSED).
const SAID = /Worker board: http:\/\/127\.0\.0\.1:(\d+)\//

/** Starts the board; resolves with the port it says it listens on. */
function run(started, board, env) {
  const claude = join(dirname(board), 'claude-config')
  const child = spawn(process.execPath, [join(board, 'server.mjs')], { cwd: board, env: { ...process.env, CLAUDE_CONFIG_DIR: claude, WORKER_BOARD_TICK_MS: '1000', ...env, WORKER_BOARD_CHILD: '1' }, windowsHide: true })
  started.push(child)
  return new Promise((done, fail) => {
    let out = ''
    const late = setTimeout(() => fail(new Error(`The board did not start: ${out}`)), 90_000)
    const read = chunk => {
      out += chunk
      const said = SAID.exec(out)
      if (said === null) return
      clearTimeout(late)
      done(Number(said[1]))
    }
    child.stdout.on('data', read)
    child.stderr.on('data', read)
    child.once('exit', code => {
      clearTimeout(late)
      fail(new Error(`The board ended (${code}): ${out}`))
    })
  })
}

async function stop(child) {
  if (child.exitCode !== null || child.signalCode !== null) return
  const gone = new Promise(done => child.once('exit', done))
  child.kill('SIGKILL')
  await gone
}

async function until(check, what) {
  for (const end = Date.now() + 90_000; Date.now() < end;) {
    if (await check()) return
    await new Promise(done => setTimeout(done, 200))
  }
  throw new Error(`Not within 90 s: ${what}`)
}

const ACCOUNT = { A: '0aaaaaaa-0000-4000-8000-00000000000a', B: '0bbbbbbb-0000-4000-8000-00000000000b' }

/** The board over a made-up project: the app's samples at 97% of the 5-hour limit, the app signed in with A; B738 ready, Worker 4 free. */
async function boardOn(t) {
  const dir = await mkdtemp(join(tmpdir(), 'board-old-limit-'))
  const started = []
  t.after(async () => {
    await Promise.all(started.map(stop))
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  })
  const [board, project, appData, transcripts] = ['board', 'project', 'Claude', 'transcripts'].map(name => join(dir, name))
  const app = join(appData, 'claude-code-sessions')
  for (const part of COPIED) await cp(join(ROOT, part), join(board, part), { recursive: true })
  const put = async (path, text) => {
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, text)
  }
  const chats = join(project, '.claude', 'chats')
  await put(join(chats, 'list.json'), '{"prefix":"Game - ","main":"Main","afterStep":"clear"}')
  await put(join(chats, 'main-id.json'), JSON.stringify({ name: 'Main', role: 'main', state: 'waiting', task: null, at: NOW }))
  const appChat = (name, cliSessionId) => JSON.stringify({ title: `Game - ${name}`, sessionId: `local_${name}`, cliSessionId, cwd: project, isArchived: false, createdAt: name.length, lastActivityAt: NOW })
  await put(join(app, 'a', 'b', 'local_main.json'), appChat('Main', 'main-id'))
  await put(join(transcripts, 'main-id.jsonl'), `${[typed(NOW - 9 * MIN, 'Status?'), answer(NOW - 8 * MIN, 'All fine.')].join('\n')}\n`)
  const lanes = [...WORKING.map(name => [name, 'working']), ['Worker 4', 'waiting']]
  for (const [name, state] of lanes) {
    const id = name.toLowerCase().replace(/\W+/g, '-')
    const task = state === 'working' ? { text: 'A step', names: ['Do it'], step: 1, minutes: 30, stepMinutes: 30 } : null
    await put(join(chats, `${id}-id.json`), JSON.stringify({ name, role: 'worker', state, task, at: NOW - MIN }))
    await put(join(app, 'a', 'b', `local_${id}.json`), appChat(name, `${id}-id`))
    await put(join(transcripts, `${id}-id.jsonl`), `${[typed(NOW - 20 * MIN, 'Go on.'), answer(NOW - 3 * MIN, state === 'working' ? 'Working.' : DONE)].join('\n')}\n`)
  }
  await writeStore(join(project, '.claude', 'work'), migrateBacklog('## Board\n- [ ] B738 Draw the shield (about 1 h)\n', { now: NOW }), undefined, { now: NOW })
  for (const [at, name] of WORKING.entries()) {
    const history = [`- ${stamp(NOW - 30 * MIN)} ${name}: queued → taken`, `- ${stamp(NOW - 29 * MIN)} ${name}: taken → in progress`]
    await put(join(project, '.claude', 'work', `B90${at}.md`), [`Id: B90${at}`, 'Kind: step', 'Title: A board step', 'State: in progress', `Owner: ${name}`, 'Activity: Board', `Since: ${stamp(NOW - 5 * MIN)}`, '', '## History', ...history, ''].join('\n'))
  }
  await put(join(project, '.claude', 'work', 'B738.md'), `Id: B738\nKind: step\nTitle: Draw the shield\nState: refined\nRefined: ready\nGoal: G15\nQueued by: person, 2026-10-27 22:20:00\nSince: ${stamp(NOW - 5 * MIN)}\n`)
  const usage = join(appData, 'usage.json')
  await put(usage, JSON.stringify({ version: 2, samples: [{ t: NOW - MIN, org: 'org-1', u: { fh: 97, sd: 10 } }] }))
  // The app's own config: signed in with A.
  const appConfig = join(appData, 'config.json')
  const signIn = name => writeFile(appConfig, JSON.stringify({ locale: 'en', lastKnownAccountUuid: ACCOUNT[name] }))
  await signIn('A')
  const port = await freePort()
  await writeFile(join(board, 'config.json'), JSON.stringify({ name: 'old-limit', refreshSeconds: 5, project, port, gamePort: 7330, gameRepo: '', appSessions: app, transcripts, usageHistory: usage }))
  const up = await run(started, board, { WORKER_BOARD_HOME: join(dir, 'pc'), ...SEAMS })
  const outbox = async () => JSON.parse(await readFile(join(board, 'data', 'outbox.jsonl'), 'utf8').then(text => `[${text.trim().split('\n').filter(Boolean).join(',')}]`, () => '[]'))
  const base = `http://127.0.0.1:${up}`
  const { key } = JSON.parse(await readFile(join(project, '.claude', 'board.json'), 'utf8'))
  // What each chat's mod reports of its turn, again now and then as the mods do (the case runs some minutes: a report goes stale).
  let seq = 0
  const report = async () => {
    seq += 1
    for (const [name, state] of lanes) {
      const sent = await fetch(`${base}/api/bridge/report`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Board-Key': key, 'X-Workers-Mod': '0.27.0' },
        body: JSON.stringify({ chat: name, session: `${name.toLowerCase().replace(/\W+/g, '-')}-id`, report: { state: state === 'working' ? 'busy' : 'idle', since: NOW - 3 * MIN, seq, run: 1 } }),
      })
      assert.equal(sent.status, 200, await sent.text())
    }
  }
  await report()
  // A report counts for 30 s of running time (waitLine.mjs REPORT_FRESH_MS): the mods report again all the time.
  const reporting = setInterval(() => void report().catch(() => {}), 10_000)
  t.after(() => clearInterval(reporting))
  const token = /[0-9a-f]{64}/.exec(await fetch(`${base}/`).then(reply => reply.text()))?.[0]
  // Chat 1's review, finding 6: the board's own lookup, through the hands route of a mod that may look the limits up (`can: ['usage']`),
  // as the Workers mod does it: `hand()` answers the id of a usage job handed out now, or null; `answerUsage(id, text)` hands its answer in.
  const call = (path, body) => fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Board-Key': key, 'X-Workers-Mod': '0.27.1' }, body: JSON.stringify(body) })
  const hand = async () => {
    const reply = await call('/api/bridge/hands', { chat: 'Worker 2', session: 'worker-2-id', mod: '0.27.1', can: ['usage'] })
    const body = JSON.parse(await reply.text())
    assert.equal(reply.status, 200, JSON.stringify(body))
    return (body.jobs ?? body.result?.jobs ?? []).find(one => /^usage:/.test(one.id ?? ''))?.id ?? null
  }
  const answerUsage = async (id, text) => {
    const done = await call('/api/bridge/hands-done', { chat: 'Worker 2', session: 'worker-2-id', results: [{ id, ok: true, text }] })
    assert.equal(done.status, 200, await done.text())
  }
  return { outbox, signIn, hand, answerUsage, report, readings: () => readFile(join(project, '.claude', 'limit-readings.json'), 'utf8').catch(() => ''), state: () => fetch(`${base}/api/state`, { headers: { 'X-Board-Token': token } }).then(reply => reply.json()) }
}

const stopsTo = sent => sent.filter(one => one.command === 'five-hour-stop').map(one => one.to).sort()

describe('an old 5-hour reading and a switch of account on a running board', () => {
  test('97%: stop, each worker told once; on B with no such limit: hands out, nobody told; back on A: stops again, nobody told twice', { timeout: 420_000 }, async t => {
    const { outbox, signIn, hand, answerUsage, report, readings, state } = await boardOn(t)
    const ready = Date.now()
    await until(async () => stopsTo(await outbox()).length >= 3, 'the stop word to each of the three workers')
    assert.deepEqual(stopsTo(await outbox()), WORKING)
    assert.equal((await state()).limits.fiveHour.level, 'full')
    // The board's first lookup (none was ever made): A at 97%, its reset 3 h away. Then the newest lookup is fresh: no job for a while.
    let first = null
    await until(async () => (first = await hand()) !== null, 'the first usage job')
    const window = (label, used, resetsAt) => ({ label, percentUsed: used, resetsAt: resetsAt === null ? null : new Date(resetsAt).toISOString() })
    await answerUsage(first, JSON.stringify({ plan: { windows: [window('5-hour limit', 97, Date.now() + 180 * MIN), window('Weekly · all models', 20, null)] } }))
    assert.equal(await hand(), null, 'a fresh lookup: none due')
    // Chat 1's check (1): a late answer from across the switch. Asked LATE ago (over SETTLE), it arrives now (B's: 5%), and the person
    // switches at once. Kept with its arrival time it is nobody's (A was not seen SETTLE after it arrived): it never ends A's stop, so back
    // on A at the end the stop stands. Stamped with its hand-out time only, it would be filed as A's (A seen from SETTLE + 6 s before it
    // until now). F167: the real case's 140 s and 70 s, in SETTLE.
    while (Date.now() - ready < LATE + SETTLE + 6_000) await new Promise(done => setTimeout(done, 500))
    await answerUsage(`usage:${Date.now() - LATE}`, JSON.stringify({ plan: { windows: [window('5-hour limit', 5, Date.now() + 180 * MIN), window('Weekly · all models', 30, null)] } }))
    // The switch to B. The lookup after a switch (point 9) is handed out from SETTLE after it (USAGE_SETTLE_MS), AGAIN at most after the last.
    await signIn('B')
    const switched = Date.now()
    // The board reads the account every 0.5 s here: a job asked for before it saw B would be A's own lookup (A has none since the board saw it).
    // B1907: one whole read of the account (the loop app-account, every 0.5 s here) that began after the sign-in has seen B.
    await waitForPass(state, await markPass(state, 'app-account'), 30_000)
    let next = null
    for (const end = Date.now() + 180_000; next === null && Date.now() < end;) {
      next = await hand()
      if (next === null) await new Promise(done => setTimeout(done, 1000))
    }
    assert.notEqual(next, null, 'the usage job after the switch, within 3 minutes')
    const after = Date.now() - switched
    // F167: the real board's 55..150 s, in the seams: never before SETTLE after the board saw B (it sees it at once here), and within AGAIN more.
    assert.ok(after >= SETTLE - 1_000 && after <= SETTLE + AGAIN + 10_000, `the lookup after the switch came ${(after / 1000).toFixed(1)} s after it`)
    assert.equal((await state()).limits.fiveHour.level, 'full', 'A\'s figure stands until B answers')
    // B's answer names the week and no 5-hour limit (as the account without one answers): SETTLE after it arrived it is B's, and it
    // ends A's stop (through the hand's direct write of the kept readings).
    await answerUsage(next, JSON.stringify({ plan: { windows: [window('Weekly · all models', 30, null)] } }))
    await until(async () => (await outbox()).some(one => one.command === 'handover' && one.step === 'B738'), 'the hand-over of B738 after B\'s answer').catch(async error => {
      const seen = await state()
      const sent = (await outbox()).map(one => `${one.command ?? 'word'}>${one.to}${one.step ? `:${one.step}` : ''}:${one.state}`)
      const lane = name => seen.chats?.find(one => one.name === name)
      throw new Error(`${error.message}; 5-hour ${JSON.stringify(seen.limits?.fiveHour)}; account ${JSON.stringify(seen.account?.seen)}; held ${seen.reconciled?.handOutHeld}; ready ${JSON.stringify(seen.readyList?.ready?.map(one => one.id))}; Worker 4 ${JSON.stringify(lane('Worker 4'), (k, v) => (k === 'queue' || k === 'report' ? undefined : v)).slice(0, 1500)}; sent ${sent.join(', ')}; kept ${await readings()}`)
    })
    const goes = await state()
    assert.deepEqual([goes.limits.fiveHour.level, goes.limits.fiveHour.used], ['ok', null])
    assert.equal((await outbox()).find(one => one.step === 'B738').to, 'Worker 4')
    assert.deepEqual(stopsTo(await outbox()), WORKING, 'nobody told again')
    // The kept readings hold B's answer, by its short key, and no account id.
    assert.match(await readings(), /"isNone":true[^}]*"account":"[0-9a-f]{12}"/)
    assert.doesNotMatch(await readings(), /0aaaaaaa|0bbbbbbb/)
    // Back on A: the 97% counts again at once (B's answer is no reading of A).
    await signIn('A')
    await until(async () => (await state()).limits.fiveHour.level === 'full', 'the stop again, back on A')
    // B1907: one whole reconcile pass (5 s at least) that began after the stop stood again must run and tell nobody again.
    await waitForPass(state, await markPass(state, 'reconcile'), 60_000)
    const back = await state()
    assert.deepEqual([back.limits.fiveHour.level, back.reconciled.handOutHeld], ['full', true])
    assert.deepEqual(stopsTo(await outbox()), WORKING, 'each of the three told once in all')
  })
})
