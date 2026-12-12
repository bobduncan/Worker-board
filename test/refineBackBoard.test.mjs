// B1659, end to end on running boards (copies on made-up projects in temporary folders), by the board's own loop: a step on the
// ready list with its round open gets the refine gate's word later and exactly once through what lost B1629's direct word: a
// restart of the board before the word and one after it, a state read that fails, an outbox write that fails, the partner missing
// from the list of chats and then back, and the person's pause, also a long one. B1691: and looks between the two calls that
// write a round send none. Made-up names only.

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { chmod, cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test, { describe } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

import { answer, typed } from '../fixtures/lines.mjs'
import { migrateBacklog, stamp } from '../src/work/migrate.mjs'
import { writeStore } from '../src/work/store.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const COPIED = ['server.mjs', 'run-game.mjs', 'start-board.mjs', 'package.json', 'src', 'public', 'roles', 'examples', 'fixtures']
const NOW = Date.now()
const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR
/** The board's looks (its gate runs in each) and its state, a second or two apart. */
const TICK_MS = 1000
const REFRESH_SECONDS = 1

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

async function stop(child) {
  if (child === undefined || child.exitCode !== null || child.signalCode !== null) return
  const gone = new Promise(done => child.once('exit', done))
  child.kill('SIGKILL')
  await gone
}

async function until(what, look, ms = 60_000) {
  for (const end = Date.now() + ms; Date.now() < end;) {
    const seen = await look()
    if (seen) return seen
    await wait(200)
  }
  throw new Error(`not seen in ${ms / 1000} s: ${what}`)
}

const step = (state, refined = `  Refined (round 2, by Advisor, ${stamp(NOW - 2 * HOUR)}):`, id = 'B5') => [
  `Id: ${id}`, 'Kind: step', 'Title: Light the pond', `State: ${state}`, ...(state === 'refined' ? [] : ['Owner: Digger']), 'Activity: Lamps',
  `Since: ${stamp(NOW - HOUR)}`, `Branch: ${id.toLowerCase()}-pond`, 'Refined: open', '', '## Refined', refined, '  Summary: A lamp at the pond.', '  Size: about 1 h', '',
  '## History', `- ${stamp(NOW - 3 * HOUR)} Advisor: new → refined`, `- ${stamp(NOW - 2 * HOUR)} Advisor: refined, round 2`,
  ...(state === 'refined' ? [`- ${stamp(NOW - HOUR)} server: in line → refined (returned by the go-live line: the gate failed)`] : []), '',
].join('\n')

/** A project whose step B5 is in `state` (or whatever `put` writes), and its board, not started yet. */
async function garden(t, { state = 'refined' } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'board-refine-back-'))
  let child
  const [board, project, app, transcripts] = ['board', 'project', 'app', 'transcripts'].map(name => join(dir, name))
  const outboxFile = join(board, 'data', 'outbox.jsonl')
  t.after(async () => {
    await stop(child)
    await chmod(outboxFile, 0o666).catch(() => {})
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  })
  for (const part of COPIED) await cp(join(ROOT, part), join(board, part), { recursive: true })
  const put = async (path, text) => {
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, text)
  }
  // In this copy of the board, every state read fails while the file is there.
  const failing = join(project, 'fail-read')
  const sources = join(board, 'src', 'sources.mjs')
  const text = await readFile(sources, 'utf8')
  const patched = text.replace(/^(export async function readSources\(.*\{)$/m, `$1\n  if ((await import('node:fs')).existsSync(${JSON.stringify(failing)})) throw new Error('made to fail')`)
  assert.notEqual(patched, text, 'the copy fails its reads on demand')
  await writeFile(sources, patched)

  const chats = join(project, '.claude', 'chats')
  await put(join(project, '.claude', 'goals.md'), '# Goals\nLast id: G1\n\n- [~] G1 A garden people visit\n    Done when: ten visitors walk every path in a day\n')
  await put(join(chats, 'list.json'), '{"prefix":"Game - ","main":"Main"}')
  const appFile = name => join(app, 'a', 'b', `local_${name.toLowerCase()}.json`)
  const appChat = (name, isArchived = false) => JSON.stringify({ title: `Game - ${name}`, sessionId: `local_${name}`, cliSessionId: `${name.toLowerCase()}-id`, cwd: project, isArchived, createdAt: name.length, lastActivityAt: NOW })
  for (const name of ['Main', 'Digger', 'Advisor']) {
    const id = `${name.toLowerCase()}-id`
    // The worker that held the step stopped: its card still names it.
    await put(join(chats, `${id}.json`), JSON.stringify({ name, role: name === 'Main' ? 'main' : 'worker', state: 'waiting', task: name === 'Digger' ? { text: 'The pond, B5', since: NOW - HOUR } : null, at: NOW - HOUR }))
    await put(appFile(name), appChat(name))
    await put(join(transcripts, `${id}.jsonl`), `${typed(NOW - 9 * MIN, 'Status?')}\n${answer(NOW - 8 * MIN, 'All fine.')}\n`)
  }
  const work = join(project, '.claude', 'work')
  await writeStore(work, migrateBacklog('## Lamps\n- [ ] B5 Light the pond\n- [ ] B6 Light the pond\n- [ ] B7 Light the pond\n', { now: NOW - DAY }), undefined, { now: NOW - DAY })
  await put(join(work, 'B5.md'), step(state))
  // B1720: the controls (`g.control`), after B5 in the list, are done until one is needed.
  for (const id of ['B6', 'B7']) await put(join(work, `${id}.md`), step('done', undefined, id))
  // The board began to refine by itself long after this step was made.
  await put(join(board, 'data', 'refine-gate.json'), JSON.stringify({ since: 293, queuedBefore: [], waiting: [] }))
  const port = await freePort()
  await writeFile(join(board, 'config.json'), JSON.stringify({
    name: 'refine-back', project, port, gamePort: 7362, gameRepo: '', appSessions: app, transcripts, usageHistory: join(app, 'none.json'), refreshSeconds: REFRESH_SECONDS,
  }))
  // Where the board listens, as its start says it (B1902).
  let base = `http://127.0.0.1:${port}`
  const bridge = async (path, body) => {
    const { key } = JSON.parse(await readFile(join(project, '.claude', 'board.json'), 'utf8'))
    return fetch(`${base}/api/bridge/${path}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Board-Key': key, 'X-Workers-Mod': '0.31.0' }, body: JSON.stringify(body),
    })
  }
  // The main chat's Workers mod asks for its lines, as each chat's does: without one the board counts them as missing and sends none.
  const ping = setInterval(() => void bridge('take', { chat: 'Main', session: 'main-id' }).catch(() => {}), 2000)
  t.after(() => clearInterval(ping))
  const g = {
    work, failing, outboxFile, put,
    start: () => new Promise((done, fail) => {
      let out = ''
      child = spawn(process.execPath, [join(board, 'server.mjs')], {
        cwd: board, windowsHide: true,
        env: { ...process.env, CLAUDE_CONFIG_DIR: join(dir, 'claude-config'), WORKER_BOARD_HOME: join(dir, 'pc'), WORKER_BOARD_CHILD: '1', WORKER_BOARD_TICK_MS: String(TICK_MS) },
      })
      const late = setTimeout(() => fail(new Error(`The board did not start: ${out}`)), 90_000)
      const read = chunk => {
        out += chunk
        const said = SAID.exec(out)
        if (said === null) return
        base = `http://127.0.0.1:${said[1]}`
        clearTimeout(late)
        done()
      }
      child.stdout.on('data', read)
      child.stderr.on('data', read)
      child.once('exit', code => {
        clearTimeout(late)
        fail(new Error(`The board ended (${code}): ${out}`))
      })
    }),
    stop: () => stop(child),
    /** The step comes back to the ready list, as the files say it. */
    comesBack: async () => {
      await writeFile(join(work, 'B5.md'), step('refined'))
      await g.call()
    },
    /** A work call of the partner's. */
    partner: async body => {
      const reply = await bridge('work', { chat: 'Advisor', session: 'advisor-id', id: 'B5', ...body })
      assert.equal(reply.status, 200, await reply.text())
    },
    /** A work call of a chat, after which the board reads the store anew (a hand edit shows only within half a minute). */
    call: () => bridge('work', { chat: 'Main', session: 'main-id', action: 'note', to: 'you', text: 'The lamps came.' }).then(reply => reply.text(), () => null),
    archive: isArchived => writeFile(appFile('Advisor'), appChat('Advisor', isArchived)),
    state: async () => {
      const token = /[0-9a-f]{64}/.exec(await fetch(`${base}/`).then(reply => reply.text()))?.[0]
      return fetch(`${base}/api/state`, { headers: { 'X-Board-Token': token } }).then(async reply => (reply.ok ? reply.json() : null))
    },
    /** The refine words about the step in the outbox's file, each with its newest line's fields. */
    words: async (about = 'B5') => {
      const byId = new Map()
      for (const line of (await readFile(outboxFile, 'utf8').catch(() => '')).split('\n').filter(Boolean)) {
        const one = JSON.parse(line)
        byId.set(one.id, { ...byId.get(one.id), ...one })
      }
      return [...byId.values()].filter(one => one.command === 'refine' && one.about === about)
    },
    /**
     * B1720: proof that the gate looked after the call just made, with no wait by the clock: a control step (B6, B7: after B5 in
     * the list, on the ready list with an older open round and a return after it) gets its word only if the gate passed B5, which
     * comes first. A word for B5 instead says it did not pass it. The control is done after, so its word holds the gate no more.
     */
    control: async id => {
      await g.put(join(work, `${id}.md`), step('refined', undefined, id))
      await g.call()
      await until(`a look of the gate (the word for ${id}, or for B5)`, async () => (await g.words(id)).length > 0 || (await g.words()).length > 0)
      assert.deepEqual(await g.words(), [], `the gate passed B5 and asked about ${id}`)
      await g.put(join(work, `${id}.md`), step('done', undefined, id))
      await g.call()
    },
    /** Whether a look of the board could not write the outbox (its error log says so). */
    writeFailed: async () => /^\S+ look: .*outbox\.jsonl/m.test(await readFile(join(project, '.claude', 'board-errors.log'), 'utf8').catch(() => '')),
    /** What the partner's Workers mod is handed to type now: the texts of the refine words. */
    take: async (about = 'B5') => {
      const reply = await bridge('take', { chat: 'Advisor', session: 'advisor-id' })
      assert.equal(reply.status, 200)
      return (await reply.json()).messages.map(one => one.text).filter(one => one.startsWith('refine step') && one.includes(`\nStep: ${about} `))
    },
    first: () => until('the word', async () => (await g.words())[0]),
    /** Time for several looks of the board, each on a new state. */
    looks: () => wait(6 * Math.max(TICK_MS, REFRESH_SECONDS * 1000)),
  }
  return g
}
const isTheWord = word => {
  assert.deepEqual([word.to, word.why, word.round, word.board], ['Advisor', 'back', 3, true])
  assert.equal(word.text, 'refine step\nStep: B5 Light the pond\nRound: 3\nRound 2 is open: call refined; write a new round only if something changed.')
}

describe('back with its round open: the word comes later, and exactly once', { concurrency: 3 }, () => {
  test('a restart of the board before the word, and one after it', { timeout: 300_000 }, async t => {
    const g = await garden(t, { state: 'in progress' })
    await g.start()
    await g.looks()
    assert.deepEqual(await g.words(), [], 'worked on: none')
    // The board ends as the step comes back: a word sent with the call itself would be lost.
    await g.stop()
    await g.comesBack()
    await g.start()
    isTheWord(await g.first())
    await g.looks()
    assert.equal((await g.words()).length, 1)
    await g.stop()
    await g.start()
    await g.looks()
    assert.equal((await g.words()).length, 1, 'after a restart')
    assert.equal((await g.take()).length, 1)
    await g.stop()
    await g.start()
    await g.looks()
    assert.equal((await g.words()).length, 1, 'taken, and after a restart')
    assert.deepEqual(await g.take(), [])
  })

  // B1720: the wait by the clock (`looks`) could pass with no look of the gate in it, on a busy PC: a control step (`g.control`) shows
  // that the gate did look. In the one hour a year that repeats when summer time ends, a round reads as an hour old and the rule
  // is off (src/refineGate.mjs `isJustWritten`): a word can come between the two calls then, so the case is skipped.
  const repeatedHour = Date.parse(stamp(Date.now()).replace(' ', 'T')) < Date.now() - 2 * MIN
  test('B1691: looks between the two calls that write a round, and after them, send no word', { timeout: 300_000, skip: repeatedHour ? 'the hour that summer time repeats: the rule is off for it' : false }, async t => {
    const g = await garden(t)
    const ready = step('refined', `  Refined (round 2, by Advisor, ${stamp(NOW - 2 * HOUR)}; ready):`).replace('\nRefined: open\n', '\nRefined: ready\n')
    assert.match(ready, /\nRefined: ready\n/)
    await g.put(join(g.work, 'B5.md'), ready)
    await g.start()
    await g.looks()
    assert.deepEqual(await g.words(), [], 'ready')
    await g.partner({ action: 'refine', summary: 'A lamp at the pond and one at the gate.', size: '1 h' })
    await g.control('B6')
    const shown = (await g.state()).backlog.flatMap(activity => activity.steps).find(one => one.id === 'B5')
    assert.deepEqual([shown.refined.round, shown.refined.ready], [3, false], 'the board saw the round open')
    assert.deepEqual(await g.words(), [], 'between the two calls')
    await g.partner({ action: 'refined', what: ['a lamp at the pond', 'a lamp at the gate'], standard: 'none (no look)' })
    await g.control('B7')
    assert.deepEqual([await g.words(), await g.take()], [[], []], 'after them')
    // The gate does look: the step with an open round that was not just written gets its word.
    await g.comesBack()
    isTheWord(await g.first())
  })

  test('a state read that fails as the step comes back', { timeout: 300_000 }, async t => {
    const g = await garden(t, { state: 'in progress' })
    await g.start()
    await g.looks()
    await g.put(g.failing, 'fail')
    await g.comesBack()
    await g.looks()
    assert.deepEqual(await g.words(), [], 'no read, no word')
    await rm(g.failing)
    await g.call()
    isTheWord(await g.first())
    await g.looks()
    assert.equal((await g.words()).length, 1)
    assert.equal((await g.take()).length, 1)
  })

  test('an outbox write that fails, and a restart before one works: the gate sends the word then, once', { timeout: 300_000 }, async t => {
    const g = await garden(t, { state: 'in progress' })
    await g.start()
    await g.looks()
    await g.put(g.outboxFile, await readFile(g.outboxFile, 'utf8').catch(() => ''))
    await chmod(g.outboxFile, 0o444)
    await g.comesBack()
    await until('a look that could not write the word', g.writeFailed)
    await g.looks()
    assert.deepEqual([await g.words(), await g.take()], [[], []], 'nothing written, and nothing handed out (B1668)')
    // The board restarts before a write works: the gate sends it then.
    await g.stop()
    await chmod(g.outboxFile, 0o666)
    await g.start()
    isTheWord(await g.first())
    await g.looks()
    assert.equal((await g.words()).length, 1)
    assert.deepEqual([(await g.take()).length, (await g.take()).length], [1, 0])
  })

  test('an outbox write that fails, and no restart: the word goes at a later look, once (B1668: never from memory)', { timeout: 300_000 }, async t => {
    const g = await garden(t, { state: 'in progress' })
    await g.start()
    await g.looks()
    await g.put(g.outboxFile, await readFile(g.outboxFile, 'utf8').catch(() => ''))
    await chmod(g.outboxFile, 0o444)
    await g.comesBack()
    await until('a look that could not write the word', g.writeFailed)
    await g.looks()
    assert.deepEqual([await g.words(), await g.take()], [[], []], 'nothing written, and nothing handed out')
    await chmod(g.outboxFile, 0o666)
    isTheWord(await g.first())
    assert.equal((await g.take()).length, 1)
    await g.looks()
    assert.deepEqual([(await g.take()).length, (await g.words()).length], [0, 1], 'no second word')
  })

  test('the partner missing from the list of chats as the step comes back, and then back', { timeout: 300_000 }, async t => {
    const g = await garden(t, { state: 'in progress' })
    await g.start()
    await g.archive(true)
    await until('the partner missing', async () => (await g.state())?.advisor === null)
    await g.comesBack()
    await g.looks()
    assert.deepEqual(await g.words(), [])
    await g.archive(false)
    isTheWord(await g.first())
    await g.looks()
    assert.equal((await g.words()).length, 1)
    // Missing again and back: nothing new.
    await g.archive(true)
    await until('the partner missing again', async () => (await g.state())?.advisor === null)
    await g.archive(false)
    await until('the partner back', async () => (await g.state())?.advisor !== null)
    await g.looks()
    assert.equal((await g.words()).length, 1)
    assert.equal((await g.take()).length, 1)
  })

  test('the person\'s pause, and one of five days: one word, held until the resume', { timeout: 300_000 }, async t => {
    const g = await garden(t)
    const pause = record => g.put(join(g.work, 'pause.json'), JSON.stringify(record))
    await pause({ state: 'pausing', since: Date.now(), by: 'person' })
    await g.start()
    isTheWord(await g.first())
    await g.looks()
    assert.deepEqual([(await g.words()).length, await g.take()], [1, []], 'held')
    // Five days later, longer than a word is kept: the same word, not late.
    await g.stop()
    const [word] = await g.words()
    const since = Date.now() - 5 * DAY
    await g.put(g.outboxFile, `${JSON.stringify({ ...word, at: since + MIN })}\n`)
    await pause({ state: 'pausing', since, by: 'person' })
    await g.start()
    await g.looks()
    assert.deepEqual([(await g.words()).map(one => [one.id, one.state]), await g.take()], [[[word.id, 'waiting']], []], 'still held')
    await pause({ state: 'resuming', since: Date.now(), pausedSince: since, by: 'person' })
    await until('the word handed out after the resume', async () => (await g.take()).length === 1)
    await g.looks()
    assert.deepEqual([(await g.words()).length, await g.take()], [1, []])
  })
})
