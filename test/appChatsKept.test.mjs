// B1790 (B1786's cause): a restarted board read every one of the app's chat files cold (1,241 on 2026-12-05, 1.3-3 s and more
// under load, in the state thread and again on the loop). The parse is kept across restarts by each file's stamp (src/appChats.mjs
// `APP_CHATS_KEPT`): a board's next start reads only what changed. A restart here is a fresh copy of the module, as a new process has.

import assert from 'node:assert/strict'
import { cp, mkdir, mkdtemp, readFile, readdir, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import { parseConfig } from '../src/config.mjs'
import { appChatsKeptOf, readSources } from '../src/sources.mjs'

let runs = 0
/** A new start of the board: its own copy of the module, with nothing kept in memory. */
const start = () => import(`../src/appChats.mjs?run=${(runs += 1)}`)
/** One look of a board with its kept file, and the save it started (a read never waits for it). */
async function look(board, dir, keep) {
  const folders = await board.readAccountFolders(dir, { keep })
  await board.appChatsKeptSaving(keep)
  return folders
}

const WORDS = 'the words of the chat itself'
const chat = (title, at, cli = `cli-${title}`) => JSON.stringify({ title: `Garden · ${title}`, sessionId: `local_${title}`, cliSessionId: cli, cwd: 'C:\\garden', isArchived: false, createdAt: 1, lastActivityAt: at, messages: [WORDS] })
/** What the board's readers see of the folders. */
const seen = folders => folders.map(folder => ({ account: folder.account, org: folder.org, at: folder.at, ids: [...folder.ids].sort(), chats: [...folder.chats.entries()].sort(([a], [b]) => a.localeCompare(b)) }))
  .sort((a, b) => a.account.localeCompare(b.account))
const stampOf = file => stat(file).then(one => `${one.mtimeMs}:${one.size}`, () => 'none')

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
  await mkdir(join(root, 'project', '.claude'), { recursive: true })
  return { root, dir, home, other, put, keep: join(root, 'project', '.claude', 'app-chats-kept.json') }
}

test('a restarted board reads no chat file whose stamp is unchanged, and sees the folders as the board before it did', async t => {
  const { dir, keep } = await appFolder(t)
  const first = await start()
  const before = seen(await look(first, dir, keep))
  // Each account's file keeps its own parse, also with the same app id, size and time.
  const own = folders => folders.map(folder => new Map(folder.chats).get('local_Lead').cliSessionId)
  assert.deepEqual(own(before), ['cli-home', 'cli-away'], 'each account\'s own parse')
  assert.equal(first.appChatReads(), 3)
  // The kept file holds the parse, never the chat's own words.
  const text = await readFile(keep, 'utf8')
  assert.ok(text.includes('Garden · Digger') && !text.includes(WORDS), 'the kept file holds the parse only')

  const next = await start()
  const again = seen(await look(next, dir, keep))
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
  await look(await start(), dir, keep)

  // While the board was down: Digger written anew at the same size, a new chat, one gone, and one written just now (its time an hour
  // ahead of the read, so it is racy on any PC: review 7, short check 4).
  await put(home, 'local_Digger', chat('Digger', 201), new Date(Date.now() - 30_000))
  await put(home, 'local_New', chat('New', 300))
  await rm(join(other, 'local_Lead.json'))
  await put(home, 'local_Hot', chat('Hot', 400), new Date(Date.now() + 3_600_000))
  const next = await start()
  const folders = await look(next, dir, keep)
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
  // The racy file is read again at the next start (lens 2), the rest is kept.
  const after = await start()
  await look(after, dir, keep)
  assert.equal(after.appChatReads(), 1, 'a racy read is never kept')
})

test('a kept file that is not there, broken or not a whole path keeps nothing: every file is read as before', async t => {
  const { root, dir, home, put, keep } = await appFolder(t)
  // Review 11: a relative keep, with a file changed between the two looks (a save would be due), writes nothing under the working folder.
  const work = join(root, 'working')
  await mkdir(work)
  const was = process.cwd()
  process.chdir(work)
  try {
    const plain = await start()
    await look(plain, dir, 'relative/app-chats-kept.json')
    await put(home, 'local_Digger', chat('Digger', 202), new Date(Date.now() - 20_000))
    await look(plain, dir, 'relative/app-chats-kept.json')
    assert.equal(plain.appChatReads(), 4)
    assert.deepEqual(await readdir(work), [], 'a relative keep writes nothing')
  } finally {
    process.chdir(was)
  }
  await assert.rejects(readFile(keep, 'utf8'), { code: 'ENOENT' })
  await writeFile(keep, '{ not json')
  const broken = await start()
  const folders = await look(broken, dir, keep)
  assert.equal(broken.appChatReads(), 3)
  assert.equal(folders.find(folder => folder.account === 'board-account').chats.get('local_Digger').lastActivityAt, 202)
  // And it is written whole again, with the parse it was kept by.
  const written = JSON.parse(await readFile(keep, 'utf8'))
  assert.deepEqual([written.version, written.parse], [1, broken.PARSE_VERSION])
  // A kept file of another format (KEPT_VERSION) keeps nothing either.
  await writeFile(keep, JSON.stringify({ ...written, version: 2 }))
  const other = await start()
  await look(other, dir, keep)
  assert.equal(other.appChatReads(), 3, 'a kept file of another format is not used')
})

test('a parse kept by another version of the parser is never used: every file is read anew', async t => {
  const { dir, keep } = await appFolder(t)
  await look(await start(), dir, keep)
  const kept = JSON.parse(await readFile(keep, 'utf8'))
  // The same parses, as an older parser would have kept them, one of them saying something else.
  const [digger] = Object.keys(kept.files).filter(path => path.endsWith('local_Digger.json'))
  kept.files[digger].at = 1
  await writeFile(keep, JSON.stringify({ ...kept, parse: 'an older parser' }))
  const next = await start()
  const folders = await look(next, dir, keep)
  assert.equal(folders.find(folder => folder.account === 'board-account').at, 200, 'an older parser\'s parse is not used')
  assert.equal(next.appChatReads(), 3)
})

test('the parse version follows the code the parse depends on: a copy changed in the parser, a helper or the file reader keeps its own', async t => {
  const { root, dir, keep } = await appFolder(t)
  const original = await start()
  await look(original, dir, keep)
  const source = new URL('../src/', import.meta.url)
  /** A copy of the parse's modules with one line changed (`file`, `from`, `to`), as a later version of the board would have it. */
  const copy = async (name, change = null) => {
    const folder = join(root, 'copies', name)
    await mkdir(folder, { recursive: true })
    // B1718: write.mjs times its file calls for the work call under way (callTrace.mjs), so the copy takes that module too.
    for (const file of ['appChats.mjs', 'files.mjs', 'write.mjs', 'callTrace.mjs']) await cp(new URL(file, source), join(folder, file))
    if (change !== null) {
      const text = await readFile(join(folder, change.file), 'utf8')
      assert.equal(text.split(change.from).length, 2, `one place in ${change.file}: ${change.from}`)
      await writeFile(join(folder, change.file), text.replace(change.from, change.to))
    }
    return import(pathToFileURL(join(folder, 'appChats.mjs')).href)
  }
  // Unchanged: the same version, and the original's kept file is used.
  const same = await copy('same')
  assert.equal(same.PARSE_VERSION, original.PARSE_VERSION)
  await look(same, dir, keep)
  assert.equal(same.appChatReads(), 0, 'an unchanged copy uses the kept parse')
  const changes = {
    'the parser': { file: 'appChats.mjs', from: '    isArchived: raw.isArchived === true,', to: '    isArchived: raw.isArchived === true || raw.archived === true,' },
    'activeAt': { file: 'appChats.mjs', from: '    return Number.isFinite(at) ? at : 0', to: '    return Number.isFinite(at) ? at : -1' },
    'a helper (text)': { file: 'appChats.mjs', from: "const text = value => (typeof value === 'string' ? value : null)", to: "const text = value => (typeof value === 'string' ? value.trim() : null)" },
    'a helper (number)': { file: 'appChats.mjs', from: 'const number = value => (Number.isFinite(value) ? value : null)', to: 'const number = value => (Number.isFinite(value) ? value : 0)' },
    'the parse of a file (chatFileOf)': { file: 'appChats.mjs', from: 'chat: parseAppChat(head.text)', to: 'chat: parseAppChat(head.text.trim())' },
    'the size limit': { file: 'appChats.mjs', from: 'const CHAT_FILE_BYTES = 4 * 1024 * 1024', to: 'const CHAT_FILE_BYTES = 2 * 1024 * 1024' },
    'the file reader (readHead)': { file: 'files.mjs', from: "    return { text: buffer.toString('utf8'), isWhole: size <= maxBytes }", to: "    return { text: buffer.toString('utf8').replace(/^\\uFEFF/, ''), isWhole: size <= maxBytes }" },
  }
  for (const [name, change] of Object.entries(changes)) {
    const kept = await readFile(keep, 'utf8')
    const changed = await copy(name.replace(/\W+/g, '-'), change)
    assert.notEqual(changed.PARSE_VERSION, original.PARSE_VERSION, `a change in ${name} gives another parse version`)
    await changed.readAccountFolders(dir, { keep })
    assert.equal(changed.appChatReads(), 3, `a change in ${name}: the kept parse is not used`)
    await changed.appChatsKeptSaving(keep)
    await writeFile(keep, kept)
  }
})

test('a save that fails is only a miss: the read gives what a plain read gives, and a later look saves again', async t => {
  const { root, dir, home, put } = await appFolder(t)
  let now = 1_000_000
  // A kept file whose folder cannot be made (a regular file stands where it goes), and one whose place is a folder (the move fails).
  await writeFile(join(root, 'project', 'blocked'), 'a file, not a folder')
  for (const keep of [join(root, 'project', 'blocked', 'app-chats-kept.json'), join(root, 'project', 'a-folder')]) {
    await mkdir(join(root, 'project', 'a-folder'), { recursive: true })
    const plain = seen(await (await start()).readAccountFolders(dir))
    const board = await start()
    board.setKeepIo({ now: () => now })
    const folders = await board.readAccountFolders(dir, { keep })
    await assert.doesNotReject(board.appChatsKeptSaving(keep), 'a failed save never throws')
    assert.deepEqual(seen(folders), plain, 'a failed save: the folders as a plain read')
    assert.deepEqual(board.appChatsKeptCounts(keep), { saves: 0, failures: 1 })
    // A file changed at once after: a failed save waits its KEEP_EVERY_MS too (no try at every look).
    await put(home, 'local_Digger', chat('Digger', 240 + now % 7), new Date(Date.now() - 12_000 - now % 1000))
    await look(board, dir, keep)
    assert.deepEqual(board.appChatsKeptCounts(keep), { saves: 0, failures: 1 }, 'a failed save waits KEEP_EVERY_MS too')
    // The place made writable, a file changed and the wait over: the next look saves.
    await rm(join(root, 'project', keep.endsWith('a-folder') ? 'a-folder' : 'blocked'), { recursive: true, force: true })
    if (!keep.endsWith('a-folder')) await mkdir(join(root, 'project', 'blocked'))
    await put(home, 'local_Digger', chat('Digger', 210 + now % 7), new Date(Date.now() - 10_000 - now % 1000))
    now += board.KEEP_EVERY_MS
    await look(board, dir, keep)
    assert.deepEqual(board.appChatsKeptCounts(keep), { saves: 1, failures: 1 }, 'a later writable look saves again')
    now += 1
  }
})

test('a read never waits for its save, and saves run one at a time, only when something changed, at most every 30 s', { timeout: 120_000 }, async t => {
  const { dir, home, put, keep } = await appFolder(t)
  const board = await start()
  let now = 5_000_000
  let open = null
  const gate = new Promise(done => { open = done })
  const real = board.setKeepIo({}).write
  let writes = 0
  board.setKeepIo({ now: () => now, write: async (file, data) => { writes += 1; await gate; return real(file, data) } })
  // A save held up: the read is back long before it.
  const read = board.readAccountFolders(dir, { keep })
  // A long bound (a read under load takes seconds), so a read that waits for the held save fails here and never hangs.
  const late = new Promise(done => setTimeout(() => done('late'), 30_000).unref())
  assert.notEqual(await Promise.race([read, late]), 'late', 'the read does not wait for its save')
  // A second look meanwhile, with a file changed: no second save while the first runs (single-flight).
  await put(home, 'local_Digger', chat('Digger', 220), new Date(Date.now() - 20_000))
  await board.readAccountFolders(dir, { keep })
  // A turn of the loop and more, so a second save (if one started) reaches its write.
  await new Promise(done => setTimeout(done, 200))
  assert.equal(writes, 1, 'one save at a time')
  open()
  await board.appChatsKeptSaving(keep)
  assert.deepEqual(board.appChatsKeptCounts(keep), { saves: 1, failures: 0 }, 'one save at a time')
  assert.equal(board.KEEP_EVERY_MS, 30_000, 'saves at most every 30 s')
  // Changed again within KEEP_EVERY_MS: not saved yet; after it: saved.
  await put(home, 'local_Digger', chat('Digger', 221), new Date(Date.now() - 19_000))
  now += board.KEEP_EVERY_MS - 1
  await look(board, dir, keep)
  assert.equal(writes, 1, 'not again within KEEP_EVERY_MS')
  now += 1
  await look(board, dir, keep)
  assert.equal(writes, 2, 'again once KEEP_EVERY_MS is over')
  // Nothing changed: no save, however long since.
  const stamp = await stampOf(keep)
  now += 10 * board.KEEP_EVERY_MS
  await look(board, dir, keep)
  assert.equal(writes, 2, 'no save when nothing changed')
  assert.equal(await stampOf(keep), stamp)
})

test('a kept parse never takes the place of a newer one the board already holds', async t => {
  const { root, dir, home, put } = await appFolder(t)
  const board = await start()
  // The board looked without its kept file first (it holds Digger as it is now); the kept file has an older Digger.
  const keep = join(root, 'project', '.claude', 'app-chats-kept.json')
  await look(await start(), dir, keep)
  await board.readAccountFolders(dir)
  await put(home, 'local_Digger', chat('Digger', 230), new Date(Date.now() - 15_000))
  await board.readAccountFolders(dir)
  const reads = board.appChatReads()
  await look(board, dir, keep)
  assert.equal(board.appChatReads() - reads, 0, 'the newer parse in memory stays')
  assert.equal((await board.readAccountFolders(dir, { keep })).find(folder => folder.account === 'board-account').chats.get('local_Digger').lastActivityAt, 230)
})

test('no save makes a project folder that is not there, and what a board killed mid-save left beside the kept file is swept', { timeout: 120_000 }, async t => {
  const { root, dir, keep } = await appFolder(t)
  const gone = join(root, 'gone-project', '.claude', 'app-chats-kept.json')
  const board = await start()
  await look(board, dir, gone)
  assert.deepEqual(board.appChatsKeptCounts(gone), { saves: 0, failures: 1 }, 'no save into a project folder that is not there')
  await assert.rejects(stat(join(root, 'gone-project')), { code: 'ENOENT' }, 'the project folder is not made')
  // A leftover of a write cut off (an old one), and one under way (young): the old one goes at the next start.
  const [old, young] = [`${keep}.4242.0badf00d.tmp`, `${keep}.4243.0badf00e.tmp`]
  await writeFile(old, '{}')
  await writeFile(young, '{}')
  await utimes(old, new Date(Date.now() - 3_600_000), new Date(Date.now() - 3_600_000))
  await look(await start(), dir, keep)
  // The sweep is not awaited by the load: a long bound (seconds under load), never a hang.
  for (const end = Date.now() + 30_000; Date.now() < end && (await stampOf(old)) !== 'none';) await new Promise(done => setTimeout(done, 50))
  assert.equal(await stampOf(old), 'none', 'the old leftover is swept')
  assert.notEqual(await stampOf(young), 'none', 'a write under way is left alone')
})

test('the kept file is the board project\'s own: a test\'s board keeps it in its temp project, never in the real one', async t => {
  const { root, dir } = await appFolder(t)
  const config = { ...parseConfig('{}', {}), project: join(root, 'project'), appSessions: dir, transcripts: join(root, 'transcripts') }
  const keep = appChatsKeptOf(config)
  const { PARSE_VERSION } = await import('../src/appChats.mjs')
  assert.equal(keep, join(root, 'project', '.claude', `app-chats-kept.${PARSE_VERSION}.json`), 'the keep lies in the temp project, named by its parse version (B1885)')
  assert.equal(appChatsKeptOf({ ...config, project: '' }), null)
  await readSources(config, async () => null, Date.now())
  const { appChatsKeptSaving } = await import('../src/appChats.mjs')
  await appChatsKeptSaving(keep)
  assert.equal(JSON.parse(await readFile(keep, 'utf8')).version, 1, 'the state read keeps it in the board\'s project')
  t.diagnostic(`this test's board keeps ${keep} (a temp project); the real project's file is never read or written here`)
})

// B1885 (B1797's remark 1): boards on two parser versions on one project keep a file each; another version's file goes only when old.
/** A board on parser version `version`: its own copy of the module, its kept file named as appChatsKeptOf names it for that version. */
async function versionBoard(version) {
  const board = await start()
  return { board, name: board.appChatsKeptName(version) }
}

test('B1885: two parser versions on one project restart in turn: each later restart finds its own kept file (no cold reads)', async t => {
  const { root, dir } = await appFolder(t)
  const folder = join(root, 'project', '.claude')
  const [a, b] = ['a'.repeat(16), 'b'.repeat(16)]
  for (const round of [1, 2, 3]) {
    for (const version of [a, b]) {
      const { board, name } = await versionBoard(version)
      await look(board, dir, join(folder, name))
      assert.equal(board.appChatReads(), round === 1 ? 3 : 0, `round ${round}, version ${version.at(0)}: ${round === 1 ? 'cold the first time' : 'its own file'}`)
    }
  }
  assert.deepEqual((await readdir(folder)).filter(name => name.startsWith('app-chats-kept')).sort(), [`app-chats-kept.${a}.json`, `app-chats-kept.${b}.json`])
})

test('B1885: at a save, another version\'s file and the old name go once not written for KEPT_SWEEP_MS; a fresh one stays; once per process', async t => {
  const { root, dir, home, put } = await appFolder(t)
  const folder = join(root, 'project', '.claude')
  const own = 'c'.repeat(16)
  const board = await start()
  const old = new Date(Date.now() - board.KEPT_SWEEP_MS - 60_000)
  const young = new Date(Date.now() - board.KEPT_SWEEP_MS + 60 * 60_000)
  const files = { [`app-chats-kept.${'d'.repeat(16)}.json`]: old, 'app-chats-kept.json': old, [`app-chats-kept.${'e'.repeat(16)}.json`]: young, 'app-chats-kept.notes.json': old, 'other.json': old }
  for (const [name, at] of Object.entries(files)) { await writeFile(join(folder, name), '{}'); await utimes(join(folder, name), at, at) }
  let now = Date.now()
  board.setKeepIo({ now: () => now })
  const keep = join(folder, board.appChatsKeptName(own))
  await look(board, dir, keep)
  const left = async () => (await readdir(folder)).sort()
  assert.deepEqual(await left(), ['app-chats-kept.notes.json', `app-chats-kept.${own}.json`, `app-chats-kept.${'e'.repeat(16)}.json`, 'other.json'].sort(), 'the old ones of other versions and the old name went; a fresh one and other files stay')
  // Once per process: a file that grows old later goes at the next process's save, not at this one's next save.
  await utimes(join(folder, `app-chats-kept.${'e'.repeat(16)}.json`), old, old)
  await put(home, 'local_Digger', chat('Digger', 250), new Date(Date.now() - 9_000))
  now += board.KEEP_EVERY_MS
  await look(board, dir, keep)
  assert.deepEqual(board.appChatsKeptCounts(keep), { saves: 2, failures: 0 })
  assert.ok((await left()).includes(`app-chats-kept.${'e'.repeat(16)}.json`), 'not swept again in this process')
  // A new process saves only when a file changed since its kept file: then it sweeps.
  await put(home, 'local_Digger', chat('Digger', 251), new Date(Date.now() - 8_000))
  await look(await start(), dir, keep)
  assert.ok(!(await left()).includes(`app-chats-kept.${'e'.repeat(16)}.json`), 'the next process sweeps it')
})

test('B1885 (chat 1): today\'s version file is never swept, also when it is old; another version saved within the 7 days stays', async t => {
  const { root, dir } = await appFolder(t)
  const folder = join(root, 'project', '.claude')
  const board = await start()
  const own = board.appChatsKeptName()
  const old = new Date(Date.now() - 2 * board.KEPT_SWEEP_MS)
  const within = new Date(Date.now() - board.KEPT_SWEEP_MS + 60_000)
  // Today's file stays old: the writer of this board copy touches no file, so only the sweep could remove it.
  await writeFile(join(folder, own), '{}')
  await utimes(join(folder, own), old, old)
  const other = `app-chats-kept.${'f'.repeat(16)}.json`
  await writeFile(join(folder, other), '{}')
  await utimes(join(folder, other), within, within)
  board.setKeepIo({ write: async () => {} })
  await look(board, dir, join(folder, own))
  assert.deepEqual(board.appChatsKeptCounts(join(folder, own)), { saves: 1, failures: 0 }, 'a save ran, so the sweep ran')
  assert.deepEqual((await readdir(folder)).filter(name => name.startsWith('app-chats-kept')).sort(), [other, own].sort())
})

test('B1885 (chat 1\'s review, 2): the first start after the name changed reads the old app-chats-kept.json of this parse: no cold reads, saved under the new name', async t => {
  const { root, dir } = await appFolder(t)
  const folder = join(root, 'project', '.claude')
  const before = join(folder, 'app-chats-kept.json')
  // The board before this change kept its file under the one old name, by this very parse.
  await look(await start(), dir, before)
  const board = await start()
  const keep = join(folder, board.appChatsKeptName())
  await look(board, dir, keep)
  assert.equal(board.appChatReads(), 0, 'not cold')
  const saved = await readFile(keep, 'utf8').catch(() => null)
  assert.notEqual(saved, null, 'saved under the new name at its first look')
  assert.equal(JSON.parse(saved).parse, board.PARSE_VERSION)
  // The next start reads the new one.
  const next = await start()
  await look(next, dir, keep)
  assert.equal(next.appChatReads(), 0)
  // An old file of another parse is not carried: cold, as any other version.
  await rm(keep)
  await writeFile(before, JSON.stringify({ ...JSON.parse(await readFile(before, 'utf8')), parse: 'an older parser' }))
  const other = await start()
  await look(other, dir, keep)
  assert.equal(other.appChatReads(), 3, 'another parse\'s old file is not used')
})

test('B1885 (chat 1\'s review, 3): a swept file\'s .tmp leftovers go with it; those of a file that stays are left to its own sweep', async t => {
  const { root, dir } = await appFolder(t)
  const folder = join(root, 'project', '.claude')
  const board = await start()
  const old = new Date(Date.now() - 2 * board.KEPT_SWEEP_MS)
  const gone = `app-chats-kept.${'9'.repeat(16)}.json`
  const stays = `app-chats-kept.${'8'.repeat(16)}.json`
  for (const name of [gone, `${gone}.4242.0badf00d.tmp`, 'app-chats-kept.json', 'app-chats-kept.json.77.cafe.tmp', stays, `${stays}.4343.0badf00e.tmp`]) await writeFile(join(folder, name), '{}')
  for (const name of [gone, 'app-chats-kept.json']) await utimes(join(folder, name), old, old)
  await look(board, dir, join(folder, board.appChatsKeptName()))
  const left = (await readdir(folder)).filter(name => name.startsWith('app-chats-kept')).sort()
  assert.deepEqual(left, [board.appChatsKeptName(), stays, `${stays}.4343.0badf00e.tmp`].sort())
})
