// Part B's core review (2026-12-01), finding 1: goCoverage and mergeMain on REAL git (2.47), in small repositories made for each case,
// never a fake whose answers are not git's. The fake rev-list of test/work/goliveLine.test.mjs hid that `go..head` lists main's own
// commits too, so every real merge of main refused the go. Here main moves by plain commits and by merges, two merges in a row, a side
// branch, an older main in the board's checkout, a merge resolved by hand, and a modify/delete conflict kept either way.

import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { byHandOf, gitCall, goCoverage, goliveRunner, mergeMain } from '../../src/goliveRunner.mjs'
import { goFileOf, goFor, parseGos, readGos, takenBackAfter, withGo, withWithdrawn, writeGos } from '../../src/work/goliveGo.mjs'
import { lineFileOf, readLine } from '../../src/work/goliveLine.mjs'
import { DEFAULT_FLOW } from '../../src/work/flow.mjs'
import { valueOf } from '../../src/work/item.mjs'
import { copyTemplate, templateOf } from '../gitFixture.mjs'
import { LAMP, fresh, item, remove } from '../qaKit.mjs'
import { queueFor } from '../queueFor.mjs'

const NOW = Date.parse('2026-12-01T12:00:00Z')

/** git as the runner calls it: `{ code, out, err }`; every commit by one made-up author. */
const git = (args, { cwd } = {}) => new Promise(done => {
  execFile('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.test', '-c', 'core.autocrlf=false', '--no-optional-locks', ...args], { cwd, windowsHide: true, encoding: 'utf8', timeout: 60_000 }, (error, out, err) => {
    done({ code: error === null ? 0 : (Number.isInteger(error.code) ? error.code : 1), out: String(out ?? '').trim(), err: String(err ?? '').trim() })
  })
})
const must = async (args, cwd) => {
  const done = await git(args, { cwd })
  assert.equal(done.code, 0, `git ${args.join(' ')} in ${cwd}: ${done.err || done.out}`)
  return done.out
}
const headOf = cwd => must(['rev-parse', 'HEAD'], cwd)
async function commit(cwd, file, words, message) {
  await mkdir(join(cwd, ...file.split('/').slice(0, -1)), { recursive: true })
  await writeFile(join(cwd, file), words)
  await must(['add', '-A'], cwd)
  await must(['commit', '-q', '-m', message], cwd)
  return headOf(cwd)
}

/**
 * A bare origin with main, an author's clone that moves main and the branch, and the board's clone (the runner's `boardDir`, which knows
 * origin/main as of its clone). `t.after` removes it all.
 */
async function repos(t) {
  const root = await mkdtemp(join(tmpdir(), 'golive-git-'))
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }))
  // F147 part 1 (G1): built once per file, copied per case (test/gitFixture.mjs).
  await copyTemplate(await templateOf('golive-git', buildRepos), root)
  return { root, origin: join(root, 'origin.git'), author: join(root, 'author'), board: join(root, 'board') }
}
/** The repositories of `repos`, in `root`: the template every case copies. */
async function buildRepos(root) {
  const origin = join(root, 'origin.git')
  await must(['init', '-q', '--bare', '-b', 'main', origin])
  const author = join(root, 'author')
  await must(['clone', '-q', origin, author])
  await must(['checkout', '-q', '-b', 'main'], author)
  await commit(author, 'DESIGN.md', '# design\n', 'base')
  await commit(author, 'src/a.mjs', 'export const a = 1\n', 'a')
  await must(['push', '-q', '-u', 'origin', 'main'], author)
  const board = join(root, 'board')
  await must(['clone', '-q', origin, board])
}
/** The branch `name` from main's head in the author's clone, with one commit of its own, pushed: its head. */
async function branchOf(author, name, file = `src/${name}.mjs`) {
  await must(['checkout', '-q', 'main'], author)
  await must(['checkout', '-q', '-b', name], author)
  const head = await commit(author, file, `export const ${name.replace(/\W/g, '_')} = 1\n`, `${name}: own work`)
  await must(['push', '-q', '-u', 'origin', name], author)
  return head
}
/** Main moved by one plain commit in the author's clone, pushed: its head. */
async function mainMoves(author, file, words = `${file} changed\n`) {
  await must(['checkout', '-q', 'main'], author)
  const head = await commit(author, file, words, `main: ${file}`)
  await must(['push', '-q', 'origin', 'main'], author)
  return head
}
/** The branch merges origin/main in the author's clone (git alone), pushed: the merge's head. */
async function branchMergesMain(author, name) {
  await must(['checkout', '-q', name], author)
  await must(['fetch', '-q', 'origin'], author)
  await must(['merge', '--no-edit', '-q', 'origin/main'], author)
  await must(['push', '-q', 'origin', name], author)
  return headOf(author)
}
const go = (head, at = NOW) => ({ branch: 'b', head, by: 'chat 1', at, step: null, withdrawn: null })

test('real git: a go on the branch\'s head covers that head plus clean merges of main, main moved by a plain commit, by a merge, and twice in a row', async t => {
  const { author, board } = await repos(t)
  const h0 = await branchOf(author, 'b')
  assert.deepEqual(await goCoverage({ branch: 'b', head: h0 }, go(h0), { git, boardDir: board }), { covered: true }, 'the very head')
  // Main moves by a plain commit; the branch merges it (clean): covered, though go..merge lists main's commit.
  await mainMoves(author, 'src/m1.mjs')
  const m1 = await branchMergesMain(author, 'b')
  assert.deepEqual(await goCoverage({ branch: 'b', head: m1 }, go(h0), { git, boardDir: board }), { covered: true }, 'one plain commit of main, merged clean')
  // Main moves by a merge commit of its own (another branch landed): the branch merges that too.
  await branchOf(author, 'other', 'src/other.mjs')
  await must(['checkout', '-q', 'main'], author)
  await must(['merge', '--no-ff', '--no-edit', '-q', 'other'], author)
  await must(['push', '-q', 'origin', 'main'], author)
  const m2 = await branchMergesMain(author, 'b')
  assert.deepEqual(await goCoverage({ branch: 'b', head: m2 }, go(h0), { git, boardDir: board }), { covered: true }, 'main moved by a merge commit; two merges in a row on the branch')
  // The go on the first merge covers the second as well.
  assert.deepEqual(await goCoverage({ branch: 'b', head: m2 }, go(m1), { git, boardDir: board }), { covered: true })
})

test('real git: a new commit on the branch after the go, or a merge of a side branch, is not covered; a go the head does not hold neither', async t => {
  const { author, board } = await repos(t)
  const h0 = await branchOf(author, 'b')
  await must(['checkout', '-q', 'b'], author)
  const h1 = await commit(author, 'src/b2.mjs', 'export const b2 = 1\n', 'b: more work')
  await must(['push', '-q', 'origin', 'b'], author)
  const plain = await goCoverage({ branch: 'b', head: h1 }, go(h0), { git, boardDir: board })
  assert.equal(plain.covered, false)
  assert.match(plain.why, new RegExp(`^waits for chat 1's go on ${h1.slice(0, 8)}: ${h1.slice(0, 8)} is a new commit after the go on ${h0.slice(0, 8)}, not a merge of main$`))
  // A side branch merged into the branch (its commit is not main's): not covered.
  await must(['checkout', '-q', '-b', 'side', h0], author)
  await commit(author, 'src/side.mjs', 'export const side = 1\n', 'side work')
  await must(['checkout', '-q', 'b'], author)
  await must(['merge', '--no-ff', '--no-edit', '-q', 'side'], author)
  await must(['push', '-q', 'origin', 'b'], author)
  const side = await goCoverage({ branch: 'b', head: await headOf(author) }, go(h1), { git, boardDir: board })
  assert.equal(side.covered, false)
  assert.match(side.why, /merges something other than main$/)
  // A go on a head the branch does not hold at all (another branch's head the board knows).
  const o = await branchOf(author, 'other')
  await must(['fetch', '-q', 'origin', 'other'], board)
  const foreign = await goCoverage({ branch: 'b', head: h1 }, go(o), { git, boardDir: board })
  assert.equal(foreign.covered, false)
  assert.match(foreign.why, /does not hold the head/)
})

test('real git: the board\'s checkout knows an older main; goCoverage fetches main first, so the branch\'s merge of the newer main is still read right', async t => {
  const { author, board } = await repos(t)
  const h0 = await branchOf(author, 'b')
  // The board's clone saw main before these two commits; the branch merges the newer main.
  await mainMoves(author, 'src/m1.mjs')
  await mainMoves(author, 'src/m2.mjs')
  const m1 = await branchMergesMain(author, 'b')
  assert.deepEqual(await goCoverage({ branch: 'b', head: m1 }, go(h0), { git, boardDir: board }), { covered: true })
  // With no way to fetch (origin gone), git cannot tell: held, never approved.
  await must(['remote', 'set-url', 'origin', join(board, 'nowhere.git')], board)
  const held = await goCoverage({ branch: 'b', head: m1 }, go(h0), { git, boardDir: board })
  assert.equal(held.covered, false)
  assert.match(held.why, /git cannot tell .*fetch of main failed/)
})

test('real git: a merge resolved by hand (a content conflict, a modify/delete kept either way) is not covered; DESIGN.md\'s own conflict is', async t => {
  const { author, board } = await repos(t)
  const h0 = await branchOf(author, 'b', 'src/a.mjs')
  // 1. A content conflict in src/a.mjs, resolved by hand.
  await mainMoves(author, 'src/a.mjs', 'export const a = 2\n')
  await must(['checkout', '-q', 'b'], author)
  await must(['fetch', '-q', 'origin'], author)
  assert.notEqual((await git(['merge', '--no-edit', '-q', 'origin/main'], { cwd: author })).code, 0, 'the merge conflicts')
  await writeFile(join(author, 'src/a.mjs'), 'export const a = 3\n')
  await must(['add', '-A'], author)
  await must(['commit', '-q', '--no-edit'], author)
  await must(['push', '-q', 'origin', 'b'], author)
  const content = await goCoverage({ branch: 'b', head: await headOf(author) }, go(h0), { git, boardDir: board })
  assert.equal(content.covered, false)
  assert.match(content.why, /was resolved by hand in src\/a\.mjs$/)
  // 2. A modify/delete conflict: the branch deleted src/d.mjs, main changed it; kept deleted (--name-only names nothing then).
  const h1 = await headOf(author)
  await must(['checkout', '-q', 'main'], author)
  await commit(author, 'src/d.mjs', 'export const d = 1\n', 'main: d')
  await must(['push', '-q', 'origin', 'main'], author)
  await must(['checkout', '-q', 'b'], author)
  await must(['merge', '--no-edit', '-q', 'origin/main'], author)
  await must(['push', '-q', 'origin', 'b'], author)
  const h2 = await headOf(author)
  await must(['rm', '-q', 'src/d.mjs'], author)
  const h3 = await commit(author, 'src/x.mjs', 'export const x = 1\n', 'b: deletes d')
  await mainMoves(author, 'src/d.mjs', 'export const d = 2\n')
  await must(['checkout', '-q', 'b'], author)
  await must(['fetch', '-q', 'origin'], author)
  assert.notEqual((await git(['merge', '--no-edit', '-q', 'origin/main'], { cwd: author })).code, 0, 'modify/delete conflicts')
  await must(['rm', '-q', 'src/d.mjs'], author)
  await must(['commit', '-q', '--no-edit'], author)
  await must(['push', '-q', 'origin', 'b'], author)
  const kept = await goCoverage({ branch: 'b', head: await headOf(author) }, go(h3), { git, boardDir: board })
  assert.equal(kept.covered, false, 'deletion kept by hand')
  assert.match(kept.why, /resolved by hand in src\/d\.mjs$/)
  // 3. The same conflict, the file kept instead: the re-merge prints its conflict line and the diff's own line: not covered.
  await must(['checkout', '-q', '-b', 'b2', h3], author)
  await must(['merge', '--no-edit', '-q', 'origin/main'], { cwd: author }).catch?.(() => {})
  const second = await git(['merge', '--no-edit', '-q', 'origin/main'], { cwd: author })
  if (second.code !== 0) {
    await must(['checkout', 'origin/main', '--', 'src/d.mjs'], author)
    await must(['add', '-A'], author)
    await must(['commit', '-q', '--no-edit'], author)
  }
  await must(['push', '-q', '-u', 'origin', 'b2'], author)
  const file = await goCoverage({ branch: 'b2', head: await headOf(author) }, { ...go(h3), branch: 'b2' }, { git, boardDir: board })
  assert.equal(file.covered, false, 'file kept by hand')
  assert.match(file.why, /resolved by hand in src\/d\.mjs$/)
  // 4. A conflict in DESIGN.md alone (every go-live appends there): git's own re-merge differs only in DESIGN.md: covered.
  await must(['checkout', '-q', '-b', 'b3', h2], author)
  await commit(author, 'DESIGN.md', '# design\n\n## b3\n', 'b3: a section')
  await must(['push', '-q', '-u', 'origin', 'b3'], author)
  const h4 = await headOf(author)
  await mainMoves(author, 'DESIGN.md', '# design\n\n## main\n')
  await must(['checkout', '-q', 'b3'], author)
  await must(['fetch', '-q', 'origin'], author)
  if ((await git(['merge', '--no-edit', '-q', 'origin/main'], { cwd: author })).code !== 0) {
    await writeFile(join(author, 'DESIGN.md'), '# design\n\n## b3\n\n## main\n')
    await must(['add', '-A'], author)
    await must(['commit', '-q', '--no-edit'], author)
  }
  await must(['push', '-q', 'origin', 'b3'], author)
  // Chat 1's small check, 4: only a PLAIN change of DESIGN.md is clean; a conflict in it kept by hand is not (on the board DESIGN.md merges by union, so it never conflicts).
  const design = await goCoverage({ branch: 'b3', head: await headOf(author) }, { ...go(h4), branch: 'b3' }, { git, boardDir: board })
  assert.equal(design.covered, false)
  assert.match(design.why, /resolved by hand in DESIGN\.md$/)
  void h1
})

test('real git: mergeMain merges origin/main into the branch in a worktree and pushes the merge; the board\'s local branch is never touched (fault 2); a conflict returns the files', async t => {
  const { author, board } = await repos(t)
  const h0 = await branchOf(author, 'b')
  await mainMoves(author, 'src/m1.mjs')
  await must(['fetch', '-q', 'origin'], board)
  const pushes = []
  const merged = await mergeMain({ step: 'B1', branch: 'b', head: h0 }, { git, boardDir: board, tempRoot: join(board, '..'), onPush: head => { pushes.push(head) } })
  assert.equal(merged.ok, true, merged.why)
  assert.match(merged.head, /^[0-9a-f]{40}$/)
  assert.notEqual(merged.head, h0)
  assert.deepEqual(pushes, [merged.head], 'the head is recorded before the push')
  assert.equal((await must(['ls-remote', 'origin', 'refs/heads/b'], board)).split(/\s+/)[0], merged.head, 'pushed')
  assert.notEqual((await git(['rev-parse', '--verify', '--quiet', 'refs/heads/b'], { cwd: board })).code, 0, 'the board has no local branch b, and the merge made none (fault 2: land.ps1 gets the head)')
  assert.deepEqual(await goCoverage({ branch: 'b', head: merged.head }, go(h0), { git, boardDir: board }), { covered: true }, 'the runner\'s own merge is covered')
  // A second merge from the pushed head, main moved again: covered too (two merges in a row).
  await mainMoves(author, 'src/m2.mjs')
  // The runner's pass fetches main (landedOnMain) right before mergeMain; here by hand.
  await must(['fetch', '-q', 'origin', 'main'], board)
  // The one fact: the item's head is origin's (the look wrote the pushed merge on it); an item still at h0 is a move during the look: again.
  const stale = await mergeMain({ step: 'B1', branch: 'b', head: h0, pushed: [merged.head] }, { git, boardDir: board, tempRoot: join(board, '..'), onPush: () => {} })
  assert.equal(stale.again, true, JSON.stringify(stale))
  const again = await mergeMain({ step: 'B1', branch: 'b', head: merged.head, pushed: [merged.head] }, { git, boardDir: board, tempRoot: join(board, '..'), onPush: () => {} })
  assert.equal(again.ok, true, again.why)
  assert.deepEqual(await goCoverage({ branch: 'b', head: again.head }, go(h0), { git, boardDir: board }), { covered: true })
  // A conflict: main changes the branch's own file.
  const c0 = await branchOf(author, 'c', 'src/c.mjs')
  await mainMoves(author, 'src/c.mjs', 'export const c = 9\n')
  await must(['fetch', '-q', 'origin', 'main'], board)
  const conflict = await mergeMain({ step: 'B2', branch: 'c', head: c0 }, { git, boardDir: board, tempRoot: join(board, '..'), onPush: () => {} })
  assert.deepEqual([conflict.conflict, conflict.files], [true, ['src/c.mjs']], JSON.stringify(conflict))
})

test('review 4: the newest decision for a branch counts: a withdrawal takes back every standing go; an older go never brings a refused head back', () => {
  let gos = parseGos('')
  gos = withGo(gos, { branch: 'b', head: 'a'.repeat(40), by: 'chat 1', at: NOW })
  gos = withGo(gos, { branch: 'b', head: 'c'.repeat(40), by: 'chat 1', at: NOW + 60_000 })
  assert.equal(goFor(gos, 'b')?.head, 'c'.repeat(40), 'the newest go')
  const back = withWithdrawn(gos, { branch: 'b', head: 'cccccccc', by: 'chat 1', at: NOW + 120_000 })
  assert.equal(back.found, true)
  assert.equal(goFor(back.gos, 'b'), null, 'taken back: no go, whatever the older head')
  assert.deepEqual(back.gos.gos.map(one => one.withdrawn?.at ?? null), [NOW + 120_000, NOW + 120_000], 'every standing go of the branch is taken back')
  assert.equal(withWithdrawn(gos, { branch: 'b', head: 'ffffffff', by: 'chat 1', at: NOW }).found, false, 'no standing go at that head: nothing to take back')
  // A go recorded after a withdrawal stands again; a go taken back after the go in use names what is refused.
  const anew = withGo(back.gos, { branch: 'b', head: 'a'.repeat(40), by: 'chat 1', at: NOW + 180_000 })
  assert.equal(goFor(anew, 'b')?.at, NOW + 180_000)
  assert.deepEqual(takenBackAfter(anew, 'b', goFor(anew, 'b')), [], 'nothing taken back after the go in use')
  assert.deepEqual(takenBackAfter(anew, 'b', { at: NOW }).map(one => one.head[0]), ['c'], 'taken back after the first go: c (the new go on a replaced a\'s record)')
  // The ordering never depends on the file's order alone: a later record with an older `at` is not the newest.
  const odd = parseGos(JSON.stringify({ gos: [{ branch: 'b', head: 'c'.repeat(40), by: 'chat 1', at: NOW + 60_000, withdrawn: null }, { branch: 'b', head: 'a'.repeat(40), by: 'chat 1', at: NOW, withdrawn: null }] }))
  assert.equal(goFor(odd, 'b')?.head, 'c'.repeat(40))
})

test('real git, review 4: a go at H0, a go at the merge M1, then M1 taken back: nothing covers M1 any more, not even the older go', async t => {
  const { author, board } = await repos(t)
  const h0 = await branchOf(author, 'b')
  await mainMoves(author, 'src/m1.mjs')
  const m1 = await branchMergesMain(author, 'b')
  let gos = withGo(parseGos(''), { branch: 'b', head: h0, by: 'chat 1', at: NOW })
  gos = withGo(gos, { branch: 'b', head: m1, by: 'chat 1', at: NOW + 60_000 })
  assert.deepEqual(await goCoverage({ branch: 'b', head: m1 }, goFor(gos, 'b'), { git, boardDir: board, gos }), { covered: true })
  gos = withWithdrawn(gos, { branch: 'b', head: m1, by: 'chat 1', at: NOW + 120_000 }).gos
  assert.equal(goFor(gos, 'b'), null, 'the newest decision is the withdrawal')
  // Even the older go, handed in by itself, refuses M1 and a head that holds it.
  const refused = await goCoverage({ branch: 'b', head: m1 }, { ...go(h0), at: NOW }, { git, boardDir: board, gos })
  assert.equal(refused.covered, false)
  // Both gos of the branch were taken back by the one withdrawal: the first in the file is named (H0, which M1 holds), and M1 waits.
  assert.match(refused.why, new RegExp(`^chat 1 took the go on (${m1.slice(0, 8)}|${h0.slice(0, 8)}) back .*waits for chat 1's go on ${m1.slice(0, 8)}$`))
  await mainMoves(author, 'src/m2.mjs')
  const m2 = await branchMergesMain(author, 'b')
  const holds = await goCoverage({ branch: 'b', head: m2 }, { ...go(h0), at: NOW }, { git, boardDir: board, gos })
  assert.equal(holds.covered, false)
  assert.match(holds.why, /holds that head/)
  // A new go recorded after the withdrawal stands.
  gos = withGo(gos, { branch: 'b', head: m2, by: 'chat 1', at: NOW + 180_000 })
  assert.deepEqual(await goCoverage({ branch: 'b', head: m2 }, goFor(gos, 'b'), { git, boardDir: board, gos }), { covered: true })
})

test('byHandOf (chat 1\'s small check, 4): clean only when known clean: a plain change of DESIGN.md alone; every other name, any conflict line and any warning count as done by hand', () => {
  assert.deepEqual(byHandOf({ status: 'M\0DESIGN.md\0', full: 'diff --git a/DESIGN.md b/DESIGN.md\n@@ -1 +1,2 @@\n' }), [])
  assert.deepEqual(byHandOf({ status: 'M\0src/a.mjs\0M\0DESIGN.md\0', full: '' }), ['src/a.mjs'])
  assert.deepEqual(byHandOf({ status: 'D\0f\0', full: 'remerge CONFLICT (modify/delete): f deleted in 748cd7a (x) and modified in b03 (y).  Version b of f left in tree.\n' }), ['f'])
  assert.deepEqual(byHandOf({ status: '', full: 'remerge CONFLICT (content): Merge conflict in src/a.mjs\n' }), ['src/a.mjs'])
  assert.deepEqual(byHandOf({ status: 'A\0docs/caf\u00e9.md\0', full: 'diff --git "a/docs/caf\\303\\251.md" "b/docs/caf\\303\\251.md"\n' }), ['docs/caf\u00e9.md'], 'a quoted name in the plain output, unquoted in -z')
  assert.deepEqual(byHandOf({ status: '', full: 'diff: warning: Skipping remerge-diff for octopus merges.\n' }), ['diff: warning: Skipping remerge-diff for octopus merges.'])
  assert.deepEqual(byHandOf({ status: 'M\0DESIGN.md\0', full: 'remerge CONFLICT (content): Merge conflict in DESIGN.md\n' }), ['DESIGN.md'], 'a conflict kept by hand in DESIGN.md is no plain change')
  assert.deepEqual(byHandOf({}), [])
  // Only a plain change (M) of DESIGN.md is no work by hand: DESIGN.md deleted, added or renamed in the merge is.
  assert.deepEqual(byHandOf({ status: 'D\0DESIGN.md\0', full: '' }), ['DESIGN.md'], 'DESIGN.md deleted by hand')
  assert.deepEqual(byHandOf({ status: 'A\0DESIGN.md\0', full: '' }), ['DESIGN.md'], 'DESIGN.md added by hand')
  // 6d: the lines of a hunk are file content, never git's words.
  assert.deepEqual(byHandOf({ status: 'M\0DESIGN.md\0', full: 'diff --git a/DESIGN.md b/DESIGN.md\n@@ -1,3 +1,3 @@\n-it says a warning once\n+it says a warning once\n remerge CONFLICT in a quoted line\n' }), [])
  assert.deepEqual(byHandOf({ status: '', full: 'diff: warning: Skipping remerge-diff for octopus merges.\n' }), ['diff: warning: Skipping remerge-diff for octopus merges.'])
})

/**
 * A store with one step of the branch `b` taken by Lamplighter and put in the line at `head`; the real runner over `board`. `git` wraps the
 * real one (a lost answer, a refused push, a restart); `enter(head)` takes the step and puts it in the line (again); `runnerOf()` is a new
 * runner over the same data (a restart of the board).
 */
async function linedStore(t, { board, head, paused = () => false, stepState = null, git: gitOf = git }) {
  const data = await mkdtemp(join(tmpdir(), 'golive-real-'))
  const lineGit = async ({ branch }) => ({ remoteHead: (await git(['ls-remote', 'origin', `refs/heads/${branch}`], { cwd: board })).out.split(/\s+/)[0] || null, worktrees: [] })
  const store = await fresh({ lineFile: lineFileOf(data), goFile: goFileOf(data), lineGit })
  t.after(async () => { await remove(store.dir); await rm(data, { recursive: true, force: true }) })
  store.goFile = goFileOf(data)
  await writeFile(join(store.dir, 'flow.json'), JSON.stringify(DEFAULT_FLOW))
  const made = await store.partner({ ...LAMP, title: 'Light the lamps of b' })
  assert.equal(made.ok, true, made.why)
  const id = made.result.id
  const clock = { now: NOW + 10 * 60_000 }
  const enter = async head => {
    await queueFor(store.dir, id, 'Lamplighter', { now: clock.now - 9 * 60_000 })
    const take = await store.later(clock.now - NOW - 8 * 60_000, 'Lamplighter')({ action: 'take', minutes: 30, id, branch: 'b' })
    assert.equal(take.ok, true, take.why)
    const lined = await store.later(clock.now - NOW - 7 * 60_000, 'Lamplighter')({ action: 'line', id, branch: 'b', head, go: 'go for it · 15:24', result: 'Every path has a warm lamp.', points: ['pass: a lamp at every bench', 'pass: warm yellow light, never white', 'pass: Not in it: new paths'] })
    assert.equal(lined.ok, true, lined.why)
  }
  await enter(head)
  const started = []
  const runnerOf = (gitNow = gitOf) => goliveRunner({
    dataDir: data, boardDir: board, git: gitNow, tempRoot: join(board, '..'), runLand: ({ branch, by, head }) => { started.push({ at: clock.now, branch, by, head }); return 4000 + started.length },
    now: () => clock.now, paused: async () => paused(), level: async () => 'full', lockBusy: () => null, runs: () => true,
    stepState: stepState ?? (async one => valueOf(await item(store.dir, one), 'State')), apply: body => store.later(clock.now - NOW)(body),
  })
  return { store, data, id, runner: runnerOf(), runnerOf, enter, started, clock }
}
/** The real git, but the calls `when` names answer `then(done, args)` instead (`run` false: the call never reaches git). */
const gitBut = ({ when, then, run = true }) => async (args, options) => {
  if (!when(args)) return git(args, options)
  const done = run ? await git(args, options) : null
  return then(done, args, options)
}
const history = one => one.sections.get('History') ?? []
const originHeadOf = async (board, branch = 'b') => (await git(['ls-remote', 'origin', `refs/heads/${branch}`], { cwd: board })).out.split(/\s+/)[0]
const TAKES = /takes the head origin has for b now: [0-9a-f]{8} \(was [0-9a-f]{8}[^)]*\); a go for that head lands it/

test('chat 1\'s read 1, real git: go on H0, the merge M1 pushed, a pause stops the start; the go taken back and a new one given on origin\'s head M1: the item lands from M1', async t => {
  const { author, board } = await repos(t)
  const h0 = await branchOf(author, 'b')
  await mainMoves(author, 'src/m1.mjs')
  await must(['fetch', '-q', 'origin'], board)
  let pauses = 0
  const { store, data, id, runner, started } = await linedStore(t, { board, head: h0, paused: () => pauses++ === 1 })
  await writeGos(store.goFile, withGo(parseGos(''), { branch: 'b', head: h0, by: 'chat 1', at: NOW }))
  // Pass 1: the merge M1 is made and pushed; the pause (read last) stops the start.
  const first = await runner.pass()
  assert.deepEqual([first.did, started.length], ['none', 0], first.why)
  assert.match(first.why, /Pause all is on/)
  const kept = (await readLine(lineFileOf(data))).items[0]
  const m1 = (await git(['ls-remote', 'origin', 'refs/heads/b'], { cwd: board })).out.split(/\s+/)[0]
  assert.deepEqual([kept.state, kept.pushed], ['waiting', [m1]], 'M1 pushed and kept as the item\'s own')
  assert.notEqual(m1, h0)
  // Chat 1 takes the go back and later records a new one on origin's head, which is M1 (tools/go.mjs only takes origin's head).
  let gos = withWithdrawn(await readGos(store.goFile), { branch: 'b', head: h0, by: 'chat 1', at: NOW + 60_000 }).gos
  await writeGos(store.goFile, gos)
  assert.equal((await runner.pass()).did, 'none')
  assert.equal((await readLine(lineFileOf(data))).items[0].waitsGo, true, 'taken back: it waits')
  gos = withGo(gos, { branch: 'b', head: m1, by: 'chat 1', at: NOW + 120_000 })
  await writeGos(store.goFile, gos)
  // Pass: the head it would land from is M1 (landHeadOf), the new go names it: it lands.
  const second = await runner.pass()
  assert.deepEqual([second.did, started.length], ['started', 1], second.why)
  assert.equal((await readLine(lineFileOf(data))).items[0].head, m1)
  void id
})

test('chat 1\'s read 1, real git, with a hold instead of the pause: Main holds the item after the merge; the go taken back and given anew on M1; Main\'s release lands it', async t => {
  const { author, board } = await repos(t)
  const h0 = await branchOf(author, 'b')
  await mainMoves(author, 'src/m1.mjs')
  await must(['fetch', '-q', 'origin'], board)
  let holder = null
  let reads = 0
  // The hold comes while the last look reads the step's own file (the first thing it reads after the board's branch).
  const { store, data, id, runner, started } = await linedStore(t, { board, head: h0, stepState: async one => { reads += 1; if (reads === 2 && holder !== null) await holder(); return valueOf(await item(store.dir, one), 'State') } })
  holder = async () => { assert.equal((await store.later(11 * 60_000, 'Keeper')({ action: 'line-hold', id, on: 'on', why: 'not today' })).ok, true); holder = null }
  await writeGos(store.goFile, withGo(parseGos(''), { branch: 'b', head: h0, by: 'chat 1', at: NOW }))
  const first = await runner.pass()
  assert.deepEqual([first.did, started.length], ['none', 0], first.why)
  assert.match(first.why, /is held$/)
  const m1 = (await git(['ls-remote', 'origin', 'refs/heads/b'], { cwd: board })).out.split(/\s+/)[0]
  assert.deepEqual((await readLine(lineFileOf(data))).items[0].pushed, [m1])
  let gos = withWithdrawn(await readGos(store.goFile), { branch: 'b', head: h0, by: 'chat 1', at: NOW + 60_000 }).gos
  gos = withGo(gos, { branch: 'b', head: m1, by: 'chat 1', at: NOW + 120_000 })
  await writeGos(store.goFile, gos)
  assert.equal((await runner.pass()).did, 'none', 'held by Main: the new go is no release')
  assert.equal((await store.later(12 * 60_000, 'Keeper')({ action: 'line-hold', id, on: 'off' })).ok, true)
  const second = await runner.pass()
  assert.deepEqual([second.did, started.length], ['started', 1], second.why)
})

// ---- The one fact (chat 1's small check of ed7b05ab, 2026-12-01): the head an item lands is the head origin has for its branch. Every case
// below lands after its go, without line-out, and the step is never given back for a head that moved.

test('the one fact, real git: a commit pushed after the entry is taken over (one History line), never given back; a go on that head lands it', async t => {
  const { author, board } = await repos(t)
  const h0 = await branchOf(author, 'b')
  const { store, data, id, runner, started } = await linedStore(t, { board, head: h0 })
  await must(['checkout', '-q', 'b'], author)
  const h1 = await commit(author, 'src/b2.mjs', 'export const b2 = 2\n', 'b: a fix after the entry')
  await must(['push', '-q', 'origin', 'b'], author)
  await writeGos(store.goFile, withGo(parseGos(''), { branch: 'b', head: h1, by: 'chat 1', at: NOW }))
  const look = await runner.pass()
  assert.deepEqual([look.did, started.length], ['started', 1], look.why)
  const kept = (await readLine(lineFileOf(data))).items[0]
  assert.deepEqual([kept.state, kept.head, kept.goHead], ['landing', h1, h1])
  const step = await item(store.dir, id)
  assert.equal(valueOf(step, 'State'), 'in line', 'never given back')
  assert.equal(history(step).filter(one => TAKES.test(one)).length, 1, history(step).join('\n'))
})

test('the one fact, real git: a commit pushed after the entry with no go at all: taken over, the item waits for a go on it; the go lands it', async t => {
  const { author, board } = await repos(t)
  const h0 = await branchOf(author, 'b')
  const { store, data, id, runner, started } = await linedStore(t, { board, head: h0 })
  await must(['checkout', '-q', 'b'], author)
  const h1 = await commit(author, 'src/b2.mjs', 'export const b2 = 2\n', 'b: a fix after the entry')
  await must(['push', '-q', 'origin', 'b'], author)
  const first = await runner.pass()
  assert.deepEqual([first.did, started.length], ['none', 0], first.why)
  const waiting = (await readLine(lineFileOf(data))).items[0]
  assert.deepEqual([waiting.state, waiting.head, waiting.waitsGo], ['waiting', h1, true])
  assert.match(waiting.goWhy ?? '', new RegExp(h1.slice(0, 8)), 'the wait names the new head')
  assert.equal(valueOf(await item(store.dir, id), 'State'), 'in line', 'never given back')
  // A go on the old head is no go for the new one.
  await writeGos(store.goFile, withGo(parseGos(''), { branch: 'b', head: h0, by: 'chat 1', at: NOW }))
  assert.equal((await runner.pass()).did, 'none', 'a go on h0 covers no new commit')
  await writeGos(store.goFile, withGo(await readGos(store.goFile), { branch: 'b', head: h1, by: 'chat 1', at: NOW + 60_000 }))
  const second = await runner.pass()
  assert.deepEqual([second.did, started.length], ['started', 1], second.why)
  assert.deepEqual([(await readLine(lineFileOf(data))).items[0].head, started.length], [h1, 1])
})

test('the one fact, real git: the merge\'s push reached origin but its answer was lost: the next look takes origin\'s head (the merge), pushes nothing again, and lands it', async t => {
  const { author, board } = await repos(t)
  const h0 = await branchOf(author, 'b')
  await mainMoves(author, 'src/m1.mjs')
  await must(['fetch', '-q', 'origin'], board)
  let pushes = 0
  const lost = gitBut({ when: args => args[0] === 'push', then: () => { pushes += 1; return { code: 128, out: '', err: 'fatal: the remote end hung up unexpectedly' } } })
  const { store, data, id, runner, started, clock } = await linedStore(t, { board, head: h0, git: lost })
  await writeGos(store.goFile, withGo(parseGos(''), { branch: 'b', head: h0, by: 'chat 1', at: NOW }))
  const first = await runner.pass()
  assert.deepEqual([first.did, started.length], ['fault', 0], first.why)
  assert.match(first.why, /could not be pushed/)
  const m1 = await originHeadOf(board)
  assert.notEqual(m1, h0, 'origin took the merge')
  const kept = (await readLine(lineFileOf(data))).items[0]
  assert.deepEqual([kept.state, kept.head, kept.pushing], ['waiting', h0, m1], 'the head is still h0: nothing was recorded after the lost answer')
  // Chat 1's read of the one-fact head, 3: the next look takes the merge as the head, but the fault's wait stays: the new head is the line's own.
  clock.now += 30_000
  const soon = await runner.pass()
  assert.deepEqual([soon.did, started.length], ['none', 0], soon.why)
  assert.match(soon.why, /tried again after its fault/)
  const took = (await readLine(lineFileOf(data))).items[0]
  assert.deepEqual([took.head, took.pushing, Number.isFinite(took.retryAt)], [m1, undefined, true], 'the head taken, the wait kept')
  assert.ok(history(await item(store.dir, id)).some(one => /the line's own merge, whose answer was lost/.test(one)))
  clock.now += 3 * 60_000
  const second = await runner.pass()
  assert.deepEqual([second.did, started.length, pushes], ['started', 1, 1], second.why)
  const landing = (await readLine(lineFileOf(data))).items[0]
  assert.deepEqual([landing.state, landing.head, landing.pushing], ['landing', m1, undefined])
  const step = await item(store.dir, id)
  assert.equal(valueOf(step, 'State'), 'in line')
  assert.ok(history(step).some(one => TAKES.test(one)), history(step).join('\n'))
})

test('the one fact, real git: the merge is pushed and recorded as the head at once; the board\'s local branch is never moved (fault 2: land.ps1 gets the head), and the look starts', async t => {
  const { author, board } = await repos(t)
  const h0 = await branchOf(author, 'b')
  await mainMoves(author, 'src/m1.mjs')
  await must(['fetch', '-q', 'origin'], board)
  await must(['update-ref', 'refs/heads/b', h0], board)
  let pushes = 0
  const counted = gitBut({ when: args => args[0] === 'push', then: done => { pushes += 1; return done } })
  const { store, data, id, runner, started } = await linedStore(t, { board, head: h0, git: counted })
  await writeGos(store.goFile, withGo(parseGos(''), { branch: 'b', head: h0, by: 'chat 1', at: NOW }))
  const first = await runner.pass()
  assert.deepEqual([first.did, started.length, pushes], ['started', 1, 1], first.why)
  const m1 = await originHeadOf(board)
  const kept = (await readLine(lineFileOf(data))).items[0]
  assert.deepEqual([kept.state, kept.head, kept.pushing, kept.pushed, started[0].head], ['landing', m1, undefined, [m1], m1], 'recorded right after the push; land.ps1 gets it')
  assert.equal((await git(['rev-parse', 'refs/heads/b'], { cwd: board })).out, h0, 'the board\'s local branch stays where it was')
  assert.equal(valueOf(await item(store.dir, id), 'State'), 'in line')
})

test('the one fact, real git: the board restarts between the push and its record: the new runner takes origin\'s head (the merge) and lands it', async t => {
  const { author, board } = await repos(t)
  const h0 = await branchOf(author, 'b')
  await mainMoves(author, 'src/m1.mjs')
  await must(['fetch', '-q', 'origin'], board)
  const dies = gitBut({ when: args => args[0] === 'push', then: () => { throw new Error('the board restarted') } })
  const { store, data, id, runner, runnerOf, started } = await linedStore(t, { board, head: h0, git: dies })
  await writeGos(store.goFile, withGo(parseGos(''), { branch: 'b', head: h0, by: 'chat 1', at: NOW }))
  await assert.rejects(runner.pass(), /the board restarted/)
  const m1 = await originHeadOf(board)
  const kept = (await readLine(lineFileOf(data))).items[0]
  assert.deepEqual([kept.state, kept.head, kept.pushing], ['waiting', h0, m1], 'the push is on origin; the record never came')
  assert.deepEqual((await git(['worktree', 'list', '--porcelain'], { cwd: board })).out.split(/\r?\n/).filter(one => /^worktree /.test(one)).length, 1, 'the merge worktree is gone (the finally)')
  const fresh = runnerOf(git)
  const look = await fresh.pass()
  assert.deepEqual([look.did, started.length], ['started', 1], look.why)
  const landing = (await readLine(lineFileOf(data))).items[0]
  assert.deepEqual([landing.state, landing.head, landing.pushing], ['landing', m1, undefined])
  const step = await item(store.dir, id)
  assert.deepEqual([valueOf(step, 'State'), history(step).some(one => TAKES.test(one))], ['in line', true], history(step).join('\n'))
})

test('the one fact, real git: M1 pushed, main moves again, the push of M2 is refused: a fault, the item keeps M1 as its head, the next look merges and lands; never "moved on origin"', async t => {
  const { author, board } = await repos(t)
  const h0 = await branchOf(author, 'b')
  await mainMoves(author, 'src/m1.mjs')
  await must(['fetch', '-q', 'origin'], board)
  let pauses = 0
  let pushes = 0
  const refusing = gitBut({ when: args => args[0] === 'push', run: false, then: (_, args, options) => { pushes += 1; return pushes === 2 ? { code: 1, out: '', err: ' ! [rejected] HEAD -> b (fetch first)' } : git(args, options) } })
  const { store, data, id, runner, started, clock } = await linedStore(t, { board, head: h0, paused: () => pauses++ === 1, git: refusing })
  await writeGos(store.goFile, withGo(parseGos(''), { branch: 'b', head: h0, by: 'chat 1', at: NOW }))
  const first = await runner.pass()
  assert.deepEqual([first.did, started.length], ['none', 0], first.why)
  assert.match(first.why, /Pause all is on/)
  const m1 = await originHeadOf(board)
  assert.deepEqual([(await readLine(lineFileOf(data))).items[0].head, pushes], [m1, 1], 'M1 is the item\'s head')
  await mainMoves(author, 'src/m2.mjs')
  clock.now += 60_000
  const second = await runner.pass()
  assert.deepEqual([second.did, pushes], ['fault', 2], second.why)
  assert.match(second.why, /could not be pushed/)
  assert.equal(await originHeadOf(board), m1, 'origin still at M1')
  assert.equal((await readLine(lineFileOf(data))).items[0].head, m1)
  clock.now += 3 * 60_000
  const third = await runner.pass()
  assert.deepEqual([third.did, started.length, pushes], ['started', 1, 3], third.why)
  const m2 = await originHeadOf(board)
  assert.notEqual(m2, m1)
  assert.equal((await readLine(lineFileOf(data))).items[0].head, m2)
  const step = await item(store.dir, id)
  assert.equal(valueOf(step, 'State'), 'in line')
  assert.ok(!history(step).some(one => /moved on origin/.test(one)), history(step).join('\n'))
})

test('the one fact, real git: given back for a conflict, the builder resolves it and goes in again with another head: nothing of the first entry decides; a go on the new head lands it', async t => {
  const { author, board } = await repos(t)
  const h0 = await branchOf(author, 'b', 'src/a.mjs')
  await mainMoves(author, 'src/a.mjs', 'export const a = 2\n')
  await must(['fetch', '-q', 'origin'], board)
  const { store, data, id, runner, enter, started, clock } = await linedStore(t, { board, head: h0 })
  await writeGos(store.goFile, withGo(parseGos(''), { branch: 'b', head: h0, by: 'chat 1', at: NOW }))
  const first = await runner.pass()
  assert.deepEqual([first.did, started.length], ['returned', 0], first.why)
  assert.match(first.why, /conflicts in src\/a\.mjs/)
  assert.deepEqual([(await readLine(lineFileOf(data))).items.length, valueOf(await item(store.dir, id), 'State')], [0, 'refined'])
  // The builder merges main by hand and pushes the resolved head.
  await must(['checkout', '-q', 'b'], author)
  await must(['fetch', '-q', 'origin'], author)
  assert.notEqual((await git(['merge', '--no-edit', '-q', 'origin/main'], { cwd: author })).code, 0, 'the conflict')
  const h1 = await commit(author, 'src/a.mjs', 'export const a = 3\n', 'b: merge main by hand')
  await must(['push', '-q', 'origin', 'b'], author)
  clock.now += 20 * 60_000
  await enter(h1)
  const entered = (await readLine(lineFileOf(data))).items[0]
  assert.deepEqual([entered.head, entered.waitsGo, entered.goHead], [h1, true, undefined], 'the go on h0 is no go for h1')
  assert.equal((await runner.pass()).did, 'none')
  await writeGos(store.goFile, withGo(await readGos(store.goFile), { branch: 'b', head: h1, by: 'chat 1', at: NOW + 60_000 }))
  const second = await runner.pass()
  assert.deepEqual([second.did, started.length], ['started', 1], second.why)
  assert.deepEqual([(await readLine(lineFileOf(data))).items[0].head, valueOf(await item(store.dir, id), 'State')], [h1, 'in line'])
})

test('real git, small check 4: an octopus merge, a conflict kept by hand in a quoted (accented) name, and a rename of DESIGN.md are not covered', async t => {
  const { author, board } = await repos(t)
  // (a) The octopus: b merges two side branches at once.
  const h0 = await branchOf(author, 'b')
  await branchOf(author, 's1')
  await branchOf(author, 's2')
  await must(['checkout', '-q', 'b'], author)
  await must(['merge', '--no-edit', '-q', 's1', 's2'], author)
  await must(['push', '-q', 'origin', 'b'], author)
  const octopus = await goCoverage({ branch: 'b', head: await headOf(author) }, go(h0), { git, boardDir: board })
  assert.equal(octopus.covered, false)
  assert.match(octopus.why, /has 3 parents, not a merge of main alone/)
  // (b) café.md added on both sides with other words: the merge keeps one by hand.
  const c0 = await branchOf(author, 'c', 'docs/caf\u00e9.md')
  await mainMoves(author, 'docs/caf\u00e9.md', 'main\'s words\n')
  await must(['checkout', '-q', 'c'], author)
  await must(['fetch', '-q', 'origin'], author)
  assert.notEqual((await git(['merge', '--no-edit', '-q', 'origin/main'], { cwd: author })).code, 0, 'the add/add conflict')
  await commit(author, 'docs/caf\u00e9.md', 'both\n', 'c: merge main by hand')
  await must(['push', '-q', 'origin', 'c'], author)
  const quoted = await goCoverage({ branch: 'c', head: await headOf(author) }, { ...go(c0), branch: 'c' }, { git, boardDir: board })
  assert.equal(quoted.covered, false)
  assert.match(quoted.why, /resolved by hand in docs\/caf\u00e9\.md$/, quoted.why)
  // (c) DESIGN.md renamed in the merge: a delete and an add, not a plain change.
  const d0 = await branchOf(author, 'd', 'DESIGN.md')
  await mainMoves(author, 'DESIGN.md', '# design\nmain\'s line\n')
  await must(['checkout', '-q', 'd'], author)
  await must(['fetch', '-q', 'origin'], author)
  const merging = await git(['merge', '--no-edit', '-q', 'origin/main'], { cwd: author })
  if (merging.code === 0) await must(['reset', '-q', '--soft', 'HEAD~1'], author)
  await must(['rm', '-q', '--cached', 'DESIGN.md'], author)
  await rm(join(author, 'DESIGN.md'), { force: true })
  await commit(author, 'DESIGN-2.md', '# design, renamed\n', 'd: merge main, DESIGN.md renamed')
  await must(['push', '-q', 'origin', 'd'], author)
  const renamed = await goCoverage({ branch: 'd', head: await headOf(author) }, { ...go(d0), branch: 'd' }, { git, boardDir: board })
  assert.equal(renamed.covered, false)
  assert.match(renamed.why, /resolved by hand in .*DESIGN/, renamed.why)
})

// ---- Part B's last check (chat 1's review of 7e4d78a4): the real-git cases, each red first on 7e4d78a4.

test('last check, fault 2, real git: the line never moves the board\'s local branch: a builder\'s open worktree with an unpushed commit stays as it is, and land.ps1 gets the merged head', async t => {
  const { author, board } = await repos(t)
  const h0 = await branchOf(author, 'b')
  await mainMoves(author, 'src/m1.mjs')
  await must(['fetch', '-q', 'origin'], board)
  // The builder's task folder: a linked worktree of the board's checkout with b checked out, and one commit not pushed.
  await must(['update-ref', 'refs/heads/b', h0], board)
  const folder = join(board, '..', 'builder-b')
  await must(['worktree', 'add', '-q', folder, 'b'], board)
  const unpushed = await commit(folder, 'src/unpushed.mjs', 'export const later = 1\n', 'b: not pushed yet')
  const calls = []
  const seen = gitBut({ when: () => true, then: (done, args) => { calls.push(args[0]); return done } })
  const { store, data, id, runner, started } = await linedStore(t, { board, head: h0, git: seen })
  await writeGos(store.goFile, withGo(parseGos(''), { branch: 'b', head: h0, by: 'chat 1', at: NOW }))
  const look = await runner.pass()
  assert.deepEqual([look.did, started.length], ['started', 1], look.why)
  const m1 = await originHeadOf(board)
  assert.notEqual(m1, h0, 'the merge of main was pushed')
  assert.equal(started[0].head, m1, 'land.ps1 gets the merged head (-Head)')
  assert.equal((await git(['rev-parse', 'refs/heads/b'], { cwd: board })).out, unpushed, 'the local branch is untouched')
  assert.equal((await git(['rev-parse', 'HEAD'], { cwd: folder })).out, unpushed, 'the builder\'s folder is untouched')
  assert.equal((await git(['status', '--porcelain'], { cwd: folder })).out, '', 'nothing staged or changed in the folder')
  assert.ok(!calls.includes('update-ref'), 'no update-ref at all')
  assert.equal((await readLine(lineFileOf(data))).items[0].head, m1)
  void id
})

test('last check, fault 3, real git: a fix pushed and approved while the earlier head lands is not lost: the step stays in the line with the new head and lands it next; without a go it waits', async t => {
  for (const how of ['with a go', 'without a go']) {
    const { author, board } = await repos(t)
    const h0 = await branchOf(author, 'b')
    const { store, data, id, runner, started } = await linedStore(t, { board, head: h0 })
    await writeGos(store.goFile, withGo(parseGos(''), { branch: 'b', head: h0, by: 'chat 1', at: NOW }))
    const first = await runner.pass()
    assert.deepEqual([first.did, started.length], ['started', 1], `${how}: ${first.why}`)
    // While the landing runs, the builder pushes the fix C (chat 1 records a go on it, or not yet).
    await must(['checkout', '-q', 'b'], author)
    const c = await commit(author, 'src/fix.mjs', 'export const fix = 1\n', 'b: the fix')
    await must(['push', '-q', 'origin', 'b'], author)
    if (how === 'with a go') await writeGos(store.goFile, withGo(await readGos(store.goFile), { branch: 'b', head: c, by: 'chat 1', at: NOW + 60_000 }))
    // The landing of h0 ends as landed: main took h0, and land.ps1 wrote its line (the branch stays: origin has C, not h0).
    await must(['push', '-q', 'origin', `${h0}:refs/heads/main`], board)
    await writeFile(join(data, 'landings.jsonl'), `${JSON.stringify({ at: new Date(NOW + 20 * 60_000).toISOString(), by: started[0].by, branch: 'b', head: h0, result: 'landed', kind: 'landed', after: h0, why: null })}\n`)
    const ended = await runner.pass()
    assert.equal(ended.did, 'next', `${how}: ${ended.why}`)
    assert.match(ended.why, new RegExp(`${h0.slice(0, 8)} went live; origin has b at ${c.slice(0, 8)} now: it stays in the line`))
    const kept = (await readLine(lineFileOf(data))).items[0]
    assert.deepEqual([kept.state, kept.head, kept.pid, kept.waitsGo], ['waiting', c, undefined, true], how)
    assert.equal(valueOf(await item(store.dir, id), 'State'), 'in line', `${how}: not in review`)
    const next = await runner.pass()
    if (how === 'with a go') {
      assert.deepEqual([next.did, started.length, started[1].head], ['started', 2, c], `${how}: ${next.why}`)
    } else {
      assert.deepEqual([next.did, started.length], ['none', 1], `${how}: ${next.why}`)
      assert.match((await readLine(lineFileOf(data))).items[0].goWhy, new RegExp(c.slice(0, 8)))
      await writeGos(store.goFile, withGo(await readGos(store.goFile), { branch: 'b', head: c, by: 'chat 1', at: NOW + 60_000 }))
      assert.deepEqual([(await runner.pass()).did, started.length], ['started', 2])
    }
  }
})

test('last check, fault 3, real git: before a start, only the item\'s current head counts as landed: an old merge of the line on main does not land an approved fix on top of it', async t => {
  const { author, board } = await repos(t)
  const h0 = await branchOf(author, 'b')
  await mainMoves(author, 'src/m1.mjs')
  await must(['fetch', '-q', 'origin'], board)
  let pauses = 0
  const { store, data, id, runner, started } = await linedStore(t, { board, head: h0, paused: () => pauses++ === 1 })
  await writeGos(store.goFile, withGo(parseGos(''), { branch: 'b', head: h0, by: 'chat 1', at: NOW }))
  assert.equal((await runner.pass()).did, 'none', 'the pause stops the start; M is pushed')
  const m = await originHeadOf(board)
  // M reached main by hand (or a landing that lost its line); the builder pushes C on top, chat 1 approves C.
  await must(['push', '-q', 'origin', `${m}:refs/heads/main`], board)
  await must(['fetch', '-q', 'origin'], author)
  await must(['checkout', '-q', '-B', 'b', 'origin/b'], author)
  const c = await commit(author, 'src/fix.mjs', 'export const fix = 1\n', 'b: the fix')
  await must(['push', '-q', 'origin', 'b'], author)
  await writeGos(store.goFile, withGo(await readGos(store.goFile), { branch: 'b', head: c, by: 'chat 1', at: NOW + 60_000 }))
  const look = await runner.pass()
  assert.deepEqual([look.did, started.length], ['started', 1], look.why)
  assert.equal(started[0].head, c, 'approved C starts; the old M on main is no landing of it')
  assert.equal(valueOf(await item(store.dir, id), 'State'), 'in line')
  void data
})

test('last check, 6c, real git: a git that could not start or was cut off answers a code git never uses, with the reason; one such answer in a look is "cannot", and the next look starts the item', async t => {
  const { author, board } = await repos(t)
  // gitCall itself: a missing folder, and a time limit of 1 ms.
  const noFolder = await gitCall(['--version'], { cwd: join(board, 'no-such-folder') })
  assert.equal(noFolder.code, -1, JSON.stringify(noFolder))
  assert.match(noFolder.err, /gave no answer/)
  // F156: a git that cannot end by itself (execFile leaves its stdin open, so `hash-object --stdin` waits for it): only the 1 ms
  // limit ends it. `--version` raced the timer, and on a loaded PC git sometimes won with { code: 0, out: '' }.
  const cut = await gitCall(['hash-object', '--stdin'], { cwd: board, timeout: 1 })
  assert.equal(cut.code, -1, JSON.stringify(cut))
  assert.match(cut.err, /gave no answer \(ended after 1 ms\)/)
  // The runner: a go on H0, the builder pushed a clean merge of main; the first merge-base gives no answer.
  const h0 = await branchOf(author, 'b')
  await mainMoves(author, 'src/m1.mjs')
  const merged = await branchMergesMain(author, 'b')
  await must(['fetch', '-q', 'origin'], board)
  let bad = 0
  const flaky = gitBut({ when: args => args[0] === 'merge-base' && bad === 0, run: false, then: () => { bad += 1; return { code: -1, out: '', err: 'git merge-base gave no answer (ended after 120000 ms)' } } })
  const { store, data, runner, started } = await linedStore(t, { board, head: merged, git: flaky })
  await writeGos(store.goFile, withGo(parseGos(''), { branch: 'b', head: h0, by: 'chat 1', at: NOW }))
  const first = await runner.pass()
  const kept = (await readLine(lineFileOf(data))).items[0]
  assert.doesNotMatch(kept.goWhy ?? '', /does not hold the head/, 'no answer is never a no (nor kept as one)')
  assert.equal(bad, 1, 'the bad answer was given')
  if (first.did !== 'started') assert.equal((await runner.pass()).did, 'started', 'the next look starts it')
  assert.equal(started.length, 1)
})

test('last check, 6d, real git: "warning" inside DESIGN.md\'s own lines is file content, not git\'s warning: a moved section is a plain change, covered', async t => {
  const { author, board } = await repos(t)
  await writeFile(join(author, '.gitattributes'), 'DESIGN.md merge=union\n')
  await commit(author, 'DESIGN.md', '# design\n\n## one\ntext of one\n', 'union')
  await must(['push', '-q', 'origin', 'main'], author)
  // The board's checkout has the attribute too (its working tree, as the real board's does): the re-merge uses the union driver.
  await must(['fetch', '-q', 'origin'], board)
  await must(['merge', '-q', '--ff-only', 'origin/main'], board)
  const h0 = await branchOf(author, 'b', 'DESIGN.md')
  await must(['checkout', '-q', 'b'], author)
  await commit(author, 'DESIGN.md', '# design\n\n## one\ntext of one\n\n## b\nit says a warning once\n', 'b: a section')
  const b1 = await headOf(author)
  await must(['push', '-q', 'origin', 'b'], author)
  await mainMoves(author, 'DESIGN.md', '# design\n\n## one\ntext of one\n\n## main\nits text\n')
  await must(['checkout', '-q', 'b'], author)
  await must(['fetch', '-q', 'origin'], author)
  await must(['merge', '--no-commit', '-q', 'origin/main'], author)
  // The builder puts the sections in the order main has them: a plain change of DESIGN.md, with "warning" in a moved line.
  await commit(author, 'DESIGN.md', '# design\n\n## one\ntext of one\n\n## main\nits text\n\n## b\nit says a warning once\n', 'b: merge main')
  await must(['push', '-q', 'origin', 'b'], author)
  await must(['fetch', '-q', 'origin'], board)
  const cover = await goCoverage({ branch: 'b', head: await headOf(author) }, { ...go(b1), branch: 'b' }, { git, boardDir: board })
  assert.deepEqual(cover, { covered: true }, JSON.stringify(cover))
  void h0
})


test('F156: a git cut by its limit or its output just as it ended with 0 answers NO_ANSWER, never code 0 with a cut output', async () => {
  const asked = []
  const answering = answer => async (file, args, options) => {
    asked.push([file, args, options.timeoutMs])
    return answer
  }
  const late = await gitCall(['merge-base', '--is-ancestor', 'a', 'b'], { cwd: '.', timeout: 500, run: answering({ code: 0, stdout: '', stderr: '', error: 'timeout' }) })
  assert.deepEqual(late, { code: -1, out: '', err: 'git merge-base gave no answer (ended after 500 ms):' })
  const cut = await gitCall(['log'], { cwd: '.', run: answering({ code: 0, stdout: 'abc', stderr: '', error: 'maxBuffer' }) })
  assert.equal(cut.code, -1)
  const no = await gitCall(['merge-base', '--is-ancestor', 'a', 'b'], { cwd: '.', run: answering({ code: 1, stdout: '', stderr: '', error: null }) })
  assert.deepEqual(no, { code: 1, out: '', err: '' })
  assert.deepEqual(asked[0], ['git', ['--no-optional-locks', 'merge-base', '--is-ancestor', 'a', 'b'], 500])
})
