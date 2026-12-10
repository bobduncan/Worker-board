// F151: test/liveBoard.mjs, the guard of a board test that stops or starts "this folder's" board: it refuses in a main checkout and
// where a board of the folder runs, and lets a worktree or a temp copy go on. And startBoard.test.mjs's --stop case asks it first.
import '../src/gitEnv.mjs' // first (F125)
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { gitDirsOf, liveBoardOf, refuseOnLiveBoard } from './liveBoard.mjs'
import { tempDir } from './tempDir.mjs'

const git = (dir, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.test', '-C', dir, ...args], { encoding: 'utf8', windowsHide: true })
const none = async () => '0'

test('a main checkout is live; its worktree and a folder in no repository are not, unless a board of theirs runs', async t => {
  const root = await tempDir(t, 'live-board-')
  const main = join(root, 'main')
  git(root, 'init', '-q', '-b', 'main', main)
  await writeFile(join(main, 'server.mjs'), '\n')
  git(main, 'add', '-A')
  git(main, 'commit', '-q', '-m', 'a')
  const tree = join(root, 'tree')
  git(main, 'worktree', 'add', '-q', '--detach', tree)
  const looks = []
  const look = async command => { looks.push(command); return '0' }
  assert.match(await liveBoardOf(main, { look }), /is a main checkout/)
  assert.equal(looks.length, 0, 'a main checkout refuses before any look')
  assert.equal(await liveBoardOf(tree, { look }), null)
  assert.equal(await liveBoardOf(root, { look }), null, 'a folder in no repository (a temp copy)')
  assert.equal(gitDirsOf(root), null)
  // The look asks for this folder's server.mjs, not a demo's.
  assert.match(looks[0], new RegExp(`${join(tree, 'server.mjs').replace(/[\\[\]().*+?^$|{}]/g, '\\$&')}`))
  assert.match(looks[0], /-notlike '\*--demo\*'/)
  assert.match(await liveBoardOf(tree, { look: async () => '2\r\n' }), /a board of .* runs \(2 node processes\)/)
})

test('refuseOnLiveBoard throws one line naming F151 and the way out, and nothing where the board is not live', async () => {
  const main = { gitDirs: () => ({ gitDir: 'C:/x/board/.git', common: 'C:/X/Board/.git' }), look: none }
  await assert.rejects(refuseOnLiveBoard('C:/x/board', main), error => {
    assert.match(error.message, /^Refused \(F151\): this case stops or starts this folder's board, and C:\/x\/board is a main checkout .*Run it in a worktree or a temp copy\.$/)
    assert.doesNotMatch(error.message, /\n/)
    return true
  })
  await refuseOnLiveBoard('C:/x/tree', { gitDirs: () => ({ gitDir: 'C:/x/board/.git/worktrees/tree', common: 'C:/x/board/.git' }), look: none })
})

test('startBoard.test.mjs: the case that runs --stop for this folder\'s board asks the guard before it starts or stops anything', () => {
  const text = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'startBoard.test.mjs'), 'utf8')
  const real = text.indexOf("runAsync('--stop')")
  assert.ok(real > 0, 'the case is there')
  const begins = text.lastIndexOf("test('", real)
  const body = text.slice(begins, real)
  const guard = body.indexOf('await refuseOnLiveBoard(dirname(SCRIPT)')
  assert.ok(guard > 0, 'the guard is in the same case')
  assert.ok(guard < body.indexOf('runAsync('), 'before its first start-board run')
  assert.ok(guard < body.indexOf('stop.json'), 'before it touches the stop sign')
})
