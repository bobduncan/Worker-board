// B753 (the person, 2026-10-28: "i want to slowly phase out the main ... replace more with code"): the board's hands in
// code. A running chat's Workers mod claims the start, wake and resume jobs and sends each with the app's own tool; a word
// it cannot send goes back to waiting for the main chat. Made-up names only.

import assert from 'node:assert/strict'
import test from 'node:test'

import { HAND_LINE, HANDS_FIRST_MS, handJobs, handResults, isForHandsYet, isHandWord, isWaitingSpawn, nextSpawn, nextWorker, notFoundIds, usableTasks, aboveLimitWhy, rememberNotFound, notFoundOf, nextWorkerTitle, setOf, startTaskIds, workerNames, workerTaskIds } from '../src/hands.mjs'
import { memoryStore } from '../src/store.mjs'
import { POST_ROUTES } from '../server.mjs'

const MIN = 60_000
const keep = { messageMs: 60 * MIN, answerMs: 24 * 60 * MIN }
const LANES = [
  { name: 'Main', isMain: true, appSession: 'local_main' },
  { name: 'Worker 1', appSession: 'local_w1' },
  { name: 'Worker 2', appSession: null },
  { name: 'Advisor', appSession: 'local_adv' },
]
const word = (id, command, about, to = 'Main') => ({ id, at: 0, to, ask: null, command, about, text: `${command} "${about}"`, state: 'waiting' })

test('a hand\'s words are the board\'s start and wake words, whoever they are addressed to', () => {
  assert.equal(isHandWord(word('a', 'start', 'Worker 1')), true)
  assert.equal(isHandWord(word('b', 'wake', 'Worker 1', 'Advisor')), true)
  for (const command of ['resume', 'work', 'evaluate', null]) assert.equal(isHandWord(word('c', command, 'Worker 1')), false, String(command))
})

test('the jobs: one per word with the target\'s app id and the one line; a chat with no app id, or the caller itself, goes back to the main chat', () => {
  const taken = [word('a', 'start', 'Worker 1'), word('b', 'wake', 'Worker 2'), word('c', 'start', 'Advisor'), word('d', 'wake', 'Nobody')]
  const { jobs, back } = handJobs({ caller: 'Advisor', taken, lanes: LANES, now: 0 })
  assert.deepEqual(jobs, [{ id: 'a', to: 'local_w1', chat: 'Worker 1', text: HAND_LINE }])
  assert.deepEqual(back, ['b', 'c', 'd'])
})

// Signals change 4 (2026-11-02): the resume lines and the asleep resume words are the wake procedure's now (src/wake.mjs,
// test/wakeNeeds.test.mjs and the server's hands route below): handJobs makes only the jobs of the words a hand took.
test('handJobs makes no resume or asleep line of its own any more', () => {
  const lanes = [...LANES, { name: 'Worker 3', appSession: 'local_w3', asleep: true, state: 'interrupted', asleepSince: 5, storeSteps: [{ id: 'B30', state: 'in progress' }] }]
  assert.deepEqual(handJobs({ caller: 'Main', lanes, resumeList: [{ chat: 'Worker 1', session: 'local_w1', step: 'B12', hasStarted: false }], now: 10 * MIN }).jobs, [])
})

test('what a hand reports is read safely: sent and failed by id, each why kept short', () => {
  const read = handResults({ results: [{ id: 'a', ok: true }, { id: 'b', ok: false, why: 'x'.repeat(500) }, { id: 7, ok: true }, null, { id: 'c' }] })
  assert.deepEqual(read.sent, ['a'])
  assert.deepEqual(read.failed, ['b', 'c'])
  assert.equal(read.why.b.length, 300)
  assert.deepEqual(handResults(null), { sent: [], failed: [], back: [], doubt: [], why: {}, texts: {} })
})

test('the outbox: a hand takes each start and wake word once, whoever it is for; one put back waits again; a settle per addressee closes them', async () => {
  const store = memoryStore()
  await store.say(word('a', 'start', 'Worker 1'))
  await store.say(word('b', 'wake', 'Worker 2', 'Advisor'))
  await store.say({ ...word('c', null, 'Worker 1'), command: undefined })
  // Two hands at once: each word goes to one of them only.
  const [first, second] = await Promise.all([store.takeHands('Advisor', MIN, keep, isHandWord), store.takeHands('Supervisor', MIN, keep, isHandWord)])
  assert.deepEqual([first.map(one => one.id), second.map(one => one.id)], [['a', 'b'], []])
  assert.equal(store.outbox().find(one => one.id === 'a').takenBy, 'Advisor')
  // The main chat's own take no longer gets them; the plain word still waits for it.
  assert.deepEqual((await store.take('Main', 2 * MIN, keep)).map(one => one.id), ['c'])
  assert.equal(await store.back(['b']), 1)
  assert.equal(store.outbox().find(one => one.id === 'b').state, 'waiting')
  await store.settle('Main', { typed: ['a'] }, 3 * MIN)
  assert.equal(store.outbox().find(one => one.id === 'a').state, 'delivered')
})

// B755: a chat's model and effort set by code. Made-up chats; the model ids are the app's form, as the settings name them.
const setWord = (id, about, more) => ({ ...word(id, 'worker-effort', about), effort: 'high', model: 'claude-opus-5-5', ...more })

test('B755: a set word is a hand\'s only for a chat that can set, and only with values code may set: never Fable', () => {
  assert.equal(isHandWord(setWord('a', 'Worker 1')), false)
  assert.equal(isHandWord(setWord('a', 'Worker 1'), { canSet: true }), true)
  assert.deepEqual(setOf(setWord('a', 'Worker 1')), { model: 'claude-opus-5-5', effort: 'high' })
  assert.deepEqual(setOf(setWord('b', 'Worker 1', { model: null })), { model: null, effort: 'high' })
  assert.deepEqual(setOf({ ...word('c', 'partner-effort', 'Advisor'), mode: 'high' }), { model: 'claude-opus-5-5', effort: 'max' })
  assert.deepEqual(setOf({ ...word('d', 'partner-effort', 'Advisor'), mode: 'usual' }), { model: 'claude-opus-5-5', effort: 'xhigh' })
  for (const bad of [
    { ...word('e', 'partner-effort', 'Advisor'), mode: 'fable' },
    setWord('f', 'Worker 1', { model: 'claude-fable-5-1' }),
    setWord('g', 'Worker 1', { model: 'gpt-5' }),
    setWord('h', 'Worker 1', { effort: 'ultra' }),
    setWord('i', 'Worker 1', { model: 'claude-opus-5-5; rm -rf' }),
  ]) {
    assert.equal(setOf(bad), null, bad.id)
    assert.equal(isHandWord(bad, { canSet: true }), false, bad.id)
  }
})

test('B755: a set job carries the target\'s app id and the values, no line; the caller\'s own chat goes back to the main chat', () => {
  const taken = [setWord('a', 'Worker 1'), { ...word('b', 'partner-effort', 'Advisor'), mode: 'high' }, setWord('c', 'Worker 2')]
  const { jobs, back } = handJobs({ caller: 'Supervisor', taken, lanes: LANES, now: 0 })
  assert.deepEqual(jobs, [
    { id: 'a', to: 'local_w1', chat: 'Worker 1', set: { model: 'claude-opus-5-5', effort: 'high' } },
    { id: 'b', to: 'local_adv', chat: 'Advisor', set: { model: 'claude-opus-5-5', effort: 'max' } },
  ])
  assert.deepEqual(back, ['c'])
  assert.deepEqual(handJobs({ caller: 'Worker 1', taken: [setWord('a', 'Worker 1')], lanes: LANES, now: 0 }).back, ['a'])
})

test('B755: a chat\'s own take leaves a hand\'s word to the hands for a minute, then takes it; other words go at once', async () => {
  const store = memoryStore()
  await store.say({ ...setWord('a', 'Worker 1'), at: 0 })
  await store.say({ ...word('b', 'start', 'Worker 2'), at: 0 })
  await store.say({ ...word('c', 'refine', 'Worker 1'), at: 0 })
  const only = now => message => !isForHandsYet(message, now)
  assert.deepEqual((await store.take('Main', HANDS_FIRST_MS - 1, keep, only(HANDS_FIRST_MS - 1))).map(one => one.id), ['c'])
  // Signals change 4 (decision 1): the set word after its minute; the start word never (a wake is never a model turn).
  assert.deepEqual((await store.take('Main', HANDS_FIRST_MS, keep, only(HANDS_FIRST_MS))).map(one => one.id), ['a'])
  assert.deepEqual((await store.take('Main', 600 * MIN, keep, only(600 * MIN))).map(one => one.id), [])
})

test('H.6: isForHandsYet never ends for a start or wake word; set, restart, spawn and stop keep their windows', () => {
  for (const command of ['start', 'wake']) {
    assert.equal(isForHandsYet(word('a', command, 'Worker 1'), 0), true, command)
    assert.equal(isForHandsYet(word('a', command, 'Worker 1'), 10 * 24 * 60 * MIN), true, command)
  }
  assert.equal(isForHandsYet(setWord('s', 'Worker 1'), HANDS_FIRST_MS), false)
  assert.equal(isForHandsYet(spawnWord('n'), HANDS_FIRST_MS), false)
  assert.equal(isForHandsYet(restartWord('r', 'Worker 1'), HANDS_FIRST_MS, new Set(['Worker 1'])), false)
  assert.equal(isForHandsYet(restartWord('r', 'Worker 1'), HANDS_FIRST_MS - 1, new Set(['Worker 1'])), true)
})

// B766: a worker's restart for a new mod, and a new worker, by code. Made-up chats.
const restartWord = (id, about) => ({ ...word(id, 'mod-restart', about), version: '0.25.0' })
const spawnWord = id => ({ id, at: 0, to: 'Main', ask: null, command: 'spawn', count: 1, why: 'board', text: 'spawn workers', state: 'waiting' })
const STATE = { chats: [{ name: 'Main', isMain: true }, { name: 'Worker 1' }, { name: 'Worker 2' }, { name: 'Old', isLeftover: true }, { name: 'Advisor' }], advisor: { name: 'Advisor' }, supervisorChat: { name: 'Supervisor' } }

test('B766: the board\'s workers are its lanes that are no main chat, leftover, partner, helper or supervisor', () => {
  assert.deepEqual([...workerNames(STATE)], ['Worker 1', 'Worker 2'])
  assert.deepEqual([...workerNames(null)], [])
})

test('B766: a restart is a hand\'s only for a worker and a chat that may restart; a new worker only for one that may spawn', () => {
  const workers = workerNames(STATE)
  assert.equal(isHandWord(restartWord('a', 'Worker 1'), { canRestart: true, workers }), true)
  assert.equal(isHandWord(restartWord('a', 'Worker 1'), { workers }), false)
  // Never the main chat, the partner or the supervisor: on the work login a restarted chat starts an empty conversation.
  for (const chat of ['Main', 'Advisor', 'Supervisor', 'Nobody']) assert.equal(isHandWord(restartWord('b', chat), { canRestart: true, workers }), false, chat)
  assert.equal(isHandWord(spawnWord('c'), { canSpawn: true }), true)
  assert.equal(isHandWord(spawnWord('c'), { canRestart: true, canSet: true }), false)
  // The main chat's take leaves them to the hands for a minute, a restart only of a worker.
  assert.equal(isForHandsYet(restartWord('a', 'Worker 1'), 0, workers), true)
  assert.equal(isForHandsYet(restartWord('a', 'Main'), 0, workers), false)
  assert.equal(isForHandsYet(spawnWord('c'), HANDS_FIRST_MS - 1), true)
  assert.equal(isForHandsYet(spawnWord('c'), HANDS_FIRST_MS), false)
})

// T12 (the person, 2026-10-28: every worker its own routine): the ids of a worker's own stored routine, tried before the shared task's.
const OWN_3 = ['my-project-worker-3', 'my-project-worker-3-2']
const SHARED = ['my-project-start-worker-2', 'my-project-start-worker']

test('T12: a worker\'s own routine ids: the plain id and "-2" for a second login; none without a folder; a path means its last folder', () => {
  assert.deepEqual(workerTaskIds('D:\\Work\\garden-project', 3), ['garden-project-worker-3', 'garden-project-worker-3-2'])
  assert.deepEqual(workerTaskIds('My project', 12), ['my-project-worker-12', 'my-project-worker-12-2'])
  assert.deepEqual(workerTaskIds('D:\\Work\\My Project\\', 1), ['my-project-worker-1', 'my-project-worker-1-2'])
  assert.deepEqual(workerTaskIds('', 3), [])
  assert.deepEqual(workerTaskIds(undefined, 3), [])
  // The shared task keeps its ids, and its base is the same one.
  assert.deepEqual(startTaskIds('D:\\Work\\garden-project'), ['garden-project-start-worker-2', 'garden-project-start-worker'])
})

test('T12: the next worker is the lowest free number, its title and its number; the title alone as before', () => {
  assert.deepEqual(nextWorker(['Main', 'Worker 1', 'Worker 2', 'Worker 4'], 'Studio · '), { title: 'Studio · Worker 3', n: 3 })
  assert.deepEqual(nextWorker(['Studio · Main', 'Studio · Worker 1', 'Studio · Worker 3'], 'Studio · '), { title: 'Studio · Worker 2', n: 2 })
  assert.deepEqual(nextWorker([]), { title: 'Worker 1', n: 1 })
  assert.equal(nextWorkerTitle(['Worker 1', 'Worker 2', 'Worker 4'], ''), 'Worker 3')
})

test('T12: a new worker\'s task ids: its own routine first, then the shared task\'s as the fallback, for the lowest free number', () => {
  // Workers 1, 2 and 4 are on the board: the new one is Worker 3, its own routine's ids come before the shared ones.
  assert.deepEqual(nextSpawn(['Main', 'Studio · Worker 1', 'Studio · Worker 2', 'Studio · Worker 4'], 'Studio · ', 'my-project'), { title: 'Studio · Worker 3', tasks: [...OWN_3, ...SHARED], why: null })
  assert.deepEqual(nextSpawn([], '', 'my-project').tasks, ['my-project-worker-1', 'my-project-worker-1-2', ...SHARED])
  // No folder: no task to try at all.
  assert.deepEqual(nextSpawn([], '', '').tasks, [])
})

test("B1586 (X2): a new worker's task ids are only those stored; none stored for it: no ids, the why, and no job", () => {
  // The real case, 2026-11-28 11:50: maxWorkers 10, routines stored for Workers 1-5 only (the "-2" ids), no shared task,
  // Workers 1-5 on the board: Worker 6 has no id to try, so no job and the why the server closes its word with.
  const folder = 'my-game-project'
  const stored = [1, 2, 3, 4, 5].map(n => `${folder}-worker-${n}-2`)
  const names = ['Game - Main', ...[1, 2, 3, 4, 5].map(n => `Game - Worker ${n}`)]
  const spawn = nextSpawn(names, 'Game - ', folder, stored)
  assert.deepEqual(spawn, { title: 'Game - Worker 6', tasks: [], why: "Worker 6 has no routine of its own yet: the setup check's line makes it" })
  const { jobs, back } = handJobs({ caller: 'Game - Worker 3', taken: [spawnWord('s')], lanes: LANES, now: 0, spawn })
  assert.deepEqual([jobs, back], [[], ['s']])
  // Worker 6's own routine stored: it alone; only the shared task stored: it alone.
  assert.deepEqual(nextSpawn(names, 'Game - ', folder, [...stored, `${folder}-worker-6-2`]).tasks, [`${folder}-worker-6-2`])
  assert.deepEqual(nextSpawn(names, 'Game - ', folder, [`${folder}-start-worker`]), { title: 'Game - Worker 6', tasks: [`${folder}-start-worker`], why: null })
  // A word of the Product owner's own routine is never a worker's spawn word to close.
  assert.equal(isWaitingSpawn({ command: 'spawn', state: 'waiting' }), true)
  assert.equal(isWaitingSpawn({ command: 'spawn', state: 'waiting', routine: { title: 'PO', tasks: ['x'] } }), false)
  assert.equal(isWaitingSpawn({ command: 'spawn', state: 'taken' }), false)
})

test('B1586 (chat 1 review 1): the real folder: both shared tasks on disk but not on this login; a not-found from the hand is remembered', () => {
  // 2026-11-28 11:50 on this PC: SKILL.md folders for start-worker (10-14), start-worker-2 (10-28) and worker-1..5-2; the login's
  // task list has only the worker routines. The first spawn of Worker 6 is sent the two shared ids and fails "not found".
  const folder = 'my-game-project'
  const shared = [`${folder}-start-worker-2`, `${folder}-start-worker`]
  const stored = [...shared, ...[1, 2, 3, 4, 5].map(n => `${folder}-worker-${n}-2`)]
  const times = Object.fromEntries(stored.map((id, at) => [id, 1000 + at]))
  const names = ['Game - Main', ...[1, 2, 3, 4, 5].map(n => `Game - Worker ${n}`)]
  const first = nextSpawn(names, 'Game - ', folder, usableTasks(stored, times, {}))
  assert.deepEqual(first.tasks, shared)
  // The mod 0.37.1 why, and an older mod's (the app's words for its last try only): the ids read back.
  assert.deepEqual(notFoundIds('not found: my-game-project-{start-worker-2, start-worker}', first.tasks), shared)
  assert.deepEqual(notFoundIds('Scheduled task "my-game-project-start-worker" not found', first.tasks), [shared[1]])
  assert.deepEqual(notFoundIds('the app refused it', first.tasks), [])
  // Chat 1's re-review 1: any other "not found" (a session, a lowercase paraphrase) is no proof the task is missing.
  assert.deepEqual(notFoundIds('Session local_x not found', first.tasks), [])
  assert.deepEqual(notFoundIds('task my-game-project-start-worker not found', first.tasks), [])
  // Chat 1's re-review 1: per account: what personal found missing is still sent on work, where it exists.
  const all = rememberNotFound({}, 'personal', shared, times)
  assert.deepEqual(all, { personal: Object.fromEntries(shared.map(id => [id, times[id]])) })
  assert.deepEqual(usableTasks(stored, times, all.work ?? {}).filter(id => shared.includes(id)), shared)
  assert.deepEqual(usableTasks(stored, times, all.personal).filter(id => shared.includes(id)), [])
  assert.deepEqual(rememberNotFound(all, 'work', [`${folder}-worker-6`], times), { ...all, work: {} })
  // The file read back: per account, times only; a flat old map or no JSON gives nothing.
  assert.deepEqual(notFoundOf(JSON.stringify({ ...all, bad: [1], odd: { x: 'y', z: 3 } })), { ...all, odd: { z: 3 } })
  assert.deepEqual([notFoundOf(''), notFoundOf('[1]'), notFoundOf(JSON.stringify({ a: 1 }))], [{}, {}, {}])
  // Chat 1's re-review 2: above the board's limit the why says the limit, as the setup check makes no line for it.
  assert.match(aboveLimitWhy(11, 10), /^Worker 11 is above the board's limit of 10 workers/)
  // Remembered with their times: the next press has no id, so the word is closed with the why.
  const notFound = Object.fromEntries(shared.map(id => [id, times[id]]))
  const next = nextSpawn(names, 'Game - ', folder, usableTasks(stored, times, notFound))
  assert.deepEqual([next.tasks, next.why], [[], "Worker 6 has no routine of its own yet: the setup check's line makes it"])
  // The shared task made again on this login (its file changed): tried again.
  assert.deepEqual(usableTasks(stored, { ...times, [shared[1]]: 9999 }, notFound).filter(id => shared.includes(id)), [shared[1]])
})

test('B1586: the server sends a spawn only with the stored ids and closes the word it cannot start, its why on the setup check', async () => {
  const { readFile } = await import('node:fs/promises')
  const server = await readFile(new URL('../server.mjs', import.meta.url), 'utf8')
  assert.match(server, /nextSpawn\(names, prefix, routineFolderOf\(config\), usableTasks\(read\.tasks, read\.times, await notFoundNow\(\)\)\)/)
  assert.match(server, /notFoundIds\(why\[id\], sentAs\.tasks\)/)
  // Chat 1's re-review: kept per account (the board's at hand-out), the times read up to the worker number sent.
  assert.match(server, /spawnTasks\.set\(job\.id, \{ tasks: job\.spawn\.tasks, n: nextWorker\(names, prefix\)\.n, login: loginNow\(\) \}\)/)
  assert.match(server, /codeReadNow\(true, sentAs\.n\)/)
  assert.match(server, /notFoundTasks = rememberNotFound\(notFoundTasks, sentAs\.login, missing, times\)/)
  assert.match(server, /account\?\.now\(\)\?\.board/)
  // Chat 1's third check: the first load is single-flight.
  assert.match(server, /notFoundLoading \?\?= \(async \(\) => \{/)
  assert.match(server, /await notFoundLoading\n/)
  assert.match(server, /store\.close\(message\.id, 'dropped', spawn\.why, clock\(\)\)/)
  assert.match(server, /spawnFail = \{ at: clock\(\), why: spawn\.why, tasks: \[\] \}/)
})

test('B766: the jobs: a restart names the board\'s chats to reopen; one new worker per claim, the next free title and the task ids', () => {
  const spawn = nextSpawn(['Main', 'Worker 1', 'Worker 2', 'Worker 4'], 'Studio · ', 'my-project')
  assert.deepEqual(spawn, { title: 'Studio · Worker 3', tasks: [...OWN_3, ...SHARED], why: null })
  const taken = [restartWord('a', 'Worker 1'), spawnWord('b'), spawnWord('c')]
  const { jobs, back } = handJobs({ caller: 'Supervisor', taken, lanes: LANES, now: 0, spawn })
  assert.deepEqual(jobs, [
    { id: 'a', to: 'local_w1', chat: 'Worker 1', restart: { keep: ['local_main', 'local_w1', 'local_adv'] } },
    { id: 'b', chat: 'Studio · Worker 3', spawn: { title: 'Studio · Worker 3', tasks: [...OWN_3, ...SHARED] } },
  ])
  assert.deepEqual(back, ['c'])
  // A board that gives no spawn (no project, or the chat may not) puts the word back for the main chat.
  assert.deepEqual(handJobs({ caller: 'Supervisor', taken: [spawnWord('d')], lanes: LANES, now: 0 }).back, ['d'])
  // A chat never restarts itself.
  assert.deepEqual(handJobs({ caller: 'Worker 1', taken: [restartWord('e', 'Worker 1')], lanes: LANES, now: 0 }).back, ['e'])
  assert.deepEqual(startTaskIds(''), [])
})

test('B766: the server gives the restart and spawn words only by what the claiming chat may do', async () => {
  const { readFile } = await import('node:fs/promises')
  const server = await readFile(new URL('../server.mjs', import.meta.url), 'utf8')
  // B1160 part 2: while the app refuses the board's set calls no hand claims a set job but the probe.
  // F63 (chat 1's review of 40da0260, 2): and no side word the state closes (`sideCloses`).
  assert.match(server, /isHandWord\(message, \{ canSend, canSet: can\.has\('set'\) && \(!setsRefusedNow \|\| message\?\.probe === true\), canRestart: can\.has\('restart'\), canSpawn: can\.has\('spawn'\), workers, isFull: state\.limitFull === true, sideCloses: state\.sideWordsClose \}\)/)
  // T5.2 P2: the routine's folder name is the chats' home's (routineFolderOf: the project's when chatHome is empty).
  assert.match(server, /nextSpawn\(names, prefix, routineFolderOf\(config\), /)
  assert.match(server, /!isForHandsYet\(message, now, workers\)/)
})

// B768: a lookup of the plan's limits by code when the board's newest reading is old.
test('B768: a lookup is due when the newest reading is ten minutes old, not again within two minutes of the last', async () => {
  const { USAGE_AGAIN_MS, USAGE_EVERY_MS, usageDue } = await import('../src/hands.mjs')
  assert.equal(usageDue({ readings: [], now: 0 }), true)
  assert.equal(usageDue({ readings: [{ at: 0 }, { at: 5 * MIN }], now: 5 * MIN + USAGE_EVERY_MS - 1 }), false)
  assert.equal(usageDue({ readings: [{ at: 0 }], now: USAGE_EVERY_MS }), true)
  assert.equal(usageDue({ readings: [{ at: 0 }], givenAt: USAGE_EVERY_MS, now: USAGE_EVERY_MS + USAGE_AGAIN_MS - 1 }), false)
  // The job goes to the claiming chat, after its other jobs; its answer comes back with the result, cut at 20000.
  const { jobs } = handJobs({ caller: 'Worker 1', taken: [], lanes: LANES, now: 7, usage: true })
  assert.deepEqual(jobs, [{ id: 'usage:7', chat: 'Worker 1', usage: true }])
  const read = handResults({ results: [{ id: 'usage:7', ok: true, text: 'x'.repeat(30_000) }, { id: 'a', ok: true, text: 'not kept' }] })
  assert.deepEqual([Object.keys(read.texts), read.texts['usage:7'].length], [['usage:7'], 20_000])
})

// B769: the person's Stop task and Remove worker, by code.
test('B769: a stop is settled once its worker\'s turn ended after it, or its chat is off; a remove then becomes a job', async () => {
  const { STOP_HANDS_MS, isTaskStopWord, stopStep, stopTaskOf } = await import('../src/hands.mjs')
  const stop = { id: 's', at: 100, to: 'Main', command: 'stop', about: 'Worker 1', byCode: true, text: 'stop task\nName: Worker 1\nTask: B12 "Lava"\nWhy: stopped with the button', state: 'waiting' }
  const remove = { ...stop, id: 'r', command: 'remove', text: 'remove worker' }
  assert.equal(isTaskStopWord(stop), true)
  assert.equal(isTaskStopWord({ ...stop, byCode: undefined }), false)
  assert.equal(stopTaskOf(stop), 'B12 "Lava"')
  const working = { name: 'Worker 1', isRunning: true, report: { state: 'busy', since: 200 } }
  const ended = { name: 'Worker 1', isRunning: true, report: { state: 'idle', since: 200 } }
  const before = { name: 'Worker 1', isRunning: true, report: { state: 'idle', since: 50 } }
  // B1071 (review): a stop is over only once its worker was told (toldAt) and its turn ended after that, or its chat went off.
  const told = { ...stop, toldAt: 150 }
  assert.deepEqual([stopStep(told, working), stopStep(told, ended), stopStep(told, before)], ['wait', 'settle', 'wait'])
  assert.deepEqual([stopStep(stop, ended), stopStep(stop, { name: 'Worker 1', isRunning: false })], ['wait', 'wait'], 'never told: it waits')
  assert.equal(stopStep({ ...stop, toldAt: 250 }, ended), 'wait', 'a turn that ended before it was told')
  assert.equal(stopStep(told, { name: 'Worker 1', isRunning: false }), 'settle')
  // B1619: a remove needs the worker at rest now (a fresh idle report, no background work) since the word.
  const resting = { ...ended, report: { ...ended.report, background: false, at: 290 } }
  assert.deepEqual([stopStep(remove, resting, 300), stopStep(remove, { name: 'Worker 1', isRunning: false }, 300)], ['remove', 'remove'])
  assert.equal(stopStep(remove, { ...resting, report: { ...resting.report, background: true } }, 300), 'wait', 'background work')
  // A worker the board no longer shows: nothing more to do.
  assert.deepEqual([stopStep(stop, undefined), stopStep(remove, undefined)], ['settle', 'settle'])
  // The main chat's own take leaves it to code for a while, then takes it after all.
  assert.equal(isForHandsYet(stop, 100 + STOP_HANDS_MS - 1), true)
  assert.equal(isForHandsYet(stop, 100 + STOP_HANDS_MS), false)
})

test('B769: the server marks stop and remove for code, names the stop in the worker\'s take and gives the remove job', async () => {
  const { readFile } = await import('node:fs/promises')
  const server = await readFile(new URL('../server.mjs', import.meta.url), 'utf8')
  assert.match(server, /if \(isNew \|\| isOff\) message = \{ \.\.\.message, byCode: true \}/)
  assert.match(server, /\{ stop: \{ id: stopping\.id, kind: stopping\.command, task: stopTaskOf\(stopping\) \} \}/)
  assert.match(server, /else if \(step === 'remove' && can\.has\('restart'\)\) removing\.push\(message\.id\)/)
  assert.match(server, /chat: message\.about, remove: true \}\)/)
})

test('the routes: a hand claims and reports through the bridge, behind the board\'s key and its lock', () => {
  assert.deepEqual(POST_ROUTES['/api/bridge/hands'], { kind: 'bridge', guard: 'lock' })
  assert.deepEqual(POST_ROUTES['/api/bridge/hands-done'], { kind: 'bridge', guard: 'lock' })
})

// T14 (the person, 2026-10-30: "B", fix A for X1 / X103): the app puts an Auto-mode chat's send by code to its classifier,
// which denies it, so the jobs sent with the send-message tool go only to a chat that may send.
test('T14: a chat may send when its mod says send, or runs a mod older than the first that says it', async () => {
  const { SEND_MOD, maySend } = await import('../src/hands.mjs')
  assert.equal(SEND_MOD, '0.26.5')
  assert.equal(maySend({ can: ['set', 'send'], mod: '0.26.5' }), true)
  assert.equal(maySend({ can: ['set'], mod: '0.26.5' }), false)
  assert.equal(maySend({ can: [], mod: '0.27.0' }), false)
  // An older mod never says it: it keeps today's share, so nothing stops before the chats run the new mod.
  assert.equal(maySend({ can: ['set'], mod: '0.26.4' }), true)
  assert.equal(maySend({ can: [], mod: null }), true)
  assert.equal(maySend({ can: [] }), true)
})

test('T14: the start and wake words, the resume lines and the asleep resume words only to a caller that may send', () => {
  const start = word('a', 'start', 'Worker 1')
  assert.equal(isHandWord(start, { canSend: false }), false)
  assert.equal(isHandWord(word('b', 'wake', 'Worker 1'), { canSend: false, canSet: true, canRestart: true, canSpawn: true }), false)
  assert.equal(isHandWord(start, { canSend: true }), true)
  // The other jobs stay as they are: a set word, a new worker.
  const set = { ...word('s', 'worker-effort', 'Worker 1'), effort: 'high', model: null }
  assert.equal(isHandWord(set, { canSend: false, canSet: true }), true)
  assert.equal(isHandWord({ id: 'n', at: 0, command: 'spawn' }, { canSend: false, canSpawn: true }), true)
  // The main chat's own take still leaves them to a hand for a minute.
  assert.equal(isForHandsYet(start, HANDS_FIRST_MS - 1), true)

  const all = { caller: 'Advisor', taken: [start, set], lanes: LANES, now: 10 * MIN }
  assert.deepEqual(handJobs({ ...all, canSend: true }).jobs.map(job => job.id), ['a', 's'])
  const without = handJobs({ ...all, canSend: false })
  assert.deepEqual(without.jobs, [{ id: 's', to: 'local_w1', chat: 'Worker 1', set: { model: null, effort: 'high' } }])
  // A start or wake word such a caller took anyway goes back to waiting.
  assert.deepEqual(without.back, ['a'])
})

test('T14: the server keeps the claim\'s mod and gives the send jobs by it', async () => {
  const { readFile } = await import('node:fs/promises')
  const server = await readFile(new URL('../server.mjs', import.meta.url), 'utf8')
  assert.match(server, /const claim = \{ can: \[\.\.\.can\]\.slice\(0, 10\), at: clock\(\), mod: typeof body\?\.mod === 'string' \? body\.mod : null, since: claimSince \}/)
  // F17: and no send job while the app refuses the hands' sends (src/wakeCarry.mjs `sendsRefusedOf`).
  // B1271 (X203): nor to a hand the app refused (its own mark).
  assert.match(server, /const mayCode = maySend\(claim\)\n(\s+\/\/.*\n)*\s+const canSend = mayCode && sendsRefusedOf\(wakes, store\.outbox\(\)\) === null && !handRefused\(wakes, checked\.chat\)/)
  // The Product owner (2026-10-31): and its jobs first, the wake job too.
  assert.match(server, /canSend, first: state\.productOwner\?\.name \?\? null \}\)/)
  assert.match(server, /return \{ ok: true, result: \{ jobs: ownerFirst\(jobs, state\.productOwner\?\.name \?\? null\) \} \}/)
})

// Signals change 4, H.6 (2026-11-02, J: at 10:31 B855's envelope waited for an asleep Worker 2): the hands route makes one
// wake job per need, claimed in the wake record in the same step as the job is made, never for the caller itself and
// never for a caller that may not send. The route's code is the subject: the claim and the push have no await between.
test('H.6: the hands route claims a wake job synchronously with the push; not for the caller, not for one that may not send', async () => {
  const { readFile } = await import('node:fs/promises')
  const server = await readFile(new URL('../server.mjs', import.meta.url), 'utf8')
  const route = server.slice(server.indexOf('// Signals change 4 (C.1): the wake jobs.'), server.indexOf('if (wakeClaimed) wakesChanged()'))
  assert.match(route, /if \(canSend && !isHolding\(state\.pause\)\) \{/)
  assert.match(route, /if \(need\.chat === checked\.chat \|\| !need\.paths\.includes\('message'\)/)
  const loop = route.slice(route.indexOf('for (const need of wakeNeeds('))
  assert.doesNotMatch(loop, /await /, 'no await between the claim and the push')
  assert.ok(loop.indexOf('claimWake(wakes') < loop.indexOf('jobs.push('), 'the claim first')
})

test('H.6: two callers in one tick make one job: the second finds the claim', async () => {
  const { claim, emptyWakes, nextPath, wakeJobId, wakeNeeds } = await import('../src/wake.mjs')
  const record = emptyWakes()
  const state = { chats: [{ name: 'Worker 2', isRunning: false, asleep: true, asleepSince: 7, state: 'free', appSession: 'local_w2', session: null, queue: [], onSequence: true }], chatPrefix: '' }
  const outbox = [{ id: 'e', at: 8, to: 'Worker 2', command: 'handover', kind: 'task', step: 'B855', clear: null, state: 'waiting' }]
  const made = []
  for (const caller of ['Advisor', 'Main']) {
    for (const need of wakeNeeds(state, outbox)) {
      if (need.chat === caller || nextPath(record, { chat: need.chat, spell: need.spell, senderClaims: true, paths: need.paths }) !== 'message') continue
      if (!claim(record, { chat: need.chat, spell: need.spell, path: 'message', by: caller, jobId: wakeJobId(need.spell, need.chat), now: 9, paths: need.paths })) continue
      made.push({ caller, id: wakeJobId(need.spell, need.chat), text: need.text })
    }
  }
  assert.deepEqual(made, [{ caller: 'Advisor', id: 'wake:7:Worker 2', text: 'take B855 in this turn: run work next' }])
})

// The review of 2026-11-02 (5): old wakeFor start words still waiting at the first start after change 4 are the case.
test('review (5): a start or wake word for a chat whose wake is on its way or done is closed, never sent beside it', async () => {
  const { readFile } = await import('node:fs/promises')
  const server = await readFile(new URL('../server.mjs', import.meta.url), 'utf8')
  const route = server.slice(server.indexOf('hands: counted(async body => {'), server.indexOf('handsDone: counted('))
  const close = route.indexOf("'the wake procedure wakes it'")
  assert.ok(close > 0 && close < route.indexOf('store.takeHands(checked.chat, clock(), keep, isHand)'), 'closed before any hand takes it')
  assert.match(route, /isWakeOnItsWay\(wakes, message\.about, spell\)/)
  // The close itself: a waiting start word goes to dropped with the reason, and no hand takes it after.
  const store = memoryStore()
  await store.say({ ...word('s1', 'start', 'Worker 1'), at: 0 })
  assert.equal(await store.close('s1', 'dropped', 'the wake procedure wakes it', 1), true)
  assert.deepEqual(await store.takeHands('Advisor', 2, keep, () => true), [])
})
