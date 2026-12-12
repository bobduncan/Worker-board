// B1689 (chat 1's proof and conditions, 2026-12-12): the go-lives around src/startedDirectly.mjs, run for real in Windows PowerShell
// against made-up things only (test/landWorld.mjs: made-up checkouts, remote, boards, gate, lock and temp folders; never the live
// board, its data or the real go-live lock).
// (3) The first go-live runs with the OLD go-live files, which don't copy the helper aside: the made-up main starts from them (made here
//     from today's files by undoing exactly B1689's change), its own land.ps1 takes today's files live, and then its new land.ps1,
//     started through a folder link, takes a second small change live. Mutants: land.ps1 doesn't copy the helper (the second go-live
//     is refused at its lock: the copied landing.mjs cannot load).
// (2) A new board version whose own start check fails (Node says it is the main file, and a path is held a moment): the go-live
//     refuses cleanly and the boards are up again on the old code.

import '../src/gitEnv.mjs' // first (F125)
import assert from 'node:assert/strict'
import { readFileSync, rmdirSync, symlinkSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

import { assertCleanedUp, boardAnswer, cleanEnv, copiedAside, FIXTURES, git, lines, LONG, makeWorld, ROOT, SCRIPT } from './landWorld.mjs'
import { runTree } from './runTree.mjs'

// As the test queue gives them to every test of a go-live: a landing of this file must not get them (landWorld's cleanEnv).
for (const name of Object.keys(process.env)) if (/^(?:HEAVY_RUN|GOLIVE)_/.test(name)) delete process.env[name]

const HELPER = 'src/startedDirectly.mjs'
/** Today's go-live files: land.ps1 and what it copies aside, by their paths in the repository. */
const today = () => Object.fromEntries([['tools/land.ps1', readFileSync(SCRIPT, 'utf8')], ...copiedAside().map(({ from }) => [from, readFileSync(join(ROOT, from), 'utf8')])])
const undo = (text, from, to) => {
  assert.equal(text.split(from).length, 2, `the change to undo is there once: ${String(from).slice(0, 70)}`)
  return text.replace(from, () => to)
}
/** The same files as they were before B1689: no helper, land.ps1 without its copy, landing.mjs with its own question. */
function beforeB1689(now) {
  const before = { ...now }
  delete before[HELPER]
  // Whole lines out, never part of one (chat 1's review: a match that ended mid-line joined '-Destination' onto the line before).
  const nl = now['tools/land.ps1'].includes('\r\n') ? '\r\n' : '\n'
  const all = now['tools/land.ps1'].split(nl)
  const at = all.findIndex(line => line.startsWith('  # B1689: landing.mjs asks'))
  assert.ok(at > 0 && all[at + 1].startsWith('  # copied landing.mjs') && /^  Copy-Item .*'src\\startedDirectly\.mjs'\)$/.test(all[at + 2]), 'B1689\'s three lines of land.ps1')
  before['tools/land.ps1'] = [...all.slice(0, at), ...all.slice(at + 3)].join(nl)
  assert.equal(before['tools/land.ps1'].includes('startedDirectly'), false)
  before['tools/landing.mjs'] = undo(undo(now['tools/landing.mjs'],
    "import { ranDirectly } from '../src/startedDirectly.mjs' // B1689: the one started-directly rule\n", "import { fileURLToPath } from 'node:url'\n"),
  'if (ranDirectly(import.meta)) {', 'if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {')
  return before
}
/** The made-up main's OWN land.ps1 (from `folder`, which may be a link to it), as a chat starts it. */
const ownLand = (world, folder, ...args) => runTree('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(folder, 'tools', 'land.ps1'), ...args, '-Config', world.configFile],
  { cwd: world.root, env: { ...cleanEnv(), ...world.env } }, { lateMs: 380_000, runs: world.runs })

test('(3) two go-lives in a row by the made-up main\'s own script: the one that brings the helper with the old files, then one through a folder link', LONG, async t => {
  const world = await makeWorld(t)
  await world.boards()
  const now = today()
  assert.ok(HELPER in now, 'land.ps1 copies the helper aside')
  const old = beforeB1689(now)
  assert.equal(old['tools/landing.mjs'].includes('startedDirectly'), false)
  world.mainHas(old)
  const first = world.branch('bring-helper', now)
  const one = await ownLand(world, world.main, 'bring-helper')
  assert.equal(one.status, 0, one.out)
  assert.match(lines(one.out).at(-1), /^landed: bring-helper by /)
  assert.equal(git(world.main, 'merge-base', '--is-ancestor', first, 'HEAD'), '', 'main holds the helper now')
  assert.equal(readFileSync(join(world.main, 'tools', 'land.ps1'), 'utf8').replace(/\r\n/g, '\n'), now['tools/land.ps1'].replace(/\r\n/g, '\n'), 'main runs today\'s land.ps1 (git may give it CRLF)')
  // The second change starts from main as the first go-live left it.
  world.branch('after-helper', { 'second.txt': 'a second small change\n' })
  const link = join(world.root, 'main-link')
  symlinkSync(world.main, link, 'junction')
  // The link alone goes first, never through the world's recursive delete.
  const two = await ownLand(world, link, 'after-helper').finally(() => (process.platform === 'win32' ? rmdirSync(link) : unlinkSync(link)))
  assert.equal(two.status, 0, two.out)
  assert.match(lines(two.out).at(-1), /^landed: after-helper by /)
  assert.deepEqual(world.landings().map(line => line.result), ['landed', 'landed'])
  t.diagnostic(`first: ${lines(one.out).at(-1)}`)
  t.diagnostic(`second: ${lines(two.out).at(-1)}`)
  assertCleanedUp(world)
})

test('(2) a new board whose own start check fails: its one line, the go-live refused (rolled back), both boards up on the old code', LONG, async t => {
  const world = await makeWorld(t, { live: true })
  world.mainHas({ [HELPER]: readFileSync(join(ROOT, HELPER), 'utf8') })
  const olds = [await world.board(world.main, world.ports[0]), await world.board(world.trial, world.ports[1])]
  // (The made-up start-board.mjs gives a board no log, so its line is noted here; test/startedDirectlyHelper.test.mjs shows the real
  // keeper writing it to data/board.log.) The made-up board's next version asks the helper with its own import.meta (Node: the main file) while its path is held a moment.
  const held = "import { ranDirectly } from './src/startedDirectly.mjs'\nimport { appendFileSync as noteLine } from 'node:fs'\n"
    + "ranDirectly(import.meta, { real: () => { throw Object.assign(new Error('EBUSY: held a moment'), { code: 'EBUSY' }) }, write: line => { noteLine(new URL('./data/board.log', import.meta.url), line); process.stderr.write(line) } })\n"
  const head = world.branch('held-board', { 'server.mjs': held + readFileSync(join(FIXTURES, 'server.mjs'), 'utf8') })
  world.config({ comeBackSeconds: 8 })
  const ran = await world.land('held-board', '-Cold', '-By', 'chat 3')
  assert.equal(ran.status, 2, ran.out)
  assert.match(lines(ran.out).at(-1), new RegExp(`^rolled back: ${world.ports[1]} did not come back with ${head.slice(0, 7)}`), 'the trial board, the canary, first')
  assert.match(readFileSync(join(world.trial, 'data', 'board.log'), 'utf8'), /^server\.mjs: cannot tell whether it was started itself, so nothing was started: EBUSY: held a moment$/m)
  const revert = git(world.main, 'rev-parse', 'HEAD')
  for (const port of world.ports) assert.equal((await boardAnswer(port)).commit, revert.slice(0, 7), `${port} is up on the old code`)
  // The canary came first: the landing never restarted the live board; only the rollback did, onto the old code (checked above).
  assert.ok(lines(ran.out).includes(`note: restarting the trial board on ${world.ports[1]} first, as the canary`), ran.out)
  assert.ok(olds.length === 2)
  assert.equal(world.landings().at(-1).result, 'rolled-back')
  assertCleanedUp(world)
})
