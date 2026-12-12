// F17 end to end on a running board (a copy on a made-up project in a temporary folder): the hands get no message job while the app
// refuses their sends (the live refusal's text), and the scheduled courier's two routes carry a wake once.

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, it as test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { answer, typed } from '../fixtures/lines.mjs'
import { foldOutbox } from '../src/store.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const COPIED = ['server.mjs', 'run-game.mjs', 'start-board.mjs', 'package.json', 'src', 'public', 'roles', 'examples', 'fixtures']
const NOW = Date.now()
const MIN = 60_000

const freePort = () => new Promise(done => {
  const server = createServer().listen(0, '127.0.0.1', () => {
    const { port } = server.address()
    server.close(() => done(port))
  })
})

function run(started, board, env) {
  const child = spawn(process.execPath, [join(board, 'server.mjs')], { cwd: board, env: { ...process.env, CLAUDE_CONFIG_DIR: join(dirname(board), 'claude-config'), WORKER_BOARD_TICK_MS: '1000', ...env, WORKER_BOARD_CHILD: '1' }, windowsHide: true })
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

async function until(check, what, ms = 60_000) {
  for (const end = Date.now() + ms; Date.now() < end;) {
    if (await check()) return
    await new Promise(done => setTimeout(done, 200))
  }
  // F166: an assertion, so a fault that keeps the board from ever getting there fails the case by its own bound.
  assert.fail(`Not within ${ms / 1000} s: ${what}`)
}

const REFUSAL = '{"deny":"PreToolUse:mcp__ccd_session_mgmt__send_message hook error: Not run: in auto mode Claude Desktop doesn\'t run this tool when a plugin\'s own code calls it. Have Claude make the call."}'
const SPELL = NOW - 40 * MIN

/**
 * A board over a made-up project: Main and Worker 1 report idle (they run), Worker 2 never reported (asleep). `refused`: the wake record
 * holds the live refusal of a hand's send (08:16's, at today's time). `lines` the outbox; `attempts` more attempts of Worker 2's spell.
 */
async function boardWith(t, { refused, lines = [], attempts = [], refusedAt = NOW - 30 * MIN, byModel = false, pause = null, files = {}, facts = {}, launchable = false, env = {}, store = false }) {
  const dir = await mkdtemp(join(tmpdir(), 'board-carry-'))
  const started = []
  t.after(async () => {
    await Promise.all(started.map(stop))
    // B1304: Windows can hold a stopped board's files for seconds (EBUSY); up to about 30 s before the cleanup fails the test.
    await rm(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 500 })
  })
  const [board, project, app, transcripts] = ['board', 'project', 'app', 'transcripts'].map(name => join(dir, name))
  for (const part of COPIED) await cp(join(ROOT, part), join(board, part), { recursive: true })
  const put = async (path, text) => {
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, text)
  }
  await put(join(board, 'data', 'outbox.jsonl'), lines.length === 0 ? '' : `${lines.map(line => JSON.stringify(line)).join('\n')}\n`)
  const old = { path: 'message', at: refusedAt, by: 'Worker 1', jobId: `wake:${refusedAt - MIN}:Old`, sentAt: null, runBefore: null, verdict: 'failed', verdictAt: refusedAt, why: REFUSAL, step: null }
  const wakes = { wakes: { ...(refused ? { Old: [{ spell: refusedAt - MIN, attempts: [old], turnEndedAt: null, told: { failed: false, nobody: false } }] } : {}), ...(attempts.length > 0 ? { 'Worker 2': [{ spell: SPELL, attempts, turnEndedAt: null, told: { failed: false, nobody: false } }] } : {}) } }
  await put(join(board, 'data', 'wakes.json'), `${JSON.stringify({ ...wakes, ...facts })}\n`)
  if (pause !== null) await put(join(project, '.claude', 'work', 'pause.json'), JSON.stringify(pause))
  for (const [id, text] of Object.entries(files)) await put(join(project, '.claude', 'work', `${id}.md`), text)
  if (Object.keys(files).length > 0) await put(join(project, '.claude', 'work', 'activities.json'), `${JSON.stringify({ preamble: [], activities: [{ name: 'Art', steps: Object.keys(files) }] }, null, 1)}\n`)
  // F166: `store`, an empty work store (its folder) from the start, so the board reconciles from its first pass.
  if (store) await mkdir(join(project, '.claude', 'work'), { recursive: true })
  const chats = join(project, '.claude', 'chats')
  await put(join(chats, 'list.json'), '{"prefix":"Game - ","main":"Main"}')
  const appChat = (name, sessionId, cliSessionId) => JSON.stringify({ title: `Game - ${name}`, sessionId, cliSessionId, cwd: project, isArchived: false, createdAt: NOW - 600 * MIN, lastActivityAt: NOW - 2 * MIN })
  // B1304: `launchable`, Worker 2's CLI session id is a UUID (the board may launch it), and the copy records launches in `launches.jsonl`
  // (WORKER_BOARD_OPEN_STUB) instead of starting the real program.
  const w2 = launchable ? '2b2b2b2b-2b2b-4b2b-8b2b-2b2b2b2b2b2b' : 'w2-id'
  for (const [name, sessionId, cli, role] of [['Main', 'local_main', 'main-id', 'main'], ['Worker 1', 'local_w1', 'w1-id', 'worker'], ['Worker 2', 'local_w2', w2, 'worker']]) {
    await put(join(app, 'a', 'b', `${sessionId}.json`), appChat(name, sessionId, cli))
    // Worker 2 wrote nothing lately (its session ended at SPELL): never read as running before its report comes.
    if (name === 'Worker 2') continue
    await put(join(transcripts, `${cli}.jsonl`), `${[typed(NOW - 8 * MIN, 'Status?'), answer(NOW - 7 * MIN, 'All fine.')].join('\n')}\n`)
    await put(join(chats, `${cli}.json`), JSON.stringify({ name, role, state: 'waiting', task: null, at: NOW - MIN }))
  }
  const port = await freePort()
  await writeFile(join(board, 'config.json'), JSON.stringify({ name: 'carry', refreshSeconds: 5, project, port, gamePort: 7340, gameRepo: '', appSessions: app, transcripts, usageHistory: join(app, 'none.json') }))
  // Landing 1 ships A off; a board copy that tests A (landing 2) turns it on.
  const launchFile = join(dir, 'launches.jsonl')
  const { out } = await run(started, board, { WORKER_BOARD_HOME: join(dir, 'pc'), WORKER_BOARD_CARRY_BY_MODEL: byModel ? '1' : '0', WORKER_BOARD_OPEN_STUB: launchFile, ...env })
  // Hotfix (2026-11-27): when the board said it listens (its first wake pass is OPEN_FIRST_MS after that), and a way to stop it early.
  const readyAt = Date.now()
  const stopBoard = () => Promise.all(started.map(stop))
  const base = `http://127.0.0.1:${port}`
  const { key } = JSON.parse(await readFile(join(project, '.claude', 'board.json'), 'utf8'))
  const call = (path, body, headers = {}) => fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Board-Key': key, 'X-Workers-Mod': '0.27.1', ...headers }, body: JSON.stringify(body) })
  const json = async (path, body) => {
    const reply = await call(path, body)
    const text = await reply.text()
    assert.equal(reply.status, 200, text)
    const parsed = JSON.parse(text)
    return parsed.result ?? parsed
  }
  for (const [chat, session] of [['Main', 'main-id'], ['Worker 1', 'w1-id']]) await json('/api/bridge/report', { chat, session, report: { state: 'idle', since: NOW - 2 * MIN, seq: 1, run: 1 } })
  // Worker 2's session ended at SPELL: it does not run (its spell).
  await json('/api/bridge/report', { chat: 'Worker 2', session: w2, report: { state: 'ended', since: SPELL, seq: 1, run: 1 } })
  const claim = async (chat = 'Worker 1') => (await json('/api/bridge/hands', { chat, session: chat === 'Main' ? 'main-id' : 'w1-id', mod: '0.27.1', can: ['send'] })).jobs ?? []
  const words = async () => foldOutbox(await readFile(join(board, 'data', 'outbox.jsonl'), 'utf8'))
  const record = async () => JSON.parse(await readFile(join(board, 'data', 'wakes.json'), 'utf8'))
  // B1271: the state as the page reads it (the wake facts the lanes, the notice and the rules read).
  const token = /[0-9a-f]{64}/.exec(await fetch(`${base}/`).then(reply => reply.text()))?.[0]
  const state = () => fetch(`${base}/api/state`, { headers: { 'X-Board-Token': token } }).then(reply => reply.json())
  const launches = () => readFile(launchFile, 'utf8').then(text => text.split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line)), () => [])
  /**
   * B1568: the page's Check button, and its end: a check ends with a wake pass (src/startupCheckRun.mjs `afterApply`); a check already
   * running when asked ends with one too, after the ask. So a pass runs after the calls made before this, whatever the board's timers did.
   */
  const checkNow = async () => {
    const asked = Date.now()
    const reply = await fetch(`${base}/api/check`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Board-Token': token, Origin: base }, body: '{}' })
    assert.equal(reply.status, 200, await reply.text())
    await until(async () => {
      const check = (await state()).check ?? null
      return check !== null && check.running !== true && (check.at >= asked || check.trigger === 'start')
    }, 'the check done', 120_000)
  }
  /** B1568: the person's Resume all on this running board: pause.json as the board writes it. */
  const resumeNow = record => put(join(project, '.claude', 'work', 'pause.json'), JSON.stringify(record))
  return { out, call, json, claim, words, record, state, launches, readyAt, stopBoard, checkNow, resumeNow, transcriptOf: cli => join(transcripts, `${cli}.jsonl`), w2 }
}

/** The page's word to wake Worker 2 (a B577 wake word): a hand's job, but only while the app runs the hands' sends. */
const WAKE_WORD = { id: 'wakeword0000001', at: NOW - MIN, to: 'Main', ask: null, step: null, title: null, version: null, verdict: null, command: 'wake', about: 'Worker 2', text: 'The worker board holds words for you: run work next', state: 'waiting' }

const two = n => String(n).padStart(2, '0')
const stampOf = ms => { const d = new Date(ms); return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}` }
/** Worker 2 holds B12 (in progress): an asleep holder Resume all must wake. */
const HELD = { B12: `Id: B12\nKind: step\nTitle: Plant the hedge\nState: in progress\nOwner: Worker 2\nSince: ${stampOf(NOW - 60 * MIN)}\n\n## History\n- ${stampOf(NOW - 60 * MIN)} Worker 2: taken\n` }

/**
 * F166 (chat 1, 2026-12-11: the file took 120 s of a gate): the board's wake pass 2 s after its start, then every 5 s (src/opener.mjs
 * OPEN_FIRST_MS, OPEN_CHECK_MS: 10 s, then once a minute on a real board), for the cases that wait for that pass; the hands' grace
 * (HANDS_GONE_MS, a minute) shortened only where a case waits it out. The rest of the board keeps its own times.
 */
const PASSES = { WORKER_BOARD_OPEN_FIRST_MS: '2000', WORKER_BOARD_OPEN_CHECK_MS: '5000' }
const PASS_MS = 5000
/** F166: only the first wake pass soon (2 s), the next a real minute on: for a case that needs a quiet minute after that first pass. */
const FIRST_MS = 2000
const FIRST_ONLY = { WORKER_BOARD_OPEN_FIRST_MS: String(FIRST_MS) }

// B1554 (gate diet): the cases each start a board of their own on a port of their own and wait out the board's real minutes (the wake pass 10 s after the start, then once a
// minute), so they run side by side: the four that wait for the minute start first, and the file takes about as long as the longest of them, not the sum of all twenty.
// The delivery pass runs at every refresh (the settings' 5 s here, not the 30 s of every day).
describe("F17 wake carry on a running board", { concurrency: 1 }, () => {
  // B1568: it runs first and alone, as it did before the others ran side by side. Until B1568 it was "past the grace the holder that
  // still has not started gets the courier's word" on a board started while resuming: that premise raced the board's start (below), so
  // the grace's bite is test/wakeCarry.test.mjs `mainCoversResume` (red with the grace taken out), and this case is the board's own flow.
  test('chat 1\'s re-check 1, on the board: Resume all on a running board, the asleep holder that has not started gets ONE courier word', { timeout: 300_000 }, async t => {
    const { json, words, state, checkNow, resumeNow } = await boardWith(t, { refused: true, files: HELD })
    // B1568: Resume all comes to the running board once it heard its chats, as the person's click does. A board that started while resuming
    // ended the resume in its first seconds, before its word was made (the flake under load: no word at all, 2026-11-29): mended in
    // B1611, whose restart case is test/asleepAfterRestart.test.mjs.
    await until(async () => (await state()).chats?.find(lane => lane.name === 'Worker 2')?.asleep === true, 'Worker 2 read asleep')
    await resumeNow({ state: 'resuming', since: Date.now() - 4 * MIN, pausedSince: NOW - 60 * MIN, by: 'person' })
    await until(async () => (await state()).pause?.waiting?.some(one => one.chat === 'Worker 2') === true, 'the resume waiting for Worker 2', 120_000)
    // B1568: Main runs the whole case, as a running Main does: it reports again every 10 s (this resume began 4 minutes ago: past the
    // grace in which Main's list covers its holders).
    let seq = 1
    const heartbeat = setInterval(() => void json('/api/bridge/report', { chat: 'Main', session: 'main-id', report: { state: 'idle', since: NOW - 2 * MIN, seq: ++seq, run: 1 } }).catch(() => {}), 10_000)
    t.after(() => clearInterval(heartbeat))
    // The board's state has read Main's report (it runs) before the courier calls.
    await new Promise(done => setTimeout(done, 3000)) // real time on purpose: the board has read Main's report: a state read, no loop pass
    await json('/api/bridge/wakes-due', {})
    // B1568: the word comes at a wake pass after the courier's call. The pass 10 s after the start came before the call on a slow start,
    // and under load a check can end without its pass (its state read past the bound): the page's Check button, pressed again until the
    // word came, runs passes after the call whatever the timers did (in place of the hotfix's fresh boards).
    const isWord = async () => (await words()).some(one => one.command === 'wake-carry' && one.about === 'Worker 2' && typeof one.of !== 'string')
    let found = false
    for (const end = Date.now() + 150_000; Date.now() < end && !found;) {
      await checkNow()
      for (const look = Date.now() + 10_000; Date.now() < look && !found;) {
        found = await isWord()
        if (!found) await new Promise(done => setTimeout(done, 250))
      }
    }
    assert.ok(found, 'the courier\'s word for the holder')
    // ONE word, never a second at the next pass. On a running board the resume's envelope for the holder comes first (its need is the
    // envelope); the resume list's need ('resume') when none came yet: either is the holder's one word.
    await checkNow()
    const carried = (await words()).filter(one => one.command === 'wake-carry' && one.about === 'Worker 2')
    assert.equal(carried.length, 1, JSON.stringify(carried))
    assert.ok(['envelope', 'resume'].includes(carried[0].for), JSON.stringify(carried[0]))
  })

  describe("the other cases run side by side", { concurrency: 2 }, () => {
    describe("the cases that wait for the board's wake minute", { concurrency: 4 }, () => {
      test('review 8: while refused, the board\'s wake word for the stopped Worker 2 goes as one word for the courier (once it calls); once that word closes, so does the carry word', { timeout: 240_000 }, async t => {
        // F92 (2026-12-01): the garden is what the board's own wake word always stands on (say.mjs `wakeStoppedWords`): a waiting word TO
        // Worker 2 held by a stop, and the stop's time on the wake word. Without them Worker 2 is no stopped chat (stopped.mjs `stoppedOf`:
        // null), and the outbox sweep closes the wake word at its FIRST run (every tick: "Worker 2 is no longer stopped"), so the carry word
        // came only when the courier's call below beat the board's first deliver pass: a race the test lost under load ("Not within 130 s").
        // Do not take the held word or stoppedAt out: the sweep's rule is pinned in test/wakeWordSweep.test.mjs.
        const stoppedAt = Date.now() - 4 * MIN
        const held = { id: 'heldword0000008', at: Date.now() - 5 * MIN, to: 'Worker 2', ask: null, step: null, title: null, version: null, verdict: null, text: 'Go on.', state: 'waiting', stoppedAt }
        // F166: with a work store (`store`), so the reconcile pass and its outbox sweep run from the board's first pass: without one the
        // state has no `reconciled`, and the sweep waited for the store keeper's next read, 30 s after the start (work/read.mjs REREAD_MS).
        const { json, words, transcriptOf, w2 } = await boardWith(t, { refused: true, lines: [{ ...WAKE_WORD, stoppedAt }, held], env: PASSES, store: true })
        // B577's chat runs (its mod reports idle) but its stopped session drops every typed word until a message by its id: so it has no
        // wake need of its own (a need's courier word would mark its wake on its way and hold the wake word's carry off, F17 check 1),
        // and the wake word to Main is what carries. Its transcript shows no turn after the stop yet, so the stop holds.
        await json('/api/bridge/report', { chat: 'Worker 2', session: w2, report: { state: 'idle', since: Date.now(), seq: 2, run: 2 } })
        // The courier calls: from now the board counts on it. (A wake pass may run inside this first call, after it set the courier's time:
        // then this very call lists the new word already. Either is right: the test waits for the word, not for an empty first list.)
        await json('/api/bridge/wakes-due', {})
        let carried = []
        // F166: the wake pass every 5 s here (PASSES), so the until's minute is room for twelve passes (it was two of the board's real minutes).
        // Worker 2 runs, so it has no wake need of its own (above): the only carry word here is the one `of` the wake word. The filter on
        // `of` stays so the case reads that word and never a need's courier word (no `of`), should the garden ever change.
        await until(async () => {
          carried = (await words()).filter(one => one.command === 'wake-carry' && one.of === WAKE_WORD.id)
          return carried.length > 0
        }, 'a carry word for the wake word')
        assert.deepEqual([carried.length, carried[0].about, carried[0].wakeText], [1, 'Worker 2', 'The worker board holds words for you; they come in now.'])
        assert.equal(carried[0].to, 'the courier')
        assert.deepEqual((await words()).filter(one => one.command === 'wake-carry' && one.of !== undefined && one.of !== WAKE_WORD.id), [], 'no carry word of another word')
        // The stop holds: the wake word still waits (the sweep has run in the reconcile passes since the start, every 5 s); this check alone
        // cannot show a wrong close in every timing: test/wakeWordSweep.test.mjs shows that rule, in both directions.
        assert.equal((await words()).find(one => one.id === WAKE_WORD.id).state, 'waiting', 'the wake word waits while its stop holds')
        // The stop ends: Worker 2 begins a turn after it (a line typed to it; the lane's turnAt is its transcript's turn start). Then the
        // outbox sweep closes the wake word, and the carry word follows it at the next wake pass (every 5 s here, PASSES).
        await writeFile(transcriptOf(w2), `${typed(Date.now(), 'Go on.')}\n`)
        await until(async () => (await words()).find(one => one.id === WAKE_WORD.id).state === 'dropped', 'the wake word closed')
        assert.equal((await words()).find(one => one.id === WAKE_WORD.id).why, 'Worker 2 is no longer stopped')
        for (const end = Date.now() + 60_000; Date.now() < end;) {
          if ((await words()).find(one => one.id === carried[0].id).state === 'dropped') break
          await new Promise(done => setTimeout(done, 500))
        }
        assert.equal((await words()).find(one => one.id === carried[0].id).why, 'the word it carried is closed')
      })

      test('F59 review 3: while refused, the page\'s wake word still in doubt (B891: a hand\'s call that gave no answer may have sent it) gets no word for the courier', { timeout: 240_000 }, async t => {
        const { json, words } = await boardWith(t, { refused: true, lines: [{ ...WAKE_WORD, doubtAt: Date.now() }], env: PASSES })
        await json('/api/bridge/wakes-due', {})
        // Past the wake passes of about 2, 7 and 12 seconds after the board's start (F166: PASSES; one of them writes review 8's word above),
        // and a pass to spare. The word's doubt lasts 5 minutes (DOUBT_MS).
        await new Promise(done => setTimeout(done, 2000 + 3 * PASS_MS + 2000))
        assert.deepEqual((await words()).filter(one => one.command === 'wake-carry' && one.of === WAKE_WORD.id), [])
      })

      test('chat 1\'s re-check 2: a carried wake word that keeps waiting (B577: Worker 2 runs, its words held by a stop) gets ONE word for the courier, never a second across the passes', { timeout: 240_000 }, async t => {
        // B577's wake of a stopped chat, and the word the stop holds (so the wake word keeps its purpose).
        const held = { id: 'heldword0000001', at: NOW - 5 * MIN, to: 'Worker 2', ask: null, step: null, title: null, version: null, verdict: null, text: 'Go on.', state: 'waiting', stoppedAt: Date.now() - 4 * MIN }
        const { json, words } = await boardWith(t, { refused: true, lines: [WAKE_WORD, held], env: PASSES })
        // Worker 2 runs (its mod reports idle): no wake need of its own, only the page's wake word.
        await json('/api/bridge/report', { chat: 'Worker 2', session: 'w2-id', report: { state: 'idle', since: Date.now(), seq: 2, run: 2 } })
        await json('/api/bridge/wakes-due', {})
        await until(async () => (await words()).some(one => one.of === WAKE_WORD.id), 'the wake word\'s carry word')
        // Past the next wake passes (F166: every 5 s here, once a minute on a real board), Worker 2 still reporting: three of them.
        for (let at = 0; at < 4; at += 1) {
          await new Promise(done => setTimeout(done, PASS_MS))
          await json('/api/bridge/report', { chat: 'Worker 2', session: 'w2-id', report: { state: 'idle', since: Date.now(), seq: 3 + at, run: 2 } })
        }
        // (The board writes its own newer wake word for the stopped chat meanwhile: the older is superseded, and each gets its own carry.)
        const ofs = (await words()).filter(one => one.command === 'wake-carry' && typeof one.of === 'string' && one.about === 'Worker 2')
        const per = new Map()
        for (const one of ofs) per.set(one.of, (per.get(one.of) ?? 0) + 1)
        assert.deepEqual([...per.values()].filter(n => n > 1), [], 'never a second carry word for the same wake word')
        assert.ok(ofs.filter(one => ['waiting', 'taken'].includes(one.state)).length <= 1, 'one open at a time (also two wake words of one chat in one pass)')
      })

      test('B1271 (chat 1\'s review 1): every hand that claims is refused, the launch spent: past the start-up grace the wake is final, "could not wake" once', { timeout: 240_000 }, async t => {
        const answerWord = { id: 'answer000000004', at: NOW - MIN, to: 'Worker 2', ask: 'chat:Worker 2', step: null, title: null, version: null, verdict: null, text: 'Yes, go on.', state: 'waiting' }
        // X203's spell: Worker 1's hands refused, then the launch the app did not start. As live (the 20:33 verdict came after the 20:16 run the
        // board heard), the verdicts are newer than the runs this board hears at its start, so G1 does not re-open the spell.
        const LATER = Date.now() + 30 * MIN
        const refusedAttempt = { path: 'message', at: LATER - 6 * MIN, by: 'Worker 1', jobId: `wake:${SPELL}:Worker 2`, sentAt: null, runBefore: 1, verdict: 'failed', verdictAt: LATER - 6 * MIN, why: REFUSAL, step: null }
        const launch = { path: 'launch', at: LATER - 5 * MIN, by: 'board', jobId: `launch:${LATER - 5 * MIN}:Worker 2`, sentAt: LATER - 5 * MIN, runBefore: 1, verdict: 'failed', verdictAt: LATER - 2 * MIN, why: 'the app did not start it', step: null }
        const facts = { sendsLiftedAt: NOW - 20 * MIN, probeAt: NOW - 20 * MIN, handSentAt: NOW - 15 * MIN, refusedHands: { 'Worker 1': LATER - 6 * MIN } }
        // F166: the hands' grace 15 s here (a minute on a real board): the case waits it out.
        const { claim, state, readyAt } = await boardWith(t, { refused: false, lines: [answerWord], attempts: [refusedAttempt, launch], facts, env: { ...PASSES, WORKER_BOARD_HANDS_GONE_MS: '15000' } })
        const worker2 = async () => (await state()).chats.find(lane => lane.name === 'Worker 2')
        // Only Worker 1's hands claim (refused). Inside the grace another hand may be seconds away: not final yet (checked while the board's
        // grace surely runs: under 5 s after its start line, of its 15 s).
        assert.deepEqual((await claim('Worker 1')).filter(job => job.chat === 'Worker 2'), [])
        if (Date.now() - readyAt < 5000) assert.equal((await worker2()).wake.final, false, 'inside the start-up grace')
        let lane = null
        for (const end = Date.now() + 60_000; Date.now() < end;) {
          await claim('Worker 1')
          lane = await worker2()
          if (lane.wake.final === true) break
          await new Promise(done => setTimeout(done, 2000)) // real time on purpose: a poll gap between claims
        }
        assert.deepEqual([lane.wake.state, lane.wake.final], ['failed', true], JSON.stringify(lane.wake))
        assert.match(JSON.stringify(await state()), /could not wake Worker 2: the message did not go \([^)]*by Worker 1: the app no longer lets the board's code send to a chat\); the app did not start it/)
      })
    })

    describe("the other cases", { concurrency: 5 }, () => {
      test('while the app refuses the hands\' sends, no hand gets a message job; without the refusal it does', { timeout: 240_000 }, async t => {
        const refused = await boardWith(t, { refused: true, lines: [WAKE_WORD] })
        for (let at = 0; at < 3; at += 1) {
          assert.deepEqual((await refused.claim()).filter(job => job.id === WAKE_WORD.id), [], `claim ${at}`)
          await new Promise(done => setTimeout(done, 300))
        }
        const free = await boardWith(t, { refused: false, lines: [WAKE_WORD] })
        let jobs = []
        await until(async () => {
          jobs = (await free.claim()).filter(job => job.id === WAKE_WORD.id)
          return jobs.length > 0
        }, 'the hand gets the wake word')
        assert.equal(jobs[0].chat, 'Worker 2')
        // Without the refusal the board writes no word for a model: the hands carry the wakes.
        await new Promise(done => setTimeout(done, 3000)) // real time on purpose: the opener loop (the wake pass) comes at 10 s and then every 60 s on this board, no seam in this case: a pass wait would be slower
        assert.deepEqual((await free.words()).filter(one => one.command === 'wake-carry'), [])
      })


      test('the courier: wakes-due hands each word once with a fresh window; never a carrier\'s word, never a target that woke; wakes-sent closes it once', { timeout: 240_000 }, async t => {
        const word = { id: 'c0c0c0c0c0c0c001', at: NOW - MIN, to: 'the courier', command: 'wake-carry', about: 'Worker 2', forModel: true, spell: SPELL, session: 'local_w2', wakeText: 'The worker board holds words for you: run work next', text: 'Wake Worker 2 for the worker board', state: 'waiting' }
        const taken = { ...word, id: 'c0c0c0c0c0c0c002', to: 'Worker 1' }
        const attempt = id => ({ path: 'message', at: NOW - MIN, by: id === word.id ? 'the courier' : 'Worker 1', jobId: id, sentAt: null, runBefore: 1, verdict: null, verdictAt: null, why: null, step: null, carry: id === word.id ? 'courier' : 'model' })
        // F59 re-check b: the courier called when its word was made (data/wakes.json keeps its call): a word of a courier that no longer calls goes back.
        const { call, json, words, record } = await boardWith(t, { refused: true, lines: [word, taken, { id: taken.id, state: 'taken', takenAt: NOW - 30_000 }], attempts: [attempt(word.id)], facts: { courierAt: Date.now() - MIN } })
        // Only the board's key.
        assert.equal((await call('/api/bridge/wakes-due', {}, { 'X-Board-Key': 'no' })).status, 403)
        const due = { id: word.id, chat: 'Worker 2', session: 'local_w2', text: 'The worker board holds words for you: run work next' }
        const before = Date.now()
        assert.deepEqual((await json('/api/bridge/wakes-due', {})).wakes, [due], JSON.stringify((await words()).find(one => one.id === word.id)))
        assert.equal((await words()).find(one => one.id === word.id).takenBy, 'the courier')
        // Review 17: a second run before it said sent gets nothing (never sent twice).
        assert.deepEqual((await json('/api/bridge/wakes-due', {})).wakes, [])
        // Review 3, 11: its window from the take.
        await until(async () => ((await record()).wakes['Worker 2'].at(-1).attempts.find(one => one.jobId === word.id)?.heldAt ?? 0) >= before, 'the courier\'s window')
        assert.deepEqual((await json('/api/bridge/wakes-sent', { ids: [word.id, taken.id, 'nothing'] })), { closed: 1 })
        assert.deepEqual((await json('/api/bridge/wakes-sent', { ids: [word.id] })), { closed: 0 }, 'said twice: once')
        assert.equal((await words()).find(one => one.id === word.id).state, 'delivered')
        await until(async () => typeof (await record()).wakes['Worker 2'].at(-1).attempts.find(one => one.jobId === word.id)?.sentAt === 'number', 'the attempt sent')
      })

      test('review 12: a target that woke before the courier asked: its word is not listed', { timeout: 240_000 }, async t => {
        const word = { id: 'c0c0c0c0c0c0c003', at: NOW - MIN, to: 'the courier', command: 'wake-carry', about: 'Worker 2', forModel: true, spell: SPELL, session: 'local_w2', wakeText: 'x', text: 'Wake Worker 2', state: 'waiting' }
        const attempt = { path: 'message', at: NOW - MIN, by: 'the courier', jobId: word.id, sentAt: null, runBefore: 1, verdict: null, verdictAt: null, why: null, step: null, carry: 'courier' }
        const { json, words } = await boardWith(t, { refused: true, lines: [word], attempts: [attempt], facts: { courierAt: Date.now() - MIN } })
        // Worker 2 is back by itself (the person opened it): a report with a new run.
        await json('/api/bridge/report', { chat: 'Worker 2', session: 'w2-id', report: { state: 'idle', since: Date.now(), seq: 2, run: 2 } })
        assert.deepEqual((await json('/api/bridge/wakes-due', {})).wakes, [])
        assert.notEqual((await words()).find(one => one.id === word.id).state, 'taken')
      })

      test('A (landing 2, on in this copy), review 1, 2: a carrier whose report is busy takes no carry word; the attempt is not sent at a take, only once its turn on the word began', { timeout: 240_000 }, async t => {
        // B1304: a minute before THIS test: on a slow run the file's NOW is past the word's 10-minute window, and the board rightly drops it.
        const justNow = Date.now() - MIN
        const word = { id: 'c0c0c0c0c0c0c004', at: justNow, to: 'Main', command: 'wake-carry', about: 'Worker 2', forModel: true, spell: SPELL, session: 'local_w2', wakeText: 'x', text: 'Wake Worker 2 for the worker board: send_message with session_id "local_w2"', state: 'waiting' }
        const attempt = { path: 'message', at: justNow, by: 'Main', jobId: word.id, sentAt: null, runBefore: 1, verdict: null, verdictAt: null, why: null, step: null, carry: 'model' }
        // Hotfix (2026-11-27): a pass that runs while Main reports busy rightly drops the word ("Main can no longer carry it") and plans
        // it anew; on a slow start (cases side by side, inside the fence) such a pass fell between the busy report and the check. So the
        // case begins after the pass 10 s after the start, and a board where a pass still came in between is tried again, fresh (three).
        // The retry repeats only that spoiled premise (the designed drop, by its why), never the assertion: any other state fails at once.
        let board = null
        for (let tries = 1; ; tries += 1) {
          if (board !== null) await board.stopBoard()
          // F166: the first pass 2 s after the start (FIRST_ONLY; 10 s on a real board), the next still a minute on.
          board = await boardWith(t, { refused: true, lines: [word], attempts: [attempt], byModel: true, env: FIRST_ONLY })
          await new Promise(done => setTimeout(done, FIRST_MS + 5000))
          assert.deepEqual((await board.claim()).filter(job => job.id === word.id), [], 'no hand takes it')
          // Main busy on its own turn: its take does not get the word.
          await board.json('/api/bridge/report', { chat: 'Main', session: 'main-id', report: { state: 'busy', since: Date.now(), seq: 2, run: 1, word: null, turn: Date.now() - 1000 } })
          const busy = await board.json('/api/bridge/take', { chat: 'Main', session: 'main-id' })
          assert.deepEqual((busy.messages ?? []).filter(one => one.id === word.id), [])
          const now = (await board.words()).find(one => one.id === word.id)
          if (now.state === 'dropped' && /can no longer carry/.test(now.why ?? '') && tries < 3) continue
          assert.equal(now.state, 'waiting', JSON.stringify(now))
          break
        }
        const { json, words, record } = board
        // Main idle: its take types it; not sent yet.
        await json('/api/bridge/report', { chat: 'Main', session: 'main-id', report: { state: 'idle', since: Date.now(), seq: 3, run: 1 } })
        const idle = await json('/api/bridge/take', { chat: 'Main', session: 'main-id' })
        assert.deepEqual((idle.messages ?? []).filter(one => one.id === word.id).map(one => one.text), [word.text])
        await new Promise(done => setTimeout(done, 1500)) // real time on purpose: the opener loop comes at 2 s and then every 60 s here (FIRST_ONLY): a pass wait would be slower
        assert.equal((await record()).wakes['Worker 2'].at(-1).attempts.find(one => one.jobId === word.id).sentAt, null, 'not at the take')
        // Its turn on the word: sent.
        await json('/api/bridge/report', { chat: 'Main', session: 'main-id', report: { state: 'busy', since: Date.now(), seq: 4, run: 1, word: word.id, turn: Date.now() } })
        await until(async () => typeof (await record()).wakes['Worker 2'].at(-1).attempts.find(one => one.jobId === word.id)?.sentAt === 'number', 'sent at the carrier\'s turn')
      })

      test('A (landing 2, on in this copy), the real case on the board: Worker 2 asleep with an answer waiting, the hands\' sends refused: ONE carry word to a free chat, none twice', { timeout: 240_000 }, async t => {
        const answerWord = { id: 'answer000000001', at: NOW - MIN, to: 'Worker 2', ask: 'chat:Worker 2', step: null, title: null, version: null, verdict: null, text: 'Yes, go on.', state: 'waiting' }
        const { claim, words, json, checkNow } = await boardWith(t, { refused: true, lines: [answerWord], byModel: true })
        // B1568: the free chats run the whole case, as running chats do: they report again every 10 s (a carrier counts only with a report
        // of the last minute). And the page's Check runs a pass once their reports and Worker 2's are in: the pass 10 s after the start
        // came before them under load (Worker 2's lane unknown: no need), and the minute's found the carriers stale (no word, 2026-11-29).
        let seq = 1
        const heartbeat = setInterval(() => {
          seq += 1
          for (const [chat, session] of [['Main', 'main-id'], ['Worker 1', 'w1-id']]) void json('/api/bridge/report', { chat, session, report: { state: 'idle', since: NOW - 2 * MIN, seq, run: 1 } }).catch(() => {})
        }, 10_000)
        t.after(() => clearInterval(heartbeat))
        let carried = []
        const isCarried = async () => {
          carried = (await words()).filter(one => one.command === 'wake-carry')
          return carried.length > 0
        }
        for (const end = Date.now() + 150_000; Date.now() < end && !(await isCarried());) {
          await checkNow()
          for (const look = Date.now() + 10_000; Date.now() < look && !(await isCarried());) await new Promise(done => setTimeout(done, 250))
        }
        assert.ok(carried.length > 0, 'a carry word')
        assert.equal(carried.length, 1)
        assert.ok(['Main', 'Worker 1'].includes(carried[0].to), carried[0].to)
        assert.deepEqual([carried[0].about, carried[0].session, carried[0].forModel], ['Worker 2', 'local_w2', true])
        assert.deepEqual((await claim()).filter(job => job.chat === 'Worker 2'), [], 'no hand job beside it')
        await new Promise(done => setTimeout(done, 3000)) // real time on purpose: the opener loop (the wake pass) comes at 10 s and then every 60 s on this board, no seam in this case: a pass wait would be slower
        assert.equal((await words()).filter(one => one.command === 'wake-carry').length, 1, 'never a second word for the spell')
      })

      test('the same case without the refusal: no carry word, the next hand gets the message job', { timeout: 240_000 }, async t => {
        const answerWord = { id: 'answer000000001', at: NOW - MIN, to: 'Worker 2', ask: 'chat:Worker 2', step: null, title: null, version: null, verdict: null, text: 'Yes, go on.', state: 'waiting' }
        const { claim, words } = await boardWith(t, { refused: false, lines: [answerWord] })
        await new Promise(done => setTimeout(done, 4000)) // real time on purpose: the opener loop (the wake pass) comes at 10 s and then every 60 s on this board, no seam in this case: a pass wait would be slower
        assert.deepEqual((await words()).filter(one => one.command === 'wake-carry'), [])
        let jobs = []
        await until(async () => {
          jobs = (await claim()).filter(job => job.chat === 'Worker 2')
          return jobs.length > 0
        }, 'the hand\'s message job')
        assert.equal(jobs[0].to, 'local_w2')
      })

      test('review 16: a day after the refusal ONE probe goes to a hand, to a free chat other than itself, never a real wake; its send lifts the refusal', { timeout: 240_000 }, async t => {
        const answerWord = { id: 'answer000000002', at: NOW - MIN, to: 'Worker 2', ask: 'chat:Worker 2', step: null, title: null, version: null, verdict: null, text: 'Yes, go on.', state: 'waiting' }
        const { call, claim, record } = await boardWith(t, { refused: true, refusedAt: NOW - 25 * 60 * MIN, lines: [answerWord] })
        const jobs = await claim()
        const probes = jobs.filter(job => /^send-probe:/.test(job.id))
        assert.equal(probes.length, 1)
        assert.deepEqual([probes[0].chat, probes[0].to], ['Main', 'local_main'])
        assert.deepEqual(jobs.filter(job => job.chat === 'Worker 2'), [], 'the real wake is carried, never the probe')
        assert.deepEqual((await claim()).filter(job => /^send-probe:/.test(job.id)), [], 'once a day')
        const done = await call('/api/bridge/hands-done', { chat: 'Worker 1', session: 'w1-id', results: [{ id: probes[0].id, ok: true }] })
        assert.equal(done.status, 200, await done.text())
        // Lifted: the record says so (saved), and the hands may send again.
        await until(async () => typeof (await record()).sendsLiftedAt === 'number', 'the refusal lifted')
      })

      test('landing 1, the real case: Worker 2 asleep with an answer waiting, the hands\' sends refused, free chats but A off: no word until the courier calls; then ONE word for it, sent at its hand-off, credited when Worker 2 reports first', { timeout: 240_000 }, async t => {
        const answerWord = { id: 'answer000000003', at: NOW - MIN, to: 'Worker 2', ask: 'chat:Worker 2', step: null, title: null, version: null, verdict: null, text: 'Yes, go on.', state: 'waiting' }
        const { json, claim, words, record } = await boardWith(t, { refused: true, lines: [answerWord], env: PASSES })
        await new Promise(done => setTimeout(done, 4000)) // real time on purpose: the opener loop comes every 5 s here (PASSES), longer than this wait: a pass wait would be slower
        assert.deepEqual((await words()).filter(one => one.command === 'wake-carry'), [], 'no courier yet, no carrier: no word')
        assert.deepEqual((await claim()).filter(job => job.chat === 'Worker 2'), [], 'no hand job')
        // The first call may list the word already (a wake pass inside it, after it set the courier's time): what it and the next hand out.
        const handed = (await json('/api/bridge/wakes-due', {})).wakes.map(one => one.id)
        let carried = []
        await until(async () => {
          carried = (await words()).filter(one => one.command === 'wake-carry')
          return carried.length > 0
        }, 'the courier\'s word')
        assert.deepEqual([carried.length, carried[0].to], [1, 'the courier'])
        if (!handed.includes(carried[0].id)) handed.push(...(await json('/api/bridge/wakes-due', {})).wakes.map(one => one.id))
        assert.deepEqual(handed, [carried[0].id], 'handed to the courier once')
        await until(async () => typeof (await record()).wakes['Worker 2']?.at(-1).attempts.find(one => one.jobId === carried[0].id)?.sentAt === 'number', 'sent at the hand-off')
        // Worker 2 is woken by the courier's message and reports before the courier's wakes-sent: credited, never "woke by itself".
        await json('/api/bridge/report', { chat: 'Worker 2', session: 'w2-id', report: { state: 'busy', since: Date.now(), seq: 2, run: 2 } })
        await until(async () => (await record()).wakes['Worker 2'].at(-1).attempts.find(one => one.jobId === carried[0].id)?.verdict === 'woke', 'woke')
        const attempt = (await record()).wakes['Worker 2'].at(-1).attempts.find(one => one.jobId === carried[0].id)
        assert.deepEqual([attempt.carry, attempt.self], ['courier', undefined])
      })

      test('verifier 7, 11: a refusal known only from the record\'s old attempts becomes the record\'s own fact', { timeout: 240_000 }, async t => {
        const { record } = await boardWith(t, { refused: true })
        await until(async () => typeof (await record()).sendsRefusedSince === 'number', 'the fact saved')
        assert.equal((await record()).sendsRefusedSince, NOW - 30 * MIN)
      })

      test('F17 check 1: a start word\'s courier word handed out and never said sent holds no wake of Worker 2 off: its answer still gets the courier\'s word', { timeout: 240_000 }, async t => {
        const start = { ...WAKE_WORD, id: 'startword000001', command: 'start' }
        // The start word's carry, handed to the courier a minute ago and never said sent.
        const held = { id: 'c0c0c0c0c0c0c0f1', at: NOW - 2 * MIN, to: 'the courier', command: 'wake-carry', about: 'Worker 2', forModel: true, spell: null, session: 'local_w2', wakeText: 'x', text: 'Wake Worker 2', state: 'waiting', of: start.id }
        const answerWord = { id: 'answer000000004', at: NOW - MIN, to: 'Worker 2', ask: 'chat:Worker 2', step: null, title: null, version: null, verdict: null, text: 'Yes, go on.', state: 'waiting' }
        const { json, words } = await boardWith(t, { refused: true, lines: [start, held, { id: held.id, state: 'taken', takenBy: 'the courier', takenAt: Date.now() - MIN }, answerWord], env: PASSES })
        // The courier calls: from now the board counts on it.
        await json('/api/bridge/wakes-due', {})
        let carried = []
        await until(async () => {
          carried = (await words()).filter(one => one.command === 'wake-carry' && one.about === 'Worker 2' && typeof one.of !== 'string')
          return carried.length > 0
        }, 'the wake need\'s own courier word beside the start word\'s')
        assert.equal(carried.length, 1)
      })

      test('chat 1\'s re-check 1: Resume all just began and Main runs: no courier word for the asleep holder (Main\'s list sends its line)', { timeout: 240_000 }, async t => {
        const pause = { state: 'resuming', since: Date.now() - 20_000, pausedSince: NOW - 60 * MIN, by: 'person' }
        const { json, words } = await boardWith(t, { refused: true, pause, files: HELD, env: PASSES })
        // The board's state has read Main's report (it runs) before the courier calls.
        await new Promise(done => setTimeout(done, 3000)) // real time on purpose: the board has read Main's report: a state read, no loop pass
        await json('/api/bridge/wakes-due', {})
        // Past the next two wake passes (F166: about 2, 7 and 12 s after the start here, PASSES; ten seconds on, then once a minute on a
        // real board, where the case waited past the one at ten seconds).
        await new Promise(done => setTimeout(done, 2 * PASS_MS))
        assert.deepEqual((await words()).filter(one => one.command === 'wake-carry' && one.about === 'Worker 2'), [])
      })

      test('B1271 (X203) on the board: after a lift, the hand the app refused gets no message job; the next hand that may send takes the message at once', { timeout: 240_000 }, async t => {
        const answerWord = { id: 'answer000000003', at: NOW - MIN, to: 'Worker 2', ask: 'chat:Worker 2', step: null, title: null, version: null, verdict: null, text: 'Yes, go on.', state: 'waiting' }
        // 20:16 the probe lifted it; 20:20 a hand's send went; 20:29 Worker 1's hands refused on Worker 2's wake (its message try not spent).
        const refusedAttempt = { path: 'message', at: NOW - 5 * MIN, by: 'Worker 1', jobId: `wake:${SPELL}:Worker 2`, sentAt: null, runBefore: 1, verdict: 'failed', verdictAt: NOW - 5 * MIN, why: REFUSAL, step: null }
        const facts = { sendsLiftedAt: NOW - 20 * MIN, probeAt: NOW - 20 * MIN, handSentAt: NOW - 15 * MIN, refusedHands: { 'Worker 1': NOW - 5 * MIN } }
        const { claim, words, record } = await boardWith(t, { refused: false, lines: [answerWord], attempts: [refusedAttempt], facts })
        for (let at = 0; at < 3; at += 1) {
          assert.deepEqual((await claim('Worker 1')).filter(job => job.chat === 'Worker 2'), [], `the refused hand, claim ${at}`)
          await new Promise(done => setTimeout(done, 300))
        }
        let jobs = []
        await until(async () => {
          jobs = (await claim('Main')).filter(job => job.chat === 'Worker 2')
          return jobs.length > 0
        }, 'Main\'s hands take the message')
        assert.equal(jobs[0].to, 'local_w2')
        // The record is written a second after a change.
        await until(async () => (await record()).wakes['Worker 2'].at(-1).attempts.length === 2, 'Main\'s attempt saved')
        const kept = await record()
        assert.equal(kept.sendsRefusedSince ?? null, null, 'not the board\'s refusal')
        assert.deepEqual(kept.refusedHands, { 'Worker 1': NOW - 5 * MIN })
        assert.deepEqual(kept.wakes['Worker 2'].at(-1).attempts.map(one => [one.by, one.verdict]), [['Worker 1', 'failed'], ['Main', null]], 'no launch: the message again, by another hand')
        assert.deepEqual((await words()).filter(one => one.command === 'wake-carry'), [], 'a hand may send: no carry word')
      })

      // B1304 (fix of B1279's check, point 1): the carry pass's live branch while the hands MAY send (no refusal): a hand's send that went
      // and brought no report is followed at once by ONE carry word, before the launch (X205: 22:15 Main's hands sent, nothing started).
      // As live, its verdict is newer than the runs this board hears at its start (G1 would re-open a spent spell: this board cannot launch).
      // Made per test, from the clock at that test: on a slow run the file's NOW is too old for the answer's and the verdict's windows.
      const SILENT_WHY = 'no report within 2 minutes of the message'
      const silentSend = (at = Date.now() + 30 * MIN) => ({ path: 'message', at: at - 10 * MIN, by: 'Main', jobId: `wake:${SPELL}:Worker 2`, sentAt: at - 10 * MIN, runBefore: 1, verdict: 'failed', verdictAt: at - 8 * MIN, why: SILENT_WHY, step: null })

      test('B1304 (X205) on the board: the hands may send, a hand\'s send to Worker 2 went and brought no report: ONE carry word to a free chat\'s model, kept in the record, never a second', { timeout: 240_000 }, async t => {
        const answerWord = { id: 'answer000000005', at: Date.now() - MIN, to: 'Worker 2', ask: 'chat:Worker 2', step: null, title: null, version: null, verdict: null, text: 'Yes, go on.', state: 'waiting' }
        const { claim, words, record, state, launches } = await boardWith(t, { refused: false, lines: [answerWord], attempts: [silentSend()], byModel: true, launchable: true, env: PASSES })
        // The board may launch Worker 2 here (its lane's ways): the carry word still goes first.
        await until(async () => (await state()).chats.find(lane => lane.name === 'Worker 2')?.wake?.need === true, "Worker 2's wake needed")
        let carried = []
        await until(async () => {
          carried = (await words()).filter(one => one.command === 'wake-carry' && one.about === 'Worker 2')
          return carried.length > 0
        }, 'a carry word after the silent hand send')
        assert.equal(carried.length, 1)
        assert.ok(['Main', 'Worker 1'].includes(carried[0].to), carried[0].to)
        assert.deepEqual([carried[0].session, carried[0].forModel, carried[0].of ?? null], ['local_w2', true, null])
        await until(async () => (await record()).wakes['Worker 2'].at(-1).attempts.length === 2, 'the carry attempt saved')
        const attempts = (await record()).wakes['Worker 2'].at(-1).attempts
        assert.deepEqual(attempts.map(one => [one.path, one.by, one.verdict, one.carry ?? null]), [['message', 'Main', 'failed', null], ['message', carried[0].to, null, 'model']], 'the hand\'s try kept with its why, then the carry: no launch between')
        assert.equal(attempts[0].why, SILENT_WHY)
        assert.deepEqual((await claim()).filter(job => job.chat === 'Worker 2'), [], 'no hand job beside it')
        await new Promise(done => setTimeout(done, 3000)) // real time on purpose: the opener loop comes every 5 s here (PASSES), longer than this wait: a pass wait would be slower
        assert.equal((await words()).filter(one => one.command === 'wake-carry' && one.about === 'Worker 2').length, 1, 'never a second word for the spell')
        assert.deepEqual(await launches(), [], 'no launch while the carry word is on its way')
      })

      test('B1304: the same silent hand send with no free carrier: the courier\'s word once it calls', { timeout: 240_000 }, async t => {
        const answerWord = { id: 'answer000000006', at: Date.now() - MIN, to: 'Worker 2', ask: 'chat:Worker 2', step: null, title: null, version: null, verdict: null, text: 'Yes, go on.', state: 'waiting' }
        const { json, words } = await boardWith(t, { refused: false, lines: [answerWord], attempts: [silentSend()], env: PASSES })
        await json('/api/bridge/wakes-due', {})
        let carried = []
        await until(async () => {
          carried = (await words()).filter(one => one.command === 'wake-carry' && one.about === 'Worker 2')
          return carried.length > 0
        }, 'the courier\'s word after the silent hand send')
        assert.deepEqual([carried.length, carried[0].to], [1, 'the courier'])
      })

      test('F38 (B1300, chat 1 review 2): the running board moves a kept spell the lane reads again (A, B, then A) to the newest place, its tries with it', { timeout: 240_000 }, async t => {
        // A wakes.json from before F38: Worker 2's own spell, then a later spell the board once took (a board start) after it.
        const entry = (spell, attempts) => ({ spell, attempts, turnEndedAt: null, told: { failed: false, nobody: false } })
        const tried = { path: 'message', at: SPELL + MIN, by: 'Worker 1', jobId: 'wake:own:Worker 2', sentAt: SPELL + MIN, runBefore: 1, verdict: 'failed', verdictAt: SPELL + 3 * MIN, why: 'no report within 2 minutes of the message', step: null }
        const later = NOW - 10 * MIN
        const { record } = await boardWith(t, { refused: false, facts: { wakes: { 'Worker 2': [entry(SPELL, [tried]), entry(later, [])] } }, env: PASSES })
        let kept = []
        for (const end = Date.now() + 150_000; Date.now() < end;) {
          kept = (await record()).wakes['Worker 2'] ?? []
          if (kept.at(-1)?.spell === SPELL) break
          await new Promise(done => setTimeout(done, 500))
        }
        assert.deepEqual(kept.map(one => one.spell), [later, SPELL], 'the lane reads its own spell: that entry is the newest')
        assert.equal(kept.at(-1).attempts[0].jobId, 'wake:own:Worker 2', 'its tries moved with it')
      })
    })
  })
})
