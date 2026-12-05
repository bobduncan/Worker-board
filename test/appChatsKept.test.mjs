// B1790 (B1786's cause): a restarted board read every one of the app's chat files cold (1,241 on 2026-12-05, 1.3-3 s and more
// under load, in the state thread and again on the loop). The parse is kept across restarts by each file's stamp (src/appChats.mjs
// `APP_CHATS_KEPT`): a board's next start reads only what changed. A restart here is a fresh copy of the module, as a new process has.

import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { parseConfig } from '../src/config.mjs'
import { appChatsKeptOf, readSources } from '../src/sources.mjs'

let runs = 0
/** A new start of the board: its own copy of the module, with nothing kept in memory. */
const start = () => import(`../src/appChats.mjs?run=${(runs += 1)}`)

const WORDS = 'the words of the chat itself'
const chat = (title, at, cli = `cli-${title}`) => JSON.stringify({ title: `Garden · ${title}`, sessionId: `local_${title}`, cliSessionId: cli, cwd: 'C:\\garden', isArchived: false, createdAt: 1, lastActivityAt: at, messages: [WORDS] })
/** What the board's readers see of the folders. */
const seen = folders => folders.map(folder => ({ account: folder.account, org: folder.org, at: folder.at, ids: [...folder.ids].sort(), chats: [...folder.chats.entries()].sort(([a], [b]) => a.localeCompare(b)) }))
  .sort((a, b) => a.account.localeCompare(b.account))

async function appFolder(t) {
  const root = await mkdtemp(join(tmpdir(), 'app-chats-kept-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const dir = join(root, 'claude-code-sessions')
  const [home, other] = [join(dir, 'board-account', 'org'), join(dir, 'other-account', 'org')]
  for (const folder of [home, other]) await mkdir(folder, { recursive: true })
  const still = new Date(Date.now() - 60_000)
  const put = async (folder, name, text, at = still) => { await writeFile(join(folder, `${name}.json`), text); await utimes(join(folder, `${name}.json`), at, at) }
  // The same app id in both accounts (the account switch's copies), same size and time written: each folder's own file counts.
  await put(home, 'local_Lead', chat('Lead', 100, 'cli-home'))
  await put(other, 'local_Lead', chat('Lead', 100, 'cli-away'))
  await put(home, 'local_Digger', chat('Digger', 200))
  return { root, dir, home, other, put, keep: join(root, 'board', 'local', 'app-chats-kept.json') }
}

test('a restarted board reads no chat file whose stamp is unchanged, and sees the folders as the board before it did', async t => {
  const { dir, keep } = await appFolder(t)
  const first = await start()
  const before = seen(await first.readAccountFolders(dir, { keep }))
  // Each account's file keeps its own parse, also with the same app id, size and time.
  const own = folders => folders.map(folder => new Map(folder.chats).get('local_Lead').cliSessionId)
  assert.deepEqual(own(before), ['cli-home', 'cli-away'], 'each account\'s own parse')
  assert.equal(first.appChatReads(), 3)
  // The kept file holds the parse, never the chat's own words.
  const text = await readFile(keep, 'utf8')
  assert.ok(text.includes('Garden · Digger') && !text.includes(WORDS), 'the kept file holds the parse only')

  const next = await start()
  const again = seen(await next.readAccountFolders(dir, { keep }))
  assert.deepEqual(own(again), ['cli-home', 'cli-away'], 'each account\'s own parse')
  assert.deepEqual(again, before)
  assert.equal(next.appChatReads(), 0, 'a restart reads no file whose stamp is unchanged')
  // The state's reader (readAppChatList) the same way.
  const list = await start()
  assert.deepEqual((await list.readAppChatList(dir, null, null, { account: 'board-account', keep })).map(one => one.cliSessionId).sort(), ['cli-Digger', 'cli-home'])
  assert.equal(list.appChatReads(), 0)
})

test('a kept parse never shows a chat as it was: a file changed, added or gone since is read again, and a racy read is never kept', async t => {
  const { dir, home, other, put, keep } = await appFolder(t)
  await (await start()).readAccountFolders(dir, { keep })

  // While the board was down: Digger written anew at the same size, a new chat, one gone, and one written just now.
  await put(home, 'local_Digger', chat('Digger', 201), new Date(Date.now() - 30_000))
  await put(home, 'local_New', chat('New', 300))
  await rm(join(other, 'local_Lead.json'))
  await put(home, 'local_Hot', chat('Hot', 400), new Date())
  const next = await start()
  const folders = await next.readAccountFolders(dir, { keep })
  const byAccount = Object.fromEntries(folders.map(folder => [folder.account, folder]))
  assert.equal(byAccount['board-account'].chats.get('local_Digger').lastActivityAt, 201, 'the changed file\'s new parse')
  assert.equal(next.appChatReads(), 3, 'only the changed, the new and the just-written files are read')
  assert.equal(byAccount['board-account'].at, 400)
  assert.deepEqual([...byAccount['board-account'].ids].sort(), ['local_Digger', 'local_Hot', 'local_Lead', 'local_New'])
  assert.equal(byAccount['other-account'], undefined, 'the gone file is gone')

  // Saved with that look's files only: the gone file is pruned, the racy read is not kept, the same size at another time is the new parse.
  const saved = JSON.parse(await readFile(keep, 'utf8')).files
  assert.deepEqual(Object.keys(saved).map(path => path.slice(dir.length + 1)).sort(), ['board-account/org/local_Digger.json', 'board-account/org/local_Lead.json', 'board-account/org/local_New.json'].map(one => join(one)), 'the gone file pruned, the racy read not kept')
  assert.equal(saved[join(home, 'local_Digger.json')].at, 201)
  // The file written a moment before its read is read again at the next start (lens 2), the rest is kept.
  const after = await start()
  await after.readAccountFolders(dir, { keep })
  assert.equal(after.appChatReads(), 1, 'a racy read is never kept')
})

test('a kept file that is not there, broken or not given keeps nothing: every file is read as before', async t => {
  const { dir, keep } = await appFolder(t)
  const plain = await start()
  await plain.readAccountFolders(dir)
  await plain.readAccountFolders(dir, { keep: 'relative/app-chats-kept.json' })
  await assert.rejects(readFile(keep, 'utf8'), { code: 'ENOENT' })
  await mkdir(join(keep, '..'), { recursive: true })
  await writeFile(keep, '{ not json')
  const broken = await start()
  const folders = await broken.readAccountFolders(dir, { keep })
  assert.equal(broken.appChatReads(), 3)
  assert.equal(folders.find(folder => folder.account === 'board-account').chats.get('local_Digger').lastActivityAt, 200)
  // And it is written whole again, with the parse it was kept by.
  const written = JSON.parse(await readFile(keep, 'utf8'))
  assert.deepEqual([written.version, written.parse], [1, broken.PARSE_VERSION])
})

test('a parse kept by another version of the parser is never used: every file is read anew', async t => {
  const { dir, keep } = await appFolder(t)
  await (await start()).readAccountFolders(dir, { keep })
  const kept = JSON.parse(await readFile(keep, 'utf8'))
  // The same parses, as an older parser would have kept them, one of them saying something else.
  const [digger] = Object.keys(kept.files).filter(path => path.endsWith('local_Digger.json'))
  kept.files[digger].at = 1
  await writeFile(keep, JSON.stringify({ ...kept, parse: 'an older parser' }))
  const next = await start()
  const folders = await next.readAccountFolders(dir, { keep })
  assert.equal(folders.find(folder => folder.account === 'board-account').at, 200, 'an older parser\'s parse is not used')
  assert.equal(next.appChatReads(), 3)
})

test('the kept file is the board project\'s own: a test\'s board keeps it in its temp project, never in the real one', async t => {
  const { root, dir } = await appFolder(t)
  // The real project of this checkout's board (its config.json, when there is one): its kept file stays as it was.
  const real = await readFile(new URL('../config.json', import.meta.url), 'utf8').then(text => appChatsKeptOf(JSON.parse(text)), () => null)
  const stamp = async () => (real === null ? null : stat(real).then(one => `${one.mtimeMs}:${one.size}`, () => 'none'))
  const before = await stamp()
  const config = { ...parseConfig('{}', {}), project: join(root, 'project'), appSessions: dir, transcripts: join(root, 'transcripts') }
  assert.equal(appChatsKeptOf(config), join(root, 'project', '.claude', 'app-chats-kept.json'))
  assert.equal(appChatsKeptOf({ ...config, project: '' }), null)
  await readSources(config, async () => null, Date.now())
  assert.equal(JSON.parse(await readFile(appChatsKeptOf(config), 'utf8')).version, 1, 'the state read keeps it in the board\'s project')
  assert.equal(await stamp(), before, 'the real project\'s kept file is unchanged')
})
