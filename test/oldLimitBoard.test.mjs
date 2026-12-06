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

import { answer, typed, usageResult } from '../fixtures/lines.mjs'
import { migrateBacklog, stamp } from '../src/work/migrate.mjs'
import { writeStore } from '../src/work/store.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const COPIED = ['server.mjs', 'run-game.mjs', 'start-board.mjs', 'package.json', 'src', 'public', 'roles', 'examples', 'fixtures']
const NOW = Date.now()
const MIN = 60_000
const DONE = 'It is in.\n\n---\n\n```diff\n  Prompt: a step\n  Who:    Game - Worker 4\n+ Done:   yes\n```'
const WORKING =['Worker 2', 'Worker 3', 'Worker 5']

const freePort = () => new Promise(done => {
  const server = createServer().listen(0, '127.0.0.1', () => {
    const { port } = server.address()
    server.close(() => done(port))
  })
})

function run(started, board, env) {
  const claude = join(dirname(board), 'claude-config')
  const child = spawn(process.execPath, [join(board, 'server.mjs')], { cwd: board, env: { ...process.env, CLAUDE_CONFIG_DIR: claude, WORKER_BOARD_TICK_MS: '1000', ...env, WORKER_BOARD_CHILD: '1' }, windowsHide: true })
  started.push(child)
  return new Promise((done, fail) => {
    let out = ''
    const late = setTimeout(() => fail(new Error(`The board did not start: ${out}`)), 90_000)
    const read = chunk => {
      out += chunk
      if (!/Worker board: http:\/\/127\.0\.0\.1:\d+\//.test(out)) return
      clearTimeout(late)
      done(child)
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
  await run(started, board, { WORKER_BOARD_HOME: join(dir, 'pc') })
  const outbox = async () => JSON.parse(await readFile(join(board, 'data', 'outbox.jsonl'), 'utf8').then(text => `[${text.trim().split('\n').filter(Boolean).join(',')}]`, () => '[]'))
  const base = `http://127.0.0.1:${port}`
  const { key } = JSON.parse(await readFile(join(project, '.claude', 'board.json'), 'utf8'))
  for (const [name, state] of lanes) {
    const sent = await fetch(`${base}/api/bridge/report`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Board-Key': key, 'X-Workers-Mod': '0.27.0' },
      body: JSON.stringify({ chat: name, session: `${name.toLowerCase().replace(/\W+/g, '-')}-id`, report: { state: state === 'working' ? 'busy' : 'idle', since: NOW - 3 * MIN, seq: 1, run: 1 } }),
    })
    assert.equal(sent.status, 200, await sent.text())
  }
  const token = /[0-9a-f]{64}/.exec(await fetch(`${base}/`).then(reply => reply.text()))?.[0]
  // A lookup in Worker 2's chat now: the answer names the week and no 5-hour limit (as the account without one answers).
  const lookUp = async () => {
    const file = join(transcripts, 'worker-2-id.jsonl')
    await writeFile(file, `${await readFile(file, 'utf8')}${usageResult(Date.now(), { week: { used: 30, resetsAt: null } })}\n`)
  }
  return { outbox, signIn, lookUp, readings: () => readFile(join(project, '.claude', 'limit-readings.json'), 'utf8').catch(() => ''), state: () => fetch(`${base}/api/state`, { headers: { 'X-Board-Token': token } }).then(reply => reply.json()) }
}

const stopsTo = sent => sent.filter(one => one.command === 'five-hour-stop').map(one => one.to).sort()

describe('an old 5-hour reading and a switch of account on a running board', () => {
  test('97%: stop, each worker told once; on B with no such limit: hands out, nobody told; back on A: stops again, nobody told twice', { timeout: 420_000 }, async t => {
    const { outbox, signIn, lookUp, readings, state } = await boardOn(t)
    await until(async () => stopsTo(await outbox()).length >= 3, 'the stop word to each of the three workers')
    assert.deepEqual(stopsTo(await outbox()), WORKING)
    assert.equal((await state()).limits.fiveHour.level, 'full')
    // The switch to B. Its answer counts as B's once the app was on B a minute before it and a minute after.
    await signIn('B')
    await new Promise(done => setTimeout(done, 65_000))
    assert.equal((await state()).limits.fiveHour.level, 'full', 'A\'s figure (nobody\'s here: read before the board started) stands until B answers')
    await lookUp()
    await until(async () => (await outbox()).some(one => one.command === 'handover' && one.step === 'B738'), 'the hand-over of B738 after B\'s answer')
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
    await new Promise(done => setTimeout(done, 6000))
    const back = await state()
    assert.deepEqual([back.limits.fiveHour.level, back.reconciled.handOutHeld], ['full', true])
    assert.deepEqual(stopsTo(await outbox()), WORKING, 'each of the three told once in all')
  })
})
