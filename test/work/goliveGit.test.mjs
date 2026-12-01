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

import { byHandOf, goCoverage, goliveRunner, mergeMain } from '../../src/goliveRunner.mjs'
import { goFileOf, goFor, parseGos, readGos, takenBackAfter, withGo, withWithdrawn, writeGos } from '../../src/work/goliveGo.mjs'
import { lineFileOf, readLine } from '../../src/work/goliveLine.mjs'
import { DEFAULT_FLOW } from '../../src/work/flow.mjs'
import { valueOf } from '../../src/work/item.mjs'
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
  return { root, origin, author, board }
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
  assert.deepEqual(await goCoverage({ branch: 'b3', head: await headOf(author) }, { ...go(h4), branch: 'b3' }, { git, boardDir: board }), { covered: true })
  void h1
})

test('real git: mergeMain merges origin/main into the branch in a worktree, pushes the merge and sets the board\'s branch; a conflict returns the files', async t => {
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
  assert.equal(await must(['rev-parse', 'refs/heads/b'], board), merged.head, 'the board\'s branch set to the merge')
  assert.deepEqual(await goCoverage({ branch: 'b', head: merged.head }, go(h0), { git, boardDir: board }), { covered: true }, 'the runner\'s own merge is covered')
  // A second merge from the pushed head, main moved again: covered too (two merges in a row).
  await mainMoves(author, 'src/m2.mjs')
  // The runner's pass fetches main (landedOnMain) right before mergeMain; here by hand.
  await must(['fetch', '-q', 'origin', 'main'], board)
  const again = await mergeMain({ step: 'B1', branch: 'b', head: h0, pushed: [merged.head] }, { git, boardDir: board, tempRoot: join(board, '..'), onPush: () => {} })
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

test('byHandOf reads git\'s re-merge output: the files with a diff, a conflict kept by hand without one, DESIGN.md apart', () => {
  assert.deepEqual(byHandOf('diff --git a/f b/f\nremerge CONFLICT (modify/delete): f deleted in 748cd7a (x) and modified in b03 (y).  Version b of f left in tree.\n'), ['f'])
  assert.deepEqual(byHandOf('remerge CONFLICT (content): Merge conflict in src/a.mjs\ndiff --git a/DESIGN.md b/DESIGN.md\n@@ -1 +1,2 @@\n'), ['src/a.mjs'])
  assert.deepEqual(byHandOf('diff --git a/DESIGN.md b/DESIGN.md\n'), [])
  assert.deepEqual(byHandOf(''), [])
})

/** A store with one step of the branch `b` taken by Lamplighter and put in the line at `head`; the real runner over `board`. */
async function linedStore(t, { board, head, paused = () => false, stepState = null }) {
  const data = await mkdtemp(join(tmpdir(), 'golive-real-'))
  const lineGit = async ({ branch }) => ({ remoteHead: (await git(['ls-remote', 'origin', `refs/heads/${branch}`], { cwd: board })).out.split(/\s+/)[0] || null, worktrees: [] })
  const store = await fresh({ lineFile: lineFileOf(data), goFile: goFileOf(data), lineGit })
  t.after(async () => { await remove(store.dir); await rm(data, { recursive: true, force: true }) })
  store.goFile = goFileOf(data)
  await writeFile(join(store.dir, 'flow.json'), JSON.stringify(DEFAULT_FLOW))
  const made = await store.partner({ ...LAMP, title: 'Light the lamps of b' })
  assert.equal(made.ok, true, made.why)
  const id = made.result.id
  await queueFor(store.dir, id, 'Lamplighter', { now: NOW + 60_000 })
  assert.equal((await store.lamplighter({ action: 'take', minutes: 30, id, branch: 'b' })).ok, true)
  const lined = await store.lamplighter({ action: 'line', id, branch: 'b', head, go: 'go for it · 15:24', result: 'Every path has a warm lamp.', points: ['pass: a lamp at every bench', 'pass: warm yellow light, never white', 'pass: Not in it: new paths'] })
  assert.equal(lined.ok, true, lined.why)
  const started = []
  const clock = { now: NOW + 10 * 60_000 }
  const runner = goliveRunner({
    dataDir: data, boardDir: board, git, tempRoot: join(board, '..'), runLand: () => { started.push(clock.now); return 4000 + started.length },
    now: () => clock.now, paused: async () => paused(), level: async () => 'full', lockBusy: () => null, runs: () => true,
    stepState: stepState ?? (async one => valueOf(await item(store.dir, one), 'State')), apply: body => store.later(clock.now - NOW)(body),
  })
  return { store, data, id, runner, started, clock }
}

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

