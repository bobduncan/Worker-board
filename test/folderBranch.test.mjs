// F99: the Workers mod reads the branch of each folder from the checkout's own files, with no program (hooks/folders.ts `branchAt`).
// Here those files are real ones, written by git, and every answer is held against git's own.
import '../src/gitEnv.mjs' // first (F125)
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { SHORT_COMMIT, UNKNOWN, branchAt } from '../mods/workers/hooks/folders.ts'

const read = path => readFile(path, 'utf8')

test('a main checkout, worktrees, a detached HEAD, a packed and a missing ref, a switch, and a folder that goes: as git says', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'folder-branch-'))
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }))
  const git = (folder, ...args) => execFileSync('git', ['-C', folder, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  const main = join(dir, 'main')
  execFileSync('git', ['init', '-q', '-b', 'look/shape', main], { windowsHide: true, stdio: 'ignore' })
  const same = async (folder, branch) => {
    assert.equal(await branchAt(folder, read), branch)
    assert.equal(git(folder, 'branch', '--show-current'), branch)
  }
  // No commit yet: the branch has no ref at all.
  await same(main, 'look/shape')
  git(main, 'commit', '-q', '--allow-empty', '-m', 'one')
  const [tree, detached] = [join(dir, 'my tree'), join(dir, 'detached')]
  git(main, 'worktree', 'add', '-q', '-b', 'step/b12', tree)
  git(main, 'worktree', 'add', '-q', '--detach', detached)
  assert.match(await read(join(tree, '.git')), /^gitdir: /, 'a worktree\'s .git is a file')
  await same(main, 'look/shape')
  await same(tree, 'step/b12')
  assert.equal(await branchAt(detached, read), `(none, at commit ${git(detached, 'rev-parse', `--short=${SHORT_COMMIT}`, 'HEAD')})`)
  // Packed: no file holds the branches' refs any more.
  git(main, 'pack-refs', '--all')
  await assert.rejects(read(join(main, '.git', 'refs', 'heads', 'step', 'b12')))
  await same(tree, 'step/b12')
  // A switch shows with the next reading, in a worktree and in the main checkout.
  git(tree, 'switch', '-q', '-c', 'step/b13')
  git(main, 'switch', '-q', '--detach')
  await same(tree, 'step/b13')
  assert.equal(await branchAt(main, read), `(none, at commit ${git(main, 'rev-parse', `--short=${SHORT_COMMIT}`, 'HEAD')})`)
  // A worktree that names its git folder from itself (worktree.useRelativePaths, git 2.48). Git hides the file on Windows, and a
  // hidden file is not written over. It names the folder of "my tree" my-tree.
  await rm(join(tree, '.git'))
  await writeFile(join(tree, '.git'), 'gitdir: ../main/.git/worktrees/my-tree\n')
  await same(tree, 'step/b13')
  // Its git folder is gone (no `force`: a wrong name must fail here), then the folder itself.
  await rm(join(main, '.git', 'worktrees', 'my-tree'), { recursive: true, maxRetries: 5 })
  assert.equal(await branchAt(tree, read), UNKNOWN)
  await rm(tree, { recursive: true, force: true, maxRetries: 5 })
  assert.equal(await branchAt(tree, read), UNKNOWN)
})
