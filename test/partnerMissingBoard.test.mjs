// B1634, end to end on a running board (a copy on a made-up project in a temporary folder): while the partner's chat is archived, a
// report whose own check passed gets its check task and stays in review, through the board's refreshes and after the chat is back; a
// board whose settings name no partner ("advisor": "") closes the same report by its own check. Made-up names only.

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

import { answer, typed } from '../fixtures/lines.mjs'
import { workApi } from '../src/work/api.mjs'
import { migrateBacklog } from '../src/work/migrate.mjs'
import { writeStore } from '../src/work/store.mjs'
import { queueFor } from './queueFor.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const COPIED = ['server.mjs', 'run-game.mjs', 'start-board.mjs', 'package.json', 'src', 'public', 'roles', 'examples', 'fixtures']
const NOW = Date.now()
const MIN = 60_000
const MOD = '0.26.6'
const REFRESH_SECONDS = 5

const freePort = () => new Promise(done => {
  const server = createServer().listen(0, '127.0.0.1', () => {
    const { port } = server.address()
    server.close(() => done(port))
  })
})

function run(started, board, env) {
  const child = spawn(process.execPath, [join(board, 'server.mjs')], { cwd: board, env: { ...process.env, CLAUDE_CONFIG_DIR: join(dirname(board), 'claude-config'), ...env, WORKER_BOARD_CHILD: '1' }, windowsHide: true })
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

async function until(what, look, ms = 60_000) {
  const end = Date.now() + ms
  for (;;) {
    const seen = await look()
    if (seen) return seen
    if (Date.now() > end) throw new Error(`not seen in ${ms / 1000} s: ${what}`)
    await wait(300)
  }
}

/** A running board with a step that owes a result check, in progress with the Digger, its work outside git; `settings` joins its config.json. */
async function garden(t, settings = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'board-partner-missing-'))
  const started = []
  t.after(async () => {
    await Promise.all(started.map(stop))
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
  const people = [['main-id', 'Main', 'main'], ['digger-id', 'Digger', 'worker'], ['advisor-id', 'Advisor', 'worker']]
  const appFile = name => join(app, 'a', 'b', `local_${name.toLowerCase()}.json`)
  const appChat = (name, cliSessionId, isArchived = false) => JSON.stringify({ title: `Game - ${name}`, sessionId: `local_${name}`, cliSessionId, cwd: project, isArchived, createdAt: name.length, lastActivityAt: NOW })
  for (const [id, name, role] of people) {
    await put(join(chats, `${id}.json`), JSON.stringify({ name, role, state: 'waiting', task: null, at: NOW }))
    await put(appFile(name), appChat(name, id))
    await put(join(transcripts, `${id}.jsonl`), `${typed(NOW - 9 * MIN, 'Status?')}\n${answer(NOW - 8 * MIN, 'All fine.')}\n`)
  }
  await put(join(project, 'pictures', 'lamp.txt'), 'a lamp at every bench')

  const work = join(project, '.claude', 'work')
  await writeStore(work, migrateBacklog('## Lamps\n- [ ] B1 Trim the wicks (for Digger; about 1 h)\n', { now: NOW }), undefined, { now: NOW })
  const ctx = { dir: work, now: NOW, prefix: 'Game - ', roleOf: chat => ({ Main: 'main', Digger: 'worker', Advisor: 'advisor' })[chat] ?? null, freeChats: new Set(['Digger']) }
  const call = async body => {
    const done = await workApi(body, ctx)
    assert.equal(done.ok, true, done.why)
    return done.result
  }
  const { id } = await call({ chat: 'Advisor', action: 'new', title: 'Light the garden lamps', activity: 'Lamps', goal: 'G3', text: 'Warm light on every path.', summary: 'Every path has a warm lamp.', size: '1 h', what: ['a lamp at every bench'], standard: 'none (no look)' })
  await queueFor(work, id, 'Digger', { now: NOW })
  await call({ chat: 'Digger', action: 'take', minutes: 30, id, branch: 'none' })

  const port = await freePort()
  await writeFile(join(board, 'config.json'), JSON.stringify({
    name: 'partner-missing', project, port, gamePort: 7342, gameRepo: '', appSessions: app, transcripts, usageHistory: join(app, 'none.json'),
    refreshSeconds: REFRESH_SECONDS, ...settings,
  }))
  await run(started, board, { WORKER_BOARD_HOME: join(dir, 'pc') })
  const { key } = JSON.parse(await readFile(join(project, '.claude', 'board.json'), 'utf8'))
  const base = `http://127.0.0.1:${port}`
  const token = /[0-9a-f]{64}/.exec(await fetch(`${base}/`).then(reply => reply.text()))?.[0]
  assert.ok(token, 'the served page carries the token')
  return {
    id,
    report: async () => {
      const reply = await fetch(`${base}/api/bridge/work`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Board-Key': key, 'X-Workers-Mod': MOD },
        body: JSON.stringify({ chat: 'Digger', session: 'digger-id', action: 'report', id, merged: 'none', result: 'Context: The paths were dark. Change: Every bench has a lamp. Details: pictures/lamp.txt', points: ['pass: a lamp at every bench'] }),
      })
      assert.equal(reply.status, 200, await reply.text())
    },
    /** The partner's chat archived in the app (or back), and the board has seen it. */
    archive: async isArchived => {
      await writeFile(appFile('Advisor'), appChat('Advisor', 'advisor-id', isArchived))
      await until(`the partner's chat ${isArchived ? 'missing' : 'back'}`, async () => ((await fetch(`${base}/api/state`, { headers: { 'X-Board-Token': token } }).then(reply => reply.json())).advisor === null) === isArchived)
    },
    item: () => readFile(join(work, `${id}.md`), 'utf8'),
    tasks: async () => {
      const texts = await Promise.all((await readdir(work)).filter(name => /^B\d+\.md$/.test(name)).map(name => readFile(join(work, name), 'utf8')))
      return texts.filter(text => new RegExp(`^Checks: ${id}$`, 'm').test(text)).length
    },
  }
}
const checkPassed = g => until('the board\'s own check passed', async () => /^- \S+ \S+ server: check passed/m.test(await g.item()))
const stateOf = text => /^State: (.*)$/m.exec(text)[1]
/** Time for two refreshes of the board and what each does after it. */
const refreshes = () => wait((2 * REFRESH_SECONDS + 3) * 1000)

test('a report while the partner\'s chat is archived: its check task at once, and the step stays in review until the chat is back and after', { timeout: 300_000 }, async t => {
  const g = await garden(t)
  await g.archive(true)
  await g.report()
  await checkPassed(g)
  assert.deepEqual([stateOf(await g.item()), await g.tasks()], ['review', 1])
  await refreshes()
  assert.equal(stateOf(await g.item()), 'review', 'the chat is missing')
  await g.archive(false)
  await refreshes()
  assert.deepEqual([stateOf(await g.item()), await g.tasks()], ['review', 1], 'the chat is back')
})

test('a board whose settings name no partner closes the same report by its own check, with no check task', { timeout: 300_000 }, async t => {
  const g = await garden(t, { advisor: '' })
  await g.report()
  await checkPassed(g)
  await until('the step done', async () => stateOf(await g.item()) === 'done')
  await refreshes()
  assert.deepEqual([stateOf(await g.item()), await g.tasks()], ['done', 0])
})
