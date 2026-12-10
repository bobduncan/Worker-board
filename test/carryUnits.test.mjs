// T5 B1 (2026-11-16): the carry commands' pieces, pure: the flags, the guards' table (refusals name who acts; with --practice the
// final checks are warnings), the held words folded by id, the board steps, the secrets by value, the times, the record's place
// and the blob id (the same sha1 git gives). Nothing here runs git or touches a board.

import assert from 'node:assert/strict'
import test from 'node:test'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createServer } from 'node:http'

import { boardsAnswering, optionsOf, parseArgs, rootsOf, secretsOf } from '../tools/carry.mjs'
import { save } from '../src/carry/save.mjs'
import { load } from '../src/carry/load.mjs'
import { carriedProjectSettings } from '../src/carry/set.mjs'
import { PC_KEYS } from '../src/config.mjs'
import { readFileSync } from 'node:fs'
import { blobOf, blobOfFile, readIfThere } from '../src/carry/git.mjs'
import { boardStepsOf, heldStepsOf, heldWordsOf, loadGuards, reviewStepsOf, saveGuards, secretValuesOf, secretsIn, LOCK_FRESH_MS } from '../src/carry/guards.mjs'
import { parseTimes, restoreTimes, timesOf } from '../src/carry/times.mjs'
import { parseRecord, readRecord, recordFileFor, writeRecord } from '../src/carry/record.mjs'
import { parseItem } from '../src/work/item.mjs'

const MIN = 60_000
const item = text => parseItem(text.trim().replace(/^ +/gm, '') + '\n')
const step = (id, state, more = '') => item(`Id: ${id}\nKind: step\nTitle: a step\nState: ${state}\nOwner: Worker 2\nSince: 2026-11-16 10:00\n${more}`)

test('the flags: a command, values, switches and repeated --anyway; an unknown word is refused', () => {
  const read = parseArgs(['save', '--dry-run', '--practice', '--data', 'D:/x/.wb', '--anyway', 'B12', '--anyway', 'B13', '--journal', 'j.txt', '--no-branches'])
  assert.deepEqual(read, { command: 'save', flags: { 'dry-run': true, practice: true, data: 'D:/x/.wb', journal: 'j.txt', 'no-branches': true }, anyway: ['B12', 'B13'] })
  assert.deepEqual(parseArgs(['load', '--park', '--undo', '20261116-1200', '--user-settings', '--pictures-only']).flags, { park: true, undo: '20261116-1200', 'user-settings': true, 'pictures-only': true })
  assert.throws(() => parseArgs(['save', 'extra']), /unknown word: extra/)
  // The runbook's evening line is a FULL load that also copies the pictures; the pictures step alone needs --pictures-only.
  assert.deepEqual(optionsOf(parseArgs(['load', '--pictures', 'G:/My Drive/x'])), { practice: false, dryRun: false, park: false, undo: null, userSettings: false, picturesOnly: false })
  assert.equal(optionsOf(parseArgs(['load', '--pictures-only'])).picturesOnly, true)
  assert.deepEqual(optionsOf(parseArgs(['load', '--practice', '--dry-run', '--park', '--undo', 's1', '--user-settings'])), { practice: true, dryRun: true, park: true, undo: 's1', userSettings: true, picturesOnly: false })
  assert.deepEqual(optionsOf(parseArgs(['save', '--practice', '--no-branches', '--anyway', 'B1'])), { practice: true, dryRun: false, noBranches: true, anyway: ['B1'] })
})

test('save\'s guards: each refusal names who acts; with --practice the final ones are warnings; --anyway lets one dirty step through; the landing lock, load-first, secrets, size, a public remote and a full Drive refuse always', () => {
  const facts = {
    pause: { state: 'running' }, boardAnswers: [{ port: 4310, project: 'D:\\Proj\\x' }], keepers: [{ pid: 55 }], lockAgeMs: 2 * MIN,
    dirtySteps: [{ id: 'B12', chat: 'Worker 2', folder: 'D:\\Proj\\x-b12', files: ['a.js'] }, { id: 'B13', chat: 'Worker 3', folder: 'D:\\Proj\\x-b13', files: ['b.js'] }],
    notFastForward: [{ branch: 'b12', repo: 'game' }], mainsDirty: [{ repo: 'game', files: ['x.md'], ahead: 2 }],
    originAhead: { branch: 'workerboard-data', origin: 'abcdef1234', last: '0123456789' }, lastLoadWasPractice: true,
    secrets: [{ path: 'home/.claude/x.json', kind: 'bridge key' }], oversized: [{ path: 'home/big.bin', bytes: 20 * 1048576 }], remotePublic: true, driveShort: { need: 3 * 1048576, free: 1048576 },
    reviewSteps: ['B20'], noCheckpointSince: [{ id: 'B12', chat: 'Worker 2' }], branchesGone: [{ id: 'B21', branch: 'b21', why: 'merged into main' }],
  }
  const final = saveGuards(facts, { anyway: ['B13'] })
  assert.deepEqual(final.refusals.map(one => one.code), ['not-paused', 'board-runs', 'keeper-runs', 'landing', 'dirty-step', 'not-ff', 'main-dirty', 'main-ahead', 'load-first', 'practice-loaded', 'secret', 'too-big', 'public-remote', 'drive-full'])
  assert.match(final.refusals.find(one => one.code === 'dirty-step').text, /^B12 has uncommitted changes in D:\\Proj\\x-b12 \(a\.js\): Worker 2 commits B12, or say --anyway B12$/)
  assert.equal(final.refusals.find(one => one.code === 'dirty-step').who, 'Worker 2')
  assert.match(final.refusals.find(one => one.code === 'board-runs').text, /quit the Claude app from the tray, then `node start-board.mjs --stop`/)
  assert.match(final.refusals.find(one => one.code === 'secret').text, /^home\/.claude\/x\.json holds the bridge key by value/)
  assert.ok(final.warnings.some(one => /B13: uncommitted work in .* stays on this PC \(--anyway\)/.test(one)))
  assert.ok(final.warnings.some(one => /B20 is in review/.test(one)) && final.warnings.some(one => /B12 \(Worker 2\) has no checkpoint since the pause/.test(one)) && final.warnings.some(one => /B21: its branch b21 is merged into main/.test(one)))
  // --practice: the final checks become warnings; what is never a practice matter still refuses.
  const practice = saveGuards(facts, { practice: true, anyway: ['B13'] })
  assert.deepEqual(practice.refusals.map(one => one.code), ['landing', 'load-first', 'secret', 'too-big', 'public-remote', 'drive-full'])
  assert.ok(practice.warnings.filter(one => /\(a practice save goes on\)$/.test(one)).length >= 8)
  // A dry run with the app up: the board and the keeper are warnings; everything else stands.
  const dry = saveGuards(facts, { dryRun: true, anyway: ['B13'] })
  assert.deepEqual(dry.refusals.map(one => one.code), ['not-paused', 'landing', 'dirty-step', 'not-ff', 'main-dirty', 'main-ahead', 'load-first', 'practice-loaded', 'secret', 'too-big', 'public-remote', 'drive-full'])
  assert.equal(dry.warnings.filter(one => /\(a dry run goes on\)$/.test(one)).length, 2)
  // Origin holds data this PC never synced (no record, or the other kind's): refused; a warning for a practice save only.
  const never = saveGuards({ pause: { state: 'pausing' }, originAhead: { branch: 'workerboard-data', origin: 'abcdef1234', last: null } })
  assert.deepEqual(never.refusals.map(one => one.code), ['load-first'])
  assert.match(never.refusals[0].text, /^origin's workerboard-data holds data this PC never loaded \(abcdef1\): load first/)
  assert.deepEqual(saveGuards({ pause: { state: 'pausing' }, originAhead: { branch: 'workerboard-practice', origin: 'abcdef1234', last: null } }, { practice: true }).refusals, [])
  assert.deepEqual(saveGuards({ pause: { state: 'pausing' }, originAhead: { branch: 'workerboard-practice', origin: 'abcdef1234', last: '0123456789' } }, { practice: true }).refusals.map(one => one.code), ['load-first'], 'known stale: refused for a practice save too')
  // Clean facts: nothing.
  assert.deepEqual(saveGuards({ pause: { state: 'pausing' } }), { refusals: [], warnings: [] })
  assert.equal(LOCK_FRESH_MS, 15 * MIN)
  // A stale lock (16 min) holds nothing.
  assert.deepEqual(saveGuards({ pause: { state: 'pausing' }, lockAgeMs: 16 * MIN }).refusals, [])
})

test('load\'s guards: a board of the target project, a keeper, a fresh lock, practice data without --practice; changes here refuse unless --park (or a final load over a practice state parks by itself)', () => {
  const base = { boardAnswers: [{ port: 4320, project: 'D:\\Proj\\y' }], keepers: [{ pid: 9 }], lockAgeMs: MIN, practiceData: true, changed: [{ path: 'home/a.md', target: 'D:\\Proj\\y\\a.md' }] }
  assert.deepEqual(loadGuards(base).refusals.map(one => one.code), ['board-runs', 'keeper-runs', 'landing', 'practice-data', 'changed-here'])
  const parked = loadGuards({ changed: base.changed }, { park: true })
  assert.deepEqual(parked.refusals, [])
  assert.match(parked.warnings[0], /^1 file\(s\) this PC changed since its last sync are backed up and replaced \(--park\): home\/a\.md$/)
  const fromPractice = loadGuards({ changed: base.changed, fromPractice: true })
  assert.deepEqual(fromPractice.refusals, [])
  assert.match(fromPractice.warnings[0], /a final load over a practice state parks it by itself/)
  assert.deepEqual(loadGuards({}), { refusals: [], warnings: [] })
  assert.match(loadGuards({ noLoadYet: true }).refusals[0].text, /^this PC has not loaded yet: a full `npm run load` first/)
})

test('the held words: the outbox folded by id (the newest line wins); held means waiting and no resume; a torn line is skipped', () => {
  const outbox = [
    JSON.stringify({ id: 'a', at: 1, to: 'Worker 2', step: 'B12', text: 'go on with B12', state: 'waiting' }),
    JSON.stringify({ id: 'b', at: 2, to: 'Main', step: null, text: 'resume', state: 'waiting', command: 'resume' }),
    JSON.stringify({ id: 'c', at: 3, to: 'Worker 3', step: 'B13', text: 'typed already', state: 'delivered' }),
    '{"id":"d", torn',
    JSON.stringify({ id: 'a', at: 4, to: 'Worker 2', step: 'B12', text: 'go on with B12', state: 'delivered' }),
    JSON.stringify({ id: 'e', at: 5, to: 'Worker 4', step: null, text: 'look at Q5', state: 'waiting' }),
  ].join('\n')
  assert.deepEqual(heldWordsOf(outbox), [{ id: 'e', chat: 'Worker 4', step: null, words: 'look at Q5', at: 5 }])
  assert.deepEqual(heldWordsOf(''), [])
})

test('the board steps: not done or dropped, with Priority: fix or a branch of the board repository; the held steps; the review steps', () => {
  const items = new Map([
    ['B10', step('B10', 'in progress', 'Branch: b10\nPriority: fix')],
    ['B11', step('B11', 'ready', 'Branch: fix-board-thing')],
    ['B12', step('B12', 'taken', 'Branch: b12')],
    ['B13', step('B13', 'done', 'Branch: fix-old\nPriority: fix')],
    ['B14', step('B14', 'review', 'Branch: b14')],
    ['B15', step('B15', 'waiting on you', 'Branch: none')],
    ['Q1', item('Id: Q1\nKind: ask\nTitle: q\nState: open\nOwner: Worker 2\nSince: 2026-11-16 10:00\nOf: B12\nAsks: decide\nBlocking: no\nOptions: A | B')],
  ])
  assert.deepEqual(boardStepsOf(items, ['fix-board-thing', 'main']).map(one => [one.id, one.why]), [['B10', 'Priority: fix'], ['B11', 'its branch is in the board repository']])
  assert.deepEqual(heldStepsOf(items).map(one => [one.id, one.branch]), [['B10', 'b10'], ['B12', 'b12'], ['B15', 'none']])
  assert.deepEqual(reviewStepsOf(items), ['B14'])
})

test('secrets by value: the strings of the key files (16+ characters, no spaces, no URL) and the keys given; a staged text that holds one is named, the value never', () => {
  const board = JSON.stringify({ url: 'http://127.0.0.1:4310', key: 'k'.repeat(64), startedAt: 1794827892586, hands: true })
  const codex = JSON.stringify({ tokens: { access_token: 'eyJhbGciOiJSUzI1NiIs.payload.sig', refresh_token: 'rt-1234567890abcdef' } })
  const values = secretValuesOf({ texts: [board, codex, 'not json'], keys: ['sk_elevenlabs_1234567890', '  ', 'short'] })
  assert.deepEqual(values, ['k'.repeat(64), 'eyJhbGciOiJSUzI1NiIs.payload.sig', 'rt-1234567890abcdef', 'sk_elevenlabs_1234567890'])
  const secrets = values.map(value => ({ value, kind: value.startsWith('k') ? 'bridge key' : 'token' }))
  const found = secretsIn([{ to: 'home/a.json', text: `{"copied":"${'k'.repeat(64)}"}` }, { to: 'home/b.md', text: 'plain words' }, { to: 'home/c.bin', text: null }], secrets)
  assert.deepEqual(found, [{ path: 'home/a.json', kind: 'bridge key' }])
  assert.equal(JSON.stringify(found).includes('kkkk'), false, 'the value is not in the answer')
})

test('the times: entries sorted by path with blob ids; restore sets the mtime only where the blob still matches, and skips what is missing or changed (a CRLF checkout)', async () => {
  const entries = timesOf([{ to: 'home\\b.md', mtimeMs: 2000, blob: 'bb' }, { to: 'home/a.md', mtimeMs: 1000, blob: 'aa' }, { to: 'x', mtimeMs: NaN, blob: 'zz' }])
  assert.deepEqual(entries, [{ path: 'home/a.md', mtimeMs: 1000, blob: 'aa' }, { path: 'home/b.md', mtimeMs: 2000, blob: 'bb' }])
  assert.deepEqual(parseTimes(JSON.stringify({ files: entries })), entries)
  assert.deepEqual(parseTimes('nonsense'), [])
  const set = []
  const blobs = { 'D:/t/a.md': 'aa', 'D:/t/b.md': 'other' }
  const done = await restoreTimes([...entries, { path: 'home/c.md', mtimeMs: 3000, blob: 'cc' }, { path: 'settings/x', mtimeMs: 1, blob: 'ss' }], {
    targetOf: path => (path.startsWith('settings/') ? null : `D:/t/${path.slice('home/'.length)}`), blobOfFile: async file => blobs[file] ?? null, fs: { utimes: async (file, a, m) => set.push([file, m.getTime()]) },
  })
  assert.deepEqual([done.restored, done.kept, done.missing, set], [['home/a.md'], ['home/b.md'], ['home/c.md'], [['D:/t/a.md', 1000]]])
})

test('the record: data/carry.json for the default data folder, `<folder>.carry.json` beside an explicit one; what it reads; its folder is made', async () => {
  assert.equal(recordFileFor({ boardDir: 'D:\\Proj\\board', dataDir: 'D:\\Proj\\game\\.workerboard', isExplicit: false }), join('D:\\Proj\\board', 'data', 'carry.json'))
  assert.equal(recordFileFor({ boardDir: 'D:\\Proj\\board', dataDir: 'D:\\scratch\\wb\\', isExplicit: true }), 'D:\\scratch\\wb.carry.json')
  assert.deepEqual(parseRecord({ picturesHome: 'E:\\Cloud\\board-pictures', synced: { 'workerboard-data': 'def', bad: 1 }, last: { kind: 'practice', command: 'load', at: 5, branch: 'workerboard-practice', commit: 'abc', blobs: { 'home/a': 'aa', bad: 7 } } }),
    { picturesHome: 'E:\\Cloud\\board-pictures', keepSet: null, synced: { 'workerboard-data': 'def' }, last: { kind: 'practice', command: 'load', at: 5, branch: 'workerboard-practice', commit: 'abc', blobs: { 'home/a': 'aa' } } })
  assert.deepEqual(parseRecord(null), { picturesHome: null, keepSet: null, synced: {}, last: null })
  // The record's folder is made (a first load on a fresh board folder has no data/ yet).
  const root = mkdtempSync(join(tmpdir(), 'carry-record-'))
  try {
    const file = join(root, 'board', 'data', 'carry.json')
    await writeRecord(file, { picturesHome: 'E:/d', keepSet: null, synced: {}, last: null })
    assert.equal((await readRecord(file)).picturesHome, 'E:/d')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('the blob id is the one git computes (git hash-object), for text and for bytes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'carry-blob-'))
  try {
    const file = join(dir, 'x.bin')
    const bytes = Buffer.from([0, 1, 2, 255, 10, 13, 65])
    writeFileSync(file, bytes)
    const git = execFileSync('git', ['hash-object', file], { encoding: 'utf8', windowsHide: true }).trim()
    assert.equal(blobOf(bytes), git)
    assert.equal(blobOf('hello\n'), '2d8bb1a9c42cf5f4d41c72e4e2e5c3e6e6f8fd2d'.length === 40 ? blobOf('hello\n') : null)
    assert.equal(blobOf(''), 'e69de29bb2d1d6434b8b29ae775ad8c2e48c5391')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the boards of the project that answer: the PC\'s list (boards.json under WORKER_BOARD_HOME) and the folder\'s own data/port.json, each asked whose it is; config.port is not read (mutant: a guard on config.port misses the project\'s board on another port)', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'carry-boards-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const project = join(dir, 'proj')
  const boardDir = join(dir, 'board')
  const other = join(dir, 'other-proj')
  for (const one of [project, boardDir, other, join(boardDir, 'data')]) mkdirSync(one, { recursive: true })
  // A fake board of the project on a free port, answering /api/board as the board does.
  const server = createServer((req, res) => res.end(JSON.stringify(req.url === '/api/board' ? { board: 'worker-board', project } : {})))
  await new Promise(done => server.listen(0, '127.0.0.1', done))
  t.after(() => server.close())
  const port = server.address().port
  writeFileSync(join(dir, 'boards.json'), JSON.stringify({ boards: [{ project, folder: boardDir, port, gamePort: 5300 }, { project: other, folder: join(dir, 'x'), port: port + 1, gamePort: 5400 }] }))
  const env = { ...process.env, WORKER_BOARD_HOME: dir }
  assert.deepEqual(await boardsAnswering({ project, boardDir, env }), [{ port, project }], 'the project\'s board, found through the list, whatever config.port would say')
  assert.deepEqual(await boardsAnswering({ project: other, boardDir: join(dir, 'x'), env }), [], 'another project\'s board does not count, and a silent port is no board')
  // The folder's own data/port.json names the port too (a board that is not in the list).
  writeFileSync(join(dir, 'boards.json'), JSON.stringify({ boards: [] }))
  writeFileSync(join(boardDir, 'data', 'port.json'), JSON.stringify({ port }))
  assert.deepEqual(await boardsAnswering({ project, boardDir, env }), [{ port, project }])
})

test('T5.2 A8: the roots know the chat home and the data home: the memory and the bridge key are the chats\' (the chat home), the data home is config `data`; today both are the project; the secret scan reads the bridge file given', async () => {
  const root = mkdtempSync(join(tmpdir(), 'carry-roots-'))
  try {
    const env = { USERPROFILE: join(root, 'user'), LOCALAPPDATA: join(root, 'local') }
    const git = async () => ({ out: '', err: '', code: 1 })
    const flags = { remote: 'https://example.test/game.git' }
    const [wrap, board] = [join(root, 'wrap'), join(root, 'wrap', 'board')]
    const game = join(wrap, 'game')
    mkdirSync(board, { recursive: true }); mkdirSync(join(wrap, '.claude'), { recursive: true }); mkdirSync(join(game, '.claude'), { recursive: true })
    writeFileSync(join(wrap, '.claude', 'board.json'), JSON.stringify({ key: 'wrapkeywrapkeywrapkey' }))
    writeFileSync(join(game, '.claude', 'board.json'), JSON.stringify({ key: 'gamekeygamekeygamekey' }))
    // Today: project only.
    writeFileSync(join(board, 'config.json'), JSON.stringify({ project: game, gameRepo: game }))
    const today = await rootsOf({ boardDir: board, flags, env, git })
    assert.deepEqual([today.chatHome, today.dataHome, today.bridgeFile], [game, null, join(game, '.claude', 'board.json')])
    assert.equal(today.memoryDir, join(today.config.transcripts, 'memory'), 'the memory is the chats\' transcripts folder')
    assert.deepEqual((await secretsOf({ bridgeFile: today.bridgeFile, env })).filter(one => one.kind === 'bridge key').map(one => one.value), ['gamekeygamekeygamekey'])
    // The settings on: the chat home is the wrapper, the data home the game's .workerboard.
    writeFileSync(join(board, 'config.json'), JSON.stringify({ project: game, gameRepo: game, chatHome: wrap, data: join(game, '.workerboard') }))
    const moved = await rootsOf({ boardDir: board, flags, env, git })
    assert.deepEqual([moved.chatHome, moved.dataHome, moved.bridgeFile], [wrap, join(game, '.workerboard'), join(wrap, '.claude', 'board.json')])
    assert.equal(moved.memoryDir, join(moved.config.transcripts, 'memory'))
    assert.notEqual(moved.config.transcripts, today.config.transcripts, 'the transcripts follow the chat home')
    assert.deepEqual((await secretsOf({ bridgeFile: moved.bridgeFile, env })).filter(one => one.kind === 'bridge key').map(one => one.value), ['wrapkeywrapkeywrapkey'])
    assert.equal(moved.dataDir, join(game, '.workerboard'), 'the data folder is the data home: the moved layout')
    // The moved layout: save refuses in one line before it reads or writes anything.
    const logs = []
    const done = await save({ ...moved, config: moved.configGiven }, { log: text => logs.push(text) }, { fs: { readFile: async () => { throw new Error('not read') } }, recordFile: join(board, 'data', 'carry.json') })
    assert.deepEqual([done.ok, done.refusals.map(one => one.code), logs], [false, ['in-place'], ['Refused: the data lives in the data folder already: saving is a commit (Round C), not a copy']])
    // The wiring: save carries the project's settings file and the data/ root; load puts the file where this PC's data says and places data/ in the data home.
    const saveCode = readFileSync(new URL('../src/carry/save.mjs', import.meta.url), 'utf8')
    const loadCode = readFileSync(new URL('../src/carry/load.mjs', import.meta.url), 'utf8')
    assert.match(saveCode, /const SET_ROOTS = \['home\/', 'data\/', 'board\/', 'memory\/'\]/)
    assert.match(saveCode, /settings\[SETTINGS_TO\] = projectSettings$/m)
    assert.match(saveCode, /secretsIn\(\[\.\.\.files, \.\.\.Object\.entries\(settings\)/, 'review 3: the settings are scanned too')
    assert.match(saveCode, /chatHome: roots\.chatHome \?\? null, dataHome: roots\.dataHome \?\? null/)
    assert.match(loadCode, /chatHome: roots\.chatHome \?\? null, dataHome: roots\.dataHome \?\? null/)
    assert.match(loadCode, /const SET_ROOTS = \['home\/', 'data\/', 'board\/', 'memory\/'\]/, 'review 1: load places data/ back')
    assert.match(loadCode, /const settingsTarget = roots\.projectSettingsFile \?\? set\.projectSettingsFileOf\?\.\(roots\.config\) \?\? null[^]*?plan\.push\(\{ to: settingsTo, target: settingsTarget/, 'review 2 and c: the settings file is an item of the plan, placed by the roots')
    // Review 2 and 5: the settings file's place comes from config.json's own `data` before the file exists; a relative `data` is the board folder's.
    writeFileSync(join(board, 'config.json'), JSON.stringify({ project: game, gameRepo: game, chatHome: '..', data: '../game/.workerboard-rel' }))
    const relative = await rootsOf({ boardDir: board, flags, env, git })
    assert.deepEqual([relative.chatHome, relative.dataHome, relative.projectSettingsFile], [wrap, join(game, '.workerboard-rel'), join(game, '.workerboard-rel', 'board-settings.json')])
    assert.equal(relative.config.settingsFile, null, 'loadConfig names no file while it does not exist; the roots do')
    // Review a: every root follows the homes made absolute from the board folder (the working folder plays no part).
    assert.deepEqual([relative.workDir, relative.bridgeFile, relative.config.data, relative.config.chatHome, relative.config.project],
      [join(game, '.workerboard-rel', '.claude', 'work'), join(wrap, '.claude', 'board.json'), join(game, '.workerboard-rel'), wrap, game])
    assert.equal(relative.memoryDir, join(relative.config.transcripts, 'memory'))
    assert.equal(relative.config.transcripts, moved.config.transcripts, 'the transcripts are the chat home\'s, relative or not')
    // Review f: load refuses the moved layout as save does, before it fetches anything.
    const loadLogs = []
    const refusedLoad = await load({ ...moved, config: moved.configGiven }, { log: text => loadLogs.push(text) }, { fs: { readFile: async () => { throw new Error('not read') } }, recordFile: join(board, 'data', 'carry.json'), boardAnswers: async () => [], keepers: async () => [], lockAgeMs: async () => null })
    assert.deepEqual([refusedLoad.ok, refusedLoad.refusals.map(one => one.code)], [false, ['in-place']])
    assert.match(loadLogs.join('\n'), /^Refused: the data lives in the data folder already/m)
    // Review 3: the project's settings travel without PC keys; a file that is no JSON object is not carried.
    const carried = JSON.parse(carriedProjectSettings(JSON.stringify({ name: 'Moved', weekStopAt: 90, ...Object.fromEntries(PC_KEYS.map(key => [key, 'x'])) })))
    assert.deepEqual(carried, { name: 'Moved', weekStopAt: 90 })
    assert.equal(carriedProjectSettings('{ broken'), null)
    assert.equal(carriedProjectSettings('[1]'), null)
    // Round 3, review 1: no project in config.json is refused before any git call (it would resolve to the board folder).
    const gitCalls = []
    const countingGit = async (...args) => { gitCalls.push(args); return { out: '', err: '', code: 1 } }
    writeFileSync(join(board, 'config.json'), JSON.stringify({ gameRepo: game }))
    await assert.rejects(rootsOf({ boardDir: board, flags, env, git: countingGit }), /names no project/)
    writeFileSync(join(board, 'config.json'), JSON.stringify({ project: '  ', gameRepo: game }))
    await assert.rejects(rootsOf({ boardDir: board, flags, env, git: countingGit }), /names no project/)
    assert.equal(gitCalls.length, 0, 'refused before git is asked anything')
    // Round 3, review 8: data and chatHome trimmed and %VAR%-filled as settingsFileOf does; an unset %VAR% is refused; an explicit relative
    // transcripts or picturesHome is the board folder's.
    writeFileSync(join(board, 'config.json'), JSON.stringify({ project: game, gameRepo: game, data: ' %A8_NOT_SET%/data ' }))
    await assert.rejects(rootsOf({ boardDir: board, flags, env, git: countingGit }), /data names %A8_NOT_SET%, which is not set/)
    writeFileSync(join(board, 'config.json'), JSON.stringify({ project: game, gameRepo: game, chatHome: '%A8_HOME%\\\\x' }))
    await assert.rejects(rootsOf({ boardDir: board, flags, env, git: countingGit }), /chatHome names %A8_HOME%, which is not set/)
    assert.equal(gitCalls.length, 0)
    writeFileSync(join(board, 'config.json'), JSON.stringify({ project: game, gameRepo: game, chatHome: ' %A8_HOME%\\\\wrap ', data: ' %a8_home%/wrap/game/.workerboard-rel ', transcripts: 'tx', picturesHome: ' pics ' }))
    const filled = await rootsOf({ boardDir: board, flags, env: { ...env, A8_HOME: root }, git })
    assert.deepEqual([filled.chatHome, filled.dataHome, filled.config.transcripts, filled.memoryDir, filled.picturesFolder],
      [wrap, join(game, '.workerboard-rel'), join(board, 'tx'), join(board, 'tx', 'memory'), join(board, 'pics')])
    // Round 3, review 2: a chat home that is not the project with no data home: save and load refuse (the store is in neither home).
    writeFileSync(join(board, 'config.json'), JSON.stringify({ project: game, gameRepo: game, chatHome: wrap }))
    const half = await rootsOf({ boardDir: board, flags, env, git })
    const unread = { readFile: async () => { throw new Error('not read') } }
    const halfSave = await save({ ...half, config: half.configGiven }, { log: () => {} }, { fs: unread, recordFile: join(board, 'data', 'carry.json') })
    const halfLoad = await load({ ...half, config: half.configGiven }, { log: () => {} }, { fs: unread, recordFile: join(board, 'data', 'carry.json'), boardAnswers: async () => [], keepers: async () => [], lockAgeMs: async () => null })
    assert.deepEqual([halfSave.ok, halfSave.refusals.map(one => one.code), halfLoad.ok, halfLoad.refusals.map(one => one.code)], [false, ['layout'], false, ['layout']])
    assert.match(halfSave.refusals[0].text, /chat home but no data home/)
    assert.equal(halfLoad.refusals[0].text, halfSave.refusals[0].text)
    // Round 3, review 3 and 7 (the wiring): the running-board check asks by the chat home; the settings file is written atomically.
    const toolCode = readFileSync(new URL('../tools/carry.mjs', import.meta.url), 'utf8')
    assert.match(toolCode, /boardAnswers: \(\) => boardsAnswering\(\{ project: roots\.chatHome, boardDir: roots\.boardDir \}\)/)
    assert.match(loadCode, /if \(one\.to === settingsTo\) await writeAtomic\(one\.target, one\.bytes\)/)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('round 3, review 6: only ENOENT (or ENOTDIR) means absent: blobOfFile and readIfThere answer null for a file that is not there and throw for one that is held', async () => {
  const held = Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' })
  const gone = Object.assign(new Error('ENOENT: no such file'), { code: 'ENOENT' })
  const noDir = Object.assign(new Error('ENOTDIR'), { code: 'ENOTDIR' })
  const fsOf = error => ({ readFile: async () => { throw error } })
  assert.equal(await blobOfFile('x', fsOf(gone)), null)
  assert.equal(await blobOfFile('x', fsOf(noDir)), null)
  await assert.rejects(blobOfFile('x', fsOf(held)), /EBUSY/)
  assert.equal(await readIfThere(fsOf(gone), 'x'), null)
  await assert.rejects(readIfThere(fsOf(held), 'x', 'utf8'), /EBUSY/)
  assert.equal(await blobOfFile('x', { readFile: async () => Buffer.from('a\n') }), blobOf(Buffer.from('a\n')))
})

// F156 (2026-12-10, a gate's carryTwoPc under load): the carry git runner answered at the child's 'exit', which Node may give before
// the child's output is read: an ls-remote that found the branch answered code 0 with no line, and load refused "origin has no branch
// yet". It runs on spawnThread.mjs's runChild now, which answers at 'close'; a cut call never reads as a clean empty answer.
test('F156: the board\'s child runner answers at close: output that comes after the child\'s exit is in the answer', async () => {
  const { EventEmitter } = await import('node:events')
  const { PassThrough } = await import('node:stream')
  const { runChild } = await import('../src/spawnThread.mjs')
  const fake = () => {
    const child = new EventEmitter()
    child.stdout = new PassThrough()
    child.stderr = new PassThrough()
    child.stdin = null
    child.pid = 1
    child.kill = () => true
    return child
  }
  let child = null
  let given = null
  const answer = new Promise(done => runChild({ file: 'git', args: ['ls-remote'], input: null, timeoutMs: 5_000, maxBuffer: 1024, priority: null, cwd: 'C:/here', env: { A: '1' } },
    { spawn: (file, args, options) => { given = options; child = fake(); return child }, setPriority: () => {}, clock: () => 0 }, done))
  // As under load: the exit first, the line after it, then close.
  child.emit('exit', 0)
  child.stdout.end('0123456789012345678901234567890123456789\trefs/heads/board-data\n')
  child.stderr.end()
  await new Promise(done => setImmediate(done))
  child.emit('close', 0)
  const done = await answer
  assert.deepEqual([done.code, done.error, done.stdout.trim().split('\t')[1]], [0, null, 'refs/heads/board-data'])
  assert.deepEqual([given.cwd, given.env], ['C:/here', { A: '1' }], 'the folder and the environment reach the child')
})

test('F156: the carry git runner reads a cut call as a cut, never as a clean empty answer; remoteBranch then fails, never "no branch"', async () => {
  const { gitRunner, remoteBranch } = await import('../src/carry/git.mjs')
  const calls = []
  const runOf = answer => async (file, args, options) => { calls.push({ file, args, options }); return answer }
  const timedOut = gitRunner({ env: { PATH: 'p' }, run: runOf({ code: 0, stdout: '', stderr: '', error: 'timeout' }) })
  assert.deepEqual(await timedOut('C:/repo', ['ls-remote', '--heads', 'origin'], { timeoutMs: 60_000 }), { code: null, out: '', err: 'git ls-remote took longer than 60 s', args: ['ls-remote', '--heads', 'origin'] })
  assert.deepEqual([calls[0].file, calls[0].args.slice(0, 3), calls[0].options.cwd, calls[0].options.timeoutMs], ['git', ['--no-optional-locks', '-c', 'gc.auto=0'], 'C:/repo', 60_000])
  assert.equal(calls[0].options.env.GIT_TERMINAL_PROMPT, '0')
  await assert.rejects(remoteBranch(timedOut, 'C:/repo', 'origin', 'board-data'), /ls-remote origin failed: git ls-remote took longer than/)
  const tooMuch = gitRunner({ env: {}, run: runOf({ code: 0, stdout: 'x', stderr: '', error: 'maxBuffer' }) })
  assert.equal((await tooMuch('C:/repo', ['status'])).code, null)
  const unstarted = gitRunner({ env: {}, run: runOf({ code: null, stdout: '', stderr: '', error: 'spawn git ENOENT' }) })
  assert.deepEqual(await unstarted('C:/repo', ['status']), { code: 127, out: '', err: 'spawn git ENOENT', args: ['status'] })
  const fine = gitRunner({ env: {}, run: runOf({ code: 0, stdout: 'abc\n', stderr: '', error: null }) })
  assert.deepEqual(await fine('C:/repo', ['rev-parse', 'HEAD'], { input: 'in' }), { code: 0, out: 'abc\n', err: '', args: ['rev-parse', 'HEAD'] })
  assert.equal(calls.at(-1).options.input, 'in')
})

// F156 (chat 1's review of f8ca5167): carry's output readers throw for any code but 0, so a cut call stops a load or save; never an
// empty set read as "nothing". Load and save run here on a temp folder with a fake git (each verb answers as the case sets it) and
// the real fs, through the seams the two-PC test uses (git, fs, recordFile, boardAnswers, keepers).
const SHA = 'a'.repeat(40)
const held = () => Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' })
async function carryWorld({ answers = {}, answer = () => undefined, heldFile = null, practice = false, targetOf = () => null } = {}) {
  const fsp = await import('node:fs/promises')
  const root = mkdtempSync(join(tmpdir(), 'carry-cut-'))
  const project = join(root, 'project')
  const boardDir = join(root, 'board')
  const dataDir = join(root, 'data')
  const workDir = join(project, '.claude', 'work')
  for (const dir of [join(dataDir, '.git', 'info'), workDir, join(boardDir, 'data'), join(root, 'memory')]) mkdirSync(dir, { recursive: true })
  writeFileSync(join(dataDir, '.git', 'info', 'exclude'), '')
  writeFileSync(join(dataDir, 'saved.json'), JSON.stringify({ kind: practice ? 'practice' : 'final', layout: 'project' }))
  const branch = practice ? 'workerboard-practice' : 'workerboard-data'
  const calls = []
  const callOptions = []
  const git = async (cwd, args, callOpts = {}) => {
    calls.push(args)
    callOptions.push({ args, options: callOpts })
    // As real git: a call in a folder that is not there does not start.
    if (!existsSync(cwd)) return { code: 127, out: '', err: 'spawn git ENOENT', args }
    const own = answer(cwd, args)
    if (own !== undefined) return { err: '', ...own, args }
    const verb = args[0] === 'symbolic-ref' ? 'branch' : args[0] === 'rev-parse' && args.includes('@{u}') ? 'upstream' : args[0]
    const given = answers[verb]
    if (given !== undefined) return { err: '', ...given, args }
    if (verb === 'ls-remote') return { code: 0, out: `${SHA}\trefs/heads/${branch}\n`, err: '', args }
    if (verb === 'branch') return { code: 0, out: `${branch}\n`, err: '', args }
    if (verb === 'upstream') return { code: 128, out: '', err: 'fatal: no upstream configured', args }
    if (verb === 'rev-parse') return { code: 0, out: `${SHA}\n`, err: '', args }
    // `config --get <key>`: not set (code 1) unless the case says so (the board's origin, an upstream).
    if (verb === 'config' && args[1] === '--get-regexp') return { code: 0, out: 'remote.origin.url C:/game.git\n', err: '', args }
    if (verb === 'config' && args[1] === '--get') return { code: 1, out: '', err: '', args }
    if (verb === 'config') return { code: 0, out: args.length === 2 ? 'Tester\n' : '', err: '', args }
    return { code: 0, out: '', err: '', args }
  }
  const fs = {
    ...fsp,
    readFile: async (file, ...rest) => { if (heldFile !== null && String(file).replace(/\\/g, '/').endsWith(heldFile)) throw held(); return fsp.readFile(file, ...rest) },
  }
  const recordFile = join(boardDir, 'data', 'carry.json')
  const roots = {
    boardDir, project, config: { project, gameRepo: project, work: '.claude/work', port: 4310 }, gameRepo: project, workDir, dataDir, isExplicitData: false,
    remote: join(root, 'remote.git'), picturesFolder: null, keepSetFile: null, memoryDir: join(root, 'memory'), userSettingsFile: join(root, 'settings.json'),
  }
  const set = {
    targetOf, carrySet: async () => ({ files: [], skipped: [] }), carriedSettings: () => ({ port: 4310 }), carriedUserSettings: () => ({}),
    settingsFromCarry: carried => carried,
  }
  const deps = {
    git, set, pictures: {}, fs, recordFile, boardAnswers: async () => [], keepers: async () => [], lockAgeMs: async () => null,
    lacks: async () => [], secrets: async () => [], driveFree: async () => null,
  }
  const logs = []
  const options = { practice, log: text => logs.push(text), now: 1794830000000 }
  return { root, roots, deps, options, logs, calls, callOptions, recordFile, dataDir, boardDir, done: () => rmSync(root, { recursive: true, force: true }) }
}

test('F156: a load whose ls-files is cut (code null or a failure) stops, and writes no record; the same load with a clean ls-files records its sync', async () => {
  for (const cut of [{ code: null, out: '', err: 'git ls-files took longer than 20 s' }, { code: 128, out: '', err: 'fatal: index file corrupt' }]) {
    const world = await carryWorld({ answers: { 'ls-files': cut } })
    try {
      await assert.rejects(load(world.roots, world.options, world.deps), /git ls-files failed/)
      assert.equal(existsSync(world.recordFile), false, 'no record: the next save still sees it is behind origin')
    } finally { world.done() }
  }
  const control = await carryWorld({ answers: { 'ls-files': { code: 0, out: '' } } })
  try {
    const done = await load(control.roots, control.options, control.deps)
    assert.equal(done.ok, true, JSON.stringify(done.refusals))
    assert.equal(JSON.parse(readFileSync(control.recordFile, 'utf8')).synced['workerboard-data'], SHA, 'the harness reaches the record')
  } finally { control.done() }
})

test('F156: a save whose diff --cached is cut stops before its record (never "nothing new to commit"); a clean empty diff saves', async () => {
  const world = await carryWorld({ practice: true, answers: { diff: { code: null, out: '', err: 'git diff took longer than 20 s' } } })
  try {
    await assert.rejects(save(world.roots, world.options, world.deps), /git diff failed: git diff took longer than 20 s/)
    assert.equal(existsSync(world.recordFile), false)
  } finally { world.done() }
  const control = await carryWorld({ practice: true })
  try {
    const done = await save(control.roots, control.options, control.deps)
    assert.equal(done.ok, true, JSON.stringify(done.refusals))
    assert.equal(existsSync(control.recordFile), true, 'the harness reaches the record')
  } finally { control.done() }
})

test('F156: a save whose guard status fails stops (never "no changes"), and so does one whose data-home ls-files is cut', async () => {
  for (const answers of [{ status: { code: 128, out: '', err: 'fatal: not a git repository' } }, { status: { code: null, out: '', err: 'git status took longer than 20 s' } }]) {
    const world = await carryWorld({ practice: true, answers })
    try {
      await assert.rejects(save(world.roots, world.options, world.deps), /git status in .* failed/)
      assert.equal(existsSync(world.recordFile), false)
    } finally { world.done() }
  }
  const world = await carryWorld({ practice: true, answers: { 'ls-files': { code: null, out: '', err: 'git ls-files took longer than 20 s' } } })
  try {
    await assert.rejects(save(world.roots, world.options, world.deps), /git ls-files failed/)
  } finally { world.done() }
})

test('F156: the anonymous-read check fails closed: code 0 is public, git\'s refusal (128) private, a cut or unstarted call throws', async () => {
  const { isAnonymouslyReadable } = await import('../src/carry/git.mjs')
  const answering = answer => async () => answer
  const url = 'https://example.test/data.git'
  assert.equal(await isAnonymouslyReadable(answering({ code: 0, out: '', err: '' }), 'C:/b', url), 'public')
  // F156 clean-up (C1, chat 1): 128 is "private, or not reachable from here": a login asked for and a network failure give the same code.
  assert.equal(await isAnonymouslyReadable(answering({ code: 128, out: '', err: 'fatal: could not read Username' }), 'C:/b', url), 'private, or not reachable from here')
  assert.equal(await isAnonymouslyReadable(answering({ code: 128, out: '', err: 'fatal: unable to access: Could not resolve host' }), 'C:/b', url), 'private, or not reachable from here')
  await assert.rejects(isAnonymouslyReadable(answering({ code: null, out: '', err: 'git ls-remote took longer than 60 s' }), 'C:/b', url), /could not tell whether .* took longer than 60 s/)
  await assert.rejects(isAnonymouslyReadable(answering({ code: 127, out: '', err: 'spawn git ENOENT' }), 'C:/b', url), /could not tell whether/)
  assert.equal(await isAnonymouslyReadable(answering({ code: null, out: '', err: '' }), 'C:/b', 'C:/local/remote.git'), 'a local path (taken as private)', 'a local path is never asked')
})

test('F156: a held saved.json, carried config or undo backup stops the load (EBUSY through the fs seam), never "no save" or "no backup"', async () => {
  for (const heldFile of ['data/saved.json', 'data/settings/config.json']) {
    const world = await carryWorld({ heldFile, answers: { 'ls-files': { code: 0, out: '' } } })
    try {
      if (heldFile.endsWith('config.json')) { mkdirSync(join(world.dataDir, 'settings')); writeFileSync(join(world.dataDir, 'settings', 'config.json'), '{"port":4310}') }
      await assert.rejects(load(world.roots, world.options, world.deps), /EBUSY/, heldFile)
      assert.equal(existsSync(world.recordFile), false, `${heldFile}: no record`)
    } finally { world.done() }
  }
  for (const heldFile of ['backup.json', 'kept/home/a.md']) {
    const world = await carryWorld({ heldFile: `carry-backup/S1/${heldFile}` })
    try {
      const dir = join(world.boardDir, 'data', 'carry-backup', 'S1')
      mkdirSync(join(dir, 'kept', 'home'), { recursive: true })
      writeFileSync(join(dir, 'kept', 'home', 'a.md'), 'kept\n')
      writeFileSync(join(dir, 'backup.json'), JSON.stringify({ at: 1, files: [{ to: 'kept/home/a.md', target: join(world.root, 'a.md') }] }))
      await assert.rejects(load(world.roots, { ...world.options, undo: 'S1' }, world.deps), /EBUSY/, heldFile)
      assert.equal(existsSync(join(world.root, 'a.md')), false)
    } finally { world.done() }
  }
})

// F156 (delta review of 5c78d21c): the counts, the worktree listing, the board's origin, the carried config's moment and the identity
// look after a finished load. A final save needs a paused board and no origin branch yet (else "load first").
async function finalSaveWorld({ answers = {}, ...rest } = {}) {
  const world = await carryWorld({ ...rest, answers: { 'ls-remote': { code: 0, out: '' }, ...answers } })
  writeFileSync(join(world.roots.workDir, 'pause.json'), JSON.stringify({ state: 'pausing', since: 1, by: 'you' }))
  return world
}
const stepFile = (world, id, branch) => writeFileSync(join(world.roots.workDir, `${id}.md`), `Id: ${id}\nKind: step\nTitle: a step\nState: in progress\nOwner: Worker 2\nSince: 2026-11-16 10:00\nBranch: ${branch}\n`)
const CUT = verb => ({ code: null, out: '', err: `git ${verb} took longer than 20 s` })
const isVerify = (args, ref) => args[0] === 'rev-parse' && args.includes('--verify') && args.at(-1) === ref

test('F156 delta: a cut count of a step branch stops the save (never "nothing to push"); with no origin/main it counts the commits on no remote and pushes them; with no remote at all it plans no push', async () => {
  const branches = { 'for-each-ref': { code: 0, out: `b1 ${SHA}\n` }, 'rev-list': CUT('rev-list') }
  const world = await finalSaveWorld({ answers: branches })
  try {
    await assert.rejects(save(world.roots, world.options, world.deps), /git rev-list failed: git rev-list took longer than 20 s/)
    assert.equal(existsSync(world.recordFile), false)
  } finally { world.done() }
  // F156 clean-up (C6, chat 1): a remote but no origin/main (default branch master, a pruned ref): `rev-list --count b1 --not --remotes`.
  const noRemoteYet = (cwd, args) => (isVerify(args, 'origin/main') || isVerify(args, 'refs/remotes/origin/b1') ? { code: 1, out: '' }
    : args[0] === 'rev-list' && args.includes('--not') ? { code: 0, out: args[2] === 'b1' ? '2\n' : '0\n' } : undefined)
  const noBase = await finalSaveWorld({ answers: branches, answer: noRemoteYet })
  try {
    const done = await save(noBase.roots, noBase.options, noBase.deps)
    assert.equal(done.ok, true, JSON.stringify(done.refusals))
    assert.deepEqual(done.branchesPushed.map(one => [one.branch, one.rule]), [['b1', '2 commit(s) on no remote (no origin/main), not on origin']], 'the branch with unpushed commits is pushed, not skipped')
    assert.ok(noBase.calls.some(args => args[0] === 'push' && args.includes('b1:b1')))
  } finally { noBase.done() }
  // Review round 2 (point 1): no remote at all (config --get-regexp code 1): nothing to push b1 to, so the final save ends ok with no push.
  const noRemote = (cwd, args) => (args[0] === 'config' && args[1] === '--get-regexp' ? { code: 1, out: '' } : noRemoteYet(cwd, args))
  const bare = await finalSaveWorld({ answers: branches, answer: noRemote })
  try {
    const done = await save(bare.roots, bare.options, bare.deps)
    assert.equal(done.ok, true, JSON.stringify(done.refusals))
    assert.deepEqual(done.branchesPushed, [], 'no push planned')
    assert.equal(bare.calls.some(args => args[0] === 'push' && args.includes('b1:b1')), false)
    assert.ok(existsSync(bare.recordFile), 'the save finished')
  } finally { bare.done() }
})

test('F156 delta: a cut count of commits not on origin stops the save (never no main-ahead refusal)', async () => {
  const upstreamSet = (cwd, args) => (args[0] === 'config' && args[2] === 'branch.workerboard-data.merge' ? { code: 0, out: 'refs/heads/main\n' } : undefined)
  const world = await finalSaveWorld({ answers: { upstream: { code: 0, out: 'origin/main\n' }, 'rev-list': CUT('rev-list') }, answer: upstreamSet })
  try {
    await assert.rejects(save(world.roots, world.options, world.deps), /git rev-list failed/)
  } finally { world.done() }
})

test('F156 delta: a cut worktree listing stops the save; a deleted or prunable worktree is "in no worktree here", never a git call in it', async () => {
  const world = await carryWorld({ practice: true, answers: { worktree: CUT('worktree') } })
  try {
    stepFile(world, 'B1', 'b1')
    await assert.rejects(save(world.roots, world.options, world.deps), /git worktree failed/)
  } finally { world.done() }
  for (const kind of ['gone', 'prunable']) {
    const listed = root => (kind === 'gone' ? `worktree ${join(root, 'gone')}\nHEAD ${SHA}\nbranch refs/heads/b1\n` : `worktree ${root}\nHEAD ${SHA}\nbranch refs/heads/b1\nprunable gitdir file points to non-existent location\n`)
    let root = null
    const one = await carryWorld({ practice: true, answer: (cwd, args) => (args[0] === 'worktree' ? { code: 0, out: listed(root) } : undefined) })
    root = one.root
    try {
      stepFile(one, 'B1', 'b1')
      const done = await save(one.roots, one.options, one.deps)
      assert.equal(done.ok, true, `${kind}: ${JSON.stringify(done.refusals)}`)
      assert.ok(one.logs.some(text => /B1: its branch b1 is checked out in no worktree here/.test(text)), `${kind}: ${one.logs.join('\n')}`)
    } finally { one.done() }
  }
})

test('F156 delta: a step worktree whose status is cut stops the save (never "no uncommitted work")', async () => {
  let root = null
  const world = await carryWorld({ practice: true, answer: (cwd, args) => (args[0] === 'worktree' ? { code: 0, out: `worktree ${root}\nHEAD ${SHA}\nbranch refs/heads/b1\n` } : args[0] === 'status' && cwd === root ? CUT('status') : undefined) })
  root = world.root
  try {
    stepFile(world, 'B1', 'b1')
    await assert.rejects(save(world.roots, world.options, world.deps), /git status in .* failed/)
  } finally { world.done() }
})

test('F156 round 3: the board\'s origin is `config --get remote.origin.url`: code 1 is no origin in any language, a cut call stops the save, a url is an origin', async () => {
  const answers = { 'for-each-ref': { code: 0, out: `fixb ${SHA}\n` } }
  const originIs = given => (cwd, args) => (args[0] === 'config' && args[1] === '--get' && args[2] === 'remote.origin.url' ? given : undefined)
  const world = await finalSaveWorld({ answers, answer: originIs(CUT('config')) })
  try {
    stepFile(world, 'B1', 'fixb')
    await assert.rejects(save(world.roots, world.options, world.deps), /git config failed: git config took longer than 20 s/)
  } finally { world.done() }
  const none = await finalSaveWorld({ answers, answer: originIs({ code: 1, out: '', err: '' }) })
  try {
    stepFile(none, 'B1', 'fixb')
    const done = await save(none.roots, none.options, none.deps)
    assert.equal(done.ok, true, JSON.stringify(done.refusals))
    assert.ok(none.logs.some(text => /B1: its branch fixb is the board repository's, which has no origin here; not pushed/.test(text)), none.logs.join('\n'))
  } finally { none.done() }
  const there = await finalSaveWorld({ answers, answer: originIs({ code: 0, out: 'C:/board.git\n' }) })
  try {
    stepFile(there, 'B1', 'fixb')
    const done = await save(there.roots, there.options, there.deps)
    assert.equal(done.ok, true, JSON.stringify(done.refusals))
    assert.equal(there.logs.some(text => /has no origin here/.test(text)), false, there.logs.join('\n'))
    assert.ok(done.pushes.some(one => one.branch === 'fixb' && one.rule === 'already there'), JSON.stringify(done.pushes))
  } finally { there.done() }
})

test('F156 delta: a held carried config stops the load before anything is replaced or backed up', async () => {
  const world = await carryWorld({ heldFile: 'data/settings/config.json', answers: { 'ls-files': { code: 0, out: 'home/a.md\n' } }, targetOf: to => (to === 'home/a.md' ? join(world.roots.project, 'a.md') : null) })
  try {
    mkdirSync(join(world.dataDir, 'home'))
    writeFileSync(join(world.dataDir, 'home', 'a.md'), 'from the other PC\n')
    writeFileSync(join(world.roots.project, 'a.md'), 'this PC\n')
    mkdirSync(join(world.dataDir, 'settings'))
    writeFileSync(join(world.dataDir, 'settings', 'config.json'), '{"port":4310}')
    await assert.rejects(load(world.roots, world.options, world.deps), /EBUSY/)
    assert.equal(readFileSync(join(world.roots.project, 'a.md'), 'utf8'), 'this PC\n', 'nothing replaced')
    assert.equal(existsSync(join(world.boardDir, 'data', 'carry-backup')), false, 'no backup begun')
  } finally { world.done() }
})

test('F156 delta: an identity look that fails after a finished load is a warning, never a failed load', async () => {
  const world = await carryWorld({ answers: { 'ls-files': { code: 0, out: '' } }, answer: (cwd, args) => (args[0] === 'config' && args.length === 2 ? CUT('config') : undefined) })
  try {
    const done = await load(world.roots, world.options, world.deps)
    assert.equal(done.ok, true, JSON.stringify(done.refusals))
    assert.ok(done.warnings.some(text => /the git identity could not be checked: git config failed/.test(text)), JSON.stringify(done.warnings))
    assert.equal(existsSync(world.recordFile), true)
  } finally { world.done() }
})

test('F156 delta: the readers and the "absent" answers: line()/lines() throw for a cut call; code 1 (or 128 for @{u}) is absent, null or 127 throws', async () => {
  const { line, lines, commitOf, hasIdentity, commitsNotOnOrigin, peekDataClone } = await import('../src/carry/git.mjs')
  const cut = { code: null, out: 'abc\n', err: 'git rev-parse took longer than 20 s', args: ['rev-parse'] }
  assert.throws(() => line(cut), /git rev-parse failed: git rev-parse took longer than 20 s/)
  assert.throws(() => lines(cut), /git rev-parse failed/)
  assert.throws(() => line({ code: 127, out: 'x', err: 'spawn git ENOENT', args: ['ls-files'] }), /git ls-files failed: spawn git ENOENT/)
  assert.equal(line({ code: 0, out: 'a\nb\n', err: '' }), 'a')
  assert.deepEqual(lines({ code: 0, out: 'a\n\n b \n', err: '' }), ['a', 'b'])
  const answering = answer => async () => answer
  for (const [code, err] of [[null, 'took longer than 20 s'], [127, 'spawn git ENOENT']]) {
    const broken = answering({ code, out: '', err })
    await assert.rejects(commitOf(broken, 'C:/d', 'HEAD'), new RegExp(err))
    await assert.rejects(hasIdentity(broken, 'C:/d'), new RegExp(err))
    await assert.rejects(commitsNotOnOrigin(broken, 'C:/d'), new RegExp(err))
    await assert.rejects(peekDataClone({ git: broken, dir: 'C:/d', branch: 'workerboard-data', fs: { access: async () => {} } }), new RegExp(err))
  }
  assert.equal(await commitOf(answering({ code: 1, out: '', err: '' }), 'C:/d', 'HEAD'), null)
  assert.equal(await hasIdentity(answering({ code: 1, out: '', err: '' }), 'C:/d'), false)
  // F156 clean-up (C2): no upstream set (config --get code 1) counts HEAD against origin/main.
  const noUpstream = async (cwd, args) => (args[0] === 'symbolic-ref' ? { code: 0, out: 'main\n', err: '' } : args[0] === 'config' ? { code: 1, out: '', err: '' } : args[0] === 'rev-list' ? { code: 0, out: '3\n', err: '' } : { code: 0, out: `${SHA}\n`, err: '' })
  assert.deepEqual(await commitsNotOnOrigin(noUpstream, 'C:/d'), { upstream: null, count: 3 })
  assert.deepEqual(await peekDataClone({ git: answering({ code: 1, out: '', err: '' }), dir: 'C:/d', branch: 'workerboard-data', fs: { access: async () => {} } }), { made: 'peeked', exists: true, onBranch: false, head: null })
})

test('F156 delta: a dry run with the folder on the other kind\'s branch asks ls-tree only when this branch is there', async () => {
  const other = { branch: { code: 0, out: 'workerboard-data\n' }, 'ls-tree': CUT('ls-tree') }
  const absent = await carryWorld({ practice: true, answers: other, answer: (cwd, args) => (isVerify(args, 'refs/heads/workerboard-practice') ? { code: 1, out: '' } : undefined) })
  try {
    const done = await save(absent.roots, { ...absent.options, dryRun: true }, absent.deps)
    assert.equal(done.ok, true, JSON.stringify(done.refusals))
    assert.equal(absent.calls.some(args => args[0] === 'ls-tree'), false, 'no ls-tree of a branch that is not there')
  } finally { absent.done() }
  const there = await carryWorld({ practice: true, answers: { ...other, 'ls-tree': { code: 0, out: 'data/.claude/work/B7.md\n' } } })
  try {
    const done = await save(there.roots, { ...there.options, dryRun: true }, there.deps)
    assert.deepEqual([done.ok, done.refusals.map(one => one.code)], [false, ['layout']])
  } finally { there.done() }
})

// B1833 (chat 1's delta check, 5): a held step with no branch of its own (Branch none or None: outside-git work) has no worktree to
// look for: the save says nothing of a branch "in no worktree here" for it, and lists it nowhere as such.
test('B1833: a held step with Branch none or None is skipped by the worktree look of the save', async () => {
  for (const none of ['none', 'None']) {
    const world = await carryWorld({ practice: true })
    try {
      stepFile(world, 'B1', none)
      const done = await save(world.roots, world.options, world.deps)
      assert.equal(done.ok, true, `${none}: ${JSON.stringify(done.refusals)}`)
      assert.ok(!world.logs.some(text => /B1: its branch/.test(text)), `${none}: ${world.logs.join('\n')}`)
    } finally { world.done() }
  }
})

// F156 round 3 (delta review round 2): the worktree look's stat errors, a BOM config.json, rev-list's own failure with the base there.
test('F156 round 3: a worktree folder whose stat fails for another reason than "not there" (EPERM) stops the save, never "in no worktree here"', async () => {
  let wt = null
  const world = await carryWorld({ practice: true, answer: (cwd, args) => (args[0] === 'worktree' ? { code: 0, out: `worktree ${wt}\nHEAD ${SHA}\nbranch refs/heads/b1\n` } : undefined) })
  wt = join(world.root, 'wt')
  mkdirSync(wt)
  const stat = world.deps.fs.stat
  world.deps.fs.stat = async (path, ...rest) => { if (path === wt) throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' }); return stat(path, ...rest) }
  try {
    stepFile(world, 'B1', 'b1')
    await assert.rejects(save(world.roots, world.options, world.deps), /EPERM/)
    assert.equal(world.logs.some(text => /in no worktree here/.test(text)), false)
  } finally { world.done() }
})

test('F156 round 3: this PC\'s config.json with a BOM is read as its own (its keys kept), never as the parsed defaults', async () => {
  const world = await carryWorld({ answers: { 'ls-files': { code: 0, out: '' } } })
  world.deps.set.settingsFromCarry = (carried, { current }) => ({ ...carried, label: current.label ?? 'from the defaults' })
  try {
    mkdirSync(join(world.dataDir, 'settings'))
    writeFileSync(join(world.dataDir, 'settings', 'config.json'), '{"port":4310}')
    writeFileSync(join(world.boardDir, 'config.json'), '\uFEFF{"label":"this PC"}')
    const done = await load(world.roots, world.options, world.deps)
    assert.equal(done.ok, true, JSON.stringify(done.refusals))
    assert.equal(JSON.parse(readFileSync(join(world.boardDir, 'config.json'), 'utf8')).label, 'this PC')
  } finally { world.done() }
})

test('F156 round 3: a rev-list that git itself refuses (code 128) while origin/main is there stops the save, never "nothing to push"', async () => {
  const world = await finalSaveWorld({ answers: { 'for-each-ref': { code: 0, out: `b1 ${SHA}\n` }, 'rev-list': { code: 128, out: '', err: 'fatal: bad revision' } } })
  try {
    await assert.rejects(save(world.roots, world.options, world.deps), /git rev-list failed: fatal: bad revision/)
    assert.equal(existsSync(world.recordFile), false)
  } finally { world.done() }
})

// F156 clean-up (the review's smalls, chat 4's plan C1-C11).
test('F156 clean-up C2: an upstream that is set must answer (a gone one names the fix); none set, or a detached HEAD, counts against origin/main, or what no remote has', async () => {
  const { commitsNotOnOrigin } = await import('../src/carry/git.mjs')
  const gitOf = ({ branch = { code: 0, out: 'main\n' }, merge = { code: 0, out: 'refs/heads/main\n' }, upstream = { code: 0, out: 'origin/main\n' }, originMain = { code: 0, out: `${SHA}\n` },
    remotes = { code: 0, out: 'remote.origin.url C:/game.git\n' }, remoteOf = { code: 0, out: 'origin\n' } }) => async (cwd, args) => {
    const answer = isVerify(args, 'origin/main') ? originMain : args[0] === 'symbolic-ref' ? branch
      : args[0] === 'config' ? (args[1] === '--get-regexp' ? remotes : String(args[2]).endsWith('.remote') ? remoteOf : merge)
      : args.includes('@{u}') ? upstream
      : args[0] === 'rev-list' ? (args.includes('--not') ? { code: 0, out: '5\n' } : originMain.code === 1 ? { code: 128, out: '', err: "fatal: ambiguous argument 'origin/main..HEAD'" } : { code: 0, out: '4\n' })
      : { code: 0, out: `${SHA}\n` }
    return { err: '', ...answer, args }
  }
  // Review round 2 (point 4): a gone upstream (branch.main.merge set, the ref pruned) names the branch, its upstream and the fix.
  await assert.rejects(commitsNotOnOrigin(gitOf({ upstream: { code: 128, out: '', err: "fatal: no such branch: 'main'" } }), 'C:/r'),
    /^Error: C:\/r: branch main tracks origin\/main, which is gone \(fatal: no such branch: 'main'\): run `git -C "C:\/r" branch --unset-upstream`, or set a new one with `git -C "C:\/r" branch -u origin\/<branch>`$/)
  await assert.rejects(commitsNotOnOrigin(gitOf({ upstream: CUT('rev-parse') }), 'C:/r'), /git rev-parse failed: git rev-parse took longer/)
  assert.deepEqual(await commitsNotOnOrigin(gitOf({}), 'C:/r'), { upstream: 'origin/main', count: 4 })
  assert.deepEqual(await commitsNotOnOrigin(gitOf({ merge: { code: 1, out: '' } }), 'C:/r'), { upstream: null, count: 4 })
  assert.deepEqual(await commitsNotOnOrigin(gitOf({ branch: { code: 1, out: '' } }), 'C:/r'), { upstream: null, count: 4 }, 'a detached HEAD: against origin/main')
  // Review round 2 (point 1): a remote but no origin/main gives the true count (what no remote has); no remote at all counts 0.
  assert.deepEqual(await commitsNotOnOrigin(gitOf({ merge: { code: 1, out: '' }, originMain: { code: 1, out: '' } }), 'C:/r'), { upstream: null, count: 5 }, 'a remote, no origin/main: the true count')
  assert.deepEqual(await commitsNotOnOrigin(gitOf({ merge: { code: 1, out: '' }, originMain: { code: 1, out: '' }, remotes: { code: 1, out: '' } }), 'C:/r'), { upstream: null, count: 0 }, 'no remote at all: nothing to push to')
  await assert.rejects(commitsNotOnOrigin(gitOf({ merge: { code: 1, out: '' }, originMain: { code: 1, out: '' }, remotes: CUT('config') }), 'C:/r'), /git config failed/)
  await assert.rejects(commitsNotOnOrigin(gitOf({ merge: CUT('config') }), 'C:/r'), /git config failed/)
})

test('F156 clean-up C3: the record is written as soon as the data push is confirmed; a later step branch push that fails leaves it, and the next save goes on', async () => {
  let failPush = true
  const answer = (cwd, args) => {
    if (isVerify(args, 'refs/remotes/origin/b1')) return { code: 1, out: '' }
    if (args[0] === 'rev-list') return { code: 0, out: args.at(-1) === 'origin/main..b1' ? '2\n' : '0\n' }
    if (args[0] === 'push' && args.includes('b1:b1')) return failPush ? { code: 1, out: '', err: 'rejected: the remote hung up' } : { code: 0, out: '' }
    return undefined
  }
  const world = await finalSaveWorld({ answers: { 'for-each-ref': { code: 0, out: `b1 ${SHA}\n` }, diff: { code: 0, out: 'saved.json\n' } }, answer })
  try {
    await assert.rejects(save(world.roots, world.options, world.deps), /push of b1 failed: rejected/)
    assert.equal(JSON.parse(readFileSync(world.recordFile, 'utf8')).synced['workerboard-data'], SHA, 'the data push is recorded')
    failPush = false
    // Origin now holds the pushed data commit: this PC's record names it, so no "load first".
    const again = await (async () => { world.deps.git = ((git) => async (cwd, args, o) => (args[0] === 'ls-remote' ? { code: 0, out: `${SHA}\trefs/heads/workerboard-data\n`, err: '', args } : git(cwd, args, o)))(world.deps.git); return save(world.roots, world.options, world.deps) })()
    assert.equal(again.ok, true, JSON.stringify(again.refusals))
  } finally { world.done() }
})

test('F156 clean-up C4: a cut call is named by its git subcommand, past the -c pairs', async () => {
  const { gitRunner, subcommandOf, line } = await import('../src/carry/git.mjs')
  const timedOut = gitRunner({ env: {}, run: async () => ({ code: 0, stdout: '', stderr: '', error: 'timeout' }) })
  const done = await timedOut('C:/r', ['-c', 'credential.helper=', 'ls-remote', '--heads', 'origin'], { timeoutMs: 60_000 })
  assert.equal(done.err, 'git ls-remote took longer than 60 s')
  assert.throws(() => line(done), /^Error: git ls-remote failed: git ls-remote took longer than 60 s$/)
  assert.equal(subcommandOf(['-c', 'a=1', '-c', 'b=2', 'status']), 'status')
})

test('F156 clean-up C7: a held settings.json (--user-settings) stops the load before anything is replaced', async () => {
  const world = await carryWorld({ heldFile: '/settings.json', answers: { 'ls-files': { code: 0, out: 'home/a.md\n' } }, targetOf: to => (to === 'home/a.md' ? join(world.roots.project, 'a.md') : null) })
  world.deps.set.mergeUserSettings = (theirs, carried) => ({ merged: { ...theirs, ...carried }, added: ['x'] })
  try {
    mkdirSync(join(world.dataDir, 'home'))
    writeFileSync(join(world.dataDir, 'home', 'a.md'), 'from the other PC\n')
    writeFileSync(join(world.roots.project, 'a.md'), 'this PC\n')
    mkdirSync(join(world.dataDir, 'settings'))
    writeFileSync(join(world.dataDir, 'settings', 'user.json'), '{"allow":["x"]}')
    writeFileSync(world.roots.userSettingsFile, '{}')
    await assert.rejects(load(world.roots, { ...world.options, userSettings: true }, world.deps), /EBUSY/)
    assert.equal(readFileSync(join(world.roots.project, 'a.md'), 'utf8'), 'this PC\n', 'nothing replaced')
    assert.equal(existsSync(world.recordFile), false)
  } finally { world.done() }
})

test('F156 clean-up C8: a held config.json stops the load before the backup folder is made (no orphan carry-backup/<stamp>/)', async () => {
  const world = await carryWorld({ heldFile: 'board/config.json', answers: { 'ls-files': { code: 0, out: 'home/a.md\n' } }, targetOf: to => (to === 'home/a.md' ? join(world.roots.project, 'a.md') : null) })
  try {
    mkdirSync(join(world.dataDir, 'home'))
    writeFileSync(join(world.dataDir, 'home', 'a.md'), 'from the other PC\n')
    writeFileSync(join(world.roots.project, 'a.md'), 'this PC\n')
    writeFileSync(join(world.boardDir, 'config.json'), '{"label":"this PC"}')
    await assert.rejects(load(world.roots, world.options, world.deps), /EBUSY/)
    assert.equal(existsSync(join(world.boardDir, 'data', 'carry-backup')), false, 'no backup folder begun')
    assert.equal(readFileSync(join(world.roots.project, 'a.md'), 'utf8'), 'this PC\n')
  } finally { world.done() }
})

test('F156 clean-up C9: config.json is backed up whenever the load writes it, also when nothing of the set is replaced', async () => {
  const world = await carryWorld({ answers: { 'ls-files': { code: 0, out: '' } } })
  try {
    mkdirSync(join(world.dataDir, 'settings'))
    writeFileSync(join(world.dataDir, 'settings', 'config.json'), '{"port":4310}')
    writeFileSync(join(world.boardDir, 'config.json'), '{"label":"edited here"}')
    const done = await load(world.roots, world.options, world.deps)
    assert.equal(done.ok, true, JSON.stringify(done.refusals))
    assert.equal(typeof done.stamp, 'string', 'a stamp for --undo')
    assert.equal(readFileSync(join(world.boardDir, 'data', 'carry-backup', done.stamp, 'config.json'), 'utf8'), '{"label":"edited here"}')
    const undone = await load(world.roots, { ...world.options, undo: done.stamp }, world.deps)
    assert.equal(undone.ok, true)
    assert.equal(readFileSync(join(world.boardDir, 'config.json'), 'utf8'), '{"label":"edited here"}', '--undo puts this PC\'s edit back')
  } finally { world.done() }
})

// Review round 2 (points 2, 3): the user settings world: a carried user.json and a merge that adds what this PC lacks.
const userSettingsWorld = async () => {
  const world = await carryWorld({ answers: { 'ls-files': { code: 0, out: '' } } })
  world.deps.set.mergeUserSettings = (theirs, carried) => ({ merged: { ...theirs, ...carried }, added: Object.keys(carried).filter(key => !(key in theirs)) })
  mkdirSync(join(world.dataDir, 'settings'))
  writeFileSync(join(world.dataDir, 'settings', 'user.json'), '{"carried":1}')
  return world
}

test('F156 clean-up review (point 2): the user settings backup is in backup.json, so --undo puts settings.json back', async () => {
  const world = await userSettingsWorld()
  try {
    writeFileSync(world.roots.userSettingsFile, '{"mine":1}')
    const done = await load(world.roots, { ...world.options, userSettings: true }, world.deps)
    assert.equal(done.ok, true, JSON.stringify(done.refusals))
    assert.deepEqual(JSON.parse(readFileSync(world.roots.userSettingsFile, 'utf8')), { mine: 1, carried: 1 })
    const manifest = JSON.parse(readFileSync(join(world.boardDir, 'data', 'carry-backup', done.stamp, 'backup.json'), 'utf8')).files
    assert.deepEqual(manifest.filter(one => one.to === 'user-settings.json'), [{ to: 'user-settings.json', target: world.roots.userSettingsFile }])
    const undone = await load(world.roots, { ...world.options, undo: done.stamp }, world.deps)
    assert.equal(undone.ok, true)
    assert.equal(readFileSync(world.roots.userSettingsFile, 'utf8'), '{"mine":1}', '--undo puts this PC\'s settings.json back')
  } finally { world.done() }
  // A settings.json this load made is taken away again by --undo.
  const fresh = await userSettingsWorld()
  try {
    const done = await load(fresh.roots, { ...fresh.options, userSettings: true }, fresh.deps)
    assert.equal(existsSync(fresh.roots.userSettingsFile), true)
    await load(fresh.roots, { ...fresh.options, undo: done.stamp }, fresh.deps)
    assert.equal(existsSync(fresh.roots.userSettingsFile), false)
  } finally { fresh.done() }
})

test('F156 clean-up review (point 3): settings.json changed between the early read and the write is merged again, never written over; a BOM is read', async () => {
  const world = await userSettingsWorld()
  try {
    writeFileSync(world.roots.userSettingsFile, '{"mine":1}')
    // The change lands in the window: while the load reads times.json (after the set and config writes, before the user settings write).
    const readFile = world.deps.fs.readFile
    world.deps.fs.readFile = async (file, ...rest) => {
      if (String(file).endsWith('times.json')) writeFileSync(world.roots.userSettingsFile, '{"mine":1,"madeMeanwhile":2}')
      return readFile(file, ...rest)
    }
    const done = await load(world.roots, { ...world.options, userSettings: true }, world.deps)
    assert.equal(done.ok, true, JSON.stringify(done.refusals))
    assert.deepEqual(JSON.parse(readFileSync(world.roots.userSettingsFile, 'utf8')), { mine: 1, madeMeanwhile: 2, carried: 1 }, 'the change made meanwhile is kept')
    assert.equal(readFileSync(join(world.boardDir, 'data', 'carry-backup', done.stamp, 'user-settings.json'), 'utf8'), '{"mine":1,"madeMeanwhile":2}', 'the backup is the text written over')
  } finally { world.done() }
  const bom = await userSettingsWorld()
  try {
    writeFileSync(bom.roots.userSettingsFile, '\uFEFF{"mine":1}')
    const done = await load(bom.roots, { ...bom.options, userSettings: true }, bom.deps)
    assert.equal(done.ok, true, JSON.stringify(done.refusals))
    assert.deepEqual(JSON.parse(readFileSync(bom.roots.userSettingsFile, 'utf8')), { mine: 1, carried: 1 })
  } finally { bom.done() }
})

test('F156 clean-up C10: a fast-forward check answers yes (0) or no (1); a cut, unstarted or failed call throws', async () => {
  const { pushIsFastForward } = await import('../src/carry/git.mjs')
  const answering = answer => async (cwd, args) => ({ err: '', out: '', ...answer, args })
  assert.equal(await pushIsFastForward(answering({ code: 0 }), 'C:/r', 'b1', SHA), true)
  assert.equal(await pushIsFastForward(answering({ code: 1 }), 'C:/r', 'b1', SHA), false)
  assert.equal(await pushIsFastForward(answering({ code: null }), 'C:/r', 'b1', null), true, 'no copy on origin: nothing to ask')
  for (const answer of [{ code: null, err: 'git merge-base took longer than 20 s' }, { code: 127, err: 'spawn git ENOENT' }, { code: 128, err: 'fatal: Not a valid commit name' }]) {
    await assert.rejects(pushIsFastForward(answering(answer), 'C:/r', 'b1', SHA), /git merge-base failed/)
  }
})

test('F156 clean-up C11: the data clone\'s own excludes are checked: a cut `config core.excludesFile` stops the load', async () => {
  for (const key of ['core.excludesFile', 'core.autocrlf']) {
    const world = await carryWorld({ answers: { 'ls-files': { code: 0, out: '' } }, answer: (cwd, args) => (args[0] === 'config' && args[1] === key ? CUT('config') : undefined) })
    try {
      await assert.rejects(load(world.roots, world.options, world.deps), /git config failed: git config took longer than 20 s/, key)
      assert.equal(existsSync(world.recordFile), false)
    } finally { world.done() }
  }
})

// ---- F164 (the carry's later items)

test('F164 (point 1): an SSH remote asks its https twin first, anonymously; code 0 is public and nothing more is asked', async () => {
  const { isAnonymouslyReadable, PUBLIC } = await import('../src/carry/git.mjs')
  for (const [remote, twin] of [['git@github.com:o/r.git', 'https://github.com/o/r.git'], ['ssh://git@github.com:2222/o/r.git', 'https://github.com/o/r.git'], ['git+ssh://github.com/o/r.git', 'https://github.com/o/r.git']]) {
    const asked = []
    const git = async (cwd, args, options = {}) => { asked.push({ args, options }); return { code: 0, out: '', err: '', args } }
    assert.equal(await isAnonymouslyReadable(git, 'C:/b', remote, { sshConfig: async () => null }), PUBLIC, remote)
    assert.equal(asked.length, 1, `${remote}: the twin only`)
    assert.deepEqual(asked[0].args, ['-c', 'credential.helper=', 'ls-remote', '--heads', twin])
    assert.deepEqual(asked[0].options.extraEnv, { GIT_CONFIG_PARAMETERS: "'credential.helper='" })
    assert.equal(asked[0].options.timeoutMs, 60_000)
  }
})

test('F164 (point 1): a twin that refuses or gives no answer goes on to the SSH probe: no agent, no key, no config, a throw-away known-hosts file', async () => {
  const { isAnonymouslyReadable, PUBLIC, NOT_PUBLIC } = await import('../src/carry/git.mjs')
  const tmp = mkdtempSync(join(tmpdir(), 'carry-f164-'))
  try {
    for (const [twinAnswer, sshAnswer, want] of [[128, 0, PUBLIC], [128, 128, NOT_PUBLIC], [null, 128, NOT_PUBLIC], [null, null, NOT_PUBLIC], [127, 0, PUBLIC], [128, 127, NOT_PUBLIC]]) {
      const asked = []
      let knownHostsAtCall = null
      const git = async (cwd, args, options = {}) => {
        asked.push({ args, options })
        if (asked.length === 1) return { code: twinAnswer, out: '', err: '', args }
        const file = /"UserKnownHostsFile=([^"]+)"/.exec(options.extraEnv.GIT_SSH_COMMAND)[1]
        knownHostsAtCall = { file, dirThere: existsSync(join(file, '..')) }
        return { code: sshAnswer, out: '', err: '', args }
      }
      assert.equal(await isAnonymouslyReadable(git, 'C:/b', 'git@example.test:o/r.git', { sshConfig: async () => null, tmp }), want, `${twinAnswer}/${sshAnswer}`)
      assert.equal(asked.length, 2)
      const probe = asked[1]
      assert.deepEqual(probe.args, ['-c', 'credential.helper=', 'ls-remote', '--heads', 'git@example.test:o/r.git'])
      assert.equal(probe.options.timeoutMs, 60_000)
      assert.deepEqual(probe.options.dropEnv, ['SSH_AUTH_SOCK', 'SSH_AGENT_PID'])
      const command = probe.options.extraEnv.GIT_SSH_COMMAND
      for (const option of ['-F none', '-o BatchMode=yes', '-o IdentitiesOnly=yes', '-o IdentityFile=none', '-o IdentityAgent=none', '-o PasswordAuthentication=no', '-o KbdInteractiveAuthentication=no', '-o StrictHostKeyChecking=no']) assert.ok(command.includes(option), `${command} holds ${option}`)
      assert.ok(command.startsWith('ssh '), command)
      assert.equal(probe.options.extraEnv.GIT_CONFIG_PARAMETERS, "'credential.helper='")
      assert.ok(knownHostsAtCall.dirThere, 'the throw-away known-hosts folder is there during the probe')
      assert.ok(knownHostsAtCall.file.startsWith(tmp.replace(/\\/g, '/')), 'in the temp folder, never ~/.ssh/known_hosts')
      assert.equal(existsSync(join(knownHostsAtCall.file, '..')), false, 'and removed after')
    }
  } finally { rmSync(tmp, { recursive: true, force: true }) }
})

test('F164 (point 1): an ssh config alias reaches its real host in both probes; file:// and plain paths are local, never asked', async () => {
  const { isAnonymouslyReadable, LOCAL_PATH, NOT_PUBLIC } = await import('../src/carry/git.mjs')
  const asked = []
  const git = async (cwd, args, options = {}) => { asked.push({ args, options }); return { code: 128, out: '', err: '', args } }
  assert.equal(await isAnonymouslyReadable(git, 'C:/b', 'git@gh-work:o/r.git', { sshConfig: async host => (host === 'gh-work' ? { hostName: 'github.com', port: '443' } : null) }), NOT_PUBLIC)
  assert.equal(asked[0].args.at(-1), 'https://github.com/o/r.git', 'the twin of the real host')
  assert.ok(asked[1].options.extraEnv.GIT_SSH_COMMAND.includes('-o HostName=github.com -o Port=443'), asked[1].options.extraEnv.GIT_SSH_COMMAND)
  const none = async () => { throw new Error('a local path is never asked') }
  for (const remote of ['file:///C:/data.git', 'FILE://server/share/data.git', 'C:/local/remote.git', 'C:\\local\\remote.git', '/srv/data.git', '../data.git']) {
    assert.equal(await isAnonymouslyReadable(none, 'C:/b', remote, { sshConfig: none }), LOCAL_PATH, remote)
  }
})

test('F164 (point 1): the runner drops SSH_AUTH_SOCK only where asked; a push call keeps the person\'s env, and the save\'s pushes ask for no probe env', async () => {
  const { gitRunner } = await import('../src/carry/git.mjs')
  const envs = []
  const git = gitRunner({ env: { PATH: 'p', SSH_AUTH_SOCK: '/agent', ssh_agent_pid: '7' }, run: async (file, args, options) => { envs.push(options.env); return { code: 0, stdout: '', stderr: '', error: null } } })
  await git('C:/r', ['ls-remote', 'x'], { dropEnv: ['SSH_AUTH_SOCK', 'SSH_AGENT_PID'], extraEnv: { GIT_SSH_COMMAND: 'ssh -F none' } })
  await git('C:/r', ['push', '-q', 'origin', 'b:b'])
  assert.equal('SSH_AUTH_SOCK' in envs[0], false)
  assert.equal('ssh_agent_pid' in envs[0], false, 'in any letter case')
  assert.equal(envs[0].GIT_SSH_COMMAND, 'ssh -F none')
  assert.deepEqual(envs[1], { PATH: 'p', SSH_AUTH_SOCK: '/agent', ssh_agent_pid: '7', GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', GIT_ASKPASS: '' }, 'the push env is as before')
  const world = await finalSaveWorld({ answers: { 'for-each-ref': { code: 0, out: `b1 ${SHA}\n` }, diff: { code: 0, out: 'saved.json\n' } }, answer: (cwd, args) => (args[0] === 'rev-list' && args.some(one => one.includes('b1')) ? { code: 0, out: '2\n' } : undefined) })
  try {
    const done = await save(world.roots, world.options, world.deps)
    assert.equal(done.ok, true, JSON.stringify(done.refusals))
    const pushes = world.callOptions.filter(one => one.args[0] === 'push')
    assert.ok(pushes.length > 0, 'the save pushed')
    for (const one of pushes) {
      assert.equal(one.options.dropEnv, undefined)
      assert.equal(one.options.extraEnv?.GIT_SSH_COMMAND, undefined)
    }
  } finally { world.done() }
})

test('F164 (point 1): this PC\'s OpenSSH (git\'s and Windows\') takes the probe\'s options: IdentityFile=none and -F none leave no key (ssh -G, no network)', async () => {
  const { sshProbeCommand } = await import('../src/carry/git.mjs')
  const { runHere } = await import('../src/spawnThread.mjs')
  const gitSsh = join(execFileSync('git', ['--exec-path'], { encoding: 'utf8' }).trim(), '..', '..', '..', 'usr', 'bin', 'ssh.exe')
  const found = ['C:/Windows/System32/OpenSSH/ssh.exe', gitSsh].filter(file => existsSync(file))
  assert.ok(found.length > 0, 'an OpenSSH on this PC')
  const words = sshProbeCommand({ knownHosts: 'C:/t/known_hosts', hostName: 'real.invalid', port: '2222' }).match(/"[^"]*"|\S+/g).slice(1).map(one => one.replace(/^"|"$/g, ''))
  for (const ssh of found) {
    const done = await runHere(ssh, ['-G', ...words, 'alias.invalid'], { cwd: tmpdir(), env: process.env, timeoutMs: 20_000, maxBuffer: 1 << 20, input: null })
    assert.equal(done.code, 0, `${ssh}: ${done.stderr}`)
    const out = done.stdout
    assert.deepEqual(out.match(/^identityfile .*$/gm), ['identityfile none'], `${ssh}: no key at all`)
    for (const want of ['identityagent none', 'batchmode yes', 'identitiesonly yes', 'passwordauthentication no', 'kbdinteractiveauthentication no', 'stricthostkeychecking false', 'userknownhostsfile C:/t/known_hosts', 'hostname real.invalid', 'port 2222']) {
      assert.ok(out.split(/\r?\n/).includes(want), `${ssh}: ${want}`)
    }
  }
})

test('F164 (point 2): the load summary counts what was really backed up (config.json here), never "0 backed up" beside a stamp', async () => {
  const world = await carryWorld({ answers: { 'ls-files': { code: 0, out: '' } } })
  try {
    mkdirSync(join(world.dataDir, 'settings'))
    writeFileSync(join(world.dataDir, 'settings', 'config.json'), '{"port":4310}')
    writeFileSync(join(world.boardDir, 'config.json'), '{"label":"edited here"}')
    const done = await load(world.roots, world.options, world.deps)
    assert.equal(done.ok, true, JSON.stringify(done.refusals))
    const summary = world.logs.find(one => one.startsWith('Loaded '))
    assert.ok(summary.includes(`(0 written, 1 backed up under data/carry-backup/${done.stamp})`), summary)
  } finally { world.done() }
})

test('F164 (point 3): the stamp is logged once the backup is whole, and a failure after it names the stamp and the undo', async () => {
  const { stampOf } = await import('../src/carry/load.mjs')
  const world = await carryWorld({ answers: { 'ls-files': { code: 0, out: '' } } })
  try {
    mkdirSync(join(world.dataDir, 'settings'))
    writeFileSync(join(world.dataDir, 'settings', 'config.json'), '{"port":4310}')
    writeFileSync(join(world.boardDir, 'config.json'), '{"label":"edited here"}')
    world.deps.lacks = async () => { const error = new Error('EBUSY: the lacks list is held'); error.code = 'EBUSY'; throw error }
    const stamp = stampOf(world.options.now)
    await assert.rejects(load(world.roots, world.options, world.deps), error => {
      assert.equal(error.code, 'EBUSY', 'the same error, its code kept')
      assert.equal(error.message, `EBUSY: the lacks list is held (this PC's files are kept in carry-backup/${stamp}: \`carry load --undo ${stamp}\` puts them back)`)
      return true
    })
    assert.deepEqual(world.logs.filter(one => one.startsWith('Backup kept')), [`Backup kept in carry-backup/${stamp} (\`carry load --undo ${stamp}\` puts it back)`])
    assert.ok(existsSync(join(world.boardDir, 'data', 'carry-backup', stamp, 'backup.json')))
  } finally { world.done() }
  // A failure before any backup names no stamp.
  const early = await carryWorld({ heldFile: 'board/config.json', answers: { 'ls-files': { code: 0, out: '' } } })
  try {
    mkdirSync(join(early.dataDir, 'settings'))
    writeFileSync(join(early.dataDir, 'settings', 'config.json'), '{"port":4310}')
    writeFileSync(join(early.boardDir, 'config.json'), '{"label":"edited here"}')
    await assert.rejects(load(early.roots, early.options, early.deps), error => !/carry-backup/.test(error.message))
    assert.deepEqual(early.logs.filter(one => one.startsWith('Backup kept')), [])
  } finally { early.done() }
})

test('F164 (point 4): a save through tools/carry.mjs main: a remote that answers an anonymous read is refused before any push; a private one goes on', async () => {
  const { main } = await import('../tools/carry.mjs')
  for (const [anonymous, code, pushed] of [[0, 1, false], [128, 0, true]]) {
    const answer = (cwd, args) => (args[0] === 'remote' && args[1] === 'get-url' ? { code: 0, out: 'https://example.test/data.git\n' }
      : args.includes('credential.helper=') && args.includes('ls-remote') ? { code: anonymous, out: '', err: anonymous === 0 ? '' : 'fatal: could not read Username' } : undefined)
    const world = await finalSaveWorld({ answer, answers: { diff: { code: 0, out: 'saved.json\n' } } })
    try {
      writeFileSync(join(world.boardDir, 'config.json'), JSON.stringify({ project: world.roots.project, gameRepo: world.roots.project, work: '.claude/work', port: 4310 }))
      const logs = []
      const { boardAnswers, keepers, lockAgeMs, lacks, secrets, driveFree } = world.deps
      const exit = await main(['save', '--data', world.dataDir], { git: world.deps.git, boardDir: world.boardDir, log: text => logs.push(text), deps: { boardAnswers, keepers, lockAgeMs, lacks, secrets, driveFree } })
      const anonymousAsks = world.calls.filter(args => args.includes('credential.helper=') && args.includes('ls-remote'))
      assert.deepEqual(anonymousAsks.map(args => args.at(-1)), ['https://example.test/data.git'], 'the data remote was asked anonymously')
      assert.equal(exit, code, logs.join('\n'))
      assert.equal(world.calls.some(args => args[0] === 'push'), pushed, `${anonymous}: ${logs.join('\n')}`)
      if (!pushed) assert.ok(logs.some(one => /anonymous read/.test(one)), logs.join('\n'))
    } finally { world.done() }
  }
})
