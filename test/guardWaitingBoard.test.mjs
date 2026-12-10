// B1669, end to end on a running board (a copy on a made-up project in a temporary folder): a failed check, the person's no to a look
// and a goal's failed re-check each trip the goal guard while the partner's chat is missing. The board keeps the goals
// (data/guard-waiting.json), also over a restart, and once the chat is back each gets one evaluation and one word; until then the
// evaluation never started by itself. Nothing starts for a goal that is done by then or trips no more, nor while the person pauses.
// A run that fails and a file that can't be read lose nothing. A board whose settings name no partner keeps none, and with no goal
// kept nothing starts by itself. Made-up names only.

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { cp, mkdir, mkdtemp, readFile, rename, rm, rmdir, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test, { describe } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

import { answer, typed } from '../fixtures/lines.mjs'
import { guardTrips } from '../src/focus.mjs'
import { parseItem } from '../src/work/item.mjs'
import { stamp } from '../src/work/migrate.mjs'
import { readStore, writeStore } from '../src/work/store.mjs'
import { absentAs } from '../src/write.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const COPIED = ['server.mjs', 'run-game.mjs', 'start-board.mjs', 'package.json', 'src', 'public', 'roles', 'examples', 'fixtures']
const NOW = Date.now()
const MIN = 60_000
const MOD = '0.26.6'
const REFRESH_SECONDS = 5
const ago = minutes => stamp(NOW - minutes * MIN)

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

async function until(what, look, ms = 120_000) {
  const end = Date.now() + ms
  for (;;) {
    const seen = await look()
    if (seen) return seen
    if (Date.now() > end) throw new Error(`not seen in ${ms / 1000} s: ${what}`)
    await wait(300)
  }
}

/** A goal with an agreed how whose one part names `steps`; `lines` join it. */
const goal = (id, steps = [], lines = []) => [
  `- [~] ${id} Garden ${id}`, '    Done when: ten visitors walk every path in a day', '    Goal definition: lamps on every path', '    Goal definition agreed: 2026-10-18 10:00',
  `    Part: Paths of ${id} · about 1 h${steps.length === 0 ? '' : ` · steps ${steps.join(', ')}`}`, '    How agreed: 2026-10-18 11:00', ...lines.map(line => `    ${line}`), '',
].join('\n')
/** A failed re-check of the goal itself: one of its failures, which its looks count with. */
const rechecked = at => `Rechecked (${at}, Advisor): failed · 1 of 2 points pass · gap: nobody came · evidence none`
const item = (head, sections = {}) => parseItem(`${Object.entries(head).map(([key, value]) => `${key}: ${value}`).join('\n')}\n${Object.entries(sections).map(([name, lines]) => `\n## ${name}\n${lines.join('\n')}\n`).join('')}`)
const FAIL = '1 of 2 points pass; fix B99 for Digger'
/** A step of the goal whose check failed an hour ago, held so nobody gets it. */
const tried = (id, of) => item({ Id: id, Kind: 'step', Title: `Try ${id}`, State: 'refined', Refined: 'ready', Activity: 'Lamps', Goal: of, 'Waits for': 'the paint', Since: ago(60) }, { History: [`- ${ago(90)} Advisor: made`, `- ${ago(60)} Planter: result check failed: ${FAIL}`] })
/** A step in review that waits for its check, and its check task with the Planter; `before` are earlier History lines. */
const reviewed = (id, of, qa, before = []) => [
  item({ Id: id, Kind: 'step', Title: `Light ${id}`, State: 'review', Refined: 'ready', Owner: 'Digger', Activity: 'Lamps', Goal: of, Since: ago(20) }, {
    'What we build': ['- a lamp at every bench', '- warm light'],
    History: [`- ${ago(90)} Advisor: made`, ...before, `- ${ago(20)} Digger: in progress → review`, `- ${ago(19)} server: check passed: work in garden; branch gone; worktree gone; result named`],
  }),
  item({ Id: qa, Kind: 'step', Title: `Quality Assurance: ${id} Light ${id}`, State: 'in progress', Refined: 'ready', Owner: 'Planter', Activity: 'Lamps', Checks: id, 'Not by': 'Digger', Since: ago(10) }, { Context: ['  Built by: Digger'], History: [`- ${ago(19)} server: made`, `- ${ago(10)} Planter: taken → in progress`] }),
]
const look = (id, of) => item({ Id: id, Kind: 'ask', Title: 'Is the light warm?', State: 'open', Of: of, Asks: 'look', Owner: 'Digger', Since: ago(5), Filed: String(NOW - 5 * MIN) }, { Text: ['Context: the lamps are in.'], History: [`- ${ago(5)} Digger: asked`] })

/** A running board with the goals and items given; `settings` joins its config.json. */
/**
 * F159 (B1866's gate: "fetch failed: read ECONNRESET" right after a restart, which said no call): every call of a garden goes on a
 * connection of its own (`connection: close`), so no socket kept alive to a board this test ended with SIGKILL is used again for
 * the next call, and a failed call names itself. A board answers each call; nothing is tried again.
 */
async function call(what, url, init = {}) {
  try {
    return await fetch(url, { ...init, headers: { ...init.headers, connection: 'close' } })
  } catch (error) {
    throw new Error(`${what}: ${error.message}${error.cause?.code === undefined ? '' : ` (${error.cause.code})`}`, { cause: error })
  }
}

test('F159: each call of a garden goes on a connection of its own, and a call that fails names itself', async t => {
  let connections = 0
  const server = createServer((request, reply) => reply.end(request.headers.connection ?? ''))
  server.on('connection', () => { connections += 1 })
  await new Promise(done => server.listen(0, '127.0.0.1', done))
  t.after(() => new Promise(done => { server.closeAllConnections(); server.close(done) }))
  const url = `http://127.0.0.1:${server.address().port}/`
  for (let one = 0; one < 3; one += 1) {
    assert.equal(await (await call('a read', url)).text(), 'close')
    // A socket kept alive is back in the pool by now: a call that keeps it would take it again.
    await wait(50)
  }
  assert.equal(connections, 3, 'three calls, three connections: none was used again')
  await assert.rejects(call('the state', 'http://127.0.0.1:1/'), /^Error: the state: fetch failed/)
})

async function garden(t, { goals, items, focus = null, settings = {} }) {
  const dir = await mkdtemp(join(tmpdir(), 'board-guard-waiting-'))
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
  const appFile = name => join(app, 'a', 'b', `local_${name.toLowerCase()}.json`)
  const appChat = (name, cliSessionId, isArchived = false) => JSON.stringify({ title: `Game - ${name}`, sessionId: `local_${name}`, cliSessionId, cwd: project, isArchived, createdAt: name.length, lastActivityAt: NOW })
  for (const [id, name, role] of [['main-id', 'Main', 'main'], ['digger-id', 'Digger', 'worker'], ['planter-id', 'Planter', 'worker'], ['advisor-id', 'Advisor', 'worker']]) {
    await put(join(chats, `${id}.json`), JSON.stringify({ name, role, state: 'waiting', task: null, at: NOW }))
    await put(appFile(name), appChat(name, id))
    await put(join(transcripts, `${id}.jsonl`), `${typed(NOW - 9 * MIN, 'Status?')}\n${answer(NOW - 8 * MIN, 'All fine.')}\n`)
  }
  const map = join(project, '.claude', 'goals.md')
  await put(map, `# Goals\nLast id: G9\n${focus === null ? '' : `Focus: ${focus}\n`}\n${goals.join('')}`)
  const work = join(project, '.claude', 'work')
  const all = new Map(items.map(one => [one.head.get('Id'), one]))
  await writeStore(work, { items: all, activities: [{ name: 'Lamps', isFocus: false, steps: [...all.keys()].filter(id => id.startsWith('B')), notes: [], loose: [] }] }, undefined, { now: NOW })
  const port = await freePort()
  await writeFile(join(board, 'config.json'), JSON.stringify({
    name: 'guard-waiting', project, port, gamePort: 7342, gameRepo: '', appSessions: app, transcripts, usageHistory: join(app, 'none.json'),
    refreshSeconds: REFRESH_SECONDS, ...settings,
  }))
  const base = `http://127.0.0.1:${port}`
  let key = null
  let token = null
  let child = null
  const kept = join(board, 'data', 'guard-waiting.json')
  const self = {
    map, kept, board,
    start: async () => {
      child = await run(started, board, { WORKER_BOARD_HOME: join(dir, 'pc'), WORKER_BOARD_TICK_MS: '1000' })
      key = JSON.parse(await readFile(join(project, '.claude', 'board.json'), 'utf8')).key
      token = /[0-9a-f]{64}/.exec(await call('the page', `${base}/`).then(reply => reply.text()))?.[0]
      assert.ok(token, 'the served page carries the token')
    },
    stop: () => stop(child),
    state: () => call('the state', `${base}/api/state`, { headers: { 'X-Board-Token': token } }).then(reply => reply.json()),
    person: async (path, body) => {
      const reply = await call(`the person's ${path}`, `${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Board-Token': token, Origin: base }, body: JSON.stringify(body) })
      return { status: reply.status, text: await reply.text() }
    },
    chat: async (chat, body) => {
      const reply = await call(`${chat}'s work call`, `${base}/api/bridge/work`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Board-Key': key, 'X-Workers-Mod': MOD },
        body: JSON.stringify({ chat, session: `${chat.toLowerCase()}-id`, ...body }),
      })
      return { status: reply.status, text: await reply.text() }
    },
    /** A failed result check, filed by the worker that holds its task. */
    fails: async id => {
      const done = await self.chat('Planter', { action: 'checked', id, evidence: 'none (nothing on screen)', size: '30 min', points: ['fail: a lamp at every bench', 'pass: warm light'] })
      assert.equal(done.status, 200, done.text)
    },
    /** The person's no to a look. */
    no: async id => {
      const done = await self.person('/api/work', { action: 'answer', id, verdict: 'reject', text: 'the light is cold' })
      assert.equal(done.status, 200, done.text)
    },
    /** The partner's chat archived in the app (or back); `seen` once the board has seen it. */
    put: isArchived => writeFile(appFile('Advisor'), appChat('Advisor', 'advisor-id', isArchived)),
    seen: isArchived => until(`the partner's chat ${isArchived ? 'missing' : 'back'}`, async () => ((await self.state()).advisor === null) === isArchived),
    archive: async isArchived => {
      await self.put(isArchived)
      await self.seen(isArchived)
    },
    /** The goals kept for the chat: null with no file. */
    waiting: async () => {
      const text = await readFile(kept, 'utf8').catch(() => null)
      return text === null ? null : JSON.parse(text).goals.toSorted()
    },
    keeps: goals => until(`${goals.join(', ')} kept`, async () => JSON.stringify(await self.waiting()) === JSON.stringify(goals)),
    /** The goals with an evaluation, and the goals of the evaluate words ever made, each once per word. */
    evaluations: async () => {
      const text = await readFile(map, 'utf8')
      const asked = [...text.matchAll(/^- \[.\] (G\d+) (?:(?!^- )[\s\S])*?Evaluation asked: /gm)].map(one => one[1])
      const lines = (await readFile(join(board, 'data', 'outbox.jsonl'), 'utf8').catch(() => '')).split('\n').filter(Boolean).map(one => JSON.parse(one))
      return [asked.toSorted(), lines.filter(one => one.command === 'evaluate' && typeof one.text === 'string').map(one => one.about).toSorted()]
    },
    /** A folder stands in the place of the goals' file, so it can't be read or written; and gone again, with the file as it was. */
    block: async () => {
      await rename(kept, `${kept}.away`).catch(absentAs(null))
      await mkdir(kept)
    },
    unblock: async () => {
      // The board may read the folder at that moment: tried again.
      await until('the folder gone', () => rmdir(kept).then(() => true, () => false))
      await rename(`${kept}.away`, kept).catch(absentAs(null))
    },
    /** Until these goals, and no other, have their evaluation and their one word. */
    evaluated: ids => until(`${ids.join(', ')} evaluated`, async () => JSON.stringify(await self.evaluations()) === JSON.stringify([ids, ids])),
    failing: async () => (await self.state()).loops.failing.map(one => one.name),
    change: async (file, from, to) => {
      const text = await readFile(file, 'utf8')
      assert.ok(text.includes(from), `${file} holds ${from}`)
      await writeFile(file, text.replace(from, to))
    },
    step: id => join(work, `${id}.md`),
  }
  await self.start()
  return self
}
/** Time for two refreshes of the board and what each does after it. */
const refreshes = () => wait((2 * REFRESH_SECONDS + 3) * 1000)
const NONE = [[], []]

// Each test has a board, a port and a folder of its own, and mostly waits: they run at once, as landScript.test.mjs's do.
describe('on running boards, at once', { concurrency: true }, () => {
  test('the partner\'s chat is missing while goals trip the guard: kept once each, and one evaluation and one word each once it is back', { timeout: 300_000 }, async t => {
    const g = await garden(t, {
      goals: [
        goal('G1', ['B1', 'B2']), // a failed check
        goal('G2', [], [rechecked(ago(60))]), // the person's no to a look
        goal('G3', [], [rechecked(ago(60)), `Recheck asked: ${ago(10)}`]), // its failed re-check
        goal('G4', ['B4', 'B5', 'B7']), // two steps fail
        goal('G5', [], [rechecked(ago(60))]), // done by the time the chat is back
        goal('G6', ['B10']), // its fix passed by then
        goal('G7'), // its first failure trips nothing, its second does
        goal('G8'), // its only failure trips nothing
      ],
      items: [
        tried('B1', 'G1'), ...reviewed('B2', 'G1', 'B3'), look('Q1', 'G2'), tried('B4', 'G4'), ...reviewed('B5', 'G4', 'B6'), ...reviewed('B7', 'G4', 'B8'),
        look('Q2', 'G5'), ...reviewed('B10', 'G6', 'B11', [`- ${ago(60)} Planter: result check failed: ${FAIL}`]), look('Q3', 'G7'), look('Q4', 'G7'), look('Q5', 'G8'),
      ],
    })
    await g.seen(false)
    // Only the partner files a goal's re-check, so it files while the board still knows its chat: the guard, which reads the app anew
    // after the answer, finds it missing. A board that saw it missing first refuses the call: tried again.
    await until('G3\'s failed re-check, just before the board sees the chat missing', async () => {
      await g.archive(false)
      await g.put(true)
      const done = await g.chat('Advisor', { action: 'checked', id: 'G3', evidence: 'none (nothing on screen)', points: ['fail: ten visitors', 'pass: every path'] })
      assert.ok([200, 403].includes(done.status), done.text)
      return done.status === 200
    })
    await g.seen(true)
    await g.keeps(['G3'])

    // The guards run in the order of their calls: once G1 is kept, the first failures of G7 and G8 were looked at.
    for (const id of ['Q3', 'Q5']) await g.no(id)
    await g.fails('B2')
    await g.keeps(['G1', 'G3'])
    for (const id of ['Q1', 'Q2', 'Q4']) await g.no(id)
    await Promise.all(['B5', 'B7'].map(g.fails))
    const before = ['G1', 'G2', 'G3', 'G4', 'G5', 'G7']
    await g.keeps(before)
    // G6's own write fails (a folder stands in the file's place): it is kept in memory.
    await g.block()
    await g.fails('B10')
    await until('the failure to keep G6', async () => (await g.failing()).includes('guard'))
    const all = ['G1', 'G2', 'G3', 'G4', 'G5', 'G6', 'G7']
    await refreshes()
    assert.deepEqual(await g.evaluations(), NONE, 'nothing starts while the chat is missing')
    await g.change(g.map, '- [~] G5 ', '- [x] G5 ')
    await g.change(g.step('B10'), 'State: review', 'State: done')

    // The chat comes back while the person pauses: nothing starts, and a pass writes G6 once the file can be written.
    assert.equal((await g.person('/api/work', { action: 'pause-all' })).status, 200)
    await g.archive(false)
    await refreshes()
    await g.unblock()
    await g.keeps(all)
    await refreshes()
    assert.deepEqual([await g.evaluations(), await g.waiting()], [NONE, all], 'nothing starts while the person pauses')
    assert.equal((await g.person('/api/work', { action: 'resume-all' })).status, 200)

    const each = ['G1', 'G2', 'G3', 'G4', 'G7']
    await g.keeps([])
    await g.evaluated(each)
    await refreshes()
    assert.deepEqual([await g.evaluations(), await g.waiting()], [[each, each], []], 'nothing more by itself')
  })

  test('a restart while the chat is missing, a run that fails, and a new failure as the chat returns: one evaluation and one word each', { timeout: 300_000 }, async t => {
    const g = await garden(t, {
      goals: [goal('G1', ['B1', 'B2']), goal('G2', [], [rechecked(ago(60))])],
      items: [tried('B1', 'G1'), ...reviewed('B2', 'G1', 'B3'), look('Q1', 'G2'), look('Q2', 'G2')],
    })
    await g.seen(false)
    await g.archive(true)
    // Its first write fails; a pass writes it while the chat is still missing, so the restart keeps it.
    await g.block()
    await g.fails('B2')
    await until('the failure to keep G1', async () => (await g.failing()).includes('guard'))
    await g.unblock()
    await g.keeps(['G1'])
    await g.stop()
    await g.start()
    await g.seen(true)
    await refreshes()
    assert.deepEqual([await g.evaluations(), await g.waiting()], [NONE, ['G1']], 'kept over the restart')

    // Its run fails while the goal map can't be read (a folder in its place): it stays kept, and the failure shows.
    await rename(g.map, `${g.map}.away`)
    await mkdir(g.map)
    await g.put(false)
    await until('the guard\'s failure', async () => (await g.failing()).includes('guard'))
    assert.deepEqual(await g.waiting(), ['G1'])
    await g.put(true)
    await refreshes()
    await rmdir(g.map)
    await rename(`${g.map}.away`, g.map)
    assert.deepEqual(await g.evaluations(), NONE)
    await g.seen(true)

    // The chat returns as another look of G2 gets its no: G2 is kept for the first, and the second runs the guard itself.
    await g.no('Q1')
    await g.keeps(['G1', 'G2'])
    await g.put(false)
    await Promise.all([g.seen(false), g.no('Q2')])
    await g.keeps([])
    const two = ['G1', 'G2']
    await g.evaluated(two)
    await refreshes()
    assert.deepEqual(await g.evaluations(), [two, two])
  })

  test('a failure that can\'t be judged is kept, and a file that can\'t be read is no empty one', { timeout: 300_000 }, async t => {
    const g = await garden(t, { goals: [goal('G3', [], [rechecked(ago(60))]), goal('G4')], items: [look('Q3', 'G3'), look('Q4', 'G4')] })
    await g.seen(false)
    await g.archive(true)
    // The goal map can't be read (a folder in its place): the goal is kept, and the failure shows; it trips nothing once it can be read.
    await rename(g.map, `${g.map}.away`)
    await mkdir(g.map)
    await g.no('Q4')
    await g.keeps(['G4'])
    await until('the failure to judge G4', async () => (await g.failing()).includes('guard'))
    await rmdir(g.map)
    await rename(`${g.map}.away`, g.map)
    await g.archive(false)
    await g.keeps([])
    await until('the guard works again', async () => !(await g.failing()).includes('guard'))
    assert.deepEqual(await g.evaluations(), NONE)

    // The file stays as it is and the failure shows, and the goal this board knows still runs.
    await g.archive(true)
    await writeFile(g.kept, '{ "goals": ["G1"')
    await g.no('Q3')
    await until('the failure to keep G3', async () => (await g.failing()).includes('guard'))
    await g.archive(false)
    await g.evaluated(['G3'])
    await refreshes()
    assert.deepEqual([await g.evaluations(), await readFile(g.kept, 'utf8'), (await g.failing()).includes('guard-waiting')], [[['G3'], ['G3']], '{ "goals": ["G1"', true])
  })

  test('a board whose settings name no partner keeps no goal', { timeout: 300_000 }, async t => {
    const g = await garden(t, { goals: [goal('G2', [], [rechecked(ago(60))])], items: [look('Q1', 'G2')], settings: { advisor: '' } })
    await g.seen(true)
    await g.no('Q1')
    await refreshes()
    assert.deepEqual([await g.evaluations(), await g.waiting()], [NONE, null])
  })

  for (const isMissing of [false, true]) {
    test(`the person's No reopens a how with three failed checks from before its Go${isMissing ? ', after a failure that tripped nothing while the chat was missing, and in a pause' : ''}: nothing starts at any look`, { timeout: 300_000 }, async t => {
      const g = await garden(t, {
        goals: [goal('G1', ['B1'], ['2026-10-16 09:00', '2026-10-16 10:00', '2026-10-16 11:00'].map(rechecked))], focus: 'G1',
        items: [
          item({ Id: 'B1', Kind: 'step', Title: 'Light the paths', State: 'done', Refined: 'ready', Activity: 'Lamps', Goal: 'G1', Since: '2026-10-19 09:00' }, { History: ['- 2026-10-15 09:00 Advisor: made', '- 2026-10-15 09:30 Advisor: refined'] }),
          look('Q1', 'G1'),
        ],
      })
      await g.seen(false)
      if (isMissing) {
        await g.archive(true)
        await g.no('Q1')
        await refreshes()
        assert.equal(await g.waiting(), null, 'its first failure since the Go is not kept')
        assert.equal((await g.person('/api/work', { action: 'pause-all' })).status, 200)
        await g.archive(false)
      }
      await refreshes()
      const said = await g.person('/api/goals', { command: 'vibe-there-no', id: 'G1', text: 'the paths are still dark' })
      assert.equal(said.status, 200, said.text)
      assert.doesNotMatch(await readFile(g.map, 'utf8'), /How agreed/)
      assert.equal(await guardTrips('G1', { goalsFile: g.map, items: async () => [...(await readStore(dirname(g.step('B1')))).items.values()] }), true, 'it trips the guard now')
      if (isMissing) assert.equal((await g.person('/api/work', { action: 'resume-all' })).status, 200)
      await refreshes()
      assert.deepEqual([await g.evaluations(), await g.waiting()], [NONE, null])
    })
  }
})
