// F151: test/liveBoard.mjs, the guard of a board test that stops or starts "this folder's" board: a main checkout skips the case with
// one line, a running board of the folder (keeperStart's isBoardOf) or a failed look refuses it, and a worktree or a temp copy goes on.
// And startBoard.test.mjs's --stop case asks it first (chat 1's review of 2026-12-10: .claude/plans/review-f151-2026-12-10.md).
import '../src/gitEnv.mjs' // first (F125)
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { codeOf } from './boardStarts.mjs'
import { commandLinesOf, gitDirsOf, liveBoardOf, LOOK, refuseOnLiveBoard } from './liveBoard.mjs'
import { sharedPs } from './psHost.mjs'
import { tempDir } from './tempDir.mjs'

const windows = { skip: process.platform !== 'win32' ? 'Windows only' : false }
const git = (dir, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.test', '-C', dir, ...args], { encoding: 'utf8', windowsHide: true })
const answer = lines => `ok ${JSON.stringify(lines)}`
const none = async () => answer([])

/** A made-up repository with a server.mjs, and a worktree of it: `{ root, main, tree }`. */
async function repos(t) {
  const root = await tempDir(t, 'live-board-')
  const main = join(root, 'main')
  git(root, 'init', '-q', '-b', 'main', main)
  await writeFile(join(main, 'server.mjs'), '\n')
  git(main, 'add', '-A')
  git(main, 'commit', '-q', '-m', 'a')
  const tree = join(root, 'tree')
  git(main, 'worktree', 'add', '-q', '--detach', tree)
  return { root, main, tree }
}

test('a main checkout skips; its worktree and a folder in no repository go on, unless a board of theirs runs', async t => {
  const { root, main, tree } = await repos(t)
  const looks = []
  const look = async command => { looks.push(command); return answer([]) }
  assert.match((await liveBoardOf(main, { look })).skip, /is a main checkout/)
  assert.equal(looks.length, 0, 'a main checkout skips before any look')
  assert.equal(await liveBoardOf(tree, { look }), null)
  assert.equal(await liveBoardOf(root, { look }), null, 'a folder in no repository (a temp copy)')
  assert.equal(gitDirsOf(root), null)
  assert.equal(looks[0], LOOK)
  // A board of the worktree runs: its keeper and child are counted, a demo, a history copy and another folder's board are not.
  const server = join(tree, 'server.mjs')
  const lines = [
    `"C:\\Program Files\\nodejs\\node.exe" "${server}" --log`,
    `"C:\\Program Files\\nodejs\\node.exe" ${server}`,
    `node "${server}" --demo --port 5000`,
    `node "${server}" --history-from x`,
    `node "${join(tree + '-b1715', 'server.mjs')}"`,
    'node C:\\elsewhere\\tools\\test.mjs',
  ]
  assert.match((await liveBoardOf(tree, { look: async () => answer(lines) })).refuse, /a board of .* runs \(2 node processes\)/)
  assert.equal(await liveBoardOf(tree, { look: async () => answer(lines.slice(2)) }), null)
})

test('review small 2: a failed or unreadable look refuses ("could not look"), never reads as "none runs"', async t => {
  const { tree } = await repos(t)
  for (const [look, why] of [
    [async () => 'failed Access denied', /could not look .*\(failed Access denied\)/],
    [async () => '0', /could not look .*\(0\)/],
    [async () => 'ok {not json', /could not look/],
    [async () => '', /could not look .*\(no answer\)/],
    [async () => { throw new Error('PowerShell failed: boom') }, /could not look .*\(PowerShell failed: boom\)/],
  ]) assert.match((await liveBoardOf(tree, { look })).refuse, why)
  assert.deepEqual(commandLinesOf('ok "one"'), ['one'], 'one process: PowerShell gives a string')
  assert.deepEqual(commandLinesOf('ok []\r\n'), [])
})

test('review small 1: the folder by its 8.3 short path is the same main checkout', windows, async t => {
  const { main } = await repos(t)
  const short = String(await sharedPs().run(`(New-Object -ComObject Scripting.FileSystemObject).GetFolder('${main.replace(/'/g, "''")}').ShortPath`)).trim()
  t.diagnostic(`short path: ${short}`)
  // The volume makes 8.3 names (C: does): otherwise this case would prove nothing.
  assert.ok(short.includes('~') && short.toLowerCase() !== main.toLowerCase(), `a short path: ${short}`)
  assert.match((await liveBoardOf(short, { look: none })).skip, /is a main checkout/)
})

test('the real look, through the shared PowerShell: it reads, and this test runner is no board', windows, async t => {
  const { tree } = await repos(t)
  const lines = commandLinesOf(await sharedPs().run(LOOK))
  assert.ok(Array.isArray(lines) && lines.some(line => line.includes('node')), 'the look lists node processes')
  assert.equal(await liveBoardOf(tree, { look: command => sharedPs().run(command) }), null)
})

test('refuseOnLiveBoard: a main checkout skips the case with one line; a refusal throws one line; else the case goes on', async () => {
  const skipped = []
  const t = { skip: line => skipped.push(line) }
  assert.equal(await refuseOnLiveBoard(t, 'C:/x/board', { gitDirs: () => ({ gitDir: 'C:/x/board/.git', common: 'C:/X/Board/.git' }), look: none }), false)
  assert.equal(skipped.length, 1)
  assert.match(skipped[0], /^Skipped \(F151\): this case stops or starts this folder's board, and .* is a main checkout .*Run it in a worktree or a temp copy\.$/)
  const tree = { gitDirs: () => ({ gitDir: 'C:/x/board/.git/worktrees/tree', common: 'C:/x/board/.git' }) }
  await assert.rejects(refuseOnLiveBoard(t, 'C:/x/tree', { ...tree, look: async () => 'failed no' }), error => {
    assert.match(error.message, /^Refused \(F151\): this case stops or starts this folder's board, and could not look .*Run it in a worktree or a temp copy\.$/)
    assert.doesNotMatch(error.message, /\n/)
    return true
  })
  assert.equal(await refuseOnLiveBoard(t, 'C:/x/tree', { ...tree, look: none }), true)
  assert.equal(skipped.length, 1)
})

test('startBoard.test.mjs: the case that runs --stop for this folder\'s board asks the guard, in code, before it starts or stops anything', () => {
  // codeOf drops the comments (review small 3: a commented-out guard must not count).
  const text = codeOf(readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'startBoard.test.mjs'), 'utf8'))
  const real = text.indexOf("runAsync('--stop')")
  assert.ok(real > 0, 'the case is there')
  const body = text.slice(text.lastIndexOf("test('", real), real)
  const guard = body.indexOf('if (!await refuseOnLiveBoard(t, dirname(SCRIPT), { look: psRun })) return')
  assert.ok(guard > 0, 'the guard is in the same case, and the case ends when it is skipped')
  assert.ok(guard < body.indexOf('runAsync('), 'before its first start-board run')
  assert.ok(guard < body.indexOf('stop.json'), 'before it touches the stop sign')
  assert.equal(codeOf('a // refuseOnLiveBoard(x)\nb /* refuseOnLiveBoard */').includes('refuseOnLiveBoard'), false, 'codeOf drops both kinds of comment')
})
