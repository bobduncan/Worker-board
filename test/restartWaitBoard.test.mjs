// B1726 on a running board (a copy on a made-up project in a temporary folder): a restart waits for the goal guard after a
// failed check and for the wake after an answer, so each still happens, exactly once; with nothing open it says so and is as
// quick as the page's notice. And createBoard's own count of the calls that write. Made-up names only.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer, request } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test, { describe } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

import { answer, typed } from '../fixtures/lines.mjs'
import { START_ANEW } from '../src/keeper.mjs'
import { parseItem } from '../src/work/item.mjs'
import { stamp } from '../src/work/migrate.mjs'
import { writeStore } from '../src/work/store.mjs'
import { markPass, stateReader, waitForPass } from './waitFor.mjs'
import { createBoard } from '../server.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const COPIED = ['server.mjs', 'run-game.mjs', 'start-board.mjs', 'package.json', 'src', 'public', 'roles', 'examples', 'fixtures']
const NOW = Date.now()
const MIN = 60_000
const DELAY_MS = 6_000
const ago = minutes => stamp(NOW - minutes * MIN)

const freePort = () => new Promise(done => {
  const server = createServer().listen(0, '127.0.0.1', () => {
    const { port } = server.address()
    server.close(() => done(port))
  })
})
const item = (head, sections = {}) => parseItem(`${Object.entries(head).map(([key, value]) => `${key}: ${value}`).join('\n')}\n${Object.entries(sections).map(([name, lines]) => `\n## ${name}\n${lines.join('\n')}\n`).join('')}`)
const FAIL = '1 of 2 points pass; fix B99 for Digger'
const goal = id => [
  `- [~] ${id} Garden ${id}`, '    Done when: ten visitors walk every path in a day', '    Goal definition: lamps on every path', '    Goal definition agreed: 2026-10-18 10:00',
  `    Part: Paths of ${id} · about 1 h · steps B1, B2`, '    How agreed: 2026-10-18 11:00', '',
].join('\n')

async function garden(t) {
  const dir = await mkdtemp(join(tmpdir(), 'board-restart-wait-'))
  const started = []
  t.after(async () => {
    for (const child of started) {
      if (child.exitCode !== null || child.signalCode !== null) continue
      const gone = new Promise(done => child.once('exit', done))
      child.kill('SIGKILL')
      await gone
    }
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  })
  const [board, project, app, transcripts] = ['board', 'project', 'app', 'transcripts'].map(name => join(dir, name))
  for (const part of COPIED) await cp(join(ROOT, part), join(board, part), { recursive: true })
  const put = async (path, text) => {
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, text)
  }
  const chats = join(project, '.claude', 'chats')
  await put(join(chats, 'list.json'), '{"prefix":"Game - ","main":"Main"}')
  for (const [id, name, role] of [['main-id', 'Main', 'main'], ['digger-id', 'Digger', 'worker'], ['planter-id', 'Planter', 'worker'], ['advisor-id', 'Advisor', 'worker']]) {
    await put(join(chats, `${id}.json`), JSON.stringify({ name, role, state: 'waiting', task: null, at: NOW }))
    await put(join(app, 'a', 'b', `local_${name.toLowerCase()}.json`), JSON.stringify({ title: `Game - ${name}`, sessionId: `local_${name}`, cliSessionId: id, cwd: project, isArchived: false, createdAt: name.length, lastActivityAt: NOW }))
    await put(join(transcripts, `${id}.jsonl`), `${typed(NOW - 9 * MIN, 'Status?')}\n${answer(NOW - 8 * MIN, 'All fine.')}\n`)
  }
  const map = join(project, '.claude', 'goals.md')
  await put(map, `# Goals\nLast id: G9\n\n${goal('G1')}`)
  const items = [
    item({ Id: 'B1', Kind: 'step', Title: 'Try B1', State: 'refined', Refined: 'ready', Activity: 'Lamps', Goal: 'G1', 'Waits for': 'the paint', Since: ago(60) }, { History: [`- ${ago(90)} Advisor: made`, `- ${ago(60)} Planter: result check failed: ${FAIL}`] }),
    item({ Id: 'B2', Kind: 'step', Title: 'Light B2', State: 'review', Refined: 'ready', Owner: 'Digger', Activity: 'Lamps', Goal: 'G1', Since: ago(20) }, {
      'What we build': ['- a lamp at every bench', '- warm light'],
      History: [`- ${ago(90)} Advisor: made`, `- ${ago(20)} Digger: in progress → review`, `- ${ago(19)} server: check passed: work in garden; branch gone; worktree gone; result named`],
    }),
    item({ Id: 'B3', Kind: 'step', Title: 'Quality Assurance: B2 Light B2', State: 'in progress', Refined: 'ready', Owner: 'Planter', Activity: 'Lamps', Checks: 'B2', 'Not by': 'Digger', Since: ago(10) }, { Context: ['  Built by: Digger'], History: [`- ${ago(19)} server: made`, `- ${ago(10)} Planter: taken → in progress`] }),
    item({ Id: 'B20', Kind: 'step', Title: 'Paint B20', State: 'waiting on you', Refined: 'ready', Owner: 'Digger', Activity: 'Lamps', Since: ago(30) }, { History: [`- ${ago(30)} Digger: taken → in progress`] }),
    item({ Id: 'Q9', Kind: 'ask', Title: 'Is the paint right?', State: 'open', Of: 'B20', Asks: 'look', Owner: 'Digger', Blocking: 'yes', Route: 'partner', Since: ago(5), Filed: String(NOW - 5 * MIN) }, { Text: ['Context: the paint is on.'], History: [`- ${ago(5)} Digger: asked`] }),
  ]
  const work = join(project, '.claude', 'work')
  await writeStore(work, { items: new Map(items.map(one => [one.head.get('Id'), one])), activities: [{ name: 'Lamps', isFocus: false, steps: items.filter(one => one.head.get('Kind') === 'step').map(one => one.head.get('Id')), notes: [], loose: [] }] }, undefined, { now: NOW })
  const port = await freePort()
  await writeFile(join(board, 'config.json'), JSON.stringify({
    name: 'restart-wait', project, port, gamePort: 7343, gameRepo: '', appSessions: app, transcripts, usageHistory: join(app, 'none.json'), refreshSeconds: 1,
  }))
  const base = `http://127.0.0.1:${port}`
  const self = { map, board, out: '', key: null, token: null, child: null, base }
  self.start = async () => {
    const child = spawn(process.execPath, [join(board, 'server.mjs')], { cwd: board, env: { ...process.env, CLAUDE_CONFIG_DIR: join(dir, 'claude-config'), WORKER_BOARD_HOME: join(dir, 'pc'), WORKER_BOARD_CHILD: '1', WORKER_BOARD_AFTER_ANSWER_DELAY_MS: String(DELAY_MS) }, stdio: ['ignore', 'pipe', 'pipe', 'ipc'], windowsHide: true })
    started.push(child)
    self.child = child
    self.out = ''
    await new Promise((done, fail) => {
      const late = setTimeout(() => fail(new Error(`The board did not start: ${self.out}`)), 90_000)
      const read = chunk => {
        self.out += chunk
        if (!/Worker board: http:\/\/127\.0\.0\.1:\d+\//.test(self.out)) return
        clearTimeout(late)
        done()
      }
      child.stdout.on('data', read)
      child.stderr.on('data', read)
      child.once('exit', code => { clearTimeout(late); fail(new Error(`The board ended (${code}): ${self.out}`)) })
    })
    self.key = JSON.parse(await readFile(join(project, '.claude', 'board.json'), 'utf8')).key
    self.token = /[0-9a-f]{64}/.exec(await (await fetch(`${base}/`, { headers: { connection: 'close' } })).text())[0]
  }
  self.person = async (path, body) => {
    const reply = await fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Board-Token': self.token, Origin: base, connection: 'close' }, body: JSON.stringify(body) })
    return { status: reply.status, text: await reply.text() }
  }
  self.chat = async body => {
    const reply = await fetch(`${base}/api/bridge/work`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Board-Key': self.key, 'X-Workers-Mod': '0.26.6', connection: 'close' }, body: JSON.stringify({ chat: 'Planter', session: 'planter-id', ...body }) })
    return { status: reply.status, text: await reply.text() }
  }
  /** Asks for a restart and waits for the board's end; answers how long it took and what it said. */
  self.restart = async () => {
    const gone = new Promise(done => self.child.once('exit', code => done(code)))
    const at = Date.now()
    const done = await self.person('/api/restart', {})
    assert.equal(done.status, 200, done.text)
    assert.equal(await gone, START_ANEW)
    return { ms: Date.now() - at, lines: self.out.split('\n').filter(line => line.startsWith('Restart:')) }
  }
  self.outbox = async () => (await readFile(join(board, 'data', 'outbox.jsonl'), 'utf8').catch(() => '')).split('\n').filter(Boolean).map(line => JSON.parse(line))
  await self.start()
  return self
}

describe('on running boards, at once', { concurrency: true }, () => {
  test('a failed check, then a restart while the guard waits to run: it runs, and the evaluation is asked exactly once; the next restart finds nothing open', { timeout: 300_000 }, async t => {
    const g = await garden(t)
    const done = await g.chat({ action: 'checked', id: 'B2', evidence: 'none (nothing on screen)', size: '30 min', points: ['fail: a lamp at every bench', 'pass: warm light'] })
    assert.equal(done.status, 200, done.text)
    const first = await g.restart()
    assert.equal(first.lines.length, 1, g.out)
    assert.match(first.lines[0], /^Restart: waited [\d.]+ s for the guard after the check of B2; nothing cut\./)
    assert.equal((await readFile(g.map, 'utf8')).split('Evaluation asked: ').length - 1, 1)
    assert.equal((await g.outbox()).filter(one => one.command === 'evaluate').length, 1)
    await g.start()
    // B1907: one whole look (every 1 s) of the restarted board that began after its start: it must ask nothing more.
    const read = stateReader(g.base)
    await waitForPass(read, await markPass(read, 'look'), 30_000)
    assert.equal((await g.outbox()).filter(one => one.command === 'evaluate').length, 1, 'nothing more after the restart')
    const second = await g.restart()
    assert.deepEqual(second.lines.map(line => line.trim()), ['Restart: nothing was open.'])
    assert.ok(second.ms < DELAY_MS, `a restart with nothing open took ${second.ms} ms`)
  })

  test('the partner\'s answer, then a restart while the wake waits to go: the chat gets its word', { timeout: 300_000 }, async t => {
    const g = await garden(t)
    const done = await g.chat({ chat: 'Advisor', session: 'advisor-id', action: 'partner-answer', id: 'Q9', text: 'yes, keep it', why: 'the paint matches' })
    assert.equal(done.status, 200, done.text)
    const before = (await g.outbox()).filter(one => one.to === 'Digger').length
    const { lines } = await g.restart()
    assert.match(lines[0], /^Restart: waited [\d.]+ s for .*the wake after partner-answer of Q9.*; nothing cut\./)
    assert.ok((await g.outbox()).filter(one => one.to === 'Digger').length > before, 'the word to Digger is on file')
  })
})

test('"Shut down now" with the pause already on waits for nothing, not for its own call', { timeout: 300_000 }, async t => {
  const g = await garden(t)
  assert.equal((await g.person('/api/work', { action: 'pause-all' })).status, 200)
  const gone = new Promise(done => g.child.once('exit', done))
  const done = await g.person('/api/work', { action: 'shutdown', now: true })
  assert.equal(done.status, 200, done.text)
  assert.equal(await gone, 0)
  assert.deepEqual(g.out.split('\n').filter(line => /^Shut down: (nothing was open|waited)/.test(line)).map(line => line.trim()), ['Shut down: nothing was open.'])
})

/** A board of createBoard's own with the calls it counts. */
async function counted(t, more) {
  const opened = []
  const board = createBoard({
    token: 'a'.repeat(64), getState: async () => ({}), say: async () => ({ ok: true, message: {} }), publicDir: ROOT,
    openCall: name => {
      const one = { name, ended: false }
      opened.push(one)
      return () => { one.ended = true }
    },
    ...more,
  })
  await new Promise(done => board.listen(0, '127.0.0.1', done))
  t.after(() => new Promise(done => { board.closeAllConnections(); board.close(done) }))
  const { port } = board.address()
  const call = (method, path, headers = {}, body = null) => new Promise((done, fail) => {
    const req = request({ host: '127.0.0.1', port, method, path, headers }, res => { res.resume(); res.on('end', () => done(res.statusCode)) })
    req.on('error', fail)
    req.end(body)
  })
  const post = path => ({ 'X-Board-Token': 'a'.repeat(64), Origin: `http://127.0.0.1:${port}`, 'Content-Type': 'application/json' })
  return { opened, port, call, post }
}

test('a call that writes is counted until its handler ends, also when its page is gone; a read and the restart\'s own call are not', { timeout: 60_000 }, async t => {
  let release
  const held = new Promise(done => { release = done })
  let isIn = false
  const board = await counted(t, { say: async () => { isIn = true; await held; return { ok: true, message: {} } } })
  assert.equal(await board.call('GET', '/api/state', board.post()), 200)
  assert.equal(await board.call('GET', '/api/providers', board.post()), 200)
  assert.equal(await board.call('POST', '/api/restart', board.post(), '{}'), 404)
  assert.deepEqual(board.opened, [])
  const page = request({ host: '127.0.0.1', port: board.port, method: 'POST', path: '/api/say', headers: board.post() })
  page.on('error', () => {})
  page.end('{}')
  while (!isIn) await wait(10)
  page.destroy()
  await wait(200)
  assert.deepEqual(board.opened, [{ name: 'the call /api/say', ended: false }])
  release()
  while (!board.opened[0].ended) await wait(10)
})

test('a call the closing board refuses is not counted; another that it still takes is', { timeout: 60_000 }, async t => {
  const board = await counted(t, { isClosing: () => true, bridgeKey: 'k', mayWrite: async () => null })
  assert.equal(await board.call('POST', '/api/bridge/take', { 'X-Board-Key': 'k', 'Content-Type': 'application/json' }, '{}'), 503)
  assert.equal(await board.call('POST', '/api/work', board.post(), '{}'), 503)
  assert.deepEqual(board.opened, [])
  assert.equal(await board.call('POST', '/api/say', board.post(), '{}'), 200)
  assert.deepEqual(board.opened.map(one => one.name), ['the call /api/say'])
})
