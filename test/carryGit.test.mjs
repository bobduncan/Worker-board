// T5 B1 (2026-11-16, chat 1's review): the carry commands' git pieces at the live store's size and in the plan's order. The live set
// is 5,600+ files: staged by their roots (`git add -A -- home board ...`), never one by one on the command line (Windows caps it at
// 32 KB, so a save of the live store failed at `git add` before; 5,000 literal pathspecs over stdin took git past 20 s). The one default data folder meets a final dry run, a practice save, a final save and a
// practice save again: every switch finds or makes its branch. Git runs with a temp global config; nothing reaches a real remote.
// F141 (2026-12-07, chat 2; F88's kind): the cases check the real faults, never the PC's speed. On a busy PC (a game, Defender, the
// gate's git- and file-heavy files at once) the 5,200-file case's git add went past the product's 124.02 s and the case past 240 s, while
// it passed alone in 45-136 s. So that case gets 600 s, and every git call here gets LOAD times the limit the product gives it: a git
// that hangs still fails, a slow one does not. The product's limits themselves are held by the last case, with a runner that only records.

import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { LOCAL_MS, commitAndPush, ensureDataClone, gitRunner, line, lines, peekDataClone, rootsOfPaths } from '../src/carry/git.mjs'
import { DATA_BRANCH, PRACTICE_BRANCH } from '../src/carry/save.mjs'

const LONG = { timeout: 240_000 }
const BIG = { timeout: 600_000 }
const LOAD = 3
const MANY = 5200
/**
 * F166 (chat 1, 2026-12-11: the case took 103 s of a gate, 48 s alone): real git stages 1,300 files, whose paths (69 KB) are twice
 * Windows' 32 KB command line: a save that passed them path by path still fails here. The live set's size and the product's limits for
 * it (5,201 paths) are F141's case below, with a runner that only records.
 */
const REAL = 1300
const COMMAND_LINE = 32_768
/** F166: a save of the real set that throws (git add past the command line: path by path) fails the case by an assertion, with git's words. */
const saved = async options => {
  try {
    return await commitAndPush(options)
  } catch (error) {
    assert.fail(`the save failed: ${error.message}`)
  }
}

async function world(root) {
  const home = join(root, 'home')
  await mkdir(home, { recursive: true })
  // As this PC: a global ignore that names a file of the set (the data clone must not follow it).
  await writeFile(join(home, 'ignore'), '**/.claude/settings.local.json\n')
  await writeFile(join(home, 'gitconfig'), `[user]\n\tname = Tester\n\temail = t@example.test\n[init]\n\tdefaultBranch = main\n[core]\n\texcludesFile = ${join(home, 'ignore').replace(/\\/g, '/')}\n`)
  const real = gitRunner({ env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(home, 'gitconfig'), HOME: home, USERPROFILE: home } })
  // F141: the product's limit of each call (gitRunner's own 20 s when it gives none), LOAD times.
  const git = (cwd, args, options = {}) => real(cwd, args, { ...options, timeoutMs: (options.timeoutMs ?? LOCAL_MS) * LOAD })
  const remote = join(root, 'remote.git')
  assert.equal((await git(root, ['init', '-q', '--bare', remote])).code, 0)
  return { git, remote }
}

test('a set of 1,300 files (69 KB of paths, over twice a Windows command line) is staged, committed and pushed in one save, and its removal too: by the roots, never path by path on the command line', BIG, async t => {
  const root = await mkdtemp(join(tmpdir(), 'carry-git-'))
  t.after(() => rm(root, { recursive: true, force: true }).catch(() => {}))
  const { git, remote } = await world(root)
  const dir = join(root, 'data')
  const made = await ensureDataClone({ git, dir, remote, branch: DATA_BRANCH })
  assert.equal(made.made, 'init')
  const paths = Array.from({ length: REAL }, (_, n) => `home/.claude/work/B${1000 + n}-a-step-with-a-longer-name.md`)
  await mkdir(join(dir, 'home', '.claude', 'work'), { recursive: true })
  // F166: written 100 at a time (one by one took most of the case's own time).
  for (let n = 0; n < REAL; n += 100) await Promise.all(paths.slice(n, n + 100).map((to, k) => writeFile(join(dir, ...to.split('/')), `Id: B${1000 + n + k}\n`)))
  paths.push('home/.claude/settings.local.json')
  await writeFile(join(dir, 'home', '.claude', 'settings.local.json'), '{}\n')
  assert.ok(paths.join(' ').length > 2 * COMMAND_LINE, 'path by path this is over twice a Windows command line')
  assert.deepEqual(rootsOfPaths([...paths, 'saved.json', 'settings/config.json', 'board/data/finished.json']), ['board', 'home', 'saved.json', 'settings'])
  const pushed = await saved({ git, dir, branch: DATA_BRANCH, paths, message: 'Board data: save', bytes: 60_000 })
  assert.deepEqual([pushed.committed, pushed.pushed, pushed.staged.length], [true, true, REAL + 1])
  assert.ok(pushed.staged.includes('home/.claude/settings.local.json'), 'the user\'s global ignore does not thin the set')
  assert.equal(lines(await git(dir, ['status', '--porcelain'])).length, 0, 'nothing left unstaged')
  assert.equal(lines(await git(dir, ['ls-files', '--', 'home'])).length, REAL + 1)
  assert.equal(line(await git(dir, ['ls-remote', '--heads', remote, DATA_BRANCH])).slice(0, 40), pushed.commit, 'origin holds the commit')
  // Every file leaves the set: removed from disk (F166: the folder at once), then staged by its root.
  await rm(join(dir, 'home'), { recursive: true })
  const gone = await saved({ git, dir, branch: DATA_BRANCH, paths: [], removed: paths, message: 'Board data: save' })
  assert.deepEqual([gone.committed, gone.pushed], [true, true])
  assert.equal(lines(await git(dir, ['ls-files', '--', 'home'])).length, 0)
  assert.equal(lines(await git(dir, ['status', '--porcelain'])).length, 0)
})

test('the one default folder in the plan\'s order: a dry run looks and makes nothing; practice then final then practice again switch to a branch that is here already instead of making it twice', LONG, async t => {
  const root = await mkdtemp(join(tmpdir(), 'carry-git-order-'))
  t.after(() => rm(root, { recursive: true, force: true }).catch(() => {}))
  const { git, remote } = await world(root)
  const dir = join(root, 'data')
  assert.deepEqual(await peekDataClone({ git, dir, branch: DATA_BRANCH }), { made: 'none', exists: false, onBranch: false, head: null })
  assert.equal(existsSync(dir), false, 'a peek makes no folder')
  const practice = await ensureDataClone({ git, dir, remote, branch: PRACTICE_BRANCH })
  assert.equal(practice.made, 'init')
  await writeFile(join(dir, 'saved.json'), '{"kind":"practice"}\n')
  await commitAndPush({ git, dir, branch: PRACTICE_BRANCH, paths: ['saved.json'], message: 'Board data: practice save' })
  const peeked = await peekDataClone({ git, dir, branch: DATA_BRANCH })
  assert.deepEqual([peeked.made, peeked.exists, peeked.onBranch, peeked.head], ['peeked', true, false, null])
  // The final kind: origin lacks it and no local branch holds it: a fresh orphan, the practice files gone from the folder.
  const final = await ensureDataClone({ git, dir, remote, branch: DATA_BRANCH })
  assert.deepEqual([final.made, final.head], ['init', null])
  assert.equal(existsSync(join(dir, 'saved.json')), false)
  assert.equal(line(await git(dir, ['rev-parse', '--abbrev-ref', 'HEAD'])), DATA_BRANCH)
  // Back to the practice kind: the local branch is here (pushed too); it is switched to, with its files.
  const again = await ensureDataClone({ git, dir, remote, branch: PRACTICE_BRANCH })
  assert.equal(again.made, 'switched')
  assert.equal(existsSync(join(dir, 'saved.json')), true)
  // And the final kind once more, never pushed: the LOCAL branch exists, origin lacks it; it is switched to, not made again.
  const once = await ensureDataClone({ git, dir, remote, branch: DATA_BRANCH })
  assert.equal(once.made, 'switched', 'a local branch origin lacks is switched to (checkout --orphan would fail on it)')
  assert.equal(line(await git(dir, ['rev-parse', '--abbrev-ref', 'HEAD'])), DATA_BRANCH)
  assert.deepEqual(lines(await git(dir, ['for-each-ref', '--format=%(refname:short)', 'refs/heads/'])).sort(), [DATA_BRANCH, PRACTICE_BRANCH].sort())
  const peekedFinal = await peekDataClone({ git, dir, branch: DATA_BRANCH })
  assert.equal(peekedFinal.onBranch, true)
  assert.ok(peekedFinal.head)
})

test('F141: the product\'s own limits stay: git add gets 20 s and 20 ms per path of the set and its removals (5,201 paths: 124.02 s), a push 60 s and 1 s per 100 KB', async () => {
  const calls = []
  const record = async (cwd, args, options = {}) => {
    calls.push({ verb: args[0], args, timeoutMs: options.timeoutMs })
    return { code: 0, out: args[0] === 'diff' ? 'home/a\n' : args[0] === 'rev-parse' ? 'c0ffee\n' : '', err: '' }
  }
  const paths = Array.from({ length: MANY }, (_, n) => `home/.claude/work/B${1000 + n}-a-step-with-a-longer-name.md`)
  await commitAndPush({ git: record, dir: 'data', branch: DATA_BRANCH, paths: [...paths, 'saved.json'], message: 'Board data: save', bytes: 250_000 })
  const add = calls.find(one => one.verb === 'add')
  assert.deepEqual(add.args, ['add', '-A', '--', 'home', 'saved.json'])
  assert.equal(add.timeoutMs, 124_020)
  assert.equal(calls.find(one => one.verb === 'push').timeoutMs, 63_000)
  calls.length = 0
  await commitAndPush({ git: record, dir: 'data', branch: DATA_BRANCH, paths: ['home/a'], removed: ['home/b', 'board/c'], message: 'Board data: save' })
  assert.equal(calls.find(one => one.verb === 'add').timeoutMs, 20_060, 'the removals count as paths too')
  assert.equal(calls.find(one => one.verb === 'push').timeoutMs, 60_000)
})

// F156 (chat 1's review): gitRunner's DEFAULT runner (no `run` given) answers at the child's close, not its exit. A real child that
// exits before its output is all there: git runs an alias whose node script writes a line, starts a grandchild on the same stdout and
// exits at once; the grandchild writes the last line 500 ms later. The old runner (answered at 'exit') lost that line.
test('F156: gitRunner\'s default runner keeps output that a real child\'s pipe delivers after the child exited', async () => {
  const root = await mkdtemp(join(tmpdir(), 'carry-late-'))
  try {
    const script = join(root, 'late.cjs')
    await writeFile(script, [
      "const { spawn } = require('child_process')",
      "if (process.argv[2] === 'late') setTimeout(() => process.stdout.write('late line\\n'), 500)",
      "else { process.stdout.write('early line\\n'); spawn(process.execPath, [__filename, 'late'], { stdio: ['ignore', 'inherit', 'inherit'], detached: true, windowsHide: true }).unref(); process.exit(0) }",
      '',
    ].join('\n'))
    const slash = path => path.replace(/\\/g, '/')
    const done = await gitRunner()(root, ['-c', `alias.late=!"${slash(process.execPath)}" "${slash(script)}"`, 'late'], { timeoutMs: LOCAL_MS * LOAD })
    assert.equal(done.code, 0, done.err)
    assert.deepEqual(lines(done), ['early line', 'late line'], 'the line after the exit is in the answer')
  } finally { await removeQuietly(root) }
})

/**
 * F156 clean-up (C5): a temp folder removed with retries (the late grandchild may still hold it for a moment on Windows); a clean-up
 * that still fails is said on stderr and never thrown, so it can never replace the test's own error.
 */
async function removeQuietly(folder, remove = rm, say = text => process.stderr.write(`${text}\n`)) {
  try {
    await remove(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  } catch (error) {
    say(`could not remove ${folder}: ${error.message}`)
  }
}

test('F156 clean-up C5: the late-line test\'s clean-up retries and never throws over the test\'s own error', async () => {
  const asked = []
  await removeQuietly('C:/x', async (folder, options) => { asked.push(options) })
  assert.deepEqual([asked[0].maxRetries > 0, asked[0].retryDelay > 0], [true, true], 'it retries')
  const said = []
  await removeQuietly('C:/x', async () => { throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' }) }, text => said.push(text))
  assert.match(said.join('\n'), /could not remove C:\/x: EBUSY/)
})
