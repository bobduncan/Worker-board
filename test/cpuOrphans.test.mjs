// F87 (chat 1, 2026-11-28; the person's lag at 17:15 on 2026-11-27): a `find /` that a chat's shell started kept running at Normal on
// every core after the shell ended, so Low did not catch it (no parent in a chat tree, no project tool). Since F87 the limiter remembers
// what it saw under a chat (pid and start time) and keeps it the chat's after its parent dies; a project node run with no parent is the
// project's too. A Git-Bash tool the person started themselves is left alone.
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { tempDir } from './tempDir.mjs'
import test from 'node:test'

import { adoptedOf, chatDescendants, chosenProcesses, cpuLimiter, fileTimeOf, isFreshStart, isSessionlessCli, sessionlessChats, sessionsOfTranscripts } from '../src/cpu.mjs'

const A = 'aaaaaaaa-1111-2222-3333-444444444444'
const CLI = 'D:\\Apps\\claude-code\\2.1.0\\claude.exe --output-format stream-json'
const ALL = String(0xFFFFFF)
const WORK = String(0xFFFFF0)
const IDLE = 4
const NORMAL = 8
const NAME = { 4: 'Idle', 6: 'BelowNormal', 8: 'Normal' }
const PROJECT = 'D:\\Projects\\game'
// The chat has no card (chat 1's review: the 11-27 find.exe was a side chat's): it is the project's by its transcript alone.
const TRANSCRIPTS = [`${A}.jsonl`, 'notes.txt', 'memory']

const desktop = { pid: 100, parent: 1, name: 'Claude.exe', commandLine: '"D:\\Apps\\Claude\\Claude.exe"', priority: NORMAL, created: 10 }
const chat = { pid: 200, parent: 100, name: 'claude.exe', commandLine: `${CLI} --resume=${A}`, priority: NORMAL, created: 20 }
const bash = { pid: 201, parent: 200, name: 'bash.exe', commandLine: null, priority: NORMAL, created: 21 }
const find = { pid: 202, parent: 201, name: 'find.exe', commandLine: null, priority: NORMAL, created: 22 }
const findChild = { pid: 203, parent: 202, name: 'grep.exe', commandLine: null, priority: NORMAL, created: 23 }
const board = { pid: 400, parent: 1, name: 'node.exe', commandLine: 'node server.mjs', priority: NORMAL, created: 40 }
// The person's own Git Bash: its terminal is gone too, and it was never under a chat.
const ownFind = { pid: 600, parent: 599, name: 'find.exe', commandLine: null, priority: NORMAL, created: 60 }
const projectNode = { pid: 700, parent: 698, name: 'node.exe', commandLine: 'node D:\\Projects\\game\\worktree-2\\tools\\probe.mjs', priority: NORMAL, created: 70 }
const otherNode = { pid: 701, parent: 698, name: 'node.exe', commandLine: 'node E:\\shop\\serve.mjs', priority: NORMAL, created: 71 }

function fake(list) {
  const state = new Map(list.map(one => [one.pid, { ...one, mask: ALL, eco: false }]))
  return {
    state,
    processes: {
      list: async () => [...state.values()].map(({ mask: _mask, eco: _eco, ...one }) => ({ ...one })),
      masks: async pids => new Map(pids.filter(pid => state.has(pid)).map(pid => [pid, state.get(pid).mask])),
      set: async changes => {
        for (const change of changes) {
          const one = state.get(change.pid)
          if (!one) continue
          if (change.priority) one.priority = { Idle: 4, BelowNormal: 6, Normal: 8 }[change.priority]
          one.mask = change.affinity
          one.eco = change.eco === true
        }
        return changes.filter(one => state.has(one.pid)).map(one => one.pid)
      },
    },
  }
}
async function limiterOn(t, windows, { level, clock, onList, seenFile = null, dir: given = null } = {}) {
  const dir = given ?? await mkdtemp(join(tmpdir(), 'cpu-f87-'))
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))
  return cpuLimiter({ file: join(dir, 'cpu.json'), fallback: level, platform: 'win32', cores: 24, sessions: async () => sessionsOfTranscripts(TRANSCRIPTS), processes: windows.processes, now: () => clock.now, spare: [board.pid], fence: () => WORK, project: PROJECT, onList, seenFile })
}
const view = (windows, pid) => { const one = windows.state.get(pid); return [NAME[one.priority], one.eco] }
const key = one => `${one.pid}@${one.created}`

test('F87: yesterday\'s case: a chat\'s bash starts find, the bash dies, and find (with what it started) is still lowered in Low', async t => {
  const windows = fake([desktop, chat, bash, find, board, ownFind])
  const clock = { now: 1_000_000 }
  const cpu = await limiterOn(t, windows, { level: 'low', clock })
  await cpu.apply()
  assert.deepEqual(view(windows, find.pid), ['Idle', true], 'under the chat it is limited as before')
  // The shell ends; find runs on, and starts one more tool. Something (the person, a restore) gave it Normal back.
  windows.state.delete(bash.pid)
  windows.state.set(findChild.pid, { ...findChild, mask: ALL, eco: false })
  Object.assign(windows.state.get(find.pid), { priority: NORMAL, mask: ALL, eco: false })
  await cpu.set('full')
  await cpu.set('low')
  clock.now += 1000
  await cpu.apply()
  assert.deepEqual(view(windows, find.pid), ['Idle', true], 'find stays the chat\'s after its shell died')
  assert.deepEqual(view(windows, findChild.pid), ['Idle', true], 'and what it started comes with it')
  assert.deepEqual(view(windows, ownFind.pid), ['Normal', false], 'a Git-Bash tool that was never under a chat is left alone')
  assert.equal(windows.state.get(ownFind.pid).mask, ALL)
})

test('F87: in Full an orphaned helper a chat started is fenced to the work cores like its siblings; the person\'s own is not', async t => {
  const windows = fake([desktop, chat, bash, find, board, ownFind])
  const clock = { now: 1_000_000 }
  const cpu = await limiterOn(t, windows, { level: 'full', clock })
  await cpu.apply()
  assert.equal(windows.state.get(find.pid).mask, WORK)
  windows.state.delete(bash.pid)
  // Low and back: the restore pass gives Normal back and fences it again, though its shell is gone.
  await cpu.set('low')
  clock.now += 31_000
  await cpu.set('full')
  assert.deepEqual([windows.state.get(find.pid).mask, NAME[windows.state.get(find.pid).priority]], [WORK, 'Normal'])
  assert.equal(windows.state.get(ownFind.pid).mask, ALL)
})

test('F87: a number Windows gave out again is another process: a new find on a dead helper\'s pid is not adopted', () => {
  const seen = new Set([key(find)])
  const reused = { ...find, created: 99 }
  assert.deepEqual(adoptedOf([desktop, chat, reused], { seen, project: PROJECT }), [])
  assert.deepEqual(adoptedOf([desktop, chat, find], { seen, project: PROJECT }).map(one => one.pid), [find.pid])
})

test('F87: a node.exe with no parent is adopted when its command line names the project or a worktree, never when it names another folder', () => {
  const pids = adoptedOf([projectNode, otherNode], { project: PROJECT }).map(one => one.pid)
  assert.deepEqual(pids, [projectNode.pid])
  const parent = { pid: 698, parent: 1, name: 'pwsh.exe', commandLine: null, priority: NORMAL, created: 5 }
  assert.deepEqual(adoptedOf([parent, projectNode], { project: PROJECT }), [], 'with its parent alive it is the parent\'s, not an orphan')
  const aBoard = { pid: 702, parent: 697, name: 'node.exe', commandLine: 'node D:\\Projects\\game\\worker-board\\server.mjs', priority: NORMAL, created: 72 }
  assert.deepEqual(adoptedOf([aBoard], { project: PROJECT }), [], 'a board whose starter is gone is no orphan (F24)')
})

test('F87: never a chat\'s own process, the board\'s own, or what is in a tree already', () => {
  const seen = new Set([key(chat), key(board), key(find)])
  assert.deepEqual(adoptedOf([desktop, chat, board, find], { seen, inTree: new Set([find.pid]), own: new Set([board.pid]), project: PROJECT }), [])
})

test('F87: chatDescendants names what descends from a chat, not the chat, not the board\'s tree', () => {
  const chosen = [
    { ...chat, key: 'c', parentKey: null },
    { ...bash, key: 'b', parentKey: 'c' },
    { ...find, key: 'f', parentKey: 'b' },
    { ...board, key: 'o', parentKey: null },
    { pid: 401, parent: 400, name: 'powershell.exe', key: 'p', parentKey: 'o' },
  ]
  assert.deepEqual([...chatDescendants(chosen)].sort(), ['b', 'f'])
})

test('F87: the lag recorder hears every listing the limiter makes, with what was found and adopted', async t => {
  const heard = []
  const windows = fake([desktop, chat, bash, find, board])
  const clock = { now: 1_000_000 }
  const cpu = await limiterOn(t, windows, { level: 'low', clock, onList: one => heard.push(one) })
  await cpu.apply()
  assert.equal(heard.length, 1)
  assert.equal(heard[0].level, 'low')
  assert.ok(heard[0].found.some(one => one.pid === find.pid))
  assert.ok(Array.isArray(heard[0].list) && Array.isArray(heard[0].adopted))
})

test('F87: a chat is the project\'s by its transcript, with no card; a session whose transcript is elsewhere is not', () => {
  assert.deepEqual(sessionsOfTranscripts([`${A}.jsonl`, 'notes.txt', 'memory', 'x.jsonl']), [A])
})

test('F87: a parent number given out again pulls nothing in: the person\'s program on a dead helper\'s old pid is no child of it', () => {
  // find (pid 202) is adopted; a game started BEFORE find whose parent number is 202 had another parent of that number.
  const olderGame = { pid: 900, parent: find.pid, name: 'node.exe', commandLine: null, priority: NORMAL, created: 15 }
  const realChild = { pid: 901, parent: find.pid, name: 'grep.exe', commandLine: null, priority: NORMAL, created: 25 }
  const pids = adoptedOf([find, olderGame, realChild], { seen: new Set([key(find)]), project: PROJECT }).map(one => one.pid)
  assert.deepEqual(pids.sort(), [find.pid, realChild.pid])
})

test('F87: what an adopted orphan started is never a chat\'s own process or the board\'s', () => {
  const startedChat = { pid: 910, parent: find.pid, name: 'claude.exe', commandLine: `${CLI} --resume=${A}`, priority: NORMAL, created: 30 }
  const startedBoard = { pid: 911, parent: find.pid, name: 'node.exe', commandLine: 'node server.mjs', priority: NORMAL, created: 31 }
  const pids = adoptedOf([find, startedChat, startedBoard], { seen: new Set([key(find)]), own: new Set([startedBoard.pid]), project: PROJECT }).map(one => one.pid)
  assert.deepEqual(pids, [find.pid])
})

test('F87: what a chat left behind is remembered across a board restart (the seen file)', async t => {
  const dir = await tempDir(t, 'cpu-f87-seen-')
  const seenFile = join(dir, 'cpu-seen.json')
  const windows = fake([desktop, chat, bash, find, board])
  const clock = { now: 1_000_000 }
  const first = await limiterOn(t, windows, { level: 'low', clock, seenFile, dir })
  await first.apply()
  assert.ok(JSON.parse(await readFile(seenFile, 'utf8')).includes(key(find)))
  // The board restarts (a go-live); the shell is gone by then.
  windows.state.delete(bash.pid)
  Object.assign(windows.state.get(find.pid), { priority: NORMAL, mask: ALL, eco: false })
  const second = await limiterOn(t, windows, { level: 'low', clock, seenFile, dir })
  await second.apply()
  assert.deepEqual(view(windows, find.pid), ['Idle', true])
  // It ends: it is forgotten.
  windows.state.delete(find.pid)
  await second.apply()
  assert.deepEqual(JSON.parse(await readFile(seenFile, 'utf8')), [])
})

// The live shape (2026-11-28, Worker 8, pid 81168): the app's CLI for a chat started since the app's restart names no session.
const LIVE_CLI = String.raw`C:\Users\p\AppData\Local\Claude-Data\claude_x\claude-code\2.1.330\9424831ad51c\claude.exe --output-format stream-json --verbose --input-format stream-json --model=default --permission-prompt-tool=stdio --setting-sources=user,project,local --permission-mode=auto`
const START = Date.parse('2026-11-28T10:58:17Z')

test('F87: a session-less chat CLI whose transcript was born in its first minute is this project\'s chat, and its helpers are limited', async t => {
  const cli = { pid: 81168, parent: 100, name: 'claude.exe', commandLine: LIVE_CLI, priority: NORMAL, created: fileTimeOf(START) }
  const shell = { pid: 81169, parent: 81168, name: 'bash.exe', commandLine: null, priority: NORMAL, created: fileTimeOf(START + 30_000) }
  const appRenderer = { pid: 104968, parent: 100, name: 'Claude.exe', commandLine: String.raw`"D:\Apps\Claude\Claude.exe" --type=renderer`, priority: NORMAL, created: fileTimeOf(START) }
  assert.equal(isSessionlessCli(cli), true)
  assert.equal(isSessionlessCli(appRenderer), false, 'the desktop app\'s own processes are no chat')
  assert.equal(isSessionlessCli({ ...cli, commandLine: `${LIVE_CLI} -p "say hi"` }), false, 'a one-off -p is no chat')
  // Live: its transcript was born 16 s after it started.
  assert.deepEqual([...sessionlessChats([cli, appRenderer], [START + 16_000])], [cli.pid])
  assert.deepEqual([...sessionlessChats([cli], [START + 61_000, START - 5000])], [], 'no transcript of this project in its first minute: another project\'s chat')
  const windows = fake([desktop, cli, shell, board])
  const dir = await mkdtemp(join(tmpdir(), 'cpu-f87-cli-'))
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))
  const cpu = cpuLimiter({ file: join(dir, 'cpu.json'), fallback: 'low', platform: 'win32', cores: 24, sessions: async () => [], births: async () => [START + 16_000], processes: windows.processes, now: () => START + 120_000, spare: [board.pid], fence: () => WORK, project: PROJECT })
  await cpu.apply()
  assert.deepEqual(view(windows, shell.pid), ['Idle', true], 'its shell is limited in Low')
  assert.deepEqual(view(windows, cli.pid), ['BelowNormal', false], 'the chat itself is kept as a chat (F44)')
})

test('F87: a browser or a game a chat opened for the person is never adopted after the chat\'s shell ends', () => {
  const edge = { pid: 920, parent: 201, name: 'msedge.exe', commandLine: String.raw`"C:\Program Files\Edge\msedge.exe" https://example.org`, priority: NORMAL, created: 40 }
  const game = { pid: 921, parent: 201, name: 'game.exe', commandLine: null, priority: NORMAL, created: 41 }
  const seen = new Set([key(edge), key(game), key(find)])
  assert.deepEqual(adoptedOf([edge, game, find], { seen, project: PROJECT }).map(one => one.pid), [find.pid])
})

test('F87, third check: one birth marks one session-less CLI at most; a /clear continuation or a named launch is no birth of a new CLI', () => {
  const cli = (pid, at) => ({ pid, parent: 100, name: 'claude.exe', commandLine: LIVE_CLI, priority: NORMAL, created: fileTimeOf(at) })
  const ours = cli(81170, START)
  const other = cli(81171, START + 5000)
  // Two CLIs start within seconds; this folder's one transcript is born after both: only one is this project's.
  assert.equal(sessionlessChats([ours, other], [START + 16_000]).size, 1)
  assert.equal(sessionlessChats([ours, other], [START + 16_000, START + 20_000]).size, 2)
  assert.equal(isFreshStart('{"type":"queue-operation","operation":"enqueue"}'), true)
  assert.equal(isFreshStart('{"type":"claude_code_session"}'), true)
  assert.equal(isFreshStart('{"type":"derived-from","sessionId":"x"}'), false, 'a /clear continuation')
  assert.equal(isFreshStart('{"type":"custom-title","customTitle":"Game - Worker 3"}'), false, 'a named launch')
})

test('F87, third check: a keeper a chat\'s hook started is never adopted', () => {
  const keeper = { pid: 930, parent: 201, name: 'powershell.exe', commandLine: String.raw`powershell -NoProfile -File C:\Users\p\.claude\hooks\keep-awake.ps1 -Hold`, priority: NORMAL, created: 40 }
  const stay = { pid: 931, parent: 201, name: 'powershell.exe', commandLine: String.raw`powershell -File D:\Projects\game\stay-awake-night.ps1`, priority: NORMAL, created: 41 }
  const tool = { pid: 932, parent: 201, name: 'powershell.exe', commandLine: 'powershell -NoProfile -Command Get-Date', priority: NORMAL, created: 42 }
  const seen = new Set([key(keeper), key(stay), key(tool)])
  assert.deepEqual(adoptedOf([keeper, stay, tool], { seen, project: PROJECT }).map(one => one.pid), [tool.pid])
})

test('F87, third check: the person\'s own Codex app is no project tool; a codex or vite that names the project is', () => {
  const chatgpt = { pid: 940, parent: 1, name: 'ChatGPT.exe', commandLine: String.raw`"C:\Program Files\ChatGPT\ChatGPT.exe"`, priority: NORMAL, created: 10 }
  const appServer = { pid: 63388, parent: 940, name: 'codex.exe', commandLine: String.raw`"C:\Program Files\ChatGPT\resources\codex.exe" app-server`, priority: NORMAL, created: 11 }
  const ourCodex = { pid: 950, parent: 1, name: 'codex.exe', commandLine: String.raw`codex.exe exec --cd D:\Projects\game\lava-tactics "make the sprite"`, priority: NORMAL, created: 12 }
  const ourVite = { pid: 951, parent: 1, name: 'node.exe', commandLine: String.raw`node D:\Projects\game\worktree-3\node_modules\vite\bin\vite.js`, priority: NORMAL, created: 13 }
  const otherVite = { pid: 952, parent: 1, name: 'node.exe', commandLine: String.raw`node E:\shop\node_modules\vite\bin\vite.js`, priority: NORMAL, created: 14 }
  const pids = chosenProcesses([chatgpt, appServer, ourCodex, ourVite, otherVite], [], { project: PROJECT }).map(one => one.pid).sort()
  assert.deepEqual(pids, [ourCodex.pid, ourVite.pid])
})
