// Part B's review (2026-12-01), 10: `work line` through the SERVER's real wiring, not the API's test inputs. (1) A call that leaves
// `branch` out means the step's own Branch: the server reads it fresh and asks git for it, so the API gets an answer (it answered 503
// "try again" for ever before). (2) The server gives the API the gos file, so an item whose exact head already has a go says so from
// its entry (`recorded` was always null before: every item started as waiting for the go). A copy of the board on a made-up project in
// a temporary folder; the copy is a git checkout with a bare origin of its own, which holds the branches at their heads. Pause all is on
// in the project, so the line's runner lands nothing while the test reads.

import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { answer, typed } from '../fixtures/lines.mjs'
import { workApi } from '../src/work/api.mjs'
import { DEFAULT_FLOW } from '../src/work/flow.mjs'
import { goFileOf, parseGos, withGo, writeGos } from '../src/work/goliveGo.mjs'
import { lineFileOf, readLine } from '../src/work/goliveLine.mjs'
import { migrateBacklog } from '../src/work/migrate.mjs'
import { readItemFile, writeStore } from '../src/work/store.mjs'
import { childTemp } from './childTemp.mjs'
import { queueFor } from './queueFor.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
// With `tools` too: the board that writes the mode file reads the queue tool (test-slots), and the line's runner starts tools/land.ps1.
const COPIED = ['server.mjs', 'run-game.mjs', 'start-board.mjs', 'package.json', 'src', 'public', 'roles', 'examples', 'fixtures', 'tools']
const NOW = Date.now()
const MIN = 60_000
const MOD = '0.27.1'
const ROLES = { Main: 'main', Lamplighter: 'worker', Partner: 'advisor' }
const LAMP = { action: 'new', title: 'Light the garden lamps', activity: 'Lamps', goal: 'G3', text: 'Warm light on every path.', summary: 'Every path has a warm lamp.', size: '1 h', what: ['a lamp at every bench', 'warm yellow light, never white', 'Not in it: new paths'] }

const git = (args, cwd) => new Promise(done => execFile('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.test', ...args], { cwd, windowsHide: true, encoding: 'utf8', timeout: 60_000 }, (error, out, err) => done({ code: error === null ? 0 : 1, out: String(out ?? '').trim(), err: String(err ?? '').trim() })))
const must = async (args, cwd) => { const done = await git(args, cwd); assert.equal(done.code, 0, `git ${args.join(' ')}: ${done.err || done.out}`); return done.out }
const freePort = () => new Promise(done => { const server = createServer().listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => done(port)) }) })

// The test's board is the person's board (heavyModeWriter: true), outside any queued run: with the marks the queue tool sets for its command
// (HEAVY_RUN_HELD and its companions) a heavyModeWriter board counts as "a board in a gate's run" and keeps no go-live line (cpuTopology.mjs
// writesModeOf): red in the queue, green by hand. Any test that sets heavyModeWriter needs this; no other test board can hit the rule.
const outsideQueue = ({ HEAVY_RUN_HELD: _held, HEAVY_RUN_PID: _pid, HEAVY_RUN_AT_ONCE: _atOnce, HEAVY_RUN_MASK: _mask, HEAVY_RUN_CORES: _cores, HEAVY_RUN_PRIORITY: _priority, ...plain }) => plain
function run(started, board, env) {
  // F159: the board is ended with SIGKILL: what it leaves in its TEMP (a PowerShell cut off as it starts) goes with its own folder.
  const temp = childTemp('line-board')
  const child = spawn(process.execPath, [join(board, 'server.mjs')], { cwd: board, env: { ...outsideQueue(process.env), CLAUDE_CONFIG_DIR: join(dirname(board), 'claude-config'), WORKER_BOARD_TICK_MS: '1000', ...env, WORKER_BOARD_CHILD: '1', TEMP: temp, TMP: temp, TMPDIR: temp }, windowsHide: true })
  started.push(child)
  return new Promise((done, fail) => {
    let out = ''
    const late = setTimeout(() => fail(new Error(`The board did not start: ${out}`)), 90_000)
    const read = chunk => {
      out += chunk
      if (!/Worker board: http:\/\/127\.0\.0\.1:\d+\//.test(out)) return
      clearTimeout(late)
      done({ child, out: () => out })
    }
    child.stdout.on('data', read)
    child.stderr.on('data', read)
    child.once('exit', code => { clearTimeout(late); fail(new Error(`The board ended (${code}): ${out}`)) })
  })
}
async function stop(child) {
  if (child.exitCode !== null || child.signalCode !== null) return
  const gone = new Promise(done => child.once('exit', done))
  child.kill('SIGKILL')
  await gone
}

test('review 10, the server\'s real wiring: `work line` without `branch` uses the step\'s own Branch; a go already recorded at the head shows from the entry', { timeout: 240_000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'board-line-'))
  const started = []
  t.after(async () => {
    await Promise.all(started.map(stop))
    await rm(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 500 })
  })
  const [board, project, app, transcripts, origin, author] = ['board', 'project', 'app', 'transcripts', 'origin.git', 'author'].map(name => join(dir, name))
  for (const part of COPIED) await cp(join(ROOT, part), join(board, part), { recursive: true })
  const put = async (path, text) => { await mkdir(dirname(path), { recursive: true }); await writeFile(path, text) }
  // The board copy is a git checkout with its own origin, which holds the two branches at their heads.
  await must(['init', '-q', '--bare', '-b', 'main', origin])
  await must(['clone', '-q', origin, author])
  await must(['checkout', '-q', '-b', 'main'], author)
  await put(join(author, 'README.md'), '# lamps\n')
  await must(['add', '-A'], author)
  await must(['commit', '-q', '-m', 'base'], author)
  await must(['push', '-q', '-u', 'origin', 'main'], author)
  const heads = {}
  for (const branch of ['b1-lamps', 'b2-lamps']) {
    await must(['checkout', '-q', '-b', branch, 'main'], author)
    await put(join(author, `${branch}.txt`), `${branch}\n`)
    await must(['add', '-A'], author)
    await must(['commit', '-q', '-m', branch], author)
    await must(['push', '-q', '-u', 'origin', branch], author)
    heads[branch] = await must(['rev-parse', 'HEAD'], author)
  }
  await must(['init', '-q', '-b', 'main'], board)
  await must(['remote', 'add', 'origin', origin], board)
  await must(['fetch', '-q', 'origin'], board)
  // The project: three chats, the work store with two steps taken by Lamplighter on the two branches, the flow with the line, Pause all on.
  const chats = join(project, '.claude', 'chats')
  await put(join(chats, 'list.json'), '{"prefix":"Game - ","main":"Main"}')
  const appChat = (name, cli) => JSON.stringify({ title: `Game - ${name}`, sessionId: `local_${name.toLowerCase()}`, cliSessionId: cli, cwd: project, isArchived: false, createdAt: NOW - 600 * MIN, lastActivityAt: NOW - 2 * MIN })
  for (const [name, role] of Object.entries(ROLES)) {
    const cli = `${name.toLowerCase()}-id`
    await put(join(app, 'a', 'b', `local_${name.toLowerCase()}.json`), appChat(name, cli))
    await put(join(transcripts, `${cli}.jsonl`), `${[typed(NOW - 8 * MIN, 'Status?'), answer(NOW - 7 * MIN, 'All fine.')].join('\n')}\n`)
    await put(join(chats, `${cli}.json`), JSON.stringify({ name, role, state: 'waiting', task: null, at: NOW - MIN }))
  }
  const work = join(project, '.claude', 'work')
  await writeStore(work, migrateBacklog(['# Backlog', '', '## Lamps', '- [ ] B1 Trim the wicks (for Lamplighter; about 1 h)', ''].join('\n'), { now: NOW }), undefined, { now: NOW })
  const ctx = { dir: work, now: NOW, prefix: '', roleOf: chat => ROLES[chat] ?? null, freeChats: new Set(['Lamplighter']) }
  const as = chat => body => workApi({ chat, ...body }, ctx)
  const ids = {}
  for (const branch of ['b1-lamps', 'b2-lamps']) {
    const made = await as('Partner')({ ...LAMP, title: `Light the lamps of ${branch}` })
    assert.equal(made.ok, true, made.why)
    await queueFor(work, made.result.id, 'Lamplighter', { now: NOW })
    const take = await as('Lamplighter')({ action: 'take', minutes: 30, id: made.result.id, branch })
    assert.equal(take.ok, true, take.why)
    ids[branch] = made.result.id
  }
  await put(join(work, 'flow.json'), JSON.stringify(DEFAULT_FLOW))
  await put(join(work, 'pause.json'), JSON.stringify({ state: 'pausing', since: NOW, by: 'the person' }))
  // Chat 1's go for b2 at its head, recorded before the item is in the line (tools/go.mjs writes the same file).
  await mkdir(join(board, 'data'), { recursive: true })
  await writeGos(goFileOf(join(board, 'data')), withGo(parseGos(''), { branch: 'b2-lamps', head: heads['b2-lamps'], by: 'chat 1', at: NOW }))
  const port = await freePort()
  // The mode writer's board runs the line (heavyModeWriter); its mode file goes to this test's own lock, never the PC's queue.
  await writeFile(join(board, 'config.json'), JSON.stringify({ name: 'line', refreshSeconds: 5, project, port, gamePort: 7340, gameRepo: '', appSessions: app, transcripts, usageHistory: join(app, 'none.json'), heavyModeWriter: true }))
  await run(started, board, { WORKER_BOARD_HOME: join(dir, 'pc'), HEAVY_RUN_LOCK: join(dir, 'queue.lock') })
  const { key } = JSON.parse(await readFile(join(project, '.claude', 'board.json'), 'utf8'))
  const base = `http://127.0.0.1:${port}`
  const asChat = async (chat, body) => {
    const reply = await fetch(`${base}/api/bridge/work`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Board-Key': key, 'X-Workers-Mod': MOD }, body: JSON.stringify({ chat, session: `${chat.toLowerCase()}-id`, ...body }) })
    const text = await reply.text()
    let parsed = null
    try { parsed = JSON.parse(text) } catch { parsed = { why: text } }
    return { status: reply.status, ...parsed }
  }
  const points = ['pass: a lamp at every bench', 'pass: warm yellow light, never white', 'pass: Not in it: new paths']
  // (1) No `branch` in the call: the server reads the step's own Branch and asks git for it; the API answers, no 503.
  const first = await asChat('Lamplighter', { action: 'line', id: ids['b1-lamps'], head: heads['b1-lamps'], result: 'Every path has a warm lamp.', points })
  assert.equal(first.status, 200, JSON.stringify(first))
  assert.match(first.result?.text ?? first.text ?? '', /is in the go-live line, place 1/, JSON.stringify(first).slice(0, 600))
  let line = await readLine(lineFileOf(join(board, 'data')))
  assert.deepEqual([line.items[0].step, line.items[0].branch, line.items[0].held, line.items[0].waitsGo], [ids['b1-lamps'], 'b1-lamps', false, true], 'no go for b1: it waits, not held')
  // A branch the call names that is not on origin is still refused plainly (the git answer is for that branch).
  const wrong = await asChat('Lamplighter', { action: 'line', id: ids['b2-lamps'], branch: 'b9-none', head: heads['b2-lamps'], result: 'x', points })
  assert.equal(wrong.status, 409, JSON.stringify(wrong))
  assert.match(wrong.why, /b9-none is not on the board's origin/)
  // (2) The go recorded at b2's head: the server hands the API the gos file, so the item says so from its entry and waits for nothing.
  const second = await asChat('Lamplighter', { action: 'line', id: ids['b2-lamps'], head: heads['b2-lamps'], result: 'Every path has a warm lamp.', points })
  assert.equal(second.status, 200, JSON.stringify(second))
  line = await readLine(lineFileOf(join(board, 'data')))
  const b2 = line.items.find(one => one.step === ids['b2-lamps'])
  assert.deepEqual([b2.branch, b2.held, b2.waitsGo, b2.goHead], ['b2-lamps', false, undefined, heads['b2-lamps']], 'covered at entry')
  const history = (await readItemFile(work, ids['b2-lamps']))?.item.sections.get('History') ?? []
  assert.ok(history.some(one => /chat 1's go on [0-9a-f]{8}, recorded \d\d:\d\d by chat 1/.test(one)), history.join('\n'))
})
